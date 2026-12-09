import {isPlatformBrowser} from '@angular/common';
import {computed, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

import {CloudAccountService} from './cloud-account';
import {LocalDownloadEngine} from './download-engine';
import {MusicEngine} from './music-engine';
import {
  RepeatMode,
  StreamResolution,
  Track,
  upgradeArtworkToHd,
  UserPlaylist,
} from './music-models';
import {MediaSessionController} from './playback/media-session.controller';
import {NativeAudioController} from './playback/native-audio.controller';
import {PlaybackSwitchMachine} from './playback/playback-switch.machine';
import {YoutubeIframeController} from './playback/youtube-iframe.controller';
import type Hls from 'hls.js';
import type {
  MediaManifest,
  UniversalResolveResponse,
  VideoVariant,
} from '../../features/downloads/types/universalDownload.types';

const STORAGE_LIKED = 'a7music_liked_v1';
const STORAGE_RECENT = 'a7music_recent_v1';
const STORAGE_PLAYLISTS = 'a7music_playlists_v1';
const STORAGE_OFFICIAL_VIDEO = 'a7music_official_video_v1';

const FAN_LYRICS_TITLE_RE =
  /\b(lyrics?|lyric\s+video|paroles?|karaoke|slowed|reverb|nightcore|sped\s+up|speed\s+up|fan\s+made|amv)\b|كلمات|بالكلمات/i;

interface CachedDirectVideoBundle {
  hlsUrl: string | null;
  mp4Url: string | null;
  qualityLabel: string;
  expiresAt: number;
}

/**
 * Modular A7 Music Playback Orchestrator (v3).
 *
 * Delegates hardware/media duties to isolated controllers:
 * - `NativeAudioController`: Local PC Disk offline files + SoundCloud Direct/HLS + Range-supported YouTube Direct Audio Proxy (`/api/music/audio-proxy`)
 * - `YoutubeIframeController`: Synced Cinema Video Stage + emergency fallback
 * - `MediaSessionController`: OS Lock Screen & hardware media controls
 *
 * Anti-Skip Guarantee:
 * - Resolves Local PC Disk -> SoundCloud -> YouTube Direct Audio Proxy in native `<audio>` (zero Error 150!).
 * - Never auto-skips in a runaway loop on manually selected tracks.
 */
@Injectable({providedIn: 'root'})
export class PlayerEngine {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly musicEngine = inject(MusicEngine);
  private readonly cloud = inject(CloudAccountService);
  private readonly downloads = inject(LocalDownloadEngine);
  private readonly nativeAudio = inject(NativeAudioController);
  private readonly ytController = inject(YoutubeIframeController);
  private readonly mediaSession = inject(MediaSessionController);
  private readonly switchMachine = inject(PlaybackSwitchMachine);

  readonly switchPhase = this.switchMachine.phase;
  readonly clockStalled = this.switchMachine.clockStalled;
  readonly stageDirectVideoElement = signal<HTMLVideoElement | null>(null);

  private noticeTimer: number | null = null;
  private stallTimer: number | null = null;
  private playSeq = 0;
  private consecutiveAutoSkips = 0;
  private userInitiatedPlay = false;
  private userWantsPlay = false;
  private activeMirrorQueue: {
    trackKey: string;
    triedIds: Set<string>;
    pending: Track[];
    attempts: number;
    fetched: boolean;
  } | null = null;

  // ─── Playback Signals (Always starts clean/idle on fresh page load — Apple Music Web behavior) ───
  readonly queue = signal<Track[]>([]);
  readonly currentIndex = signal<number>(-1);
  readonly currentTrack = computed<Track | null>(() => {
    const q = this.queue();
    const idx = this.currentIndex();
    if (idx < 0 || idx >= q.length) return null;
    return q[idx] ?? null;
  });

  readonly hasStartedPlayback = signal(false);
  readonly activeEngine = signal<'native' | 'html-video' | 'youtube'>('native');
  readonly backgroundReady = signal(false);
  readonly qualityLabel = signal<string | null>(null);
  readonly isPlaying = signal(false);
  readonly isBuffering = signal(false);
  readonly playbackNotice = signal<string | null>(null);
  readonly currentTime = signal(0);
  readonly duration = signal(0);
  readonly volume = signal(82);
  readonly muted = signal(false);
  readonly shuffle = signal(false);
  readonly repeat = signal<RepeatMode>('off');

  private activeLocalBlobUrl: string | null = null;
  private activeHtmlVideoEl: HTMLVideoElement | null = null;
  private persistentStageVideoEl: HTMLVideoElement | null = null;
  private stageHtmlVideoEl: HTMLVideoElement | null = null;
  private stageHlsInstance: Hls | null = null;
  private stageHlsCtorPromise: Promise<typeof Hls | null> | null = null;
  private stageHtmlVideoListenersCleanup: (() => void) | null = null;
  private stageHtmlVideoHandedOffSrc: string | null = null;
  private stageAlternateStream: {url: string; isHls: boolean; qualityLabel: string} | null = null;
  private pendingStageLoad: {url: string; isHls: boolean; qualityLabel: string} | null = null;
  private stageSwitchIntentWasPlaying = false;
  private stageVideoAudioMasterMode = false;
  private stageVideoLoadTimer: number | null = null;
  private stageVideoReadyFallbackTimer: number | null = null;
  private nextTrackVideoPrefetchedForId: string | null = null;
  private videoResolveAbort: AbortController | null = null;
  private videoPipelineSeq = 0;
  private pendingYoutubeFallbackTrackId: string | null = null;
  private readonly h264StreamCache = new Map<string, CachedDirectVideoBundle>();
  private readonly officialVideoIdCache = new Map<string, string>();

  // Music ◄──► Video Cinema Stage, Direct H.264/HLS Stage, Synced Lyrics & Queue Drawer
  readonly stageOpen = signal(false);
  readonly stageMode = signal<'music' | 'video'>('music');
  /** Active signed direct H.264 (`avc1`) HLS or progressive MP4 stream URL for primary HTML5 `<video>` stage */
  readonly stageVideoUrl = signal<string | null>(null);
  readonly stageVideoMime = signal<'hls' | 'mp4' | null>(null);
  readonly stageVideoTrackId = signal<string | null>(null);
  /** True ONLY after `<video>` fires `loadeddata`/`canplay` with `videoWidth > 0` (or YT fallback plays) — eliminates black box */
  readonly stageVideoReady = signal(false);
  readonly stageVideoLoading = signal(false);
  readonly stageVideoFallbackToYoutube = signal(false);
  readonly hasLiveStageMedia = computed(
    () =>
      this.activeEngine() === 'html-video' ||
      this.activeEngine() === 'youtube' ||
      this.stageVideoFallbackToYoutube() ||
      Boolean(this.stageVideoUrl()),
  );
  readonly lyricsOpen = signal(false);
  /** In Video + Lyrics mode: 'split' (65/35 desktop, top/bottom mobile) or 'subtitle' (cinematic strip) */
  readonly videoLyricsMode = signal<'split' | 'subtitle'>('split');
  readonly queueOpen = signal(false);

  // ─── Library Signals (Guest Local ⇄ Cloud Firestore Live Sync) ───
  readonly likedTracks = signal<Track[]>([]);
  readonly recentlyPlayed = signal<Track[]>([]);
  readonly playlists = signal<UserPlaylist[]>([]);

  readonly progressPercent = computed(() => {
    const d = this.duration();
    if (d <= 0) return 0;
    return Math.min(100, Math.max(0, (this.currentTime() / d) * 100));
  });

  readonly formattedCurrentTime = computed(() => this.formatSeconds(this.currentTime()));
  readonly formattedDuration = computed(() => this.formatSeconds(this.duration()));
  readonly formattedRemainingTime = computed(() => {
    const rem = Math.max(0, Math.floor(this.duration() - this.currentTime()));
    return `-${this.formatSeconds(rem)}`;
  });
  readonly likedIds = computed(() => new Set(this.likedTracks().map((t) => t.videoId)));

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.hydrateGuestLibrary();
      this.cloud.registerLibraryHandlers(
        (snap) => {
          if (snap.likedSongs !== undefined) this.likedTracks.set(snap.likedSongs);
          if (snap.playlists !== undefined) this.playlists.set(snap.playlists);
          if (
            !this.cloud.isSignedIn() &&
            snap.likedSongs === undefined &&
            snap.playlists === undefined
          ) {
            this.hydrateGuestLibrary();
          }
        },
        () => ({liked: this.likedTracks(), playlists: this.playlists()}),
      );

      this.ytController.setCallbacks({
        onPlaying: (dur) => {
          // If YouTube iframe was pre-buffering silently as fallback while native audio kept playing,
          // hand off cleanly now that the first real video frame is rendering!
          if (this.stageMode() === 'video' && this.stageVideoFallbackToYoutube() && this.activeEngine() !== 'youtube') {
            const exactSec = this.getPreciseCurrentTimeMs() / 1000;
            const ytSec = this.ytController.getCurrentTimeSec();
            // Switch activeEngine BEFORE pausing nativeAudio so nativeAudio's pause listener NEVER flickers the Play icon!
            this.activeEngine.set('youtube');
            this.ytController.setMuted(this.muted());
            this.ytController.setVolume(this.volume());
            // Only seek if drift exceeds 1.8s — avoids redundant iframe re-buffering silence right after loadVideo(resumeAt)
            if (exactSec > 1 && Math.abs(ytSec - exactSec) > 1.8) {
              this.ytController.seekTo(exactSec);
            }
            const handoffSeq = this.playSeq;
            window.setTimeout(() => {
              if (handoffSeq === this.playSeq && this.activeEngine() === 'youtube') {
                this.nativeAudio.pause();
              }
            }, 60);
            this.stageVideoReady.set(true);
            this.stageVideoLoading.set(false);
            this.qualityLabel.set('YouTube Video');
          }
          if (this.activeEngine() !== 'youtube') return;
          this.consecutiveAutoSkips = 0;
          this.clearStallGuard();
          this.switchMachine.settlePhase('active-video-youtube');
          this.isPlaying.set(true);
          this.isBuffering.set(false);
          if (this.stageMode() === 'video' && this.stageVideoFallbackToYoutube()) {
            this.stageVideoReady.set(true);
            this.stageVideoLoading.set(false);
          }
          if (dur > 0) this.duration.set(dur);
          this.mediaSession.setPlaybackState('playing');
          this.mediaSession.syncPosition(this.currentTime(), this.duration(), true);
        },
        onPaused: () => {
          if (this.activeEngine() !== 'youtube') return;
          this.clearStallGuard();
          this.switchMachine.resetClockWatchdog();
          this.isPlaying.set(false);
          this.isBuffering.set(false);
          this.mediaSession.setPlaybackState('paused');
        },
        onBuffering: () => {
          if (this.activeEngine() !== 'youtube') return;
          this.isBuffering.set(true);
          this.armStallGuard();
        },
        onTimeUpdate: (t, d) => {
          if (this.activeEngine() !== 'youtube' || !this.isPlaying()) return;
          this.switchMachine.sampleHardwareClock(t, true);
          this.currentTime.set(t);
          if (d > 0) this.duration.set(d);
          this.mediaSession.syncPosition(t, this.duration(), false);
        },
        onEnded: () => {
          if (this.activeEngine() !== 'youtube') return;
          this.clearStallGuard();
          this.isPlaying.set(false);
          this.autoAdvanceNext();
        },
        onError: (code) => this.handleYtError(code),
      });
    }
  }

  // ─── Persistent Root Media Element Registration ───────────────────

  registerRootMediaHost(audioEl: HTMLAudioElement, ytDockEl: HTMLElement): void {
    this.registerPersistentMediaElements(audioEl, ytDockEl);
  }

  registerPersistentMediaElements(audioEl: HTMLAudioElement, ytDockEl: HTMLElement): void {
    if (!isPlatformBrowser(this.platformId)) return;

    this.nativeAudio.attachAudioElement(audioEl, {
      onPlaying: (dur) => {
        if (this.activeEngine() !== 'native') return;
        this.consecutiveAutoSkips = 0;
        this.clearStallGuard();
        this.switchMachine.settlePhase('active-audio');
        if (dur > 0) this.duration.set(dur);
        this.isPlaying.set(true);
        this.isBuffering.set(false);
        if (this.stageVideoAudioMasterMode && this.stageHtmlVideoEl && this.stageVideoReady()) {
          this.stageHtmlVideoEl.muted = true;
          if (this.stageHtmlVideoEl.paused) {
            void this.stageHtmlVideoEl.play().catch(() => undefined);
          }
        }
        this.mediaSession.setPlaybackState('playing');
        this.mediaSession.syncPosition(this.currentTime(), this.duration(), true);
        this.prefetchNextInQueue();
      },
      onPaused: () => {
        if (this.activeEngine() !== 'native') return;
        this.clearStallGuard();
        this.switchMachine.resetClockWatchdog();
        this.isPlaying.set(false);
        this.isBuffering.set(false);
        if (this.stageVideoAudioMasterMode && this.stageHtmlVideoEl && !this.stageHtmlVideoEl.paused) {
          this.stageHtmlVideoEl.pause();
        }
        this.mediaSession.setPlaybackState('paused');
      },
      onWaiting: () => {
        if (this.activeEngine() !== 'native') return;
        this.isBuffering.set(true);
        this.armStallGuard();
      },
      onTimeUpdate: (t, d) => {
        if (this.activeEngine() !== 'native') return;
        this.switchMachine.sampleHardwareClock(t, this.isPlaying());
        this.currentTime.set(t);
        if (d > 0) this.duration.set(d);
        if (this.stageVideoAudioMasterMode && this.stageHtmlVideoEl && this.stageVideoReady()) {
          const vid = this.stageHtmlVideoEl;
          if (!vid.paused && Math.abs(vid.currentTime - t) > 0.28) {
            try {
              vid.currentTime = t;
            } catch {
              // Ignore drift sync seek race
            }
          }
        }
        this.mediaSession.syncPosition(t, this.duration(), false);
        this.maybePrefetchNextTrackVideoAt5Sec(t);
      },
      onEnded: () => {
        if (this.activeEngine() !== 'native') return;
        this.clearStallGuard();
        this.isPlaying.set(false);
        if (this.stageVideoAudioMasterMode && this.stageHtmlVideoEl) {
          this.stageHtmlVideoEl.pause();
        }
        this.autoAdvanceNext();
      },
      onError: () => {
        if (this.activeEngine() !== 'native' || !this.userWantsPlay) return;
        const track = this.currentTrack();
        if (track) {
          this.fallbackToYoutube(track, this.currentTime(), this.playSeq);
        }
      },
    });

    this.ytController.registerRootDock(ytDockEl);
  }

  registerYoutubeHost(slotEl: HTMLElement): void {
    this.ytController.attachSlot(slotEl);
  }

  detachYoutubeHost(slotEl: HTMLElement): void {
    this.ytController.detachSlot(slotEl);
  }

  /**
   * Registers the persistently mounted Stage HTML5 `<video>` element once so iOS Safari
   * gesture unlocking happens synchronously inside tap handlers before any async fetch.
   */
  registerStageVideoElement(videoEl: HTMLVideoElement): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.persistentStageVideoEl === videoEl) return;
    this.persistentStageVideoEl = videoEl;
    this.stageHtmlVideoEl = videoEl;
    this.stageDirectVideoElement.set(videoEl);
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', 'true');
    videoEl.removeAttribute('disablepictureinpicture');
    if ('disablePictureInPicture' in videoEl) {
      videoEl.disablePictureInPicture = false;
    }

    if (this.pendingStageLoad && this.stageMode() === 'video') {
      const pending = this.pendingStageLoad;
      this.pendingStageLoad = null;
      void this.attachDirectVideoToStageElement(
        pending.url,
        pending.isHls,
        pending.qualityLabel,
        this.playSeq,
        this.videoPipelineSeq,
      );
    }
  }

  // ─── Playback Controls ────────────────────────────────────────────

  playTrack(track: Track, list?: Track[]): void {
    // Synchronously unlock iOS Safari audio gesture inside the user's tap stack BEFORE any async stream lookup
    this.nativeAudio.primeGesture();
    this.consecutiveAutoSkips = 0;
    this.userInitiatedPlay = true;
    this.activeMirrorQueue = null;
    if (list && list.length > 0) {
      const idx = list.findIndex((t) => t.id === track.id || t.videoId === track.videoId);
      this.queue.set([...list]);
      this.currentIndex.set(idx >= 0 ? idx : 0);
    } else {
      const existing = this.queue().findIndex(
        (t) => t.id === track.id || t.videoId === track.videoId,
      );
      if (existing >= 0) {
        this.currentIndex.set(existing);
      } else {
        this.queue.update((q) => [track, ...q]);
        this.currentIndex.set(0);
      }
    }
    this.startCurrentTrack(0);
  }

  playCollection(tracks: Track[], startIndex = 0): void {
    if (!tracks.length) return;
    this.nativeAudio.primeGesture();
    this.consecutiveAutoSkips = 0;
    this.userInitiatedPlay = true;
    this.activeMirrorQueue = null;
    this.queue.set([...tracks]);
    this.currentIndex.set(Math.min(startIndex, tracks.length - 1));
    this.startCurrentTrack(0);
  }

  playShuffled(tracks: Track[]): void {
    if (!tracks.length) return;
    this.nativeAudio.primeGesture();
    const shuffled = [...tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    this.shuffle.set(true);
    this.playCollection(shuffled, 0);
  }

  togglePlay(): void {
    const track = this.currentTrack();
    if (!track) return;

    if (!this.hasStartedPlayback()) {
      this.nativeAudio.primeGesture();
      this.userInitiatedPlay = true;
      this.startCurrentTrack(0);
      return;
    }

    if (this.activeEngine() === 'html-video' && this.stageHtmlVideoEl) {
      const vid = this.stageHtmlVideoEl;
      if (this.isPlaying()) {
        this.userWantsPlay = false;
        vid.pause();
      } else {
        this.userWantsPlay = true;
        this.userInitiatedPlay = true;
        void vid.play().catch(() => {
          this.isPlaying.set(false);
          this.mediaSession.setPlaybackState('paused');
          this.fallbackToYoutube(track, this.currentTime(), this.playSeq);
        });
      }
      return;
    }

    if (this.activeEngine() === 'native' && this.nativeAudio.hasSource()) {
      if (this.isPlaying()) {
        this.userWantsPlay = false;
        this.nativeAudio.pause();
      } else {
        this.userWantsPlay = true;
        this.userInitiatedPlay = true;
        void this.nativeAudio.resume().then((ok) => {
          if (!ok) {
            this.isPlaying.set(false);
            this.fallbackToYoutube(track, this.currentTime(), this.playSeq);
          }
        });
      }
      return;
    }

    if (!this.ytController.isReady()) {
      this.nativeAudio.primeGesture();
      this.userInitiatedPlay = true;
      this.startCurrentTrack(this.currentTime());
      return;
    }

    if (this.isPlaying()) {
      this.userWantsPlay = false;
      this.ytController.pause();
    } else {
      this.userWantsPlay = true;
      this.isBuffering.set(true);
      this.ytController.play();
    }
  }

  next(): void {
    this.nativeAudio.primeGesture();
    this.userInitiatedPlay = true;
    this.consecutiveAutoSkips = 0;
    this.advanceQueueIndex();
  }

  private autoAdvanceNext(): void {
    this.userInitiatedPlay = false;
    this.advanceQueueIndex();
  }

  private advanceQueueIndex(): void {
    const q = this.queue();
    if (!q.length) return;

    if (this.repeat() === 'one') {
      this.seekTo(0);
      if (this.activeEngine() === 'html-video' && this.stageHtmlVideoEl) {
        void this.stageHtmlVideoEl.play().catch(() => undefined);
      } else if (this.activeEngine() === 'native') {
        void this.nativeAudio.resume();
      } else {
        this.ytController.play();
      }
      return;
    }

    let nextIdx: number;
    if (this.shuffle() && q.length > 1) {
      nextIdx = Math.floor(Math.random() * q.length);
      if (nextIdx === this.currentIndex()) {
        nextIdx = (nextIdx + 1) % q.length;
      }
    } else if (this.currentIndex() + 1 < q.length) {
      nextIdx = this.currentIndex() + 1;
    } else if (this.repeat() === 'all') {
      nextIdx = 0;
    } else {
      const seed = this.currentTrack()?.artist ?? 'music';
      void this.musicEngine.fetchRadio(seed, 'hits').then((more) => {
        const fresh = more.filter((m) => !q.some((e) => e.videoId === m.videoId));
        if (fresh.length) {
          this.queue.update((curr) => [...curr, ...fresh]);
          this.currentIndex.set(q.length);
          this.startCurrentTrack(0);
        } else {
          this.currentIndex.set(0);
          this.startCurrentTrack(0);
        }
      });
      return;
    }

    this.currentIndex.set(nextIdx);
    this.startCurrentTrack(0);
  }

  previous(): void {
    if (this.currentTime() > 4) {
      this.seekTo(0);
      return;
    }
    const q = this.queue();
    if (!q.length) return;
    this.nativeAudio.primeGesture();
    this.userInitiatedPlay = true;
    this.consecutiveAutoSkips = 0;
    const prevIdx = (this.currentIndex() - 1 + q.length) % q.length;
    this.currentIndex.set(prevIdx);
    this.startCurrentTrack(0);
  }

  seekTo(seconds: number): void {
    const clamped = Math.max(0, Math.min(seconds, this.duration() || seconds));
    this.currentTime.set(clamped);

    if (this.activeEngine() === 'html-video' && this.stageHtmlVideoEl) {
      try {
        this.stageHtmlVideoEl.currentTime = clamped;
      } catch {
        // Ignore seek race before metadata
      }
    } else if (this.activeEngine() === 'native') {
      this.nativeAudio.seekTo(clamped);
      if (this.stageVideoAudioMasterMode && this.stageHtmlVideoEl && this.stageVideoReady()) {
        try {
          this.stageHtmlVideoEl.currentTime = clamped;
        } catch {
          // Ignore sync seek race
        }
      }
    } else {
      this.ytController.seekTo(clamped);
    }
    const rate =
      this.activeEngine() === 'html-video' && this.stageHtmlVideoEl
        ? this.stageHtmlVideoEl.playbackRate || 1
        : 1;
    this.mediaSession.syncPosition(clamped, this.duration(), true, rate);
  }

  /**
   * Direct hardware-clock read in milliseconds without triggering Angular signals.
   * Synchronizes directly to an active HTML5 `<video>` element when mounted (offline video / direct H.264 stream),
   * otherwise reads native `<audio>` or YouTube IFrame hardware clock.
   */
  getPreciseCurrentTimeMs(): number {
    const vid = this.activeHtmlVideoEl ?? (this.activeEngine() === 'html-video' ? this.stageHtmlVideoEl : null);
    if (vid && !vid.paused && Number.isFinite(vid.currentTime)) {
      return Math.max(0, vid.currentTime * 1000);
    }
    if (this.activeEngine() === 'html-video' && this.stageHtmlVideoEl && Number.isFinite(this.stageHtmlVideoEl.currentTime)) {
      return Math.max(0, this.stageHtmlVideoEl.currentTime * 1000);
    }
    if (this.activeEngine() === 'native') {
      const sec = this.nativeAudio.getCurrentTimeSec();
      return (sec > 0 ? sec : this.currentTime()) * 1000;
    }
    const sec = this.ytController.getCurrentTimeSec();
    return (sec > 0 ? sec : this.currentTime()) * 1000;
  }

  /**
   * Attaches or detaches a direct HTML5 `<video>` element (e.g. Offline PC Video or Stage H.264 Video)
   * so both the synced lyrics rAF clock and Picture-in-Picture controller lock onto it.
   */
  setActiveHtmlVideoElement(el: HTMLVideoElement | null): void {
    this.activeHtmlVideoEl = el;
  }

  getActiveHtmlVideoElement(): HTMLVideoElement | null {
    if (this.activeHtmlVideoEl) return this.activeHtmlVideoEl;
    if (
      this.stageVideoReady() &&
      Boolean(this.stageVideoUrl()) &&
      !this.stageVideoFallbackToYoutube() &&
      this.stageHtmlVideoEl
    ) {
      return this.stageHtmlVideoEl;
    }
    return null;
  }

  /**
   * Attempts to promote the active Video stage to a direct H.264 `<video>` element for mobile OS PiP
   * (e.g. if currently on YouTube iframe fallback or if the direct `<video>` is loaded but paused).
   */
  async promoteVideoToDirectH264ForPip(): Promise<HTMLVideoElement | null> {
    if (!isPlatformBrowser(this.platformId)) return null;
    const track = this.currentTrack();
    if (!track || this.stageMode() !== 'video') return null;

    // 1. Direct `<video>` already loaded — ensure it is playing and return it immediately
    const existing = this.stageHtmlVideoEl ?? this.persistentStageVideoEl;
    if (existing && this.stageVideoUrl() && !this.stageVideoFallbackToYoutube()) {
      if (existing.paused) {
        try {
          await existing.play();
        } catch {
          // Caller handles play state
        }
      }
      return existing.readyState >= 2 ? existing : null;
    }

    // 2. Currently on YouTube iframe fallback — try cached or fresh direct H.264 stream once
    const videoId =
      this.pendingYoutubeFallbackTrackId ||
      this.officialVideoIdCache.get(this.mirrorKeyFor(track)) ||
      (this.isYoutubeVideoId(track.videoId) ? track.videoId : null);
    if (!videoId || !existing) return null;

    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 5500);
    try {
      const directBundle = await this.resolveStrictH264Stream(videoId, track, ac.signal);
      if (!directBundle || (!directBundle.hlsUrl && !directBundle.mp4Url) || this.stageMode() !== 'video') {
        return null;
      }

      const canNativeHls = existing.canPlayType('application/vnd.apple.mpegurl') !== '';
      const chosen =
        canNativeHls && directBundle.hlsUrl
          ? {url: directBundle.hlsUrl, isHls: true, qualityLabel: `${directBundle.qualityLabel} HLS`}
          : directBundle.mp4Url
            ? {url: directBundle.mp4Url, isHls: false, qualityLabel: `${directBundle.qualityLabel} H.264`}
            : {url: directBundle.hlsUrl!, isHls: true, qualityLabel: `${directBundle.qualityLabel} HLS`};

      const seq = this.playSeq;
      const pipeSeq = ++this.videoPipelineSeq;
      this.stageVideoFallbackToYoutube.set(false);
      this.stageVideoTrackId.set(track.id);
      this.stageVideoMime.set(chosen.isHls ? 'hls' : 'mp4');
      this.stageVideoUrl.set(chosen.url);
      this.stageSwitchIntentWasPlaying = this.isPlaying() || this.userWantsPlay;
      await this.attachDirectVideoToStageElement(
        chosen.url,
        chosen.isHls,
        chosen.qualityLabel,
        seq,
        pipeSeq,
      );

      // Wait briefly (up to 2.5s) for real decoded pixels (`readyState >= 2 && videoWidth > 0`)
      const ready = await new Promise<boolean>((resolve) => {
        if (existing.readyState >= 2 && existing.videoWidth > 0) {
          resolve(true);
          return;
        }
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          existing.removeEventListener('loadeddata', onReady);
          existing.removeEventListener('canplay', onReady);
          existing.removeEventListener('error', onErr);
          resolve(ok);
        };
        const onReady = () => finish(existing.videoWidth > 0);
        const onErr = () => finish(false);
        existing.addEventListener('loadeddata', onReady, {once: true});
        existing.addEventListener('canplay', onReady, {once: true});
        existing.addEventListener('error', onErr, {once: true});
        window.setTimeout(() => finish(existing.readyState >= 2 && existing.videoWidth > 0), 2500);
      });

      if (ready) {
        this.onStageHtmlVideoFrameReady(existing, true);
        return existing;
      }
      return null;
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  setVolume(val: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    this.volume.set(clamped);
    if (clamped > 0 && this.muted()) {
      this.muted.set(false);
      this.nativeAudio.setMuted(false);
      this.ytController.setMuted(false);
      if (this.stageHtmlVideoEl && !this.stageVideoAudioMasterMode) {
        this.stageHtmlVideoEl.muted = false;
      }
    }
    this.nativeAudio.setVolume(clamped);
    this.ytController.setVolume(clamped);
    if (this.stageHtmlVideoEl) {
      this.stageHtmlVideoEl.volume = clamped / 100;
    }
  }

  toggleMute(): void {
    const nextMuted = !this.muted();
    this.muted.set(nextMuted);
    this.nativeAudio.setMuted(nextMuted);
    this.ytController.setMuted(nextMuted);
    if (this.stageHtmlVideoEl && !this.stageVideoAudioMasterMode) {
      this.stageHtmlVideoEl.muted = nextMuted;
    }
  }

  toggleShuffle(): void {
    this.shuffle.update((s) => !s);
  }

  cycleRepeat(): void {
    this.repeat.update((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
  }

  openStage(mode?: 'music' | 'video'): void {
    const active = this.currentTrack();
    if (!active) return;
    this.stageOpen.set(true);
    if (mode) this.setStageMode(mode);
    this.upgradeTrackCoverAsync(active);
  }

  closeStage(): void {
    this.stageOpen.set(false);
  }

  toggleLyrics(): void {
    const active = this.currentTrack();
    if (!active) return;
    if (!this.stageOpen()) {
      this.stageOpen.set(true);
      this.lyricsOpen.set(true);
      this.upgradeTrackCoverAsync(active);
      return;
    }
    this.lyricsOpen.update((open) => !open);
  }

  setLyricsOpen(open: boolean): void {
    this.lyricsOpen.set(open);
  }

  setVideoLyricsMode(mode: 'split' | 'subtitle'): void {
    this.videoLyricsMode.set(mode);
  }

  setStageMode(mode: 'music' | 'video'): void {
    const active = this.currentTrack();
    if (!active) return;
    const prev = this.stageMode();
    if (prev === mode && mode === 'music') return;

    // Capture exact real playback intent BEFORE mutating anything
    const wasPlaying = this.isPlaying();
    this.userWantsPlay = wasPlaying;
    this.stageSwitchIntentWasPlaying = wasPlaying;

    this.stageMode.set(mode);
    if (mode === 'video') this.stageOpen.set(true);

    if (!this.hasStartedPlayback()) return;

    if (mode === 'video') {
      // Cancel any in-flight Video -> Music transition cleanly
      const tx = this.switchMachine.beginTransition('buffering-video');

      // RULE A (Unified Single Engine — 0ms instant reveal!):
      // If direct H.264/HLS `<video>` is ALREADY loaded & ready for this track (kept playing during Music mode),
      // simply reveal it immediately with ZERO reload, ZERO seek, ZERO audio drop!
      if (
        this.stageVideoReady() &&
        this.stageVideoTrackId() === active.id &&
        Boolean(this.stageVideoUrl()) &&
        !this.stageVideoFallbackToYoutube()
      ) {
        this.switchMachine.settlePhase('active-video-direct', tx);
        return;
      }

      // If YouTube iframe fallback is STILL actively playing this track's official video, reveal immediately (0ms)!
      if (this.activeEngine() === 'youtube' && this.stageVideoFallbackToYoutube() && this.stageVideoReady()) {
        this.switchMachine.settlePhase('active-video-youtube', tx);
        return;
      }

      if (prev === 'video' && this.stageVideoLoading()) {
        return;
      }

      // Zero-drop switch: NEVER pause or stop the active audio stream while pre-buffering video!
      this.primeStageVideoGesture(wasPlaying);
      void this.startStageVideoPipeline(active, this.playSeq, wasPlaying);
      return;
    }

    // Switching Video -> Music:
    if (mode === 'music' && prev === 'video') {
      const exactSec = this.getPreciseCurrentTimeMs() / 1000;
      const seq = this.playSeq;

      // RULE A (Unified Single `<video>` Engine — 0ms switch, ZERO silence, ZERO network request!):
      // When the direct H.264/HLS `<video>` stream is active for this track, DO NOT tear it down or swap engines!
      // Keep that SAME single `<video>` playing uninterrupted in the background while the Album Cover covers it visually.
      if (
        (this.activeEngine() === 'html-video' || this.stageVideoAudioMasterMode) &&
        this.stageVideoReady() &&
        Boolean(this.stageVideoUrl()) &&
        !this.stageVideoFallbackToYoutube()
      ) {
        this.switchMachine.settlePhase('active-video-direct');
        return;
      }

      // If `<audio>` is already the active engine (e.g. still pre-buffering video before handoff) -> cancel video cleanly!
      if (this.activeEngine() === 'native') {
        this.releaseStageHtmlVideo();
        this.stageVideoFallbackToYoutube.set(false);
        this.switchMachine.settlePhase('active-audio');
        return;
      }

      // RULE B (YouTube `<iframe>` fallback -> Music via Deterministic Audible-Proof Handoff):
      // 1. NEVER kill or shrink YouTube to 1x1px! StageMediaViewport keeps YouTube at 240x135 opacity-0.01 behind the Album Cover.
      // 2. Keep `activeEngine === 'youtube'` playing uninterrupted while verifying `<audio>` MUTED in the background.
      // 3. Swap ONLY if `<audio>` proves real monotonic decoding (`readyState >= 3`, `!paused`, `>= 180ms` advance after seek).
      // 4. If `<audio>` fails proof or expires, abort silently and let YouTube continue playing Music mode with ZERO silence!
      if (!wasPlaying) {
        this.switchMachine.cancelPending();
        this.stageVideoFallbackToYoutube.set(false);
        this.stageVideoReady.set(false);
        this.stageVideoLoading.set(false);
        this.ytController.deactivateSilent();
        if (this.nativeAudio.hasSourceForTrack(active.id)) {
          this.activeEngine.set('native');
          this.backgroundReady.set(true);
          this.qualityLabel.set('HQ Audio');
          this.nativeAudio.setVolume(this.volume());
          this.nativeAudio.setMuted(this.muted());
          this.nativeAudio.seekTo(exactSec);
          this.nativeAudio.pause();
          this.currentTime.set(exactSec);
          this.isPlaying.set(false);
          this.mediaSession.setPlaybackState('paused');
          this.mediaSession.syncPosition(exactSec, this.duration(), true, 1);
          this.switchMachine.settlePhase('active-audio');
        } else {
          this.isPlaying.set(false);
          this.mediaSession.setPlaybackState('paused');
          this.switchMachine.settlePhase('idle');
        }
        return;
      }

      const tx = this.switchMachine.beginTransition('switching-to-music');
      void this.upgradeYoutubeToNativeAudioSafely(active, exactSec, seq, tx);
    }
  }

  /**
   * Zero-Drop YouTube -> Native `<audio>` Background Upgrade (Audible-Proof State Machine).
   *
   * YouTube stays `activeEngine = 'youtube'` playing seamlessly behind the opaque Album Cover
   * during the entire check. Native `<audio>` is verified MUTED so it never causes double-echo
   * or iOS AudioSession interruption. Only after `PlaybackSwitchMachine.waitForAudibleProof()`
   * confirms monotonic decoding (`>= 180ms` advance + `readyState >= 3`) does ownership swap.
   * If verification fails for any reason, `<audio>` pauses silently and YouTube keeps playing
   * uninterrupted — eliminating 100% of audio drops, frozen timelines, and ghost lyrics.
   */
  private async upgradeYoutubeToNativeAudioSafely(
    track: Track,
    exactSec: number,
    seq: number,
    tx: number,
  ): Promise<void> {
    const isStillValid = () =>
      seq === this.playSeq &&
      this.stageMode() === 'music' &&
      this.switchMachine.isCurrent(tx) &&
      this.activeEngine() === 'youtube';

    const audioEl = this.nativeAudio.getAudioElement();
    if (!audioEl || !isStillValid()) return;

    // Attempt 1: Resume already-buffered `<audio>` for THIS exact track (synchronous tap gesture stack)
    if (this.nativeAudio.hasSourceForTrack(track.id)) {
      const startedMuted = await this.nativeAudio.startMutedBackgroundResume(exactSec, this.volume());
      if (!isStillValid()) {
        this.nativeAudio.pause();
        return;
      }
      if (startedMuted) {
        const proof = await this.switchMachine.waitForAudibleProof(audioEl, {
          minAdvanceSec: 0.18,
          timeoutMs: 1900,
          waitForSeek: true,
          isStillValid,
        });
        if (proof.proven && isStillValid()) {
          this.commitVerifiedNativeSwap(track, seq, tx);
          return;
        }
      }
      // Buffered source went stale/EOF while watching Video -> pause cleanly before trying fresh stream
      this.nativeAudio.pause();
    }

    if (!isStillValid()) return;

    // Attempt 2: Resolve a fresh audio stream silently while YouTube keeps singing seamlessly
    const resolved = await this.musicEngine.resolveStream(track);
    if (!isStillValid()) return;

    if (resolved?.streamUrl) {
      const liveSec = this.getPreciseCurrentTimeMs() / 1000;
      const startAt = liveSec > 0.5 ? liveSec : exactSec;
      const isHls = resolved.mode === 'hls_audio' || resolved.streamUrl.includes('.m3u8');
      const started = await this.nativeAudio.playStream({
        trackId: track.id,
        url: resolved.streamUrl,
        isHls,
        startSeconds: startAt,
        volume: this.volume(),
        muted: this.muted(),
        silentVerify: true,
        autoPlay: true,
        isStillCurrent: isStillValid,
      });

      if (!isStillValid()) {
        this.nativeAudio.pause();
        return;
      }

      if (started) {
        const proof = await this.switchMachine.waitForAudibleProof(audioEl, {
          minAdvanceSec: 0.18,
          timeoutMs: 2800,
          waitForSeek: startAt > 0.5,
          isStillValid,
        });
        if (proof.proven && isStillValid()) {
          this.commitVerifiedNativeSwap(track, seq, tx);
          return;
        }
      }

      this.nativeAudio.pause();
    }

    // Native `<audio>` could not prove live decoding -> keep YouTube playing Music mode seamlessly (0ms silence!)
    if (isStillValid()) {
      this.switchMachine.settlePhase('active-video-youtube', tx);
    }
  }

  /**
   * Atomically hands playback ownership from YouTube `<iframe>` to an already-proven `<audio>` stream,
   * with a 100ms post-unmute safety check that automatically restores YouTube if a strict mobile
   * browser blocks unmuting after an async stream lookup.
   */
  private commitVerifiedNativeSwap(track: Track, seq: number, tx: number): void {
    if (seq !== this.playSeq || this.stageMode() !== 'music' || !this.switchMachine.isCurrent(tx)) {
      this.nativeAudio.pause();
      return;
    }

    // Re-align within 0.25s if drift occurred during verification
    const ytSec = this.ytController.getCurrentTimeSec();
    const audioSec = this.nativeAudio.getCurrentTimeSec();
    if (ytSec > 0.5 && Math.abs(audioSec - ytSec) > 0.65) {
      this.nativeAudio.seekTo(ytSec);
    }

    // Atomic single-tick handoff: silence YouTube + promote verified `<audio>` to audible
    this.stageVideoFallbackToYoutube.set(false);
    this.stageVideoReady.set(false);
    this.stageVideoLoading.set(false);
    this.ytController.deactivateSilent();

    const audibleOk = this.nativeAudio.promoteMutedToAudible(this.volume(), this.muted());
    this.activeEngine.set('native');
    this.backgroundReady.set(true);
    this.qualityLabel.set('HQ Audio');
    this.isPlaying.set(true);
    this.isBuffering.set(false);
    const t = this.nativeAudio.getCurrentTimeSec() || ytSec;
    this.currentTime.set(t);
    this.mediaSession.setPlaybackState('playing');
    this.mediaSession.syncPosition(t, this.duration(), true);
    this.switchMachine.settlePhase('active-audio', tx);

    // Post-Unmute Safety Net: verify 110ms later that the browser did NOT auto-pause `<audio>` on unmute
    window.setTimeout(() => {
      if (seq !== this.playSeq || this.activeEngine() !== 'native' || !this.userWantsPlay) return;
      if (!audibleOk || this.nativeAudio.isPaused()) {
        void this.nativeAudio.resume().then((resumed) => {
          if (!resumed && seq === this.playSeq && this.activeEngine() === 'native' && this.userWantsPlay) {
            // Instant rollback to YouTube at the exact second — never leave user in silence!
            this.fallbackToYoutube(track, this.currentTime(), seq);
          }
        });
      }
    }, 110);
  }

  /**
   * Synchronously unlocks the persistently mounted `<video>` element inside the user's tap handler
   * so iOS Safari allows `.play()` once the async single-shot stream bundle returns.
   */
  private primeStageVideoGesture(wasPlaying: boolean): void {
    const vid = this.persistentStageVideoEl;
    if (!vid) return;
    try {
      vid.playsInline = true;
      vid.setAttribute('playsinline', '');
      vid.setAttribute('webkit-playsinline', 'true');
      vid.muted = true;
      if (wasPlaying && !vid.src) {
        vid.load();
        const primePromise = vid.play();
        if (primePromise && typeof primePromise.catch === 'function') {
          primePromise.catch(() => {
            // Expected on empty src; still registers gesture intent on WebKit
          });
        }
      }
    } catch {
      // Ignore sync prime errors
    }
  }

  /**
   * Called by the Stage `<video>` element on `loadeddata` / `canplay`.
   * Executes the exact-millisecond zero-drop audio-to-video handoff ONLY once real decoded video pixels exist (`videoWidth > 0`).
   */
  onStageHtmlVideoFrameReady(videoEl: HTMLVideoElement, allowCurrentDataFallback = false): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.stageMode() !== 'video') return;
    const expectedUrl = this.stageVideoUrl();
    if (!expectedUrl) return;
    if (!videoEl.src && !this.stageHlsInstance) return;
    if (videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return;
    if (this.stageHtmlVideoHandedOffSrc === expectedUrl && this.stageVideoReady()) return;

    // Require HAVE_FUTURE_DATA (readyState >= 3) before revealing video to guarantee zero stutter/black flash.
    // On mobile Safari where `loadeddata` (readyState === 2) may precede `canplay`, arm a brief 280ms fallback.
    if (videoEl.readyState < 3 && !allowCurrentDataFallback) {
      if (videoEl.readyState >= 2 && this.stageVideoReadyFallbackTimer === null) {
        const expectedPipe = this.videoPipelineSeq;
        this.stageVideoReadyFallbackTimer = window.setTimeout(() => {
          this.stageVideoReadyFallbackTimer = null;
          if (expectedPipe === this.videoPipelineSeq && this.stageMode() === 'video') {
            this.onStageHtmlVideoFrameReady(videoEl, true);
          }
        }, 280);
      }
      return;
    }

    this.clearStageVideoTimers();
    this.stageHtmlVideoHandedOffSrc = expectedUrl;
    this.stageHtmlVideoEl = videoEl;
    this.bindStageHtmlVideoListeners(videoEl);

    const seq = this.playSeq;
    const exactSec = this.getPreciseCurrentTimeMs() / 1000;
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : this.duration();
    const targetSec = dur > 0 ? Math.max(0, Math.min(exactSec, Math.max(0, dur - 0.25))) : Math.max(0, exactSec);

    const finalizeHandoff = async () => {
      if (seq !== this.playSeq || this.stageMode() !== 'video' || this.stageVideoUrl() !== expectedUrl) {
        return;
      }
      // Re-sample exact audio timestamp right before swap to keep sync within ~40ms
      const liveSec = this.getPreciseCurrentTimeMs() / 1000;
      if (Math.abs(videoEl.currentTime - liveSec) > 0.35 && Number.isFinite(liveSec)) {
        try {
          videoEl.currentTime = dur > 0 ? Math.min(liveSec, Math.max(0, dur - 0.2)) : liveSec;
        } catch {
          // Ignore seek clamp race
        }
      }

      videoEl.volume = Math.max(0, Math.min(1, this.volume() / 100));
      videoEl.muted = this.muted();

      const shouldPlay = this.userWantsPlay && (this.stageSwitchIntentWasPlaying || this.isPlaying());

      if (shouldPlay) {
        let playSucceeded = false;
        try {
          await videoEl.play();
          playSucceeded = !videoEl.paused;
        } catch {
          // Mobile Safari fallback if unmuted gesture expired during network lookup:
          // Play `<video>` muted. If `<audio>` is already playing seamlessly, keep `<audio>` as Audio Master
          // and drift-lock the muted `<video>` to it — ZERO audio interruption, ZERO mute prompt!
          videoEl.muted = true;
          try {
            await videoEl.play();
            playSucceeded = !videoEl.paused;
            if (playSucceeded) {
              if (this.activeEngine() === 'native' && this.isPlaying()) {
                this.stageVideoAudioMasterMode = true;
                this.stageVideoFallbackToYoutube.set(false);
                this.stageVideoLoading.set(false);
                this.stageVideoReady.set(true);
                this.qualityLabel.set(this.stageVideoMime() === 'hls' ? 'H.264 HLS' : 'H.264 Video');
                this.isBuffering.set(false);
                return;
              }
              if (!this.muted()) {
                videoEl.muted = false;
                if (videoEl.paused) {
                  videoEl.muted = true;
                  await videoEl.play().catch(() => undefined);
                  playSucceeded = !videoEl.paused;
                }
              }
            }
          } catch {
            playSucceeded = false;
          }
        }

        if (!playSucceeded) {
          // Keep background audio untouched while failing over to alternate H.264 stream / fallback
          this.handleStageHtmlVideoFailure(seq);
          return;
        }
      } else {
        videoEl.pause();
      }

      if (seq !== this.playSeq || this.stageMode() !== 'video' || this.stageVideoUrl() !== expectedUrl) {
        videoEl.pause();
        return;
      }

      // Clean audio-to-video swap: pause background <audio> (keep source buffered for instant return to Music!)
      this.stageVideoAudioMasterMode = false;
      this.nativeAudio.pause();
      this.ytController.deactivateSilent();
      this.activeEngine.set('html-video');
      this.backgroundReady.set(true);
      this.qualityLabel.set(this.stageVideoMime() === 'hls' ? 'H.264 HLS' : 'H.264 Video');
      this.stageVideoFallbackToYoutube.set(false);
      this.stageVideoLoading.set(false);
      this.stageVideoReady.set(true);
      this.isBuffering.set(false);
      // Truthful UI state strictly mirrors real HTMLVideoElement state
      const actuallyPlaying = !videoEl.paused && !videoEl.ended;
      this.isPlaying.set(actuallyPlaying);
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        this.duration.set(Math.floor(videoEl.duration));
      }
      this.currentTime.set(videoEl.currentTime || liveSec);
      this.mediaSession.setPlaybackState(actuallyPlaying ? 'playing' : 'paused');
      this.mediaSession.syncPosition(
        videoEl.currentTime || liveSec,
        this.duration(),
        true,
        videoEl.playbackRate || 1,
      );
    };

    if (targetSec > 0.5 && Math.abs(videoEl.currentTime - targetSec) > 0.35) {
      let settled = false;
      const runOnce = () => {
        if (settled) return;
        settled = true;
        void finalizeHandoff();
      };
      videoEl.addEventListener('seeked', runOnce, {once: true});
      window.setTimeout(runOnce, 220);
      try {
        videoEl.currentTime = targetSec;
      } catch {
        runOnce();
      }
    } else {
      void finalizeHandoff();
    }
  }

  onStageHtmlVideoError(videoEl: HTMLVideoElement): void {
    // Ignore spurious error events fired when we clear `src` during teardown
    if (!this.stageVideoUrl()) return;
    if (videoEl !== this.stageHtmlVideoEl && videoEl !== this.persistentStageVideoEl) return;
    if (this.stageMode() !== 'video') return;
    this.handleStageHtmlVideoFailure(this.playSeq);
  }

  private handleStageHtmlVideoFailure(seq: number): void {
    if (seq !== this.playSeq || this.stageMode() !== 'video') return;

    // If we have an alternate direct H.264 stream (e.g. MP4 backup if HLS failed, or HLS backup if MP4 failed), try it BEFORE YouTube iframe!
    const alt = this.stageAlternateStream;
    if (alt) {
      this.stageAlternateStream = null;
      this.destroyStageHls();
      this.stageHtmlVideoHandedOffSrc = null;
      this.stageVideoUrl.set(alt.url);
      this.stageVideoMime.set(alt.isHls ? 'hls' : 'mp4');
      void this.attachDirectVideoToStageElement(
        alt.url,
        alt.isHls,
        alt.qualityLabel,
        seq,
        this.videoPipelineSeq,
      );
      return;
    }

    const fallbackId = this.pendingYoutubeFallbackTrackId;
    this.releaseStageHtmlVideo();
    if (fallbackId && this.isYoutubeVideoId(fallbackId)) {
      this.activateZeroDropYoutubeVideoFallback(fallbackId, seq);
    } else {
      this.stageVideoLoading.set(false);
      this.showNotice('Official video stream unavailable — continuing seamless audio.');
    }
  }

  private bindStageHtmlVideoListeners(videoEl: HTMLVideoElement): void {
    this.unbindStageHtmlVideoListeners();

    const onPlaying = () => {
      if (this.stageVideoAudioMasterMode && this.activeEngine() === 'native' && this.stageHtmlVideoEl === videoEl) {
        if (!this.isPlaying()) {
          this.userWantsPlay = true;
          void this.nativeAudio.resume();
        }
        return;
      }
      if (this.activeEngine() !== 'html-video' || this.stageHtmlVideoEl !== videoEl) return;
      this.consecutiveAutoSkips = 0;
      this.clearStallGuard();
      this.isPlaying.set(true);
      this.isBuffering.set(false);
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        this.duration.set(Math.floor(videoEl.duration));
      }
      this.mediaSession.setPlaybackState('playing');
      this.mediaSession.syncPosition(
        videoEl.currentTime || 0,
        this.duration(),
        true,
        videoEl.playbackRate || 1,
      );
      this.prefetchNextInQueue();
    };

    const onPause = () => {
      if (
        this.stageVideoAudioMasterMode &&
        this.activeEngine() === 'native' &&
        this.stageHtmlVideoEl === videoEl &&
        !videoEl.ended
      ) {
        if (this.isPlaying()) {
          this.userWantsPlay = false;
          this.nativeAudio.pause();
        }
        return;
      }
      if (this.activeEngine() !== 'html-video' || this.stageHtmlVideoEl !== videoEl || videoEl.ended) {
        return;
      }
      this.clearStallGuard();
      this.isPlaying.set(false);
      this.isBuffering.set(false);
      this.mediaSession.setPlaybackState('paused');
    };

    const onWaiting = () => {
      if (this.activeEngine() !== 'html-video' || this.stageHtmlVideoEl !== videoEl) return;
      this.isBuffering.set(true);
    };

    const onTimeUpdate = () => {
      if (this.activeEngine() !== 'html-video' || this.stageHtmlVideoEl !== videoEl) return;
      const t = Number.isFinite(videoEl.currentTime) && videoEl.currentTime >= 0 ? videoEl.currentTime : 0;
      const d = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? Math.floor(videoEl.duration) : 0;
      this.currentTime.set(t);
      if (d > 0) this.duration.set(d);
      this.mediaSession.syncPosition(t, this.duration(), false, videoEl.playbackRate || 1);
      this.maybePrefetchNextTrackVideoAt5Sec(t);
    };

    const onSeekOrRate = () => {
      if (this.activeEngine() !== 'html-video' || this.stageHtmlVideoEl !== videoEl) return;
      const t = Number.isFinite(videoEl.currentTime) && videoEl.currentTime >= 0 ? videoEl.currentTime : 0;
      const d = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? Math.floor(videoEl.duration) : this.duration();
      this.currentTime.set(t);
      if (d > 0) this.duration.set(d);
      this.mediaSession.syncPosition(t, this.duration(), true, videoEl.playbackRate || 1);
    };

    const onEnded = () => {
      if (this.activeEngine() !== 'html-video' || this.stageHtmlVideoEl !== videoEl) return;
      this.clearStallGuard();
      this.isPlaying.set(false);
      this.autoAdvanceNext();
    };

    videoEl.addEventListener('playing', onPlaying);
    videoEl.addEventListener('pause', onPause);
    videoEl.addEventListener('waiting', onWaiting);
    videoEl.addEventListener('timeupdate', onTimeUpdate);
    videoEl.addEventListener('seeked', onSeekOrRate);
    videoEl.addEventListener('ratechange', onSeekOrRate);
    videoEl.addEventListener('loadedmetadata', onSeekOrRate);
    videoEl.addEventListener('ended', onEnded);

    this.stageHtmlVideoListenersCleanup = () => {
      videoEl.removeEventListener('playing', onPlaying);
      videoEl.removeEventListener('pause', onPause);
      videoEl.removeEventListener('waiting', onWaiting);
      videoEl.removeEventListener('timeupdate', onTimeUpdate);
      videoEl.removeEventListener('seeked', onSeekOrRate);
      videoEl.removeEventListener('ratechange', onSeekOrRate);
      videoEl.removeEventListener('loadedmetadata', onSeekOrRate);
      videoEl.removeEventListener('ended', onEnded);
    };
  }

  private unbindStageHtmlVideoListeners(): void {
    if (this.stageHtmlVideoListenersCleanup) {
      this.stageHtmlVideoListenersCleanup();
      this.stageHtmlVideoListenersCleanup = null;
    }
  }

  private destroyStageHls(): void {
    if (this.stageHlsInstance) {
      try {
        this.stageHlsInstance.destroy();
      } catch {
        // Ignore hls.js destroy error
      }
      this.stageHlsInstance = null;
    }
  }

  private async loadStageHlsCtor(): Promise<typeof Hls | null> {
    if (!this.stageHlsCtorPromise) {
      this.stageHlsCtorPromise = import('hls.js')
        .then((mod) => mod.default)
        .catch(() => null);
    }
    return this.stageHlsCtorPromise;
  }

  private clearStageVideoTimers(): void {
    if (this.stageVideoLoadTimer !== null) {
      window.clearTimeout(this.stageVideoLoadTimer);
      this.stageVideoLoadTimer = null;
    }
    if (this.stageVideoReadyFallbackTimer !== null) {
      window.clearTimeout(this.stageVideoReadyFallbackTimer);
      this.stageVideoReadyFallbackTimer = null;
    }
  }

  /**
   * Immediately aborts any in-flight video resolution and releases the `<video>` element's decoder
   * buffer (`src = ''`, `load()`) while keeping the persistent DOM element reference intact for instant re-use.
   */
  releaseStageHtmlVideo(): void {
    this.clearStageVideoTimers();
    this.stageVideoAudioMasterMode = false;
    if (this.videoResolveAbort) {
      this.videoResolveAbort.abort();
      this.videoResolveAbort = null;
    }
    this.videoPipelineSeq++;
    this.unbindStageHtmlVideoListeners();
    this.destroyStageHls();
    this.stageHtmlVideoHandedOffSrc = null;
    this.stageAlternateStream = null;
    this.pendingStageLoad = null;
    this.pendingYoutubeFallbackTrackId = null;

    const el = this.stageHtmlVideoEl ?? this.persistentStageVideoEl;
    if (el) {
      if (this.activeHtmlVideoEl === el) {
        this.activeHtmlVideoEl = null;
      }
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {
        // Ignore teardown errors
      }
    }

    this.stageVideoUrl.set(null);
    this.stageVideoMime.set(null);
    this.stageVideoTrackId.set(null);
    this.stageVideoReady.set(false);
    this.stageVideoLoading.set(false);
  }

  private async attachDirectVideoToStageElement(
    url: string,
    isHls: boolean,
    qualityLabel: string,
    seq: number,
    pipeSeq: number,
  ): Promise<void> {
    const videoEl = this.persistentStageVideoEl;
    if (!videoEl) {
      this.pendingStageLoad = {url, isHls, qualityLabel};
      return;
    }

    if (seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq || this.stageMode() !== 'video') {
      return;
    }

    this.clearStageVideoTimers();
    this.destroyStageHls();
    this.stageHtmlVideoEl = videoEl;
    videoEl.playsInline = true;
    videoEl.muted = true; // Stay muted during pre-buffer while background <audio> keeps playing

    // Guard against silent Safari HLS stalls: fail over automatically to guaranteed progressive H.264 (`itag 18`) after 4.5s
    this.stageVideoLoadTimer = window.setTimeout(() => {
      this.stageVideoLoadTimer = null;
      if (
        seq === this.playSeq &&
        pipeSeq === this.videoPipelineSeq &&
        this.stageMode() === 'video' &&
        !this.stageVideoReady()
      ) {
        this.handleStageHtmlVideoFailure(seq);
      }
    }, 4500);

    const canNativeHls = videoEl.canPlayType('application/vnd.apple.mpegurl') !== '';

    if (!isHls || canNativeHls) {
      try {
        videoEl.src = url;
        videoEl.load();
      } catch {
        this.handleStageHtmlVideoFailure(seq);
      }
      return;
    }

    const HlsCtor = await this.loadStageHlsCtor();
    if (seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq || this.stageMode() !== 'video') {
      return;
    }
    if (!HlsCtor || !HlsCtor.isSupported()) {
      this.handleStageHtmlVideoFailure(seq);
      return;
    }

    const hls = new HlsCtor({
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 20,
      maxBufferLength: 30,
      maxMaxBufferLength: 60,
      startPosition: Math.max(0, this.getPreciseCurrentTimeMs() / 1000),
    });
    this.stageHlsInstance = hls;

    hls.on(HlsCtor.Events.ERROR, (_event, data) => {
      if (seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq || this.stageMode() !== 'video') {
        return;
      }
      if (data.fatal) {
        if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          this.handleStageHtmlVideoFailure(seq);
        }
      }
    });

    hls.loadSource(url);
    hls.attachMedia(videoEl);
  }

  private async startStageVideoPipeline(
    track: Track,
    seq: number,
    wasPlaying = true,
  ): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;

    // Abort any stale previous video resolve immediately (prevents RAM/network buildup on rapid skips)
    this.releaseStageHtmlVideo();
    this.stageSwitchIntentWasPlaying = wasPlaying;

    const ac = new AbortController();
    this.videoResolveAbort = ac;
    const pipeSeq = ++this.videoPipelineSeq;

    this.stageVideoLoading.set(true);
    this.stageVideoReady.set(false);
    this.stageVideoFallbackToYoutube.set(false);

    try {
      // Single-Shot Resolution: fetches Official Music Video match + signed H.264 HLS (.m3u8) + progressive H.264 MP4 in ONE round-trip!
      const bundle = await this.musicEngine.resolveOfficialVideoBundle(track, ac.signal);
      if (ac.signal.aborted || seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq || this.stageMode() !== 'video') {
        return;
      }

      const key = this.mirrorKeyFor(track);
      let officialVideoId: string | null = null;
      if (bundle?.officialTrack && this.isYoutubeVideoId(bundle.officialTrack.videoId)) {
        officialVideoId = bundle.officialTrack.videoId;
        this.rememberOfficialVideoId(key, officialVideoId);
      } else if (bundle?.directVideo?.videoId && this.isYoutubeVideoId(bundle.directVideo.videoId)) {
        officialVideoId = bundle.directVideo.videoId;
      } else {
        officialVideoId = await this.resolveOfficialVideoIdForTrack(track, ac.signal);
      }

      if (ac.signal.aborted || seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq || this.stageMode() !== 'video') {
        return;
      }
      if (!officialVideoId) {
        this.stageVideoLoading.set(false);
        this.showNotice('Official music video unavailable — continuing audio.');
        return;
      }

      this.pendingYoutubeFallbackTrackId = officialVideoId;

      let directBundle: CachedDirectVideoBundle | null = null;
      if (bundle?.directVideo && (bundle.directVideo.hlsUrl || bundle.directVideo.mp4Url)) {
        directBundle = {
          hlsUrl: bundle.directVideo.hlsUrl,
          mp4Url: bundle.directVideo.mp4Url,
          qualityLabel: bundle.directVideo.qualityLabel || '720p',
          expiresAt: bundle.directVideo.expiresAtMs || Date.now() + 210_000,
        };
        if (this.h264StreamCache.size >= 40) {
          const oldest = this.h264StreamCache.keys().next().value;
          if (oldest !== undefined) this.h264StreamCache.delete(oldest);
        }
        this.h264StreamCache.set(officialVideoId, directBundle);
      } else {
        // Fallback secondary resolve only if single-shot returned no direct video
        directBundle = await this.resolveStrictH264Stream(officialVideoId, track, ac.signal);
      }

      if (ac.signal.aborted || seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq || this.stageMode() !== 'video') {
        return;
      }

      if (directBundle && (directBundle.hlsUrl || directBundle.mp4Url)) {
        const videoEl = this.persistentStageVideoEl;
        const canNativeHls = Boolean(videoEl && videoEl.canPlayType('application/vnd.apple.mpegurl') !== '');

        // iOS/macOS Safari -> prefer native H.264 HLS (.m3u8) for <400ms start & native Apple PiP, fallback to MP4.
        // Chrome/Android/Desktop -> prefer progressive H.264 MP4 first (zero JS overhead), fallback to HLS via lazy hls.js.
        let primary: {url: string; isHls: boolean; qualityLabel: string};
        let alternate: {url: string; isHls: boolean; qualityLabel: string} | null = null;

        if (canNativeHls && directBundle.hlsUrl) {
          primary = {url: directBundle.hlsUrl, isHls: true, qualityLabel: `${directBundle.qualityLabel} HLS`};
          if (directBundle.mp4Url) {
            alternate = {url: directBundle.mp4Url, isHls: false, qualityLabel: `${directBundle.qualityLabel} H.264`};
          }
        } else if (directBundle.mp4Url) {
          primary = {url: directBundle.mp4Url, isHls: false, qualityLabel: `${directBundle.qualityLabel} H.264`};
          if (directBundle.hlsUrl) {
            alternate = {url: directBundle.hlsUrl, isHls: true, qualityLabel: `${directBundle.qualityLabel} HLS`};
          }
        } else {
          primary = {url: directBundle.hlsUrl!, isHls: true, qualityLabel: `${directBundle.qualityLabel} HLS`};
        }

        this.stageAlternateStream = alternate;
        this.stageVideoTrackId.set(track.id);
        this.stageVideoMime.set(primary.isHls ? 'hls' : 'mp4');
        this.stageVideoUrl.set(primary.url);
        await this.attachDirectVideoToStageElement(
          primary.url,
          primary.isHls,
          primary.qualityLabel,
          seq,
          pipeSeq,
        );
        return;
      }

      // No direct H.264 HLS or MP4 stream available -> zero-drop fallback to YouTube iframe
      this.activateZeroDropYoutubeVideoFallback(officialVideoId, seq);
    } catch {
      if (ac.signal.aborted || seq !== this.playSeq || pipeSeq !== this.videoPipelineSeq) return;
      this.stageVideoLoading.set(false);
    }
  }

  private activateZeroDropYoutubeVideoFallback(videoId: string, seq: number): void {
    if (seq !== this.playSeq || this.stageMode() !== 'video') return;
    this.stageVideoFallbackToYoutube.set(true);
    this.stageVideoReady.set(false);
    this.stageVideoLoading.set(true);
    const resumeAt = Math.floor(this.getPreciseCurrentTimeMs() / 1000);
    // Pre-buffer muted if native audio is still playing, then hand off in ytController.onPlaying!
    const keepAudioWarm = this.activeEngine() === 'native' && this.isPlaying();
    if (!keepAudioWarm) {
      this.nativeAudio.pause();
      this.activeEngine.set('youtube');
      this.backgroundReady.set(false);
      this.qualityLabel.set('YouTube Video');
    }
    this.ytController.loadVideo(
      videoId,
      resumeAt,
      keepAudioWarm ? 0 : this.volume(),
      keepAudioWarm ? true : this.muted(),
    );
  }

  private async resolveOfficialVideoIdForTrack(
    track: Track,
    signal: AbortSignal,
  ): Promise<string | null> {
    const key = this.mirrorKeyFor(track);
    const cached = this.officialVideoIdCache.get(key);
    if (cached && this.isYoutubeVideoId(cached)) {
      return cached;
    }

    // If the track itself is already a verified official music video (and NOT an art_track / fan lyrics upload), keep it
    const isAlreadyOfficialVideo =
      this.isYoutubeVideoId(track.videoId) &&
      track.sourceKind === 'official_video' &&
      !FAN_LYRICS_TITLE_RE.test(track.title);
    if (isAlreadyOfficialVideo) {
      this.rememberOfficialVideoId(key, track.videoId);
      return track.videoId;
    }

    // Otherwise run strict Official Music Video lookup (Official Artist Channel / VEVO / Clip Officiel / ±8s duration / rejects fan lyrics)
    const official = await this.musicEngine.resolveOfficialVideo(track, signal);
    if (signal.aborted) return null;

    if (official && this.isYoutubeVideoId(official.videoId)) {
      this.rememberOfficialVideoId(key, official.videoId);
      return official.videoId;
    }

    if (this.isYoutubeVideoId(track.videoId)) {
      return track.videoId;
    }

    return null;
  }

  private async resolveStrictH264Stream(
    videoId: string,
    track: Track,
    signal: AbortSignal,
  ): Promise<CachedDirectVideoBundle | null> {
    const cached = this.h264StreamCache.get(videoId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }

    try {
      const resp = await fetch('/api/downloads/resolve', {
        method: 'POST',
        signal,
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
          mode: 'video',
          codecPreference: 'h264',
          preferredQuality: '720p',
          hintTitle: track.title,
          hintArtist: track.artist,
        }),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as UniversalResolveResponse;
      if (!data || data.kind === 'collection') return null;

      const media = data as MediaManifest;
      const picked = this.pickStrictProgressiveH264Variant(media);
      const hlsUrl = media.hlsStreamToken
        ? `/api/downloads/stream?token=${encodeURIComponent(media.hlsStreamToken)}&inline=1`
        : null;
      const mp4Url = picked?.streamToken
        ? `/api/downloads/stream?token=${encodeURIComponent(picked.streamToken)}&inline=1`
        : null;

      if (!hlsUrl && !mp4Url) return null;

      const entry: CachedDirectVideoBundle = {
        hlsUrl,
        mp4Url,
        qualityLabel: picked?.qualityLabel || '720p',
        expiresAt: Date.now() + 210_000, // 3.5 min (< 5 min token TTL)
      };

      if (this.h264StreamCache.size >= 40) {
        const oldest = this.h264StreamCache.keys().next().value;
        if (oldest !== undefined) this.h264StreamCache.delete(oldest);
      }
      this.h264StreamCache.set(videoId, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private pickStrictProgressiveH264Variant(media: MediaManifest): VideoVariant | null {
    const isSafeInlineH264 = (v?: VideoVariant | null): v is VideoVariant => {
      if (!v || !v.streamToken) return false;
      if (v.requiresMux || !v.hasAudio || v.container !== 'mp4') return false;
      const codecLower = (v.codec || '').toLowerCase();
      if (
        codecLower.includes('vp9') ||
        codecLower.includes('webm') ||
        codecLower.includes('av1') ||
        codecLower.includes('av01') ||
        codecLower.includes('hevc')
      ) {
        return false;
      }
      return v.inlinePlayable === true || v.isH264 === true || codecLower.includes('h.264') || codecLower.includes('avc1');
    };

    if (isSafeInlineH264(media.inlineVideo)) {
      return media.inlineVideo;
    }

    const candidates = (media.videoVariants ?? []).filter(isSafeInlineH264);
    if (candidates.length === 0) return null;

    // Prefer 720p -> 480p -> 360p -> 1080p for fast start & cool mobile thermals
    const order: VideoVariant['resolution'][] = ['720p', '480p', '360p', '1080p', 'SD'];
    for (const res of order) {
      const hit = candidates.find((v) => v.resolution === res);
      if (hit) return hit;
    }
    return candidates[0];
  }

  private rememberOfficialVideoId(key: string, videoId: string): void {
    if (this.officialVideoIdCache.size >= 120) {
      const oldest = this.officialVideoIdCache.keys().next().value;
      if (oldest !== undefined) this.officialVideoIdCache.delete(oldest);
    }
    this.officialVideoIdCache.set(key, videoId);
    const obj: Record<string, string> = {};
    for (const [k, v] of this.officialVideoIdCache.entries()) {
      obj[k] = v;
    }
    this.saveStorage(STORAGE_OFFICIAL_VIDEO, obj);
  }

  toggleQueue(): void {
    this.queueOpen.update((v) => !v);
  }

  addToQueue(track: Track): void {
    this.queue.update((q) => {
      if (q.some((item) => item.id === track.id || item.videoId === track.videoId)) return q;
      return [...q, track];
    });
  }

  removeFromQueue(index: number): void {
    const cur = this.currentIndex();
    this.queue.update((q) => q.filter((_, i) => i !== index));
    if (index < cur) {
      this.currentIndex.set(Math.max(0, cur - 1));
    }
  }

  clearUpNext(): void {
    const active = this.currentTrack();
    if (active) {
      this.queue.set([active]);
      this.currentIndex.set(0);
    }
  }

  syncQueueCovers(enriched: Track[]): void {
    if (!enriched.length) return;
    const map = new Map(enriched.map((t) => [t.videoId, t]));
    this.queue.update((q) =>
      q.map((item) => {
        const hit = map.get(item.videoId);
        if (!hit) return item;
        return {
          ...item,
          thumbnail: hit.thumbnail,
          artworkSource: hit.artworkSource,
          isSquareArt: hit.isSquareArt,
          sourceKind: hit.sourceKind,
          album: hit.album ?? item.album,
          albumId: hit.albumId ?? item.albumId,
          releaseKind: hit.releaseKind ?? item.releaseKind,
        };
      }),
    );
  }

  // ─── Library Actions (Guest Local Storage ⇄ Live Cloud Firestore Sync) ───

  isLiked(videoId: string): boolean {
    return this.likedIds().has(videoId);
  }

  toggleLike(track: Track): void {
    const exists = this.likedTracks().some((t) => t.videoId === track.videoId);
    this.likedTracks.update((list) => {
      const next = exists ? list.filter((t) => t.videoId !== track.videoId) : [track, ...list];
      if (!this.cloud.isSignedIn()) this.saveStorage(STORAGE_LIKED, next);
      return next;
    });
    if (this.cloud.isSignedIn()) {
      void (exists
        ? this.cloud.removeLikedSong(track.videoId)
        : this.cloud.addLikedSong(track)
      ).catch(() => this.showNotice('Could not sync like right now.'));
    }
  }

  async createPlaylist(name: string, initialTrack?: Track): Promise<UserPlaylist | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;

    if (this.cloud.isSignedIn()) {
      try {
        const created = await this.cloud.createPlaylist(trimmed, initialTrack);
        if (created) {
          this.playlists.update((list) =>
            list.some((p) => p.id === created.id) ? list : [created, ...list],
          );
          return created;
        }
      } catch {
        this.showNotice('Could not save playlist to cloud.');
      }
      return null;
    }

    const pl: UserPlaylist = {
      id: `pl-${Date.now()}`,
      name: trimmed,
      createdAt: Date.now(),
      tracks: initialTrack ? [initialTrack] : [],
    };
    this.playlists.update((list) => {
      const next = [pl, ...list];
      this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
    return pl;
  }

  deletePlaylist(playlistId: string): void {
    this.playlists.update((list) => {
      const next = list.filter((p) => p.id !== playlistId);
      if (!this.cloud.isSignedIn()) this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
    if (this.cloud.isSignedIn()) {
      void this.cloud
        .deletePlaylist(playlistId)
        .catch(() => this.showNotice('Could not delete cloud playlist.'));
    }
  }

  addTrackToPlaylist(playlistId: string, track: Track): void {
    this.playlists.update((list) => {
      const next = list.map((pl) => {
        if (pl.id !== playlistId) return pl;
        if (pl.tracks.some((t) => t.videoId === track.videoId)) return pl;
        return {...pl, tracks: [track, ...pl.tracks]};
      });
      if (!this.cloud.isSignedIn()) this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
    if (this.cloud.isSignedIn()) {
      void this.cloud
        .addTrackToPlaylist(playlistId, track)
        .catch(() => this.showNotice('Could not add track to cloud playlist.'));
    }
  }

  removeTrackFromPlaylist(playlistId: string, videoId: string): void {
    this.playlists.update((list) => {
      const next = list.map((pl) => {
        if (pl.id !== playlistId) return pl;
        return {...pl, tracks: pl.tracks.filter((t) => t.videoId !== videoId)};
      });
      if (!this.cloud.isSignedIn()) this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
    if (this.cloud.isSignedIn()) {
      void this.cloud
        .removeTrackFromPlaylist(playlistId, videoId)
        .catch(() => this.showNotice('Could not update cloud playlist.'));
    }
  }

  // ─── Modular Playback Pipeline ────────────────────────────────────

  private startCurrentTrack(startSeconds = 0): void {
    const track = this.currentTrack();
    if (!track) return;

    const seq = ++this.playSeq;
    const trackKey = this.mirrorKeyFor(track);
    if (this.activeMirrorQueue && this.activeMirrorQueue.trackKey !== trackKey) {
      this.activeMirrorQueue = null;
    }

    this.hasStartedPlayback.set(true);
    this.userWantsPlay = true;
    this.currentTime.set(startSeconds);
    this.duration.set(track.durationSec || 210);
    this.isBuffering.set(true);
    this.isPlaying.set(false);
    this.clearStallGuard();
    this.recordRecentlyPlayed(track);
    this.syncMediaSessionTrack(track);
    this.upgradeTrackCoverAsync(track);

    // Always tear down previous <video> decoder & abort stale video resolves on track change (protects RAM/CPU)
    this.switchMachine.beginTransition('idle');
    this.switchMachine.resetClockWatchdog();
    this.releaseStageHtmlVideo();
    this.stageVideoFallbackToYoutube.set(false);
    this.ytController.deactivateSilent();
    this.nativeAudio.stop();
    if (this.activeLocalBlobUrl) {
      this.downloads.revokePlaybackObjectUrl(this.activeLocalBlobUrl);
      this.activeLocalBlobUrl = null;
    }
    this.armStallGuard();

    // If user is already in Video stage when skipping tracks, immediately pre-buffer the Official H.264 video
    // in parallel while native audio starts in <300ms for zero-silence track switching!
    this.nextTrackVideoPrefetchedForId = null;
    if (this.stageMode() === 'video') {
      this.primeStageVideoGesture(true);
      void this.startStageVideoPipeline(track, seq, true);
    }

    void this.downloads.getLocalPlaybackUrl(track).then((localSrc) => {
      if (seq !== this.playSeq) {
        if (localSrc?.objectUrl) {
          this.downloads.revokePlaybackObjectUrl(localSrc.objectUrl);
        }
        return;
      }
      if (localSrc && this.nativeAudio.hasElement()) {
        this.activeLocalBlobUrl = localSrc.objectUrl;
        void this.playNativeStream(
          track,
          {
            schemaVersion: '2.0',
            videoId: track.videoId,
            engine: 'a7-local-pc-disk',
            mode: 'direct_audio',
            source: 'local-pc',
            streamUrl: localSrc.objectUrl,
            mimeType:
              localSrc.ext === 'webm'
                ? 'audio/webm'
                : localSrc.ext === 'mp3'
                  ? 'audio/mpeg'
                  : 'audio/mp4',
            qualityLabel: `Offline · ${localSrc.bitrateLabel}`,
            durationSec: track.durationSec || null,
            backgroundCapable: true,
            expiresAtMs: 0,
            cached: true,
            latencyMs: 0,
          },
          startSeconds,
          seq,
        );
        return;
      }

      void this.musicEngine.resolveStream(track).then((resolved) => {
        if (seq !== this.playSeq) return;
        if (resolved?.streamUrl && this.nativeAudio.hasElement()) {
          // If `/api/music/stream` resolved a real YouTube ID for a synthetic/chart track, patch it silently
          if (!this.isYoutubeVideoId(track.videoId) && this.isYoutubeVideoId(resolved.videoId)) {
            const idx = this.currentIndex();
            this.queue.update((q) =>
              q.map((item, i) => (i === idx ? {...item, videoId: resolved.videoId} : item)),
            );
          }
          void this.playNativeStream(track, resolved, startSeconds, seq);
        } else {
          this.fallbackToYoutube(track, startSeconds, seq);
        }
      });
    });
  }

  private async playNativeStream(
    track: Track,
    resolved: StreamResolution,
    startSeconds: number,
    seq: number,
    autoPlay = true,
  ): Promise<void> {
    if (seq !== this.playSeq || this.activeEngine() === 'html-video') return;
    if (!resolved.streamUrl) {
      this.fallbackToYoutube(track, startSeconds, seq);
      return;
    }

    this.activeEngine.set('native');
    this.backgroundReady.set(true);
    this.qualityLabel.set(resolved.qualityLabel ?? 'HQ Audio');

    const isHls = resolved.mode === 'hls_audio' || resolved.streamUrl.includes('.m3u8');
    const started = await this.nativeAudio.playStream({
      trackId: track.id,
      url: resolved.streamUrl,
      isHls,
      startSeconds,
      volume: this.volume(),
      muted: this.muted(),
      autoPlay,
      isStillCurrent: () => seq === this.playSeq && this.activeEngine() !== 'html-video',
    });

    if (seq !== this.playSeq || this.activeEngine() === 'html-video') return;
    if (!started) {
      this.fallbackToYoutube(track, startSeconds, seq);
    } else {
      if (!autoPlay) {
        this.isPlaying.set(false);
        this.isBuffering.set(false);
        this.mediaSession.setPlaybackState('paused');
      }
      this.prefetchNextInQueue();
    }
  }

  private fallbackToYoutube(track: Track, startSeconds: number, seq: number): void {
    if (seq !== this.playSeq || this.activeEngine() === 'html-video') return;
    this.nativeAudio.stop();
    this.activeEngine.set('youtube');
    this.backgroundReady.set(false);
    this.qualityLabel.set('YouTube Audio');
    this.armStallGuard();

    if (!this.isYoutubeVideoId(track.videoId)) {
      void this.resolveLazyYoutubeAndPlay(track, startSeconds, seq, this.stageMode() === 'video');
    } else {
      this.ytController.loadVideo(track.videoId, startSeconds, this.volume(), this.muted());
    }
    this.prefetchNextInQueue();
  }

  private isYoutubeVideoId(id?: string | null): boolean {
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id.trim());
  }

  private async resolveLazyYoutubeAndPlay(
    track: Track,
    startSeconds: number,
    seq: number,
    isVideoStage: boolean,
  ): Promise<void> {
    const mirrors = (
      await this.musicEngine.resolvePlayableMirrors(track, [], {
        purpose: isVideoStage ? 'video' : 'audio',
      })
    ).filter((m) => this.isYoutubeVideoId(m.videoId));
    if (seq !== this.playSeq || this.activeEngine() === 'html-video') return;

    const first = mirrors[0];
    if (!first) {
      this.handleTrackExhausted(track);
      return;
    }

    this.activeMirrorQueue = {
      trackKey: this.mirrorKeyFor(track),
      triedIds: new Set([first.videoId]),
      pending: mirrors.slice(1),
      attempts: 1,
      fetched: true,
    };

    const idx = this.currentIndex();
    const patched: Track = {
      ...track,
      videoId: first.videoId,
      durationSec: track.durationSec || first.durationSec,
      durationLabel: track.durationLabel || first.durationLabel,
    };
    this.queue.update((q) => q.map((item, i) => (i === idx ? patched : item)));
    this.qualityLabel.set(isVideoStage ? 'YouTube Video' : 'YouTube Audio');
    this.ytController.loadVideo(patched.videoId, startSeconds, this.volume(), this.muted());
  }

  private handleYtError(code: number): void {
    if (this.activeEngine() !== 'youtube') return;
    this.clearStallGuard();
    this.isBuffering.set(false);
    this.isPlaying.set(false);

    const failedTrack = this.currentTrack();
    if (
      failedTrack &&
      (code === 100 || code === 101 || code === 150 || code === 2 || code === 5)
    ) {
      void this.tryRecoverPlayableMirror(failedTrack, this.playSeq);
      return;
    }

    this.handleTrackExhausted(failedTrack);
  }

  private async tryRecoverPlayableMirror(failedTrack: Track, seq: number): Promise<void> {
    if (seq !== this.playSeq) return;
    const trackKey = this.mirrorKeyFor(failedTrack);

    if (!this.activeMirrorQueue || this.activeMirrorQueue.trackKey !== trackKey) {
      this.activeMirrorQueue = {
        trackKey,
        triedIds: new Set<string>(),
        pending: [],
        attempts: 0,
        fetched: false,
      };
    }

    const mq = this.activeMirrorQueue;
    if (this.isYoutubeVideoId(failedTrack.videoId)) {
      mq.triedIds.add(failedTrack.videoId);
    }

    if (mq.attempts >= 2) {
      this.handleTrackExhausted(failedTrack);
      return;
    }

    if (mq.pending.length === 0 && !mq.fetched) {
      mq.fetched = true;
      this.isBuffering.set(true);
      const mirrors = await this.musicEngine.resolvePlayableMirrors(
        failedTrack,
        Array.from(mq.triedIds),
      );
      if (seq !== this.playSeq) return;
      mq.pending = mirrors.filter(
        (m) => this.isYoutubeVideoId(m.videoId) && !mq.triedIds.has(m.videoId),
      );
    }

    const replacement = mq.pending.shift();
    if (replacement && seq === this.playSeq) {
      mq.triedIds.add(replacement.videoId);
      mq.attempts += 1;

      const idx = this.currentIndex();
      const current = this.currentTrack();
      if (!current) return;

      const patched: Track = {
        ...current,
        videoId: replacement.videoId,
        durationSec: current.durationSec || replacement.durationSec,
        durationLabel: current.durationLabel || replacement.durationLabel,
      };
      this.queue.update((q) => q.map((item, i) => (i === idx ? patched : item)));
      this.isBuffering.set(true);
      this.armStallGuard();
      this.ytController.loadVideo(patched.videoId, 0, this.volume(), this.muted());
      return;
    }

    this.handleTrackExhausted(failedTrack);
  }

  /**
   * Anti-Cascade Failure Policy:
   * - If the user explicitly clicked this track, NEVER run away skipping next -> next -> next!
   *   Stay cleanly on the selected track so the user stays in full control.
   * - During continuous auto-advance, allow at most 2 skips before pausing cleanly.
   */
  private handleTrackExhausted(failedTrack: Track | null): void {
    this.clearStallGuard();
    this.isBuffering.set(false);
    this.isPlaying.set(false);

    if (this.userInitiatedPlay || this.queue().length <= 1) {
      this.showNotice(
        failedTrack
          ? `Could not load "${failedTrack.title}" right now — tap Play to retry.`
          : 'Could not load this track right now.',
      );
      return;
    }

    this.consecutiveAutoSkips += 1;
    if (this.consecutiveAutoSkips > 2) {
      this.consecutiveAutoSkips = 0;
      this.showNotice('Playback paused — select a track to continue.');
      return;
    }

    this.showNotice(
      failedTrack
        ? `"${failedTrack.title}" unavailable — playing next`
        : 'Track unavailable — playing next',
    );
    this.autoAdvanceNext();
  }

  // ─── Auxiliary Helpers ────────────────────────────────────────────

  private mirrorKeyFor(track: Track): string {
    return `${track.id}::${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;
  }

  private upgradeTrackCoverAsync(track: Track): void {
    const needsLookup =
      track.artworkSource !== 'studio' ||
      (!track.albumId && !track.releaseKind) ||
      track.thumbnail.includes('/hqdefault') ||
      track.thumbnail.includes('/mqdefault') ||
      track.thumbnail.includes('/sddefault');

    if (!needsLookup) {
      const hdThumb = upgradeArtworkToHd(track.thumbnail, 1200);
      if (hdThumb && hdThumb !== track.thumbnail) {
        this.syncQueueCovers([{...track, thumbnail: hdThumb}]);
      }
      return;
    }

    void this.musicEngine.resolveCover(track).then((cov) => {
      if (!cov?.artworkUrl) return;
      const hdUrl = upgradeArtworkToHd(cov.artworkUrl, 1200);
      const upgraded: Track = {
        ...track,
        thumbnail: hdUrl,
        artworkSource: cov.artworkSource,
        isSquareArt: cov.isSquareArt,
        sourceKind: cov.sourceKind,
        album: cov.album ?? track.album,
        albumId: cov.albumId ?? track.albumId,
        releaseKind: cov.releaseKind ?? track.releaseKind,
      };
      this.syncQueueCovers([upgraded]);
      if (this.currentTrack()?.videoId === track.videoId) {
        this.syncMediaSessionTrack(upgraded);
      }
    });
  }

  private prefetchNextInQueue(): void {
    const q = this.queue();
    if (q.length <= 1) return;
    const nextIdx = (this.currentIndex() + 1) % q.length;
    const nextTrack = q[nextIdx];
    if (nextTrack) {
      this.musicEngine.prefetchStream(nextTrack);
      this.upgradeTrackCoverAsync(nextTrack);
    }
  }

  /**
   * Once the current track has played for 5 seconds, lightly pre-resolves the next track's
   * single-shot Official Video + H.264/HLS bundle so switching or advancing feels instant.
   */
  private maybePrefetchNextTrackVideoAt5Sec(currentSec: number): void {
    if (currentSec < 5) return;
    const current = this.currentTrack();
    if (!current || this.nextTrackVideoPrefetchedForId === current.id) return;
    this.nextTrackVideoPrefetchedForId = current.id;

    // Warm current track's own video bundle if in Music mode (0ms Video button tap!) + next queue track
    if (this.stageMode() === 'music') {
      this.musicEngine.prefetchOfficialVideoBundle(current);
    }
    const q = this.queue();
    if (q.length > 1) {
      const nextIdx = (this.currentIndex() + 1) % q.length;
      const nextTrack = q[nextIdx];
      if (nextTrack && nextTrack.id !== current.id) {
        this.musicEngine.prefetchOfficialVideoBundle(nextTrack);
      }
    }
  }

  private syncMediaSessionTrack(track: Track): void {
    this.mediaSession.updateMetadata(track, {
      onPlay: () => {
        if (!this.isPlaying()) this.togglePlay();
      },
      onPause: () => {
        if (this.isPlaying()) this.togglePlay();
      },
      onPrevious: () => this.previous(),
      onNext: () => this.next(),
      onSeekTo: (sec) => this.seekTo(sec),
      onSeekDelta: (delta) => this.seekTo(Math.max(0, this.currentTime() + delta)),
    });
  }

  private showNotice(message: string): void {
    this.playbackNotice.set(message);
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => {
      this.playbackNotice.set(null);
      this.noticeTimer = null;
    }, 3400);
  }

  private armStallGuard(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.clearStallGuard();
    const seqAtArm = this.playSeq;
    this.stallTimer = window.setTimeout(() => {
      this.stallTimer = null;
      if (seqAtArm !== this.playSeq) return;
      if (this.isBuffering() && !this.isPlaying()) {
        const track = this.currentTrack();
        if (this.activeEngine() === 'native' && track) {
          this.fallbackToYoutube(track, this.currentTime(), seqAtArm);
        } else if (this.activeEngine() === 'youtube' && track) {
          void this.tryRecoverPlayableMirror(track, seqAtArm);
        } else {
          this.isBuffering.set(false);
        }
      }
    }, 12000);
  }

  private clearStallGuard(): void {
    if (this.stallTimer !== null && isPlatformBrowser(this.platformId)) {
      window.clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
  }

  private recordRecentlyPlayed(track: Track): void {
    this.recentlyPlayed.update((list) => {
      const next = [track, ...list.filter((t) => t.id !== track.id && t.videoId !== track.videoId)].slice(
        0,
        30,
      );
      this.saveStorage(STORAGE_RECENT, next);
      return next;
    });
  }

  private hydrateGuestLibrary(): void {
    this.likedTracks.set(this.readStorage<Track[]>(STORAGE_LIKED) ?? []);
    this.recentlyPlayed.set(this.readStorage<Track[]>(STORAGE_RECENT) ?? []);
    this.playlists.set(this.readStorage<UserPlaylist[]>(STORAGE_PLAYLISTS) ?? []);
    const savedOfficial = this.readStorage<Record<string, string>>(STORAGE_OFFICIAL_VIDEO);
    if (savedOfficial && typeof savedOfficial === 'object') {
      for (const [k, v] of Object.entries(savedOfficial)) {
        if (this.isYoutubeVideoId(v)) {
          this.officialVideoIdCache.set(k, v);
        }
      }
    }
  }

  private readStorage<T>(key: string): T | null {
    if (!isPlatformBrowser(this.platformId)) return null;
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  private saveStorage(key: string, value: unknown): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota errors
    }
  }

  private formatSeconds(sec: number): string {
    const safe = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
}

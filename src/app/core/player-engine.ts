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
import {YoutubeIframeController} from './playback/youtube-iframe.controller';

const STORAGE_LIKED = 'a7music_liked_v1';
const STORAGE_RECENT = 'a7music_recent_v1';
const STORAGE_PLAYLISTS = 'a7music_playlists_v1';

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
  readonly activeEngine = signal<'native' | 'youtube'>('native');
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

  // Music ◄──► Video Cinema Stage & Queue Drawer
  readonly stageOpen = signal(false);
  readonly stageMode = signal<'music' | 'video'>('music');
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
          if (this.activeEngine() !== 'youtube') return;
          this.consecutiveAutoSkips = 0;
          this.clearStallGuard();
          this.isPlaying.set(true);
          this.isBuffering.set(false);
          if (dur > 0) this.duration.set(dur);
          this.mediaSession.setPlaybackState('playing');
          this.mediaSession.syncPosition(this.currentTime(), this.duration(), true);
        },
        onPaused: () => {
          if (this.activeEngine() !== 'youtube') return;
          this.clearStallGuard();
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
        this.isPlaying.set(true);
        this.isBuffering.set(false);
        if (dur > 0) this.duration.set(dur);
        this.mediaSession.setPlaybackState('playing');
        this.mediaSession.syncPosition(this.currentTime(), this.duration(), true);
        this.prefetchNextInQueue();
      },
      onPaused: () => {
        if (this.activeEngine() !== 'native') return;
        this.clearStallGuard();
        this.isPlaying.set(false);
        this.isBuffering.set(false);
        this.mediaSession.setPlaybackState('paused');
      },
      onWaiting: () => {
        if (this.activeEngine() !== 'native') return;
        this.isBuffering.set(true);
        this.armStallGuard();
      },
      onTimeUpdate: (t, d) => {
        if (this.activeEngine() !== 'native') return;
        this.currentTime.set(t);
        if (d > 0) this.duration.set(d);
        this.mediaSession.syncPosition(t, this.duration(), false);
      },
      onEnded: () => {
        if (this.activeEngine() !== 'native') return;
        this.clearStallGuard();
        this.isPlaying.set(false);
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

  // ─── Playback Controls ────────────────────────────────────────────

  playTrack(track: Track, list?: Track[]): void {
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
    this.consecutiveAutoSkips = 0;
    this.userInitiatedPlay = true;
    this.activeMirrorQueue = null;
    this.queue.set([...tracks]);
    this.currentIndex.set(Math.min(startIndex, tracks.length - 1));
    this.startCurrentTrack(0);
  }

  playShuffled(tracks: Track[]): void {
    if (!tracks.length) return;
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
      this.userInitiatedPlay = true;
      this.startCurrentTrack(0);
      return;
    }

    if (this.activeEngine() === 'native' && this.nativeAudio.hasSource()) {
      if (this.isPlaying()) {
        this.userWantsPlay = false;
        this.nativeAudio.pause();
        this.isPlaying.set(false);
        this.mediaSession.setPlaybackState('paused');
      } else {
        this.userWantsPlay = true;
        this.userInitiatedPlay = true;
        void this.nativeAudio.resume().then((ok) => {
          if (!ok) this.fallbackToYoutube(track, this.currentTime(), this.playSeq);
        });
      }
      return;
    }

    if (!this.ytController.isReady()) {
      this.userInitiatedPlay = true;
      this.startCurrentTrack(this.currentTime());
      return;
    }

    if (this.isPlaying()) {
      this.userWantsPlay = false;
      this.ytController.pause();
      this.isPlaying.set(false);
      this.mediaSession.setPlaybackState('paused');
    } else {
      this.userWantsPlay = true;
      this.ytController.play();
      this.isPlaying.set(true);
      this.mediaSession.setPlaybackState('playing');
    }
  }

  next(): void {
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
      if (this.activeEngine() === 'native') {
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
    this.userInitiatedPlay = true;
    this.consecutiveAutoSkips = 0;
    const prevIdx = (this.currentIndex() - 1 + q.length) % q.length;
    this.currentIndex.set(prevIdx);
    this.startCurrentTrack(0);
  }

  seekTo(seconds: number): void {
    const clamped = Math.max(0, Math.min(seconds, this.duration() || seconds));
    this.currentTime.set(clamped);

    if (this.activeEngine() === 'native') {
      this.nativeAudio.seekTo(clamped);
    } else {
      this.ytController.seekTo(clamped);
    }
    this.mediaSession.syncPosition(clamped, this.duration(), true);
  }

  setVolume(val: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    this.volume.set(clamped);
    if (clamped > 0 && this.muted()) {
      this.muted.set(false);
      this.nativeAudio.setMuted(false);
      this.ytController.setMuted(false);
    }
    this.nativeAudio.setVolume(clamped);
    this.ytController.setVolume(clamped);
  }

  toggleMute(): void {
    const nextMuted = !this.muted();
    this.muted.set(nextMuted);
    this.nativeAudio.setMuted(nextMuted);
    this.ytController.setMuted(nextMuted);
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

  setStageMode(mode: 'music' | 'video'): void {
    const active = this.currentTrack();
    if (!active) return;
    const prev = this.stageMode();
    this.stageMode.set(mode);
    if (mode === 'video') this.stageOpen.set(true);

    if (!this.hasStartedPlayback()) return;

    const resumeAt = Math.floor(this.currentTime());
    if (mode === 'video' && this.activeEngine() !== 'youtube') {
      this.nativeAudio.stop();
      this.activeEngine.set('youtube');
      this.backgroundReady.set(false);
      this.qualityLabel.set('YouTube Video');
      this.isBuffering.set(true);
      if (active.videoId.startsWith('resolve:')) {
        void this.resolveLazyYoutubeAndPlay(active, resumeAt, this.playSeq, true);
      } else {
        this.ytController.loadVideo(active.videoId, resumeAt, this.volume(), this.muted());
      }
    } else if (mode === 'music' && prev === 'video' && this.activeEngine() === 'youtube') {
      void this.tryUpgradeToNativeAudio(active, resumeAt, this.playSeq);
    }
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

    // Cinema Video Mode -> isolated YoutubeIframeController
    if (this.stageMode() === 'video') {
      this.nativeAudio.stop();
      this.activeEngine.set('youtube');
      this.backgroundReady.set(false);
      this.qualityLabel.set('YouTube Video');
      this.armStallGuard();
      if (track.videoId.startsWith('resolve:')) {
        void this.resolveLazyYoutubeAndPlay(track, startSeconds, seq, true);
      } else {
        this.ytController.loadVideo(track.videoId, startSeconds, this.volume(), this.muted());
      }
      this.prefetchNextInQueue();
      return;
    }

    // Music Mode -> Local PC Disk (0ms) -> Native Audio Stream (SoundCloud OR YouTube Direct Proxy) -> YT Fallback
    this.ytController.deactivateSilent();
    this.nativeAudio.stop();
    this.armStallGuard();

    void this.downloads.getLocalPlaybackUrl(track).then((localSrc) => {
      if (seq !== this.playSeq) return;
      if (localSrc && this.nativeAudio.hasElement()) {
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
          // If `/api/music/stream` resolved a real YouTube ID for a `resolve:` chart track, patch it silently
          if (
            track.videoId.startsWith('resolve:') &&
            resolved.videoId &&
            /^[a-zA-Z0-9_-]{11}$/.test(resolved.videoId)
          ) {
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

  private async tryUpgradeToNativeAudio(
    track: Track,
    resumeAt: number,
    seq: number,
  ): Promise<void> {
    const resolved = await this.musicEngine.resolveStream(track);
    if (seq !== this.playSeq || this.stageMode() !== 'music') return;
    if (resolved?.streamUrl && this.nativeAudio.hasElement()) {
      this.ytController.deactivateSilent();
      void this.playNativeStream(track, resolved, resumeAt, seq);
    }
  }

  private async playNativeStream(
    track: Track,
    resolved: StreamResolution,
    startSeconds: number,
    seq: number,
  ): Promise<void> {
    if (!resolved.streamUrl || seq !== this.playSeq) {
      this.fallbackToYoutube(track, startSeconds, seq);
      return;
    }

    this.activeEngine.set('native');
    this.backgroundReady.set(true);
    this.qualityLabel.set(resolved.qualityLabel ?? 'HQ Audio');

    const isHls = resolved.mode === 'hls_audio' || resolved.streamUrl.includes('.m3u8');
    const started = await this.nativeAudio.playStream({
      url: resolved.streamUrl,
      isHls,
      startSeconds,
      volume: this.volume(),
      muted: this.muted(),
      isStillCurrent: () => seq === this.playSeq,
    });

    if (seq !== this.playSeq) return;
    if (!started) {
      this.fallbackToYoutube(track, startSeconds, seq);
    } else {
      this.prefetchNextInQueue();
    }
  }

  private fallbackToYoutube(track: Track, startSeconds: number, seq: number): void {
    if (seq !== this.playSeq) return;
    this.nativeAudio.stop();
    this.activeEngine.set('youtube');
    this.backgroundReady.set(false);
    this.qualityLabel.set('YouTube Audio');
    this.armStallGuard();

    if (track.videoId.startsWith('resolve:')) {
      void this.resolveLazyYoutubeAndPlay(track, startSeconds, seq, false);
    } else {
      this.ytController.loadVideo(track.videoId, startSeconds, this.volume(), this.muted());
    }
    this.prefetchNextInQueue();
  }

  private async resolveLazyYoutubeAndPlay(
    track: Track,
    startSeconds: number,
    seq: number,
    isVideoStage: boolean,
  ): Promise<void> {
    const mirrors = await this.musicEngine.resolvePlayableMirrors(track);
    if (seq !== this.playSeq) return;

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
    if (failedTrack.videoId && !failedTrack.videoId.startsWith('resolve:')) {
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
      mq.pending = mirrors.filter((m) => m.videoId && !mq.triedIds.has(m.videoId));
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

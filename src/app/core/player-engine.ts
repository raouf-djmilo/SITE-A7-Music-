import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {computed, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

import {MusicEngine} from './music-engine';
import {RepeatMode, STATIC_FALLBACK_TRACKS, Track, UserPlaylist} from './music-models';

interface YtPlayerInstance {
  loadVideoById(videoId: string): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

interface YtNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      height?: string | number;
      width?: string | number;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (event: {data: number}) => void;
        onError?: (event: {data: number}) => void;
      };
    },
  ) => YtPlayerInstance;
  PlayerState: {
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
  };
}

declare global {
  interface Window {
    YT?: YtNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const STORAGE_LIKED = 'a7music_liked_v1';
const STORAGE_RECENT = 'a7music_recent_v1';
const STORAGE_PLAYLISTS = 'a7music_playlists_v1';

@Injectable({providedIn: 'root'})
export class PlayerEngine {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly document = inject(DOCUMENT);
  private readonly musicEngine = inject(MusicEngine);

  private ytPlayer: YtPlayerInstance | null = null;
  private ytReady = false;
  private ytInitializing = false;
  private pendingVideoId: string | null = null;
  private pollTimer: number | null = null;
  private noticeTimer: number | null = null;
  private stallTimer: number | null = null;
  private hostEl: HTMLElement | null = null;
  private consecutiveErrors = 0;
  private attemptedRecoveryIds = new Set<string>();

  // ─── Playback Signals ─────────────────────────────────────────────
  readonly queue = signal<Track[]>(STATIC_FALLBACK_TRACKS);
  readonly currentIndex = signal<number>(0);
  readonly currentTrack = computed<Track | null>(() => {
    const q = this.queue();
    const idx = this.currentIndex();
    return q[idx] ?? null;
  });

  readonly isPlaying = signal(false);
  readonly isBuffering = signal(false);
  readonly playbackNotice = signal<string | null>(null);
  readonly currentTime = signal(0);
  readonly duration = signal(STATIC_FALLBACK_TRACKS[0]?.durationSec ?? 228);
  readonly volume = signal(82);
  readonly muted = signal(false);
  readonly shuffle = signal(false);
  readonly repeat = signal<RepeatMode>('off');

  // Music ◄──► Video Cinema Stage & Queue Drawer
  readonly stageOpen = signal(false);
  readonly stageMode = signal<'music' | 'video'>('music');
  readonly queueOpen = signal(false);

  // ─── Guest Mode Local Library Signals ─────────────────────────────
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
    }
  }

  /**
   * Registers the DOM mount point without eagerly downloading the YouTube script,
   * keeping initial /listen page load instant and lightweight.
   */
  registerYoutubeHost(el: HTMLElement): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.hostEl === el) return;
    this.hostEl = el;
    if (this.pendingVideoId) {
      this.ensureYoutubeInitialized(this.pendingVideoId);
    }
  }

  private ensureYoutubeInitialized(videoId: string): void {
    if (!isPlatformBrowser(this.platformId) || !this.hostEl) return;
    if (this.ytReady && this.ytPlayer) {
      this.safeYtCall(() => this.ytPlayer?.loadVideoById(videoId));
      this.armStallGuard();
      return;
    }
    this.pendingVideoId = videoId;
    if (this.ytInitializing) return;
    this.ytInitializing = true;

    void this.loadYoutubeApi().then(() => {
      this.ytInitializing = false;
      if (!this.hostEl || !window.YT?.Player) return;
      if (this.ytPlayer) {
        this.safeYtCall(() => this.ytPlayer?.destroy());
        this.ytPlayer = null;
        this.ytReady = false;
      }

      const initialVideo = this.pendingVideoId ?? this.currentTrack()?.videoId ?? 'sLfqapBIqME';
      this.ytPlayer = new window.YT.Player(this.hostEl, {
        width: '100%',
        height: '100%',
        videoId: initialVideo,
        playerVars: {
          autoplay: 1,
          controls: 0,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          iv_load_policy: 3,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            this.ytReady = true;
            this.safeYtCall(() => this.ytPlayer?.setVolume(this.volume()));
            if (this.muted()) {
              this.safeYtCall(() => this.ytPlayer?.mute());
            }
            if (this.pendingVideoId) {
              const vid = this.pendingVideoId;
              this.pendingVideoId = null;
              this.safeYtCall(() => this.ytPlayer?.loadVideoById(vid));
              this.armStallGuard();
            }
          },
          onStateChange: (event) => this.handleYtState(event.data),
          onError: (event) => this.handleYtError(event?.data ?? 150),
        },
      });
    });
  }

  playTrack(track: Track, list?: Track[]): void {
    if (list && list.length > 0) {
      const idx = list.findIndex((t) => t.videoId === track.videoId);
      this.queue.set([...list]);
      this.currentIndex.set(idx >= 0 ? idx : 0);
    } else {
      const existing = this.queue().findIndex((t) => t.videoId === track.videoId);
      if (existing >= 0) {
        this.currentIndex.set(existing);
      } else {
        this.queue.update((q) => [track, ...q]);
        this.currentIndex.set(0);
      }
    }
    this.startCurrentTrack();
  }

  playCollection(tracks: Track[], startIndex = 0): void {
    if (!tracks.length) return;
    this.queue.set([...tracks]);
    this.currentIndex.set(Math.min(startIndex, tracks.length - 1));
    this.startCurrentTrack();
  }

  addToQueue(track: Track): void {
    this.queue.update((q) => {
      if (q.some((item) => item.videoId === track.videoId)) return q;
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

  /** Upgrades thumbnails/albums in active queue when HD studio artwork resolves */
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
        };
      }),
    );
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

    if (!this.ytReady || !this.ytPlayer) {
      this.isBuffering.set(true);
      this.recordRecentlyPlayed(track);
      this.updateMediaSession(track);
      this.ensureYoutubeInitialized(track.videoId);
      return;
    }

    if (this.isPlaying()) {
      this.safeYtCall(() => this.ytPlayer?.pauseVideo());
      this.isPlaying.set(false);
    } else {
      this.safeYtCall(() => this.ytPlayer?.playVideo());
      this.isPlaying.set(true);
    }
  }

  next(): void {
    const q = this.queue();
    if (!q.length) return;

    if (this.repeat() === 'one') {
      this.seekTo(0);
      this.safeYtCall(() => this.ytPlayer?.playVideo());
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
          this.startCurrentTrack();
        } else {
          this.currentIndex.set(0);
          this.startCurrentTrack();
        }
      });
      return;
    }

    this.currentIndex.set(nextIdx);
    this.startCurrentTrack();
  }

  previous(): void {
    if (this.currentTime() > 4) {
      this.seekTo(0);
      return;
    }
    const q = this.queue();
    if (!q.length) return;
    const prevIdx = (this.currentIndex() - 1 + q.length) % q.length;
    this.currentIndex.set(prevIdx);
    this.startCurrentTrack();
  }

  seekTo(seconds: number): void {
    const clamped = Math.max(0, Math.min(seconds, this.duration() || seconds));
    this.currentTime.set(clamped);
    if (this.ytReady && this.ytPlayer) {
      this.safeYtCall(() => this.ytPlayer?.seekTo(clamped, true));
    }
  }

  setVolume(val: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    this.volume.set(clamped);
    if (clamped > 0 && this.muted()) {
      this.muted.set(false);
      this.safeYtCall(() => this.ytPlayer?.unMute());
    }
    if (this.ytReady && this.ytPlayer) {
      this.safeYtCall(() => this.ytPlayer?.setVolume(clamped));
    }
  }

  toggleMute(): void {
    const nextMuted = !this.muted();
    this.muted.set(nextMuted);
    if (this.ytReady && this.ytPlayer) {
      if (nextMuted) {
        this.safeYtCall(() => this.ytPlayer?.mute());
      } else {
        this.safeYtCall(() => this.ytPlayer?.unMute());
      }
    }
  }

  toggleShuffle(): void {
    this.shuffle.update((s) => !s);
  }

  cycleRepeat(): void {
    this.repeat.update((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
  }

  openStage(mode?: 'music' | 'video'): void {
    if (mode) {
      this.stageMode.set(mode);
    }
    this.stageOpen.set(true);
    if (mode === 'video' && this.currentTrack()) {
      this.ensureYoutubeInitialized(this.currentTrack()!.videoId);
    }
  }

  closeStage(): void {
    this.stageOpen.set(false);
  }

  setStageMode(mode: 'music' | 'video'): void {
    this.stageMode.set(mode);
    if (mode === 'video') {
      this.stageOpen.set(true);
      if (this.currentTrack()) {
        this.ensureYoutubeInitialized(this.currentTrack()!.videoId);
      }
    }
  }

  toggleQueue(): void {
    this.queueOpen.update((v) => !v);
  }

  // ─── Guest Mode Library Actions ───────────────────────────────────
  isLiked(videoId: string): boolean {
    return this.likedIds().has(videoId);
  }

  toggleLike(track: Track): void {
    this.likedTracks.update((list) => {
      const exists = list.some((t) => t.videoId === track.videoId);
      const next = exists ? list.filter((t) => t.videoId !== track.videoId) : [track, ...list];
      this.saveStorage(STORAGE_LIKED, next);
      return next;
    });
  }

  createPlaylist(name: string, initialTrack?: Track): UserPlaylist | null {
    const trimmed = name.trim();
    if (!trimmed) return null;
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
      this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
  }

  addTrackToPlaylist(playlistId: string, track: Track): void {
    this.playlists.update((list) => {
      const next = list.map((pl) => {
        if (pl.id !== playlistId) return pl;
        if (pl.tracks.some((t) => t.videoId === track.videoId)) return pl;
        return {...pl, tracks: [...pl.tracks, track]};
      });
      this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
  }

  removeTrackFromPlaylist(playlistId: string, videoId: string): void {
    this.playlists.update((list) => {
      const next = list.map((pl) => {
        if (pl.id !== playlistId) return pl;
        return {...pl, tracks: pl.tracks.filter((t) => t.videoId !== videoId)};
      });
      this.saveStorage(STORAGE_PLAYLISTS, next);
      return next;
    });
  }

  // ─── Internals ────────────────────────────────────────────────────
  private startCurrentTrack(): void {
    const track = this.currentTrack();
    if (!track) return;

    this.currentTime.set(0);
    this.duration.set(track.durationSec || 210);
    this.isBuffering.set(true);
    this.recordRecentlyPlayed(track);
    this.updateMediaSession(track);
    this.ensureYoutubeInitialized(track.videoId);

    // Upgrade cover art to verified 600x600 studio artwork asynchronously when not yet studio art
    if (track.artworkSource !== 'studio') {
      void this.musicEngine.resolveCover(track).then((cov) => {
        if (!cov) return;
        const upgraded: Track = {
          ...track,
          thumbnail: cov.artworkUrl,
          artworkSource: cov.artworkSource,
          isSquareArt: cov.isSquareArt,
          sourceKind: cov.sourceKind,
          album: cov.album ?? track.album,
        };
        this.syncQueueCovers([upgraded]);
        if (this.currentTrack()?.videoId === track.videoId) {
          this.updateMediaSession(upgraded);
        }
      });
    }
  }

  private handleYtState(state: number): void {
    const PS = window.YT?.PlayerState;
    if (!PS) return;

    if (state === PS.PLAYING) {
      this.consecutiveErrors = 0;
      this.clearStallGuard();
      this.isPlaying.set(true);
      this.isBuffering.set(false);
      const dur = this.safeYtNumber(() => this.ytPlayer?.getDuration() ?? 0);
      if (dur > 0) this.duration.set(Math.floor(dur));
      this.startProgressPolling();
    } else if (state === PS.PAUSED) {
      this.clearStallGuard();
      this.isPlaying.set(false);
      this.isBuffering.set(false);
      this.stopProgressPolling();
    } else if (state === PS.BUFFERING) {
      this.isBuffering.set(true);
      this.armStallGuard();
    } else if (state === PS.ENDED) {
      this.clearStallGuard();
      this.isPlaying.set(false);
      this.stopProgressPolling();
      this.next();
    }
  }

  private handleYtError(code: number): void {
    this.clearStallGuard();
    this.isBuffering.set(false);
    this.isPlaying.set(false);
    this.stopProgressPolling();

    const failedTrack = this.currentTrack();
    this.consecutiveErrors += 1;

    if (this.consecutiveErrors >= 4) {
      this.showNotice('Playback paused — select another track to continue.');
      this.consecutiveErrors = 0;
      return;
    }

    // Attempt seamless swap to an embeddable audio-equivalent source for restricted videos (100 / 101 / 150)
    if (
      failedTrack &&
      (code === 100 || code === 101 || code === 150 || code === 2) &&
      !this.attemptedRecoveryIds.has(failedTrack.videoId)
    ) {
      this.attemptedRecoveryIds.add(failedTrack.videoId);
      if (this.attemptedRecoveryIds.size > 40) {
        this.attemptedRecoveryIds.clear();
        this.attemptedRecoveryIds.add(failedTrack.videoId);
      }

      this.showNotice(`Finding playable audio for "${failedTrack.title}"...`);
      const failedIdx = this.currentIndex();
      void this.musicEngine
        .searchSilent(`${failedTrack.artist} ${failedTrack.title} audio`, 6)
        .then((alts) => {
          const replacement = alts.find(
            (a) =>
              a.videoId !== failedTrack.videoId && !this.attemptedRecoveryIds.has(a.videoId),
          );
          if (replacement && this.currentTrack()?.videoId === failedTrack.videoId) {
            const patched: Track = {
              ...failedTrack,
              id: replacement.videoId,
              videoId: replacement.videoId,
              durationSec: replacement.durationSec || failedTrack.durationSec,
              durationLabel: replacement.durationLabel || failedTrack.durationLabel,
            };
            this.queue.update((q) =>
              q.map((item, idx) => (idx === failedIdx ? patched : item)),
            );
            this.isBuffering.set(true);
            this.ensureYoutubeInitialized(patched.videoId);
          } else if (this.queue().length > 1) {
            this.showNotice('Track restricted on web — playing next');
            this.next();
          } else {
            this.showNotice('This track is restricted from web playback.');
          }
        });
      return;
    }

    if (this.queue().length > 1) {
      this.showNotice('Track unavailable — playing next');
      this.next();
    } else {
      this.showNotice('Unable to stream this track right now.');
    }
  }

  private showNotice(message: string): void {
    this.playbackNotice.set(message);
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
    }
    this.noticeTimer = window.setTimeout(() => {
      this.playbackNotice.set(null);
      this.noticeTimer = null;
    }, 3200);
  }

  private armStallGuard(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.clearStallGuard();
    this.stallTimer = window.setTimeout(() => {
      if (this.isBuffering() && !this.isPlaying()) {
        this.isBuffering.set(false);
      }
      this.stallTimer = null;
    }, 12000);
  }

  private clearStallGuard(): void {
    if (this.stallTimer !== null && isPlatformBrowser(this.platformId)) {
      window.clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
  }

  private safeYtCall(fn: () => void): void {
    try {
      fn();
    } catch {
      // Guard against transient YouTube iframe lifecycle transitions
    }
  }

  private safeYtNumber(fn: () => number): number {
    try {
      const n = fn();
      return typeof n === 'number' && Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  }

  private startProgressPolling(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.stopProgressPolling();
    this.pollTimer = window.setInterval(() => {
      if (this.ytPlayer && this.isPlaying()) {
        const t = this.safeYtNumber(() => this.ytPlayer?.getCurrentTime() ?? 0);
        const d = this.safeYtNumber(() => this.ytPlayer?.getDuration() ?? 0);
        if (t >= 0) {
          this.currentTime.set(t);
        }
        if (d > 0) {
          this.duration.set(d);
        }
      }
    }, 300);
  }

  private stopProgressPolling(): void {
    if (this.pollTimer !== null && isPlatformBrowser(this.platformId)) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private loadYoutubeApi(): Promise<void> {
    if (window.YT?.Player) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const existingScript = this.document.getElementById('yt-iframe-api-script');
      const prevCallback = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (prevCallback) prevCallback();
        resolve();
      };
      if (!existingScript) {
        const tag = this.document.createElement('script');
        tag.id = 'yt-iframe-api-script';
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.async = true;
        this.document.head.appendChild(tag);
      }
    });
  }

  private recordRecentlyPlayed(track: Track): void {
    this.recentlyPlayed.update((list) => {
      const next = [track, ...list.filter((t) => t.videoId !== track.videoId)].slice(0, 30);
      this.saveStorage(STORAGE_RECENT, next);
      return next;
    });
  }

  private updateMediaSession(track: Track): void {
    if (!isPlatformBrowser(this.platformId) || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album ?? 'A7 Music',
        artwork: [{src: track.thumbnail, sizes: '480x360', type: 'image/jpeg'}],
      });
      navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => this.togglePlay());
      navigator.mediaSession.setActionHandler('previoustrack', () => this.previous());
      navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
    } catch {
      // MediaSession optional
    }
  }

  private hydrateGuestLibrary(): void {
    try {
      const liked = localStorage.getItem(STORAGE_LIKED);
      if (liked) this.likedTracks.set(JSON.parse(liked) as Track[]);
      const recent = localStorage.getItem(STORAGE_RECENT);
      if (recent) this.recentlyPlayed.set(JSON.parse(recent) as Track[]);
      const pls = localStorage.getItem(STORAGE_PLAYLISTS);
      if (pls) this.playlists.set(JSON.parse(pls) as UserPlaylist[]);
    } catch {
      // Ignore storage parse failures
    }
  }

  private saveStorage(key: string, value: unknown): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage quota or private mode
    }
  }

  private formatSeconds(total: number): string {
    const safe = Math.max(0, Math.floor(total));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
}

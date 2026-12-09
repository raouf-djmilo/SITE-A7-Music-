import {isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID} from '@angular/core';
import type Hls from 'hls.js';

export interface NativeAudioCallbacks {
  onPlaying: (durationSec: number) => void;
  onPaused: () => void;
  onWaiting: () => void;
  onTimeUpdate: (currentSec: number, durationSec: number) => void;
  onEnded: () => void;
  onError: () => void;
}

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

/**
 * Isolated Native HTML5 `<audio>` + Lazy `hls.js` Playback Engine.
 * Drives Local PC Disk offline files, SoundCloud Direct/HLS streams, and
 * Range-supported Direct YouTube Audio Proxy streams with full background playback.
 */
@Injectable({providedIn: 'root'})
export class NativeAudioController {
  private readonly platformId = inject(PLATFORM_ID);

  private audioEl: HTMLAudioElement | null = null;
  private hlsInstance: Hls | null = null;
  private hlsCtorPromise: Promise<typeof Hls | null> | null = null;
  private callbacks: NativeAudioCallbacks | null = null;
  private active = false;
  private gestureUnlocked = false;
  private priming = false;
  private userMutedPreference = false;
  private loadedTrackId: string | null = null;

  attachAudioElement(audioEl: HTMLAudioElement, callbacks: NativeAudioCallbacks): void {
    this.callbacks = callbacks;
    if (!isPlatformBrowser(this.platformId) || this.audioEl === audioEl) return;

    this.audioEl = audioEl;
    this.audioEl.preload = 'auto';

    audioEl.addEventListener('playing', () => {
      if (!this.active || this.priming) return;
      this.gestureUnlocked = true;
      const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? Math.floor(audioEl.duration) : 0;
      this.callbacks?.onPlaying(dur);
    });

    audioEl.addEventListener('pause', () => {
      if (!this.active || this.priming || audioEl.ended) return;
      this.callbacks?.onPaused();
    });

    audioEl.addEventListener('waiting', () => {
      if (!this.active || this.priming) return;
      this.callbacks?.onWaiting();
    });

    audioEl.addEventListener('loadedmetadata', () => {
      if (!this.active || this.priming) return;
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        this.callbacks?.onTimeUpdate(audioEl.currentTime || 0, Math.floor(audioEl.duration));
      }
    });

    audioEl.addEventListener('timeupdate', () => {
      if (!this.active || this.priming) return;
      const t = Number.isFinite(audioEl.currentTime) && audioEl.currentTime >= 0 ? audioEl.currentTime : 0;
      const d = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? Math.floor(audioEl.duration) : 0;
      this.callbacks?.onTimeUpdate(t, d);
    });

    audioEl.addEventListener('ended', () => {
      if (!this.active || this.priming) return;
      this.callbacks?.onEnded();
    });

    audioEl.addEventListener('error', () => {
      if (!this.active || this.priming) return;
      this.callbacks?.onError();
    });
  }

  hasElement(): boolean {
    return Boolean(this.audioEl);
  }

  hasSource(): boolean {
    const src = this.audioEl?.src ?? '';
    return Boolean(src) && !src.startsWith('data:audio/wav');
  }

  getAudioElement(): HTMLAudioElement | null {
    return this.audioEl;
  }

  getLoadedTrackId(): string | null {
    return this.loadedTrackId;
  }

  isPaused(): boolean {
    return !this.audioEl || this.audioEl.paused;
  }

  hasSourceForTrack(trackId: string | null | undefined): boolean {
    if (!trackId || !this.hasSource()) return false;
    return this.loadedTrackId === trackId;
  }

  /**
   * Synchronously unlocks the persistent `<audio>` element inside a user click/tap gesture
   * so iOS Safari allows async `.play()` after `/api/music/stream` or `/api/music/playable` resolves.
   * Must be called BEFORE any `await` in `playTrack()`, `playCollection()`, `next()`, `previous()`, etc.
   */
  primeGesture(preserveBuffered = false): void {
    const audio = this.audioEl;
    if (!audio) return;
    // Already unlocked and actively playing -> never interrupt ongoing playback
    if (this.gestureUnlocked && this.active && !audio.paused && this.hasSource()) {
      return;
    }
    // When returning Video -> Music with an already-buffered audio source, NEVER wipe `audio.src`
    if (preserveBuffered && this.hasSource()) {
      this.priming = false;
      this.gestureUnlocked = true;
      return;
    }
    // Avoid double-priming race that could capture `muted = true`
    if (this.priming) return;

    try {
      this.priming = true;
      this.active = false;
      this.loadedTrackId = null;
      this.destroyHls();
      audio.muted = true;
      audio.src = SILENT_WAV_DATA_URI;
      audio.load();
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            this.gestureUnlocked = true;
            // Only pause/restore if playStream() hasn't already taken over this audio element
            if (!this.active) {
              audio.pause();
              audio.muted = this.userMutedPreference;
            }
          })
          .catch(() => {
            if (!this.active) {
              audio.muted = this.userMutedPreference;
            }
          })
          .finally(() => {
            this.priming = false;
          });
      } else {
        this.gestureUnlocked = true;
        audio.muted = this.userMutedPreference;
        this.priming = false;
      }
    } catch {
      audio.muted = this.userMutedPreference;
      this.priming = false;
    }
  }

  async playStream(opts: {
    trackId?: string | null;
    url: string;
    isHls: boolean;
    startSeconds: number;
    volume: number;
    muted: boolean;
    /** When true, loads & plays muted without updating `userMutedPreference` (used for silent audible-proof pre-verification). */
    silentVerify?: boolean;
    autoPlay?: boolean;
    isStillCurrent: () => boolean;
  }): Promise<boolean> {
    const audio = this.audioEl;
    if (!audio || !opts.url || !opts.isStillCurrent()) return false;

    const shouldPlay = opts.autoPlay !== false;
    this.priming = false;
    this.destroyHls();
    this.active = true;
    this.loadedTrackId = opts.trackId ?? null;
    if (!opts.silentVerify) {
      this.userMutedPreference = opts.muted;
    }
    audio.volume = Math.max(0, Math.min(1, opts.volume / 100));
    audio.muted = opts.silentVerify ? true : opts.muted;

    const canNativeHls = audio.canPlayType('application/vnd.apple.mpegurl') !== '';

    try {
      if (!opts.isHls || canNativeHls) {
        audio.src = opts.url;
        audio.load();
        if (opts.startSeconds > 0) {
          audio.currentTime = opts.startSeconds;
        }
        if (shouldPlay) {
          await audio.play();
          this.gestureUnlocked = true;
        }
        return opts.isStillCurrent();
      }

      const HlsCtor = await this.loadHlsCtor();
      if (!opts.isStillCurrent()) return false;
      if (!HlsCtor || !HlsCtor.isSupported()) {
        return false;
      }

      const hls = new HlsCtor({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 45,
        maxMaxBufferLength: 90,
        startPosition: opts.startSeconds > 0 ? opts.startSeconds : -1,
      });
      this.hlsInstance = hls;

      hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
        if (!opts.isStillCurrent() || !shouldPlay) return;
        void audio.play().catch(() => {
          if (opts.isStillCurrent()) this.callbacks?.onError();
        });
      });

      hls.on(HlsCtor.Events.ERROR, (_event, data) => {
        if (!opts.isStillCurrent()) return;
        if (data.fatal) {
          if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            this.callbacks?.onError();
          }
        }
      });

      hls.loadSource(opts.url);
      hls.attachMedia(audio);
      return true;
    } catch {
      return false;
    }
  }

  pause(): void {
    this.audioEl?.pause();
  }

  async resume(): Promise<boolean> {
    if (!this.audioEl) return false;
    try {
      this.priming = false;
      this.active = true;
      await this.audioEl.play();
      this.gestureUnlocked = true;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Synchronously starts an already-buffered `<audio>` element MUTED inside the user tap stack
   * at `targetSec` so iOS Safari preserves gesture authorization while NOT interrupting an active
   * YouTube iframe audio session during Audible-Proof verification.
   */
  async startMutedBackgroundResume(targetSec: number, volume0to100: number): Promise<boolean> {
    const audio = this.audioEl;
    if (!audio || !this.hasSource()) return false;

    this.priming = false;
    this.active = true;
    audio.volume = Math.max(0, Math.min(1, volume0to100 / 100));
    audio.muted = true;

    const safeTarget = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
    if (Math.abs((audio.currentTime || 0) - safeTarget) > 0.25) {
      try {
        audio.currentTime = safeTarget;
      } catch {
        // Ignore seek race before metadata
      }
    }

    try {
      await audio.play();
      this.gestureUnlocked = true;
      return !audio.paused;
    } catch {
      return false;
    }
  }

  /**
   * Promotes an already-verified playing `<audio>` element to audible output in one synchronous tick.
   * Returns `true` if `<audio>` remains playing unmuted; `false` if the browser blocked unmuting.
   */
  promoteMutedToAudible(volume0to100: number, userMuted: boolean): boolean {
    const audio = this.audioEl;
    if (!audio) return false;
    this.userMutedPreference = userMuted;
    this.active = true;
    audio.volume = Math.max(0, Math.min(1, volume0to100 / 100));
    audio.muted = userMuted;
    return !audio.paused && !audio.ended;
  }

  seekTo(seconds: number): void {
    if (!this.audioEl) return;
    try {
      this.audioEl.currentTime = Math.max(0, seconds);
    } catch {
      // Ignore seek before metadata loaded
    }
  }

  getCurrentTimeSec(): number {
    const t = this.audioEl?.currentTime;
    return typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : 0;
  }

  setVolume(vol0to100: number): void {
    if (this.audioEl) {
      this.audioEl.volume = Math.max(0, Math.min(1, vol0to100 / 100));
    }
  }

  setMuted(muted: boolean): void {
    this.userMutedPreference = muted;
    if (this.audioEl) {
      this.audioEl.muted = muted;
    }
  }

  stop(): void {
    this.active = false;
    this.loadedTrackId = null;
    this.destroyHls();
    if (this.audioEl) {
      // Do NOT interrupt a synchronous silent WAV gesture prime that just ran in the same tick!
      if (this.priming || this.audioEl.src.startsWith('data:audio/wav')) {
        return;
      }
      try {
        this.audioEl.pause();
        this.audioEl.removeAttribute('src');
        this.audioEl.load();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  private destroyHls(): void {
    if (this.hlsInstance) {
      try {
        this.hlsInstance.destroy();
      } catch {
        // Ignore
      }
      this.hlsInstance = null;
    }
  }

  private async loadHlsCtor(): Promise<typeof Hls | null> {
    if (!this.hlsCtorPromise) {
      this.hlsCtorPromise = import('hls.js')
        .then((mod) => mod.default)
        .catch(() => null);
    }
    return this.hlsCtorPromise;
  }
}

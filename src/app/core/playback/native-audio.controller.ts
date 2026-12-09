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

  attachAudioElement(audioEl: HTMLAudioElement, callbacks: NativeAudioCallbacks): void {
    this.callbacks = callbacks;
    if (!isPlatformBrowser(this.platformId) || this.audioEl === audioEl) return;

    this.audioEl = audioEl;
    this.audioEl.preload = 'auto';

    audioEl.addEventListener('playing', () => {
      if (!this.active) return;
      const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? Math.floor(audioEl.duration) : 0;
      this.callbacks?.onPlaying(dur);
    });

    audioEl.addEventListener('pause', () => {
      if (!this.active || audioEl.ended) return;
      this.callbacks?.onPaused();
    });

    audioEl.addEventListener('waiting', () => {
      if (!this.active) return;
      this.callbacks?.onWaiting();
    });

    audioEl.addEventListener('loadedmetadata', () => {
      if (!this.active) return;
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        this.callbacks?.onTimeUpdate(audioEl.currentTime || 0, Math.floor(audioEl.duration));
      }
    });

    audioEl.addEventListener('timeupdate', () => {
      if (!this.active) return;
      const t = Number.isFinite(audioEl.currentTime) && audioEl.currentTime >= 0 ? audioEl.currentTime : 0;
      const d = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? Math.floor(audioEl.duration) : 0;
      this.callbacks?.onTimeUpdate(t, d);
    });

    audioEl.addEventListener('ended', () => {
      if (!this.active) return;
      this.callbacks?.onEnded();
    });

    audioEl.addEventListener('error', () => {
      if (!this.active) return;
      this.callbacks?.onError();
    });
  }

  hasElement(): boolean {
    return Boolean(this.audioEl);
  }

  hasSource(): boolean {
    return Boolean(this.audioEl?.src);
  }

  async playStream(opts: {
    url: string;
    isHls: boolean;
    startSeconds: number;
    volume: number;
    muted: boolean;
    isStillCurrent: () => boolean;
  }): Promise<boolean> {
    const audio = this.audioEl;
    if (!audio || !opts.url || !opts.isStillCurrent()) return false;

    this.destroyHls();
    this.active = true;
    audio.volume = Math.max(0, Math.min(1, opts.volume / 100));
    audio.muted = opts.muted;

    const canNativeHls = audio.canPlayType('application/vnd.apple.mpegurl') !== '';

    try {
      if (!opts.isHls || canNativeHls) {
        audio.src = opts.url;
        audio.load();
        if (opts.startSeconds > 0) {
          audio.currentTime = opts.startSeconds;
        }
        await audio.play();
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
        if (!opts.isStillCurrent()) return;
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
      await this.audioEl.play();
      return true;
    } catch {
      return false;
    }
  }

  seekTo(seconds: number): void {
    if (!this.audioEl) return;
    try {
      this.audioEl.currentTime = Math.max(0, seconds);
    } catch {
      // Ignore seek before metadata loaded
    }
  }

  setVolume(vol0to100: number): void {
    if (this.audioEl) {
      this.audioEl.volume = Math.max(0, Math.min(1, vol0to100 / 100));
    }
  }

  setMuted(muted: boolean): void {
    if (this.audioEl) {
      this.audioEl.muted = muted;
    }
  }

  stop(): void {
    this.active = false;
    this.destroyHls();
    if (this.audioEl) {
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

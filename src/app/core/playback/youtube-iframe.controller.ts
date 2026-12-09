import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID} from '@angular/core';

interface YtPlayerInstance {
  loadVideoById(videoId: string | {videoId: string; startSeconds?: number}): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  setVolume(vol: number): void;
  mute(): void;
  unMute(): void;
  getCurrentTime(): number;
  getDuration(): number;
  destroy(): void;
}

interface YtWindow {
  YT?: {
    Player: new (
      el: HTMLElement | string,
      opts: {
        width?: string | number;
        height?: string | number;
        videoId?: string;
        playerVars?: Record<string, string | number>;
        events?: {
          onReady?: () => void;
          onStateChange?: (e: {data: number}) => void;
          onError?: (e: {data: number}) => void;
        };
      },
    ) => YtPlayerInstance;
    PlayerState?: {
      UNSTARTED: number;
      ENDED: number;
      PLAYING: number;
      PAUSED: number;
      BUFFERING: number;
      CUED: number;
    };
  };
  onYouTubeIframeAPIReady?: () => void;
}

export interface YoutubeIframeCallbacks {
  onPlaying: (durationSec: number) => void;
  onPaused: () => void;
  onBuffering: () => void;
  onTimeUpdate: (currentSec: number, durationSec: number) => void;
  onEnded: () => void;
  onError: (code: number) => void;
}

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function normalizeYoutubeVideoId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return YOUTUBE_VIDEO_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Isolated YouTube IFrame Controller.
 * Dedicated strictly to synced Cinema Video Stage and emergency audio fallback;
 * reparents smoothly across routes without ever interfering with NativeAudioController.
 */
@Injectable({providedIn: 'root'})
export class YoutubeIframeController {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly document = inject(DOCUMENT);

  private rootDockEl: HTMLElement | null = null;
  private containerEl: HTMLElement | null = null;
  private activeSlotEl: HTMLElement | null = null;
  private player: YtPlayerInstance | null = null;
  private ready = false;
  private initializing = false;
  private active = false;
  private pendingLoad: {videoId: string; startSeconds: number; volume: number; muted: boolean} | null = null;
  private pollTimer: number | null = null;
  private callbacks: YoutubeIframeCallbacks | null = null;

  setCallbacks(callbacks: YoutubeIframeCallbacks): void {
    this.callbacks = callbacks;
  }

  registerRootDock(dockEl: HTMLElement): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.rootDockEl = dockEl;
    this.ensureContainer();
    if (!this.activeSlotEl && this.containerEl && this.containerEl.parentElement !== dockEl) {
      dockEl.appendChild(this.containerEl);
    }
  }

  attachSlot(slotEl: HTMLElement): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.activeSlotEl = slotEl;
    this.ensureContainer();
    if (this.containerEl && this.containerEl.parentElement !== slotEl) {
      slotEl.innerHTML = '';
      slotEl.appendChild(this.containerEl);
    }
    if (this.pendingLoad && this.active) {
      const p = this.pendingLoad;
      this.loadVideo(p.videoId, p.startSeconds, p.volume, p.muted);
    }
  }

  detachSlot(slotEl: HTMLElement): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.activeSlotEl === slotEl) {
      this.activeSlotEl = null;
    }
    if (this.containerEl && this.rootDockEl && this.containerEl.parentElement === slotEl) {
      this.rootDockEl.appendChild(this.containerEl);
    }
  }

  isReady(): boolean {
    return this.ready && Boolean(this.player);
  }

  loadVideo(videoId: string, startSeconds: number, volume: number, muted: boolean): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.active = true;
    const validId = normalizeYoutubeVideoId(videoId);
    if (!validId) {
      this.pendingLoad = null;
      this.stopPolling();
      queueMicrotask(() => {
        if (this.active) {
          this.callbacks?.onError(2);
        }
      });
      return;
    }

    this.ensureContainer();

    const mount = this.containerEl?.firstElementChild as HTMLElement | null;
    if (!mount) {
      this.pendingLoad = {videoId: validId, startSeconds, volume, muted};
      return;
    }

    if (this.ready && this.player) {
      this.safeCall(() =>
        this.player?.loadVideoById(
          startSeconds > 0 ? {videoId: validId, startSeconds} : validId,
        ),
      );
      return;
    }

    this.pendingLoad = {videoId: validId, startSeconds, volume, muted};
    if (this.initializing) return;
    this.initializing = true;

    void this.loadYoutubeApi()
      .then(() => {
        this.initializing = false;
        const win = window as unknown as YtWindow;
        if (!this.containerEl || !win.YT?.Player) return;

        if (this.player) {
          this.safeCall(() => this.player?.destroy());
          this.player = null;
          this.ready = false;
        }

        const initialVideo = normalizeYoutubeVideoId(this.pendingLoad?.videoId ?? validId);
        if (!initialVideo) {
          this.pendingLoad = null;
          if (this.active) this.callbacks?.onError(2);
          return;
        }

        // Ensure a fresh target element inside containerEl before YT.Player replaces it.
        const freshTarget = this.document.createElement('div');
        freshTarget.className = 'w-full h-full';
        this.containerEl.replaceChildren(freshTarget);

        const initialStart = this.pendingLoad?.startSeconds ?? startSeconds;

        try {
          this.player = new win.YT.Player(freshTarget, {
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
              start: initialStart > 0 ? Math.floor(initialStart) : 0,
              origin: window.location.origin,
            },
            events: {
              onReady: () => {
                this.ready = true;
                const req = this.pendingLoad;
                this.pendingLoad = null;
                this.safeCall(() => this.player?.setVolume(req?.volume ?? volume));
                if (req?.muted ?? muted) {
                  this.safeCall(() => this.player?.mute());
                }
                if (!this.active) {
                  this.safeCall(() => this.player?.pauseVideo());
                  return;
                }
                if (req) {
                  const reqId = normalizeYoutubeVideoId(req.videoId);
                  if (!reqId) {
                    this.callbacks?.onError(2);
                    return;
                  }
                  if (
                    reqId === initialVideo &&
                    Math.floor(req.startSeconds) === Math.floor(initialStart)
                  ) {
                    this.safeCall(() => this.player?.playVideo());
                  } else {
                    this.safeCall(() =>
                      this.player?.loadVideoById(
                        req.startSeconds > 0
                          ? {videoId: reqId, startSeconds: req.startSeconds}
                          : reqId,
                      ),
                    );
                  }
                }
              },
              onStateChange: (event) => this.handleState(event.data),
              onError: (event) => {
                if (!this.active) return;
                this.stopPolling();
                this.callbacks?.onError(event?.data ?? 150);
              },
            },
          });
        } catch {
          this.player = null;
          this.ready = false;
          this.pendingLoad = null;
          this.stopPolling();
          if (this.active) {
            this.callbacks?.onError(2);
          }
        }
      })
      .catch(() => {
        this.initializing = false;
        this.player = null;
        this.ready = false;
        if (this.active) {
          this.callbacks?.onError(2);
        }
      });
  }

  play(): void {
    this.active = true;
    this.safeCall(() => this.player?.playVideo());
  }

  pause(): void {
    this.stopPolling();
    this.safeCall(() => this.player?.pauseVideo());
  }

  deactivateSilent(): void {
    this.active = false;
    this.stopPolling();
    if (this.ready && this.player) {
      this.safeCall(() => this.player?.pauseVideo());
    }
  }

  seekTo(seconds: number): void {
    if (this.ready && this.player) {
      this.safeCall(() => this.player?.seekTo(seconds, true));
    }
  }

  getCurrentTimeSec(): number {
    if (!this.ready || !this.player) return 0;
    return this.safeNumber(() => this.player?.getCurrentTime() ?? 0);
  }

  setVolume(vol: number): void {
    if (this.ready && this.player) {
      this.safeCall(() => this.player?.setVolume(vol));
    }
  }

  setMuted(muted: boolean): void {
    if (!this.ready || !this.player) return;
    if (muted) this.safeCall(() => this.player?.mute());
    else this.safeCall(() => this.player?.unMute());
  }

  private ensureContainer(): void {
    if (!this.containerEl) {
      const wrap = this.document.createElement('div');
      wrap.className = 'w-full h-full';
      const inner = this.document.createElement('div');
      inner.className = 'w-full h-full';
      wrap.appendChild(inner);
      this.containerEl = wrap;
    }
  }

  private handleState(state: number): void {
    if (!this.active) return;
    const PS = (window as unknown as YtWindow).YT?.PlayerState;
    if (!PS) return;

    if (state === PS.PLAYING) {
      const dur = this.safeNumber(() => this.player?.getDuration() ?? 0);
      this.startPolling();
      this.callbacks?.onPlaying(dur > 0 ? Math.floor(dur) : 0);
    } else if (state === PS.PAUSED) {
      this.stopPolling();
      this.callbacks?.onPaused();
    } else if (state === PS.BUFFERING) {
      this.callbacks?.onBuffering();
    } else if (state === PS.ENDED) {
      this.stopPolling();
      this.callbacks?.onEnded();
    }
  }

  private startPolling(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.stopPolling();
    this.pollTimer = window.setInterval(() => {
      if (!this.active || !this.player) return;
      const t = this.safeNumber(() => this.player?.getCurrentTime() ?? 0);
      const d = this.safeNumber(() => this.player?.getDuration() ?? 0);
      if (t >= 0) {
        this.callbacks?.onTimeUpdate(t, d > 0 ? Math.floor(d) : 0);
      }
    }, 300);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null && isPlatformBrowser(this.platformId)) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private loadYoutubeApi(): Promise<void> {
    const win = window as unknown as YtWindow;
    if (win.YT?.Player) return Promise.resolve();
    return new Promise((resolve) => {
      const existingScript = this.document.getElementById('yt-iframe-api-script');
      const prev = win.onYouTubeIframeAPIReady;
      win.onYouTubeIframeAPIReady = () => {
        if (prev) prev();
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

  private safeCall(fn: () => void): void {
    try {
      fn();
    } catch {
      // Ignore transient iframe lifecycle errors
    }
  }

  private safeNumber(fn: () => number): number {
    try {
      const v = fn();
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  }
}

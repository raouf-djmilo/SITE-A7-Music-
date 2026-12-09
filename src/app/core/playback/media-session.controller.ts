import {isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID} from '@angular/core';

import {Track, upgradeArtworkToHd} from '../music-models';

export interface MediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeekTo: (sec: number) => void;
  onSeekDelta: (deltaSec: number) => void;
}

export interface AutoPipActionDetails extends MediaSessionActionDetails {
  /** Chrome 142+ / Edge 156+ reason such as 'contentoccluded' or 'tabswitch' */
  reason?: string;
}

/**
 * Isolated OS Media Session Bridge (Windows Media Flyout, macOS Now Playing, iOS/Android Lock Screen,
 * and Chrome 142+ / Edge 156+ Automatic Picture-in-Picture).
 */
@Injectable({providedIn: 'root'})
export class MediaSessionController {
  private readonly platformId = inject(PLATFORM_ID);
  private lastPositionSyncTs = 0;
  private enterPipHandler: ((details?: AutoPipActionDetails) => void) | null = null;

  /**
   * Registers the standard `enterpictureinpicture` Media Session action handler.
   * Chrome 134–142+ & Edge 156+ invoke this handler (with `details.reason === 'contentoccluded'`)
   * to show the one-time Auto-PiP permission prompt and auto-float video when switching tabs.
   */
  setPictureInPictureHandler(handler: ((details?: AutoPipActionDetails) => void) | null): void {
    this.enterPipHandler = handler;
    if (!isPlatformBrowser(this.platformId) || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler(
        'enterpictureinpicture' as MediaSessionAction,
        handler
          ? (details: MediaSessionActionDetails) => handler(details as AutoPipActionDetails)
          : null,
      );
    } catch {
      // Action not supported in Safari/Firefox — safe no-op
    }
  }

  updateMetadata(track: Track, handlers: MediaSessionHandlers): void {
    if (!isPlatformBrowser(this.platformId) || !('mediaSession' in navigator)) return;
    try {
      const art = upgradeArtworkToHd(track.thumbnail, 1200) || '/app-icon.png';
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || 'A7 Music',
        artwork: [
          {src: art, sizes: '96x96', type: 'image/jpeg'},
          {src: art, sizes: '192x192', type: 'image/jpeg'},
          {src: art, sizes: '512x512', type: 'image/jpeg'},
        ],
      });
      navigator.mediaSession.setActionHandler('play', handlers.onPlay);
      navigator.mediaSession.setActionHandler('pause', handlers.onPause);
      navigator.mediaSession.setActionHandler('previoustrack', handlers.onPrevious);
      navigator.mediaSession.setActionHandler('nexttrack', handlers.onNext);
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') {
          handlers.onSeekTo(details.seekTime);
        }
      });
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        handlers.onSeekDelta(-(details.seekOffset ?? 10));
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        handlers.onSeekDelta(details.seekOffset ?? 10);
      });
      navigator.mediaSession.setActionHandler('stop', handlers.onPause);
      if (this.enterPipHandler) {
        try {
          navigator.mediaSession.setActionHandler(
            'enterpictureinpicture' as MediaSessionAction,
            (details: MediaSessionActionDetails) =>
              this.enterPipHandler?.(details as AutoPipActionDetails),
          );
        } catch {
          // Optional across browsers
        }
      }
    } catch {
      // Optional across browsers
    }
  }

  setPlaybackState(state: 'playing' | 'paused'): void {
    if (!isPlatformBrowser(this.platformId) || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // Optional
    }
  }

  syncPosition(
    currentSec: number,
    durationSec: number,
    force = false,
    playbackRate = 1,
  ): void {
    if (!isPlatformBrowser(this.platformId) || !('mediaSession' in navigator)) return;
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;
    const now = Date.now();
    if (!force && now - this.lastPositionSyncTs < 1000) return;
    if (
      !Number.isFinite(durationSec) ||
      durationSec <= 0 ||
      !Number.isFinite(currentSec) ||
      currentSec < 0
    ) {
      return;
    }
    this.lastPositionSyncTs = now;
    try {
      const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
      navigator.mediaSession.setPositionState({
        duration: durationSec,
        playbackRate: safeRate,
        position: Math.min(currentSec, durationSec),
      });
    } catch {
      // Guard invalid browser states
    }
  }
}

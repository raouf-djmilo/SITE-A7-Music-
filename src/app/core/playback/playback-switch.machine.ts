import {isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

export type SwitchPhase =
  | 'idle'
  | 'buffering-video'
  | 'switching-to-music'
  | 'active-audio'
  | 'active-video-direct'
  | 'active-video-youtube';

export interface AudibleProofOptions {
  /** Minimum monotonic media-clock advance in seconds required to prove live decoding (default: 0.18s). */
  minAdvanceSec?: number;
  /** Maximum time to wait before safely aborting without disturbing the active engine (default: 2400ms). */
  timeoutMs?: number;
  /** If true, wait for a `seeked` event (or 350ms settle) before recording the monotonic baseline. */
  waitForSeek?: boolean;
  /** Must remain true across the entire verification window; returning false immediately cancels. */
  isStillValid: () => boolean;
}

export interface AudibleProofResult {
  proven: boolean;
  reason: 'ok' | 'cancelled' | 'paused' | 'error' | 'timeout';
  currentTimeSec: number;
}

/**
 * Deterministic Media Switching State Machine & Audible-Proof Handoff Gate.
 *
 * Architectural guarantees:
 * 1. Monotonic transaction sequencing (`txSeq`) cancels stale async handoffs on rapid Music <-> Video taps.
 * 2. Strict Audible-Proof Gate NEVER kills a currently playing engine on an unverified timer;
 *    an incoming `<audio>` element must prove `readyState >= 3`, `!paused`, and real monotonic
 *    `currentTime` advancement AFTER seeking before taking ownership.
 * 3. Hardware Clock Watchdog detects silent/stalled engines so the UI & lyrics engine never
 *    ghost-advance when audio is actually frozen.
 */
@Injectable({providedIn: 'root'})
export class PlaybackSwitchMachine {
  private readonly platformId = inject(PLATFORM_ID);

  readonly phase = signal<SwitchPhase>('idle');
  readonly clockStalled = signal(false);

  private txSeq = 0;
  private lastClockSampleSec = -1;
  private lastClockWallMs = 0;

  /** Starts a new monotonic transition and invalidates all earlier in-flight switch transactions. */
  beginTransition(nextPhase: SwitchPhase): number {
    this.txSeq += 1;
    this.phase.set(nextPhase);
    return this.txSeq;
  }

  /** Marks the settled steady-state engine phase (only if `tx` matches or is omitted). */
  settlePhase(nextPhase: SwitchPhase, expectedTx?: number): void {
    if (expectedTx !== undefined && expectedTx !== this.txSeq) return;
    this.phase.set(nextPhase);
    this.resetClockWatchdog();
  }

  /** Cancels any active transition without disturbing steady-state tracking. */
  cancelPending(): number {
    this.txSeq += 1;
    return this.txSeq;
  }

  isCurrent(tx: number): boolean {
    return tx === this.txSeq;
  }

  /**
   * Resets the stall watchdog whenever playback starts, pauses, seeks, or switches engines.
   */
  resetClockWatchdog(): void {
    this.lastClockSampleSec = -1;
    this.lastClockWallMs = 0;
    if (this.clockStalled()) {
      this.clockStalled.set(false);
    }
  }

  /**
   * Records a hardware clock sample while playback is supposedly playing.
   * Returns `true` if the active engine's hardware clock has stalled for > `stallThresholdMs`.
   */
  sampleHardwareClock(hardwareSec: number, isPlaying: boolean, stallThresholdMs = 2000): boolean {
    if (!isPlatformBrowser(this.platformId) || !isPlaying || !Number.isFinite(hardwareSec)) {
      this.resetClockWatchdog();
      return false;
    }

    const now = performance.now();
    if (this.lastClockSampleSec < 0 || Math.abs(hardwareSec - this.lastClockSampleSec) >= 0.03) {
      this.lastClockSampleSec = hardwareSec;
      this.lastClockWallMs = now;
      if (this.clockStalled()) {
        this.clockStalled.set(false);
      }
      return false;
    }

    const stalled = now - this.lastClockWallMs >= stallThresholdMs;
    if (stalled !== this.clockStalled()) {
      this.clockStalled.set(stalled);
    }
    return stalled;
  }

  /**
   * Verifies that an HTMLMediaElement (`<audio>` / `<video>`) is genuinely decoding and advancing
   * forward in time BEFORE allowing it to displace an already-playing engine.
   *
   * Zero blind fallback timers: if the media stream is dead, expired, or stalled, this resolves
   * `{proven: false, reason: 'timeout' | 'error' | 'paused'}` so the caller keeps the existing
   * audio engine alive with 0ms interruption.
   */
  waitForAudibleProof(
    mediaEl: HTMLMediaElement,
    options: AudibleProofOptions,
  ): Promise<AudibleProofResult> {
    if (!isPlatformBrowser(this.platformId)) {
      return Promise.resolve({proven: false, reason: 'cancelled', currentTimeSec: 0});
    }

    const minAdvanceSec = options.minAdvanceSec ?? 0.18;
    const timeoutMs = options.timeoutMs ?? 2400;
    const waitForSeek = options.waitForSeek ?? true;

    return new Promise<AudibleProofResult>((resolve) => {
      let settled = false;
      let baselineSec: number | null = null;
      let seekSettled = !waitForSeek || !mediaEl.seeking;
      let pollId: number | null = null;
      let timeoutId: number | null = null;
      let seekFallbackId: number | null = null;

      const finish = (proven: boolean, reason: AudibleProofResult['reason']) => {
        if (settled) return;
        settled = true;
        mediaEl.removeEventListener('seeked', onSeeked);
        mediaEl.removeEventListener('playing', onProgress);
        mediaEl.removeEventListener('timeupdate', onProgress);
        mediaEl.removeEventListener('error', onError);
        if (pollId !== null) window.clearInterval(pollId);
        if (timeoutId !== null) window.clearTimeout(timeoutId);
        if (seekFallbackId !== null) window.clearTimeout(seekFallbackId);
        resolve({
          proven,
          reason,
          currentTimeSec: Number.isFinite(mediaEl.currentTime) ? mediaEl.currentTime : 0,
        });
      };

      const evaluate = () => {
        if (settled) return;
        if (!options.isStillValid()) {
          finish(false, 'cancelled');
          return;
        }
        if (mediaEl.error) {
          finish(false, 'error');
          return;
        }
        if (!seekSettled) {
          if (!mediaEl.seeking && mediaEl.readyState >= 2) {
            seekSettled = true;
          } else {
            return;
          }
        }
        if (mediaEl.paused || mediaEl.ended) {
          return;
        }
        if (mediaEl.readyState < 3) {
          return;
        }

        const t = mediaEl.currentTime;
        if (!Number.isFinite(t)) return;

        if (baselineSec === null) {
          baselineSec = t;
          return;
        }

        // Handle rare seek wrap backwards right after readyState flips to 3
        if (t < baselineSec - 0.5) {
          baselineSec = t;
          return;
        }

        if (t - baselineSec >= minAdvanceSec) {
          finish(true, 'ok');
        }
      };

      const onSeeked = () => {
        seekSettled = true;
        baselineSec = Number.isFinite(mediaEl.currentTime) ? mediaEl.currentTime : null;
        evaluate();
      };

      const onProgress = () => evaluate();
      const onError = () => finish(false, 'error');

      mediaEl.addEventListener('seeked', onSeeked, {once: true});
      mediaEl.addEventListener('playing', onProgress);
      mediaEl.addEventListener('timeupdate', onProgress);
      mediaEl.addEventListener('error', onError, {once: true});

      if (!seekSettled) {
        seekFallbackId = window.setTimeout(() => {
          seekSettled = true;
          evaluate();
        }, 420);
      }

      pollId = window.setInterval(evaluate, 60);
      timeoutId = window.setTimeout(() => {
        if (!options.isStillValid()) {
          finish(false, 'cancelled');
        } else if (mediaEl.paused) {
          finish(false, 'paused');
        } else {
          finish(false, 'timeout');
        }
      }, timeoutMs);

      evaluate();
    });
  }
}

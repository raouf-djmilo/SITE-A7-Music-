import {isPlatformBrowser} from '@angular/common';
import {
  computed,
  DestroyRef,
  effect,
  inject,
  PLATFORM_ID,
  Signal,
  signal,
  untracked,
} from '@angular/core';

import {Track} from '../../app/core/music-models';
import {PlayerEngine} from '../../app/core/player-engine';
import {PipController} from '../player/pipController';
import {findActiveLineIndex, LyricLine, ParsedLyrics} from './lrcParser';
import {buildLyricsTrackKey, LyricsService} from './lyricsService';

export type LyricsLoadStatus = 'idle' | 'loading' | 'ready' | 'instrumental' | 'empty';

/** Psychoacoustic visual lead so highlights anticipate vocal onset like Apple Music & Spotify */
const VISUAL_LEAD_MS = 200;
/** Hard-resync rAF clock immediately if audio position jumps by >180ms (seek, buffer stall, rate glitch) */
const DRIFT_RESYNC_THRESHOLD_MS = 180;
/** Show pulsing interlude dots when intro silence exceeds 4 seconds */
const INTRO_INTERLUDE_MIN_MS = 4_000;
/** Show pulsing interlude dots when instrumental gap between lines exceeds 5 seconds */
const GAP_INTERLUDE_MIN_MS = 5_000;
const MIN_OFFSET_MS = -120_000;
const MAX_OFFSET_MS = 120_000;

export interface SyncedLyricsState {
  readonly status: Signal<LyricsLoadStatus>;
  readonly lyrics: Signal<ParsedLyrics | null>;
  readonly lines: Signal<readonly LyricLine[]>;
  readonly activeLineIndex: Signal<number>;
  /** `-1` during intro silence (>4s), `lineIdx` during mid-song instrumental breaks (>5s), else `null` */
  readonly interludeAfterIndex: Signal<number | null>;
  /** Per-track persistent timing offset in ms (`+` makes lyrics earlier, `-` delays lyrics for long intros) */
  readonly syncOffsetMs: Signal<number>;
  readonly isSynced: Signal<boolean>;
  readonly hasWordTimings: Signal<boolean>;
  readonly translationEnabled: Signal<boolean>;
  readonly translationLoading: Signal<boolean>;
  readonly translationLang: Signal<string>;
  readonly translatedLines: Signal<readonly string[] | null>;
  readonly suggestedSearchQuery: Signal<string>;
  readonly attachListContainer: (el: HTMLElement | null) => void;
  readonly toggleTranslation: () => void;
  readonly setTranslationLang: (lang: string) => void;
  readonly adjustSyncOffset: (deltaMs: number) => void;
  readonly resetSyncOffset: () => void;
  readonly syncToLine: (line: LyricLine) => number;
  readonly retry: () => void;
  readonly applyManualLyrics: (parsed: ParsedLyrics) => void;
  readonly seekToLine: (line: LyricLine) => void;
}

/**
 * Estimates when vocals finish on `line` so mid-song instrumental breaks (>5s)
 * trigger pulsing interlude dots even for standard line-synced LRC files.
 */
function estimateVocalEndMs(line: LyricLine): number {
  if (line.words && line.words.length > 0) {
    return line.words[line.words.length - 1].endMs;
  }
  const estimatedSpeechMs = Math.min(4_200, Math.max(1_800, line.text.length * 65));
  return Math.min(line.endMs, line.startMs + estimatedSpeechMs);
}

/**
 * Determines whether playback is currently inside an intro silence (>4s)
 * or a mid-song instrumental interlude (>5s).
 */
function computeInterludeAfterIndex(
  lines: readonly LyricLine[],
  activeIdx: number,
  effectiveMs: number,
): number | null {
  if (lines.length === 0) return null;

  // Intro silence before first line
  if (activeIdx < 0) {
    const firstStart = lines[0].startMs;
    if (firstStart >= INTRO_INTERLUDE_MIN_MS && effectiveMs < firstStart - 250) {
      return -1;
    }
    return null;
  }

  // Mid-song instrumental break between active line and next line
  const cur = lines[activeIdx];
  const next = lines[activeIdx + 1];
  if (!cur || !next) return null;

  const vocalEndMs = estimateVocalEndMs(cur);
  const gapMs = next.startMs - vocalEndMs;
  if (gapMs >= GAP_INTERLUDE_MIN_MS && effectiveMs >= vocalEndMs && effectiveMs < next.startMs - 250) {
    return activeIdx;
  }

  return null;
}

/**
 * High-Precision, Zero-Overheat Synced Lyrics Controller (`useSyncedLyrics`).
 *
 * Architecture:
 * 1. rAF Clock Interpolator: Anchored to `(lastPlayerTimeMs + (performance.now() - lastAnchorWallMs) * playbackRate)`,
 *    eliminating 250–500ms `timeupdate` / YouTube IFrame quantization lag. Auto-resyncs on drift >180ms or seek.
 * 2. Psychoacoustic Visual Lead (+200ms): Anticipates vocal onset cleanly like Apple Music & Spotify.
 * 3. Line-Change-Only Re-renders: `activeLineIndex` & `interludeAfterIndex` signals ONLY update on state transitions;
 *    word-level `--word-p` karaoke sweeps write directly to DOM CSS custom properties on the compositor thread.
 * 4. Auto-Suspend: Stops the rAF loop completely when Lyrics view is closed, paused, buffering, or `document.hidden`.
 */
export function useSyncedLyrics(active: Signal<boolean>): SyncedLyricsState {
  const platformId = inject(PLATFORM_ID);
  const destroyRef = inject(DestroyRef);
  const player = inject(PlayerEngine);
  const lyricsService = inject(LyricsService);
  const pip = inject(PipController);
  const isBrowser = isPlatformBrowser(platformId);

  const status = signal<LyricsLoadStatus>('idle');
  const lyrics = signal<ParsedLyrics | null>(null);
  const activeLineIndex = signal<number>(-1);
  const interludeAfterIndex = signal<number | null>(null);
  const syncOffsetMs = signal<number>(0);
  const translationEnabled = signal(false);
  const translationLoading = signal(false);
  const translationLang = signal('ar');
  const translatedLines = signal<readonly string[] | null>(null);
  const suggestedSearchQuery = signal('');
  const pageHidden = signal(isBrowser && typeof document !== 'undefined' ? document.hidden : false);

  const lines = computed<readonly LyricLine[]>(() => lyrics()?.lines ?? []);
  const isSynced = computed(() => Boolean(lyrics()?.synced));
  const hasWordTimings = computed(() => Boolean(lyrics()?.hasWordTimings));

  let loadedTrackKey = '';
  let fetchSeq = 0;
  let translateSeq = 0;
  let listContainerEl: HTMLElement | null = null;
  let rafId: number | null = null;
  let rafHostWin: Window | null = null;

  // Lightweight rAF Clock Interpolator State (plain scalars — zero Angular change detection per frame)
  let anchorPlayerMs = 0;
  let anchorWallMs = 0;
  let lastHardwareSampleMs = -1;
  let clockAnchored = false;
  const playbackRate = 1;

  const stopSyncLoop = (): void => {
    if (rafId !== null && isBrowser) {
      const host = rafHostWin ?? window;
      try {
        host.cancelAnimationFrame(rafId);
      } catch {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
      rafHostWin = null;
    }
  };

  const scheduleNextFrame = (cb: FrameRequestCallback): void => {
    const pipWin = pip.getActivePipWindow();
    if (pipWin && !pipWin.closed && typeof pipWin.requestAnimationFrame === 'function') {
      rafHostWin = pipWin;
      rafId = pipWin.requestAnimationFrame(cb);
    } else {
      rafHostWin = window;
      rafId = requestAnimationFrame(cb);
    }
  };

  const resetClock = (): void => {
    clockAnchored = false;
    lastHardwareSampleMs = -1;
  };

  /**
   * Re-anchors the high-resolution rAF clock against a fresh player time sample.
   * Snaps immediately on seeks/stalls (`|drift| > 180ms`) or `force = true`;
   * applies gentle phase-locking for minor oscillator skew (`25ms–180ms`) to prevent visual jitter.
   */
  const reanchorClock = (playerMs: number, force = false): void => {
    if (!isBrowser) return;
    const nowWall = performance.now();
    if (!clockAnchored || force) {
      anchorPlayerMs = playerMs;
      anchorWallMs = nowWall;
      lastHardwareSampleMs = playerMs;
      clockAnchored = true;
      return;
    }

    const predictedMs = anchorPlayerMs + (nowWall - anchorWallMs) * playbackRate;
    const drift = playerMs - predictedMs;

    if (Math.abs(drift) > DRIFT_RESYNC_THRESHOLD_MS) {
      anchorPlayerMs = playerMs;
      anchorWallMs = nowWall;
    } else if (Math.abs(drift) > 25) {
      // Gentle phase-lock (35% correction) keeps hardware clock & rAF smoothly aligned
      anchorPlayerMs = predictedMs + drift * 0.35;
      anchorWallMs = nowWall;
    }
    lastHardwareSampleMs = playerMs;
  };

  /**
   * Returns smooth 60fps interpolated playback time in ms while playing,
   * or exact player time when paused/buffering.
   */
  const getInterpolatedPlaybackMs = (): number => {
    const hardwareMs = player.getPreciseCurrentTimeMs();
    if (!isBrowser) return hardwareMs;

    const playing = untracked(() => player.isPlaying());
    const buffering = untracked(() => player.isBuffering());
    if (!playing || buffering) {
      reanchorClock(hardwareMs, true);
      return hardwareMs;
    }

    if (!clockAnchored) {
      reanchorClock(hardwareMs, true);
      return hardwareMs;
    }

    // Whenever the underlying `<audio>` or YouTube player emits a new tick, re-anchor smoothly
    if (Math.abs(hardwareMs - lastHardwareSampleMs) >= 1) {
      reanchorClock(hardwareMs, false);
    }

    // Hardware Clock Guard: never extrapolate more than 420ms beyond the last verified media clock tick.
    // Prevents ghost lyrics scrolling forward if audio stalls or drops during a mode switch.
    const elapsedWall = Math.min(420, Math.max(0, performance.now() - anchorWallMs));
    return Math.max(0, anchorPlayerMs + elapsedWall * playbackRate);
  };

  const toEffectiveMs = (playbackMs: number): number =>
    Math.max(0, playbackMs + VISUAL_LEAD_MS + untracked(() => syncOffsetMs()));

  /**
   * Updates ONLY CSS custom properties (`--word-p`) on the active line's word elements
   * directly on the compositor thread — zero Angular state mutations per frame.
   */
  const paintWordProgress = (
    effectiveMs: number,
    lineIdx: number,
    currentLines: readonly LyricLine[],
  ): void => {
    if (!listContainerEl || lineIdx < 0) return;
    const line = currentLines[lineIdx];
    if (!line?.words || line.words.length === 0) return;

    const lineNode = listContainerEl.querySelector<HTMLElement>(`[data-lyric-idx="${lineIdx}"]`);
    if (!lineNode) return;

    const wordNodes = lineNode.querySelectorAll<HTMLElement>('[data-word-idx]');
    const count = Math.min(wordNodes.length, line.words.length);
    for (let i = 0; i < count; i++) {
      const w = line.words[i];
      let p = 0;
      if (effectiveMs >= w.endMs) p = 100;
      else if (effectiveMs > w.startMs) {
        p = Math.min(
          100,
          Math.max(0, ((effectiveMs - w.startMs) / Math.max(1, w.endMs - w.startMs)) * 100),
        );
      }
      wordNodes[i].style.setProperty('--word-p', `${p.toFixed(1)}%`);
    }
  };

  /**
   * Evaluates binary-search active line + interlude dots at `effectiveMs`.
   * Emits Angular signal updates ONLY when integer indices actually transition.
   */
  const syncAtEffectiveMs = (data: ParsedLyrics, effectiveMs: number): void => {
    const nextIdx = findActiveLineIndex(data.lines, effectiveMs);
    if (nextIdx !== untracked(() => activeLineIndex())) {
      activeLineIndex.set(nextIdx);
    }

    const nextInterlude = computeInterludeAfterIndex(data.lines, nextIdx, effectiveMs);
    if (nextInterlude !== untracked(() => interludeAfterIndex())) {
      interludeAfterIndex.set(nextInterlude);
    }

    if (data.hasWordTimings && nextIdx >= 0) {
      paintWordProgress(effectiveMs, nextIdx, data.lines);
    }
  };

  const isUiOrPipActive = (): boolean =>
    untracked(() => active()) || untracked(() => pip.isPiPOpen());

  const isSuspendedByVisibility = (): boolean =>
    untracked(() => pageHidden()) && !untracked(() => pip.isPiPOpen());

  const runSyncLoop = (): void => {
    rafId = null;
    rafHostWin = null;
    if (
      !isBrowser ||
      isSuspendedByVisibility() ||
      !isUiOrPipActive() ||
      !untracked(() => player.isPlaying()) ||
      untracked(() => player.isBuffering())
    ) {
      return;
    }

    const data = untracked(() => lyrics());
    if (!data?.synced || data.lines.length === 0) return;

    const playbackMs = getInterpolatedPlaybackMs();
    const effectiveMs = toEffectiveMs(playbackMs);
    syncAtEffectiveMs(data, effectiveMs);

    scheduleNextFrame(runSyncLoop);
  };

  const startSyncLoopIfNeeded = (): void => {
    if (
      !isBrowser ||
      isSuspendedByVisibility() ||
      !isUiOrPipActive() ||
      !untracked(() => player.isPlaying()) ||
      untracked(() => player.isBuffering())
    ) {
      stopSyncLoop();
      return;
    }

    const data = untracked(() => lyrics());
    if (!data?.synced || data.lines.length === 0) {
      stopSyncLoop();
      return;
    }

    if (rafId === null) {
      reanchorClock(player.getPreciseCurrentTimeMs(), true);
      scheduleNextFrame(runSyncLoop);
    }
  };

  const persistOffset = (nextMs: number): void => {
    const clamped = Math.max(MIN_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(nextMs)));
    syncOffsetMs.set(clamped);

    const data = untracked(() => lyrics());
    if (data) {
      const updated: ParsedLyrics = {...data, offsetMs: clamped};
      lyrics.set(updated);
      void lyricsService.saveTrackOffset(data.trackKey, clamped);
      if (updated.synced && updated.lines.length > 0) {
        const playbackMs = getInterpolatedPlaybackMs();
        syncAtEffectiveMs(updated, Math.max(0, playbackMs + VISUAL_LEAD_MS + clamped));
      }
    }
  };

  const onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    const hidden = document.hidden;
    pageHidden.set(hidden);
    if (hidden && !untracked(() => pip.isPiPOpen())) {
      stopSyncLoop();
      resetClock();
    } else {
      const data = untracked(() => lyrics());
      if (isUiOrPipActive() && data?.synced) {
        stopSyncLoop();
        const nowMs = player.getPreciseCurrentTimeMs();
        reanchorClock(nowMs, true);
        syncAtEffectiveMs(data, toEffectiveMs(nowMs));
        startSyncLoopIfNeeded();
      }
    }
  };

  if (isBrowser && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const loadForTrack = async (track: Track, forceRefresh = false): Promise<void> => {
    const seq = ++fetchSeq;
    const trackKey = buildLyricsTrackKey(track);
    loadedTrackKey = trackKey;
    suggestedSearchQuery.set(lyricsService.getSanitizedQuery(track).displayQuery);

    status.set('loading');
    lyrics.set(null);
    activeLineIndex.set(-1);
    interludeAfterIndex.set(null);
    syncOffsetMs.set(0);
    translatedLines.set(null);
    translationLoading.set(false);
    stopSyncLoop();
    resetClock();

    const parsed = await lyricsService.getLyrics(track, {forceRefresh});
    if (seq !== fetchSeq) return;

    if (!parsed) {
      status.set('empty');
      return;
    }

    lyrics.set(parsed);
    const savedOffset = typeof parsed.offsetMs === 'number' ? parsed.offsetMs : 0;
    syncOffsetMs.set(savedOffset);

    if (parsed.instrumental) {
      status.set('instrumental');
      return;
    }
    if (parsed.lines.length === 0) {
      status.set('empty');
      return;
    }

    status.set('ready');

    // Auto-select smart default translation target language (Arabic <-> English)
    const smartLang = lyricsService.detectDefaultTargetLang(parsed.lines);
    translationLang.set(smartLang);

    // Immediate O(log N) binary search snap with visual lead + saved offset
    if (parsed.synced) {
      const nowMs = player.getPreciseCurrentTimeMs();
      reanchorClock(nowMs, true);
      const effMs = Math.max(0, nowMs + VISUAL_LEAD_MS + savedOffset);
      syncAtEffectiveMs(parsed, effMs);
      if (parsed.hasWordTimings) {
        queueMicrotask(() => {
          const idx = untracked(() => activeLineIndex());
          if (idx >= 0) paintWordProgress(effMs, idx, parsed.lines);
        });
      }
      startSyncLoopIfNeeded();
    }

    if (translationEnabled()) {
      void runTranslation(parsed, smartLang);
    }
  };

  const runTranslation = async (data: ParsedLyrics, targetLang: string): Promise<void> => {
    const seq = ++translateSeq;
    translationLoading.set(true);
    const res = await lyricsService.translateLyrics(data.trackKey, data.lines, targetLang);
    if (seq !== translateSeq) return;
    translationLoading.set(false);
    if (res) {
      translatedLines.set(res.lines);
    }
  };

  // Effect 1: Lazy-load lyrics ONLY when Lyrics view OR Floating Document PiP is active
  effect(() => {
    const isOpen = active() || pip.isPiPOpen();
    const track = player.currentTrack();

    if (!isOpen || !track) {
      stopSyncLoop();
      resetClock();
      return;
    }

    const key = buildLyricsTrackKey(track);
    if (key !== loadedTrackKey || status() === 'idle') {
      untracked(() => {
        void loadForTrack(track, false);
      });
    } else {
      // Re-opened on same track -> instant 0ms snap to interpolated timestamp
      untracked(() => {
        const data = lyrics();
        if (data?.synced) {
          const nowMs = player.getPreciseCurrentTimeMs();
          reanchorClock(nowMs, true);
          syncAtEffectiveMs(data, toEffectiveMs(nowMs));
          startSyncLoopIfNeeded();
        }
      });
    }
  });

  // Effect 2: Re-anchor rAF clock on player `timeupdate` / `seekTo` / Music<->Video engine switches
  effect(() => {
    const isOpen = active() || pip.isPiPOpen();
    const hidden = pageHidden() && !pip.isPiPOpen();
    const data = lyrics();
    const currentSec = player.currentTime();
    // Subscribe to stageMode & activeEngine so Video <-> Music switches immediately re-anchor clock
    const mode = player.stageMode();
    const engine = player.activeEngine();
    void mode;
    void engine;

    if (!isOpen || hidden || !data?.synced || data.lines.length === 0) {
      return;
    }

    const playerMs = currentSec * 1000;
    const playing = untracked(() => player.isPlaying());
    const buffering = untracked(() => player.isBuffering());

    untracked(() => {
      reanchorClock(playerMs, !playing || buffering);
      const effectiveMs = toEffectiveMs(playing && !buffering ? getInterpolatedPlaybackMs() : playerMs);
      syncAtEffectiveMs(data, effectiveMs);
    });
  });

  // Effect 3: Run high-precision rAF clock strictly while open/PiP + visible + playing + not buffering + synced
  effect(() => {
    const isOpen = active() || pip.isPiPOpen();
    const hidden = pageHidden() && !pip.isPiPOpen();
    const playing = player.isPlaying();
    const buffering = player.isBuffering();
    const data = lyrics();

    if (isOpen && !hidden && playing && !buffering && data?.synced && data.lines.length > 0) {
      startSyncLoopIfNeeded();
    } else {
      stopSyncLoop();
    }
  });

  destroyRef.onDestroy(() => {
    stopSyncLoop();
    if (isBrowser && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  });

  return {
    status: status.asReadonly(),
    lyrics: lyrics.asReadonly(),
    lines,
    activeLineIndex: activeLineIndex.asReadonly(),
    interludeAfterIndex: interludeAfterIndex.asReadonly(),
    syncOffsetMs: syncOffsetMs.asReadonly(),
    isSynced,
    hasWordTimings,
    translationEnabled: translationEnabled.asReadonly(),
    translationLoading: translationLoading.asReadonly(),
    translationLang: translationLang.asReadonly(),
    translatedLines: translatedLines.asReadonly(),
    suggestedSearchQuery: suggestedSearchQuery.asReadonly(),
    attachListContainer: (el: HTMLElement | null) => {
      listContainerEl = el;
    },
    toggleTranslation: () => {
      const next = !translationEnabled();
      translationEnabled.set(next);
      if (next) {
        const data = lyrics();
        if (data && data.lines.length > 0 && !translatedLines()) {
          void runTranslation(data, translationLang());
        }
      }
    },
    setTranslationLang: (lang: string) => {
      const clean = lang.trim();
      if (!clean) return;
      translationLang.set(clean);
      translationEnabled.set(true);
      translatedLines.set(null);
      const data = lyrics();
      if (data && data.lines.length > 0) {
        void runTranslation(data, clean);
      }
    },
    adjustSyncOffset: (deltaMs: number) => {
      persistOffset(untracked(() => syncOffsetMs()) + deltaMs);
    },
    resetSyncOffset: () => {
      persistOffset(0);
    },
    /**
     * 1-tap Live Re-Sync: computes `offsetMs = selectedLine.startMs - currentPlaybackMs`
     * so the tapped lyric line locks onto the exact current vocal position and saves permanently to IndexedDB.
     */
    syncToLine: (line: LyricLine): number => {
      const playbackMs = getInterpolatedPlaybackMs();
      const computedOffset = Math.round(line.startMs - playbackMs);
      persistOffset(computedOffset);
      return Math.max(MIN_OFFSET_MS, Math.min(MAX_OFFSET_MS, computedOffset));
    },
    retry: () => {
      const track = player.currentTrack();
      if (track) {
        void loadForTrack(track, true);
      }
    },
    applyManualLyrics: (parsed: ParsedLyrics) => {
      loadedTrackKey = parsed.trackKey;
      lyrics.set(parsed);
      const savedOffset = typeof parsed.offsetMs === 'number' ? parsed.offsetMs : 0;
      syncOffsetMs.set(savedOffset);
      translatedLines.set(null);
      translationLoading.set(false);
      interludeAfterIndex.set(null);
      resetClock();

      if (parsed.instrumental) {
        status.set('instrumental');
        activeLineIndex.set(-1);
        stopSyncLoop();
        return;
      }
      if (parsed.lines.length === 0) {
        status.set('empty');
        activeLineIndex.set(-1);
        stopSyncLoop();
        return;
      }

      status.set('ready');
      const smartLang = lyricsService.detectDefaultTargetLang(parsed.lines);
      translationLang.set(smartLang);

      if (parsed.synced) {
        const nowMs = player.getPreciseCurrentTimeMs();
        reanchorClock(nowMs, true);
        const effMs = Math.max(0, nowMs + VISUAL_LEAD_MS + savedOffset);
        syncAtEffectiveMs(parsed, effMs);
        if (parsed.hasWordTimings) {
          queueMicrotask(() => {
            const idx = untracked(() => activeLineIndex());
            if (idx >= 0) paintWordProgress(effMs, idx, parsed.lines);
          });
        }
        startSyncLoopIfNeeded();
      } else {
        activeLineIndex.set(-1);
        stopSyncLoop();
      }

      if (translationEnabled()) {
        void runTranslation(parsed, smartLang);
      }
    },
    seekToLine: (line: LyricLine) => {
      if (!isSynced()) return;
      const offset = untracked(() => syncOffsetMs());
      const targetSec = Math.max(0, (line.startMs - offset) / 1000);
      reanchorClock(targetSec * 1000, true);
      activeLineIndex.set(line.index);
      interludeAfterIndex.set(null);
      player.seekTo(targetSec);
      if (!player.isPlaying()) {
        player.togglePlay();
      }
    },
  };
}

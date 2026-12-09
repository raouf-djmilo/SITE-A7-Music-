import {isPlatformBrowser} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  PLATFORM_ID,
  signal,
  viewChild,
} from '@angular/core';
import {FormControl, ReactiveFormsModule} from '@angular/forms';

import {CoverFluidPalette} from '../../app/core/color-extractor';
import {Track} from '../../app/core/music-models';
import {PlayerEngine} from '../../app/core/player-engine';
import {PipController} from '../player/pipController';
import {BidiSegment, detectBidiLineDir, detectWordDir, splitBidiSegments} from './bidiHelper';
import {LyricLine} from './lrcParser';
import {LyricsService, ManualLyricsCandidate} from './lyricsService';
import {useSyncedLyrics} from './useSyncedLyrics';

const TRANSLATION_LANGUAGES: readonly {code: string; label: string; short: string}[] = [
  {code: 'ar', label: 'Arabic', short: 'AR'},
  {code: 'en', label: 'English', short: 'EN'},
  {code: 'fr', label: 'French', short: 'FR'},
  {code: 'es', label: 'Spanish', short: 'ES'},
  {code: 'de', label: 'German', short: 'DE'},
  {code: 'tr', label: 'Turkish', short: 'TR'},
  {code: 'ja', label: 'Japanese', short: 'JA'},
  {code: 'ko', label: 'Korean', short: 'KO'},
];

const SCROLL_DURATION_MS = 220;
const UPPER_THIRD_RATIO = 0.36;

/**
 * Spotify / Apple Music–style Synced Lyrics & Transcripts Overlay View.
 *
 * Performance & Precision Guarantees:
 * - Zero live GPU blur (`backdrop-filter`) behind scrolling lyrics; static dominant-color backdrop only.
 * - 60fps `rAF` clock interpolator with `+200ms` psychoacoustic visual lead eliminates `timeupdate` lag.
 * - Line-change-only Angular signal updates; word-by-word `--word-p` sweep runs directly on compositor.
 * - Per-track persistent Sync Timing offset + 1-tap Live Re-Sync saved in IndexedDB.
 * - Pulsing instrumental interlude dots (`• • •`) during intros (>4s) and breaks (>5s).
 * - Snappy ~220ms upper-third (~36%) eased auto-scroll keeps rapid verses effortlessly in view.
 */
@Component({
  selector: 'app-lyrics-overlay-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule],
  host: {
    '(window:keydown)': 'onWindowKeydown($event)',
  },
  template: `
    @if (layoutMode() === 'video-subtitle') {
      <!-- Cinematic Video Subtitle Strip (Single shared useSyncedLyrics engine — zero extra timers!) -->
      <section
        aria-label="Cinematic video subtitles"
        class="w-full rounded-2xl bg-black/55 border border-white/14 px-4 sm:px-5 py-3 flex items-center justify-between gap-3 text-white select-none"
      >
        <div class="min-w-0 flex-1 text-center sm:text-start">
          @if (synced.status() === 'loading') {
            <p class="text-[14px] font-medium text-white/55 animate-pulse">Loading synced lyrics...</p>
          } @else if (synced.status() === 'ready' && synced.interludeAfterIndex() !== null) {
            <div class="inline-flex items-center gap-2 py-1" aria-label="Instrumental interlude">
              <span class="a7-interlude-dot" aria-hidden="true"></span>
              <span class="a7-interlude-dot" aria-hidden="true"></span>
              <span class="a7-interlude-dot" aria-hidden="true"></span>
            </div>
          } @else if (activeSubtitleLine(); as cue) {
            <p
              [attr.dir]="lineDir(cue.text)"
              class="a7-bidi-plaintext font-display text-[17px] sm:text-[20px] font-bold tracking-[-0.015em] text-white leading-snug line-clamp-2"
            >
              @for (seg of bidiSegments(cue.text); track $index) {
                @if (seg.isolateDir) {
                  <bdi [attr.dir]="seg.isolateDir" class="a7-bidi-iso">{{ seg.text }}</bdi>
                } @else {
                  {{ seg.text }}
                }
              }
            </p>
            @if (cue.translation) {
              <p
                [attr.dir]="lineDir(cue.translation)"
                class="a7-bidi-plaintext mt-1 text-[13.5px] sm:text-[14.5px] font-medium text-white/80 leading-snug line-clamp-2"
              >
                @for (seg of bidiSegments(cue.translation); track $index) {
                  @if (seg.isolateDir) {
                    <bdi [attr.dir]="seg.isolateDir" class="a7-bidi-iso">{{ seg.text }}</bdi>
                  } @else {
                    {{ seg.text }}
                  }
                }
              </p>
            }
          } @else {
            <p class="text-[13.5px] text-white/60">
              {{ synced.status() === 'empty' ? 'No synced lyrics found for this video.' : 'Waiting for vocals...' }}
            </p>
          }
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          @if (synced.status() === 'ready' && synced.lines().length > 0) {
            <button
              type="button"
              (click)="onToggleTranslate()"
              [attr.aria-pressed]="synced.translationEnabled()"
              aria-label="Toggle subtitle translation"
              class="min-h-[34px] px-2.5 rounded-full text-[11.5px] font-semibold transition-colors cursor-pointer apple-press"
              [class.bg-white]="synced.translationEnabled()"
              [class.text-[#111113]]="synced.translationEnabled()"
              [class.bg-white/14]="!synced.translationEnabled()"
              [class.text-white]="!synced.translationEnabled()"
              [class.hover:bg-white/24]="!synced.translationEnabled()"
            >
              {{ synced.translationLoading() ? '...' : 'TR' }}
            </button>
          }
          <button
            type="button"
            (click)="toggleSubtitleMode.emit()"
            aria-label="Switch to side-by-side split lyrics"
            class="min-h-[34px] px-3 rounded-full bg-white/14 hover:bg-white/24 text-white text-[11.5px] font-semibold transition-colors cursor-pointer apple-press whitespace-nowrap"
          >
            Split View
          </button>
          <button
            type="button"
            (click)="closeLyrics.emit()"
            aria-label="Hide subtitles"
            class="w-8 h-8 rounded-full bg-white/12 hover:bg-white/22 text-white inline-flex items-center justify-center transition-colors cursor-pointer apple-press"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </section>
    } @else {
    <section
      aria-label="Synced lyrics"
      class="relative flex flex-col w-full h-full min-h-0 select-none text-white"
    >
      <!-- Top Bar: Compact Track Header on Mobile (full mode) or Quiet Label (video-split/desktop) + Controls -->
      <div class="shrink-0 flex items-center justify-between gap-2.5 px-4 sm:px-6 pt-2.5 pb-2">
        <!-- Mobile / Compact Track Context (only in full Music Lyrics view; hidden when Video sits above!) -->
        @if (layoutMode() === 'full') {
          <div class="flex lg:hidden items-center gap-3 min-w-0 flex-1">
            @if (track(); as t) {
              <img
                [src]="coverUrl() || t.thumbnail"
                [alt]="t.title"
                referrerpolicy="no-referrer"
                class="w-11 h-11 rounded-[10px] object-cover shrink-0 ring-1 ring-white/15 shadow-sm"
              />
              <div class="min-w-0 flex-1">
                <p class="font-display text-[15px] font-bold tracking-[-0.015em] text-white truncate leading-tight">
                  {{ t.title }}
                </p>
                <p class="text-[12.5px] text-white/70 truncate leading-tight mt-0.5">
                  {{ t.artist }}
                </p>
              </div>
            }
          </div>
        } @else {
          <div class="flex lg:hidden items-center gap-2 text-[13px] font-semibold text-white/80 min-w-0">
            <span>Synced Lyrics</span>
          </div>
        }

        <!-- Desktop Quiet Title Label -->
        <div class="hidden lg:flex items-center gap-2 text-[13px] font-medium text-white/70 min-w-0">
          <span>Lyrics</span>
          @if (synced.status() === 'ready' && synced.lyrics()?.isLiveEstimated) {
            <span aria-hidden="true">&middot;</span>
            <button
              type="button"
              (click)="openLiveSyncPicker()"
              class="text-white/75 hover:text-white underline-offset-2 hover:underline transition-colors cursor-pointer truncate"
            >
              Studio Lyrics &middot; Tap to sync
            </button>
          } @else if (synced.status() === 'ready' && !synced.isSynced()) {
            <span aria-hidden="true">&middot;</span>
            <span class="text-white/55">Plain text</span>
          } @else if (synced.status() === 'ready' && synced.lyrics()?.source === 'youtube-timedtext') {
            <span aria-hidden="true">&middot;</span>
            <span class="text-white/55">Timed captions</span>
          }
        </div>

        <!-- Right Controls: Subtitle Strip (video-split) + Sync Timing + Manual Search + Translate + Close -->
        <div class="relative flex items-center gap-1.5 shrink-0">
          @if (layoutMode() === 'video-split' && synced.status() === 'ready' && synced.lines().length > 0) {
            <button
              type="button"
              (click)="toggleSubtitleMode.emit()"
              aria-label="Switch to cinematic subtitle strip"
              title="Cinematic subtitle strip"
              class="hidden lg:inline-flex min-h-[36px] px-2.5 rounded-full bg-black/32 hover:bg-black/48 border border-white/20 shadow-sm text-white text-[11.5px] font-semibold items-center gap-1 transition-colors cursor-pointer apple-press whitespace-nowrap"
            >
              <span>Subtitles</span>
            </button>
          }
          @if (synced.status() === 'ready' && synced.lines().length > 0) {
            <!-- Sync Timing Popover Toggle (only for synced lyrics) -->
            @if (synced.isSynced()) {
              <button
                type="button"
                (click)="toggleSyncPanel()"
                [attr.aria-pressed]="syncPanelOpen()"
                aria-label="Adjust lyrics sync timing"
                title="Sync timing (shortcuts: [ and ])"
                class="min-h-[36px] rounded-full inline-flex items-center justify-center gap-1.5 border shadow-sm transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 whitespace-nowrap"
                [class.px-2.5]="synced.syncOffsetMs() !== 0"
                [class.min-w-[36px]]="synced.syncOffsetMs() === 0"
                [class.bg-white]="syncPanelOpen()"
                [class.text-[#111113]]="syncPanelOpen()"
                [class.border-white]="syncPanelOpen()"
                [class.bg-black/32]="!syncPanelOpen()"
                [class.text-white]="!syncPanelOpen()"
                [class.border-white/20]="!syncPanelOpen()"
                [class.hover:bg-black/48]="!syncPanelOpen()"
              >
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="13" r="8" />
                  <path d="M12 9v4l2 2" />
                  <path d="M5 3 2 6" />
                  <path d="m22 6-3-3" />
                  <path d="M10 2h4" />
                </svg>
                @if (synced.syncOffsetMs() !== 0) {
                  <span class="text-[11.5px] font-semibold tabular-nums">
                    {{ formattedCompactOffset() }}
                  </span>
                }
              </button>
            }

            <!-- Manual Match / Search Toggle -->
            <button
              type="button"
              (click)="toggleManualPanel()"
              [attr.aria-pressed]="manualPanelOpen()"
              aria-label="Search lyrics manually"
              title="Search different lyrics"
              class="min-h-[36px] min-w-[36px] rounded-full inline-flex items-center justify-center border shadow-sm transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              [class.bg-white]="manualPanelOpen()"
              [class.text-[#111113]]="manualPanelOpen()"
              [class.border-white]="manualPanelOpen()"
              [class.bg-black/32]="!manualPanelOpen()"
              [class.text-white]="!manualPanelOpen()"
              [class.border-white/20]="!manualPanelOpen()"
              [class.hover:bg-black/48]="!manualPanelOpen()"
            >
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
            </button>

            @if (synced.translationEnabled()) {
              <button
                type="button"
                (click)="langMenuOpen.set(!langMenuOpen())"
                [attr.aria-expanded]="langMenuOpen()"
                aria-label="Choose translation language"
                class="min-h-[36px] px-2.5 rounded-full bg-black/32 hover:bg-black/48 border border-white/20 shadow-sm text-white text-[11.5px] font-semibold tracking-wide inline-flex items-center gap-1 transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 whitespace-nowrap"
              >
                <span>{{ currentLangShort() }}</span>
                <svg class="w-3 h-3 opacity-80" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            }

            <button
              type="button"
              (click)="onToggleTranslate()"
              [attr.aria-pressed]="synced.translationEnabled()"
              aria-label="Translate lyrics"
              class="min-h-[36px] px-3 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 border shadow-sm transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 whitespace-nowrap"
              [class.bg-white]="synced.translationEnabled()"
              [class.text-[#111113]]="synced.translationEnabled()"
              [class.border-white]="synced.translationEnabled()"
              [class.bg-black/32]="!synced.translationEnabled()"
              [class.text-white]="!synced.translationEnabled()"
              [class.border-white/20]="!synced.translationEnabled()"
              [class.hover:bg-black/48]="!synced.translationEnabled()"
            >
              @if (synced.translationLoading()) {
                <span
                  class="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin"
                  aria-hidden="true"
                ></span>
              } @else {
                <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m5 8 6 6" />
                  <path d="m4 14 6-6 2-3" />
                  <path d="M2 5h12" />
                  <path d="M7 2h1" />
                  <path d="m22 22-5-10-5 10" />
                  <path d="M14 18h6" />
                </svg>
              }
              <span class="hidden sm:inline">Translate</span>
            </button>

            <!-- Compact Language Picker Dropdown (Solid tinted surface — zero backdrop-filter!) -->
            @if (langMenuOpen()) {
              <div
                role="menu"
                aria-label="Translation language"
                class="absolute right-0 top-11 z-30 w-40 rounded-2xl border border-white/15 p-1.5 shadow-xl"
                [style.backgroundColor]="palette().baseBg"
              >
                @for (lang of languages; track lang.code) {
                  <button
                    type="button"
                    role="menuitemradio"
                    [attr.aria-checked]="synced.translationLang() === lang.code"
                    (click)="selectLanguage(lang.code)"
                    class="w-full px-3 py-2 rounded-xl text-left text-[13px] font-medium flex items-center justify-between transition-colors cursor-pointer"
                    [class.bg-white/18]="synced.translationLang() === lang.code"
                    [class.text-white]="synced.translationLang() === lang.code"
                    [class.text-white/75]="synced.translationLang() !== lang.code"
                    [class.hover:bg-white/10]="synced.translationLang() !== lang.code"
                  >
                    <span>{{ lang.label }}</span>
                    <span class="text-[11px] font-semibold opacity-70">{{ lang.short }}</span>
                  </button>
                }
              </div>
            }
          }

          <button
            type="button"
            (click)="closeLyrics.emit()"
            aria-label="Back to cover art"
            class="lg:hidden min-h-[36px] min-w-[36px] rounded-full bg-black/32 hover:bg-black/48 border border-white/20 shadow-sm text-white inline-flex items-center justify-center transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </div>

      <!-- Mobile Quiet Context Notice for Studio Lyrics matched to a Live Recording -->
      @if (synced.status() === 'ready' && synced.lyrics()?.isLiveEstimated && !syncPanelOpen()) {
        <div class="lg:hidden shrink-0 px-4 sm:px-6 pb-1.5">
          <button
            type="button"
            (click)="openLiveSyncPicker()"
            class="text-[12px] font-medium text-white/70 hover:text-white transition-colors cursor-pointer"
          >
            Studio Lyrics &middot; Tap to sync timing
          </button>
        </div>
      }

      <!-- Compact Sync Timing Popover Bar (Zero GPU blur, persists offsetMs per track in IndexedDB) -->
      @if (syncPanelOpen() && synced.status() === 'ready' && synced.isSynced()) {
        <div class="shrink-0 px-4 sm:px-6 pb-2.5">
          <div class="rounded-2xl bg-black/30 border border-white/15 px-3.5 py-3 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 text-[12.5px]">
                <span class="font-semibold text-white">Sync Timing</span>
                <span aria-hidden="true" class="text-white/40">&middot;</span>
                <span class="font-mono text-[12px] text-white/85 tabular-nums">
                  {{ formattedFullOffset() }}
                </span>
                @if (syncFeedback(); as msg) {
                  <span aria-hidden="true" class="text-white/40">&middot;</span>
                  <span class="text-[12px] font-medium text-emerald-300">{{ msg }}</span>
                }
              </div>

              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  (click)="nudgeOffset(-500)"
                  title="Delay lyrics 0.5s (Shift+[)"
                  class="min-h-[34px] px-2.5 rounded-xl bg-white/12 hover:bg-white/22 text-white text-[12px] font-semibold tabular-nums transition-colors cursor-pointer apple-press"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  (click)="nudgeOffset(-250)"
                  title="Delay lyrics 0.25s ([)"
                  class="min-h-[34px] px-2.5 rounded-xl bg-white/12 hover:bg-white/22 text-white text-[12px] font-semibold tabular-nums transition-colors cursor-pointer apple-press"
                >
                  -0.25s
                </button>
                <button
                  type="button"
                  (click)="nudgeOffset(250)"
                  title="Advance lyrics 0.25s (])"
                  class="min-h-[34px] px-2.5 rounded-xl bg-white/12 hover:bg-white/22 text-white text-[12px] font-semibold tabular-nums transition-colors cursor-pointer apple-press"
                >
                  +0.25s
                </button>
                <button
                  type="button"
                  (click)="nudgeOffset(500)"
                  title="Advance lyrics 0.5s (Shift+])"
                  class="min-h-[34px] px-2.5 rounded-xl bg-white/12 hover:bg-white/22 text-white text-[12px] font-semibold tabular-nums transition-colors cursor-pointer apple-press"
                >
                  +0.5s
                </button>
                @if (synced.syncOffsetMs() !== 0) {
                  <button
                    type="button"
                    (click)="onResetOffset()"
                    title="Reset sync offset (\\)"
                    class="min-h-[34px] px-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white/80 hover:text-white text-[12px] font-medium transition-colors cursor-pointer apple-press"
                  >
                    Reset
                  </button>
                }
              </div>
            </div>

            <!-- 1-Tap Live Re-Sync Actions -->
            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  (click)="onSyncToCurrentLine()"
                  class="min-h-[36px] px-3.5 rounded-xl bg-white text-[#111113] text-[12px] font-semibold hover:bg-white/90 transition-colors cursor-pointer apple-press whitespace-nowrap"
                >
                  Sync to Current Line
                </button>
                <button
                  type="button"
                  (click)="toggleSyncPickMode()"
                  [attr.aria-pressed]="syncPickMode()"
                  class="min-h-[36px] px-3 rounded-xl text-[12px] font-semibold transition-colors cursor-pointer apple-press whitespace-nowrap"
                  [class.bg-emerald-400]="syncPickMode()"
                  [class.text-[#0b130e]]="syncPickMode()"
                  [class.bg-white/14]="!syncPickMode()"
                  [class.text-white]="!syncPickMode()"
                  [class.hover:bg-white/22]="!syncPickMode()"
                >
                  {{ syncPickMode() ? 'Tap the Line You Hear Now...' : 'Pick Line to Sync' }}
                </button>
              </div>

              <span class="hidden sm:inline text-[11.5px] text-white/55">
                Saved per track &middot; Keys [ ]
              </span>
            </div>
          </div>
        </div>
      }

      <!-- Inline Manual Search Drawer (when toggled on top of existing lyrics) -->
      @if (manualPanelOpen() && synced.status() === 'ready') {
        <div class="shrink-0 px-4 sm:px-6 pb-3">
          <form
            (submit)="onManualSearchSubmit($event)"
            class="flex items-center gap-2 rounded-2xl bg-black/25 border border-white/15 px-3 py-1.5"
          >
            <input
              type="search"
              [formControl]="manualQueryControl"
              placeholder="Artist and song title (e.g. Cheb Khaled Nebghik)"
              aria-label="Search lyrics manually"
              class="flex-1 min-w-0 bg-transparent text-[14px] text-white placeholder:text-white/50 focus:outline-none py-1.5"
            />
            <button
              type="submit"
              [disabled]="manualSearching()"
              class="min-h-[36px] px-3.5 rounded-xl bg-white text-[#111113] text-xs font-semibold hover:bg-white/90 transition-colors cursor-pointer apple-press whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {{ manualSearching() ? 'Searching...' : 'Search' }}
            </button>
          </form>

          @if (manualResults().length > 0) {
            <div class="mt-2 max-h-52 overflow-y-auto no-scrollbar rounded-2xl bg-black/30 border border-white/12 divide-y divide-white/10">
              @for (cand of manualResults(); track cand.id) {
                <button
                  type="button"
                  (click)="onSelectManualCandidate(cand)"
                  class="w-full px-3.5 py-2.5 text-left hover:bg-white/10 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div class="min-w-0 flex-1">
                    <p class="text-[13.5px] font-semibold text-white truncate">{{ cand.trackName }}</p>
                    <p class="text-[12px] text-white/65 truncate mt-0.5">
                      {{ cand.artistName }}
                      @if (cand.durationLabel) {
                        <span aria-hidden="true"> &middot; </span>
                        <span class="tabular-nums">{{ cand.durationLabel }}</span>
                      }
                      <span aria-hidden="true"> &middot; </span>
                      <span>{{ cand.synced ? 'Synced' : 'Plain text' }}</span>
                    </p>
                  </div>
                  <span class="text-xs font-semibold text-white/85 shrink-0">Use</span>
                </button>
              }
            </div>
          } @else if (manualSearchedOnce() && !manualSearching()) {
            <p class="mt-2 px-1 text-xs text-white/65">
              No lyrics matched that query. Try typing the artist name and song title in Latin or Arabic.
            </p>
          }
        </div>
      }

      <!-- Scrollable Lyrics Canvas (Pure compositor mask fade, ZERO backdrop-filter!) -->
      <div
        #lyricsScroll
        (wheel)="onManualScrollInteraction()"
        (touchstart)="onManualScrollInteraction()"
        (pointerdown)="onManualScrollInteraction()"
        class="a7-lyrics-scroll relative flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 sm:px-7 lg:px-8"
      >
        @switch (synced.status()) {
          @case ('loading') {
            <div class="h-full min-h-[260px] flex flex-col justify-center gap-5 py-12 max-w-xl">
              <div class="h-7 w-4/5 rounded-xl bg-white/14 animate-pulse"></div>
              <div class="h-7 w-3/5 rounded-xl bg-white/10 animate-pulse"></div>
              <div class="h-7 w-5/6 rounded-xl bg-white/10 animate-pulse"></div>
              <div class="h-7 w-2/3 rounded-xl bg-white/8 animate-pulse"></div>
              <div class="h-7 w-3/4 rounded-xl bg-white/8 animate-pulse"></div>
            </div>
          }

          @case ('instrumental') {
            <div class="h-full min-h-[260px] flex flex-col items-center justify-center text-center px-6">
              <svg class="w-11 h-11 text-white/65 mb-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18V5l12-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="16" r="3" />
              </svg>
              <p class="font-display text-xl font-bold text-white">Instrumental Track</p>
              <p class="text-sm text-white/65 mt-1.5 max-w-xs">
                Sit back and enjoy the music — this track has no vocals.
              </p>
            </div>
          }

          @case ('empty') {
            <div class="min-h-full flex flex-col items-center justify-center py-8 px-2 sm:px-4">
              <div class="w-full max-w-md space-y-5">
                <div class="text-center space-y-1.5">
                  <svg class="w-9 h-9 text-white/60 mx-auto mb-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    <path d="M8 9h8" />
                    <path d="M8 13h5" />
                  </svg>
                  <p class="font-display text-lg sm:text-xl font-bold text-white">
                    Search Lyrics Manually
                  </p>
                  <p class="text-[13.5px] text-white/70">
                    Edit the song title or artist below to find and save lyrics for this track.
                  </p>
                </div>

                <!-- Interactive Pre-Filled Manual Search Form -->
                <form
                  (submit)="onManualSearchSubmit($event)"
                  class="flex items-center gap-2 rounded-2xl bg-black/25 border border-white/18 px-3.5 py-2"
                >
                  <svg class="w-4 h-4 text-white/55 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    type="search"
                    [formControl]="manualQueryControl"
                    placeholder="e.g. Cheb Khaled Nebghik"
                    aria-label="Search lyrics by artist and song title"
                    class="flex-1 min-w-0 bg-transparent text-[14.5px] text-white placeholder:text-white/45 focus:outline-none py-1"
                  />
                  <button
                    type="submit"
                    [disabled]="manualSearching()"
                    class="min-h-[40px] px-4 rounded-xl bg-white text-[#111113] text-xs font-semibold hover:bg-white/90 transition-colors cursor-pointer apple-press whitespace-nowrap shrink-0 disabled:opacity-60"
                  >
                    {{ manualSearching() ? 'Searching...' : 'Search' }}
                  </button>
                </form>

                <!-- Search Results List -->
                @if (manualResults().length > 0) {
                  <div class="rounded-2xl bg-black/25 border border-white/14 divide-y divide-white/10 overflow-hidden">
                    @for (cand of manualResults(); track cand.id) {
                      <button
                        type="button"
                        (click)="onSelectManualCandidate(cand)"
                        class="w-full min-h-[56px] px-4 py-3 text-left hover:bg-white/10 transition-colors flex items-center justify-between gap-3 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                      >
                        <div class="min-w-0 flex-1">
                          <p class="text-[14px] font-semibold text-white truncate">
                            {{ cand.trackName }}
                          </p>
                          <p class="text-[12.5px] text-white/65 truncate mt-0.5">
                            {{ cand.artistName }}
                            @if (cand.durationLabel) {
                              <span aria-hidden="true"> &middot; </span>
                              <span class="tabular-nums">{{ cand.durationLabel }}</span>
                            }
                            <span aria-hidden="true"> &middot; </span>
                            <span>{{ cand.synced ? 'Synced' : 'Plain text' }}</span>
                          </p>
                        </div>
                        <span class="text-xs font-semibold text-white/90 shrink-0 whitespace-nowrap">
                          Save &amp; Open
                        </span>
                      </button>
                    }
                  </div>
                } @else if (manualSearchedOnce() && !manualSearching()) {
                  <p class="text-center text-xs text-white/65">
                    No matching lyrics found for &ldquo;{{ manualQueryControl.value }}&rdquo;. Try simplifying to artist + song name.
                  </p>
                }

                <div class="flex justify-center pt-1">
                  <button
                    type="button"
                    (click)="synced.retry()"
                    class="min-h-[40px] px-4 rounded-full bg-white/12 hover:bg-white/20 text-white/85 text-xs font-semibold transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    Retry Auto-Match
                  </button>
                </div>
              </div>
            </div>
          }

          @case ('ready') {
            <div
              #lyricsList
              class="space-y-3 sm:space-y-4 max-w-[660px]"
              [class.py-[18vh]]="layoutMode() === 'full'"
              [class.sm:py-[22vh]]="layoutMode() === 'full'"
              [class.py-[8vh]]="layoutMode() === 'video-split'"
              [class.sm:py-[14vh]]="layoutMode() === 'video-split'"
            >
              <!-- Intro Instrumental Interlude Dots (>4s silence before first vocal) -->
              @if (synced.isSynced() && synced.interludeAfterIndex() === -1) {
                <div
                  aria-label="Instrumental intro"
                  class="flex items-center gap-2 px-4 py-3"
                >
                  <span class="a7-interlude-dot" aria-hidden="true"></span>
                  <span class="a7-interlude-dot" aria-hidden="true"></span>
                  <span class="a7-interlude-dot" aria-hidden="true"></span>
                </div>
              }

              @for (line of synced.lines(); track line.index) {
                <button
                  type="button"
                  [attr.data-lyric-idx]="line.index"
                  (click)="onLineTap(line)"
                  [disabled]="!synced.isSynced()"
                  [attr.dir]="lineDir(line.text)"
                  class="a7-lyric-line a7-bidi-plaintext block w-full text-start px-3 py-2.5 sm:px-4 sm:py-3 rounded-2xl transition-[color,opacity,transform,background-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                  [class.cursor-pointer]="synced.isSynced()"
                  [class.hover:bg-white/[0.08]]="synced.isSynced() && !syncPickMode()"
                  [class.hover:bg-emerald-400/20]="synced.isSynced() && syncPickMode()"
                  [class.ring-1]="syncPickMode()"
                  [class.ring-white/15]="syncPickMode()"
                  [class.a7-lyric-active]="synced.isSynced() && line.index === synced.activeLineIndex()"
                  [class.text-white]="!synced.isSynced() || line.index === synced.activeLineIndex()"
                  [class.opacity-100]="!synced.isSynced() || line.index === synced.activeLineIndex()"
                  [class.text-white/40]="synced.isSynced() && synced.activeLineIndex() >= 0 && line.index < synced.activeLineIndex()"
                  [class.text-white/55]="synced.isSynced() && (synced.activeLineIndex() < 0 || line.index > synced.activeLineIndex())"
                >
                  <span
                    [attr.dir]="lineDir(line.text)"
                    class="a7-bidi-plaintext block font-display text-[22px] sm:text-[26px] lg:text-[30px] font-bold tracking-[-0.022em] leading-[1.34]"
                  >
                    @if (synced.isSynced() && line.index === synced.activeLineIndex() && line.words?.length) {
                      @for (word of line.words; track $index) {
                        <bdi
                          [attr.dir]="wordDir(word.text)"
                          class="a7-lyric-word a7-bidi-iso"
                          [attr.data-word-idx]="$index"
                        >{{ word.text }}</bdi>{{ ' ' }}
                      }
                    } @else {
                      @for (seg of bidiSegments(line.text); track $index) {
                        @if (seg.isolateDir) {
                          <bdi [attr.dir]="seg.isolateDir" class="a7-bidi-iso">{{ seg.text }}</bdi>
                        } @else {
                          {{ seg.text }}
                        }
                      }
                    }
                  </span>

                  @if (synced.translationEnabled() && synced.translatedLines(); as trLines) {
                    @if (trLines[line.index] && trLines[line.index] !== line.text) {
                      <span
                        [attr.dir]="lineDir(trLines[line.index])"
                        class="a7-bidi-plaintext block mt-1.5 text-[14.5px] sm:text-[16px] lg:text-[17px] font-medium leading-snug transition-opacity duration-200"
                        [class.text-white/85]="!synced.isSynced() || line.index === synced.activeLineIndex()"
                        [class.text-white/50]="synced.isSynced() && line.index !== synced.activeLineIndex()"
                      >
                        @for (seg of bidiSegments(trLines[line.index]); track $index) {
                          @if (seg.isolateDir) {
                            <bdi [attr.dir]="seg.isolateDir" class="a7-bidi-iso">{{ seg.text }}</bdi>
                          } @else {
                            {{ seg.text }}
                          }
                        }
                      </span>
                    }
                  }
                </button>

                <!-- Mid-Song Instrumental Interlude Dots (>5s gap after this line) -->
                @if (synced.isSynced() && synced.interludeAfterIndex() === line.index) {
                  <div
                    aria-label="Instrumental interlude"
                    class="flex items-center gap-2 px-4 py-2.5"
                  >
                    <span class="a7-interlude-dot" aria-hidden="true"></span>
                    <span class="a7-interlude-dot" aria-hidden="true"></span>
                    <span class="a7-interlude-dot" aria-hidden="true"></span>
                  </div>
                }
              }
            </div>
          }
        }
      </div>

      <!-- Subtle Floating "Resume Sync" Action when user scrolls manually away from active line -->
      @if (userScrollPaused() && synced.isSynced() && synced.activeLineIndex() >= 0) {
        <div class="pointer-events-none absolute bottom-4 inset-x-0 flex justify-center z-20">
          <button
            type="button"
            (click)="resumeAutoScroll()"
            class="pointer-events-auto px-3.5 py-1.5 rounded-full bg-white text-[#111113] text-xs font-semibold shadow-lg inline-flex items-center gap-1.5 cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 5v14" />
              <path d="m19 12-7 7-7-7" />
            </svg>
            <span>Resume Sync</span>
          </button>
        </div>
      }
    </section>
    }
  `,
})
export class LyricsOverlayView {
  readonly active = input<boolean>(false);
  readonly track = input<Track | null>(null);
  readonly coverUrl = input<string>('');
  readonly palette = input.required<CoverFluidPalette>();
  readonly layoutMode = input<'full' | 'video-split' | 'video-subtitle'>('full');

  readonly closeLyrics = output<void>();
  readonly toggleSubtitleMode = output<void>();

  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly lyricsService = inject(LyricsService);
  private readonly pip = inject(PipController);
  readonly player = inject(PlayerEngine);

  readonly synced = useSyncedLyrics(this.active);
  readonly languages = TRANSLATION_LANGUAGES;
  readonly langMenuOpen = signal(false);
  readonly userScrollPaused = signal(false);

  // Sync Timing & 1-Tap Live Re-Sync State
  readonly syncPanelOpen = signal(false);
  readonly syncPickMode = signal(false);
  readonly syncFeedback = signal<string | null>(null);

  // Interactive Manual Lyrics Search State
  readonly manualQueryControl = new FormControl('', {nonNullable: true});
  readonly manualPanelOpen = signal(false);
  readonly manualSearching = signal(false);
  readonly manualSearchedOnce = signal(false);
  readonly manualResults = signal<ManualLyricsCandidate[]>([]);

  private readonly scrollContainerRef = viewChild<ElementRef<HTMLElement>>('lyricsScroll');
  private readonly listContainerRef = viewChild<ElementRef<HTMLElement>>('lyricsList');

  private scrollResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private syncFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollAnimRafId: number | null = null;
  private lastScrolledIndex = -2;
  private manualSearchSeq = 0;

  readonly currentLangShort = computed(() => {
    const code = this.synced.translationLang();
    return TRANSLATION_LANGUAGES.find((l) => l.code === code)?.short ?? code.toUpperCase();
  });

  readonly formattedFullOffset = computed(() => {
    const ms = this.synced.syncOffsetMs();
    const sec = ms / 1000;
    const sign = sec > 0 ? '+' : '';
    return `${sign}${sec.toFixed(2)}s`;
  });

  readonly formattedCompactOffset = computed(() => {
    const ms = this.synced.syncOffsetMs();
    const sec = ms / 1000;
    const sign = sec > 0 ? '+' : '';
    return `${sign}${sec.toFixed(Math.abs(sec) >= 10 ? 1 : 2)}s`;
  });

  readonly activeSubtitleLine = computed<{text: string; translation: string | null} | null>(() => {
    const allLines = this.synced.lines();
    if (allLines.length === 0) return null;
    const idx = this.synced.activeLineIndex();
    const target = idx >= 0 ? allLines[idx] : null;
    if (!target) return null;
    const tr = this.synced.translationEnabled() ? this.synced.translatedLines()?.[target.index] : null;
    return {
      text: target.text,
      translation: tr && tr !== target.text ? tr : null,
    };
  });

  constructor() {
    // Push live synced lyric cue to the floating Document PiP window (zero polling!)
    effect(() => {
      const cue = this.activeSubtitleLine();
      const interlude = this.synced.interludeAfterIndex() !== null;
      this.pip.updateLiveLyricCue({
        text: cue?.text ?? '',
        translation: cue?.translation ?? null,
        isInterlude: interlude,
      });
    });

    // Attach list container to sync engine for compositor-thread word highlight
    effect(() => {
      const listEl = this.listContainerRef()?.nativeElement ?? null;
      this.synced.attachListContainer(listEl);
    });

    // Reset panels & pre-fill manual search input whenever track changes
    effect(() => {
      const suggested = this.synced.suggestedSearchQuery();
      this.manualQueryControl.setValue(suggested, {emitEvent: false});
      this.manualResults.set([]);
      this.manualSearchedOnce.set(false);
      this.manualPanelOpen.set(false);
      this.syncPanelOpen.set(false);
      this.syncPickMode.set(false);
      this.clearSyncFeedback();
      this.lastScrolledIndex = -2;
    });

    // Snappy ~220ms upper-third (~36%) auto-scroll whenever activeLineIndex changes
    effect(() => {
      const isOpen = this.active();
      const idx = this.synced.activeLineIndex();
      const status = this.synced.status();

      if (!isOpen || status !== 'ready' || idx < 0) {
        if (!isOpen) this.lastScrolledIndex = -2;
        return;
      }

      if (this.userScrollPaused()) return;
      if (idx === this.lastScrolledIndex) return;

      const isInitialSnap = this.lastScrolledIndex < 0;
      this.lastScrolledIndex = idx;
      this.scrollToLineIndex(idx, isInitialSnap);
    });

    // Close popovers & stop scroll animation when lyrics view closes
    effect(() => {
      if (!this.active()) {
        this.langMenuOpen.set(false);
        this.manualPanelOpen.set(false);
        this.syncPanelOpen.set(false);
        this.syncPickMode.set(false);
        this.clearManualScrollPause();
        this.cancelScrollAnimation();
      }
    });

    this.destroyRef.onDestroy(() => {
      this.clearManualScrollPause();
      this.clearSyncFeedback();
      this.cancelScrollAnimation();
    });
  }

  lineDir(text: string): 'rtl' | 'ltr' | 'auto' {
    return detectBidiLineDir(text);
  }

  wordDir(word: string): 'rtl' | 'ltr' | 'auto' {
    return detectWordDir(word);
  }

  bidiSegments(text: string): readonly BidiSegment[] {
    return splitBidiSegments(text);
  }

  onWindowKeydown(event: KeyboardEvent): void {
    if (!this.active() || !this.synced.isSynced()) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (event.key === '[') {
      event.preventDefault();
      this.nudgeOffset(-250);
    } else if (event.key === '{') {
      event.preventDefault();
      this.nudgeOffset(-500);
    } else if (event.key === ']') {
      event.preventDefault();
      this.nudgeOffset(250);
    } else if (event.key === '}') {
      event.preventDefault();
      this.nudgeOffset(500);
    } else if (event.key === '\\') {
      event.preventDefault();
      this.onResetOffset();
    }
  }

  toggleSyncPanel(): void {
    this.langMenuOpen.set(false);
    this.manualPanelOpen.set(false);
    const next = !this.syncPanelOpen();
    this.syncPanelOpen.set(next);
    if (!next) {
      this.syncPickMode.set(false);
    }
  }

  openLiveSyncPicker(): void {
    this.langMenuOpen.set(false);
    this.manualPanelOpen.set(false);
    this.syncPanelOpen.set(true);
    this.syncPickMode.set(true);
  }

  toggleSyncPickMode(): void {
    this.syncPickMode.update((v) => !v);
  }

  nudgeOffset(deltaMs: number): void {
    this.synced.adjustSyncOffset(deltaMs);
    this.flashSyncFeedback(`Saved ${this.formattedFullOffset()}`);
  }

  onResetOffset(): void {
    this.synced.resetSyncOffset();
    this.syncPickMode.set(false);
    this.flashSyncFeedback('Reset to 0.00s');
  }

  onSyncToCurrentLine(): void {
    const allLines = this.synced.lines();
    if (allLines.length === 0) return;
    const activeIdx = this.synced.activeLineIndex();
    const targetLine = allLines[activeIdx >= 0 ? activeIdx : 0];
    if (!targetLine) return;

    this.applyLineSync(targetLine);
  }

  toggleManualPanel(): void {
    this.langMenuOpen.set(false);
    this.syncPanelOpen.set(false);
    this.syncPickMode.set(false);
    this.manualPanelOpen.update((open) => !open);
  }

  async onManualSearchSubmit(event: Event): Promise<void> {
    event.preventDefault();
    const query = this.manualQueryControl.value.trim();
    if (query.length < 2) return;

    const seq = ++this.manualSearchSeq;
    this.manualSearching.set(true);
    this.manualSearchedOnce.set(true);

    const durSec = this.track()?.durationSec ?? 0;
    const candidates = await this.lyricsService.searchManualCandidates(query, durSec);
    if (seq !== this.manualSearchSeq) return;

    this.manualResults.set(candidates);
    this.manualSearching.set(false);
  }

  async onSelectManualCandidate(candidate: ManualLyricsCandidate): Promise<void> {
    const activeTrack = this.track();
    if (!activeTrack) return;

    const saved = await this.lyricsService.saveManualSelection(activeTrack, candidate);
    if (!saved) return;

    this.manualPanelOpen.set(false);
    this.manualResults.set([]);
    this.manualSearchedOnce.set(false);
    this.lastScrolledIndex = -2;
    this.synced.applyManualLyrics(saved);
  }

  onToggleTranslate(): void {
    this.langMenuOpen.set(false);
    this.synced.toggleTranslation();
  }

  selectLanguage(langCode: string): void {
    this.langMenuOpen.set(false);
    this.synced.setTranslationLang(langCode);
  }

  onLineTap(line: LyricLine): void {
    if (!this.synced.isSynced()) return;

    // When in 1-tap Live Re-Sync pick mode, align timestamps to this line instead of seeking
    if (this.syncPickMode()) {
      this.applyLineSync(line);
      return;
    }

    this.clearManualScrollPause();
    this.lastScrolledIndex = line.index;
    this.synced.seekToLine(line);
    this.scrollToLineIndex(line.index, false);
  }

  onManualScrollInteraction(): void {
    if (!this.synced.isSynced()) return;
    this.cancelScrollAnimation();
    this.userScrollPaused.set(true);
    if (this.scrollResumeTimer !== null) {
      clearTimeout(this.scrollResumeTimer);
    }
    this.scrollResumeTimer = setTimeout(() => {
      this.scrollResumeTimer = null;
      this.userScrollPaused.set(false);
    }, 4500);
  }

  resumeAutoScroll(): void {
    this.clearManualScrollPause();
    const idx = this.synced.activeLineIndex();
    if (idx >= 0) {
      this.lastScrolledIndex = idx;
      this.scrollToLineIndex(idx, false);
    }
  }

  private applyLineSync(line: LyricLine): void {
    const appliedMs = this.synced.syncToLine(line);
    this.syncPickMode.set(false);
    this.clearManualScrollPause();
    this.lastScrolledIndex = line.index;
    this.scrollToLineIndex(line.index, false);
    const sec = appliedMs / 1000;
    const sign = sec > 0 ? '+' : '';
    this.flashSyncFeedback(`Synced (${sign}${sec.toFixed(2)}s)`);
  }

  private flashSyncFeedback(message: string): void {
    this.syncFeedback.set(message);
    if (this.syncFeedbackTimer !== null) {
      clearTimeout(this.syncFeedbackTimer);
    }
    this.syncFeedbackTimer = setTimeout(() => {
      this.syncFeedbackTimer = null;
      this.syncFeedback.set(null);
    }, 2400);
  }

  private clearSyncFeedback(): void {
    this.syncFeedback.set(null);
    if (this.syncFeedbackTimer !== null) {
      clearTimeout(this.syncFeedbackTimer);
      this.syncFeedbackTimer = null;
    }
  }

  private clearManualScrollPause(): void {
    this.userScrollPaused.set(false);
    if (this.scrollResumeTimer !== null) {
      clearTimeout(this.scrollResumeTimer);
      this.scrollResumeTimer = null;
    }
  }

  private cancelScrollAnimation(): void {
    if (this.scrollAnimRafId !== null && isPlatformBrowser(this.platformId)) {
      cancelAnimationFrame(this.scrollAnimRafId);
      this.scrollAnimRafId = null;
    }
  }

  /**
   * Snappy ~220ms cubic-out auto-scroll placing the active line at ~36% from the top
   * of the lyrics viewport so 1 past line and 3–4 upcoming lines stay clearly visible.
   */
  private scrollToLineIndex(idx: number, instant: boolean): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const scroller = this.scrollContainerRef()?.nativeElement;
    if (!scroller) return;

    queueMicrotask(() => {
      const target = scroller.querySelector<HTMLElement>(`[data-lyric-idx="${idx}"]`);
      if (!target) return;

      const scrollerRect = scroller.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const relativeTop = targetRect.top - scrollerRect.top + scroller.scrollTop;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const desiredTop = Math.min(
        maxScroll,
        Math.max(0, relativeTop - scroller.clientHeight * UPPER_THIRD_RATIO + target.offsetHeight * 0.35),
      );

      this.cancelScrollAnimation();

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

      if (instant || prefersReducedMotion || Math.abs(desiredTop - scroller.scrollTop) < 2) {
        scroller.scrollTop = desiredTop;
        return;
      }

      const startTop = scroller.scrollTop;
      const delta = desiredTop - startTop;
      const startTime = performance.now();

      const step = (now: number): void => {
        const progress = Math.min(1, (now - startTime) / SCROLL_DURATION_MS);
        // Snappy cubic ease-out (`1 - (1 - t)^3`) keeps up effortlessly with rapid verses
        const eased = 1 - Math.pow(1 - progress, 3);
        scroller.scrollTop = startTop + delta * eased;

        if (progress < 1) {
          this.scrollAnimRafId = requestAnimationFrame(step);
        } else {
          this.scrollAnimRafId = null;
        }
      };

      this.scrollAnimRafId = requestAnimationFrame(step);
    });
  }
}

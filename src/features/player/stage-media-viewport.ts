import {isPlatformBrowser} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  output,
  PLATFORM_ID,
  viewChild,
} from '@angular/core';

import {Track} from '../../app/core/music-models';
import {PlayerEngine} from '../../app/core/player-engine';
import {PipController} from './pipController';

/**
 * Isolated Unified Stage Media Viewport Component (`<app-stage-media-viewport>`).
 *
 * Extracted from the monolithic `ListenPage` player screen so the single persistent
 * `<video #stageDirectVideo>` + YouTube `#ytHost` container has one clean lifecycle,
 * `OnPush` change detection, and strict Anti-Mute Geometry Invariants:
 *
 * - Never applies `display: none`, `visibility: hidden`, `1x1px`, or `opacity: 0` while
 *   live `<video>` or YouTube `<iframe>` audio is active behind Music mode.
 * - Uses `240x135px` + `opacity-[0.01]` + `z-0 pointer-events-none` tucked behind opaque
 *   Stage / Album Art layers (`z-10`) so iOS Safari & Chrome Mobile NEVER mute or throttle
 *   background audio during seamless `Video -> Music` handoffs.
 */
@Component({
  selector: 'app-stage-media-viewport',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      id="a7SingleVideoBox"
      class="overflow-hidden bg-black transition-[opacity,box-shadow] duration-200"
      [class.rounded-[14px]]="isVisibleOnStage()"
      [class.sm:rounded-[18px]]="isVisibleOnStage()"
      [class.shadow-[0_32px_90px_-14px_rgba(0,0,0,0.78)]]="isVisibleOnStage()"
      [class.ring-1]="isVisuallyDocked()"
      [class.ring-white/20]="isVisibleOnStage()"
      [class.a7-stage-video-frame]="isVisibleOnStage() && !(player.lyricsOpen() && lyricsLayoutMode() === 'video-split')"
      [class.w-full]="isVisibleOnStage() && player.lyricsOpen() && lyricsLayoutMode() === 'video-split'"
      [class.aspect-video]="(isVisibleOnStage() && player.lyricsOpen() && lyricsLayoutMode() === 'video-split') || floatingMiniActive()"
      [class.max-h-[32dvh]]="isVisibleOnStage() && player.lyricsOpen() && lyricsLayoutMode() === 'video-split'"
      [class.lg:max-h-[56dvh]]="isVisibleOnStage() && player.lyricsOpen() && lyricsLayoutMode() === 'video-split'"
      [class.max-w-[540px]]="isVisibleOnStage() && player.lyricsOpen() && lyricsLayoutMode() === 'video-split'"
      [class.lg:max-w-[900px]]="isVisibleOnStage() && player.lyricsOpen() && lyricsLayoutMode() === 'video-split'"
      [class.relative]="isVisibleOnStage()"
      [class.fixed]="!isVisibleOnStage()"
      [class.right-3]="floatingMiniActive()"
      [class.sm:right-5]="floatingMiniActive()"
      [class.bottom-4]="floatingMiniActive()"
      [class.sm:bottom-5]="floatingMiniActive()"
      [class.w-[268px]]="floatingMiniActive()"
      [class.sm:w-[348px]]="floatingMiniActive()"
      [class.z-[60]]="floatingMiniActive()"
      [class.rounded-2xl]="floatingMiniActive()"
      [class.shadow-[0_24px_64px_-12px_rgba(0,0,0,0.88)]]="floatingMiniActive()"
      [class.ring-white/25]="floatingMiniActive()"
      [class.left-0]="!isVisuallyDocked()"
      [class.bottom-0]="keepLiveBackgroundGeometry()"
      [class.top-0]="!isVisuallyDocked() && !keepLiveBackgroundGeometry()"
      [class.w-[240px]]="keepLiveBackgroundGeometry()"
      [class.h-[135px]]="keepLiveBackgroundGeometry()"
      [class.opacity-[0.01]]="keepLiveBackgroundGeometry()"
      [class.-z-10]="keepLiveBackgroundGeometry()"
      [class.w-px]="!isVisuallyDocked() && !keepLiveBackgroundGeometry()"
      [class.h-px]="!isVisuallyDocked() && !keepLiveBackgroundGeometry()"
      [class.opacity-100]="isVisuallyDocked()"
      [class.opacity-0]="!isVisuallyDocked() && !keepLiveBackgroundGeometry()"
      [class.pointer-events-auto]="isVisuallyDocked()"
      [class.pointer-events-none]="!isVisuallyDocked()"
    >
      <!-- Keep #ytHost full-size inside #a7SingleVideoBox whenever YouTube is active (prevents iOS/Chrome 1x1px mute) -->
      <div
        #ytHost
        class="a7-yt-slot"
        [class.w-full]="ytActiveInViewport()"
        [class.h-full]="ytActiveInViewport()"
        [class.opacity-100]="ytActiveInViewport()"
        [class.absolute]="!ytActiveInViewport()"
        [class.w-px]="!ytActiveInViewport()"
        [class.h-px]="!ytActiveInViewport()"
        [class.opacity-0]="!ytActiveInViewport()"
        [class.pointer-events-none]="!ytActiveInViewport()"
      ></div>

      <!-- Persistent Direct H.264/HLS HTML5 <video> element for 0ms Music <-> Video switching and OS PiP -->
      <video
        #stageDirectVideo
        data-a7-stage-direct="1"
        [muted]="player.activeEngine() !== 'html-video' || player.muted()"
        [attr.preload]="player.stageVideoUrl() ? 'auto' : 'none'"
        [controls]="isVisibleOnStage()"
        playsinline
        webkit-playsinline="true"
        (loadeddata)="player.onStageHtmlVideoFrameReady(stageDirectVideo)"
        (canplay)="player.onStageHtmlVideoFrameReady(stageDirectVideo)"
        (error)="player.onStageHtmlVideoError(stageDirectVideo)"
        class="object-contain bg-black focus:outline-none transition-opacity duration-[120ms] ease-out"
        [class.w-full]="!!player.stageVideoUrl()"
        [class.h-full]="!!player.stageVideoUrl()"
        [class.absolute]="!player.stageVideoUrl()"
        [class.w-px]="!player.stageVideoUrl()"
        [class.h-px]="!player.stageVideoUrl()"
        [class.pointer-events-none]="!player.stageVideoUrl()"
        [class.opacity-100]="!!player.stageVideoUrl() && player.stageVideoReady()"
        [class.opacity-0]="!player.stageVideoUrl() || !player.stageVideoReady()"
      ></video>

      <!-- Single-Video Floating Mini-Player Overlay (Zero duplicate video elements, pure CSS dock) -->
      @if (floatingMiniActive()) {
        <div
          (click)="openStage.emit()"
          (keydown.enter)="openStage.emit()"
          tabindex="0"
          role="region"
          aria-label="Floating video mini-player"
          class="group/mini absolute inset-0 z-20 flex flex-col justify-between bg-gradient-to-b from-black/65 via-transparent to-black/75 cursor-pointer select-none focus:outline-none"
        >
          <div class="flex items-center justify-between gap-1.5 px-2.5 pt-2">
            <span class="min-w-0 flex-1 truncate text-[11.5px] font-semibold text-white/95 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
              {{ track().title }}
            </span>
            <div class="flex items-center gap-1 shrink-0">
              @if (pip.canShowStagePipButton()) {
                <button
                  type="button"
                  (click)="onTogglePip($event)"
                  aria-label="Open Picture-in-Picture"
                  title="Picture-in-Picture"
                  class="w-7 h-7 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center backdrop-blur-md transition-colors cursor-pointer apple-press"
                >
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="14" rx="2" />
                    <rect x="11" y="10" width="8" height="6" rx="1" fill="currentColor" stroke="none" />
                  </svg>
                </button>
              }
              <button
                type="button"
                (click)="openStage.emit()"
                aria-label="Expand video player"
                title="Expand"
                class="w-7 h-7 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center backdrop-blur-md transition-colors cursor-pointer apple-press"
              >
                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </button>
              <button
                type="button"
                (click)="dismissFloatingVideo.emit($event)"
                aria-label="Close floating video and continue audio"
                title="Close video (keep audio)"
                class="w-7 h-7 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center backdrop-blur-md transition-colors cursor-pointer apple-press"
              >
                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
          </div>

          <div class="flex flex-col gap-1.5">
            <div class="flex items-center justify-between px-2.5">
              <button
                type="button"
                (click)="onTogglePlay($event)"
                [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
                class="w-8 h-8 rounded-full bg-black/65 hover:bg-black/85 text-white flex items-center justify-center backdrop-blur-md shadow-md transition-transform cursor-pointer apple-press"
              >
                @if (player.isPlaying()) {
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="4" width="4.4" height="16" rx="1.2" />
                    <rect x="13.6" y="4" width="4.4" height="16" rx="1.2" />
                  </svg>
                } @else {
                  <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M7 4.8v14.4c0 .9 1 1.45 1.78.98l11.2-7.2a1.15 1.15 0 0 0 0-1.96l-11.2-7.2C8 3.35 7 3.9 7 4.8z" />
                  </svg>
                }
              </button>
              <span class="text-[10.5px] font-semibold tabular-nums text-white/85 drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]">
                {{ player.formattedCurrentTime() }} / {{ player.formattedDuration() }}
              </span>
            </div>
            <div class="w-full h-[3px] bg-white/25 overflow-hidden">
              <div
                class="h-full bg-[#FA243C] transition-[width] duration-100"
                [style.width.%]="player.progressPercent()"
              ></div>
            </div>
          </div>
        </div>
      }
    </div>

    @if (player.stageOpen() && pip.pipNotice(); as notice) {
      <div
        role="status"
        aria-live="polite"
        class="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 rounded-full bg-black/80 border border-white/20 text-white text-[12px] font-semibold shadow-lg whitespace-nowrap"
      >
        {{ notice }}
      </div>
    }
  `,
})
export class StageMediaViewport implements OnDestroy {
  private readonly platformId = inject(PLATFORM_ID);
  readonly player = inject(PlayerEngine);
  readonly pip = inject(PipController);

  readonly track = input.required<Track>();
  readonly showVideoVisual = input.required<boolean>();
  readonly floatingMiniActive = input.required<boolean>();
  readonly lyricsLayoutMode = input.required<'full' | 'video-split' | 'video-subtitle'>();

  readonly openStage = output<void>();
  readonly dismissFloatingVideo = output<Event>();

  private readonly ytHostRef = viewChild<ElementRef<HTMLElement>>('ytHost');
  private readonly stageDirectVideoRef = viewChild<ElementRef<HTMLVideoElement>>('stageDirectVideo');

  readonly isVisibleOnStage = computed(() => this.player.stageOpen() && this.showVideoVisual());
  readonly isVisuallyDocked = computed(() => this.isVisibleOnStage() || this.floatingMiniActive());
  readonly keepLiveBackgroundGeometry = computed(
    () => !this.isVisuallyDocked() && this.player.hasLiveStageMedia(),
  );
  readonly ytActiveInViewport = computed(
    () =>
      this.player.activeEngine() === 'youtube' ||
      this.player.stageVideoFallbackToYoutube(),
  );

  constructor() {
    effect(() => {
      const el = this.ytHostRef()?.nativeElement;
      if (el && isPlatformBrowser(this.platformId)) {
        this.player.registerYoutubeHost(el);
      }
    });

    effect(() => {
      const directEl = this.stageDirectVideoRef()?.nativeElement;
      if (directEl && isPlatformBrowser(this.platformId)) {
        this.player.registerStageVideoElement(directEl);
      }
    });
  }

  onTogglePlay(event: Event): void {
    event.stopPropagation();
    this.player.togglePlay();
  }

  onTogglePip(event: Event): void {
    event.stopPropagation();
    void this.pip.togglePictureInPicture();
  }

  ngOnDestroy(): void {
    const el = this.ytHostRef()?.nativeElement;
    if (el && isPlatformBrowser(this.platformId)) {
      this.player.detachYoutubeHost(el);
    }
  }
}

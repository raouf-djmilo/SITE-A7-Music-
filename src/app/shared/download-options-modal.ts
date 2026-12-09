import {ChangeDetectionStrategy, Component, computed, effect, inject, signal} from '@angular/core';

import {
  DownloadMediaMode,
  DownloadVideoQuality,
  LocalDownloadEngine,
  VideoFormatOption,
  VideoFormatsResponse,
} from '../core/download-engine';

/**
 * Clean Apple Liquid Glass Download Sheet (`<app-download-options-modal>`).
 *
 * Strictly 2 crystal-clear, user-friendly modes with zero developer jargon:
 *   1. Only Music    — Single Studio Quality pure `.m4a` audio with clean HD cover art & tags
 *   2. Video & Music — Complete MP4 video with synced audio in real, verified downloadable quality
 */
@Component({
  selector: 'app-download-options-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:keydown.escape)': 'onEscape()',
  },
  template: `
    @if (downloads.pickerRequest(); as req) {
      <div
        class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-5 bg-black/28 dark:bg-black/52 backdrop-blur-xl transition-opacity"
        (click)="downloads.closePicker()"
      >
        <div
          role="dialog"
          aria-modal="true"
          [attr.aria-label]="'Download ' + req.track.title"
          (click)="$event.stopPropagation()"
          class="apple-download-glass w-full sm:max-w-[412px] rounded-t-[30px] sm:rounded-[30px] px-5 pt-3 pb-[calc(1.35rem+env(safe-area-inset-bottom))] sm:p-6 space-y-4 sm:space-y-5 text-[#1d1d1f] dark:text-white max-h-[88dvh] overflow-y-auto no-scrollbar"
        >
          <!-- Mobile Native Sheet Grab Handle -->
          <div class="sm:hidden flex justify-center pb-0.5" aria-hidden="true">
            <span class="w-10 h-1 rounded-full bg-black/[0.14] dark:bg-white/[0.20]"></span>
          </div>

          <!-- Track Header -->
          <div class="flex items-center gap-3.5">
            <div
              class="w-13 h-13 rounded-[14px] overflow-hidden shrink-0 bg-black/[0.06] dark:bg-white/[0.08] shadow-[0_6px_18px_rgba(0,0,0,0.12)]"
            >
              <img
                [src]="req.track.thumbnail"
                [alt]="req.track.title"
                referrerpolicy="no-referrer"
                class="w-full h-full object-cover"
              />
            </div>

            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-1.5">
                <p class="text-[15.5px] font-semibold truncate leading-snug tracking-[-0.015em]">
                  {{ req.track.title }}
                </p>
                @if (req.track.explicit) {
                  <span
                    class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] bg-black/[0.09] dark:bg-white/[0.15] text-[8.5px] font-bold shrink-0"
                  >
                    E
                  </span>
                }
              </div>
              <p class="text-[12.5px] text-[#515154]/90 dark:text-white/60 truncate mt-0.5">
                {{ req.track.artist }}@if (req.track.durationLabel) { &middot; {{ req.track.durationLabel }} }
              </p>

              @if (hasMusic() || hasVideo()) {
                <div class="flex items-center gap-1.5 mt-1.5">
                  @if (hasMusic()) {
                    <span
                      class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/[0.06] dark:bg-white/[0.10] text-[#1d1d1f]/75 dark:text-white/75"
                    >
                      Music Saved
                    </span>
                  }
                  @if (hasVideo()) {
                    <span
                      class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/[0.06] dark:bg-white/[0.10] text-[#1d1d1f]/75 dark:text-white/75"
                    >
                      Video Saved
                    </span>
                  }
                </div>
              }
            </div>

            <button
              type="button"
              (click)="downloads.closePicker()"
              aria-label="Close"
              class="w-9 h-9 sm:w-8 sm:h-8 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.14] text-[#1d1d1f]/70 dark:text-white/70 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>

          <!-- 2-Way Soft Liquid Glass Mode Switcher: Only Music | Video & Music -->
          <div class="grid grid-cols-2 gap-1 p-1 rounded-[18px] bg-black/[0.045] dark:bg-white/[0.06]">
            <button
              type="button"
              (click)="selectMode('audio')"
              class="flex items-center justify-center gap-2 min-h-[42px] py-2 px-3 rounded-[14px] text-[13.5px] font-medium transition-all duration-200 cursor-pointer"
              [class.bg-white/80]="mode() === 'audio'"
              [class.dark:bg-white/[0.16]]="mode() === 'audio'"
              [class.text-[#1d1d1f]]="mode() === 'audio'"
              [class.dark:text-white]="mode() === 'audio'"
              [class.font-semibold]="mode() === 'audio'"
              [class.shadow-[0_2px_10px_rgba(0,0,0,0.06)]]="mode() === 'audio'"
              [class.text-[#515154]/85]="mode() !== 'audio'"
              [class.dark:text-white/55]="mode() !== 'audio'"
            >
              <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18V5l12-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="16" r="3" />
              </svg>
              <span>Only Music</span>
            </button>

            <button
              type="button"
              (click)="selectMode('video')"
              class="flex items-center justify-center gap-2 min-h-[42px] py-2 px-3 rounded-[14px] text-[13.5px] font-medium transition-all duration-200 cursor-pointer"
              [class.bg-white/80]="mode() === 'video'"
              [class.dark:bg-white/[0.16]]="mode() === 'video'"
              [class.text-[#1d1d1f]]="mode() === 'video'"
              [class.dark:text-white]="mode() === 'video'"
              [class.font-semibold]="mode() === 'video'"
              [class.shadow-[0_2px_10px_rgba(0,0,0,0.06)]]="mode() === 'video'"
              [class.text-[#515154]/85]="mode() !== 'video'"
              [class.dark:text-white/55]="mode() !== 'video'"
            >
              <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2" y="4" width="20" height="16" rx="3" />
                <polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none" />
              </svg>
              <span>Video &amp; Music</span>
            </button>
          </div>

          <!-- ONLY MUSIC: Single Ultra-Soft Frosted Studio Quality Card -->
          @if (mode() === 'audio') {
            <div
              class="rounded-[20px] p-4 bg-white/55 dark:bg-white/[0.08] shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex items-center justify-between gap-3"
            >
              <div class="min-w-0 space-y-0.5">
                <div class="flex items-center gap-2">
                  <span class="text-[14px] font-semibold">Original Studio Quality</span>
                  <span
                    class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/[0.06] dark:bg-white/[0.11] text-[#1d1d1f]/75 dark:text-white/75"
                  >
                    HD Cover
                  </span>
                </div>
                <p class="text-[12px] text-[#515154]/85 dark:text-white/58">
                  Pure music file with clean cover artwork
                  @if (estimatedAudioSize()) {
                    &middot; ~{{ estimatedAudioSize() }}
                  }
                </p>
              </div>
              <span
                class="w-6 h-6 rounded-full bg-[#1d1d1f]/85 dark:bg-white/90 text-white dark:text-[#111113] flex items-center justify-center shrink-0"
              >
                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>
            </div>
          }

          <!-- VIDEO & MUSIC: Soft Borderless Frosted Quality Picker -->
          @if (mode() === 'video') {
            <div class="space-y-2.5">
              @if (probing()) {
                <div class="rounded-[20px] p-4 bg-white/40 dark:bg-white/[0.06] flex items-center gap-3">
                  <span class="w-4 h-4 rounded-full border-2 border-[#1d1d1f]/40 dark:border-white/50 border-t-transparent animate-spin shrink-0"></span>
                  <span class="text-[13px] text-[#515154] dark:text-white/65">Loading available video qualities...</span>
                </div>
              } @else {
                <!-- Primary Auto (Balanced Recommended) Option -->
                <button
                  type="button"
                  (click)="selectAutoVideo()"
                  class="w-full min-h-[54px] rounded-[20px] px-4 py-3.5 text-left transition-all duration-200 cursor-pointer flex items-center justify-between gap-3"
                  [class.bg-white/76]="videoQuality() === 'auto'"
                  [class.dark:bg-white/[0.14]]="videoQuality() === 'auto'"
                  [class.shadow-[0_4px_16px_rgba(0,0,0,0.06)]]="videoQuality() === 'auto'"
                  [class.bg-white/30]="videoQuality() !== 'auto'"
                  [class.dark:bg-white/[0.045]]="videoQuality() !== 'auto'"
                  [class.hover:bg-white/50]="videoQuality() !== 'auto'"
                  [class.dark:hover:bg-white/[0.08]]="videoQuality() !== 'auto'"
                >
                  <div class="min-w-0 space-y-0.5">
                    <div class="flex items-center gap-2">
                      <span class="text-[14px] font-semibold">Auto</span>
                      <span
                        class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/[0.06] dark:bg-white/[0.11] text-[#1d1d1f]/75 dark:text-white/75"
                      >
                        Recommended
                      </span>
                    </div>
                    <p class="text-[12px] text-[#515154]/85 dark:text-white/58">
                      {{ autoVideoSummary() }}
                    </p>
                  </div>

                  @if (videoQuality() === 'auto') {
                    <span class="w-5.5 h-5.5 rounded-full bg-[#1d1d1f]/85 dark:bg-white/90 text-white dark:text-[#111113] flex items-center justify-center shrink-0">
                      <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </span>
                  }
                </button>

                <!-- ALL Available Video Qualities (Soft Tonal Glass Rows — Zero Harsh Borders) -->
                @if (availableVideoOptions().length > 0) {
                  <div class="space-y-1.5 pt-0.5">
                    <div class="flex items-center justify-between px-1.5">
                      <span class="text-[11px] font-medium tracking-[0.03em] text-[#515154]/80 dark:text-white/50">
                        Video Quality
                      </span>
                      <span class="text-[11px] text-[#515154]/70 dark:text-white/45">
                        {{ availableVideoOptions().length }} {{ availableVideoOptions().length === 1 ? 'option' : 'options' }}
                      </span>
                    </div>

                    <div class="max-h-[216px] overflow-y-auto no-scrollbar space-y-1.5">
                      @for (opt of availableVideoOptions(); track opt.id) {
                        <button
                          type="button"
                          (click)="selectCustomVideo(opt)"
                          class="w-full min-h-[46px] rounded-[16px] px-4 py-2.5 text-left transition-all duration-200 cursor-pointer flex items-center justify-between gap-3"
                          [class.bg-white/76]="isSelectedVideoOption(opt)"
                          [class.dark:bg-white/[0.14]]="isSelectedVideoOption(opt)"
                          [class.shadow-[0_3px_14px_rgba(0,0,0,0.055)]]="isSelectedVideoOption(opt)"
                          [class.bg-white/26]="!isSelectedVideoOption(opt)"
                          [class.dark:bg-white/[0.04]]="!isSelectedVideoOption(opt)"
                          [class.hover:bg-white/48]="!isSelectedVideoOption(opt)"
                          [class.dark:hover:bg-white/[0.08]]="!isSelectedVideoOption(opt)"
                        >
                          <div class="min-w-0 flex items-center gap-2">
                            <span class="text-[13.5px] font-medium" [class.font-semibold]="isSelectedVideoOption(opt)">
                              {{ cleanQualityTitle(opt) }}
                            </span>
                            @if (opt.fps >= 50) {
                              <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-medium bg-black/[0.06] dark:bg-white/[0.11] text-[#1d1d1f]/75 dark:text-white/75">
                                {{ opt.fps }}fps
                              </span>
                            }
                            @if (opt.height >= 2160) {
                              <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-medium bg-black/[0.07] dark:bg-white/[0.12] text-[#1d1d1f]/80 dark:text-white/80">
                                Ultra HD
                              </span>
                            } @else if (opt.height >= 1440) {
                              <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-medium bg-black/[0.07] dark:bg-white/[0.12] text-[#1d1d1f]/80 dark:text-white/80">
                                2K
                              </span>
                            }
                          </div>
                          <div class="flex items-center gap-2.5 shrink-0">
                            @if (opt.estimatedBytes > 0) {
                              <span class="text-[12px] tabular-nums text-[#515154]/85 dark:text-white/55">
                                ~{{ downloads.formatBytes(opt.estimatedBytes) }}
                              </span>
                            }
                            @if (isSelectedVideoOption(opt)) {
                              <span class="w-5 h-5 rounded-full bg-[#1d1d1f]/85 dark:bg-white/90 text-white dark:text-[#111113] flex items-center justify-center">
                                <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              </span>
                            }
                          </div>
                        </button>
                      }
                    </div>
                  </div>
                }
              }
            </div>
          }

          <!-- Calm One-Click Preference Toggle -->
          <div
            class="flex items-center justify-between gap-3 rounded-[18px] px-4 py-3 bg-black/[0.038] dark:bg-white/[0.055]"
          >
            <div class="min-w-0">
              <p class="text-[13px] font-medium leading-snug">One-Click Download</p>
              <p class="text-[11.5px] text-[#515154]/80 dark:text-white/52 leading-snug">
                Skip this window next time
              </p>
            </div>
            <button
              type="button"
              role="switch"
              [attr.aria-checked]="directToggle()"
              aria-label="Toggle One-Click Download"
              (click)="directToggle.set(!directToggle())"
              class="relative w-11 h-6 rounded-full transition-colors duration-200 shrink-0 cursor-pointer"
              [class.bg-[#1d1d1f]/82]="directToggle()"
              [class.dark:bg-white/85]="directToggle()"
              [class.bg-black/[0.14]]="!directToggle()"
              [class.dark:bg-white/[0.18]]="!directToggle()"
            >
              <span
                class="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white dark:bg-[#16171c] shadow-sm transition-transform duration-200"
                [class.translate-x-5]="directToggle()"
              ></span>
            </button>
          </div>

          <!-- Soft Calm Primary Download Pill -->
          <button
            type="button"
            (click)="confirmDownload()"
            class="w-full min-h-[48px] rounded-full bg-[#1d1d1f]/[0.88] hover:bg-[#1d1d1f] dark:bg-white/[0.90] dark:hover:bg-white text-white dark:text-[#111113] text-[14.5px] font-semibold shadow-[0_8px_24px_-6px_rgba(0,0,0,0.22)] transition-all duration-200 cursor-pointer apple-press flex items-center justify-center gap-2"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" x2="12" y1="15" y2="3" />
            </svg>
            <span>{{ primaryCtaLabel() }}</span>
          </button>
        </div>
      </div>
    }
  `,
})
export class DownloadOptionsModal {
  readonly downloads = inject(LocalDownloadEngine);

  readonly mode = signal<DownloadMediaMode>('audio');
  readonly videoQuality = signal<DownloadVideoQuality>('auto');
  readonly selectedItag = signal<number | undefined>(undefined);
  readonly directToggle = signal<boolean>(false);
  readonly probing = signal<boolean>(false);
  readonly probed = signal<VideoFormatsResponse | null>(null);

  readonly hasMusic = computed(() => {
    const req = this.downloads.pickerRequest();
    return req ? this.downloads.hasDownloadedAudio(req.track) : false;
  });

  readonly hasVideo = computed(() => {
    const req = this.downloads.pickerRequest();
    return req ? this.downloads.hasDownloadedVideo(req.track) : false;
  });

  /** All genuinely verified downloadable resolutions for this exact video (highest -> lowest). */
  readonly availableVideoOptions = computed(() => {
    const opts = this.probed()?.videoOptions ?? [];
    const verified = opts.filter((o) => o.verifiedFullFile);
    return verified.length > 0 ? verified : opts;
  });

  readonly estimatedAudioSize = computed(() => {
    const aac = this.probed()?.audioOptions.find((a) => a.format === 'm4a');
    if (aac && aac.estimatedBytes > 0) {
      return this.downloads.formatBytes(aac.estimatedBytes);
    }
    return '';
  });

  readonly autoVideoSummary = computed(() => {
    const verified = this.availableVideoOptions();
    const rec =
      verified.find((o) => o.recommended) ??
      verified.find((o) => o.height === 720) ??
      verified[0];
    if (!rec) {
      return 'Balanced video with full synced music';
    }
    const label = this.cleanQualityTitle(rec);
    const size = rec.estimatedBytes > 0 ? ` · ~${this.downloads.formatBytes(rec.estimatedBytes)}` : '';
    return `${label} with synced music${size}`;
  });

  readonly primaryCtaLabel = computed(() => {
    if (this.mode() === 'audio') {
      return 'Download Music';
    }
    const q = this.videoQuality();
    if (q === 'auto') {
      return 'Download Video & Music';
    }
    return `Download Video (${q})`;
  });

  private probeToken = 0;

  constructor() {
    effect(() => {
      const req = this.downloads.pickerRequest();
      if (!req) {
        this.probed.set(null);
        this.probing.set(false);
        return;
      }

      const initialMode = req.defaultMode ?? this.downloads.preferredMode();
      this.mode.set(initialMode);
      this.videoQuality.set('auto');
      this.selectedItag.set(undefined);
      this.directToggle.set(this.downloads.directDownload());

      const token = ++this.probeToken;
      this.probing.set(true);
      void this.downloads.probeVideoFormats(req.track).then((res) => {
        if (token !== this.probeToken) return;
        this.probed.set(res);
        this.probing.set(false);

        // If the user previously picked a specific verified quality that exists on this video, pre-select it
        const savedQ = this.downloads.preferredVideoQuality();
        if (savedQ !== 'auto' && res) {
          const match = res.videoOptions.find(
            (o) => o.verifiedFullFile && o.qualityLabel === savedQ,
          );
          if (match) {
            this.videoQuality.set(savedQ);
            this.selectedItag.set(match.itag > 0 ? match.itag : undefined);
          }
        }
      });
    });
  }

  selectMode(m: DownloadMediaMode): void {
    this.mode.set(m);
  }

  onEscape(): void {
    if (this.downloads.pickerRequest()) {
      this.downloads.closePicker();
    }
  }

  selectAutoVideo(): void {
    this.videoQuality.set('auto');
    this.selectedItag.set(undefined);
  }

  selectCustomVideo(opt: VideoFormatOption): void {
    const q = opt.qualityLabel as DownloadVideoQuality;
    this.videoQuality.set(q);
    this.selectedItag.set(opt.itag > 0 ? opt.itag : undefined);
  }

  isSelectedVideoOption(opt: VideoFormatOption): boolean {
    if (this.videoQuality() === 'auto') return false;
    if (this.selectedItag() && opt.itag > 0) {
      return this.selectedItag() === opt.itag;
    }
    return this.videoQuality() === opt.qualityLabel;
  }

  cleanQualityTitle(opt: VideoFormatOption): string {
    if (opt.height >= 2160) return '4K · 2160p';
    if (opt.height >= 1440) return '2K · 1440p';
    if (opt.height >= 1080) return 'Full HD · 1080p';
    if (opt.height >= 720) return 'HD · 720p';
    if (opt.height >= 480) return 'Standard · 480p';
    if (opt.height >= 360) return '360p';
    return '240p · Data Saver';
  }

  confirmDownload(): void {
    const req = this.downloads.pickerRequest();
    if (!req) return;
    void this.downloads.startDownload(req.track, {
      mode: this.mode(),
      audioFormat: 'm4a',
      videoQuality: this.videoQuality(),
      itag: this.selectedItag(),
      savePreferences: true,
      directDownload: this.directToggle(),
    });
  }
}

import {ChangeDetectionStrategy, Component, computed, inject, input} from '@angular/core';

import {DownloadMediaMode, LocalDownloadEngine} from '../core/download-engine';
import {Track} from '../core/music-models';

/**
 * Apple Music / A7 iPhone-inspired Circular Download Progress Button (`<app-download-button>`).
 * - Idle: clean downward arrow — opens the Liquid Glass Music/Video/Both options sheet
 *   (or starts immediately in 1 click when Direct Download mode is enabled)
 * - Probing / Reconnecting: smooth spinning open arc
 * - Downloading: clockwise SVG ring filling 0% -> 100% around inner stop square (click cancels)
 * - Completed: solid emerald badge (clicking again opens options so user can also grab Video or Audio!)
 */
@Component({
  selector: 'app-download-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      (click)="onClick($event)"
      [attr.aria-label]="ariaLabel()"
      [attr.title]="ariaLabel()"
      class="inline-flex items-center justify-center rounded-full transition-all cursor-pointer apple-press focus:outline-none shrink-0"
      [style.width.px]="buttonSize()"
      [style.height.px]="buttonSize()"
      [class]="buttonClasses()"
    >
      @if (job(); as activeJob) {
        <span
          class="relative inline-flex items-center justify-center"
          [style.width.px]="ringSize()"
          [style.height.px]="ringSize()"
        >
          <svg
            [attr.width]="ringSize()"
            [attr.height]="ringSize()"
            [attr.viewBox]="'0 0 ' + ringSize() + ' ' + ringSize()"
            class="block"
            [class.animate-spin]="activeJob.status === 'probing' || activeJob.status === 'reconnecting'"
            aria-hidden="true"
          >
            <circle
              [attr.cx]="ringSize() / 2"
              [attr.cy]="ringSize() / 2"
              [attr.r]="radius()"
              fill="none"
              stroke="currentColor"
              stroke-opacity="0.22"
              [attr.stroke-width]="strokeWidth()"
            />
            <circle
              [attr.cx]="ringSize() / 2"
              [attr.cy]="ringSize() / 2"
              [attr.r]="radius()"
              fill="none"
              [attr.stroke]="activeJob.status === 'reconnecting' ? '#F59E0B' : activeAccent()"
              [attr.stroke-width]="strokeWidth()"
              [attr.stroke-dasharray]="circumference() + ' ' + circumference()"
              [attr.stroke-dashoffset]="dashOffset()"
              stroke-linecap="round"
              [attr.transform]="'rotate(-90 ' + ringSize() / 2 + ' ' + ringSize() / 2 + ')'"
            />
          </svg>
          @if (activeJob.status === 'downloading') {
            <span
              class="absolute rounded-[1.5px]"
              [style.width.px]="stopSquare()"
              [style.height.px]="stopSquare()"
              [style.backgroundColor]="activeAccent()"
            ></span>
          } @else {
            <svg
              class="absolute"
              [style.width.px]="iconSize() - 2"
              [style.height.px]="iconSize() - 2"
              [style.color]="activeJob.status === 'reconnecting' ? '#F59E0B' : activeAccent()"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v12" />
              <path d="m7 12 5 5 5-5" />
            </svg>
          }
        </span>
      } @else if (isDownloaded()) {
        <span
          class="inline-flex items-center justify-center rounded-full bg-emerald-500 text-white shadow-sm"
          [style.width.px]="ringSize()"
          [style.height.px]="ringSize()"
        >
          <svg
            [style.width.px]="iconSize()"
            [style.height.px]="iconSize()"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 5v13" />
            <path d="m7 13 5 5 5-5" />
          </svg>
        </span>
      } @else {
        <svg
          [style.width.px]="iconSize() + 2"
          [style.height.px]="iconSize() + 2"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" x2="12" y1="15" y2="3" />
        </svg>
      }
    </button>
  `,
})
export class DownloadButton {
  private readonly downloads = inject(LocalDownloadEngine);

  readonly track = input.required<Track>();
  readonly size = input<'sm' | 'md'>('sm');
  readonly tone = input<'default' | 'glass'>('default');
  readonly defaultMode = input<DownloadMediaMode | undefined>(undefined);

  readonly isDownloaded = computed(() => {
    const mode = this.defaultMode();
    if (mode === 'video') return this.downloads.hasDownloadedVideo(this.track());
    if (mode === 'audio') return this.downloads.hasDownloadedAudio(this.track());
    return this.downloads.isDownloaded(this.track());
  });

  readonly job = computed(() => {
    const mode = this.defaultMode();
    const kind = mode === 'video' ? 'video' : mode === 'audio' ? 'audio' : undefined;
    return this.downloads.getJobForTrack(this.track(), kind);
  });

  readonly buttonSize = computed(() => (this.size() === 'md' ? 36 : 28));
  readonly ringSize = computed(() => (this.size() === 'md' ? 24 : 20));
  readonly iconSize = computed(() => (this.size() === 'md' ? 14 : 12));
  readonly strokeWidth = computed(() => (this.size() === 'md' ? 2.4 : 2.1));
  readonly stopSquare = computed(() => (this.size() === 'md' ? 7 : 6));
  readonly radius = computed(() => (this.ringSize() - this.strokeWidth()) / 2);
  readonly circumference = computed(() => 2 * Math.PI * this.radius());

  readonly dashOffset = computed(() => {
    const j = this.job();
    const c = this.circumference();
    if (!j || j.status === 'probing' || j.status === 'reconnecting') return c * 0.35;
    const clamped = Math.max(0.06, Math.min(1, j.progress));
    return c * (1 - clamped);
  });

  readonly activeAccent = computed(() => (this.tone() === 'glass' ? '#FFFFFF' : '#FA243C'));

  readonly buttonClasses = computed(() => {
    if (this.tone() === 'glass') {
      return 'bg-black/45 hover:bg-black/65 text-white border border-white/[0.18] backdrop-blur-md shadow-sm';
    }
    return 'text-[#6e6e73] dark:text-[#98989f] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10';
  });

  readonly ariaLabel = computed(() => {
    const t = this.track();
    const j = this.job();
    if (j) {
      if (j.status === 'reconnecting') return `Reconnecting ${t.title} — Click to cancel`;
      const pct = Math.round(j.progress * 100);
      return `Downloading ${t.title} (${pct}%) — Click to cancel`;
    }
    if (this.isDownloaded()) {
      return `${t.title} — Saved on PC (click for download options)`;
    }
    return `Download ${t.title} (Only Music or Video & Music)`;
  });

  onClick(event: Event): void {
    event.stopPropagation();
    const t = this.track();
    const activeJob = this.job();
    if (activeJob) {
      this.downloads.cancelDownload(t, activeJob.jobId);
      return;
    }
    // If already downloaded in one format (e.g. Music), always open options so user can grab Video too!
    this.downloads.requestDownload(t, {
      defaultMode: this.defaultMode(),
      forceOptions: this.isDownloaded(),
    });
  }
}

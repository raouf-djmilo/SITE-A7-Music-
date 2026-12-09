import {ChangeDetectionStrategy, Component, computed, inject, output, signal} from '@angular/core';
import {FormControl, ReactiveFormsModule} from '@angular/forms';
import {MatIconModule} from '@angular/material/icon';
import {
  LocalDownloadEngine,
  type DownloadVideoQuality,
} from '../../../app/core/download-engine';
import {inspectSmartLink} from '../core/urlNormalizer';
import type {
  CollectionManifest,
  MediaManifest,
  PlatformDetectionResult,
  VideoVariant,
} from '../types/universalDownload.types';
import {
  SmartDownloadOrchestrator,
  SmartLinkDiagnosticError,
} from './smartDownloadQueue.service';
import {SupportedPlatformsStrip} from './supported-platforms-strip';

@Component({
  selector: 'app-smart-link-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatIconModule, SupportedPlatformsStrip],
  template: `
    <div class="rounded-[20px] p-4 bg-black/[0.03] dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] backdrop-blur-md space-y-3">
      <form (submit)="onSubmit($event)" class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div class="relative flex-1 min-w-0">
          <input
            type="text"
            [formControl]="urlControl"
            (input)="onUrlChanged()"
            placeholder="Paste any song, video, album, or playlist link..."
            aria-label="Paste media or collection link"
            class="w-full h-10 pl-3.5 pr-20 rounded-xl bg-white/85 dark:bg-black/35 border border-black/[0.08] dark:border-white/[0.12] text-[13.5px] text-[#111114] dark:text-white placeholder:text-[#86868b] focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/25 transition-shadow"
          />
          <div class="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
            @if (urlText().length > 0) {
              <button
                type="button"
                (click)="clearInput()"
                title="Clear link"
                class="w-7 h-7 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.1] text-[#6e6e73] dark:text-[#a1a1aa] inline-flex items-center justify-center cursor-pointer"
              >
                <mat-icon class="!text-[16px] !w-[16px] !h-[16px]">close</mat-icon>
              </button>
            }
            <button
              type="button"
              (click)="pasteFromClipboard()"
              title="Paste from clipboard"
              class="h-7 px-2.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.16] text-[11.5px] font-semibold text-[#111114] dark:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <mat-icon class="!text-[14px] !w-[14px] !h-[14px]">content_paste</mat-icon>
              <span class="hidden sm:inline">Paste</span>
            </button>
          </div>
        </div>

        <button
          type="submit"
          [disabled]="analyzing() || !urlText().trim()"
          class="h-10 px-4 rounded-xl bg-[#111114] hover:bg-[#27272a] dark:bg-white dark:hover:bg-neutral-200 disabled:opacity-40 text-white dark:text-[#111114] text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors cursor-pointer whitespace-nowrap"
        >
          <mat-icon class="!text-[17px] !w-[17px] !h-[17px]" [class.animate-spin]="analyzing()">
            {{ analyzing() ? 'progress_activity' : downloads.directDownload() ? 'download' : 'manage_search' }}
          </mat-icon>
          <span>
            @if (analyzing()) {
              Analyzing...
            } @else if (downloads.directDownload()) {
              Quick Save
            } @else {
              Analyze Link
            }
          </span>
        </button>
      </form>

      <!-- Official Vector Icons for All 13 Supported Platforms -->
      <app-supported-platforms-strip [activePlatform]="detected()?.platform ?? null" />

      @if (errorMessage()) {
        <div class="rounded-xl px-3.5 py-2.5 bg-black/[0.05] dark:bg-white/[0.07] border border-black/[0.08] dark:border-white/[0.1] text-[#111114] dark:text-white/90 text-[12.5px] flex items-start justify-between gap-2.5">
          <div class="flex items-start gap-2 min-w-0">
            <mat-icon class="!text-[17px] !w-[17px] !h-[17px] shrink-0 mt-0.5 text-amber-600 dark:text-amber-400">info</mat-icon>
            <div class="min-w-0 space-y-0.5">
              @if (errorBadge()) {
                <p class="text-[11px] font-medium text-[#6e6e73] dark:text-[#98989f]">
                  {{ errorBadge() }}
                </p>
              }
              <p class="break-words leading-snug">{{ errorMessage() }}</p>
            </div>
          </div>
          <button
            type="button"
            (click)="clearError()"
            class="text-xs font-semibold text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#111114] dark:hover:text-white cursor-pointer shrink-0 mt-0.5"
          >
            Dismiss
          </button>
        </div>
      }

      @if (orchestrator.activeSingle(); as job) {
        <div class="rounded-2xl p-3 bg-white/80 dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] flex items-center gap-3">
          <div class="w-11 h-11 rounded-lg overflow-hidden bg-black/10 shrink-0">
            @if (job.thumbnail) {
              <img [src]="job.thumbnail" [alt]="job.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
            }
          </div>
          <div class="flex-1 min-w-0 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <p class="text-[13px] font-semibold text-[#111114] dark:text-white truncate">
                {{ job.title }}
                <span class="font-normal text-[#6e6e73] dark:text-[#98989f]">&mdash; {{ job.artist }}</span>
              </p>
              <span class="text-[11.5px] font-semibold tabular-nums text-[#111114] dark:text-white/90 shrink-0">
                @if (job.status === 'tagging') {
                  Embedding Cover...
                } @else if (job.status === 'saving') {
                  Saving...
                } @else {
                  {{ formatPercent(job.progress) }}% &middot; {{ job.qualityLabel }}
                }
              </span>
            </div>
            <div class="h-1.5 w-full rounded-full bg-black/[0.08] dark:bg-white/[0.12] overflow-hidden">
              <div
                class="h-full rounded-full bg-[#111114] dark:bg-white transition-[width] duration-150"
                [style.width.%]="job.progress * 100"
              ></div>
            </div>
          </div>
          <button
            type="button"
            (click)="orchestrator.cancelSingle()"
            class="h-8 px-2.5 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.12] dark:hover:bg-white/[0.16] text-[12px] font-semibold text-[#111114] dark:text-white inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
          >
            <mat-icon class="!text-[15px] !w-[15px] !h-[15px]">close</mat-icon>
            <span>Cancel</span>
          </button>
        </div>
      }

      @if (orchestrator.batchSummary(); as batch) {
        <div class="rounded-2xl p-3.5 bg-white/80 dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-10 h-10 rounded-lg overflow-hidden bg-black/10 shrink-0">
                @if (batch.thumbnail) {
                  <img [src]="batch.thumbnail" [alt]="batch.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
                }
              </div>
              <div class="min-w-0">
                <p class="text-[13px] font-semibold text-[#111114] dark:text-white truncate">
                  {{ batch.title }}
                </p>
                <p class="text-[11.5px] text-[#6e6e73] dark:text-[#98989f] truncate tabular-nums">
                  @if (batch.status === 'completed') {
                    Saved {{ batch.completedCount }}/{{ batch.totalCount }} tracks
                    @if (batch.failedCount > 0) {
                      <span> &middot; {{ batch.failedCount }} failed</span>
                    }
                  } @else if (batch.status === 'paused') {
                    Paused &middot; {{ batch.completedCount }}/{{ batch.totalCount }} saved
                  } @else {
                    {{ batch.concurrency || 3 }}x Parallel &middot; {{ batch.completedCount }}/{{ batch.totalCount }}
                    @if ((batch.preResolvedCount || 0) > 0) {
                      <span> &middot; {{ batch.preResolvedCount }} ready</span>
                    }
                  }
                </p>
              </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              @if (batch.failedCount > 0 && batch.status !== 'running') {
                <button
                  type="button"
                  (click)="orchestrator.retryFailedJobs()"
                  class="h-8 px-3 rounded-lg bg-[#111114] hover:bg-[#27272a] dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-[#111114] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                >
                  <mat-icon class="!text-[15px] !w-[15px] !h-[15px]">refresh</mat-icon>
                  <span>Retry Failed ({{ batch.failedCount }})</span>
                </button>
              }
              @if (batch.status === 'running') {
                <button
                  type="button"
                  (click)="orchestrator.pauseQueue()"
                  class="h-8 px-3 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.11] dark:hover:bg-white/[0.16] text-[12px] font-semibold text-[#111114] dark:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <mat-icon class="!text-[15px] !w-[15px] !h-[15px]">pause</mat-icon>
                  <span>Pause</span>
                </button>
              } @else if (batch.status === 'paused') {
                <button
                  type="button"
                  (click)="orchestrator.resumeQueue()"
                  class="h-8 px-3 rounded-lg bg-[#111114] dark:bg-white text-white dark:text-[#111114] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <mat-icon class="!text-[15px] !w-[15px] !h-[15px]">play_arrow</mat-icon>
                  <span>Resume</span>
                </button>
              }
              <button
                type="button"
                (click)="orchestrator.cancelQueue()"
                class="h-8 px-2.5 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.11] dark:hover:bg-white/[0.16] text-[12px] font-semibold text-[#111114] dark:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <mat-icon class="!text-[15px] !w-[15px] !h-[15px]">close</mat-icon>
                <span>{{ batch.status === 'completed' ? 'Dismiss' : 'Cancel' }}</span>
              </button>
            </div>
          </div>

          <div class="h-1.5 w-full rounded-full bg-black/[0.08] dark:bg-white/[0.12] overflow-hidden">
            <div
              class="h-full rounded-full transition-[width] duration-200"
              [class.bg-emerald-600]="batch.failedCount === 0 || batch.completedCount > 0"
              [class.dark:bg-emerald-400]="batch.failedCount === 0 || batch.completedCount > 0"
              [class.bg-amber-500]="batch.completedCount === 0 && batch.failedCount > 0"
              [style.width.%]="batchOverallPercent(batch)"
            ></div>
          </div>

          @if (batch.status !== 'running' && batch.failedCount > 0 && orchestrator.lastFailedReason(); as failReason) {
            <p class="text-[11.5px] text-[#6e6e73] dark:text-[#98989f] truncate" [title]="failReason">
              {{ failReason }}
            </p>
          }

          @if (orchestrator.activeWorkers().length > 0 && batch.status === 'running') {
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
              @for (worker of orchestrator.activeWorkers(); track worker.jobId) {
                <div class="rounded-xl px-2.5 py-1.5 bg-black/[0.03] dark:bg-white/[0.04] space-y-1">
                  <div class="flex items-center justify-between gap-2">
                    <p class="text-[11.5px] font-medium text-[#111114] dark:text-white truncate">
                      <span class="text-[#86868b] tabular-nums mr-1">{{ worker.trackIndex }}.</span>{{ worker.title }}
                    </p>
                    <span class="text-[10.5px] font-semibold tabular-nums text-[#515154] dark:text-white/80 shrink-0">
                      @if (worker.status === 'probing') {
                        Matching...
                      } @else if (worker.status === 'tagging') {
                        Cover...
                      } @else if (worker.status === 'saving') {
                        Saving...
                      } @else {
                        {{ formatPercent(worker.progress) }}%
                      }
                    </span>
                  </div>
                  <div class="h-1 w-full rounded-full bg-black/[0.07] dark:bg-white/[0.1] overflow-hidden">
                    <div
                      class="h-full rounded-full bg-[#111114] dark:bg-white transition-[width] duration-150"
                      [style.width.%]="worker.progress * 100"
                    ></div>
                  </div>
                </div>
              }
            </div>
          }
        </div>
      }

      @if (resolvedMedia(); as media) {
        <div class="rounded-2xl p-3.5 bg-white/85 dark:bg-white/[0.05] border border-black/[0.07] dark:border-white/[0.09] space-y-3">
          <div class="flex items-start gap-3.5">
            <div class="w-16 h-16 rounded-xl overflow-hidden bg-black/10 shrink-0">
              @if (media.thumbnail) {
                <img [src]="media.thumbnail" [alt]="media.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
              }
            </div>
            <div class="flex-1 min-w-0">
              <h3 class="text-[14.5px] font-bold text-[#111114] dark:text-white truncate">
                {{ media.title }}
              </h3>
              <p class="text-[12.5px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                {{ media.artist }}
                @if (media.album) {
                  <span> &middot; {{ media.album }}</span>
                }
              </p>
              <p class="mt-1 text-[11.5px] text-[#86868b] tabular-nums">
                {{ media.platformLabel }}
                @if (media.durationLabel && media.durationLabel !== '0:00') {
                  <span> &middot; {{ media.durationLabel }}</span>
                }
              </p>
            </div>
            <button
              type="button"
              (click)="resolvedMedia.set(null)"
              class="w-7 h-7 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.1] text-[#6e6e73] inline-flex items-center justify-center cursor-pointer shrink-0"
              title="Close preview"
            >
              <mat-icon class="!text-[16px] !w-[16px] !h-[16px]">close</mat-icon>
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2 pt-2.5 border-t border-black/[0.06] dark:border-white/[0.07]">
            @if (media.audioMaster) {
              <button
                type="button"
                (click)="startAudioDownload(media)"
                [disabled]="orchestrator.hasActiveWork()"
                class="h-9 px-3.5 rounded-xl bg-[#111114] hover:bg-[#27272a] dark:bg-white dark:hover:bg-neutral-200 disabled:opacity-40 text-white dark:text-[#111114] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
              >
                <mat-icon class="!text-[16px] !w-[16px] !h-[16px]">music_note</mat-icon>
                <span>
                  {{ media.kind === 'music_only' ? 'Download M4A' : 'Audio Only' }}
                  ({{ media.audioMaster.bitrateLabel }})
                </span>
              </button>
            }

            @if (media.kind === 'video_with_audio' && media.videoVariants.length > 0) {
              @for (variant of media.videoVariants; track variant.id) {
                <button
                  type="button"
                  (click)="startVideoDownload(media, variant)"
                  [disabled]="orchestrator.hasActiveWork()"
                  class="h-9 px-3 rounded-xl bg-black/[0.06] dark:bg-white/[0.1] hover:bg-[#111114] hover:text-white dark:hover:bg-white dark:hover:text-[#111114] disabled:opacity-40 text-[#111114] dark:text-white text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <mat-icon class="!text-[15px] !w-[15px] !h-[15px]">movie</mat-icon>
                  <span>{{ variant.qualityLabel }}</span>
                  @if (variant.estimatedBytes > 0) {
                    <span class="opacity-65 text-[11px] tabular-nums">{{ downloads.formatBytes(variant.estimatedBytes) }}</span>
                  }
                </button>
              }
            }
          </div>
        </div>
      }

      @if (resolvedCollection(); as col) {
        <div class="rounded-2xl p-3.5 bg-white/85 dark:bg-white/[0.05] border border-black/[0.07] dark:border-white/[0.09] space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-14 h-14 rounded-xl overflow-hidden bg-black/10 shrink-0">
                @if (col.thumbnail) {
                  <img [src]="col.thumbnail" [alt]="col.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
                }
              </div>
              <div class="min-w-0">
                <h3 class="text-[14.5px] font-bold text-[#111114] dark:text-white truncate">
                  {{ col.title }}
                </h3>
                <p class="text-[12px] text-[#6e6e73] dark:text-[#98989f] truncate">
                  {{ col.platformLabel }} &middot; {{ col.subtitle }}
                </p>
              </div>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <button
                type="button"
                (click)="toggleAllCollectionTracks(col)"
                class="h-8 px-3 rounded-lg bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.1] dark:hover:bg-white/[0.16] text-[12px] font-semibold text-[#111114] dark:text-white cursor-pointer transition-colors whitespace-nowrap"
              >
                {{ selectedTrackCount() === col.tracks.length ? 'Deselect All' : 'Select All' }}
              </button>
              <button
                type="button"
                (click)="startCollectionDownload(col)"
                [disabled]="selectedTrackCount() === 0 || orchestrator.hasActiveWork()"
                class="h-9 px-3.5 rounded-xl bg-[#111114] hover:bg-[#27272a] dark:bg-white dark:hover:bg-neutral-200 disabled:opacity-40 text-white dark:text-[#111114] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
              >
                <mat-icon class="!text-[16px] !w-[16px] !h-[16px]">download</mat-icon>
                <span>Download {{ selectedTrackCount() }} Tracks</span>
              </button>
              <button
                type="button"
                (click)="resolvedCollection.set(null)"
                class="w-8 h-8 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.1] text-[#6e6e73] inline-flex items-center justify-center cursor-pointer"
                title="Close collection"
              >
                <mat-icon class="!text-[16px] !w-[16px] !h-[16px]">close</mat-icon>
              </button>
            </div>
          </div>

          <div class="max-h-60 overflow-y-auto divide-y divide-black/[0.05] dark:divide-white/[0.06] pr-1">
            @for (track of col.tracks; track track.id) {
              <label class="flex items-center gap-3 py-2 px-1.5 rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.04] cursor-pointer">
                <input
                  type="checkbox"
                  [checked]="isTrackSelected(track.id)"
                  (change)="toggleTrackSelection(track.id)"
                  class="w-4 h-4 accent-[#111114] dark:accent-white rounded cursor-pointer shrink-0"
                />
                <span class="w-6 text-right text-[11.5px] font-medium text-[#86868b] tabular-nums shrink-0">
                  {{ track.index }}
                </span>
                <div class="flex-1 min-w-0">
                  <p class="text-[13px] font-semibold text-[#111114] dark:text-white truncate">
                    {{ track.title }}
                  </p>
                  <p class="text-[11.5px] text-[#6e6e73] dark:text-[#98989f] truncate">
                    {{ track.artist }}
                  </p>
                </div>
                <span class="text-[11.5px] text-[#86868b] tabular-nums shrink-0">
                  {{ track.durationLabel }}
                </span>
              </label>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class SmartLinkBar {
  readonly downloads = inject(LocalDownloadEngine);
  readonly orchestrator = inject(SmartDownloadOrchestrator);

  readonly downloadCompleted = output<'audio' | 'video'>();

  readonly urlControl = new FormControl('', {nonNullable: true});
  readonly urlText = signal('');
  readonly analyzing = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly errorBadge = signal<string | null>(null);
  readonly resolvedMedia = signal<MediaManifest | null>(null);
  readonly resolvedCollection = signal<CollectionManifest | null>(null);
  readonly selectedTrackIds = signal<Set<string>>(new Set());

  readonly detected = computed<PlatformDetectionResult | null>(() => {
    const val = this.urlText().trim();
    return val ? inspectSmartLink(val) : null;
  });

  readonly selectedTrackCount = computed(() => this.selectedTrackIds().size);

  clearError(): void {
    this.errorMessage.set(null);
    this.errorBadge.set(null);
  }

  private setDiagnosticError(err: unknown, fallback: string): void {
    if (err instanceof SmartLinkDiagnosticError) {
      this.errorBadge.set(err.diagnosticBadge);
      this.errorMessage.set(err.message);
      return;
    }
    this.errorBadge.set(null);
    this.errorMessage.set(err instanceof Error ? err.message : fallback);
  }

  onUrlChanged(): void {
    this.urlText.set(this.urlControl.value);
    if (this.errorMessage()) this.clearError();
  }

  clearInput(): void {
    this.urlControl.setValue('');
    this.urlText.set('');
    this.clearError();
    this.resolvedMedia.set(null);
    this.resolvedCollection.set(null);
  }

  async pasteFromClipboard(): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const text = (await navigator.clipboard.readText()).trim();
        if (text) {
          this.urlControl.setValue(text);
          this.urlText.set(text);
          this.errorMessage.set(null);
          if (this.downloads.directDownload()) {
            await this.analyzeLink();
          }
        }
      }
    } catch {
      this.errorMessage.set('Clipboard access blocked by browser. Paste manually with Ctrl+V / Cmd+V.');
    }
  }

  onSubmit(event: Event): void {
    event.preventDefault();
    void this.analyzeLink();
  }

  async analyzeLink(): Promise<void> {
    const raw = this.urlControl.value.trim();
    if (!raw || this.analyzing()) return;

    this.analyzing.set(true);
    this.clearError();
    this.resolvedMedia.set(null);
    this.resolvedCollection.set(null);

    try {
      const mode = this.downloads.preferredMode() === 'audio' ? 'audio' : 'auto';
      const result = await this.orchestrator.resolveLink({
        url: raw,
        mode,
        preferredQuality: this.downloads.preferredVideoQuality(),
      });

      if (result.kind === 'collection') {
        this.resolvedCollection.set(result);
        this.selectedTrackIds.set(new Set(result.tracks.map((t) => t.id)));
        if (this.downloads.directDownload()) {
          await this.startCollectionDownload(result);
        }
        return;
      }

      if (this.downloads.directDownload()) {
        await this.executeOneClickDownload(result);
      } else {
        this.resolvedMedia.set(result);
      }
    } catch (err) {
      this.setDiagnosticError(err, 'Unable to analyze this link.');
    } finally {
      this.analyzing.set(false);
    }
  }

  async startAudioDownload(media: MediaManifest): Promise<void> {
    this.clearError();
    try {
      await this.orchestrator.downloadAudioFromManifest(media, ['Music']);
      this.resolvedMedia.set(null);
      this.downloadCompleted.emit('audio');
    } catch (err) {
      this.setDiagnosticError(err, 'Audio download failed.');
    }
  }

  async startVideoDownload(media: MediaManifest, variant: VideoVariant): Promise<void> {
    this.clearError();
    try {
      await this.orchestrator.downloadVideoFromManifest(media, variant, ['Videos']);
      this.resolvedMedia.set(null);
      this.downloadCompleted.emit('video');
    } catch (err) {
      this.setDiagnosticError(err, 'Video download failed.');
    }
  }

  async startCollectionDownload(col: CollectionManifest): Promise<void> {
    const chosen = col.tracks.filter((t) => this.selectedTrackIds().has(t.id));
    if (chosen.length === 0) return;
    this.resolvedCollection.set(null);
    await this.orchestrator.enqueueCollection(col, chosen);
    this.downloadCompleted.emit('audio');
  }

  isTrackSelected(id: string): boolean {
    return this.selectedTrackIds().has(id);
  }

  toggleTrackSelection(id: string): void {
    this.selectedTrackIds.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  toggleAllCollectionTracks(col: CollectionManifest): void {
    if (this.selectedTrackIds().size === col.tracks.length) {
      this.selectedTrackIds.set(new Set());
    } else {
      this.selectedTrackIds.set(new Set(col.tracks.map((t) => t.id)));
    }
  }

  formatPercent(p: number): number {
    return Math.max(0, Math.min(100, Math.round((p || 0) * 100)));
  }

  batchOverallPercent(batch: {
    totalCount: number;
    completedCount: number;
    failedCount: number;
    activeProgress: number;
  }): number {
    if (!batch.totalCount) return 0;
    const done = batch.completedCount + batch.failedCount + batch.activeProgress;
    return Math.min(100, Math.round((done / batch.totalCount) * 100));
  }

  private async executeOneClickDownload(media: MediaManifest): Promise<void> {
    const mode = this.downloads.preferredMode();
    if (media.kind === 'music_only' || mode === 'audio' || media.videoVariants.length === 0) {
      await this.startAudioDownload(media);
      return;
    }

    const picked = this.pickPreferredVideoVariant(
      media.videoVariants,
      this.downloads.preferredVideoQuality(),
    );
    await this.startVideoDownload(media, picked);
  }

  private pickPreferredVideoVariant(
    variants: VideoVariant[],
    pref: DownloadVideoQuality,
  ): VideoVariant {
    if (pref === 'auto') {
      return variants.find((v) => v.recommended) ?? variants[0];
    }
    const targetHeight = Number.parseInt(pref.replace(/p$/i, ''), 10) || 1080;
    const exact = variants.find((v) => v.height === targetHeight);
    if (exact) return exact;
    const under = variants.find((v) => v.height <= targetHeight);
    return under ?? variants[0];
  }
}

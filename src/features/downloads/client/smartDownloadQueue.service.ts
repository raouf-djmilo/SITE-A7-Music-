import {isPlatformBrowser} from '@angular/common';
import {Injectable, PLATFORM_ID, computed, inject, signal} from '@angular/core';
import type {AtmosphericPalette, Track} from '../../../app/core/music-models';
import {
  LocalDownloadEngine,
  type LocalDownloadedTrack,
} from '../../../app/core/download-engine';
import {PlayerEngine} from '../../../app/core/player-engine';
import {prepareCleanCoverJpegCached} from '../pipeline/coverArtCache';
import {
  saveTaggedAudioWithFallback,
  saveVideoStreamWithFallback,
} from '../pipeline/pcFolderStorage';
import {initMp4AtomWasmKernel} from '../pipeline/wasmAtomKernel';
import {tagAudioWithWasmPipeline} from '../pipeline/wasmMetadataPipeline';
import type {
  ActiveWorkerProgress,
  AudioMasterVariant,
  CollectionBatchSummary,
  CollectionManifest,
  CollectionTrackItem,
  MediaManifest,
  QueuedCollectionTrackJob,
  ResolveRequestPayload,
  UniversalResolveResponse,
  VideoVariant,
} from '../types/universalDownload.types';

const QUEUE_DB_NAME = 'a7music_smart_queue_v1';
const QUEUE_STORE = 'jobs';

/** Desktop Web pipelined concurrency & lookahead parameters (capped at 3 concurrent streams) */
export const DOWNLOAD_CONCURRENCY = 3;
export const LOOKAHEAD_WINDOW = 6;

const DEFAULT_PALETTE: AtmosphericPalette = {
  primary: '#FA243C',
  secondary: '#1D1D1F',
  glow: '#FF375F',
  accent: '#FA243C',
};

export interface SmartSingleProgress {
  id: string;
  title: string;
  artist: string;
  thumbnail: string;
  mediaKind: 'audio' | 'video';
  qualityLabel: string;
  status: 'downloading' | 'tagging' | 'saving';
  progress: number;
  writtenBytes: number;
  totalBytes: number;
}

export class SmartLinkDiagnosticError extends Error {
  readonly stage: string;
  readonly errorCode: string;
  readonly httpStatus: number;
  readonly upstreamStatus?: number;

  constructor(opts: {
    message: string;
    stage: string;
    errorCode: string;
    httpStatus: number;
    upstreamStatus?: number;
  }) {
    super(opts.message);
    this.name = 'SmartLinkDiagnosticError';
    this.stage = opts.stage;
    this.errorCode = opts.errorCode;
    this.httpStatus = opts.httpStatus;
    this.upstreamStatus = opts.upstreamStatus;
  }

  get diagnosticBadge(): string {
    const stageLabel = this.stage.replace(/_/g, ' ').toUpperCase();
    const parts = [stageLabel];
    if (this.httpStatus > 0) parts.push(`HTTP ${this.httpStatus}`);
    if (this.upstreamStatus && this.upstreamStatus !== this.httpStatus) {
      parts.push(`UPSTREAM ${this.upstreamStatus}`);
    }
    return parts.join(' · ');
  }
}

@Injectable({providedIn: 'root'})
export class SmartDownloadOrchestrator {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly downloads = inject(LocalDownloadEngine);
  private readonly player = inject(PlayerEngine);

  private activeAbort: AbortController | null = null;
  private queueRunning = false;
  private queuePaused = false;
  private queueCancelled = false;

  // Pipelined 4x worker pool & 6x lookahead pre-resolver state
  private readonly claimedJobIds = new Set<string>();
  private readonly activeWorkerAborts = new Map<string, AbortController>();
  private readonly activeWorkersMap = new Map<string, ActiveWorkerProgress>();
  private readonly preResolvedMap = new Map<string, Promise<MediaManifest>>();
  private readonly preResolvedReady = new Set<string>();
  private readonly lookaheadAborts = new Map<string, AbortController>();
  private persistChain: Promise<void> = Promise.resolve();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  readonly activeSingle = signal<SmartSingleProgress | null>(null);
  readonly activeWorkers = signal<ActiveWorkerProgress[]>([]);
  readonly queueJobs = signal<QueuedCollectionTrackJob[]>([]);
  readonly batchSummary = signal<CollectionBatchSummary | null>(null);
  readonly isQueuePaused = signal<boolean>(false);

  readonly hasActiveWork = computed(
    () =>
      this.activeSingle() !== null ||
      (this.batchSummary() !== null && this.batchSummary()?.status === 'running'),
  );

  readonly failedJobs = computed(() =>
    this.queueJobs().filter((j) => j.status === 'failed'),
  );

  readonly lastFailedReason = computed(() => {
    const failed = this.failedJobs();
    return failed.length > 0 ? failed[0].error || null : null;
  });

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      // Pre-warm the Rust-compiled WASM MP4 atom kernel at startup (0ms ready)
      void initMp4AtomWasmKernel();
      void this.restorePersistedQueue();
    }
  }

  async resolveLink(
    payload: ResolveRequestPayload,
    signal?: AbortSignal,
  ): Promise<UniversalResolveResponse> {
    let resp: Response;
    try {
      resp = await fetch('/api/downloads/resolve', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Accept: 'application/json'},
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      const reason = err instanceof Error ? err.message : 'Network connection failed';
      throw new SmartLinkDiagnosticError({
        message: `Could not reach backend /api/downloads/resolve (${reason}).`,
        stage: 'network',
        errorCode: 'BACKEND_UNREACHABLE',
        httpStatus: 0,
      });
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      throw new SmartLinkDiagnosticError({
        message: `Backend returned non-JSON (${contentType || 'unknown'}, HTTP ${resp.status}). Ensure /api/downloads/resolve is registered before Angular SSR fallback.`,
        stage: 'api_route',
        errorCode: 'NON_JSON_RESPONSE',
        httpStatus: resp.status,
      });
    }

    const data = (await resp.json().catch(() => null)) as
      | (UniversalResolveResponse & {
          error?: string;
          message?: string;
          errorCode?: string;
          stage?: string;
          upstreamStatus?: number;
        })
      | {
          error?: string;
          message?: string;
          errorCode?: string;
          stage?: string;
          upstreamStatus?: number;
        }
      | null;

    if (!resp.ok || !data || 'error' in data) {
      const errObj = data && typeof data === 'object' ? data : null;
      const msg =
        (errObj && 'message' in errObj && errObj.message) ||
        (errObj && 'error' in errObj && errObj.error) ||
        `Link analysis failed (HTTP ${resp.status})`;
      throw new SmartLinkDiagnosticError({
        message: msg,
        stage: (errObj && 'stage' in errObj && errObj.stage) || 'resolve',
        errorCode: (errObj && 'errorCode' in errObj && errObj.errorCode) || `HTTP_${resp.status}`,
        httpStatus: resp.status,
        upstreamStatus:
          errObj && 'upstreamStatus' in errObj && typeof errObj.upstreamStatus === 'number'
            ? errObj.upstreamStatus
            : undefined,
      });
    }

    return data as UniversalResolveResponse;
  }

  cancelSingle(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.activeSingle.set(null);
  }

  async downloadAudioFromManifest(
    manifest: MediaManifest,
    subfolderSegments: string[] = ['Music'],
    collectionTitle?: string,
    playlistId?: string,
  ): Promise<LocalDownloadedTrack> {
    const audio = manifest.audioMaster;
    if (!audio?.streamToken) {
      throw new Error('No Studio Audio stream is available for this link.');
    }

    const baseName = this.buildBaseName(manifest.artist, manifest.title);
    const fileName = `${baseName}.${audio.ext}`;
    const streamUrl = `/api/downloads/stream?token=${encodeURIComponent(audio.streamToken)}`;

    const abort = new AbortController();
    this.activeAbort = abort;

    this.activeSingle.set({
      id: manifest.id,
      title: manifest.title,
      artist: manifest.artist,
      thumbnail: manifest.thumbnail,
      mediaKind: 'audio',
      qualityLabel: `${audio.bitrateLabel} · ${audio.ext.toUpperCase()}`,
      status: 'downloading',
      progress: 0,
      writtenBytes: 0,
      totalBytes: audio.estimatedBytes || 0,
    });

    try {
      const [rawBytes, coverJpeg] = await Promise.all([
        this.fetchBytesWithProgress(streamUrl, abort.signal, (written, total) => {
          this.activeSingle.update((curr) =>
            curr
              ? {
                  ...curr,
                  writtenBytes: written,
                  totalBytes: total || curr.totalBytes,
                  progress: total > 0 ? Math.min(0.92, written / total) : Math.min(0.85, curr.progress + 0.05),
                }
              : null,
          );
        }),
        manifest.thumbnail
          ? prepareCleanCoverJpegCached(manifest.thumbnail).catch(() => null)
          : Promise.resolve(null),
      ]);

      this.activeSingle.update((curr) => (curr ? {...curr, status: 'tagging', progress: 0.94} : null));

      const tagged = await tagAudioWithWasmPipeline(rawBytes, audio.ext, {
        title: manifest.title,
        artist: manifest.artist,
        album: manifest.album || collectionTitle || manifest.platformLabel,
        coverJpeg,
      });

      this.activeSingle.update((curr) => (curr ? {...curr, status: 'saving', progress: 0.97} : null));

      const saved = await saveTaggedAudioWithFallback({
        downloads: this.downloads,
        subfolderSegments,
        fileName,
        mimeType: audio.mimeType,
        tagged,
        triggerBrowserDownloadOnFallback: true,
      });

      const record = this.buildLocalRecord({
        manifest,
        mediaKind: 'audio',
        fileName,
        relativePath: saved.relativePath,
        ext: audio.ext,
        mimeType: audio.mimeType,
        codecLabel: audio.codec,
        bitrateLabel: audio.bitrateLabel,
        fileSizeBytes: tagged.totalBytes,
        collectionTitle,
        hasOfflineBlob: saved.hasOfflineBlob,
      });

      await this.downloads.registerExternalDownload(record);

      if (playlistId) {
        const playable: Track = this.downloads.toPlayableTrack(record);
        this.player.addTrackToPlaylist(playlistId, playable);
      }

      this.downloads.notifyUser(`Saved "${manifest.title}" (${audio.bitrateLabel} ${audio.ext.toUpperCase()})`);
      return record;
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
      }
      this.activeSingle.set(null);
    }
  }

  async downloadVideoFromManifest(
    manifest: MediaManifest,
    variant: VideoVariant,
    subfolderSegments: string[] = ['Videos'],
  ): Promise<LocalDownloadedTrack> {
    if (!variant.streamToken) {
      throw new Error('Video stream token is missing.');
    }

    const ext: 'mp4' | 'webm' = variant.requiresMux ? 'mp4' : variant.container;
    const mimeType = ext === 'webm' ? 'video/webm' : 'video/mp4';
    const baseName = this.buildBaseName(manifest.artist, manifest.title);
    const fileName = `${baseName} [${variant.resolution}].${ext}`;
    const streamUrl = `/api/downloads/stream?token=${encodeURIComponent(variant.streamToken)}`;

    const abort = new AbortController();
    this.activeAbort = abort;

    this.activeSingle.set({
      id: `${manifest.id}-${variant.resolution}`,
      title: manifest.title,
      artist: manifest.artist,
      thumbnail: manifest.thumbnail,
      mediaKind: 'video',
      qualityLabel: `${variant.qualityLabel} · ${ext.toUpperCase()}`,
      status: 'downloading',
      progress: 0,
      writtenBytes: 0,
      totalBytes: variant.estimatedBytes || 0,
    });

    try {
      const resp = await fetch(streamUrl, {signal: abort.signal});
      if (!resp.ok || !resp.body) {
        throw new Error(`Video download failed (HTTP ${resp.status})`);
      }

      const headerLen = Number.parseInt(resp.headers.get('content-length') || '0', 10);
      const totalBytes = headerLen > 0 ? headerLen : variant.estimatedBytes || 0;

      const saved = await saveVideoStreamWithFallback({
        downloads: this.downloads,
        subfolderSegments,
        fileName,
        mimeType,
        body: resp.body,
        totalBytes,
        onProgress: (w, t) => {
          this.activeSingle.update((curr) =>
            curr
              ? {
                  ...curr,
                  writtenBytes: w,
                  totalBytes: t || curr.totalBytes,
                  progress: t > 0 ? Math.min(0.99, w / t) : 0.5,
                }
              : null,
          );
        },
      });

      const record = this.buildLocalRecord({
        manifest,
        mediaKind: 'video',
        fileName,
        relativePath: saved.relativePath,
        ext,
        mimeType,
        codecLabel: variant.codec,
        bitrateLabel: variant.qualityLabel,
        resolutionLabel: variant.resolution,
        fps: variant.fps,
        fileSizeBytes: saved.writtenBytes,
        hasOfflineBlob: saved.hasOfflineBlob,
      });

      await this.downloads.registerExternalDownload(record);
      this.downloads.notifyUser(`Saved video "${manifest.title}" (${variant.qualityLabel})`);
      return record;
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
      }
      this.activeSingle.set(null);
    }
  }

  async enqueueCollection(
    collection: CollectionManifest,
    selectedTracks?: CollectionTrackItem[],
  ): Promise<void> {
    const tracks = selectedTracks && selectedTracks.length > 0 ? selectedTracks : collection.tracks;
    if (tracks.length === 0) return;

    // Reset any leftover state from a previous completed/cancelled batch
    this.clearLookaheadState();
    this.claimedJobIds.clear();
    this.activeWorkersMap.clear();
    this.activeWorkers.set([]);

    const batchId = `batch-${Date.now()}`;
    const folderRoot = collection.collectionType === 'album' ? 'Albums' : 'Playlists';
    const cleanCollectionFolder = this.sanitizeFolderName(collection.title);
    const subfolderPath = `${folderRoot}/${cleanCollectionFolder}`;

    // Pre-warm album cover in the shared LRU cache immediately (0ms for all tracks)
    if (collection.thumbnail) {
      void prepareCleanCoverJpegCached(collection.thumbnail);
    }

    let playlistId: string | undefined;
    try {
      const created = await this.player.createPlaylist(collection.title);
      playlistId = created?.id;
    } catch {
      playlistId = undefined;
    }

    const newJobs: QueuedCollectionTrackJob[] = tracks.map((track, i) => ({
      jobId: `${batchId}-${i + 1}`,
      batchId,
      collectionTitle: collection.title,
      collectionType: collection.collectionType,
      playlistId,
      subfolderPath,
      track,
      status: 'queued',
      progress: 0,
      attempts: 0,
      addedAt: Date.now() + i,
    }));

    this.queuePaused = false;
    this.queueCancelled = false;
    this.isQueuePaused.set(false);
    this.queueJobs.set(newJobs);

    this.batchSummary.set({
      batchId,
      title: collection.title,
      collectionType: collection.collectionType,
      thumbnail: collection.thumbnail,
      totalCount: newJobs.length,
      completedCount: 0,
      failedCount: 0,
      activeTrackTitle: newJobs[0]?.track.title || '',
      activeProgress: 0,
      activeCount: 0,
      preResolvedCount: 0,
      concurrency: Math.min(DOWNLOAD_CONCURRENCY, newJobs.length),
      status: 'running',
    });

    await this.persistQueueJobsImmediate(newJobs);
    void this.runQueueWorker();
  }

  pauseQueue(): void {
    this.queuePaused = true;
    this.isQueuePaused.set(true);
    this.batchSummary.update((s) => (s ? {...s, status: 'paused'} : null));
  }

  resumeQueue(): void {
    this.queuePaused = false;
    this.queueCancelled = false;
    this.isQueuePaused.set(false);
    this.batchSummary.update((s) => (s ? {...s, status: 'running'} : null));
    void this.runQueueWorker();
  }

  retryFailedJobs(): void {
    const jobs = this.queueJobs();
    const failedIds = new Set(jobs.filter((j) => j.status === 'failed').map((j) => j.jobId));
    if (failedIds.size === 0) return;

    for (const id of failedIds) {
      this.claimedJobIds.delete(id);
      this.preResolvedMap.delete(id);
      this.preResolvedReady.delete(id);
    }

    const updated: QueuedCollectionTrackJob[] = jobs.map((j) =>
      failedIds.has(j.jobId) ? {...j, status: 'queued', progress: 0, error: undefined} : j,
    );
    this.queueJobs.set(updated);
    this.queuePaused = false;
    this.queueCancelled = false;
    this.isQueuePaused.set(false);
    this.batchSummary.update((s) =>
      s
        ? {
            ...s,
            failedCount: 0,
            status: 'running',
          }
        : null,
    );
    this.schedulePersistQueue();
    void this.runQueueWorker();
  }

  async cancelQueue(): Promise<void> {
    this.queueCancelled = true;
    this.queuePaused = false;
    this.isQueuePaused.set(false);
    this.cancelSingle();

    for (const ac of this.activeWorkerAborts.values()) {
      ac.abort();
    }
    this.activeWorkerAborts.clear();
    this.clearLookaheadState();
    this.claimedJobIds.clear();
    this.activeWorkersMap.clear();
    this.activeWorkers.set([]);

    this.queueJobs.set([]);
    this.batchSummary.set(null);
    await this.clearPersistedQueue();
    this.downloads.notifyUser('Collection download queue cancelled');
  }

  // ─── Pipelined 4x Concurrent Worker Pool + 6x Lookahead Pre-Resolver ───

  private clearLookaheadState(): void {
    for (const ac of this.lookaheadAborts.values()) {
      ac.abort();
    }
    this.lookaheadAborts.clear();
    this.preResolvedMap.clear();
    this.preResolvedReady.clear();
  }

  private pumpLookahead(): void {
    if (this.queueCancelled || this.queuePaused) return;

    const queuedUnclaimed = this.queueJobs().filter(
      (j) => j.status === 'queued' && !this.claimedJobIds.has(j.jobId),
    );
    if (queuedUnclaimed.length === 0) return;

    // Count how many queued-but-unclaimed jobs are already pre-resolving or pre-resolved
    let activeWindowCount = 0;
    for (const j of queuedUnclaimed) {
      if (this.preResolvedMap.has(j.jobId)) {
        activeWindowCount++;
      }
    }

    for (const job of queuedUnclaimed) {
      if (activeWindowCount >= LOOKAHEAD_WINDOW) break;
      if (this.preResolvedMap.has(job.jobId)) continue;

      activeWindowCount++;
      this.startPreResolve(job);
    }
  }

  private startPreResolve(job: QueuedCollectionTrackJob): Promise<MediaManifest> {
    const existing = this.preResolvedMap.get(job.jobId);
    if (existing) return existing;

    // Pre-warm cover art in background (deduplicated across album)
    if (job.track.thumbnail) {
      void prepareCleanCoverJpegCached(job.track.thumbnail);
    }

    const ac = new AbortController();
    this.lookaheadAborts.set(job.jobId, ac);

    const promise = this.resolveLink(
      {
        url: job.track.sourceUrl,
        mode: 'audio',
        hintTitle: job.track.title,
        hintArtist: job.track.artist,
        hintAlbum: job.track.album || job.collectionTitle,
        hintDurationSec: job.track.durationSec,
        hintThumbnail: job.track.thumbnail,
      },
      ac.signal,
    )
      .then((resolved) => {
        this.lookaheadAborts.delete(job.jobId);
        if (resolved.kind === 'collection' || !resolved.audioMaster?.streamToken) {
          throw new Error('Track did not resolve to a Studio Audio stream.');
        }
        this.preResolvedReady.add(job.jobId);
        this.refreshBatchSummary();
        return resolved;
      })
      .catch((err) => {
        this.lookaheadAborts.delete(job.jobId);
        // Remove failed pre-resolve entry unless already claimed so worker can handle/report cleanly
        if (!this.claimedJobIds.has(job.jobId)) {
          this.preResolvedMap.delete(job.jobId);
        }
        throw err;
      });

    // Attach silent rejection handler so background lookahead failures never emit unhandledrejection
    promise.catch(() => undefined);

    this.preResolvedMap.set(job.jobId, promise);
    return promise;
  }

  private claimNextQueuedJob(): QueuedCollectionTrackJob | null {
    if (this.queueCancelled || this.queuePaused) return null;
    const jobs = this.queueJobs();
    for (const j of jobs) {
      if (j.status === 'queued' && !this.claimedJobIds.has(j.jobId)) {
        this.claimedJobIds.add(j.jobId);
        return j;
      }
    }
    return null;
  }

  private async runQueueWorker(): Promise<void> {
    if (this.queueRunning) return;
    this.queueRunning = true;

    try {
      // Ensure WASM atom kernel is warm before spawning parallel streams
      await initMp4AtomWasmKernel();

      const pendingCount = this.queueJobs().filter((j) => j.status === 'queued').length;
      if (pendingCount === 0) return;

      // Kick off the 6-track lookahead window immediately before/alongside the 4 active workers
      this.pumpLookahead();

      const workerCount = Math.min(DOWNLOAD_CONCURRENCY, pendingCount);
      const workers = Array.from({length: workerCount}, () => this.workerLoop());
      await Promise.all(workers);

      if (!this.queuePaused && !this.queueCancelled) {
        const finalJobs = this.queueJobs();
        const remaining = finalJobs.filter(
          (j) => j.status === 'queued' || j.status === 'probing' || j.status === 'downloading',
        ).length;
        if (remaining === 0 && finalJobs.length > 0) {
          const doneCount = finalJobs.filter((j) => j.status === 'completed').length;
          const summary = this.batchSummary();
          this.activeWorkersMap.clear();
          this.activeWorkers.set([]);
          this.clearLookaheadState();
          this.batchSummary.update((s) =>
            s
              ? {
                  ...s,
                  completedCount: doneCount,
                  failedCount: finalJobs.filter((j) => j.status === 'failed').length,
                  activeCount: 0,
                  preResolvedCount: 0,
                  activeProgress: 0,
                  status: 'completed',
                }
              : null,
          );
          this.downloads.notifyUser(
            `Finished "${summary?.title || 'Collection'}" — ${doneCount}/${finalJobs.length} tracks saved`,
          );
          await this.clearPersistedQueue();
        }
      }
    } finally {
      this.queueRunning = false;
    }
  }

  private async workerLoop(): Promise<void> {
    while (!this.queueCancelled && !this.queuePaused) {
      const nextJob = this.claimNextQueuedJob();
      if (!nextJob) break;

      // Immediately refill the 6-track lookahead window for upcoming tracks
      this.pumpLookahead();

      await this.processSingleQueueJob(nextJob);

      // Refill lookahead again as this slot frees up
      this.pumpLookahead();
    }
  }

  private async processSingleQueueJob(job: QueuedCollectionTrackJob): Promise<void> {
    const workerAbort = new AbortController();
    this.activeWorkerAborts.set(job.jobId, workerAbort);

    const wasReady = this.preResolvedReady.has(job.jobId);
    this.setWorkerProgress({
      jobId: job.jobId,
      trackIndex: job.track.index,
      title: job.track.title,
      artist: job.track.artist,
      thumbnail: job.track.thumbnail,
      status: wasReady ? 'downloading' : 'probing',
      progress: wasReady ? 0.12 : 0.04,
      writtenBytes: 0,
      totalBytes: 0,
    });
    this.updateJobState(job.jobId, {status: wasReady ? 'downloading' : 'probing', progress: wasReady ? 0.12 : 0.04});

    try {
      // 0ms handoff if Lookahead Pre-Resolver already completed this track!
      const preResolved = this.preResolvedMap.get(job.jobId);
      let manifest: MediaManifest;
      if (preResolved) {
        manifest = await preResolved;
      } else {
        const resolved = await this.resolveLink(
          {
            url: job.track.sourceUrl,
            mode: 'audio',
            hintTitle: job.track.title,
            hintArtist: job.track.artist,
            hintAlbum: job.track.album || job.collectionTitle,
            hintDurationSec: job.track.durationSec,
            hintThumbnail: job.track.thumbnail,
          },
          workerAbort.signal,
        );
        if (resolved.kind === 'collection' || !resolved.audioMaster?.streamToken) {
          throw new Error('Track did not resolve to a Studio Audio stream.');
        }
        manifest = resolved;
      }

      if (this.queueCancelled || workerAbort.signal.aborted) {
        return;
      }

      this.preResolvedMap.delete(job.jobId);
      this.preResolvedReady.delete(job.jobId);

      this.setWorkerProgress({
        jobId: job.jobId,
        trackIndex: job.track.index,
        title: job.track.title,
        artist: job.track.artist,
        thumbnail: manifest.thumbnail || job.track.thumbnail,
        status: 'downloading',
        progress: 0.15,
        writtenBytes: 0,
        totalBytes: manifest.audioMaster?.estimatedBytes || 0,
      });
      this.updateJobState(job.jobId, {status: 'downloading', progress: 0.15});

      const subfolderSegments = job.subfolderPath.split('/').filter(Boolean);
      await this.downloadQueueAudioTrack(manifest, job, subfolderSegments, workerAbort.signal);

      if (this.queueCancelled) return;

      this.updateJobState(job.jobId, {
        status: 'completed',
        progress: 1,
        completedAt: Date.now(),
      });
    } catch (err) {
      if (this.queueCancelled || workerAbort.signal.aborted) {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Track failed';
      this.updateJobState(job.jobId, {
        status: 'failed',
        error: msg,
        attempts: job.attempts + 1,
      });
    } finally {
      this.activeWorkerAborts.delete(job.jobId);
      this.preResolvedMap.delete(job.jobId);
      this.preResolvedReady.delete(job.jobId);
      this.activeWorkersMap.delete(job.jobId);
      this.syncActiveWorkersSignal();
      this.refreshBatchSummary();
    }
  }

  private async downloadQueueAudioTrack(
    manifest: MediaManifest,
    job: QueuedCollectionTrackJob,
    subfolderSegments: string[],
    signal: AbortSignal,
  ): Promise<void> {
    const audio: AudioMasterVariant | null = manifest.audioMaster;
    if (!audio?.streamToken) throw new Error('Missing audio stream');

    const baseName = `${String(job.track.index).padStart(2, '0')} - ${this.buildBaseName(
      manifest.artist || job.track.artist,
      manifest.title || job.track.title,
    )}`;
    const fileName = `${baseName}.${audio.ext}`;
    const streamUrl = `/api/downloads/stream?token=${encodeURIComponent(audio.streamToken)}`;

    let lastTick = 0;
    const coverUrl = manifest.thumbnail || job.track.thumbnail;
    const [rawBytes, coverJpeg] = await Promise.all([
      this.fetchBytesWithProgress(streamUrl, signal, (written, total) => {
        const now = Date.now();
        if (now - lastTick >= 150) {
          lastTick = now;
          const p = total > 0 ? 0.15 + 0.77 * Math.min(1, written / total) : 0.55;
          this.setWorkerProgress({
            jobId: job.jobId,
            trackIndex: job.track.index,
            title: job.track.title,
            artist: job.track.artist,
            thumbnail: coverUrl,
            status: 'downloading',
            progress: p,
            writtenBytes: written,
            totalBytes: total || audio.estimatedBytes || 0,
          });
          this.refreshBatchSummary();
        }
      }),
      coverUrl ? prepareCleanCoverJpegCached(coverUrl).catch(() => null) : Promise.resolve(null),
    ]);

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    this.setWorkerProgress({
      jobId: job.jobId,
      trackIndex: job.track.index,
      title: job.track.title,
      artist: job.track.artist,
      thumbnail: coverUrl,
      status: 'tagging',
      progress: 0.94,
      writtenBytes: rawBytes.byteLength,
      totalBytes: rawBytes.byteLength,
    });

    const tagged = await tagAudioWithWasmPipeline(rawBytes, audio.ext, {
      title: job.track.title || manifest.title,
      artist: job.track.artist || manifest.artist,
      album: job.track.album || job.collectionTitle,
      coverJpeg,
    });

    this.setWorkerProgress({
      jobId: job.jobId,
      trackIndex: job.track.index,
      title: job.track.title,
      artist: job.track.artist,
      thumbnail: coverUrl,
      status: 'saving',
      progress: 0.97,
      writtenBytes: tagged.totalBytes,
      totalBytes: tagged.totalBytes,
    });

    const saved = await saveTaggedAudioWithFallback({
      downloads: this.downloads,
      subfolderSegments,
      fileName,
      mimeType: audio.mimeType,
      tagged,
      triggerBrowserDownloadOnFallback: false,
    });

    const record = this.buildLocalRecord({
      manifest: {
        ...manifest,
        title: job.track.title || manifest.title,
        artist: job.track.artist || manifest.artist,
        album: job.track.album || job.collectionTitle,
        thumbnail: coverUrl,
      },
      mediaKind: 'audio',
      fileName,
      relativePath: saved.relativePath,
      ext: audio.ext,
      mimeType: audio.mimeType,
      codecLabel: audio.codec,
      bitrateLabel: audio.bitrateLabel,
      fileSizeBytes: tagged.totalBytes,
      collectionTitle: job.collectionTitle,
      hasOfflineBlob: saved.hasOfflineBlob,
    });

    await this.downloads.registerExternalDownload(record);
    if (job.playlistId) {
      this.player.addTrackToPlaylist(job.playlistId, this.downloads.toPlayableTrack(record));
    }
  }

  private setWorkerProgress(worker: ActiveWorkerProgress): void {
    this.activeWorkersMap.set(worker.jobId, worker);
    this.syncActiveWorkersSignal();
  }

  private syncActiveWorkersSignal(): void {
    const ordered = Array.from(this.activeWorkersMap.values()).sort(
      (a, b) => a.trackIndex - b.trackIndex,
    );
    this.activeWorkers.set(ordered);
  }

  private refreshBatchSummary(): void {
    const jobs = this.queueJobs();
    const completedCount = jobs.filter((j) => j.status === 'completed').length;
    const failedCount = jobs.filter((j) => j.status === 'failed').length;
    const workers = Array.from(this.activeWorkersMap.values());
    const aggregateActiveProgress = workers.reduce((sum, w) => sum + w.progress, 0);
    const leadTitle =
      workers.length > 1
        ? `${workers[0].title} +${workers.length - 1} more`
        : workers[0]?.title || '';

    this.batchSummary.update((curr) =>
      curr
        ? {
            ...curr,
            completedCount,
            failedCount,
            activeTrackTitle: leadTitle || curr.activeTrackTitle,
            activeProgress: aggregateActiveProgress,
            activeCount: workers.length,
            preResolvedCount: this.preResolvedReady.size,
            concurrency: Math.min(DOWNLOAD_CONCURRENCY, curr.totalCount),
          }
        : null,
    );
  }

  private updateJobState(jobId: string, patch: Partial<QueuedCollectionTrackJob>): void {
    this.queueJobs.update((list) =>
      list.map((j) => (j.jobId === jobId ? {...j, ...patch} : j)),
    );
    this.refreshBatchSummary();
    this.schedulePersistQueue();
  }

  private schedulePersistQueue(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.persistTimer !== null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      const snapshot = this.queueJobs();
      if (snapshot.length > 0) {
        void this.persistQueueJobsImmediate(snapshot);
      }
    }, 220);
  }

  private buildLocalRecord(args: {
    manifest: MediaManifest;
    mediaKind: 'audio' | 'video';
    fileName: string;
    relativePath: string;
    ext: 'm4a' | 'mp3' | 'webm' | 'mp4';
    mimeType: string;
    codecLabel: string;
    bitrateLabel: string;
    resolutionLabel?: string;
    fps?: number;
    fileSizeBytes: number;
    collectionTitle?: string;
    hasOfflineBlob: boolean;
  }): LocalDownloadedTrack {
    const {manifest} = args;
    return {
      id: args.mediaKind === 'video' ? `vid-${manifest.id}` : manifest.id,
      videoId: manifest.matchedVideoId || manifest.id,
      resolvedVideoId: manifest.matchedVideoId,
      mediaKind: args.mediaKind,
      resolutionLabel: args.resolutionLabel,
      fps: args.fps,
      title: manifest.title,
      artist: manifest.artist,
      album: manifest.album || args.collectionTitle || manifest.platformLabel,
      thumbnail: manifest.thumbnail,
      durationSec: manifest.durationSec || 0,
      durationLabel: manifest.durationLabel || '0:00',
      fileName: args.fileName,
      relativePath: args.relativePath,
      ext: args.ext,
      mimeType: args.mimeType,
      codecLabel: args.codecLabel,
      bitrateLabel: args.bitrateLabel,
      source: manifest.platformLabel,
      platform: manifest.platform,
      origin: 'imported',
      collectionTitle: args.collectionTitle,
      hasOfflineBlob: args.hasOfflineBlob,
      fileSizeBytes: args.fileSizeBytes,
      fileSizeLabel: this.downloads.formatBytes(args.fileSizeBytes),
      downloadedAt: Date.now(),
      folderName: this.downloads.getActiveFolderName(),
      explicit: manifest.explicit,
      isSquareArt: manifest.isSquareArt,
      palette: DEFAULT_PALETTE,
    };
  }

  private async fetchBytesWithProgress(
    url: string,
    signal: AbortSignal | undefined,
    onProgress: (written: number, total: number) => void,
  ): Promise<Uint8Array> {
    const resp = await fetch(url, {signal});
    if (!resp.ok || !resp.body) {
      throw new Error(`Stream transfer failed (HTTP ${resp.status})`);
    }
    const total = Number.parseInt(resp.headers.get('content-length') || '0', 10) || 0;
    return this.readStreamIntoBuffer(resp.body, total, onProgress);
  }

  private async readStreamIntoBuffer(
    stream: ReadableStream<Uint8Array>,
    total: number,
    onProgress: (written: number, total: number) => void,
  ): Promise<Uint8Array> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let written = 0;
    let lastEmit = 0;

    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        written += value.byteLength;
        const now = Date.now();
        if (now - lastEmit >= 160) {
          lastEmit = now;
          onProgress(written, total);
        }
      }
    }
    onProgress(written, total || written);

    const out = new Uint8Array(written);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  private buildBaseName(artist: string, title: string): string {
    const cleanArtist = (artist || '').trim();
    const cleanTitle = (title || 'A7 Music Media').trim();
    const raw =
      cleanArtist && !cleanTitle.toLowerCase().includes(cleanArtist.toLowerCase())
        ? `${cleanArtist} - ${cleanTitle}`
        : cleanTitle;
    return this.sanitizeFolderName(raw, 100);
  }

  private sanitizeFolderName(input: string, maxLen = 70): string {
    let cleaned = '';
    for (let i = 0; i < (input || '').length; i++) {
      const code = input.charCodeAt(i);
      cleaned += code < 32 || code === 127 ? ' ' : input[i];
    }
    return (
      cleaned
        .replace(/[<>:"/\\|?*]/g, ' ')
        .replace(/\.\.+/g, '.')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+|\.+$/g, '')
        .slice(0, maxLen)
        .trim() || 'A7 Music'
    );
  }

  private openQueueDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(QUEUE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(QUEUE_STORE)) {
          db.createObjectStore(QUEUE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private persistQueueJobsImmediate(jobs: QueuedCollectionTrackJob[]): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return Promise.resolve();
    const run = async (): Promise<void> => {
      try {
        const db = await this.openQueueDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(QUEUE_STORE, 'readwrite');
          tx.objectStore(QUEUE_STORE).put(jobs, 'active_batch');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      } catch {
        // Ignore
      }
    };
    this.persistChain = this.persistChain.then(run, run);
    return this.persistChain;
  }

  private clearPersistedQueue(): Promise<void> {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (!isPlatformBrowser(this.platformId)) return Promise.resolve();
    const run = async (): Promise<void> => {
      try {
        const db = await this.openQueueDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(QUEUE_STORE, 'readwrite');
          tx.objectStore(QUEUE_STORE).delete('active_batch');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      } catch {
        // Ignore
      }
    };
    this.persistChain = this.persistChain.then(run, run);
    return this.persistChain;
  }

  private async restorePersistedQueue(): Promise<void> {
    try {
      const db = await this.openQueueDb();
      const jobs = await new Promise<QueuedCollectionTrackJob[] | null>((resolve, reject) => {
        const tx = db.transaction(QUEUE_STORE, 'readonly');
        const req = tx.objectStore(QUEUE_STORE).get('active_batch');
        req.onsuccess = () => resolve((req.result as QueuedCollectionTrackJob[] | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      db.close();

      if (!jobs || jobs.length === 0) return;
      const pending = jobs.filter(
        (j) => j.status === 'queued' || j.status === 'probing' || j.status === 'downloading',
      );
      if (pending.length === 0) {
        await this.clearPersistedQueue();
        return;
      }

      const resetJobs: QueuedCollectionTrackJob[] = jobs.map((j) =>
        j.status === 'probing' || j.status === 'downloading'
          ? {...j, status: 'queued', progress: 0}
          : j,
      );
      this.queueJobs.set(resetJobs);
      this.queuePaused = true;
      this.isQueuePaused.set(true);
      this.batchSummary.set({
        batchId: resetJobs[0].batchId,
        title: resetJobs[0].collectionTitle,
        collectionType: resetJobs[0].collectionType,
        thumbnail: resetJobs[0].track.thumbnail,
        totalCount: resetJobs.length,
        completedCount: resetJobs.filter((j) => j.status === 'completed').length,
        failedCount: resetJobs.filter((j) => j.status === 'failed').length,
        activeTrackTitle: pending[0].track.title,
        activeProgress: 0,
        activeCount: 0,
        preResolvedCount: 0,
        concurrency: Math.min(DOWNLOAD_CONCURRENCY, resetJobs.length),
        status: 'paused',
      });
    } catch {
      // Ignore
    }
  }
}

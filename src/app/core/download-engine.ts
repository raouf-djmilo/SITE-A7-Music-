import {isPlatformBrowser} from '@angular/common';
import {computed, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

import {embedAudioMetadata, prepareCleanCoverJpeg} from './audio-metadata-tagger';
import {MusicEngine} from './music-engine';
import {AtmosphericPalette, Track, upgradeArtworkToHd} from './music-models';

export type DownloadAudioFormat = 'm4a' | 'opus';
export type DownloadMediaMode = 'audio' | 'video';
export type DownloadVideoQuality = 'auto' | '2160p' | '1440p' | '1080p' | '720p' | '480p' | '360p' | '240p';

export interface AudioFormatOption {
  id: string;
  format: DownloadAudioFormat;
  label: string;
  codec: string;
  bitrateKbps: number;
  estimatedBytes: number;
  recommended: boolean;
}

export interface VideoFormatOption {
  id: string;
  itag: number;
  qualityLabel: string;
  displayLabel: string;
  height: number;
  width: number;
  fps: number;
  codec: string;
  container: string;
  bitrateKbps: number;
  estimatedBytes: number;
  hasAudio: boolean;
  requiresMux: boolean;
  verifiedFullFile: boolean;
  deliveryMethod: string;
  recommended: boolean;
}

export interface VideoFormatsResponse {
  engine: string;
  videoId: string;
  resolvedVideoId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnail: string;
  recommendedQuality: string;
  maxVerifiedHeight: number;
  ytdlpAvailable: boolean;
  audioOptions: AudioFormatOption[];
  videoOptions: VideoFormatOption[];
  cached: boolean;
  latencyMs: number;
}

export interface LocalDownloadedTrack {
  id: string;
  videoId: string;
  resolvedVideoId?: string;
  mediaKind?: 'audio' | 'video';
  resolutionLabel?: string;
  fps?: number;
  title: string;
  artist: string;
  channelId?: string;
  album?: string;
  thumbnail: string;
  durationSec: number;
  durationLabel: string;
  fileName: string;
  ext: 'm4a' | 'webm' | 'mp3' | 'mp4';
  mimeType: string;
  codecLabel: string;
  bitrateLabel: string;
  source: string;
  fileSizeBytes: number;
  fileSizeLabel: string;
  downloadedAt: number;
  folderName: string;
  explicit?: boolean;
  isSquareArt?: boolean;
  palette: AtmosphericPalette;
  origin?: 'app' | 'imported';
  relativePath?: string;
  platform?: string;
  collectionTitle?: string;
  hasOfflineBlob?: boolean;
}

export interface DownloadJobProgress {
  jobId: string;
  trackKey: string;
  mediaKind: 'audio' | 'video';
  title: string;
  artist: string;
  thumbnail: string;
  status: 'probing' | 'downloading' | 'reconnecting' | 'completed' | 'error';
  progress: number; // 0..1
  writtenBytes: number;
  totalBytes: number;
  bitrateLabel?: string;
  qualityLabel?: string;
  speedBps?: number;
  speedLabel?: string;
  etaLabel?: string;
  retryCount?: number;
  error?: string;
}

export interface LocalPlaybackSource {
  objectUrl: string;
  codecLabel: string;
  bitrateLabel: string;
  ext: string;
  fileSizeBytes: number;
  mediaKind: 'audio' | 'video';
}

export interface DownloadPickerRequest {
  track: Track;
  defaultMode?: DownloadMediaMode;
}

export interface StartDownloadOptions {
  mode: DownloadMediaMode;
  audioFormat?: DownloadAudioFormat;
  videoQuality?: DownloadVideoQuality;
  itag?: number;
  savePreferences?: boolean;
  directDownload?: boolean;
}

// Minimal TypeScript declarations for File System Access API (Chrome / Edge / Brave / Opera)
interface FsWritableStream {
  write(data: Uint8Array | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface FsFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritableStream>;
}

interface FsDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  queryPermission?(opts: {mode: 'read' | 'readwrite'}): Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?(opts: {mode: 'read' | 'readwrite'}): Promise<'granted' | 'denied' | 'prompt'>;
  getDirectoryHandle(name: string, opts?: {create?: boolean}): Promise<FsDirectoryHandle>;
  getFileHandle(name: string, opts?: {create?: boolean}): Promise<FsFileHandle>;
  removeEntry(name: string): Promise<void>;
  values?(): AsyncIterable<FsFileHandle | FsDirectoryHandle>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }) => Promise<FsDirectoryHandle>;
}

const IDB_NAME = 'a7music_local_pc_storage_v1';
const IDB_VERSION = 2;
const IDB_STORE_HANDLES = 'fs_handles';
const IDB_STORE_BLOBS = 'offline_blobs';
const IDB_KEY_DIR = 'download_directory';
const MANIFEST_FILENAME = '.a7music-downloads.json';
const STORAGE_FORMAT_KEY = 'a7music_dl_format_v1';
const STORAGE_MODE_KEY = 'a7music_dl_mode_v2';
const STORAGE_VIDEO_QUALITY_KEY = 'a7music_dl_video_quality_v2';
const STORAGE_DIRECT_KEY = 'a7music_dl_direct_v2';
const STORAGE_FALLBACK_LIST_KEY = 'a7music_dl_fallback_list_v1';

/**
 * Local PC Music & Video Download Engine for A7 Music Web.
 *
 * Architecture guarantees:
 * - Zero cloud media storage: files stream straight from our Rust / Edge chunked downloader
 *   into the user's chosen local PC folder (changeable anytime).
 * - Audio downloads embed auto-cropped HD cover art & ID3/MP4 tags (Master AAC .m4a / Opus 48kHz).
 * - Video downloads write chunks directly to disk (`FileSystemWritableFileStream`) with O(1) RAM
 *   even for multi-hour 4K videos, and automatically resume from exact byte offset (`Range`)
 *   up to 8 times if the internet connection drops mid-download.
 * - Supports `Only Music`, `Video` (Auto balanced or custom live-probed resolution up to 4K),
 *   and `Video + Music` (both files saved cleanly side-by-side in the local folder).
 */
@Injectable({providedIn: 'root'})
export class LocalDownloadEngine {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly musicEngine = inject(MusicEngine);

  private dirHandle: FsDirectoryHandle | null = null;
  private readonly subfolderCache = new Map<string, Promise<FsDirectoryHandle>>();
  private manifestWriteQueue: Promise<void> = Promise.resolve();
  private readonly inFlightAborts = new Map<string, AbortController>();
  private readonly objectUrlCache = new Map<string, string>();
  private readonly formatCache = new Map<string, {ts: number; data: VideoFormatsResponse}>();
  private readonly inFlightFormatProbes = new Map<string, Promise<VideoFormatsResponse | null>>();
  private noticeTimer: number | null = null;

  // ─── Reactive State Signals ────────────────────────────────────────
  readonly fsApiSupported = signal<boolean>(false);
  readonly isIframeRestricted = signal<boolean>(false);
  readonly folderName = signal<string | null>(null);
  readonly folderPermission = signal<'none' | 'prompt' | 'granted'>('none');
  readonly preferredFormat = signal<DownloadAudioFormat>('m4a');
  readonly preferredMode = signal<DownloadMediaMode>('audio');
  readonly preferredVideoQuality = signal<DownloadVideoQuality>('auto');
  readonly directDownload = signal<boolean>(false);
  readonly pickerRequest = signal<DownloadPickerRequest | null>(null);
  readonly downloadedTracks = signal<LocalDownloadedTrack[]>([]);
  readonly activeDownloads = signal<Record<string, DownloadJobProgress>>({});
  readonly loadingFolder = signal<boolean>(false);
  readonly statusMessage = signal<string | null>(null);

  readonly downloadCount = computed(() => this.downloadedTracks().length);
  readonly downloadedAudio = computed(() =>
    this.downloadedTracks().filter((t) => (t.mediaKind ?? 'audio') === 'audio'),
  );
  readonly appMusicDownloads = computed(() =>
    this.downloadedAudio().filter((t) => (t.origin ?? 'app') !== 'imported'),
  );
  readonly importedDownloads = computed(() =>
    this.downloadedAudio().filter((t) => t.origin === 'imported'),
  );
  readonly downloadedVideos = computed(() =>
    this.downloadedTracks().filter((t) => t.mediaKind === 'video'),
  );
  readonly audioCount = computed(() => this.downloadedAudio().length);
  readonly appMusicCount = computed(() => this.appMusicDownloads().length);
  readonly importedCount = computed(() => this.importedDownloads().length);
  readonly videoCount = computed(() => this.downloadedVideos().length);
  readonly totalBytes = computed(() =>
    this.downloadedTracks().reduce((sum, t) => sum + (t.fileSizeBytes || 0), 0),
  );
  readonly totalSizeLabel = computed(() => this.formatBytes(this.totalBytes()));
  readonly activeJobsList = computed(() =>
    Object.values(this.activeDownloads()).filter(
      (j) => j.status === 'probing' || j.status === 'downloading' || j.status === 'reconnecting',
    ),
  );
  readonly activeCount = computed(() => this.activeJobsList().length);

  private readonly audioLookup = computed(() => {
    const map = new Map<string, LocalDownloadedTrack>();
    for (const item of this.downloadedTracks()) {
      if ((item.mediaKind ?? 'audio') !== 'audio') continue;
      map.set(item.id, item);
      map.set(item.videoId, item);
      if (item.resolvedVideoId) map.set(item.resolvedVideoId, item);
    }
    return map;
  });

  private readonly videoLookup = computed(() => {
    const map = new Map<string, LocalDownloadedTrack>();
    for (const item of this.downloadedTracks()) {
      if (item.mediaKind !== 'video') continue;
      map.set(item.id, item);
      map.set(item.videoId, item);
      if (item.resolvedVideoId) map.set(item.resolvedVideoId, item);
    }
    return map;
  });

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      const win = window as DirectoryPickerWindow;
      const hasApi = typeof win.showDirectoryPicker === 'function';
      let inIframe = false;
      try {
        inIframe = window.self !== window.top;
      } catch {
        inIframe = true;
      }
      this.isIframeRestricted.set(inIframe);
      this.fsApiSupported.set(hasApi && !inIframe);
      this.restorePreferences();
      void this.hydrateSavedFolder();
    }
  }

  // ─── Query Helpers ─────────────────────────────────────────────────

  getTrackKey(track: Pick<Track, 'id' | 'videoId'>): string {
    return track.id || track.videoId;
  }

  hasDownloadedAudio(track?: Pick<Track, 'id' | 'videoId'> | null): boolean {
    if (!track) return false;
    const map = this.audioLookup();
    return map.has(track.id) || map.has(track.videoId);
  }

  hasDownloadedVideo(track?: Pick<Track, 'id' | 'videoId'> | null): boolean {
    if (!track) return false;
    const map = this.videoLookup();
    return map.has(track.id) || map.has(track.videoId);
  }

  isDownloaded(
    track?: Pick<Track, 'id' | 'videoId'> | null,
    kind?: 'audio' | 'video' | 'any',
  ): boolean {
    if (!track) return false;
    if (kind === 'audio') return this.hasDownloadedAudio(track);
    if (kind === 'video') return this.hasDownloadedVideo(track);
    return this.hasDownloadedAudio(track) || this.hasDownloadedVideo(track);
  }

  getDownloadedRecord(
    track?: Pick<Track, 'id' | 'videoId'> | null,
    kind: 'audio' | 'video' = 'audio',
  ): LocalDownloadedTrack | null {
    if (!track) return null;
    const map = kind === 'video' ? this.videoLookup() : this.audioLookup();
    return map.get(track.id) ?? map.get(track.videoId) ?? null;
  }

  getJobForTrack(
    track?: Pick<Track, 'id' | 'videoId'> | null,
    kind?: 'audio' | 'video',
  ): DownloadJobProgress | null {
    if (!track) return null;
    const jobs = this.activeDownloads();
    const key = this.getTrackKey(track);
    if (kind === 'video') {
      return jobs[`video:${key}`] ?? jobs[`video:${track.videoId}`] ?? null;
    }
    if (kind === 'audio') {
      return jobs[`audio:${key}`] ?? jobs[`audio:${track.videoId}`] ?? null;
    }
    return (
      jobs[`video:${key}`] ??
      jobs[`audio:${key}`] ??
      jobs[`video:${track.videoId}`] ??
      jobs[`audio:${track.videoId}`] ??
      null
    );
  }

  // ─── Preference Setters ────────────────────────────────────────────

  setPreferredFormat(format: DownloadAudioFormat): void {
    this.preferredFormat.set(format);
    this.persistLocal(STORAGE_FORMAT_KEY, format);
  }

  setPreferredMode(mode: DownloadMediaMode): void {
    this.preferredMode.set(mode);
    this.persistLocal(STORAGE_MODE_KEY, mode);
  }

  setPreferredVideoQuality(quality: DownloadVideoQuality): void {
    this.preferredVideoQuality.set(quality);
    this.persistLocal(STORAGE_VIDEO_QUALITY_KEY, quality);
  }

  setDirectDownload(enabled: boolean): void {
    this.directDownload.set(enabled);
    this.persistLocal(STORAGE_DIRECT_KEY, enabled ? '1' : '0');
  }

  // ─── Smart Entry Point (Options Sheet vs Direct 1-Click Mode) ──────

  requestDownload(
    track: Track,
    opts?: {defaultMode?: DownloadMediaMode; forceOptions?: boolean},
  ): void {
    if (!isPlatformBrowser(this.platformId) || !track) return;

    if (!opts?.forceOptions && this.directDownload()) {
      const mode = opts?.defaultMode === 'video' && this.preferredMode() === 'audio'
        ? 'video'
        : this.preferredMode();
      void this.startDownload(track, {
        mode,
        audioFormat: this.preferredFormat(),
        videoQuality: this.preferredVideoQuality(),
      });
      return;
    }

    this.pickerRequest.set({
      track,
      defaultMode: opts?.defaultMode ?? this.preferredMode(),
    });
  }

  closePicker(): void {
    this.pickerRequest.set(null);
  }

  /**
   * Probes live available video resolutions (360p -> 4K) & raw audio codecs from our Rust / Edge engine.
   */
  async probeVideoFormats(track: Track): Promise<VideoFormatsResponse | null> {
    if (!isPlatformBrowser(this.platformId) || !track) return null;
    const cacheKey = track.videoId || `${track.artist}::${track.title}`;
    const hit = this.formatCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < 8 * 60 * 1000) {
      return hit.data;
    }

    const pending = this.inFlightFormatProbes.get(cacheKey);
    if (pending) return pending;

    const work = (async (): Promise<VideoFormatsResponse | null> => {
      try {
        const ac = new AbortController();
        const timer = window.setTimeout(() => ac.abort(), 9000);
        const url =
          `/api/music/video-formats?videoId=${encodeURIComponent(track.videoId)}` +
          `&title=${encodeURIComponent(track.title)}` +
          `&artist=${encodeURIComponent(track.artist)}` +
          `&durationSec=${encodeURIComponent(String(Math.round(track.durationSec || 0)))}`;
        const resp = await fetch(url, {signal: ac.signal});
        window.clearTimeout(timer);
        if (!resp.ok) return null;
        const data = (await resp.json()) as VideoFormatsResponse;
        if (data?.videoOptions) {
          this.formatCache.set(cacheKey, {ts: Date.now(), data});
          return data;
        }
      } catch {
        // Fallback silently; user can still download in Auto mode
      } finally {
        this.inFlightFormatProbes.delete(cacheKey);
      }
      return null;
    })();

    this.inFlightFormatProbes.set(cacheKey, work);
    return work;
  }

  /**
   * Unified download launcher supporting `Only Music` ('audio') or `Video & Music` ('video').
   * Acquires PC folder permission once inside the user click gesture before starting transfers.
   */
  async startDownload(track: Track, options: StartDownloadOptions): Promise<void> {
    if (!isPlatformBrowser(this.platformId) || !track) return;

    if (options.savePreferences !== false) {
      this.setPreferredMode(options.mode);
      this.setPreferredFormat('m4a');
      if (options.videoQuality) this.setPreferredVideoQuality(options.videoQuality);
    }
    if (typeof options.directDownload === 'boolean') {
      this.setDirectDownload(options.directDownload);
    }

    // Acquire folder permission once inside user gesture
    const ready = await this.ensureFolderReady();
    if (!ready) return;

    this.closePicker();

    if (options.mode === 'audio') {
      await this.downloadTrack(track, {
        audioFormat: 'm4a',
        skipFolderPrompt: true,
      });
      return;
    }

    await this.downloadVideo(track, {
      quality: options.videoQuality ?? this.preferredVideoQuality(),
      itag: options.itag,
      skipFolderPrompt: true,
    });
  }

  // ─── PC Folder Selection & Permission Management ───────────────────

  private async ensureFolderReady(): Promise<boolean> {
    if (!this.fsApiSupported() || this.isIframeRestricted()) return true;
    if (this.folderPermission() === 'none' || !this.dirHandle) {
      await this.chooseDownloadFolder();
      // Never block downloads if user skips or iframe restricts PC folder — fall back to Browser Offline Library
      return true;
    }
    if (this.folderPermission() === 'prompt') {
      await this.requestFolderPermission();
      return true;
    }
    return true;
  }

  async chooseDownloadFolder(): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId)) return false;
    const win = window as DirectoryPickerWindow;
    if (this.isIframeRestricted()) {
      this.flashStatus('Using Browser Offline Library — open in a standalone tab to link a PC folder.');
      return false;
    }
    if (typeof win.showDirectoryPicker !== 'function') {
      this.flashStatus('Using Browser Offline Library for offline playback.');
      return false;
    }

    try {
      const handle = await win.showDirectoryPicker({
        id: 'a7-music-downloads',
        mode: 'readwrite',
        startIn: 'music',
      });
      this.revokeAllObjectUrls();
      this.subfolderCache.clear();
      this.dirHandle = handle;
      this.folderName.set(handle.name);
      this.folderPermission.set('granted');
      await this.saveHandleToIdb(handle);
      await this.syncManifestFromFolder();
      this.flashStatus(`PC Folder connected: "${handle.name}"`);
      return true;
    } catch (err) {
      const e = err as {name?: string; message?: string};
      const name = e?.name || '';
      const msg = (e?.message || '').toLowerCase();
      if (name === 'AbortError') {
        return false;
      }
      if (
        name === 'SecurityError' ||
        name === 'NotAllowedError' ||
        msg.includes('sub frame') ||
        msg.includes('cross origin')
      ) {
        this.isIframeRestricted.set(true);
        this.fsApiSupported.set(false);
        this.flashStatus('Using Browser Offline Library — open in a standalone tab to link a PC folder.');
        return false;
      }
      this.flashStatus('Saved to Browser Offline Library instead.');
      return false;
    }
  }

  async requestFolderPermission(): Promise<boolean> {
    if (!this.dirHandle) {
      return this.chooseDownloadFolder();
    }
    try {
      const perm = this.dirHandle.requestPermission
        ? await this.dirHandle.requestPermission({mode: 'readwrite'})
        : 'granted';
      if (perm === 'granted') {
        this.folderPermission.set('granted');
        await this.syncManifestFromFolder();
        this.flashStatus(`Connected to "${this.dirHandle.name}"`);
        return true;
      }
      this.folderPermission.set('prompt');
      return false;
    } catch {
      return this.chooseDownloadFolder();
    }
  }

  async clearFolderSelection(): Promise<void> {
    this.revokeAllObjectUrls();
    this.subfolderCache.clear();
    this.dirHandle = null;
    this.folderName.set(null);
    this.folderPermission.set('none');
    this.downloadedTracks.set([]);
    await this.deleteHandleFromIdb();
  }

  // ─── 1. Raw Studio Audio Download (with Cropped HD Cover + Tags) ───

  async downloadTrack(
    track: Track,
    opts?: {audioFormat?: DownloadAudioFormat; skipFolderPrompt?: boolean},
  ): Promise<LocalDownloadedTrack | null> {
    if (!isPlatformBrowser(this.platformId) || !track) return null;

    const existing = this.getDownloadedRecord(track, 'audio');
    if (existing) {
      this.flashStatus(`Music "${track.title}" is already saved on your PC`);
      return existing;
    }

    const trackKey = this.getTrackKey(track);
    const jobId = `audio:${trackKey}`;
    if (this.inFlightAborts.has(jobId)) {
      return null;
    }

    const useDirectFs = this.fsApiSupported();
    if (useDirectFs && !opts?.skipFolderPrompt) {
      const ready = await this.ensureFolderReady();
      if (!ready) return null;
    }

    const abortController = new AbortController();
    this.inFlightAborts.set(jobId, abortController);
    this.updateJob(jobId, {
      jobId,
      trackKey,
      mediaKind: 'audio',
      title: track.title,
      artist: track.artist,
      thumbnail: track.thumbnail,
      status: 'probing',
      progress: 0.04,
      writtenBytes: 0,
      totalBytes: 0,
      qualityLabel: 'Studio Audio',
    });

    let createdFileName: string | null = null;
    let writable: FsWritableStream | null = null;

    try {
      const coverWork = (async (): Promise<{jpeg: Uint8Array | null; hdUrl: string; album?: string}> => {
        let bestUrl = upgradeArtworkToHd(track.thumbnail, 1200) || track.thumbnail;
        let resolvedAlbum = track.album;
        try {
          if (
            track.artworkSource !== 'studio' ||
            bestUrl.includes('/hqdefault') ||
            bestUrl.includes('/sddefault') ||
            !resolvedAlbum
          ) {
            const cov = await this.musicEngine.resolveCover(track);
            if (cov?.artworkUrl) {
              bestUrl = upgradeArtworkToHd(cov.artworkUrl, 1200) || cov.artworkUrl;
            }
            if (cov?.album && !resolvedAlbum) {
              resolvedAlbum = cov.album;
            }
          }
        } catch {
          // Proceed with track.thumbnail
        }
        const jpeg = bestUrl ? await prepareCleanCoverJpeg(bestUrl) : null;
        return {jpeg, hdUrl: bestUrl, album: resolvedAlbum};
      })();

      const format: DownloadAudioFormat = opts?.audioFormat ?? 'm4a';
      const url =
        `/api/music/download?videoId=${encodeURIComponent(track.videoId)}` +
        `&title=${encodeURIComponent(track.title)}` +
        `&artist=${encodeURIComponent(track.artist)}` +
        `&durationSec=${encodeURIComponent(String(Math.round(track.durationSec || 0)))}` +
        `&format=${encodeURIComponent(format)}`;

      let ext: 'm4a' | 'webm' | 'mp3' | 'mp4' = 'm4a';
      let mimeType = 'audio/mp4';
      let codecLabel = 'Studio Audio';
      let bitrateLabel = 'Studio Audio';
      let source = 'studio-audio';
      let resolvedVideoId = track.videoId;
      let totalBytesHeader = 0;
      let supportsResume = false;
      let fileName = this.buildCleanFileName(track.artist, track.title, 'm4a');

      const chunks: Uint8Array[] = [];
      let receivedBytes = 0;
      let lastUiUpdate = Date.now();
      let lastUiBytes = 0;
      let emaSpeed = 0;
      const MAX_AUDIO_RESUMES = 4;

      for (let attempt = 0; attempt <= MAX_AUDIO_RESUMES; attempt++) {
        if (abortController.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const headers: Record<string, string> = {};
        if (receivedBytes > 0 && supportsResume) {
          headers['Range'] = `bytes=${receivedBytes}-`;
        }

        let resp: Response;
        try {
          resp = await fetch(url, {signal: abortController.signal, headers});
        } catch (netErr) {
          if (abortController.signal.aborted) throw netErr;
          if (supportsResume && receivedBytes > 0 && attempt < MAX_AUDIO_RESUMES) {
            await this.waitForReconnect(
              jobId,
              trackKey,
              track,
              'Studio Audio',
              receivedBytes,
              totalBytesHeader,
              attempt + 1,
              abortController.signal,
              'audio',
            );
            continue;
          }
          throw netErr;
        }

        if (!resp.ok && resp.status !== 206) {
          if (supportsResume && receivedBytes > 0 && resp.status >= 500 && attempt < MAX_AUDIO_RESUMES) {
            await this.waitForReconnect(
              jobId,
              trackKey,
              track,
              'Studio Audio',
              receivedBytes,
              totalBytesHeader,
              attempt + 1,
              abortController.signal,
              'audio',
            );
            continue;
          }
          let errText = 'Music download is unavailable right now. Please try again.';
          try {
            const j = (await resp.json()) as {error?: string};
            if (j?.error) errText = j.error;
          } catch {
            // Ignore
          }
          throw new Error(errText);
        }
        if (!resp.body) {
          throw new Error('Empty audio stream received.');
        }

        if (attempt === 0 || receivedBytes === 0) {
          const extRaw = (resp.headers.get('X-A7-Audio-Ext') ?? 'm4a').toLowerCase();
          const respContentType = (resp.headers.get('Content-Type') ?? '').toLowerCase();
          if (extRaw === 'mp4' || respContentType.startsWith('video/')) {
            throw new Error('Server returned a video container instead of pure audio. Please try again.');
          }
          ext =
            extRaw === 'webm'
              ? 'webm'
              : extRaw === 'mp3'
                ? 'mp3'
                : 'm4a';
          mimeType =
            (respContentType.startsWith('audio/') ? respContentType : '') ||
            (ext === 'webm'
              ? 'audio/webm'
              : ext === 'mp3'
                ? 'audio/mpeg'
                : 'audio/mp4');
          codecLabel = 'Studio Audio';
          bitrateLabel = 'Studio Audio';
          source = resp.headers.get('X-A7-Audio-Source') || 'studio-audio';
          resolvedVideoId = resp.headers.get('X-A7-Resolved-VideoId') || track.videoId;
          totalBytesHeader =
            Number.parseInt(resp.headers.get('Content-Length') ?? resp.headers.get('X-A7-Audio-Bytes') ?? '0', 10) || 0;
          supportsResume =
            totalBytesHeader > 0 &&
            (resp.headers.get('Accept-Ranges') ?? '').toLowerCase().includes('bytes');
          fileName = this.buildCleanFileName(track.artist, track.title, ext);
          createdFileName = fileName;

          this.updateJob(jobId, {
            jobId,
            trackKey,
            mediaKind: 'audio',
            title: track.title,
            artist: track.artist,
            thumbnail: track.thumbnail,
            status: 'downloading',
            progress: 0.08,
            writtenBytes: 0,
            totalBytes: totalBytesHeader,
            bitrateLabel,
            qualityLabel: 'Studio Audio',
          });
        } else if (receivedBytes > 0 && resp.status !== 206) {
          chunks.length = 0;
          receivedBytes = 0;
        }

        const reader = resp.body.getReader();
        let streamErr: unknown = null;
        try {
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              chunks.push(value.slice());
              receivedBytes += value.byteLength;

              const now = Date.now();
              const dt = now - lastUiUpdate;
              if (dt >= 110) {
                const instBps = ((receivedBytes - lastUiBytes) * 1000) / Math.max(1, dt);
                emaSpeed = emaSpeed === 0 ? instBps : emaSpeed * 0.7 + instBps * 0.3;
                lastUiUpdate = now;
                lastUiBytes = receivedBytes;
                const pct =
                  totalBytesHeader > 0
                    ? Math.min(0.93, Math.max(0.08, (receivedBytes / totalBytesHeader) * 0.93))
                    : Math.min(0.9, 0.1 + receivedBytes / (4 * 1024 * 1024));
                this.updateJob(jobId, {
                  jobId,
                  trackKey,
                  mediaKind: 'audio',
                  title: track.title,
                  artist: track.artist,
                  thumbnail: track.thumbnail,
                  status: 'downloading',
                  progress: pct,
                  writtenBytes: receivedBytes,
                  totalBytes: totalBytesHeader,
                  bitrateLabel,
                  qualityLabel: 'Studio Audio',
                  speedBps: emaSpeed,
                  speedLabel: this.formatSpeed(emaSpeed),
                  etaLabel: this.formatEta(totalBytesHeader - receivedBytes, emaSpeed),
                });
              }
            }
          }
        } catch (err) {
          streamErr = err;
        }

        if (!streamErr) {
          if (
            totalBytesHeader > 0 &&
            supportsResume &&
            receivedBytes + 2048 < totalBytesHeader &&
            attempt < MAX_AUDIO_RESUMES
          ) {
            await this.waitForReconnect(
              jobId,
              trackKey,
              track,
              'Studio Audio',
              receivedBytes,
              totalBytesHeader,
              attempt + 1,
              abortController.signal,
              'audio',
            );
            continue;
          }
          break;
        }

        if (abortController.signal.aborted) throw streamErr;
        if (supportsResume && receivedBytes > 0 && attempt < MAX_AUDIO_RESUMES) {
          await this.waitForReconnect(
            jobId,
            trackKey,
            track,
            'Studio Audio',
            receivedBytes,
            totalBytesHeader,
            attempt + 1,
            abortController.signal,
            'audio',
          );
          continue;
        }
        throw streamErr;
      }

      if (receivedBytes < 20_000) {
        throw new Error('Downloaded audio file was incomplete. Please try again.');
      }

      const rawAudio = new Uint8Array(receivedBytes);
      let copyPos = 0;
      for (const ch of chunks) {
        rawAudio.set(ch, copyPos);
        copyPos += ch.byteLength;
      }

      const coverResult = await coverWork;
      const cleanAlbum =
        coverResult.album && !/^(youtube music|a7 music)$/i.test(coverResult.album.trim())
          ? coverResult.album.trim()
          : undefined;

      const finalBytes = embedAudioMetadata(rawAudio, ext, {
        title: track.title,
        artist: track.artist,
        album: cleanAlbum,
        coverJpeg: coverResult.jpeg,
      });
      const writtenBytes = finalBytes.byteLength;

      let hasOfflineBlob = false;
      let savedToPc = false;
      if (useDirectFs && this.dirHandle) {
        try {
          const fileHandle = await this.dirHandle.getFileHandle(fileName, {create: true});
          writable = await fileHandle.createWritable();
          await writable.write(finalBytes);
          await writable.close();
          writable = null;
          savedToPc = true;
        } catch {
          writable = null;
        }
      }
      if (!savedToPc) {
        const blob = new Blob([finalBytes.buffer as ArrayBuffer], {type: mimeType});
        hasOfflineBlob = await this.saveOfflineBlob(fileName, blob);
        if (!this.isIframeRestricted()) {
          this.triggerBrowserBlobDownload(finalBytes, mimeType, fileName);
        }
      }

      const record: LocalDownloadedTrack = {
        id: track.id,
        videoId: track.videoId,
        resolvedVideoId,
        mediaKind: 'audio',
        title: track.title,
        artist: track.artist,
        channelId: track.channelId,
        album: cleanAlbum ?? track.album,
        thumbnail: coverResult.hdUrl || track.thumbnail,
        durationSec: track.durationSec || 210,
        durationLabel: track.durationLabel || '',
        fileName,
        ext,
        mimeType,
        codecLabel,
        bitrateLabel,
        source,
        fileSizeBytes: writtenBytes,
        fileSizeLabel: this.formatBytes(writtenBytes),
        downloadedAt: Date.now(),
        folderName: savedToPc ? (this.folderName() ?? 'PC Folder') : 'Browser Library',
        hasOfflineBlob,
        explicit: track.explicit,
        isSquareArt: track.isSquareArt,
        palette: track.palette,
      };

      await this.upsertDownloadedRecord(record, savedToPc);
      this.clearJob(jobId);
      this.flashStatus(`Saved "${track.title}" to ${record.folderName}`);
      return record;
    } catch (err) {
      await this.cleanupPartialFile(writable, createdFileName);
      this.handleJobError(jobId, track.title, 'Music', err);
      return null;
    } finally {
      this.inFlightAborts.delete(jobId);
    }
  }

  // ─── 2. Direct-to-Disk Resumable High-Speed Video Download (O(1) RAM!) ───

  async downloadVideo(
    track: Track,
    opts?: {quality?: DownloadVideoQuality; itag?: number; skipFolderPrompt?: boolean},
  ): Promise<LocalDownloadedTrack | null> {
    if (!isPlatformBrowser(this.platformId) || !track) return null;

    const trackKey = this.getTrackKey(track);
    const jobId = `video:${trackKey}`;
    if (this.inFlightAborts.has(jobId)) {
      return null;
    }

    const useDirectFs = this.fsApiSupported();
    if (useDirectFs && !opts?.skipFolderPrompt) {
      const ready = await this.ensureFolderReady();
      if (!ready) return null;
    }

    const reqQuality = opts?.quality ?? this.preferredVideoQuality();
    const baseUrl =
      `/api/music/download-video?videoId=${encodeURIComponent(track.videoId)}` +
      `&title=${encodeURIComponent(track.title)}` +
      `&artist=${encodeURIComponent(track.artist)}` +
      `&durationSec=${encodeURIComponent(String(Math.round(track.durationSec || 0)))}` +
      `&quality=${encodeURIComponent(reqQuality)}` +
      (opts?.itag ? `&itag=${encodeURIComponent(String(opts.itag))}` : '');

    // Browsers without File System Access API (Firefox / Safari): hand off directly to native
    // browser streaming downloader so multi-GB videos NEVER sit in JS RAM!
    if (!useDirectFs || !this.dirHandle) {
      const a = document.createElement('a');
      a.href = baseUrl;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.flashStatus(
        `Started streaming video "${track.title}" (${reqQuality === 'auto' ? 'Auto' : reqQuality}) to PC Downloads`,
      );
      return null;
    }

    const abortController = new AbortController();
    this.inFlightAborts.set(jobId, abortController);
    this.updateJob(jobId, {
      jobId,
      trackKey,
      mediaKind: 'video',
      title: track.title,
      artist: track.artist,
      thumbnail: track.thumbnail,
      status: 'probing',
      progress: 0.03,
      writtenBytes: 0,
      totalBytes: 0,
      qualityLabel: reqQuality === 'auto' ? 'Video · Auto' : `Video · ${reqQuality}`,
    });

    let createdFileName: string | null = null;
    let writable: FsWritableStream | null = null;

    try {
      let writtenBytes = 0;
      let totalBytes = 0;
      let supportsResume = false;
      let actualQuality: string = reqQuality === 'auto' ? '720p' : reqQuality;
      let codecLabel = 'H.264 + AAC';
      let delivery = 'rust-video';
      let resolvedVideoId = track.videoId;
      let fps = 30;
      let fallbackNotice: string | null = null;

      let lastUiUpdate = Date.now();
      let lastUiBytes = 0;
      let emaSpeed = 0;
      const MAX_RESUMES = 8;

      for (let attempt = 0; attempt <= MAX_RESUMES; attempt++) {
        if (abortController.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const headers: Record<string, string> = {};
        if (writtenBytes > 0 && supportsResume) {
          headers['Range'] = `bytes=${writtenBytes}-`;
        }

        let resp: Response;
        try {
          resp = await fetch(baseUrl, {signal: abortController.signal, headers});
        } catch (netErr) {
          if (abortController.signal.aborted) throw netErr;
          if (supportsResume && writtenBytes > 0 && attempt < MAX_RESUMES) {
            await this.waitForReconnect(
              jobId,
              trackKey,
              track,
              actualQuality,
              writtenBytes,
              totalBytes,
              attempt + 1,
              abortController.signal,
            );
            continue;
          }
          throw netErr;
        }

        if (!resp.ok && resp.status !== 206) {
          if (supportsResume && writtenBytes > 0 && resp.status >= 500 && attempt < MAX_RESUMES) {
            await this.waitForReconnect(
              jobId,
              trackKey,
              track,
              actualQuality,
              writtenBytes,
              totalBytes,
              attempt + 1,
              abortController.signal,
            );
            continue;
          }
          let errText = 'Video download stream unavailable right now.';
          try {
            const j = (await resp.json()) as {error?: string};
            if (j?.error) errText = j.error;
          } catch {
            // Ignore
          }
          throw new Error(errText);
        }
        if (!resp.body) {
          throw new Error('Empty video stream received.');
        }

        // First response: inspect server metadata headers & open disk writable stream directly!
        if (!writable) {
          actualQuality = resp.headers.get('X-A7-Video-Quality') || actualQuality;
          codecLabel = resp.headers.get('X-A7-Video-Codec') || codecLabel;
          delivery = resp.headers.get('X-A7-Delivery') || delivery;
          resolvedVideoId = resp.headers.get('X-A7-Resolved-VideoId') || track.videoId;
          fps = Number.parseInt(resp.headers.get('X-A7-Video-Fps') ?? '30', 10) || 30;
          fallbackNotice = resp.headers.get('X-A7-Fallback-Reason');

          const clHeader = Number.parseInt(resp.headers.get('Content-Length') ?? '0', 10) || 0;
          const estHeader = Number.parseInt(resp.headers.get('X-A7-Estimated-Bytes') ?? '0', 10) || 0;
          totalBytes = clHeader || estHeader;
          supportsResume =
            clHeader > 0 && (resp.headers.get('Accept-Ranges') ?? '').toLowerCase().includes('bytes');

          const fileName = this.buildCleanFileName(track.artist, `${track.title} [${actualQuality}]`, 'mp4');
          createdFileName = fileName;
          const fileHandle = await this.dirHandle.getFileHandle(fileName, {create: true});
          writable = await fileHandle.createWritable();

          this.updateJob(jobId, {
            jobId,
            trackKey,
            mediaKind: 'video',
            title: track.title,
            artist: track.artist,
            thumbnail: track.thumbnail,
            status: 'downloading',
            progress: 0.05,
            writtenBytes: 0,
            totalBytes,
            bitrateLabel: `${actualQuality} Video`,
            qualityLabel: actualQuality,
          });
        } else if (writtenBytes > 0 && resp.status !== 206) {
          // Server ignored Range header; fail cleanly instead of duplicating bytes into file
          throw new Error('Connection dropped and upstream did not support byte-resume.');
        }

        // Stream directly into local PC SSD/HDD chunk-by-chunk (O(1) memory even for 4 GB 4K videos!)
        const reader = resp.body.getReader();
        let streamError: unknown = null;

        try {
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              await writable.write(value);
              writtenBytes += value.byteLength;

              const now = Date.now();
              const dt = now - lastUiUpdate;
              if (dt >= 120) {
                const instBps = ((writtenBytes - lastUiBytes) * 1000) / Math.max(1, dt);
                emaSpeed = emaSpeed === 0 ? instBps : emaSpeed * 0.72 + instBps * 0.28;
                lastUiUpdate = now;
                lastUiBytes = writtenBytes;
                const pct =
                  totalBytes > 0
                    ? Math.min(0.99, Math.max(0.05, writtenBytes / totalBytes))
                    : Math.min(0.95, 0.08 + writtenBytes / (60 * 1024 * 1024));
                this.updateJob(jobId, {
                  jobId,
                  trackKey,
                  mediaKind: 'video',
                  title: track.title,
                  artist: track.artist,
                  thumbnail: track.thumbnail,
                  status: 'downloading',
                  progress: pct,
                  writtenBytes,
                  totalBytes,
                  bitrateLabel: `${actualQuality} Video`,
                  qualityLabel: actualQuality,
                  speedBps: emaSpeed,
                  speedLabel: this.formatSpeed(emaSpeed),
                  etaLabel: this.formatEta(Math.max(0, totalBytes - writtenBytes), emaSpeed),
                });
              }
            }
          }
        } catch (readErr) {
          streamError = readErr;
        }

        if (!streamError) {
          // Verify complete file when Content-Length was known; otherwise stream ended cleanly!
          if (totalBytes > 0 && supportsResume && writtenBytes + 4096 < totalBytes && attempt < MAX_RESUMES) {
            await this.waitForReconnect(
              jobId,
              trackKey,
              track,
              actualQuality,
              writtenBytes,
              totalBytes,
              attempt + 1,
              abortController.signal,
            );
            continue;
          }
          break;
        }

        if (abortController.signal.aborted) {
          throw streamError;
        }
        if (supportsResume && writtenBytes > 0 && attempt < MAX_RESUMES) {
          await this.waitForReconnect(
            jobId,
            trackKey,
            track,
            actualQuality,
            writtenBytes,
            totalBytes,
            attempt + 1,
            abortController.signal,
          );
          continue;
        }
        throw streamError;
      }

      if (writtenBytes < 50_000 || !writable || !createdFileName) {
        throw new Error('Downloaded video file was incomplete. Please try again.');
      }

      await writable.close();
      writable = null;

      const record: LocalDownloadedTrack = {
        id: `vid-${track.id}`,
        videoId: track.videoId,
        resolvedVideoId,
        mediaKind: 'video',
        resolutionLabel: actualQuality,
        fps,
        title: track.title,
        artist: track.artist,
        channelId: track.channelId,
        album: track.album,
        thumbnail: upgradeArtworkToHd(track.thumbnail, 1200) || track.thumbnail,
        durationSec: track.durationSec || 210,
        durationLabel: track.durationLabel || '',
        fileName: createdFileName,
        ext: 'mp4',
        mimeType: 'video/mp4',
        codecLabel,
        bitrateLabel: `${actualQuality} Video`,
        source: delivery,
        fileSizeBytes: writtenBytes,
        fileSizeLabel: this.formatBytes(writtenBytes),
        downloadedAt: Date.now(),
        folderName: this.folderName() ?? 'Downloads',
        explicit: track.explicit,
        isSquareArt: false,
        palette: track.palette,
      };

      await this.upsertDownloadedRecord(record, true);
      this.clearJob(jobId);

      const note = fallbackNotice
        ? `Saved "${track.title}" (${actualQuality} Video) to ${record.folderName}`
        : `Saved "${track.title}" (${actualQuality} Video) to ${record.folderName}`;
      this.flashStatus(note);
      return record;
    } catch (err) {
      await this.cleanupPartialFile(writable, createdFileName);
      this.handleJobError(jobId, track.title, 'Video', err);
      return null;
    } finally {
      this.inFlightAborts.delete(jobId);
    }
  }

  private async waitForReconnect(
    jobId: string,
    trackKey: string,
    track: Track,
    quality: string,
    writtenBytes: number,
    totalBytes: number,
    retryNum: number,
    signal: AbortSignal,
    mediaKind: 'audio' | 'video' = 'video',
  ): Promise<void> {
    this.updateJob(jobId, {
      jobId,
      trackKey,
      mediaKind,
      title: track.title,
      artist: track.artist,
      thumbnail: track.thumbnail,
      status: 'reconnecting',
      progress: totalBytes > 0 ? Math.min(0.99, writtenBytes / totalBytes) : 0.5,
      writtenBytes,
      totalBytes,
      bitrateLabel: mediaKind === 'video' ? `${quality} Video` : 'Studio Audio',
      qualityLabel: `Reconnecting (${retryNum})...`,
      retryCount: retryNum,
    });
    const delayMs = Math.min(6000, 900 * Math.pow(1.6, retryNum - 1));
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = window.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      signal.addEventListener('abort', onAbort, {once: true});
    });
  }

  cancelDownload(track: Pick<Track, 'id' | 'videoId'>, jobId?: string): void {
    if (jobId) {
      const ac = this.inFlightAborts.get(jobId);
      if (ac) ac.abort();
      return;
    }
    const key = this.getTrackKey(track);
    for (const candidate of [`video:${key}`, `audio:${key}`, `video:${track.videoId}`, `audio:${track.videoId}`]) {
      const ac = this.inFlightAborts.get(candidate);
      if (ac) ac.abort();
    }
  }

  async removeDownload(item: LocalDownloadedTrack): Promise<void> {
    const cacheKey = item.relativePath || item.fileName;
    this.revokeObjectUrl(cacheKey);
    this.revokeObjectUrl(item.fileName);
    this.revokeObjectUrl(item.id);

    if (this.dirHandle && this.folderPermission() === 'granted') {
      try {
        await this.removeFileAtRelativePath(cacheKey);
      } catch {
        // File may already have been moved or deleted by user in Explorer
      }
    }
    if (item.hasOfflineBlob) {
      await this.deleteOfflineBlob(cacheKey);
    }

    const nextList = this.downloadedTracks().filter(
      (x) => (x.relativePath || x.fileName) !== cacheKey && x.id !== item.id,
    );
    this.downloadedTracks.set(nextList);

    if (this.dirHandle && this.folderPermission() === 'granted') {
      await this.writeManifestToFolder(nextList);
    } else {
      this.saveFallbackList(nextList);
    }
    this.flashStatus(`Removed "${item.title}" from downloads`);
  }

  // ─── Smart Link Subfolder & Offline Blob Storage Helpers ───────────

  hasGrantedFolder(): boolean {
    return Boolean(this.dirHandle && this.folderPermission() === 'granted');
  }

  getActiveFolderName(): string {
    return this.dirHandle?.name || this.folderName() || 'Web Offline Library';
  }

  private getOrCreateSubfolderHandle(safeSegments: string[]): Promise<FsDirectoryHandle> {
    if (!this.dirHandle) {
      return Promise.reject(new Error('No directory handle'));
    }
    if (safeSegments.length === 0) {
      return Promise.resolve(this.dirHandle);
    }
    const pathKey = safeSegments.join('/');
    const cached = this.subfolderCache.get(pathKey);
    if (cached) return cached;

    const rootDir = this.dirHandle;
    const pending = (async (): Promise<FsDirectoryHandle> => {
      const parentDir =
        safeSegments.length > 1
          ? await this.getOrCreateSubfolderHandle(safeSegments.slice(0, -1))
          : rootDir;
      return parentDir.getDirectoryHandle(safeSegments[safeSegments.length - 1], {create: true});
    })();

    this.subfolderCache.set(pathKey, pending);
    pending.catch(() => {
      if (this.subfolderCache.get(pathKey) === pending) {
        this.subfolderCache.delete(pathKey);
      }
    });
    return pending;
  }

  async createSubfolderWritable(
    subfolderSegments: string[],
    fileName: string,
  ): Promise<{writable: FsWritableStream; relativePath: string} | null> {
    if (!this.dirHandle || this.folderPermission() !== 'granted') return null;
    try {
      const safeSegments = subfolderSegments
        .map((s) => this.sanitizePathSegment(s, 70))
        .filter((s) => s.length > 0 && s !== '.' && s !== '..');
      const safeFile = this.sanitizePathSegment(fileName, 120) || 'A7 Music Media.m4a';

      const targetDir = await this.getOrCreateSubfolderHandle(safeSegments);
      const fh = await targetDir.getFileHandle(safeFile, {create: true});
      const writable = await fh.createWritable();
      const relativePath = safeSegments.length > 0 ? `${safeSegments.join('/')}/${safeFile}` : safeFile;
      return {writable, relativePath};
    } catch {
      return null;
    }
  }

  async removeFileAtRelativePath(relativePath: string): Promise<void> {
    if (!this.dirHandle || this.folderPermission() !== 'granted') return;
    const parts = relativePath.split('/').filter(Boolean);
    if (parts.length === 0) return;
    let targetDir = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      targetDir = await targetDir.getDirectoryHandle(parts[i]);
    }
    await targetDir.removeEntry(parts[parts.length - 1]);
  }

  async saveOfflineBlob(key: string, blob: Blob): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId)) return false;
    try {
      const db = await this.openIdb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_BLOBS, 'readwrite');
        tx.objectStore(IDB_STORE_BLOBS).put(blob, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  private async readOfflineBlob(key: string): Promise<Blob | null> {
    if (!isPlatformBrowser(this.platformId)) return null;
    try {
      const db = await this.openIdb();
      const blob = await new Promise<Blob | null>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_BLOBS, 'readonly');
        const req = tx.objectStore(IDB_STORE_BLOBS).get(key);
        req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return blob;
    } catch {
      return null;
    }
  }

  private async deleteOfflineBlob(key: string): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      const db = await this.openIdb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_BLOBS, 'readwrite');
        tx.objectStore(IDB_STORE_BLOBS).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore
    }
  }

  async registerExternalDownload(record: LocalDownloadedTrack): Promise<void> {
    const useDirectFs = this.hasGrantedFolder() && !record.hasOfflineBlob;
    await this.upsertDownloadedRecord(record, useDirectFs);
    if (!useDirectFs) {
      this.saveFallbackList(this.downloadedTracks());
    }
  }

  triggerExternalBrowserDownload(blob: Blob, fileName: string): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = this.sanitizePathSegment(fileName, 120) || 'A7 Music Media';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(dlUrl), 15_000);
  }

  notifyUser(message: string): void {
    this.flashStatus(message);
  }

  // ─── Offline Local Disk Playback (Music + Video) ───────────────────

  async getLocalPlaybackUrl(track: Track): Promise<LocalPlaybackSource | null> {
    if (!isPlatformBrowser(this.platformId)) return null;
    const record = this.getDownloadedRecord(track, 'audio');
    if (!record) return null;
    return this.getLocalMediaUrlForRecord(record);
  }

  async getLocalMediaUrlForRecord(record: LocalDownloadedTrack): Promise<LocalPlaybackSource | null> {
    if (!isPlatformBrowser(this.platformId)) return null;

    const cacheKey = record.relativePath || record.fileName;
    const cachedUrl = this.objectUrlCache.get(cacheKey);
    if (cachedUrl) {
      return {
        objectUrl: cachedUrl,
        codecLabel: record.codecLabel,
        bitrateLabel: record.bitrateLabel,
        ext: record.ext,
        fileSizeBytes: record.fileSizeBytes,
        mediaKind: record.mediaKind ?? 'audio',
      };
    }

    if (this.dirHandle && this.folderPermission() === 'granted') {
      try {
        const fh = await this.getFileHandleByRelativePath(cacheKey);
        const file = await fh.getFile();
        if (file.size >= 4096) {
          const objUrl = URL.createObjectURL(file);
          this.rememberObjectUrl(cacheKey, objUrl);
          return {
            objectUrl: objUrl,
            codecLabel: record.codecLabel,
            bitrateLabel: record.bitrateLabel,
            ext: record.ext,
            fileSizeBytes: file.size,
            mediaKind: record.mediaKind ?? 'audio',
          };
        }
      } catch {
        // Fall through to IndexedDB offline blob cache if available
      }
    }

    const blob = await this.readOfflineBlob(cacheKey);
    if (blob && blob.size >= 4096) {
      const objUrl = URL.createObjectURL(blob);
      this.rememberObjectUrl(cacheKey, objUrl);
      return {
        objectUrl: objUrl,
        codecLabel: record.codecLabel,
        bitrateLabel: record.bitrateLabel,
        ext: record.ext,
        fileSizeBytes: blob.size,
        mediaKind: record.mediaKind ?? 'audio',
      };
    }

    return null;
  }

  /**
   * Immediately revokes a previously allocated Blob URL (e.g. when switching tracks or closing
   * an offline video) so browser memory stays flat over multi-hour playback sessions.
   */
  revokePlaybackObjectUrl(url: string | null | undefined): void {
    if (!url || !isPlatformBrowser(this.platformId)) return;
    if (!url.startsWith('blob:')) return;
    for (const [key, value] of this.objectUrlCache.entries()) {
      if (value === url) {
        this.objectUrlCache.delete(key);
        break;
      }
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked URL
    }
  }

  private rememberObjectUrl(cacheKey: string, objUrl: string): void {
    // Keep at most 4 live object URLs in memory at once
    if (this.objectUrlCache.size >= 4) {
      const oldestKey = this.objectUrlCache.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== cacheKey) {
        this.revokeObjectUrl(oldestKey);
      }
    }
    this.objectUrlCache.set(cacheKey, objUrl);
  }

  private async getFileHandleByRelativePath(relativePath: string): Promise<FsFileHandle> {
    if (!this.dirHandle) {
      throw new Error('No folder handle');
    }
    const parts = relativePath.split('/').filter(Boolean);
    let targetDir = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      targetDir = await targetDir.getDirectoryHandle(parts[i]);
    }
    return targetDir.getFileHandle(parts[parts.length - 1]);
  }

  toPlayableTrack(item: LocalDownloadedTrack): Track {
    return {
      id: item.id.replace(/^vid-/, ''),
      videoId: item.resolvedVideoId || item.videoId,
      title: item.title,
      artist: item.artist,
      channelId: item.channelId,
      album: item.album,
      thumbnail: item.thumbnail,
      durationSec: item.durationSec || 210,
      durationLabel: item.durationLabel || this.formatDurationSec(item.durationSec || 0),
      category: item.mediaKind === 'video' ? 'video' : 'downloads',
      isOfficial: true,
      explicit: item.explicit,
      artworkSource: 'studio',
      isSquareArt: item.isSquareArt ?? item.mediaKind !== 'video',
      palette: item.palette,
    };
  }

  // ─── Folder Manifest & Disk Verification ───────────────────────────

  async refreshFolder(): Promise<void> {
    if (this.folderPermission() === 'prompt') {
      await this.requestFolderPermission();
      return;
    }
    if (this.folderPermission() === 'granted' && this.dirHandle) {
      await this.syncManifestFromFolder();
    }
  }

  private async upsertDownloadedRecord(
    record: LocalDownloadedTrack,
    useDirectFs: boolean,
  ): Promise<void> {
    const kind = record.mediaKind ?? 'audio';
    const nextList = [
      record,
      ...this.downloadedTracks().filter((item) => {
        if (item.fileName === record.fileName) return false;
        const itemKind = item.mediaKind ?? 'audio';
        if (itemKind !== kind) return true;
        return item.id !== record.id && item.videoId !== record.videoId;
      }),
    ];
    this.downloadedTracks.set(nextList);

    if (useDirectFs && this.dirHandle) {
      await this.writeManifestToFolder(nextList);
    } else {
      this.saveFallbackList(nextList);
    }
  }

  private async cleanupPartialFile(
    writable: FsWritableStream | null,
    createdFileName: string | null,
  ): Promise<void> {
    if (writable) {
      try {
        if (writable.abort) await writable.abort();
        else await writable.close();
      } catch {
        // Ignore
      }
    }
    if (createdFileName && this.dirHandle) {
      try {
        await this.dirHandle.removeEntry(createdFileName);
      } catch {
        // Ignore
      }
    }
  }

  private handleJobError(jobId: string, title: string, kindLabel: string, err: unknown): void {
    const isAbort = (err as {name?: string})?.name === 'AbortError';
    this.clearJob(jobId);
    if (isAbort) {
      this.flashStatus(`Cancelled ${kindLabel.toLowerCase()} download for "${title}"`);
    } else {
      const msg = err instanceof Error ? err.message : `${kindLabel} download failed.`;
      this.flashStatus(msg);
    }
  }

  private triggerBrowserBlobDownload(bytes: Uint8Array, mimeType: string, fileName: string): void {
    const blob = new Blob([bytes.buffer as ArrayBuffer], {type: mimeType});
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(dlUrl), 15_000);
  }

  private async hydrateSavedFolder(): Promise<void> {
    if (!this.fsApiSupported()) {
      this.loadFallbackList();
      return;
    }
    try {
      const saved = await this.readHandleFromIdb();
      if (!saved) {
        this.loadFallbackList();
        return;
      }
      this.dirHandle = saved;
      this.folderName.set(saved.name);

      const perm = saved.queryPermission
        ? await saved.queryPermission({mode: 'readwrite'})
        : 'prompt';
      if (perm === 'granted') {
        this.folderPermission.set('granted');
        await this.syncManifestFromFolder();
      } else {
        this.folderPermission.set('prompt');
        this.loadFallbackList();
      }
    } catch {
      this.loadFallbackList();
    }
  }

  private async scanDirectoryRecursive(
    dir: FsDirectoryHandle,
    prefix: string,
    out: Map<string, number>,
    depth: number,
  ): Promise<void> {
    if (depth > 3 || typeof dir.values !== 'function') return;
    for await (const entry of dir.values()) {
      if (entry.kind === 'file') {
        if (entry.name === MANIFEST_FILENAME) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        try {
          const f = await entry.getFile();
          out.set(rel, f.size);
        } catch {
          out.set(rel, 0);
        }
      } else if (entry.kind === 'directory' && depth < 3) {
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        await this.scanDirectoryRecursive(entry, nextPrefix, out, depth + 1);
      }
    }
  }

  private async syncManifestFromFolder(): Promise<void> {
    if (!this.dirHandle) return;
    this.loadingFolder.set(true);
    try {
      let manifestItems: LocalDownloadedTrack[] = [];
      try {
        const mfHandle = await this.dirHandle.getFileHandle(MANIFEST_FILENAME);
        const file = await mfHandle.getFile();
        const text = await file.text();
        const parsed = JSON.parse(text) as {tracks?: LocalDownloadedTrack[]};
        if (Array.isArray(parsed?.tracks)) {
          manifestItems = parsed.tracks;
        }
      } catch {
        // Fresh folder without manifest yet
      }

      const existingFiles = new Map<string, number>();
      await this.scanDirectoryRecursive(this.dirHandle, '', existingFiles, 0);

      const verified = manifestItems
        .filter((item) => {
          if (item.hasOfflineBlob) return true;
          if (existingFiles.size === 0) return true;
          const relKey = item.relativePath || item.fileName;
          return existingFiles.has(relKey) || existingFiles.has(item.fileName);
        })
        .map((item) => {
          const relKey = item.relativePath || item.fileName;
          const diskSize =
            existingFiles.get(relKey) ?? existingFiles.get(item.fileName) ?? item.fileSizeBytes;
          return {
            ...item,
            mediaKind: item.mediaKind ?? (item.fileName.includes('p].mp4') ? 'video' : 'audio'),
            folderName: this.dirHandle?.name ?? item.folderName,
            fileSizeBytes: diskSize || item.fileSizeBytes,
            fileSizeLabel: this.formatBytes(diskSize || item.fileSizeBytes),
          };
        });

      verified.sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0));
      this.downloadedTracks.set(verified);

      if (verified.length !== manifestItems.length) {
        await this.writeManifestToFolder(verified);
      }
    } finally {
      this.loadingFolder.set(false);
    }
  }

  private writeManifestToFolder(tracks: LocalDownloadedTrack[]): Promise<void> {
    if (!this.dirHandle) return Promise.resolve();
    const run = async (): Promise<void> => {
      if (!this.dirHandle) return;
      try {
        const latestTracks = this.downloadedTracks().length >= tracks.length ? this.downloadedTracks() : tracks;
        const fh = await this.dirHandle.getFileHandle(MANIFEST_FILENAME, {create: true});
        const writable = await fh.createWritable();
        await writable.write(
          JSON.stringify(
            {
              schemaVersion: '2.1',
              updatedAt: Date.now(),
              folderName: this.dirHandle.name,
              tracks: latestTracks,
            },
            null,
            2,
          ),
        );
        await writable.close();
      } catch {
        // Non-fatal
      }
    };
    this.manifestWriteQueue = this.manifestWriteQueue.then(run, run);
    return this.manifestWriteQueue;
  }

  // ─── IndexedDB Handle & Offline Blob Persistence ───────────────────

  private openIdb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_HANDLES)) {
          db.createObjectStore(IDB_STORE_HANDLES);
        }
        if (!db.objectStoreNames.contains(IDB_STORE_BLOBS)) {
          db.createObjectStore(IDB_STORE_BLOBS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private async saveHandleToIdb(handle: FsDirectoryHandle): Promise<void> {
    try {
      const db = await this.openIdb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_HANDLES, 'readwrite');
        tx.objectStore(IDB_STORE_HANDLES).put(handle, IDB_KEY_DIR);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore
    }
  }

  private async readHandleFromIdb(): Promise<FsDirectoryHandle | null> {
    try {
      const db = await this.openIdb();
      const result = await new Promise<FsDirectoryHandle | null>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_HANDLES, 'readonly');
        const req = tx.objectStore(IDB_STORE_HANDLES).get(IDB_KEY_DIR);
        req.onsuccess = () => resolve((req.result as FsDirectoryHandle | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return result;
    } catch {
      return null;
    }
  }

  private async deleteHandleFromIdb(): Promise<void> {
    try {
      const db = await this.openIdb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_HANDLES, 'readwrite');
        tx.objectStore(IDB_STORE_HANDLES).delete(IDB_KEY_DIR);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────

  private updateJob(key: string, job: DownloadJobProgress): void {
    this.activeDownloads.update((curr) => ({...curr, [key]: job}));
  }

  private clearJob(key: string): void {
    this.activeDownloads.update((curr) => {
      const next = {...curr};
      delete next[key];
      return next;
    });
  }

  private flashStatus(message: string): void {
    this.statusMessage.set(message);
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
    }
    this.noticeTimer = window.setTimeout(() => {
      this.statusMessage.set(null);
      this.noticeTimer = null;
    }, 4200);
  }

  private revokeObjectUrl(key: string): void {
    const url = this.objectUrlCache.get(key);
    if (url) {
      URL.revokeObjectURL(url);
      this.objectUrlCache.delete(key);
    }
  }

  private revokeAllObjectUrls(): void {
    for (const url of this.objectUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.objectUrlCache.clear();
  }

  private stripControlChars(input: string): string {
    let out = '';
    for (let i = 0; i < input.length; i++) {
      const code = input.charCodeAt(i);
      out += code < 32 || code === 127 ? ' ' : input[i];
    }
    return out;
  }

  private sanitizePathSegment(raw: string, maxLen = 110): string {
    return this.stripControlChars(raw || '')
      .replace(/[<>:"/\\|?*]/g, ' ')
      .replace(/\.\.+/g, '.')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .slice(0, maxLen)
      .trim();
  }

  private buildCleanFileName(artist: string, title: string, ext: string): string {
    const base =
      artist && !title.toLowerCase().includes(artist.toLowerCase())
        ? `${artist} - ${title}`
        : title || 'A7 Music Track';
    const sanitized = this.sanitizePathSegment(base, 110);
    return `${sanitized || 'A7 Music Track'}.${ext}`;
  }

  formatBytes(bytes: number): string {
    if (!bytes || bytes <= 0) return '0.0 MB';
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(0)} KB`;
    }
    if (bytes >= 1024 * 1024 * 1024) {
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  formatSpeed(bps: number): string {
    if (!bps || bps <= 0) return '';
    if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
    return `${Math.round(bps / 1024)} KB/s`;
  }

  formatEta(remainingBytes: number, bps: number): string {
    if (remainingBytes <= 0 || bps < 4096) return '';
    const sec = Math.ceil(remainingBytes / bps);
    if (sec < 60) return `${sec}s left`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return `${m}m ${s}s left`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m left`;
  }

  private formatDurationSec(sec: number): string {
    if (!sec || sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  private persistLocal(key: string, val: string): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem(key, val);
    } catch {
      // Ignore
    }
  }

  private restorePreferences(): void {
    try {
      this.preferredFormat.set('m4a');
      const mode = localStorage.getItem(STORAGE_MODE_KEY);
      if (mode === 'audio') {
        this.preferredMode.set('audio');
      } else if (mode === 'video' || mode === 'both') {
        this.preferredMode.set('video');
      }
      const vq = localStorage.getItem(STORAGE_VIDEO_QUALITY_KEY);
      if (
        vq === 'auto' ||
        vq === '2160p' ||
        vq === '1440p' ||
        vq === '1080p' ||
        vq === '720p' ||
        vq === '480p' ||
        vq === '360p' ||
        vq === '240p'
      ) {
        this.preferredVideoQuality.set(vq);
      }
      const dir = localStorage.getItem(STORAGE_DIRECT_KEY);
      if (dir === '1') this.directDownload.set(true);
    } catch {
      // Ignore
    }
  }

  private loadFallbackList(): void {
    try {
      const raw = localStorage.getItem(STORAGE_FALLBACK_LIST_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as LocalDownloadedTrack[];
        if (Array.isArray(parsed)) this.downloadedTracks.set(parsed);
      }
    } catch {
      // Ignore
    }
  }

  private saveFallbackList(list: LocalDownloadedTrack[]): void {
    try {
      localStorage.setItem(STORAGE_FALLBACK_LIST_KEY, JSON.stringify(list.slice(0, 200)));
    } catch {
      // Ignore
    }
  }
}

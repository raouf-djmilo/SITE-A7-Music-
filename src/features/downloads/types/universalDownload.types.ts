export type SupportedPlatform =
  | 'youtube'
  | 'youtube_music'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'twitter_x'
  | 'pinterest'
  | 'snapchat'
  | 'threads'
  | 'soundcloud'
  | 'telegram'
  | 'discord'
  | 'spotify'
  | 'apple_music'
  | 'deezer'
  | 'unknown';

export type DownloadDestination =
  | 'pc_folder'
  | 'browser_download'
  | 'web_offline_library';

export type MediaManifestKind = 'music_only' | 'video_with_audio' | 'collection';

export type DownloadOriginKind = 'app' | 'imported';

export interface UpstreamRequestHeaders {
  userAgent: string;
  referer?: string;
  origin?: string;
  accept?: string;
}

export interface VideoVariant {
  id: string;
  itag?: number;
  qualityLabel: string;
  resolution: '4K' | '2K' | '1080p' | '720p' | '480p' | '360p' | 'SD';
  width: number;
  height: number;
  fps: number;
  container: 'mp4' | 'webm';
  codec: string;
  bitrateKbps: number;
  estimatedBytes: number;
  hasAudio: boolean;
  requiresMux: boolean;
  url: string;
  audioUrl?: string;
  audioContentLength?: number;
  videoContentLength?: number;
  headers: UpstreamRequestHeaders;
  audioHeaders?: UpstreamRequestHeaders;
  streamToken?: string;
  isH264?: boolean;
  inlinePlayable?: boolean;
  recommended: boolean;
}

export interface AudioMasterVariant {
  id: string;
  itag?: number;
  ext: 'm4a' | 'mp3' | 'webm';
  mimeType: string;
  codec: string;
  bitrateKbps: number;
  bitrateLabel: string;
  sampleRateHz: number;
  estimatedBytes: number;
  url: string;
  headers: UpstreamRequestHeaders;
  streamToken?: string;
  source: string;
  requiresDemux?: boolean;
  isHls?: boolean;
  recommended: boolean;
}

export interface MediaManifest {
  kind: 'music_only' | 'video_with_audio';
  platform: SupportedPlatform;
  platformLabel: string;
  sourceUrl: string;
  normalizedUrl: string;
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  durationLabel: string;
  thumbnail: string;
  isSquareArt: boolean;
  explicit?: boolean;
  videoVariants: VideoVariant[];
  inlineVideo?: VideoVariant | null;
  hlsPlaylistUrl?: string;
  hlsHeaders?: UpstreamRequestHeaders;
  hlsStreamToken?: string;
  audioMaster: AudioMasterVariant | null;
  defaultAudioOnly: boolean;
  matchedVideoId?: string;
  matchTier?: 'odesli' | 'innertube_art' | 'soundcloud' | 'mirror' | 'direct';
  matchConfidence?: number;
  resolvedAt: number;
}

export interface CollectionTrackItem {
  index: number;
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  durationLabel: string;
  thumbnail: string;
  sourceUrl: string;
  isrc?: string;
  explicit?: boolean;
  platform: SupportedPlatform;
}

export interface CollectionManifest {
  kind: 'collection';
  collectionType: 'album' | 'playlist';
  platform: SupportedPlatform;
  platformLabel: string;
  sourceUrl: string;
  normalizedUrl: string;
  id: string;
  title: string;
  subtitle: string;
  creator: string;
  thumbnail: string;
  trackCount: number;
  tracks: CollectionTrackItem[];
  resolvedAt: number;
}

export type UniversalResolveResponse = MediaManifest | CollectionManifest;

export interface PlatformDetectionResult {
  platform: SupportedPlatform;
  platformLabel: string;
  isMusicOnly: boolean;
  isCollectionLikely: boolean;
  isShortLink: boolean;
  rawUrl: string;
  normalizedUrl: string;
}

export interface ResolveRequestPayload {
  url: string;
  mode?: 'auto' | 'audio' | 'video';
  preferredQuality?: string;
  codecPreference?: 'h264';
  hintTitle?: string;
  hintArtist?: string;
  hintAlbum?: string;
  hintDurationSec?: number;
  hintThumbnail?: string;
}

export interface SignedStreamGrant {
  url: string;
  audioUrl?: string;
  mode: 'passthrough' | 'mux' | 'demux_m4a' | 'hls_audio' | 'hls_video';
  headers: UpstreamRequestHeaders;
  audioHeaders?: UpstreamRequestHeaders;
  mimeType: string;
  ext: 'mp4' | 'm4a' | 'mp3' | 'webm' | 'm3u8';
  fileName: string;
  videoContentLength?: number;
  audioContentLength?: number;
  qualityLabel?: string;
  codecLabel?: string;
  /** SHA-256 fingerprint binding this stream token to caller IP + User-Agent */
  fp?: string;
  exp: number;
}

export interface QueuedCollectionTrackJob {
  jobId: string;
  batchId: string;
  collectionTitle: string;
  collectionType: 'album' | 'playlist';
  playlistId?: string;
  subfolderPath: string;
  track: CollectionTrackItem;
  status: 'queued' | 'probing' | 'downloading' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  error?: string;
  attempts: number;
  addedAt: number;
  completedAt?: number;
}

export interface ActiveWorkerProgress {
  jobId: string;
  trackIndex: number;
  title: string;
  artist: string;
  thumbnail: string;
  status: 'probing' | 'downloading' | 'tagging' | 'saving';
  progress: number;
  writtenBytes: number;
  totalBytes: number;
}

export interface CollectionBatchSummary {
  batchId: string;
  title: string;
  collectionType: 'album' | 'playlist';
  thumbnail: string;
  totalCount: number;
  completedCount: number;
  failedCount: number;
  activeTrackTitle: string;
  activeProgress: number;
  activeCount?: number;
  preResolvedCount?: number;
  concurrency?: number;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
}

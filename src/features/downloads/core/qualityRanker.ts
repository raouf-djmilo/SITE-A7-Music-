import type {
  AudioMasterVariant,
  UpstreamRequestHeaders,
  VideoVariant,
} from '../types/universalDownload.types';

export interface RawStreamCandidate {
  id?: string;
  itag?: number;
  url: string;
  mimeType: string;
  codecs?: string;
  width?: number;
  height?: number;
  fps?: number;
  bitrateBps?: number;
  sampleRateHz?: number;
  contentLength?: number;
  hasVideo?: boolean;
  hasAudio?: boolean;
  qualityLabel?: string;
  headers: UpstreamRequestHeaders;
  source: string;
}

const AUDIO_ONLY_CONTAINER_RE = /^audio\/(mp4|m4a|mpeg|webm|aac)/i;
const VIDEO_CONTAINER_RE = /^video\/(mp4|webm|quicktime)/i;
const VIDEO_RESOLUTION_MARKER_RE = /\b(144p|240p|360p|480p|720p|1080p|1440p|2160p|4k|2k)\b/i;

function heightToResolutionBucket(height: number): VideoVariant['resolution'] {
  if (height >= 2000) return '4K';
  if (height >= 1350) return '2K';
  if (height >= 1000) return '1080p';
  if (height >= 680) return '720p';
  if (height >= 450) return '480p';
  if (height >= 300) return '360p';
  return 'SD';
}

const KNOWN_PROGRESSIVE_H264_ITAGS = new Set([18, 22, 37, 59, 78]);
const KNOWN_ADAPTIVE_H264_ITAGS = new Set([133, 134, 135, 136, 137, 298, 299]);

export function isStrictH264Codec(mimeType: string, codecs?: string, itag?: number): boolean {
  const combined = `${mimeType} ${codecs ?? ''}`.toLowerCase();
  if (
    combined.includes('webm') ||
    combined.includes('vp9') ||
    combined.includes('vp09') ||
    combined.includes('vp8') ||
    combined.includes('av01') ||
    combined.includes('hvc1') ||
    combined.includes('hev1') ||
    combined.includes('hevc')
  ) {
    return false;
  }
  if (combined.includes('avc1') || combined.includes('h264')) return true;
  if (typeof itag === 'number' && (KNOWN_PROGRESSIVE_H264_ITAGS.has(itag) || KNOWN_ADAPTIVE_H264_ITAGS.has(itag))) {
    return true;
  }
  return false;
}

function classifyVideoCodec(mimeType: string, codecs?: string, itag?: number): {
  label: string;
  preferenceRank: number;
  container: 'mp4' | 'webm';
  isH264: boolean;
} {
  const combined = `${mimeType} ${codecs ?? ''}`.toLowerCase();
  if (isStrictH264Codec(mimeType, codecs, itag)) {
    return {label: 'H.264 MP4', preferenceRank: 40, container: 'mp4', isH264: true};
  }
  if (combined.includes('hvc1') || combined.includes('hev1') || combined.includes('hevc')) {
    return {label: 'HEVC MP4', preferenceRank: 34, container: 'mp4', isH264: false};
  }
  if (combined.includes('mp4') && !combined.includes('av01')) {
    return {label: 'MP4', preferenceRank: 30, container: 'mp4', isH264: false};
  }
  if (combined.includes('av01')) {
    return {label: 'AV1 MP4', preferenceRank: 18, container: 'mp4', isH264: false};
  }
  if (combined.includes('vp9') || combined.includes('vp09')) {
    return {label: 'VP9 WebM', preferenceRank: 12, container: 'webm', isH264: false};
  }
  return {
    label: combined.includes('webm') ? 'WebM' : 'MP4',
    preferenceRank: combined.includes('webm') ? 10 : 25,
    container: combined.includes('webm') ? 'webm' : 'mp4',
    isH264: false,
  };
}

export function isStrictAudioOnlyCandidate(c: RawStreamCandidate): boolean {
  if (!c.url) return false;
  if (c.hasVideo === true) return false;
  if ((c.width ?? 0) > 0 || (c.height ?? 0) > 0) return false;
  if (VIDEO_CONTAINER_RE.test(c.mimeType)) return false;
  if (c.qualityLabel && VIDEO_RESOLUTION_MARKER_RE.test(c.qualityLabel)) return false;
  return AUDIO_ONLY_CONTAINER_RE.test(c.mimeType) || c.hasAudio === true;
}

export function selectStrictAudioMaster(
  candidates: RawStreamCandidate[],
  allowDemuxFallback = false,
): AudioMasterVariant | null {
  const pureAudio = candidates.filter(isStrictAudioOnlyCandidate);

  if (pureAudio.length > 0) {
    const scored = pureAudio.map((c) => {
      const lower = `${c.mimeType} ${c.codecs ?? ''}`.toLowerCase();
      const isM4a = lower.includes('audio/mp4') || lower.includes('mp4a') || lower.includes('m4a');
      const isMp3 = lower.includes('audio/mpeg') || lower.includes('mp3');
      const bitrateKbps = Math.round((c.bitrateBps ?? 128_000) / 1000);
      const formatScore = isM4a ? 10_000 : isMp3 ? 4_000 : 1_500;
      const sampleBonus = (c.sampleRateHz ?? 44100) >= 48000 ? 150 : 0;
      return {
        candidate: c,
        isM4a,
        isMp3,
        bitrateKbps,
        score: formatScore + bitrateKbps * 10 + sampleBonus,
      };
    });

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    const ext: 'm4a' | 'mp3' | 'webm' = best.isM4a ? 'm4a' : best.isMp3 ? 'mp3' : 'webm';
    const mimeType =
      ext === 'm4a' ? 'audio/mp4' : ext === 'mp3' ? 'audio/mpeg' : 'audio/webm';
    const codec = ext === 'm4a' ? 'AAC-LC (M4A)' : ext === 'mp3' ? 'MP3' : 'Opus';
    const kbps = Math.max(64, best.bitrateKbps || 128);

    return {
      id: best.candidate.id || `audio-${ext}-${kbps}`,
      itag: best.candidate.itag,
      ext,
      mimeType,
      codec,
      bitrateKbps: kbps,
      bitrateLabel: `${kbps} kbps`,
      sampleRateHz: best.candidate.sampleRateHz || 44100,
      estimatedBytes: best.candidate.contentLength || 0,
      url: best.candidate.url,
      headers: best.candidate.headers,
      source: best.candidate.source,
      requiresDemux: false,
      recommended: true,
    };
  }

  if (allowDemuxFallback) {
    const mp4Muxed = candidates
      .filter((c) => c.url && c.hasAudio !== false && c.mimeType.toLowerCase().includes('mp4'))
      .sort((a, b) => (b.bitrateBps ?? 0) - (a.bitrateBps ?? 0))[0];

    if (mp4Muxed) {
      return {
        id: mp4Muxed.id ? `${mp4Muxed.id}-demux` : 'audio-demux-m4a',
        ext: 'm4a',
        mimeType: 'audio/mp4',
        codec: 'AAC-LC (M4A)',
        bitrateKbps: 128,
        bitrateLabel: 'Studio M4A',
        sampleRateHz: 44100,
        estimatedBytes: Math.round((mp4Muxed.contentLength ?? 0) * 0.18),
        url: mp4Muxed.url,
        headers: mp4Muxed.headers,
        source: mp4Muxed.source,
        requiresDemux: true,
        recommended: true,
      };
    }
  }

  return null;
}

export function rankVideoVariants(
  candidates: RawStreamCandidate[],
  bestAudioForMux: AudioMasterVariant | null,
): VideoVariant[] {
  const videoCandidates = candidates.filter((c) => {
    if (!c.url) return false;
    if (c.hasVideo === false) return false;
    return VIDEO_CONTAINER_RE.test(c.mimeType) || (c.height ?? 0) >= 240;
  });

  if (videoCandidates.length === 0) return [];

  const byResolution = new Map<string, {variant: VideoVariant; rankScore: number}>();

  for (const c of videoCandidates) {
    const height = c.height && c.height > 0 ? c.height : 720;
    const width = c.width && c.width > 0 ? c.width : Math.round((height * 16) / 9);
    const fps = c.fps && c.fps > 0 ? c.fps : 30;
    const resBucket = heightToResolutionBucket(height);
    const codecInfo = classifyVideoCodec(c.mimeType, c.codecs, c.itag);
    const hasAudio = c.hasAudio === true;
    const requiresMux = !hasAudio;

    if (requiresMux) {
      if (!bestAudioForMux || bestAudioForMux.ext !== 'm4a' || codecInfo.container !== 'mp4') {
        continue;
      }
    }

    const bitrateKbps = Math.round((c.bitrateBps ?? 0) / 1000);
    const qualityLabel =
      resBucket === '4K'
        ? `4K ${fps >= 50 ? '60fps' : '2160p'}`
        : resBucket === '2K'
          ? `2K ${fps >= 50 ? '60fps' : '1440p'}`
          : fps >= 50 && height >= 720
            ? `${resBucket}60`
            : resBucket;

    const audioBytes = requiresMux ? bestAudioForMux?.estimatedBytes ?? 0 : 0;
    const videoBytes = c.contentLength ?? 0;
    const totalBytes = videoBytes + audioBytes;
    const inlinePlayable = hasAudio && !requiresMux && codecInfo.container === 'mp4' && codecInfo.isH264;

    const variant: VideoVariant = {
      id: c.id || `vid-${resBucket}-${codecInfo.container}-${c.itag ?? bitrateKbps}`,
      itag: c.itag,
      qualityLabel,
      resolution: resBucket,
      width,
      height,
      fps,
      container: requiresMux ? 'mp4' : codecInfo.container,
      codec: codecInfo.label,
      bitrateKbps,
      estimatedBytes: totalBytes,
      hasAudio: true,
      requiresMux,
      url: c.url,
      audioUrl: requiresMux ? bestAudioForMux?.url : undefined,
      videoContentLength: videoBytes || undefined,
      audioContentLength: requiresMux ? audioBytes || undefined : undefined,
      headers: c.headers,
      audioHeaders: requiresMux ? bestAudioForMux?.headers : undefined,
      isH264: codecInfo.isH264,
      inlinePlayable,
      recommended: false,
    };

    const score =
      codecInfo.preferenceRank * 1000 +
      (inlinePlayable ? 1200 : hasAudio ? 500 : 0) +
      (fps >= 50 ? 250 : 0) +
      Math.min(bitrateKbps, 50_000) / 50;

    const existing = byResolution.get(resBucket);
    if (!existing || score > existing.rankScore) {
      byResolution.set(resBucket, {variant, rankScore: score});
    }
  }

  const order: VideoVariant['resolution'][] = ['4K', '2K', '1080p', '720p', '480p', '360p', 'SD'];
  const ranked = [...byResolution.values()]
    .map((x) => x.variant)
    .sort((a, b) => order.indexOf(a.resolution) - order.indexOf(b.resolution));

  const recommended =
    ranked.find((v) => v.resolution === '1080p') ??
    ranked.find((v) => v.resolution === '720p') ??
    ranked[0];
  if (recommended) recommended.recommended = true;

  return ranked;
}

/**
 * Selects a guaranteed Safari/iOS/Android/Desktop-compatible progressive H.264 (`avc1`) MP4 stream
 * with embedded AAC audio and native HTTP byte-range seeking (NEVER VP9, WebM, AV1, or muxed fMP4).
 * Prioritizes 720p -> 480p -> 360p -> 1080p for instant zero-black-box startup and cool mobile thermals.
 */
export function selectBestInlineH264Variant(candidates: RawStreamCandidate[]): VideoVariant | null {
  const eligible = candidates.filter((c) => {
    if (!c.url) return false;
    if (c.hasVideo !== true || c.hasAudio !== true) return false;
    const lowerMime = (c.mimeType || '').toLowerCase();
    if (!lowerMime.includes('video/mp4')) return false;
    return isStrictH264Codec(c.mimeType, c.codecs, c.itag);
  });

  if (eligible.length === 0) return null;

  const preferredOrder: VideoVariant['resolution'][] = ['720p', '480p', '360p', '1080p', 'SD', '2K', '4K'];
  const mapped = eligible.map((c) => {
    const height = c.height && c.height > 0 ? c.height : 360;
    const width = c.width && c.width > 0 ? c.width : Math.round((height * 16) / 9);
    const fps = c.fps && c.fps > 0 ? c.fps : 30;
    const resBucket = heightToResolutionBucket(height);
    const bitrateKbps = Math.round((c.bitrateBps ?? 0) / 1000);
    const videoBytes = c.contentLength ?? 0;

    const variant: VideoVariant = {
      id: c.id || `inline-h264-${resBucket}-${c.itag ?? bitrateKbps}`,
      itag: c.itag,
      qualityLabel: resBucket,
      resolution: resBucket,
      width,
      height,
      fps,
      container: 'mp4',
      codec: 'H.264 MP4',
      bitrateKbps,
      estimatedBytes: videoBytes,
      hasAudio: true,
      requiresMux: false,
      url: c.url,
      videoContentLength: videoBytes || undefined,
      headers: c.headers,
      isH264: true,
      inlinePlayable: true,
      recommended: true,
    };

    const orderIdx = preferredOrder.indexOf(resBucket);
    const rankScore = (preferredOrder.length - (orderIdx >= 0 ? orderIdx : preferredOrder.length)) * 1000 + Math.min(bitrateKbps, 10_000) / 10;
    return {variant, rankScore};
  });

  mapped.sort((a, b) => b.rankScore - a.rankScore);
  return mapped[0]?.variant ?? null;
}

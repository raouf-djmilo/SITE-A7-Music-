import type {MediaManifest, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {
  rankVideoVariants,
  selectBestInlineH264Variant,
  selectStrictAudioMaster,
  type RawStreamCandidate,
} from '../core/qualityRanker';
import {fetchInnerTubePlayerData} from '../core/musicMatcher';
import {ResolveStageError} from '../core/resolveError';
import {
  formatDurationLabel,
  upgradeCoverTo1200,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

function extractYouTubeVideoId(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const v = u.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
    if (m?.[1]) return m[1];
    if (u.hostname.toLowerCase() === 'youtu.be') {
      const seg = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }
    return null;
  } catch {
    return null;
  }
}

export const youtubeExtractor: PlatformExtractorPlugin = {
  platform: 'youtube',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const videoId = extractYouTubeVideoId(ctx.normalizedUrl);
    if (!videoId) {
      throw new ResolveStageError({
        message: 'Could not find a valid YouTube video ID in this link.',
        stage: 'extractor',
        errorCode: 'INVALID_YOUTUBE_ID',
        httpStatus: 400,
        platform: 'youtube',
      });
    }

    const preferH264Inline = ctx.request?.codecPreference === 'h264';
    let {results, lastStatus, lastReason} = await fetchInnerTubePlayerData(
      videoId,
      preferH264Inline ? {preferInlineVideo: true} : undefined,
    );
    if (preferH264Inline && results.length === 0) {
      ({results, lastStatus, lastReason} = await fetchInnerTubePlayerData(videoId));
    }

    if (results.length > 0) {
      const rawCandidates: RawStreamCandidate[] = [];
      let hlsPlaylistUrl: string | undefined;
      let hlsHeaders: UpstreamRequestHeaders | undefined;
      const primaryMeta = results.find((r) => Boolean(r.title)) ?? results[0];

      for (const res of results) {
        const headers: UpstreamRequestHeaders = {userAgent: res.userAgent};
        if (!hlsPlaylistUrl && res.hlsManifestUrl) {
          hlsPlaylistUrl = res.hlsManifestUrl;
          hlsHeaders = headers;
        }

        for (const f of res.formats) {
          if (!f.url || !f.mimeType) continue;
          rawCandidates.push({
            id: `yt-mux-${res.clientName.toLowerCase()}-${f.itag ?? 0}`,
            itag: f.itag,
            url: f.url,
            mimeType: f.mimeType.split(';')[0].trim(),
            codecs: f.mimeType,
            width: f.width,
            height: f.height,
            fps: f.fps,
            bitrateBps: f.averageBitrate ?? f.bitrate,
            contentLength: f.contentLength ? Number.parseInt(f.contentLength, 10) : 0,
            hasVideo: true,
            hasAudio: true,
            qualityLabel: f.qualityLabel,
            headers,
            source: `youtube-${res.clientName.toLowerCase()}`,
          });
        }

        for (const f of res.adaptiveFormats) {
          if (!f.url || !f.mimeType) continue;
          const isAudio = f.mimeType.startsWith('audio/');
          rawCandidates.push({
            id: `yt-adp-${res.clientName.toLowerCase()}-${f.itag ?? 0}`,
            itag: f.itag,
            url: f.url,
            mimeType: f.mimeType.split(';')[0].trim(),
            codecs: f.mimeType,
            width: isAudio ? 0 : f.width,
            height: isAudio ? 0 : f.height,
            fps: isAudio ? 0 : f.fps,
            bitrateBps: f.averageBitrate ?? f.bitrate,
            sampleRateHz: f.audioSampleRate ? Number.parseInt(f.audioSampleRate, 10) : 44100,
            contentLength: f.contentLength ? Number.parseInt(f.contentLength, 10) : 0,
            hasVideo: !isAudio,
            hasAudio: isAudio,
            qualityLabel: f.qualityLabel,
            headers,
            source: `youtube-${res.clientName.toLowerCase()}`,
          });
        }
      }

      const audioMaster = selectStrictAudioMaster(rawCandidates, false);
      const videoVariants = rankVideoVariants(rawCandidates, audioMaster);
      const inlineVideo = selectBestInlineH264Variant(rawCandidates);

      if (videoVariants.length > 0 || inlineVideo || hlsPlaylistUrl || audioMaster) {
        const bestThumb =
          [...primaryMeta.thumbnails].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ||
          `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;

        return {
          kind: 'video_with_audio',
          platform: 'youtube',
          platformLabel: 'YouTube',
          sourceUrl: ctx.sourceUrl,
          normalizedUrl: ctx.normalizedUrl,
          id: videoId,
          title: primaryMeta.title?.trim() || 'YouTube Video',
          artist: (primaryMeta.author || 'YouTube').replace(/\s*-\s*Topic$/i, '').trim(),
          durationSec: primaryMeta.durationSec,
          durationLabel: formatDurationLabel(primaryMeta.durationSec),
          thumbnail: upgradeCoverTo1200(bestThumb),
          isSquareArt: false,
          videoVariants,
          inlineVideo,
          hlsPlaylistUrl,
          hlsHeaders,
          audioMaster,
          defaultAudioOnly: false,
          matchedVideoId: videoId,
          matchTier: 'direct',
          matchConfidence: 1,
          resolvedAt: Date.now(),
        };
      }
    }

    const detail = lastReason || lastStatus || 'no playable stream formats returned';
    throw new ResolveStageError({
      message: `YouTube streams could not be extracted for this video (${detail}).`,
      stage: 'extractor',
      errorCode: lastStatus || 'YOUTUBE_UNAVAILABLE',
      httpStatus: 422,
      platform: 'youtube',
    });
  },
};

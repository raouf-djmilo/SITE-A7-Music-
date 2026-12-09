import type {MediaManifest, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {
  rankVideoVariants,
  selectStrictAudioMaster,
  type RawStreamCandidate,
} from '../core/qualityRanker';
import {
  DESKTOP_CHROME_UA,
  formatDurationLabel,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

export const discordExtractor: PlatformExtractorPlugin = {
  platform: 'discord',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const u = new URL(ctx.normalizedUrl);
    const rawFile = decodeURIComponent(u.pathname.split('/').pop() || 'Discord Media');
    const ext = rawFile.split('.').pop()?.toLowerCase() || '';

    const isAudio = ['m4a', 'mp3', 'wav', 'ogg', 'flac', 'aac'].includes(ext);
    const isVideo = ['mp4', 'mov', 'webm', 'mkv'].includes(ext);

    if (!isAudio && !isVideo) {
      throw new Error('Only direct Discord audio or video CDN attachment links are supported.');
    }

    const headers: UpstreamRequestHeaders = {userAgent: DESKTOP_CHROME_UA};
    const candidates: RawStreamCandidate[] = isAudio
      ? [
          {
            id: 'discord-audio',
            url: ctx.normalizedUrl,
            mimeType: ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4',
            bitrateBps: 256_000,
            hasVideo: false,
            hasAudio: true,
            headers,
            source: 'discord-cdn',
          },
        ]
      : [
          {
            id: 'discord-video',
            url: ctx.normalizedUrl,
            mimeType: ext === 'webm' ? 'video/webm' : 'video/mp4',
            codecs: ext === 'webm' ? 'vp9' : 'avc1',
            height: 1080,
            width: 1920,
            fps: 30,
            hasVideo: true,
            hasAudio: true,
            headers,
            source: 'discord-cdn',
          },
        ];

    const audioMaster = selectStrictAudioMaster(candidates, !isAudio);
    const videoVariants = isAudio ? [] : rankVideoVariants(candidates, audioMaster);
    const cleanTitle = rawFile.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();

    return {
      kind: isAudio ? 'music_only' : 'video_with_audio',
      platform: 'discord',
      platformLabel: 'Discord',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `dc-${Date.now()}`,
      title: cleanTitle || 'Discord Attachment',
      artist: 'Discord',
      durationSec: 0,
      durationLabel: formatDurationLabel(0),
      thumbnail: '',
      isSquareArt: isAudio,
      videoVariants,
      audioMaster,
      defaultAudioOnly: isAudio,
      matchTier: 'direct',
      matchConfidence: 1,
      resolvedAt: Date.now(),
    };
  },
};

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

export const tiktokExtractor: PlatformExtractorPlugin = {
  platform: 'tiktok',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 7000);
    const resp = await fetch(
      `https://www.tikwm.com/api/?url=${encodeURIComponent(ctx.normalizedUrl)}&hd=1`,
      {
        signal: ac.signal,
        headers: {
          'User-Agent': DESKTOP_CHROME_UA,
          Accept: 'application/json',
        },
      },
    );
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`TikTok resolver returned HTTP ${resp.status}`);
    }

    const json = (await resp.json()) as {
      code?: number;
      msg?: string;
      data?: {
        id?: string;
        title?: string;
        duration?: number;
        cover?: string;
        origin_cover?: string;
        hdplay?: string;
        play?: string;
        music?: string;
        size?: number;
        hd_size?: number;
        author?: {nickname?: string; unique_id?: string};
      };
    };

    const data = json.data;
    if (json.code !== 0 || !data) {
      throw new Error(json.msg || 'Unable to extract TikTok video without watermark.');
    }

    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://www.tiktok.com/',
    };

    const candidates: RawStreamCandidate[] = [];
    if (data.hdplay) {
      candidates.push({
        id: 'tt-hd-nowm',
        url: data.hdplay,
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height: 1080,
        width: 1080,
        fps: 30,
        contentLength: data.hd_size || 0,
        hasVideo: true,
        hasAudio: true,
        qualityLabel: '1080p',
        headers,
        source: 'tiktok-hd',
      });
    }
    if (data.play) {
      candidates.push({
        id: 'tt-sd-nowm',
        url: data.play,
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height: 720,
        width: 720,
        fps: 30,
        contentLength: data.size || 0,
        hasVideo: true,
        hasAudio: true,
        qualityLabel: '720p',
        headers,
        source: 'tiktok-sd',
      });
    }
    if (data.music) {
      candidates.push({
        id: 'tt-music',
        url: data.music,
        mimeType: 'audio/mpeg',
        bitrateBps: 128_000,
        hasVideo: false,
        hasAudio: true,
        headers,
        source: 'tiktok-audio',
      });
    }

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0 && !audioMaster) {
      throw new Error('No downloadable media streams found in this TikTok post.');
    }

    const dur = data.duration ?? 0;
    const author = data.author?.nickname || data.author?.unique_id || 'TikTok Creator';

    return {
      kind: 'video_with_audio',
      platform: 'tiktok',
      platformLabel: 'TikTok',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `tt-${data.id || Date.now()}`,
      title: data.title?.trim() || `TikTok by ${author}`,
      artist: author,
      durationSec: dur,
      durationLabel: formatDurationLabel(dur),
      thumbnail: data.origin_cover || data.cover || '',
      isSquareArt: false,
      videoVariants,
      audioMaster,
      defaultAudioOnly: false,
      matchTier: 'direct',
      matchConfidence: 1,
      resolvedAt: Date.now(),
    };
  },
};

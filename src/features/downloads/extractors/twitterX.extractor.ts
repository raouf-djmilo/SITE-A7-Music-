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

export const twitterXExtractor: PlatformExtractorPlugin = {
  platform: 'twitter_x',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const idMatch = ctx.normalizedUrl.match(/\/status(?:es)?\/(\d+)/i);
    if (!idMatch?.[1]) {
      throw new Error('Could not find a valid X / Twitter post ID in this link.');
    }
    const tweetId = idMatch[1];

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6500);
    const resp = await fetch(`https://api.vxtwitter.com/Twitter/status/${tweetId}`, {
      signal: ac.signal,
      headers: {
        'User-Agent': DESKTOP_CHROME_UA,
        Accept: 'application/json',
      },
    });
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`X / Twitter media lookup failed (HTTP ${resp.status}).`);
    }

    const data = (await resp.json()) as {
      text?: string;
      user_name?: string;
      user_screen_name?: string;
      media_extended?: {
        type?: string;
        url?: string;
        thumbnail_url?: string;
        duration_millis?: number;
        size?: {width?: number; height?: number};
      }[];
    };

    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://x.com/',
    };

    const videos = (data.media_extended ?? []).filter(
      (m) => (m.type === 'video' || m.type === 'gif') && m.url,
    );

    const candidates: RawStreamCandidate[] = videos.map((v, idx) => ({
      id: `x-vid-${idx}`,
      url: v.url!,
      mimeType: 'video/mp4',
      codecs: 'avc1',
      width: v.size?.width || 1280,
      height: v.size?.height || 720,
      fps: 30,
      hasVideo: true,
      hasAudio: true,
      headers,
      source: 'vxtwitter',
    }));

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0) {
      throw new Error('This X post does not contain a downloadable video.');
    }

    const durationSec = Math.round((videos[0]?.duration_millis ?? 0) / 1000);
    const author = data.user_name || data.user_screen_name || 'X User';
    const cleanText = (data.text || '').replace(/https?:\/\/t\.co\/\S+/g, '').trim();

    return {
      kind: 'video_with_audio',
      platform: 'twitter_x',
      platformLabel: 'X (Twitter)',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `x-${tweetId}`,
      title: cleanText.slice(0, 95) || `X Video by ${author}`,
      artist: author,
      durationSec,
      durationLabel: formatDurationLabel(durationSec),
      thumbnail: videos[0]?.thumbnail_url || '',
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

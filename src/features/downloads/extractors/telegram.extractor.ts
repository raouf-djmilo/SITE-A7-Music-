import type {MediaManifest, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {
  rankVideoVariants,
  selectStrictAudioMaster,
  type RawStreamCandidate,
} from '../core/qualityRanker';
import {
  DESKTOP_CHROME_UA,
  decodeHtmlEntities,
  extractMetaTag,
  fetchPageHtml,
  formatDurationLabel,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

export const telegramExtractor: PlatformExtractorPlugin = {
  platform: 'telegram',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const u = new URL(ctx.normalizedUrl);
    u.searchParams.set('embed', '1');
    const {html} = await fetchPageHtml(u.toString(), DESKTOP_CHROME_UA);

    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://t.me/',
    };

    const videoMatch = html.match(/<video[^>]+src=["'](https?:[^"']+)["']/i);
    const audioMatch = html.match(/<audio[^>]+src=["'](https?:[^"']+)["']/i);
    const candidates: RawStreamCandidate[] = [];

    if (videoMatch?.[1]) {
      candidates.push({
        id: 'tg-video',
        url: decodeHtmlEntities(videoMatch[1]),
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height: 720,
        width: 1280,
        fps: 30,
        hasVideo: true,
        hasAudio: true,
        headers,
        source: 'telegram',
      });
    }
    if (audioMatch?.[1]) {
      candidates.push({
        id: 'tg-audio',
        url: decodeHtmlEntities(audioMatch[1]),
        mimeType: 'audio/mpeg',
        bitrateBps: 192_000,
        hasVideo: false,
        hasAudio: true,
        headers,
        source: 'telegram',
      });
    }

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0 && !audioMaster) {
      throw new Error('No public video or audio attachment found in this Telegram post.');
    }

    const author =
      html.match(/tgme_widget_message_owner_name[^>]*>([^<]+)</i)?.[1]?.trim() || 'Telegram Channel';
    const textSnippet =
      html.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, ' ').trim() ||
      extractMetaTag(html, 'og:title') ||
      `Telegram Post by ${author}`;
    const poster = html.match(/background-image:url\('(https?:[^']+)'\)/i)?.[1] || '';

    return {
      kind: videoVariants.length > 0 ? 'video_with_audio' : 'music_only',
      platform: 'telegram',
      platformLabel: 'Telegram',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `tg-${Date.now()}`,
      title: decodeHtmlEntities(textSnippet).slice(0, 95),
      artist: decodeHtmlEntities(author),
      durationSec: 0,
      durationLabel: formatDurationLabel(0),
      thumbnail: poster,
      isSquareArt: false,
      videoVariants,
      audioMaster,
      defaultAudioOnly: videoVariants.length === 0,
      matchTier: 'direct',
      matchConfidence: 1,
      resolvedAt: Date.now(),
    };
  },
};

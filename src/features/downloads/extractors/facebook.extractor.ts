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

function cleanFbUrl(raw: string): string {
  return decodeHtmlEntities(
    raw
      .replace(/\\u0025/g, '%')
      .replace(/\\u0026/g, '&')
      .replace(/\\\//g, '/'),
  );
}

export const facebookExtractor: PlatformExtractorPlugin = {
  platform: 'facebook',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const {html, finalUrl} = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA, {
      'Sec-Fetch-Mode': 'navigate',
    });

    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://www.facebook.com/',
    };

    const candidates: RawStreamCandidate[] = [];
    const hdMatch =
      html.match(/"browser_native_hd_url"\s*:\s*"(https?:[^"]+)"/) ||
      html.match(/"playable_url_quality_hd"\s*:\s*"(https?:[^"]+)"/);
    const sdMatch =
      html.match(/"browser_native_sd_url"\s*:\s*"(https?:[^"]+)"/) ||
      html.match(/"playable_url"\s*:\s*"(https?:[^"]+)"/);
    const ogVideo = extractMetaTag(html, 'og:video');

    if (hdMatch?.[1]) {
      candidates.push({
        id: 'fb-hd',
        url: cleanFbUrl(hdMatch[1]),
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height: 1080,
        width: 1920,
        fps: 30,
        hasVideo: true,
        hasAudio: true,
        qualityLabel: '1080p',
        headers,
        source: 'facebook-hd',
      });
    }
    if (sdMatch?.[1]) {
      candidates.push({
        id: 'fb-sd',
        url: cleanFbUrl(sdMatch[1]),
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height: 480,
        width: 854,
        fps: 30,
        hasVideo: true,
        hasAudio: true,
        qualityLabel: '480p',
        headers,
        source: 'facebook-sd',
      });
    } else if (ogVideo) {
      candidates.push({
        id: 'fb-og',
        url: ogVideo,
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height: 720,
        width: 1280,
        fps: 30,
        hasVideo: true,
        hasAudio: true,
        qualityLabel: '720p',
        headers,
        source: 'facebook-og',
      });
    }

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0) {
      throw new Error('Could not find a public Facebook video stream at this URL.');
    }

    const title =
      extractMetaTag(html, 'og:title')?.replace(/\s*\|\s*Facebook$/i, '').trim() ||
      'Facebook Video';
    const thumb = extractMetaTag(html, 'og:image') || '';
    const idMatch = finalUrl.match(/(\d{8,})/);

    return {
      kind: 'video_with_audio',
      platform: 'facebook',
      platformLabel: 'Facebook',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: finalUrl,
      id: `fb-${idMatch?.[1] || Date.now()}`,
      title,
      artist: 'Facebook',
      durationSec: 0,
      durationLabel: formatDurationLabel(0),
      thumbnail: thumb,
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

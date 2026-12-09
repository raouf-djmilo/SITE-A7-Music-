import type {MediaManifest, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {
  rankVideoVariants,
  selectStrictAudioMaster,
  type RawStreamCandidate,
} from '../core/qualityRanker';
import {
  DESKTOP_CHROME_UA,
  decodeHtmlEntities,
  extractJsonLdBlocks,
  extractMetaTag,
  fetchPageHtml,
  formatDurationLabel,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

function unescapeJsonUrl(raw: string): string {
  return decodeHtmlEntities(
    raw
      .replace(/\\u0026/g, '&')
      .replace(/\\u002F/gi, '/')
      .replace(/\\\//g, '/'),
  );
}

export const instagramExtractor: PlatformExtractorPlugin = {
  platform: 'instagram',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const shortcode = ctx.normalizedUrl.match(/\/(?:reel|reels|p|tv)\/([a-zA-Z0-9_-]+)/)?.[1];
    const targetUrl = shortcode
      ? `https://www.instagram.com/reel/${shortcode}/embed/captioned/`
      : ctx.normalizedUrl;

    let html = '';
    try {
      const res = await fetchPageHtml(targetUrl, DESKTOP_CHROME_UA, {
        Referer: 'https://www.instagram.com/',
      });
      html = res.html;
    } catch {
      const res = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA);
      html = res.html;
    }

    const videoUrls = new Set<string>();
    const ogVideo = extractMetaTag(html, 'og:video') || extractMetaTag(html, 'og:video:secure_url');
    if (ogVideo) videoUrls.add(ogVideo);

    for (const m of html.matchAll(/"video_url"\s*:\s*"(https?:[^"]+)"/g)) {
      if (m[1]) videoUrls.add(unescapeJsonUrl(m[1]));
    }
    for (const m of html.matchAll(/"contentUrl"\s*:\s*"(https?:[^"]+\.mp4[^"]*)"/g)) {
      if (m[1]) videoUrls.add(unescapeJsonUrl(m[1]));
    }

    const jsonLd = extractJsonLdBlocks(html);
    for (const block of jsonLd) {
      const obj = block as {contentUrl?: string; video?: {contentUrl?: string}[]};
      if (obj.contentUrl) videoUrls.add(obj.contentUrl);
      if (Array.isArray(obj.video)) {
        for (const v of obj.video) {
          if (v.contentUrl) videoUrls.add(v.contentUrl);
        }
      }
    }

    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://www.instagram.com/',
    };

    const candidates: RawStreamCandidate[] = [...videoUrls].slice(0, 4).map((url, idx) => ({
      id: `ig-vid-${idx}`,
      url,
      mimeType: 'video/mp4',
      codecs: 'avc1',
      height: idx === 0 ? 1080 : 720,
      width: idx === 0 ? 1080 : 720,
      fps: 30,
      hasVideo: true,
      hasAudio: true,
      qualityLabel: idx === 0 ? '1080p' : '720p',
      headers,
      source: 'instagram',
    }));

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0) {
      throw new Error(
        'Could not extract media from this Instagram link. Private posts or login-gated reels cannot be downloaded.',
      );
    }

    const rawTitle = extractMetaTag(html, 'og:title') || 'Instagram Reel';
    const thumb = extractMetaTag(html, 'og:image') || '';

    return {
      kind: 'video_with_audio',
      platform: 'instagram',
      platformLabel: 'Instagram',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `ig-${shortcode || Date.now()}`,
      title: rawTitle.replace(/\s+on\s+Instagram.*$/i, '').trim() || 'Instagram Reel',
      artist: 'Instagram',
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

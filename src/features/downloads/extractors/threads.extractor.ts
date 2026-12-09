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

export const threadsExtractor: PlatformExtractorPlugin = {
  platform: 'threads',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const {html, finalUrl} = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA);
    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://www.threads.net/',
    };

    const videoUrls = new Set<string>();
    const ogVideo = extractMetaTag(html, 'og:video') || extractMetaTag(html, 'og:video:secure_url');
    if (ogVideo) videoUrls.add(ogVideo);

    for (const m of html.matchAll(/"video_versions"\s*:\s*\[\s*\{[^}]*"url"\s*:\s*"(https?:[^"]+)"/g)) {
      if (m[1]) {
        videoUrls.add(
          decodeHtmlEntities(m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/')),
        );
      }
    }

    const candidates: RawStreamCandidate[] = [...videoUrls].slice(0, 3).map((url, idx) => ({
      id: `threads-${idx}`,
      url,
      mimeType: 'video/mp4',
      codecs: 'avc1',
      height: 1080,
      width: 1080,
      fps: 30,
      hasVideo: true,
      hasAudio: true,
      headers,
      source: 'threads',
    }));

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0) {
      throw new Error('No downloadable video found in this Threads post.');
    }

    const title = extractMetaTag(html, 'og:title') || 'Threads Video';
    const thumb = extractMetaTag(html, 'og:image') || '';

    return {
      kind: 'video_with_audio',
      platform: 'threads',
      platformLabel: 'Threads',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: finalUrl,
      id: `threads-${Date.now()}`,
      title,
      artist: 'Threads',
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

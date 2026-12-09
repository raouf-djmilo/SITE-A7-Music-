import type {MediaManifest, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {
  rankVideoVariants,
  selectStrictAudioMaster,
  type RawStreamCandidate,
} from '../core/qualityRanker';
import {
  DESKTOP_CHROME_UA,
  extractJsonLdBlocks,
  extractMetaTag,
  extractNextData,
  fetchPageHtml,
  formatDurationLabel,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

function collectSnapMediaUrls(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== 'object' || out.size >= 4) return;
  if (Array.isArray(node)) {
    for (const item of node) collectSnapMediaUrls(item, out);
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (typeof v === 'string' && v.startsWith('https://') && (k.toLowerCase().includes('mediaurl') || v.includes('sc-cdn.net'))) {
      if (v.includes('.mp4') || k.toLowerCase().includes('video')) out.add(v);
    } else if (v && typeof v === 'object') {
      collectSnapMediaUrls(v, out);
    }
  }
}

export const snapchatExtractor: PlatformExtractorPlugin = {
  platform: 'snapchat',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const {html, finalUrl} = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA);
    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://www.snapchat.com/',
    };

    const videoUrls = new Set<string>();
    const ogVideo = extractMetaTag(html, 'og:video') || extractMetaTag(html, 'og:video:secure_url');
    if (ogVideo) videoUrls.add(ogVideo);

    for (const block of extractJsonLdBlocks(html)) {
      const obj = block as {contentUrl?: string};
      if (obj.contentUrl) videoUrls.add(obj.contentUrl);
    }
    const nextData = extractNextData(html);
    if (nextData) collectSnapMediaUrls(nextData, videoUrls);

    const candidates: RawStreamCandidate[] = [...videoUrls].map((url, idx) => ({
      id: `snap-${idx}`,
      url,
      mimeType: 'video/mp4',
      codecs: 'avc1',
      height: 1080,
      width: 608,
      fps: 30,
      hasVideo: true,
      hasAudio: true,
      headers,
      source: 'snapchat',
    }));

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0) {
      throw new Error('Could not find a public video in this Snapchat Spotlight or story link.');
    }

    const title = extractMetaTag(html, 'og:title') || 'Snapchat Spotlight';
    const thumb = extractMetaTag(html, 'og:image') || '';

    return {
      kind: 'video_with_audio',
      platform: 'snapchat',
      platformLabel: 'Snapchat',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: finalUrl,
      id: `snap-${Date.now()}`,
      title,
      artist: 'Snapchat',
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

import type {MediaManifest, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {
  rankVideoVariants,
  selectStrictAudioMaster,
  type RawStreamCandidate,
} from '../core/qualityRanker';
import {ResolveStageError} from '../core/resolveError';
import {assertAllowedMediaUrl} from '../core/urlSecurity';
import {
  DESKTOP_CHROME_UA,
  extractJsonLdBlocks,
  extractMetaTag,
  fetchPageHtml,
  formatDurationLabel,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

function inferPinterestVideoHeight(url: string): number {
  const lower = url.toLowerCase();
  if (/(?:_1080|1080p|\/1080\/)/.test(lower)) return 1080;
  if (/(?:_720|720p|\/720\/|_t4\.mp4|expMp4)/i.test(url)) return 720;
  if (/(?:_540|540p|\/540\/)/.test(lower)) return 540;
  if (/(?:_480|480p|\/480\/)/.test(lower)) return 480;
  if (/(?:_360|360p|\/360\/)/.test(lower)) return 360;
  return 720;
}

function buildDerivedMp4UrlsFromHls(hlsUrls: Set<string>): string[] {
  const derived = new Set<string>();
  for (const hls of hlsUrls) {
    // Pattern 1: https://v1.pinimg.com/videos/iht/hls/bf/06/ab/<hash>.m3u8
    const ihtMatch = hls.match(/^(https:\/\/v\d*\.pinimg\.com\/videos\/)iht\/hls\/(.+)\.m3u8/i);
    if (ihtMatch) {
      const prefix = ihtMatch[1];
      const stem = ihtMatch[2];
      derived.add(`${prefix}iht/expMp4/${stem}_720w.mp4`);
      derived.add(`${prefix}iht/expMp4/${stem}_t4.mp4`);
      derived.add(`${prefix}iht/expMp4/${stem}_540w.mp4`);
      derived.add(`${prefix}mc/720p/${stem}.mp4`);
      continue;
    }
    // Pattern 2: https://v1.pinimg.com/videos/mc/hls/bf/06/ab/<hash>.m3u8
    const mcMatch = hls.match(/^(https:\/\/v\d*\.pinimg\.com\/videos\/)mc\/hls\/(.+)\.m3u8/i);
    if (mcMatch) {
      const prefix = mcMatch[1];
      const stem = mcMatch[2];
      derived.add(`${prefix}mc/720p/${stem}.mp4`);
      derived.add(`${prefix}mc/expMp4/${stem}_t4.mp4`);
      derived.add(`${prefix}iht/expMp4/${stem}_720w.mp4`);
    }
  }
  return [...derived];
}

async function probeVerifiedMp4(
  url: string,
  headers: UpstreamRequestHeaders,
): Promise<{url: string; contentLength: number} | null> {
  try {
    assertAllowedMediaUrl(url);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3200);
    const resp = await fetch(url, {
      method: 'HEAD',
      signal: ac.signal,
      headers: {
        'User-Agent': headers.userAgent,
        ...(headers.referer ? {Referer: headers.referer} : {}),
      },
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('video/mp4') && !ct.includes('application/octet-stream')) return null;
    const contentLength = Number.parseInt(resp.headers.get('content-length') || '0', 10) || 0;
    return {url, contentLength};
  } catch {
    return null;
  }
}

export const pinterestExtractor: PlatformExtractorPlugin = {
  platform: 'pinterest',
  isMusicOnly: false,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const {html, finalUrl} = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA);
    const headers: UpstreamRequestHeaders = {
      userAgent: DESKTOP_CHROME_UA,
      referer: 'https://www.pinterest.com/',
    };

    const mp4Map = new Map<string, number>();
    const hlsUrls = new Set<string>();

    const cleanUrl = (raw: string) =>
      raw
        .replace(/\\u002F/gi, '/')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&')
        .trim();

    for (const block of extractJsonLdBlocks(html)) {
      const obj = block as {contentUrl?: string};
      if (obj.contentUrl) {
        const cleaned = cleanUrl(obj.contentUrl);
        if (cleaned.startsWith('https://') && cleaned.includes('.mp4')) {
          mp4Map.set(cleaned, 0);
        }
      }
    }

    const unescapedHtml = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
    for (const m of unescapedHtml.matchAll(
      /https:\/\/v\d*\.pinimg\.com\/videos\/[^"'\s\\<>]+\.mp4(?:\?[^"'\s\\<>]+)?/gi,
    )) {
      const cleaned = cleanUrl(m[0]);
      if (cleaned.startsWith('https://')) mp4Map.set(cleaned, 0);
    }

    for (const m of unescapedHtml.matchAll(
      /https:\/\/v\d*\.pinimg\.com\/videos\/[^"'\s\\<>]+\.m3u8(?:\?[^"'\s\\<>]+)?/gi,
    )) {
      const cleaned = cleanUrl(m[0]);
      if (cleaned.startsWith('https://')) hlsUrls.add(cleaned);
    }

    // Modern Pinterest pages often embed only the HLS manifest (iht/hls/...m3u8).
    // Derive canonical direct MP4 paths and verify them with HEAD probes in parallel.
    if (mp4Map.size === 0 && hlsUrls.size > 0) {
      const candidatesToProbe = buildDerivedMp4UrlsFromHls(hlsUrls).slice(0, 8);
      const probed = await Promise.all(
        candidatesToProbe.map((u) => probeVerifiedMp4(u, headers)),
      );
      for (const hit of probed) {
        if (hit) mp4Map.set(hit.url, hit.contentLength);
      }
    }

    const candidates: RawStreamCandidate[] = [...mp4Map.entries()].slice(0, 6).map(([url, contentLength], idx) => {
      const height = inferPinterestVideoHeight(url);
      return {
        id: `pin-${idx}`,
        url,
        mimeType: 'video/mp4',
        codecs: 'avc1',
        height,
        width: height,
        fps: 30,
        contentLength,
        hasVideo: true,
        hasAudio: true,
        headers,
        source: 'pinterest',
      };
    });

    const audioMaster = selectStrictAudioMaster(candidates, true);
    const videoVariants = rankVideoVariants(candidates, audioMaster);
    if (videoVariants.length === 0) {
      const hasImage = Boolean(extractMetaTag(html, 'og:image'));
      throw new ResolveStageError({
        message: hasImage
          ? 'This Pinterest pin is an image-only post (no MP4 video stream available).'
          : 'No downloadable MP4 video stream was found in this Pinterest pin.',
        stage: 'extractor',
        errorCode: hasImage ? 'IMAGE_ONLY_PIN' : 'NO_VIDEO_STREAM',
        httpStatus: 422,
        platform: 'pinterest',
      });
    }

    const title = extractMetaTag(html, 'og:title') || 'Pinterest Video';
    const thumb = extractMetaTag(html, 'og:image') || '';
    const pinId = finalUrl.match(/\/pin\/(\d+)/)?.[1] || String(Date.now());

    return {
      kind: 'video_with_audio',
      platform: 'pinterest',
      platformLabel: 'Pinterest',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: finalUrl,
      id: `pin-${pinId}`,
      title,
      artist: 'Pinterest',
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

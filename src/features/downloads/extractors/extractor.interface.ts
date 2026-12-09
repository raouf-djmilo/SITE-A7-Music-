import type {
  MediaManifest,
  ResolveRequestPayload,
  SupportedPlatform,
} from '../types/universalDownload.types';
import {assertSafePublicUrl, safeFetchWithRedirects} from '../core/urlSecurity';

export interface ExtractorContext {
  sourceUrl: string;
  normalizedUrl: string;
  platform: SupportedPlatform;
  request?: ResolveRequestPayload;
}

export interface PlatformExtractorPlugin {
  readonly platform: SupportedPlatform;
  readonly isMusicOnly: boolean;
  extract(ctx: ExtractorContext): Promise<MediaManifest>;
}

export const MOBILE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1';

export const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export function formatDurationLabel(sec: number): string {
  const safe = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function decodeHtmlEntities(input: string): string {
  return (input || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .trim();
}

export function extractMetaTag(html: string, propertyOrName: string): string | null {
  const escaped = propertyOrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const p1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i',
  );
  const m1 = html.match(p1);
  if (m1?.[1]) return decodeHtmlEntities(m1[1]);

  const p2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
    'i',
  );
  const m2 = html.match(p2);
  if (m2?.[1]) return decodeHtmlEntities(m2[1]);
  return null;
}

export function extractJsonLdBlocks(html: string): unknown[] {
  const results: unknown[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      results.push(JSON.parse(m[1].trim()));
    } catch {
      // Ignore malformed JSON-LD block
    }
  }
  return results;
}

export function extractNextData(html: string): unknown | null {
  const m = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m?.[1]) return null;
  try {
    return JSON.parse(m[1].trim());
  } catch {
    return null;
  }
}

export async function fetchPageHtml(
  url: string,
  userAgent = DESKTOP_CHROME_UA,
  extraHeaders: Record<string, string> = {},
): Promise<{html: string; finalUrl: string}> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 7500);
  const {response, finalUrl} = await safeFetchWithRedirects(
    url,
    {
      method: 'GET',
      signal: ac.signal,
      headers: {
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        ...extraHeaders,
      },
    },
    assertSafePublicUrl,
    5,
  );
  clearTimeout(timer);
  if (!response.ok) {
    throw new Error(`Upstream page returned HTTP ${response.status}`);
  }
  const html = await response.text();
  return {html, finalUrl};
}

export function upgradeCoverTo1200(url?: string | null): string {
  if (!url) return '';
  let out = url.trim();
  if (out.startsWith('//')) out = `https:${out}`;
  if (out.includes('mzstatic.com')) return out.replace(/\/\d+x\d+bb\./i, '/1200x1200bb.');
  if (out.includes('dzcdn.net')) return out.replace(/\/\d+x\d+-/i, '/1000x1000-');
  if (out.includes('lh3.googleusercontent.com') || out.includes('yt3.ggpht.com')) {
    return out.replace(/=w\d+-h\d+[^?&]*/, '=w1200-h1200-l95-rj');
  }
  return out;
}

export async function lookupItunesHdArtwork(artist: string, title: string): Promise<string | null> {
  const term = `${artist} ${title}`.trim();
  if (term.length < 3) return null;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2500);
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=3`,
      {signal: ac.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {results?: {artworkUrl100?: string}[]};
    const art = json.results?.[0]?.artworkUrl100;
    return art ? upgradeCoverTo1200(art) : null;
  } catch {
    return null;
  }
}

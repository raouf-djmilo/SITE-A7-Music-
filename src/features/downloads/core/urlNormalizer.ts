import type {PlatformDetectionResult, SupportedPlatform} from '../types/universalDownload.types';
import {
  assertSafePublicUrl,
  isRegionalPinterestHostname,
  safeFetchWithRedirects,
} from './urlSecurity';

const TRACKING_PARAM_PREFIXES = ['utm_', 'fb_', 'ig_', 'tt_', 'sc_'];

const TRACKING_PARAMS = new Set([
  'si', 'pp', 'feature', 'fbclid', 'gclid', 'igshid', 'igsh', 'ref', 'ref_src', 'ref_url',
  's', 't', 'is_from_webapp', 'sender_device', 'sender_web_id', '_r', '_t', 'checksum',
  'u_code', 'preview_pb', 'sec_user_id', 'share_app_id', 'share_item_id', 'share_link_id',
  'sharer_language', 'social_share_type', 'source', 'timestamp', 'tt_from', 'user_id',
  'context', 'nd', 'dlsi', 'pt', 'itsct', 'itscg', 'ls', 'app', 'uo', 'at',
]);

const SHORT_LINK_HOSTS = new Set([
  'vm.tiktok.com', 'vt.tiktok.com', 'm.tiktok.com', 'pin.it', 't.co', 'fb.watch', 'fb.me',
  'instagr.am', 'apple.co', 'spotify.link', 'spoti.fi', 'youtu.be', 't.snapchat.com',
  'on.soundcloud.com', 'dzr.page.link', 'deezer.page.link',
]);

export const MUSIC_ONLY_PLATFORMS = new Set<SupportedPlatform>([
  'spotify', 'apple_music', 'youtube_music', 'deezer', 'soundcloud',
]);

const PLATFORM_LABELS: Record<SupportedPlatform, string> = {
  youtube: 'YouTube',
  youtube_music: 'YouTube Music',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
  twitter_x: 'X (Twitter)',
  pinterest: 'Pinterest',
  snapchat: 'Snapchat',
  threads: 'Threads',
  soundcloud: 'SoundCloud',
  telegram: 'Telegram',
  discord: 'Discord',
  spotify: 'Spotify',
  apple_music: 'Apple Music',
  deezer: 'Deezer',
  unknown: 'Smart Link',
};

export function extractUrlFromText(rawInput: string): string | null {
  if (!rawInput || typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const match = trimmed.match(/https?:\/\/[^\s<>"'`]+/i);
  if (match?.[0]) {
    return match[0].replace(/[),.;!?]+$/, '');
  }

  if (/^[a-z0-9.-]+\.[a-z]{2,}\/[^\s]+$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

export function stripTrackingParams(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'http:') u.protocol = 'https:';
    const keysToDelete: string[] = [];
    u.searchParams.forEach((_, key) => {
      const lower = key.toLowerCase();
      if (lower === 'v' || lower === 'list' || lower === 'i' || lower === 'embed') return;
      if (TRACKING_PARAMS.has(lower) || TRACKING_PARAM_PREFIXES.some((p) => lower.startsWith(p))) {
        keysToDelete.push(key);
      }
    });
    for (const k of keysToDelete) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function getPlatformLabel(platform: SupportedPlatform): string {
  return PLATFORM_LABELS[platform] ?? 'Smart Link';
}

export function detectPlatformFromUrl(rawUrl: string): SupportedPlatform {
  try {
    const u = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.toLowerCase();

    if (host === 'music.youtube.com') return 'youtube_music';
    if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return 'youtube';
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'tiktok';
    if (host === 'instagram.com' || host.endsWith('.instagram.com') || host === 'instagr.am') return 'instagram';
    if (
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fb.watch' ||
      host === 'fb.com' ||
      host === 'fb.me'
    ) {
      return 'facebook';
    }
    if (host === 'x.com' || host === 'twitter.com' || host.endsWith('.twitter.com') || host === 't.co') {
      return 'twitter_x';
    }
    if (
      host === 'pinterest.com' ||
      host.endsWith('.pinterest.com') ||
      host === 'pin.it' ||
      isRegionalPinterestHostname(host)
    ) {
      return 'pinterest';
    }
    if (host === 'snapchat.com' || host.endsWith('.snapchat.com')) return 'snapchat';
    if (host === 'threads.net' || host === 'threads.com' || host.endsWith('.threads.net') || host.endsWith('.threads.com')) {
      return 'threads';
    }
    if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) return 'soundcloud';
    if (host === 't.me' || host === 'telegram.me' || host === 'telegram.org') return 'telegram';
    if (host === 'cdn.discordapp.com' || host === 'media.discordapp.net' || (host === 'discord.com' && path.includes('/attachments/'))) {
      return 'discord';
    }
    if (host === 'open.spotify.com' || host === 'spotify.com' || host === 'spotify.link' || host === 'spoti.fi' || host.endsWith('.spotify.com')) {
      return 'spotify';
    }
    if (host === 'music.apple.com' || host === 'itunes.apple.com' || host === 'apple.co') return 'apple_music';
    if (host === 'deezer.com' || host.endsWith('.deezer.com') || host === 'dzr.page.link' || host === 'deezer.page.link') {
      return 'deezer';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function isCollectionUrl(urlStr: string, platform: SupportedPlatform): boolean {
  try {
    const u = new URL(urlStr);
    const path = u.pathname.toLowerCase();
    if (platform === 'spotify') return path.includes('/album/') || path.includes('/playlist/');
    if (platform === 'apple_music') {
      if (path.includes('/playlist/')) return true;
      if (path.includes('/album/') && !u.searchParams.get('i')) return true;
      return false;
    }
    if (platform === 'youtube' || platform === 'youtube_music') {
      return path === '/playlist' && Boolean(u.searchParams.get('list'));
    }
    return false;
  } catch {
    return false;
  }
}

export function isShortLinkHost(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (SHORT_LINK_HOSTS.has(host)) return true;
    if ((host === 'facebook.com' || host === 'm.facebook.com') && u.pathname.startsWith('/share/')) return true;
    return false;
  } catch {
    return false;
  }
}

export function inspectSmartLink(rawInput: string): PlatformDetectionResult | null {
  const extracted = extractUrlFromText(rawInput);
  if (!extracted) return null;
  const normalizedUrl = stripTrackingParams(extracted);
  const platform = detectPlatformFromUrl(normalizedUrl);
  return {
    platform,
    platformLabel: getPlatformLabel(platform),
    isMusicOnly: MUSIC_ONLY_PLATFORMS.has(platform),
    isCollectionLikely: isCollectionUrl(normalizedUrl, platform),
    isShortLink: isShortLinkHost(normalizedUrl),
    rawUrl: extracted,
    normalizedUrl,
  };
}

export async function expandShortLinkServer(rawUrl: string): Promise<string> {
  const stripped = stripTrackingParams(rawUrl);
  try {
    const u = new URL(stripped);
    if (u.hostname.toLowerCase() === 'youtu.be') {
      const vid = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid)) {
        const list = u.searchParams.get('list');
        return list
          ? `https://www.youtube.com/watch?v=${vid}&list=${encodeURIComponent(list)}`
          : `https://www.youtube.com/watch?v=${vid}`;
      }
    }
  } catch {
    return stripped;
  }

  if (!isShortLinkHost(stripped)) return stripped;

  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 7000);
    const {response, finalUrl} = await safeFetchWithRedirects(
      stripped,
      {
        method: 'GET',
        signal: ac.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      assertSafePublicUrl,
      8,
    );
    clearTimeout(timer);
    try {
      await response.body?.cancel();
    } catch {
      // Ignore
    }
    return stripTrackingParams(finalUrl);
  } catch {
    return stripped;
  }
}

export async function normalizeSmartLinkServer(rawInput: string): Promise<PlatformDetectionResult> {
  const extracted = extractUrlFromText(rawInput);
  if (!extracted) throw new Error('Please paste a valid media link.');
  const expanded = await expandShortLinkServer(extracted);
  const normalizedUrl = stripTrackingParams(expanded);
  const platform = detectPlatformFromUrl(normalizedUrl);
  return {
    platform,
    platformLabel: getPlatformLabel(platform),
    isMusicOnly: MUSIC_ONLY_PLATFORMS.has(platform),
    isCollectionLikely: isCollectionUrl(normalizedUrl, platform),
    isShortLink: false,
    rawUrl: extracted,
    normalizedUrl,
  };
}

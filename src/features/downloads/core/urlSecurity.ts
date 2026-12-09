import type {SignedStreamGrant} from '../types/universalDownload.types';
import {ResolveStageError} from './resolveError';
import {constantTimeEqual, verifyApiCallerGuard} from '../../shared/apiSecurity';

const PRIVATE_IPV4_PATTERNS: RegExp[] = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
];

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

const REGIONAL_PINTEREST_RE = /^(?:[a-z0-9-]+\.)*pinterest\.[a-z]{2,3}(?:\.[a-z]{2})?$/i;

const ALLOWED_MEDIA_HOST_SUFFIXES: readonly string[] = [
  'googlevideo.com',
  'ytimg.com',
  'googleusercontent.com',
  'ggpht.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'tiktokv.com',
  'tiktokv.us',
  'tiktok.com',
  'muscdn.com',
  'byteoversea.com',
  'ibyteimg.com',
  'tikwm.com',
  'cdninstagram.com',
  'fbcdn.net',
  'fbsbx.com',
  'twimg.com',
  'pinimg.com',
  'sc-cdn.net',
  'snapchat.com',
  'sndcdn.com',
  'soundcloud.com',
  'telesco.pe',
  'telegram.org',
  'cdn-telegram.org',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'mzstatic.com',
  'dzcdn.net',
  'scdn.co',
  'spotifycdn.com',
  'kavin.rocks',
  'private.coffee',
  'adminforge.de',
  'nadeko.net',
  'nerdvpn.de',
];

const ALLOWED_RESOLVE_HOST_SUFFIXES: readonly string[] = [
  'youtube.com',
  'youtu.be',
  'music.youtube.com',
  'tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'instagram.com',
  'instagr.am',
  'facebook.com',
  'fb.watch',
  'fb.com',
  'fb.me',
  'x.com',
  'twitter.com',
  't.co',
  'pinterest.com',
  'pin.it',
  'pinimg.com',
  'snapchat.com',
  'threads.net',
  'threads.com',
  'soundcloud.com',
  't.me',
  'telegram.me',
  'telegram.org',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'discord.com',
  'open.spotify.com',
  'spotify.com',
  'spotify.link',
  'spoti.fi',
  'music.apple.com',
  'itunes.apple.com',
  'apple.co',
  'mzstatic.com',
  'deezer.com',
  'deezer.page.link',
  'dzr.page.link',
  'api.song.link',
  'song.link',
  'odesli.co',
  'googlevideo.com',
];

export function isRegionalPinterestHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/\.$/, '');
  return REGIONAL_PINTEREST_RE.test(clean);
}

function isIpLiteral(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (/^\d+$/.test(clean)) return true;
  if (/^0x[0-9a-f]+$/i.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return true;
  if (isIpLiteral(h)) return true;
  for (const re of PRIVATE_IPV4_PATTERNS) {
    if (re.test(h)) return true;
  }
  return false;
}

function matchesHostSuffixList(hostname: string, suffixes: readonly string[]): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  for (const suffix of suffixes) {
    if (h === suffix || h.endsWith(`.${suffix}`)) {
      return true;
    }
  }
  return false;
}

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    out += code < 32 || code === 127 ? ' ' : input[i];
  }
  return out;
}

export function assertSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ResolveStageError({
      message: 'Invalid URL format.',
      stage: 'validation',
      errorCode: 'INVALID_URL_FORMAT',
      httpStatus: 400,
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new ResolveStageError({
      message: 'Only HTTPS URLs are permitted.',
      stage: 'allowlist',
      errorCode: 'HTTPS_REQUIRED',
      httpStatus: 400,
    });
  }
  if (parsed.username || parsed.password) {
    throw new ResolveStageError({
      message: 'URLs with embedded credentials are not allowed.',
      stage: 'allowlist',
      errorCode: 'CREDENTIALS_BLOCKED',
      httpStatus: 400,
    });
  }
  if (isBlockedPrivateHost(parsed.hostname)) {
    throw new ResolveStageError({
      message: 'Private or internal network addresses are blocked.',
      stage: 'allowlist',
      errorCode: 'PRIVATE_NETWORK_BLOCKED',
      httpStatus: 403,
    });
  }
  return parsed;
}

export function assertAllowedResolveUrl(rawUrl: string): URL {
  const parsed = assertSafePublicUrl(rawUrl);
  if (
    !matchesHostSuffixList(parsed.hostname, ALLOWED_RESOLVE_HOST_SUFFIXES) &&
    !isRegionalPinterestHostname(parsed.hostname)
  ) {
    throw new ResolveStageError({
      message: `Unsupported or disallowed host: ${parsed.hostname}`,
      stage: 'allowlist',
      errorCode: 'HOST_NOT_ALLOWLISTED',
      httpStatus: 400,
    });
  }
  return parsed;
}

export function assertAllowedMediaUrl(rawUrl: string): URL {
  const parsed = assertSafePublicUrl(rawUrl);
  if (!matchesHostSuffixList(parsed.hostname, ALLOWED_MEDIA_HOST_SUFFIXES)) {
    throw new ResolveStageError({
      message: `Upstream media host is not allowlisted: ${parsed.hostname}`,
      stage: 'stream_sign',
      errorCode: 'MEDIA_HOST_NOT_ALLOWLISTED',
      httpStatus: 422,
    });
  }
  return parsed;
}

export async function safeFetchWithRedirects(
  initialUrl: string,
  init: RequestInit,
  validator: (u: string) => URL,
  maxRedirects = 8,
  timeoutMs = 25_000,
): Promise<{response: Response; finalUrl: string}> {
  let currentUrl = validator(initialUrl).toString();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const hopController = new AbortController();
    const timer = setTimeout(() => hopController.abort(), timeoutMs);
    const parentSignal = init.signal;
    const onParentAbort = () => hopController.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        clearTimeout(timer);
        throw new Error('Request aborted');
      }
      parentSignal.addEventListener('abort', onParentAbort, {once: true});
    }

    let resp: Response;
    try {
      resp = await fetch(currentUrl, {
        ...init,
        signal: hopController.signal,
        redirect: 'manual',
      });
    } finally {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) {
        return {response: resp, finalUrl: currentUrl};
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = validator(nextUrl).toString();
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore
      }
      continue;
    }
    return {response: resp, finalUrl: currentUrl};
  }
  throw new ResolveStageError({
    message: 'Too many redirects while resolving upstream media.',
    stage: 'url_normalize',
    errorCode: 'REDIRECT_LIMIT_EXCEEDED',
    httpStatus: 502,
  });
}

let cachedRuntimeSecret: Uint8Array | null = null;
let cachedCryptoKey: CryptoKey | null = null;

function getRuntimeSecretBytes(envSecret?: string): Uint8Array {
  const configured =
    envSecret ||
    (typeof process !== 'undefined' && process.env ? process.env['DOWNLOAD_PROXY_SECRET'] : undefined);
  if (configured && configured.trim().length >= 16) {
    return new TextEncoder().encode(configured.trim());
  }
  if (!cachedRuntimeSecret) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    cachedRuntimeSecret = buf;
  }
  return cachedRuntimeSecret;
}

async function getSigningKey(envSecret?: string): Promise<CryptoKey> {
  if (cachedCryptoKey && !envSecret) return cachedCryptoKey;
  const secretBytes = getRuntimeSecretBytes(envSecret);
  const keyBuf = secretBytes.buffer.slice(
    secretBytes.byteOffset,
    secretBytes.byteOffset + secretBytes.byteLength,
  ) as ArrayBuffer;
  const key = await crypto.subtle.importKey(
    'raw',
    keyBuf,
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign', 'verify'],
  );
  if (!envSecret) cachedCryptoKey = key;
  return key;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function signStreamGrant(
  grant: Omit<SignedStreamGrant, 'exp'>,
  ttlSeconds = 300,
  envSecret?: string,
): Promise<string> {
  assertAllowedMediaUrl(grant.url);
  if (grant.audioUrl) {
    assertAllowedMediaUrl(grant.audioUrl);
  }

  const fullGrant: SignedStreamGrant = {
    ...grant,
    fileName: sanitizeFileNameSegment(grant.fileName),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadBytes = new TextEncoder().encode(JSON.stringify(fullGrant));
  const payloadB64 = toBase64Url(payloadBytes);
  const key = await getSigningKey(envSecret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyStreamGrant(
  token: string,
  envSecret?: string,
  expectedClientFp?: string,
): Promise<SignedStreamGrant | null> {
  if (!token || typeof token !== 'string' || token.length > 12_000) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await getSigningKey(envSecret);
    const sigBytes = fromBase64Url(sigB64);
    const sigBuf = sigBytes.buffer.slice(
      sigBytes.byteOffset,
      sigBytes.byteOffset + sigBytes.byteLength,
    ) as ArrayBuffer;
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBuf,
      new TextEncoder().encode(payloadB64),
    );
    if (!valid) return null;

    const jsonStr = new TextDecoder().decode(fromBase64Url(payloadB64));
    const parsed = JSON.parse(jsonStr) as SignedStreamGrant;
    if (!parsed || typeof parsed.url !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (parsed.fp && expectedClientFp && !constantTimeEqual(parsed.fp, expectedClientFp)) {
      return null;
    }

    assertAllowedMediaUrl(parsed.url);
    if (parsed.audioUrl) {
      assertAllowedMediaUrl(parsed.audioUrl);
    }
    return parsed;
  } catch {
    return null;
  }
}

export function sanitizeFileNameSegment(raw: string, maxLen = 110): string {
  const cleaned = stripControlChars(raw || '')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, maxLen)
    .trim();
  return cleaned || 'A7 Music Media';
}

export function isAllowedClientOrigin(request: Request): boolean {
  return verifyApiCallerGuard(request).ok;
}

/**
 * Shared Edge & Node API Security Guard for A7 Music Web (`/api/*`).
 *
 * Defense-in-depth layers compatible with both Cloudflare Pages Functions (Web Standard)
 * and Angular SSR Express (`server.ts`):
 * 1. Strict Same-Origin + Fetch Metadata (`Sec-Fetch-Site` + `Origin` / `Referer`) verification
 *    that immediately rejects raw `curl`, headless scrapers, AI agents, and cross-site callers.
 * 2. Client IP + User-Agent SHA-256 fingerprinting for short-lived HMAC stream token binding.
 * 3. Optional Cloudflare Turnstile silent token verification (`TURNSTILE_SECRET_KEY`).
 * 4. Zero-RAM streaming byte-cap (`TransformStream`) to prevent bandwidth/DoS exhaustion.
 */

const AUTOMATED_AGENT_PATTERNS: readonly RegExp[] = [
  /\bcurl\//i,
  /\bwget\//i,
  /\bpython-requests\b/i,
  /\bpython-urllib\b/i,
  /\bhttpx\b/i,
  /\baiohttp\b/i,
  /\bscrapy\b/i,
  /\bgo-http-client\b/i,
  /\blibwww-perl\b/i,
  /\bokhttp\b/i,
  /\bjava\/\d/i,
  /\baxios\/\d/i,
  /\bnode-fetch\b/i,
  /\bundici\b/i,
  /\bhttpie\b/i,
  /\bpowershell\b/i,
  /\bpostmanruntime\b/i,
  /\binsomnia\b/i,
];

export const API_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export interface CallerGuardResult {
  ok: boolean;
  reason?: string;
}

export interface CallerGuardOptions {
  /** Allow GET/HEAD requests carrying matching Referer or Sec-Fetch-Site: same-origin without Origin */
  allowSameOriginGet?: boolean;
}

export function isAllowedClientHost(
  hostname: string,
  reqHostname: string,
  forwardedHostname?: string,
): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  const r = reqHostname.toLowerCase().replace(/\.$/, '');
  const f = (forwardedHostname ?? '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  return (
    h === r ||
    (Boolean(f) && h === f) ||
    h === 'music.a7guide.click' ||
    h.endsWith('.a7guide.click') ||
    h.endsWith('.pages.dev') ||
    h.endsWith('.run.app') ||
    h.endsWith('.usercontent.goog') ||
    h.endsWith('.googleusercontent.com') ||
    h === 'localhost' ||
    h === '127.0.0.1'
  );
}

function parseHeaderHostname(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  return 'local';
}

/**
 * Verifies that an `/api/*` request originates from our own browser app rather than
 * an external site, CLI (`curl`), scraper, or automated AI agent.
 */
export function verifyApiCallerGuard(
  request: Request,
  options?: CallerGuardOptions,
): CallerGuardResult {
  const ua = request.headers.get('user-agent')?.trim() ?? '';
  if (!ua || AUTOMATED_AGENT_PATTERNS.some((re) => re.test(ua))) {
    return {ok: false, reason: 'AUTOMATED_CLIENT_BLOCKED'};
  }

  const reqUrl = new URL(request.url);
  const rawFwdHost =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase() || '';
  const fwdHostname = rawFwdHost.replace(/:\d+$/, '');

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase() ?? '';
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site') {
    return {ok: false, reason: 'CROSS_SITE_FETCH_BLOCKED'};
  }

  const originHeader = request.headers.get('origin');
  const refererHeader = request.headers.get('referer');

  let originValid = false;
  if (originHeader) {
    const originHost = parseHeaderHostname(originHeader);
    if (!originHost || !isAllowedClientHost(originHost, reqUrl.hostname, fwdHostname)) {
      return {ok: false, reason: 'ORIGIN_MISMATCH'};
    }
    originValid = true;
  }

  let refererValid = false;
  if (refererHeader) {
    const refHost = parseHeaderHostname(refererHeader);
    if (!refHost || !isAllowedClientHost(refHost, reqUrl.hostname, fwdHostname)) {
      return {ok: false, reason: 'REFERER_MISMATCH'};
    }
    refererValid = true;
  }

  const method = request.method.toUpperCase();
  const isStateChanging = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';

  if (isStateChanging) {
    // State-changing / expensive endpoints MUST provide explicit browser same-origin proof
    if (originValid || (secFetchSite === 'same-origin' && refererValid)) {
      return {ok: true};
    }
    return {ok: false, reason: 'MISSING_SAME_ORIGIN_PROOF'};
  }

  // GET / HEAD (includes <video>, <audio>, <img>, and fetch calls from the SPA)
  const allowGet = options?.allowSameOriginGet ?? true;
  if (allowGet && (originValid || refererValid || secFetchSite === 'same-origin')) {
    return {ok: true};
  }

  return {ok: false, reason: 'MISSING_BROWSER_CONTEXT'};
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Produces a privacy-preserving 128-bit SHA-256 fingerprint binding a signed stream grant
 * to the caller's Cloudflare IP (`CF-Connecting-IP`) and browser `User-Agent`.
 */
export async function computeClientFingerprint(request: Request): Promise<string> {
  const ip = extractClientIp(request);
  const ua = (request.headers.get('user-agent') ?? '').trim().slice(0, 160);
  const raw = new TextEncoder().encode(`a7fp::v1::${ip}::${ua}`);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return bytesToBase64Url(new Uint8Array(digest).subarray(0, 16));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Optional Cloudflare Turnstile server-side verification.
 * Active automatically whenever `TURNSTILE_SECRET_KEY` is configured in Cloudflare Secrets / env.
 */
export async function verifyOptionalTurnstile(
  request: Request,
  secretKey?: string,
): Promise<CallerGuardResult> {
  const secret = secretKey?.trim();
  if (!secret) {
    return {ok: true};
  }

  const token = request.headers.get('x-turnstile-token')?.trim() ?? '';
  if (!token || token.length > 2048) {
    return {ok: false, reason: 'TURNSTILE_TOKEN_REQUIRED'};
  }

  try {
    const form = new URLSearchParams();
    form.set('secret', secret);
    form.set('response', token);
    const ip = extractClientIp(request);
    if (ip && ip !== 'local') {
      form.set('remoteip', ip);
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4000);
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: form.toString(),
      signal: ac.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      return {ok: false, reason: 'TURNSTILE_VERIFY_FAILED'};
    }
    const data = (await resp.json()) as {success?: boolean};
    return data.success ? {ok: true} : {ok: false, reason: 'TURNSTILE_REJECTED'};
  } catch {
    return {ok: false, reason: 'TURNSTILE_TIMEOUT'};
  }
}

/**
 * Zero-RAM byte-capped stream passthrough to prevent upstream DoS / bandwidth exhaustion.
 */
export function createCappedByteStream(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  let transferred = 0;
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      transferred += chunk.byteLength;
      if (transferred > maxBytes) {
        controller.error(new Error(`Stream exceeded maximum allowed size (${maxBytes} bytes).`));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  return source.pipeThrough(transform);
}

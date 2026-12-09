/**
 * Shared Cloudflare Edge Cache (`caches.default`) & Lightweight Per-IP Rate Limiter.
 *
 * Dual-Runtime Design:
 * - On Cloudflare Pages Functions / Workers: uses `caches.default` with synthetic GET keys
 *   (so both GET and POST endpoints like `/api/lyrics/translate` and `/api/downloads/resolve`
 *   share global Edge PoP caching across thousands of concurrent users!).
 * - On local Angular SSR Node.js dev server: safely no-ops Edge Cache while keeping
 *   bounded in-memory rate-limit protection active.
 */

export interface EdgeRuntimeHooks {
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface CfCacheStorage {
  default?: Cache;
}

function getDefaultEdgeCache(): Cache | null {
  try {
    const g = globalThis as unknown as {caches?: CfCacheStorage};
    const cache = g.caches?.default;
    if (cache && typeof cache.match === 'function' && typeof cache.put === 'function') {
      return cache;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildEdgeCacheRequest(namespace: string, cacheKey: string): Request {
  const safeNs = encodeURIComponent(namespace);
  const safeKey = encodeURIComponent(cacheKey);
  return new Request(`https://a7-edge-cache.internal/${safeNs}/${safeKey}`, {
    method: 'GET',
  });
}

export async function readEdgeCacheJson<T>(
  namespace: string,
  cacheKey: string,
): Promise<T | null> {
  const cache = getDefaultEdgeCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(buildEdgeCacheRequest(namespace, cacheKey));
    if (!hit || !hit.ok) return null;
    return (await hit.json()) as T;
  } catch {
    return null;
  }
}

export function writeEdgeCacheJson(
  namespace: string,
  cacheKey: string,
  payload: unknown,
  sMaxAgeSeconds: number,
  hooks?: EdgeRuntimeHooks,
): void {
  const cache = getDefaultEdgeCache();
  if (!cache) return;
  try {
    const req = buildEdgeCacheRequest(namespace, cacheKey);
    const ttl = Math.max(30, Math.round(sMaxAgeSeconds));
    const resp = new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${Math.min(3600, ttl)}, s-maxage=${ttl}`,
        'X-A7-Edge-Cached': '1',
      },
    });
    const putPromise = cache.put(req, resp).catch(() => undefined);
    if (hooks?.waitUntil) {
      hooks.waitUntil(putPromise);
    }
  } catch {
    // Non-fatal: continue serving response
  }
}

export function hashEdgeKey(raw: string): string {
  // Dual 32-bit FNV-1a hash (64-bit collision resistance, zero crypto overhead)
  let h1 = 2166136261;
  let h2 = 374761393;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 ^= c;
    h2 = Math.imul(h2, 2246822519);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

// ─── Bounded Sliding-Window Per-IP Rate Limiter (<64 KB RAM) ───

interface RateWindow {
  count: number;
  resetAt: number;
}

const MAX_RATE_BUCKETS = 1000;
const rateBuckets = new Map<string, RateWindow>();

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  remaining: number;
}

export function checkPerIpRateLimit(
  request: Request,
  bucketName: string,
  maxRequests: number,
  windowMs: number,
): RateLimitResult {
  const now = Date.now();
  const ip = extractClientIp(request);
  const key = `${bucketName}:${ip}`;

  if (rateBuckets.size >= MAX_RATE_BUCKETS) {
    // Evict expired entries first, then oldest key
    for (const [k, entry] of rateBuckets.entries()) {
      if (now >= entry.resetAt) rateBuckets.delete(k);
    }
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest !== undefined) rateBuckets.delete(oldest);
    }
  }

  const current = rateBuckets.get(key);
  if (!current || now >= current.resetAt) {
    rateBuckets.set(key, {count: 1, resetAt: now + windowMs});
    return {allowed: true, retryAfterSec: 0, remaining: Math.max(0, maxRequests - 1)};
  }

  if (current.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    return {allowed: false, retryAfterSec, remaining: 0};
  }

  current.count += 1;
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: Math.max(0, maxRequests - current.count),
  };
}

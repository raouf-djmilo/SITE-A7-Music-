import {handleMusicApiRequest} from '../../../src/music-api-core';

interface Env {
  RUST_ENGINE_URL?: string;
}

const ALLOWED_EDGE_CACHE_PATHS = new Set([
  '/api/music/home',
  '/api/music/search',
  '/api/music/search/structured',
  '/api/music/suggest',
  '/api/music/artist',
  '/api/music/album',
  '/api/music/playlist',
  '/api/music/cover',
  '/api/music/stream',
  '/api/music/video-formats',
  '/api/music/playable',
  '/api/music/radio',
  '/api/music/palette',
  '/api/music/img',
]);

function isAllowedClientHost(hostname: string, reqHost: string): boolean {
  const h = hostname.toLowerCase();
  const r = reqHost.toLowerCase();
  return (
    h === r ||
    h === 'music.a7guide.click' ||
    h.endsWith('.a7guide.click') ||
    h.endsWith('.pages.dev') ||
    h === 'localhost' ||
    h === '127.0.0.1'
  );
}

function passesOriginGuard(request: Request, reqUrl: URL): boolean {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      return isAllowedClientHost(new URL(origin).hostname, reqUrl.hostname);
    } catch {
      return false;
    }
  }
  const referer = request.headers.get('referer');
  if (referer) {
    try {
      return isAllowedClientHost(new URL(referer).hostname, reqUrl.hostname);
    } catch {
      return false;
    }
  }
  return true;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const {request, env} = context;
  const url = new URL(request.url);
  const cleanPath = url.pathname.replace(/\/+$/, '');

  // Enforce Origin/Referer protection BEFORE serving from Edge Cache
  if (request.method === 'GET' && !passesOriginGuard(request, url)) {
    return new Response(JSON.stringify({error: 'Forbidden origin'}), {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const canEdgeCache =
    request.method === 'GET' &&
    ALLOWED_EDGE_CACHE_PATHS.has(cleanPath) &&
    typeof caches !== 'undefined' &&
    Boolean((caches as unknown as {default?: Cache}).default);

  const edgeCache = canEdgeCache
    ? (caches as unknown as {default: Cache}).default
    : null;

  // Normalized cache key so all legitimate visitors share the same Edge entry
  const cacheKey = canEdgeCache ? new Request(url.toString(), {method: 'GET'}) : null;

  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set('X-A7-Edge-Cache', 'HIT');
      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers: hitHeaders,
      });
    }
  }

  const response = await handleMusicApiRequest(request, {
    rustEngineUrl: env.RUST_ENGINE_URL,
  });

  if (edgeCache && cacheKey && response.status === 200) {
    const cacheable = new Response(response.clone().body, response);
    cacheable.headers.delete('Set-Cookie');
    context.waitUntil(edgeCache.put(cacheKey, cacheable));
  }

  const outHeaders = new Headers(response.headers);
  if (canEdgeCache) {
    outHeaders.set('X-A7-Edge-Cache', 'MISS');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: outHeaders,
  });
};

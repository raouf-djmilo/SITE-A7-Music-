import {handleMusicApiRequest} from '../../../src/music-api-core';
import {API_SECURITY_HEADERS, verifyApiCallerGuard} from '../../../src/features/shared/apiSecurity';

interface Env {
  RUST_ENGINE_URL?: string;
  DOWNLOAD_PROXY_SECRET?: string;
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

export const onRequest: PagesFunction<Env> = async (context) => {
  const {request, env} = context;
  const url = new URL(request.url);
  const cleanPath = url.pathname.replace(/\/+$/, '');

  // Enforce strict Origin + Sec-Fetch-Site + Anti-Bot guard BEFORE serving from Edge Cache
  const callerCheck = verifyApiCallerGuard(request);
  if (!callerCheck.ok) {
    return new Response(
      JSON.stringify({error: 'Forbidden origin', code: callerCheck.reason || 'ORIGIN_NOT_ALLOWED'}),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...API_SECURITY_HEADERS,
        },
      },
    );
  }

  // Never share Edge Cache entries when caller-bound signed stream URLs are included
  const hasCallerBoundStreams = url.searchParams.get('includeStreams') === '1';

  const canEdgeCache =
    request.method === 'GET' &&
    !hasCallerBoundStreams &&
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
    downloadProxySecret: env.DOWNLOAD_PROXY_SECRET,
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

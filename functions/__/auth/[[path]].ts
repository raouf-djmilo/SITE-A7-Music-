/**
 * Official Firebase custom authDomain reverse proxy (`/__/auth/*`).
 *
 * Keeps `authDomain: 'music.a7guide.click'` and iOS/Android Google Sign-In
 * (`https://music.a7guide.click/__/auth/handler`) working 100% transparently
 * while the domain is hosted on Cloudflare Pages instead of Firebase Hosting.
 */
const FIREBASE_AUTH_ORIGIN = 'https://a7-music-app-dz.firebaseapp.com';

const ALLOWED_FORWARD_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'user-agent',
];

export const onRequest: PagesFunction = async (context) => {
  const {request} = context;
  const incomingUrl = new URL(request.url);
  const targetUrl = `${FIREBASE_AUTH_ORIGIN}${incomingUrl.pathname}${incomingUrl.search}`;

  const forwardHeaders = new Headers();
  for (const name of ALLOWED_FORWARD_HEADERS) {
    const val = request.headers.get(name);
    if (val) {
      forwardHeaders.set(name, val);
    }
  }

  const forwardedHost =
    incomingUrl.hostname === '127.0.0.1' || incomingUrl.hostname === 'localhost'
      ? 'music.a7guide.click'
      : incomingUrl.host;
  forwardHeaders.set('X-Forwarded-Host', forwardedHost);
  forwardHeaders.set('X-Forwarded-Proto', 'https');

  const init: RequestInit = {
    method: request.method,
    headers: forwardHeaders,
    redirect: 'manual',
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
  }

  const upstream = await fetch(targetUrl, init);
  const respHeaders = new Headers(upstream.headers);

  if (!respHeaders.has('Cache-Control')) {
    respHeaders.set('Cache-Control', 'no-store');
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  });
};

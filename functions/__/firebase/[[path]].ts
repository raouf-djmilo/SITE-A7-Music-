/**
 * Official Firebase Hosting reserved `/__/firebase/*` reverse proxy.
 */
const FIREBASE_ORIGIN = 'https://a7-music-app-dz.firebaseapp.com';

export const onRequest: PagesFunction = async (context) => {
  const {request} = context;
  const incomingUrl = new URL(request.url);
  const targetUrl = `${FIREBASE_ORIGIN}${incomingUrl.pathname}${incomingUrl.search}`;

  const upstream = await fetch(targetUrl, {
    method: request.method,
    redirect: 'manual',
  });

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers,
  });
};

import {handleDownloadsApiRequest} from '../../../src/app/api/downloads';

interface Env {
  DOWNLOAD_PROXY_SECRET?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  return handleDownloadsApiRequest(context.request, {
    downloadProxySecret: context.env.DOWNLOAD_PROXY_SECRET,
    turnstileSecretKey: context.env.TURNSTILE_SECRET_KEY,
    waitUntil: (p) => context.waitUntil(p),
  });
};

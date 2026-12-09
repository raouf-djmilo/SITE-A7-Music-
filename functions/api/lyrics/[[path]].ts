import {handleLyricsApiRequest} from '../../../src/features/lyrics/lyricsApi';

interface Env {
  TURNSTILE_SECRET_KEY?: string;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  return handleLyricsApiRequest(context.request, {
    turnstileSecretKey: context.env.TURNSTILE_SECRET_KEY,
    waitUntil: (p) => context.waitUntil(p),
  });
};

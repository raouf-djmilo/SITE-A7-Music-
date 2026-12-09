import {handleDownloadsResolve, type DownloadsApiEnv} from './resolve.handler';
import {handleDownloadsStream} from './stream.handler';

export type {DownloadsApiEnv};

export async function handleDownloadsApiRequest(
  request: Request,
  env?: DownloadsApiEnv,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/downloads\/?/, '').replace(/\/+$/, '');

  if (path === 'resolve') return handleDownloadsResolve(request, env);
  if (path === 'stream') return handleDownloadsStream(request, env);

  return new Response(
    JSON.stringify({
      error: `Unknown downloads API route: /api/downloads/${path}`,
      message: `Unknown downloads API route: /api/downloads/${path}`,
      errorCode: 'ROUTE_NOT_FOUND',
      stage: 'validation',
      httpStatus: 404,
    }),
    {
      status: 404,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

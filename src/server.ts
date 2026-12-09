import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import type {ReadableStream as NodeWebReadableStream} from 'node:stream/web';
import {Agent, setGlobalDispatcher} from 'undici';

import {handleMusicApiRequest} from './music-api-core';
import {handleDownloadsApiRequest} from './app/api/downloads';
import {handleLyricsApiRequest} from './features/lyrics/lyricsApi';
import {API_SECURITY_HEADERS, verifyApiCallerGuard} from './features/shared/apiSecurity';

// ─── Persistent HTTP/2 + Keep-Alive Connection Pool (eliminates per-track TLS handshakes) ───
setGlobalDispatcher(
  new Agent({
    allowH2: true,
    keepAliveTimeout: 30_000,
    keepAliveMaxTimeout: 120_000,
    connections: 64,
    pipelining: 1,
    connect: {timeout: 8_000},
  }),
);

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
app.set('trust proxy', true);

const angularApp = new AngularNodeAppEngine({
  trustProxyHeaders: [
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-port',
  ],
});

function buildExternalRequestUrl(req: express.Request): string {
  const rawProto = req.headers['x-forwarded-proto'];
  const firstProto = (Array.isArray(rawProto) ? rawProto[0] : rawProto)
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  const protocol =
    firstProto === 'https' || firstProto === 'http' ? firstProto : req.protocol || 'http';

  const rawFwdHost = req.headers['x-forwarded-host'];
  const firstFwdHost = (Array.isArray(rawFwdHost) ? rawFwdHost[0] : rawFwdHost)
    ?.split(',')[0]
    ?.trim();
  const candidateHost = firstFwdHost || req.get('host') || 'localhost:3000';
  const safeHost = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(candidateHost)
    ? candidateHost
    : req.get('host') || 'localhost:3000';

  return `${protocol}://${safeHost}${req.originalUrl}`;
}

async function dispatchDownloadsApi(req: express.Request, res: express.Response): Promise<void> {
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    const fullUrl = buildExternalRequestUrl(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') {
        headers.set(k, v);
      } else if (Array.isArray(v)) {
        headers.set(k, v.join(', '));
      }
    }

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const rawBody: ArrayBuffer | undefined =
      hasBody && Buffer.isBuffer(req.body)
        ? (req.body.buffer.slice(
            req.body.byteOffset,
            req.body.byteOffset + req.body.byteLength,
          ) as ArrayBuffer)
        : undefined;

    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body: rawBody,
      signal: abortController.signal,
    });

    const webRes = await handleDownloadsApiRequest(webReq, {
      downloadProxySecret: process.env['DOWNLOAD_PROXY_SECRET'],
      turnstileSecretKey: process.env['TURNSTILE_SECRET_KEY'],
    });

    res.status(webRes.status);
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    if (webRes.body) {
      const nodeStream = Readable.fromWeb(webRes.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).json({
            error: 'Upstream media stream interrupted.',
            message: 'Upstream media stream interrupted.',
            errorCode: 'STREAM_PIPE_ERROR',
            stage: 'stream_proxy',
            httpStatus: 502,
          });
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Downloads API internal error';
    if (!res.headersSent) {
      res.status(502).json({
        error: msg,
        message: msg,
        errorCode: 'SERVER_DISPATCH_ERROR',
        stage: 'network',
        httpStatus: 502,
      });
    } else {
      res.end();
    }
  }
}

// ─── Universal Smart Link & Collection Downloader API (Zero-Disk Stream Proxy) ───
// Registered explicitly BEFORE static assets & Angular SSR catch-all so responses are ALWAYS JSON/stream.
const rawDownloadsBody = express.raw({type: '*/*', limit: '64kb'});
app.post('/api/downloads/resolve', rawDownloadsBody, dispatchDownloadsApi);
app.get('/api/downloads/stream', dispatchDownloadsApi);
app.head('/api/downloads/stream', dispatchDownloadsApi);
app.all('/api/downloads/*splat', rawDownloadsBody, dispatchDownloadsApi);
app.all('/api/downloads', rawDownloadsBody, dispatchDownloadsApi);

// ─── Tier 3 Synced Lyrics Fallback & Contextual Batch Translation API ───
const rawLyricsBody = express.raw({type: '*/*', limit: '64kb'});
app.all('/api/lyrics/*splat', rawLyricsBody, async (req, res) => {
  try {
    const fullUrl = buildExternalRequestUrl(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const rawBody: ArrayBuffer | undefined =
      hasBody && Buffer.isBuffer(req.body)
        ? (req.body.buffer.slice(
            req.body.byteOffset,
            req.body.byteOffset + req.body.byteLength,
          ) as ArrayBuffer)
        : undefined;
    const webReq = new Request(fullUrl, {method: req.method, headers, body: rawBody});
    const webRes = await handleLyricsApiRequest(webReq, {
      turnstileSecretKey: process.env['TURNSTILE_SECRET_KEY'],
    });
    res.status(webRes.status);
    webRes.headers.forEach((value, key) => res.setHeader(key, value));
    res.send(await webRes.text());
  } catch {
    if (!res.headersSent) {
      res.status(502).json({error: 'Lyrics API error'});
    }
  }
});

// ─── A7 Music Engine API (Shared Web-Standard Core — true O(1) RAM streaming for audio & video) ───
app.all('/api/music/*splat', async (req, res) => {
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    const fullUrl = buildExternalRequestUrl(req);

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') {
        headers.set(k, v);
      } else if (Array.isArray(v)) {
        headers.set(k, v.join(', '));
      }
    }

    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      signal: abortController.signal,
    });

    const callerCheck = verifyApiCallerGuard(webReq);
    if (!callerCheck.ok) {
      for (const [hk, hv] of Object.entries(API_SECURITY_HEADERS)) {
        res.setHeader(hk, hv);
      }
      res.status(403).json({
        error: 'Forbidden origin',
        code: callerCheck.reason || 'ORIGIN_NOT_ALLOWED',
      });
      return;
    }

    const webRes = await handleMusicApiRequest(webReq, {
      rustEngineUrl: process.env['RUST_ENGINE_URL'],
      downloadProxySecret: process.env['DOWNLOAD_PROXY_SECRET'],
    });

    res.status(webRes.status);
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    if (webRes.body) {
      const nodeStream = Readable.fromWeb(webRes.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch {
    if (!res.headersSent) {
      res.status(502).json({error: 'Music API error'});
    } else {
      res.end();
    }
  }
});

app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);

app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
    .catch(next);
});

if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, (error) => {
    if (error) {
      throw error;
    }
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

export const reqHandler = createNodeRequestHandler(app);

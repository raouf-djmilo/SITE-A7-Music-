import type {
  SignedStreamGrant,
  UpstreamRequestHeaders,
} from '../../../features/downloads/types/universalDownload.types';
import {
  assertAllowedMediaUrl,
  isAllowedClientOrigin,
  safeFetchWithRedirects,
  sanitizeFileNameSegment,
  signStreamGrant,
  verifyStreamGrant,
} from '../../../features/downloads/core/urlSecurity';
import {
  createDemuxedM4aResponse,
  createFragmentedMp4MuxResponse,
  createStandardM4aFromDashResponse,
} from '../../../mp4-stream-muxer';
import {checkPerIpRateLimit} from '../../../features/shared/edgeCache';
import {
  API_SECURITY_HEADERS,
  computeClientFingerprint,
  createCappedByteStream,
} from '../../../features/shared/apiSecurity';
import type {DownloadsApiEnv} from './resolve.handler';

const MAX_STREAM_BYTES = 260 * 1024 * 1024; // 260 MB hard stream size cap (Anti-DoS)

function buildUpstreamHeaders(h: UpstreamRequestHeaders): Record<string, string> {
  const out: Record<string, string> = {
    'User-Agent':
      h.userAgent ||
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    Accept: h.accept || '*/*',
    'Accept-Encoding': 'identity',
  };
  if (h.referer) out['Referer'] = h.referer;
  if (h.origin) out['Origin'] = h.origin;
  return out;
}

function buildContentDisposition(fileName: string, ext: string): string {
  const base = sanitizeFileNameSegment(fileName.replace(/\.[a-z0-9]{2,5}$/i, ''), 110);
  const full = `${base}.${ext}`;
  const asciiFallback = full.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, "'");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(full)}`;
}

async function probeUpstreamContentLength(
  url: string,
  headers: Record<string, string>,
): Promise<number> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    const {response} = await safeFetchWithRedirects(
      url,
      {
        method: 'GET',
        signal: ac.signal,
        headers: {...headers, Range: 'bytes=0-0'},
      },
      assertAllowedMediaUrl,
      4,
    );
    clearTimeout(timer);
    try {
      await response.body?.cancel();
    } catch {
      // Ignore
    }
    const cr = response.headers.get('content-range');
    if (cr) {
      const m = cr.match(/\/(\d+)$/);
      if (m?.[1]) return Number.parseInt(m[1], 10);
    }
    const cl = response.headers.get('content-length');
    if (cl) {
      const parsed = Number.parseInt(cl, 10);
      if (Number.isFinite(parsed) && parsed > 1) return parsed;
    }
    return 0;
  } catch {
    return 0;
  }
}

async function handleMuxMode(
  grant: SignedStreamGrant,
  extraHeaders: Record<string, string>,
): Promise<Response> {
  if (!grant.audioUrl) {
    return new Response(JSON.stringify({error: 'Missing audio track for muxing.'}), {
      status: 400,
      headers: {'Content-Type': 'application/json'},
    });
  }

  const videoHeaders = buildUpstreamHeaders(grant.headers);
  const audioHeaders = buildUpstreamHeaders(grant.audioHeaders ?? grant.headers);

  const [videoLen, audioLen] = await Promise.all([
    grant.videoContentLength && grant.videoContentLength > 0
      ? Promise.resolve(grant.videoContentLength)
      : probeUpstreamContentLength(grant.url, videoHeaders),
    grant.audioContentLength && grant.audioContentLength > 0
      ? Promise.resolve(grant.audioContentLength)
      : probeUpstreamContentLength(grant.audioUrl, audioHeaders),
  ]);

  if (videoLen > 0 && audioLen > 0) {
    const muxed = await createFragmentedMp4MuxResponse(
      grant.url,
      videoHeaders,
      videoLen,
      grant.audioUrl,
      audioHeaders,
      audioLen,
      grant.fileName,
      extraHeaders,
    );
    if (muxed) return muxed;
  }

  return new Response(
    JSON.stringify({error: 'Unable to mux this high-resolution stream. Try another quality.'}),
    {status: 502, headers: {'Content-Type': 'application/json'}},
  );
}

async function handleDemuxM4aMode(
  grant: SignedStreamGrant,
  clientRange: string | null,
  extraHeaders: Record<string, string>,
): Promise<Response> {
  const sourceHeaders = buildUpstreamHeaders(grant.headers);
  const sourceLen =
    grant.audioContentLength && grant.audioContentLength > 0
      ? grant.audioContentLength
      : await probeUpstreamContentLength(grant.url, sourceHeaders);

  if (sourceLen > 0) {
    const demuxed = await createDemuxedM4aResponse(
      grant.url,
      sourceHeaders,
      sourceLen,
      clientRange,
      grant.fileName,
      extraHeaders,
    );
    if (demuxed) return demuxed;
  }

  return new Response(
    JSON.stringify({error: 'Unable to extract pure M4A audio from this source.'}),
    {status: 502, headers: {'Content-Type': 'application/json'}},
  );
}

async function handleHlsAudioMode(
  grant: SignedStreamGrant,
  extraHeaders: Record<string, string>,
): Promise<Response> {
  const upstreamHeaders = buildUpstreamHeaders(grant.headers);
  const {response: m3u8Resp, finalUrl} = await safeFetchWithRedirects(
    grant.url,
    {method: 'GET', headers: upstreamHeaders},
    assertAllowedMediaUrl,
    4,
  );
  if (!m3u8Resp.ok) {
    return new Response(
      JSON.stringify({error: `HLS playlist returned HTTP ${m3u8Resp.status}`}),
      {status: 502, headers: {'Content-Type': 'application/json'}},
    );
  }
  const text = await m3u8Resp.text();
  const baseUrl = new URL(finalUrl);
  const segments: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      const uriMatch = line.match(/URI="([^"]+)"/);
      if (uriMatch?.[1]) {
        const resolved = new URL(uriMatch[1], baseUrl).toString();
        assertAllowedMediaUrl(resolved);
        segments.push(resolved);
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    const resolved = new URL(line, baseUrl).toString();
    assertAllowedMediaUrl(resolved);
    segments.push(resolved);
    if (segments.length >= 240) break;
  }

  if (segments.length === 0) {
    return new Response(
      JSON.stringify({error: 'HLS audio playlist contained no playable segments.'}),
      {status: 502, headers: {'Content-Type': 'application/json'}},
    );
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let totalBytes = 0;
      try {
        for (const segUrl of segments) {
          const {response: segResp} = await safeFetchWithRedirects(
            segUrl,
            {method: 'GET', headers: upstreamHeaders},
            assertAllowedMediaUrl,
            3,
            20_000,
          );
          if (!segResp.ok || !segResp.body) continue;
          const reader = segResp.body.getReader();
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_STREAM_BYTES) {
                try {
                  await reader.cancel();
                } catch {
                  // Ignore
                }
                controller.error(new Error('HLS audio stream exceeded maximum allowed size.'));
                return;
              }
              controller.enqueue(value);
            }
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  const outHeaders = new Headers(extraHeaders);
  outHeaders.set('Content-Type', grant.mimeType || 'audio/mp4');
  outHeaders.set('Content-Disposition', buildContentDisposition(grant.fileName, grant.ext));
  return new Response(stream, {status: 200, headers: outHeaders});
}

function isDisallowedHlsVideoCodecLine(line: string): boolean {
  const codecsMatch = line.match(/CODECS="([^"]+)"/i);
  if (!codecsMatch?.[1]) return false;
  const c = codecsMatch[1].toLowerCase();
  // Filter out VP9 / AV1 / HEVC video variants from master HLS playlist so iOS Safari never hits a black frame
  return (
    c.includes('vp9') ||
    c.includes('vp09') ||
    c.includes('av01') ||
    c.includes('hev1') ||
    c.includes('hvc1')
  );
}

/**
 * Secure signed HLS (`.m3u8`) proxy for iOS Safari native `<video>` & `hls.js` inline video playback.
 * Fetches the allowlisted YouTube HLS master/media playlist, filters out non-H.264 variants,
 * and signs every child playlist/segment URI with the caller's IP+UA fingerprint (`clientFp`).
 */
async function handleHlsVideoPlaylistMode(
  grant: SignedStreamGrant,
  clientFp: string,
  extraHeaders: Record<string, string>,
  envSecret?: string,
): Promise<Response> {
  const upstreamHeaders = buildUpstreamHeaders(grant.headers);
  const {response: m3u8Resp, finalUrl} = await safeFetchWithRedirects(
    grant.url,
    {method: 'GET', headers: upstreamHeaders},
    assertAllowedMediaUrl,
    4,
    12_000,
  );
  if (!m3u8Resp.ok) {
    return new Response(
      JSON.stringify({error: `HLS video playlist returned HTTP ${m3u8Resp.status}`}),
      {
        status: 502,
        headers: {'Content-Type': 'application/json', ...API_SECURITY_HEADERS},
      },
    );
  }

  const text = await m3u8Resp.text();
  const baseUrl = new URL(finalUrl);
  const rawLines = text.split(/\r?\n/);
  const ttlSec = 300;

  const signChildUrl = async (rawUri: string, forcePlaylist: boolean): Promise<string> => {
    const resolved = new URL(rawUri, baseUrl).toString();
    assertAllowedMediaUrl(resolved);
    const isChildPlaylist =
      forcePlaylist ||
      /\.m3u8(?:$|\?)/i.test(resolved) ||
      resolved.includes('/playlist/index.m3u8') ||
      resolved.includes('manifest.googlevideo.com/api/manifest/hls_playlist');
    const childToken = await signStreamGrant(
      {
        url: resolved,
        mode: isChildPlaylist ? 'hls_video' : 'passthrough',
        headers: grant.headers,
        mimeType: isChildPlaylist ? 'application/vnd.apple.mpegurl' : 'video/mp4',
        ext: isChildPlaylist ? 'm3u8' : 'mp4',
        fileName: isChildPlaylist ? 'playlist.m3u8' : 'segment.mp4',
        qualityLabel: grant.qualityLabel,
        codecLabel: 'H.264 HLS',
        fp: clientFp,
      },
      ttlSec,
      envSecret,
    );
    return `/api/downloads/stream?token=${encodeURIComponent(childToken)}&inline=1`;
  };

  // First pass: check if this is a master playlist with at least one H.264 variant so we drop VP9/AV1 cleanly
  let hasH264StreamInf = false;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('#EXT-X-STREAM-INF:') && !isDisallowedHlsVideoCodecLine(trimmed)) {
      hasH264StreamInf = true;
      break;
    }
  }

  const outLines: (string | Promise<string>)[] = [];
  let skipNextUri = false;
  let expectingVariantPlaylist = false;

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) {
      outLines.push('');
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      if (hasH264StreamInf && isDisallowedHlsVideoCodecLine(line)) {
        skipNextUri = true;
        expectingVariantPlaylist = false;
        continue;
      }
      skipNextUri = false;
      expectingVariantPlaylist = true;
      outLines.push(line);
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:') || line.startsWith('#EXT-X-MAP:') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      const uriMatch = line.match(/URI="([^"]+)"/);
      if (uriMatch?.[1]) {
        const isMediaTag = line.startsWith('#EXT-X-MEDIA:') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF:');
        const rawUri = uriMatch[1];
        outLines.push(
          signChildUrl(rawUri, isMediaTag)
            .then((signed) => line.replace(`URI="${rawUri}"`, `URI="${signed}"`))
            .catch(() => ''),
        );
      } else {
        outLines.push(line);
      }
      continue;
    }

    if (line.startsWith('#')) {
      outLines.push(line);
      continue;
    }

    if (skipNextUri) {
      skipNextUri = false;
      continue;
    }

    const isVariant = expectingVariantPlaylist;
    expectingVariantPlaylist = false;
    outLines.push(signChildUrl(line, isVariant).catch(() => ''));
  }

  const resolvedLines = (await Promise.all(outLines)).filter((l, idx) => l !== '' || idx === 0);
  const body = `${resolvedLines.join('\n')}\n`;

  const outHeaders = new Headers(extraHeaders);
  outHeaders.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
  outHeaders.set('Content-Disposition', 'inline');
  return new Response(body, {status: 200, headers: outHeaders});
}

export async function handleDownloadsStream(
  request: Request,
  env?: DownloadsApiEnv,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(
      JSON.stringify({
        error: 'Method Not Allowed',
        message: 'Method Not Allowed',
        errorCode: 'METHOD_NOT_ALLOWED',
        stage: 'validation',
        httpStatus: 405,
      }),
      {status: 405, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}},
    );
  }
  if (!isAllowedClientOrigin(request)) {
    return new Response(
      JSON.stringify({
        error: 'Forbidden origin',
        message: 'Forbidden origin',
        errorCode: 'ORIGIN_NOT_ALLOWED',
        stage: 'origin_check',
        httpStatus: 403,
      }),
      {status: 403, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}},
    );
  }

  const rate = checkPerIpRateLimit(request, 'downloads-stream', 45, 60_000);
  if (!rate.allowed) {
    return new Response(
      JSON.stringify({
        error: 'Download stream rate limit reached. Please wait a few seconds.',
        message: 'Download stream rate limit reached. Please wait a few seconds.',
        errorCode: 'RATE_LIMITED',
        stage: 'stream_proxy',
        httpStatus: 429,
      }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Retry-After': String(rate.retryAfterSec),
        },
      },
    );
  }

  const reqUrl = new URL(request.url);
  const token = reqUrl.searchParams.get('token')?.trim() || '';
  const clientFp = await computeClientFingerprint(request);
  const grant = await verifyStreamGrant(token, env?.downloadProxySecret, clientFp);
  if (!grant) {
    return new Response(
      JSON.stringify({
        error: 'Invalid, expired, or unbound download stream token.',
        message: 'Invalid, expired, or unbound download stream token.',
        errorCode: 'INVALID_STREAM_TOKEN',
        stage: 'stream_proxy',
        httpStatus: 403,
      }),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...API_SECURITY_HEADERS,
        },
      },
    );
  }

  const isInlinePlayback = reqUrl.searchParams.get('inline') === '1';
  if (isInlinePlayback) {
    const codecLower = (grant.codecLabel || '').toLowerCase();
    const isAllowedMode = grant.mode === 'passthrough' || grant.mode === 'hls_video';
    const isAllowedExt = grant.ext === 'mp4' || grant.ext === 'm3u8';
    const isIncompatibleCodec =
      !isAllowedMode ||
      !isAllowedExt ||
      codecLower.includes('vp9') ||
      codecLower.includes('webm') ||
      codecLower.includes('av1') ||
      codecLower.includes('av01') ||
      codecLower.includes('hevc');
    if (isIncompatibleCodec) {
      return new Response(
        JSON.stringify({
          error: 'Inline playback requires progressive H.264 MP4 or H.264 HLS.',
          message: 'Inline playback requires progressive H.264 MP4 or H.264 HLS.',
          errorCode: 'UNSUPPORTED_INLINE_CODEC',
          stage: 'stream_proxy',
          httpStatus: 415,
        }),
        {
          status: 415,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            ...API_SECURITY_HEADERS,
          },
        },
      );
    }
  }

  const clientRange = request.headers.get('range');
  const extraHeaders: Record<string, string> = {
    'Cache-Control': 'no-store',
    ...API_SECURITY_HEADERS,
    'X-A7-Stream-Mode': grant.mode,
    'X-A7-Quality': grant.qualityLabel || '',
    'X-A7-Codec': grant.codecLabel || '',
  };

  try {
    if (grant.mode === 'hls_video') {
      return await handleHlsVideoPlaylistMode(
        grant,
        clientFp,
        extraHeaders,
        env?.downloadProxySecret,
      );
    }
    if (grant.mode === 'mux') {
      return await handleMuxMode(grant, extraHeaders);
    }
    if (grant.mode === 'demux_m4a') {
      return await handleDemuxM4aMode(grant, clientRange, extraHeaders);
    }
    if (grant.mode === 'hls_audio') {
      return await handleHlsAudioMode(grant, extraHeaders);
    }

    const upstreamHeaders = buildUpstreamHeaders(grant.headers);

    if (
      request.method === 'GET' &&
      !clientRange &&
      grant.ext === 'm4a' &&
      grant.url.includes('googlevideo.com')
    ) {
      const len =
        grant.audioContentLength && grant.audioContentLength > 0
          ? grant.audioContentLength
          : await probeUpstreamContentLength(grant.url, upstreamHeaders);
      if (len > 0) {
        const stdM4a = await createStandardM4aFromDashResponse(
          grant.url,
          upstreamHeaders,
          len,
          grant.fileName,
          extraHeaders,
        );
        if (stdM4a) return stdM4a;
      }
    }

    if (clientRange) {
      upstreamHeaders['Range'] = clientRange;
    }

    const {response: upstreamResp} = await safeFetchWithRedirects(
      grant.url,
      {
        method: request.method,
        headers: upstreamHeaders,
      },
      assertAllowedMediaUrl,
      5,
    );

    if (!upstreamResp.ok && upstreamResp.status !== 206) {
      return new Response(
        JSON.stringify({
          error: `Upstream media host returned HTTP ${upstreamResp.status}`,
          message: `Upstream media host returned HTTP ${upstreamResp.status}`,
          errorCode: 'UPSTREAM_MEDIA_ERROR',
          stage: 'stream_proxy',
          httpStatus: 502,
          upstreamStatus: upstreamResp.status,
        }),
        {status: 502, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}},
      );
    }

    const outHeaders = new Headers(extraHeaders);
    outHeaders.set('Content-Type', grant.mimeType || upstreamResp.headers.get('content-type') || 'application/octet-stream');
    if (reqUrl.searchParams.get('inline') === '1') {
      outHeaders.set('Content-Disposition', 'inline');
    } else {
      outHeaders.set('Content-Disposition', buildContentDisposition(grant.fileName, grant.ext));
    }
    outHeaders.set('Accept-Ranges', upstreamResp.headers.get('accept-ranges') || 'bytes');

    const contentLength = upstreamResp.headers.get('content-length');
    if (contentLength) {
      const parsedLen = Number.parseInt(contentLength, 10);
      if (Number.isFinite(parsedLen) && parsedLen > MAX_STREAM_BYTES) {
        try {
          await upstreamResp.body?.cancel();
        } catch {
          // Ignore
        }
        return new Response(
          JSON.stringify({
            error: 'Requested media file exceeds the maximum allowed stream size (260 MB).',
            message: 'Requested media file exceeds the maximum allowed stream size (260 MB).',
            errorCode: 'PAYLOAD_TOO_LARGE',
            stage: 'stream_proxy',
            httpStatus: 413,
          }),
          {
            status: 413,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
              ...API_SECURITY_HEADERS,
            },
          },
        );
      }
      outHeaders.set('Content-Length', contentLength);
    }
    const contentRange = upstreamResp.headers.get('content-range');
    if (contentRange) outHeaders.set('Content-Range', contentRange);

    const safeBody =
      request.method === 'HEAD' || !upstreamResp.body
        ? null
        : createCappedByteStream(upstreamResp.body, MAX_STREAM_BYTES);

    return new Response(safeBody, {
      status: upstreamResp.status,
      headers: outHeaders,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Stream proxy transfer error.';
    return new Response(
      JSON.stringify({
        error: msg,
        message: msg,
        errorCode: 'STREAM_PROXY_FAILED',
        stage: 'stream_proxy',
        httpStatus: 502,
      }),
      {
        status: 502,
        headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
      },
    );
  }
}

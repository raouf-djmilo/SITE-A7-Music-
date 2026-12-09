import type {
  AudioMasterVariant,
  MediaManifest,
  ResolveRequestPayload,
  UniversalResolveResponse,
  VideoVariant,
} from '../../../features/downloads/types/universalDownload.types';
import {
  assertAllowedResolveUrl,
  isAllowedClientOrigin,
  sanitizeFileNameSegment,
  signStreamGrant,
} from '../../../features/downloads/core/urlSecurity';
import {
  ResolveStageError,
  normalizeToStageError,
} from '../../../features/downloads/core/resolveError';
import {
  isCollectionUrl,
  normalizeSmartLinkServer,
} from '../../../features/downloads/core/urlNormalizer';
import {getPlatformExtractor} from '../../../features/downloads/extractors';
import {resolveCollectionManifest} from '../../../features/downloads/collections';
import {
  checkPerIpRateLimit,
  hashEdgeKey,
  readEdgeCacheJson,
  writeEdgeCacheJson,
} from '../../../features/shared/edgeCache';
import {
  API_SECURITY_HEADERS,
  computeClientFingerprint,
  verifyApiCallerGuard,
  verifyOptionalTurnstile,
} from '../../../features/shared/apiSecurity';

export interface DownloadsApiEnv {
  downloadProxySecret?: string;
  turnstileSecretKey?: string;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const COLLECTION_EDGE_TTL_SEC = 600; // 10 min global edge cache (collections have no signed tokens)
const MEDIA_EDGE_TTL_SEC = 210; // 3.5 min per-client edge cache (< 5 min IP-bound signed token TTL)
const STREAM_TOKEN_TTL_SEC = 300; // Strict 5-minute HMAC stream token lifetime

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...API_SECURITY_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

function errorResponse(err: ResolveStageError): Response {
  return jsonResponse(err.toPayload(), err.httpStatus);
}

function buildBaseFileName(manifest: MediaManifest): string {
  const artist = (manifest.artist || '').trim();
  const title = (manifest.title || 'A7 Music Media').trim();
  const raw =
    artist && !title.toLowerCase().includes(artist.toLowerCase())
      ? `${artist} - ${title}`
      : title;
  return sanitizeFileNameSegment(raw, 110);
}

async function signAndRedactManifest(
  manifest: MediaManifest,
  clientFp: string,
  envSecret?: string,
): Promise<MediaManifest> {
  const baseName = buildBaseFileName(manifest);
  const signRejectionReasons: string[] = [];

  const signedVideos: VideoVariant[] = [];
  for (const v of manifest.videoVariants) {
    try {
      const mode: 'passthrough' | 'mux' = v.requiresMux && v.audioUrl ? 'mux' : 'passthrough';
      const ext: 'mp4' | 'webm' = mode === 'mux' ? 'mp4' : v.container;
      const mimeType = ext === 'webm' ? 'video/webm' : 'video/mp4';

      const token = await signStreamGrant(
        {
          url: v.url,
          audioUrl: mode === 'mux' ? v.audioUrl : undefined,
          mode,
          headers: v.headers,
          audioHeaders: mode === 'mux' ? v.audioHeaders ?? v.headers : undefined,
          mimeType,
          ext,
          fileName: `${baseName}.${ext}`,
          videoContentLength: v.videoContentLength,
          audioContentLength: v.audioContentLength,
          qualityLabel: v.qualityLabel,
          codecLabel: v.codec,
          fp: clientFp,
        },
        STREAM_TOKEN_TTL_SEC,
        envSecret,
      );

      signedVideos.push({
        ...v,
        url: '',
        audioUrl: undefined,
        headers: {userAgent: ''},
        audioHeaders: undefined,
        streamToken: token,
      });
    } catch (err) {
      signRejectionReasons.push(err instanceof Error ? err.message : 'media host rejected');
    }
  }

  let signedAudio: AudioMasterVariant | null = null;
  if (manifest.audioMaster) {
    try {
      const a = manifest.audioMaster;
      const mode: 'passthrough' | 'demux_m4a' | 'hls_audio' = a.isHls
        ? 'hls_audio'
        : a.requiresDemux
          ? 'demux_m4a'
          : 'passthrough';
      const ext: 'm4a' | 'mp3' | 'webm' = mode === 'demux_m4a' ? 'm4a' : a.ext;
      const mimeType = ext === 'm4a' ? 'audio/mp4' : ext === 'mp3' ? 'audio/mpeg' : 'audio/webm';

      const token = await signStreamGrant(
        {
          url: a.url,
          mode,
          headers: a.headers,
          mimeType,
          ext,
          fileName: `${baseName}.${ext}`,
          audioContentLength: a.estimatedBytes > 0 ? a.estimatedBytes : undefined,
          qualityLabel: a.bitrateLabel,
          codecLabel: a.codec,
          fp: clientFp,
        },
        STREAM_TOKEN_TTL_SEC,
        envSecret,
      );

      signedAudio = {
        ...a,
        url: '',
        headers: {userAgent: ''},
        streamToken: token,
      };
    } catch (err) {
      signRejectionReasons.push(err instanceof Error ? err.message : 'audio host rejected');
      signedAudio = null;
    }
  }

  let signedInlineVideo: VideoVariant | null = null;
  if (manifest.inlineVideo && manifest.inlineVideo.url && !manifest.inlineVideo.requiresMux) {
    try {
      const iv = manifest.inlineVideo;
      const token = await signStreamGrant(
        {
          url: iv.url,
          mode: 'passthrough',
          headers: iv.headers,
          mimeType: 'video/mp4',
          ext: 'mp4',
          fileName: `${baseName}.mp4`,
          videoContentLength: iv.videoContentLength,
          qualityLabel: iv.qualityLabel,
          codecLabel: 'H.264 MP4',
          fp: clientFp,
        },
        STREAM_TOKEN_TTL_SEC,
        envSecret,
      );
      signedInlineVideo = {
        ...iv,
        url: '',
        audioUrl: undefined,
        headers: {userAgent: ''},
        audioHeaders: undefined,
        streamToken: token,
        isH264: true,
        inlinePlayable: true,
      };
    } catch (err) {
      signRejectionReasons.push(err instanceof Error ? err.message : 'inline video host rejected');
      signedInlineVideo = null;
    }
  }

  let hlsStreamToken: string | undefined;
  if (manifest.hlsPlaylistUrl && manifest.kind !== 'music_only') {
    try {
      hlsStreamToken = await signStreamGrant(
        {
          url: manifest.hlsPlaylistUrl,
          mode: 'hls_video',
          headers: manifest.hlsHeaders ?? {userAgent: ''},
          mimeType: 'application/vnd.apple.mpegurl',
          ext: 'm3u8',
          fileName: `${baseName}.m3u8`,
          qualityLabel: 'Auto HLS',
          codecLabel: 'H.264 HLS',
          fp: clientFp,
        },
        STREAM_TOKEN_TTL_SEC,
        envSecret,
      );
    } catch (err) {
      signRejectionReasons.push(err instanceof Error ? err.message : 'hls host rejected');
    }
  }

  if (signedVideos.length === 0 && !signedInlineVideo && !hlsStreamToken && !signedAudio) {
    const detail = signRejectionReasons[0]
      ? ` (${signRejectionReasons[0]})`
      : '';
    throw new ResolveStageError({
      message: `Resolved media streams did not pass media host verification.${detail}`,
      stage: 'stream_sign',
      errorCode: 'MEDIA_HOST_REJECTED',
      httpStatus: 422,
      platform: manifest.platform,
    });
  }

  return {
    ...manifest,
    videoVariants: manifest.kind === 'music_only' ? [] : signedVideos,
    inlineVideo: manifest.kind === 'music_only' ? null : signedInlineVideo,
    hlsPlaylistUrl: undefined,
    hlsHeaders: undefined,
    hlsStreamToken: manifest.kind === 'music_only' ? undefined : hlsStreamToken,
    audioMaster: signedAudio,
  };
}

export async function handleDownloadsResolve(
  request: Request,
  env?: DownloadsApiEnv,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(
      new ResolveStageError({
        message: 'Method Not Allowed. Use POST /api/downloads/resolve.',
        stage: 'validation',
        errorCode: 'METHOD_NOT_ALLOWED',
        httpStatus: 405,
      }),
    );
  }
  const callerCheck = verifyApiCallerGuard(request);
  if (!callerCheck.ok || !isAllowedClientOrigin(request)) {
    return errorResponse(
      new ResolveStageError({
        message: 'Request origin is not authorized for this downloads API.',
        stage: 'origin_check',
        errorCode: callerCheck.reason || 'ORIGIN_NOT_ALLOWED',
        httpStatus: 403,
      }),
    );
  }

  const turnstile = await verifyOptionalTurnstile(request, env?.turnstileSecretKey);
  if (!turnstile.ok) {
    return errorResponse(
      new ResolveStageError({
        message: 'Human verification failed. Please refresh and try again.',
        stage: 'origin_check',
        errorCode: turnstile.reason || 'TURNSTILE_REJECTED',
        httpStatus: 403,
      }),
    );
  }

  const rate = checkPerIpRateLimit(request, 'downloads-resolve', 60, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      {
        error: 'Too many link analysis requests. Please wait a moment and try again.',
        message: 'Too many link analysis requests. Please wait a moment and try again.',
        errorCode: 'RATE_LIMITED',
        stage: 'validation',
        httpStatus: 429,
      },
      429,
      {'Retry-After': String(rate.retryAfterSec)},
    );
  }

  let payload: ResolveRequestPayload;
  try {
    const rawText = await request.text();
    if (!rawText || rawText.length > 32_768) {
      return errorResponse(
        new ResolveStageError({
          message: 'Invalid request payload size.',
          stage: 'validation',
          errorCode: 'INVALID_PAYLOAD_SIZE',
          httpStatus: 400,
        }),
      );
    }
    payload = JSON.parse(rawText) as ResolveRequestPayload;
  } catch {
    return errorResponse(
      new ResolveStageError({
        message: 'Invalid JSON request body.',
        stage: 'validation',
        errorCode: 'INVALID_JSON',
        httpStatus: 400,
      }),
    );
  }

  if (!payload || typeof payload.url !== 'string' || !payload.url.trim()) {
    return errorResponse(
      new ResolveStageError({
        message: 'Please provide a valid media link.',
        stage: 'validation',
        errorCode: 'EMPTY_URL',
        httpStatus: 400,
      }),
    );
  }

  let detectedPlatform: string | undefined;
  try {
    const detection = await normalizeSmartLinkServer(payload.url);
    detectedPlatform = detection.platform;
    assertAllowedResolveUrl(detection.normalizedUrl);

    if (detection.platform === 'unknown') {
      return errorResponse(
        new ResolveStageError({
          message:
            'Unsupported link. Supported platforms: YouTube, YouTube Music, Spotify, Apple Music, Deezer, TikTok, Instagram, Facebook, X, Pinterest, Snapchat, Threads, SoundCloud, Telegram, and Discord.',
          stage: 'url_normalize',
          errorCode: 'UNSUPPORTED_PLATFORM',
          httpStatus: 400,
          platform: 'unknown',
        }),
      );
    }

    const clientFp = await computeClientFingerprint(request);
    const baseCacheSeed = `v3::${detection.platform}::${detection.normalizedUrl}::${payload.mode || 'auto'}::${payload.codecPreference || ''}::${payload.preferredQuality || ''}::${payload.hintTitle || ''}::${payload.hintArtist || ''}`;

    if (isCollectionUrl(detection.normalizedUrl, detection.platform)) {
      const collectionCacheKey = hashEdgeKey(`col::${baseCacheSeed}`);
      const edgeHit = await readEdgeCacheJson<UniversalResolveResponse>(
        'downloads-resolve-col-v2',
        collectionCacheKey,
      );
      if (edgeHit) {
        return jsonResponse(edgeHit, 200, {
          'Cache-Control': `public, max-age=120, s-maxage=${COLLECTION_EDGE_TTL_SEC}`,
          'X-A7-Edge-Cache': 'HIT',
        });
      }

      const collection: UniversalResolveResponse = await resolveCollectionManifest(
        detection.rawUrl,
        detection.normalizedUrl,
        detection.platform,
      );
      writeEdgeCacheJson(
        'downloads-resolve-col-v2',
        collectionCacheKey,
        collection,
        COLLECTION_EDGE_TTL_SEC,
        env?.waitUntil ? {waitUntil: env.waitUntil} : undefined,
      );
      return jsonResponse(collection, 200, {
        'Cache-Control': `public, max-age=120, s-maxage=${COLLECTION_EDGE_TTL_SEC}`,
      });
    }

    // Media manifests hold IP+UA-bound signed tokens -> scope Edge Cache strictly by clientFp
    const mediaCacheKey = hashEdgeKey(`media::${baseCacheSeed}::${clientFp}`);
    const edgeHit = await readEdgeCacheJson<UniversalResolveResponse>(
      'downloads-resolve-media-v2',
      mediaCacheKey,
    );
    if (edgeHit) {
      return jsonResponse(edgeHit, 200, {
        'Cache-Control': 'private, max-age=60',
        'X-A7-Edge-Cache': 'HIT',
      });
    }

    const extractor = getPlatformExtractor(detection.platform);
    if (!extractor) {
      return errorResponse(
        new ResolveStageError({
          message: `No extractor available for ${detection.platformLabel}.`,
          stage: 'extractor',
          errorCode: 'EXTRACTOR_NOT_FOUND',
          httpStatus: 400,
          platform: detection.platform,
        }),
      );
    }

    const manifest = await extractor.extract({
      sourceUrl: detection.rawUrl,
      normalizedUrl: detection.normalizedUrl,
      platform: detection.platform,
      request: payload,
    });

    const signed = await signAndRedactManifest(manifest, clientFp, env?.downloadProxySecret);
    writeEdgeCacheJson(
      'downloads-resolve-media-v2',
      mediaCacheKey,
      signed,
      MEDIA_EDGE_TTL_SEC,
      env?.waitUntil ? {waitUntil: env.waitUntil} : undefined,
    );
    return jsonResponse(signed, 200, {
      'Cache-Control': 'private, max-age=60',
    });
  } catch (err) {
    const stageErr = normalizeToStageError(err, 'extractor', 'EXTRACTION_FAILED', detectedPlatform);
    return errorResponse(stageErr);
  }
}

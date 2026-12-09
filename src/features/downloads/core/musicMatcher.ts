import type {AudioMasterVariant, UpstreamRequestHeaders} from '../types/universalDownload.types';
import {buildSearchQueryVariants, computeTokenSimilarity, normalizeMusicText} from './transliteration';
import {selectStrictAudioMaster, type RawStreamCandidate} from './qualityRanker';
import {ResolveStageError} from './resolveError';

export interface MusicMatchQuery {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  sourceUrl?: string;
  isrc?: string;
}

export interface StudioAudioMatchResult {
  audioMaster: AudioMasterVariant;
  matchedVideoId?: string;
  matchTier: 'odesli' | 'innertube_art' | 'soundcloud' | 'mirror';
  matchConfidence: number;
  durationSec: number;
  artworkUrl?: string;
}

export interface InnerTubeRawFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
  averageBitrate?: number;
  audioSampleRate?: string;
  contentLength?: string;
  qualityLabel?: string;
}

export interface InnerTubePlayerResult {
  clientName: string;
  userAgent: string;
  formats: InnerTubeRawFormat[];
  adaptiveFormats: InnerTubeRawFormat[];
  hlsManifestUrl?: string;
  durationSec: number;
  title?: string;
  author?: string;
  thumbnails: {url?: string; width?: number}[];
  playabilityStatus?: string;
  playabilityReason?: string;
}

const NEGATIVE_VARIANT_KEYWORDS = [
  'live', 'remix', 'cover', 'slowed', 'reverb', 'karaoke', 'instrumental',
  'nightcore', 'sped up', '8d audio', 'acapella', 'tutorial', 'reaction',
  'concert', 'unplugged', 'acoustic session', 'mashup', 'parody', 'tribute',
];

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
const VISIONOS_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const ANDROID_UA =
  'com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US; Pixel 8 Pro) gzip';
const IOS_CLIENT_UA =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)';
const ANDROID_VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

let cachedFastVisitorData: {visitorData: string; ts: number} | null = null;
let visitorDataInFlight: Promise<string> | null = null;
let cachedYtWatchSession: {apiKey: string; visitorData: string; ts: number} | null = null;

// Circuit breaker: skip unauthenticated Odesli once 401/403 is observed (saves ~2.8s per track)
let odesliPublicDeprecated = false;

// Short-lived match cache (8 min TTL) so parallel album retries & duplicate tracks resolve in <1ms
const MATCH_CACHE_TTL_MS = 8 * 60 * 1000;
const MAX_MATCH_CACHE = 250;
const studioMatchCache = new Map<string, {ts: number; result: StudioAudioMatchResult}>();

function getMatchCacheKey(query: MusicMatchQuery): string {
  const normArtist = normalizeMusicText(query.artist);
  const normTitle = normalizeMusicText(query.title);
  const durBucket = query.durationSec ? Math.round(query.durationSec / 2) : 0;
  return `${normArtist}|${normTitle}|${durBucket}`;
}

function getCachedMatch(key: string): StudioAudioMatchResult | null {
  const hit = studioMatchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > MATCH_CACHE_TTL_MS) {
    studioMatchCache.delete(key);
    return null;
  }
  return hit.result;
}

function setCachedMatch(key: string, result: StudioAudioMatchResult): void {
  if (studioMatchCache.size >= MAX_MATCH_CACHE) {
    const oldest = studioMatchCache.keys().next().value;
    if (oldest !== undefined) studioMatchCache.delete(oldest);
  }
  studioMatchCache.set(key, {ts: Date.now(), result});
}

export async function fetchFastYouTubeVisitorData(): Promise<string> {
  if (cachedFastVisitorData && Date.now() - cachedFastVisitorData.ts < 10 * 60 * 1000) {
    return cachedFastVisitorData.visitorData;
  }
  if (cachedYtWatchSession?.visitorData && Date.now() - cachedYtWatchSession.ts < 15 * 60 * 1000) {
    return cachedYtWatchSession.visitorData;
  }
  if (visitorDataInFlight) return visitorDataInFlight;

  visitorDataInFlight = (async () => {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 2800);
      const resp = await fetch('https://www.youtube.com/sw.js_data', {
        signal: ac.signal,
        headers: {'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9'},
      });
      clearTimeout(t);
      if (resp.ok) {
        const txt = await resp.text();
        const m = txt.match(/"(Cg[a-zA-Z0-9_%=-]{20,})"/);
        if (m?.[1]) {
          cachedFastVisitorData = {visitorData: m[1], ts: Date.now()};
          return m[1];
        }
      }
    } catch {
      // Fall back to watch session if needed
    }
    return cachedFastVisitorData?.visitorData ?? cachedYtWatchSession?.visitorData ?? '';
  })().finally(() => {
    visitorDataInFlight = null;
  });

  return visitorDataInFlight;
}

async function fetchYouTubeWatchSession(
  videoId: string,
): Promise<{apiKey: string; visitorData: string} | null> {
  if (cachedYtWatchSession && Date.now() - cachedYtWatchSession.ts < 15 * 60 * 1000) {
    return cachedYtWatchSession;
  }
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3600);
    const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: ac.signal,
      headers: {'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9'},
    });
    clearTimeout(t);
    if (!resp.ok) return cachedYtWatchSession;
    const html = await resp.text();
    const apiKey = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)?.[1];
    const visitorData = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/)?.[1] ?? '';
    if (apiKey) {
      cachedYtWatchSession = {apiKey, visitorData, ts: Date.now()};
      return cachedYtWatchSession;
    }
  } catch {
    // Ignore
  }
  return cachedYtWatchSession;
}

interface InnerTubeClientSpec {
  priority: number;
  clientName: string;
  clientVersion: string;
  clientNameId: string;
  userAgent: string;
  extraClient: Record<string, unknown>;
  extraContext?: Record<string, unknown>;
  needsVisitor?: boolean;
}

const INNERTUBE_CLIENT_SPECS: readonly InnerTubeClientSpec[] = [
  {
    priority: 0,
    clientName: 'VISIONOS',
    clientVersion: '1.02',
    clientNameId: '101',
    userAgent: VISIONOS_UA,
    needsVisitor: true,
    extraClient: {
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      userAgent: VISIONOS_UA,
    },
  },
  {
    priority: 1,
    clientName: 'ANDROID',
    clientVersion: '20.10.38',
    clientNameId: '3',
    userAgent: ANDROID_UA,
    extraClient: {androidSdkVersion: 34},
  },
  {
    priority: 2,
    clientName: 'IOS',
    clientVersion: '20.10.4',
    clientNameId: '5',
    userAgent: IOS_CLIENT_UA,
    extraClient: {
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
    },
  },
  {
    priority: 3,
    clientName: 'ANDROID_VR',
    clientVersion: '1.60.19',
    clientNameId: '28',
    userAgent: ANDROID_VR_UA,
    extraClient: {
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
    },
  },
  {
    priority: 4,
    clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
    clientVersion: '2.0',
    clientNameId: '85',
    userAgent: BROWSER_UA,
    extraClient: {},
    extraContext: {thirdParty: {embedUrl: 'https://www.youtube.com/'}},
  },
  {
    priority: 5,
    clientName: 'WEB_EMBEDDED_PLAYER',
    clientVersion: '1.20250101.01.00',
    clientNameId: '56',
    userAgent: BROWSER_UA,
    extraClient: {clientScreen: 'EMBED'},
    extraContext: {thirdParty: {embedUrl: 'https://www.youtube.com/'}},
  },
];

function linkAbortSignal(parent: AbortSignal | undefined, child: AbortController): () => void {
  if (!parent) return () => undefined;
  if (parent.aborted) {
    child.abort();
    return () => undefined;
  }
  const onAbort = () => child.abort();
  parent.addEventListener('abort', onAbort, {once: true});
  return () => parent.removeEventListener('abort', onAbort);
}

export async function fetchInnerTubePlayerData(
  videoId: string,
  options?: {
    fastExitAudioOnly?: boolean;
    requireProgressiveH264?: boolean;
    preferInlineVideo?: boolean;
    signal?: AbortSignal;
  },
): Promise<{
  results: InnerTubePlayerResult[];
  lastStatus?: string;
  lastReason?: string;
}> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return {results: [], lastStatus: 'INVALID_ID'};
  }

  let lastStatus: string | undefined;
  let lastReason: string | undefined;
  const fastExitAudio = Boolean(options?.fastExitAudioOnly);
  const preferInline = Boolean(options?.preferInlineVideo || options?.requireProgressiveH264);

  const runPass = async (
    specs: readonly InnerTubeClientSpec[],
    session: {apiKey?: string; visitorData?: string} | null,
  ): Promise<InnerTubePlayerResult[]> => {
    if (options?.signal?.aborted) return [];

    const endpoint = session?.apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(session.apiKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

    const eligible = specs.filter((c) => !c.needsVisitor || Boolean(session?.visitorData));
    if (eligible.length === 0) return [];

    const raceAbort = new AbortController();
    const unlinkParent = linkAbortSignal(options?.signal, raceAbort);
    const timeoutMs = fastExitAudio ? 3600 : preferInline ? 6000 : 4500;
    const raceTimer = setTimeout(() => raceAbort.abort(), timeoutMs);

    const probeOne = async (c: InnerTubeClientSpec): Promise<InnerTubePlayerResult> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': c.userAgent,
        'X-YouTube-Client-Name': c.clientNameId,
        'X-YouTube-Client-Version': c.clientVersion,
        Origin: 'https://www.youtube.com',
      };
      if (session?.visitorData) {
        headers['X-Goog-Visitor-Id'] = session.visitorData;
      }

      const resp = await fetch(endpoint, {
        method: 'POST',
        signal: raceAbort.signal,
        headers,
        body: JSON.stringify({
          videoId,
          context: {
            client: {
              clientName: c.clientName,
              clientVersion: c.clientVersion,
              hl: 'en',
              gl: 'US',
              ...c.extraClient,
              ...(session?.visitorData ? {visitorData: session.visitorData} : {}),
            },
            ...(c.extraContext ?? {}),
          },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });

      if (!resp.ok) {
        lastStatus = `HTTP_${resp.status}`;
        throw new Error(`HTTP ${resp.status}`);
      }

      const json = (await resp.json()) as {
        playabilityStatus?: {status?: string; reason?: string};
        videoDetails?: {
          lengthSeconds?: string;
          title?: string;
          author?: string;
          thumbnail?: {thumbnails?: {url?: string; width?: number}[]};
        };
        streamingData?: {
          formats?: InnerTubeRawFormat[];
          adaptiveFormats?: InnerTubeRawFormat[];
          hlsManifestUrl?: string;
        };
      };

      const status = json.playabilityStatus?.status;
      if (status !== 'OK') {
        lastStatus = status || 'UNPLAYABLE';
        lastReason = json.playabilityStatus?.reason;
        throw new Error(status || 'UNPLAYABLE');
      }

      const formats = (json.streamingData?.formats ?? []).filter((f) => Boolean(f.url));
      const adaptiveFormats = (json.streamingData?.adaptiveFormats ?? []).filter((f) =>
        Boolean(f.url),
      );
      const hlsManifestUrl =
        typeof json.streamingData?.hlsManifestUrl === 'string' &&
        json.streamingData.hlsManifestUrl.startsWith('https://')
          ? json.streamingData.hlsManifestUrl
          : undefined;

      if (fastExitAudio) {
        const hasAudioMp4 = adaptiveFormats.some(
          (f) => f.mimeType && f.mimeType.toLowerCase().startsWith('audio/mp4'),
        );
        const hasAnyAudio =
          hasAudioMp4 ||
          adaptiveFormats.some((f) => f.mimeType && f.mimeType.toLowerCase().startsWith('audio/'));
        if (!hasAnyAudio) {
          throw new Error('NO_AUDIO_ADAPTIVE');
        }
      } else if (preferInline) {
        const hasProgH264 = formats.some((f) => {
          const m = (f.mimeType ?? '').toLowerCase();
          if (!m.startsWith('video/mp4')) return false;
          if (m.includes('vp9') || m.includes('av01') || m.includes('hev1') || m.includes('hvc1')) {
            return false;
          }
          return m.includes('avc1') || m.includes('h264') || f.itag === 18 || f.itag === 22;
        });
        if (!hasProgH264 && !hlsManifestUrl) {
          throw new Error('NO_INLINE_H264_OR_HLS');
        }
      } else if (formats.length === 0 && adaptiveFormats.length === 0 && !hlsManifestUrl) {
        throw new Error('EMPTY_FORMATS');
      }

      return {
        clientName: c.clientName,
        userAgent: c.userAgent,
        formats,
        adaptiveFormats,
        hlsManifestUrl,
        durationSec: Number.parseInt(json.videoDetails?.lengthSeconds ?? '0', 10) || 0,
        title: json.videoDetails?.title,
        author: json.videoDetails?.author,
        thumbnails: json.videoDetails?.thumbnail?.thumbnails ?? [],
        playabilityStatus: status,
      };
    };

    const hasProgressiveH264 = (res: InnerTubePlayerResult): boolean =>
      res.formats.some((f) => {
        const m = (f.mimeType ?? '').toLowerCase();
        if (!m.startsWith('video/mp4')) return false;
        if (m.includes('vp9') || m.includes('av01') || m.includes('hev1') || m.includes('hvc1')) {
          return false;
        }
        return m.includes('avc1') || m.includes('h264') || f.itag === 18 || f.itag === 22;
      });

    try {
      if (!preferInline) {
        // Fast-Exit Race: first client returning a valid playable stream cancels all slower clients immediately!
        const winner = await Promise.any(eligible.map((c) => probeOne(c)));
        raceAbort.abort();
        return [winner];
      }

      // Dual-Collect Race for inline video/PiP: gather BOTH HLS (.m3u8) AND guaranteed progressive H.264 (itag 18/22).
      // Exits immediately once both exist, or after a brief 450ms grace window following the first winner!
      return await new Promise<InnerTubePlayerResult[]>((resolve) => {
        const collected: InnerTubePlayerResult[] = [];
        let settledCount = 0;
        let done = false;
        let graceTimer: ReturnType<typeof setTimeout> | null = null;

        const finish = () => {
          if (done) return;
          done = true;
          if (graceTimer) clearTimeout(graceTimer);
          raceAbort.abort();
          resolve(collected);
        };

        for (const spec of eligible) {
          void probeOne(spec)
            .then((res) => {
              if (done) return;
              collected.push(res);
              const gotHls = collected.some((r) => Boolean(r.hlsManifestUrl));
              const gotProg = collected.some((r) => hasProgressiveH264(r));
              if (gotHls && gotProg) {
                finish();
                return;
              }
              // First valid client arrived: allow up to 3500ms for a sibling client to also deliver itag 18 MP4 / HLS
              // (still exits immediately in ~250ms the moment BOTH HLS and progressive H.264 arrive!)
              if (!graceTimer) {
                graceTimer = setTimeout(finish, 3500);
              }
            })
            .catch(() => {
              // Individual client failed; wait for siblings
            })
            .finally(() => {
              settledCount++;
              if (settledCount >= eligible.length) {
                finish();
              }
            });
        }
      });
    } catch {
      return [];
    } finally {
      clearTimeout(raceTimer);
      unlinkParent();
    }
  };

  // For inline video/PiP, race IOS (HLS .m3u8) + ANDROID & embedded clients (guaranteed progressive H.264 itag 18/22)
  const orderedSpecs = preferInline
    ? [
        ...INNERTUBE_CLIENT_SPECS.filter((s) => s.clientName === 'ANDROID'),
        ...INNERTUBE_CLIENT_SPECS.filter((s) => s.clientName === 'IOS'),
        ...INNERTUBE_CLIENT_SPECS.filter((s) => s.clientName === 'TVHTML5_SIMPLY_EMBEDDED_PLAYER'),
        ...INNERTUBE_CLIENT_SPECS.filter((s) => s.clientName === 'WEB_EMBEDDED_PLAYER'),
        ...INNERTUBE_CLIENT_SPECS.filter(
          (s) =>
            s.clientName !== 'ANDROID' &&
            s.clientName !== 'IOS' &&
            s.clientName !== 'TVHTML5_SIMPLY_EMBEDDED_PLAYER' &&
            s.clientName !== 'WEB_EMBEDDED_PLAYER',
        ),
      ]
    : INNERTUBE_CLIENT_SPECS;

  // Fast pass with cached 2.5KB sw.js_data visitorData (unlocks VISIONOS 1.02 & IOS HLS in ~200ms!)
  const visitorData = await fetchFastYouTubeVisitorData();
  const fastResults = await runPass(orderedSpecs, visitorData ? {visitorData} : null);
  if (fastResults.length > 0 || options?.signal?.aborted) {
    return {results: fastResults};
  }

  // Fallback pass using watch-page INNERTUBE_API_KEY + VISITOR_DATA across all ordered clients
  const watchSession = await fetchYouTubeWatchSession(videoId);
  if (watchSession && !options?.signal?.aborted) {
    const sessionResults = await runPass(orderedSpecs, watchSession);
    if (sessionResults.length > 0) {
      return {results: sessionResults};
    }
  }

  return {results: [], lastStatus, lastReason};
}

function hasForbiddenVariant(candidateTitle: string, requestedTitle: string): boolean {
  const candNorm = normalizeMusicText(candidateTitle);
  const reqNorm = normalizeMusicText(requestedTitle);
  for (const kw of NEGATIVE_VARIANT_KEYWORDS) {
    if (candNorm.includes(kw) && !reqNorm.includes(kw)) return true;
  }
  return false;
}

function durationDeltaAllowed(candidateSec: number, expectedSec?: number): boolean {
  if (!expectedSec || expectedSec <= 10 || !candidateSec || candidateSec <= 10) return true;
  return Math.abs(candidateSec - expectedSec) <= 4;
}

function scoreTrackCandidate(
  candTitle: string,
  candArtist: string,
  candSec: number,
  query: MusicMatchQuery,
): number {
  if (hasForbiddenVariant(candTitle, query.title)) return -1;
  if (!durationDeltaAllowed(candSec, query.durationSec)) return -1;

  const titleSim = computeTokenSimilarity(candTitle, query.title);
  const artistSim = computeTokenSimilarity(`${candArtist} ${candTitle}`, query.artist);
  let score = titleSim * 60 + artistSim * 35;

  const lowerArtist = candArtist.toLowerCase();
  const lowerTitle = candTitle.toLowerCase();
  if (lowerArtist.includes('- topic')) score += 12;
  if (lowerTitle.includes('official audio')) score += 8;
  if (query.durationSec && candSec > 0) {
    const diff = Math.abs(candSec - query.durationSec);
    if (diff <= 1) score += 10;
    else if (diff <= 2) score += 6;
    else if (diff <= 4) score += 2;
  }
  return score;
}

export async function probeYouTubeAudioStreams(
  videoId: string,
  signal?: AbortSignal,
): Promise<{
  audioMaster: AudioMasterVariant | null;
  durationSec: number;
  title?: string;
  author?: string;
  playabilityStatus?: string;
  playabilityReason?: string;
}> {
  const {results, lastStatus, lastReason} = await fetchInnerTubePlayerData(videoId, {
    fastExitAudioOnly: true,
    signal,
  });

  for (const res of results) {
    const headers: UpstreamRequestHeaders = {userAgent: res.userAgent};
    const candidates: RawStreamCandidate[] = res.adaptiveFormats
      .filter((f) => Boolean(f.url) && Boolean(f.mimeType) && f.mimeType!.startsWith('audio/'))
      .map((f) => ({
        id: `yt-${res.clientName.toLowerCase()}-${f.itag ?? 0}`,
        itag: f.itag,
        url: f.url!,
        mimeType: f.mimeType!.split(';')[0].trim(),
        codecs: f.mimeType!,
        width: f.width,
        height: f.height,
        bitrateBps: f.averageBitrate ?? f.bitrate,
        sampleRateHz: f.audioSampleRate ? Number.parseInt(f.audioSampleRate, 10) : 44100,
        contentLength: f.contentLength ? Number.parseInt(f.contentLength, 10) : 0,
        hasVideo: false,
        hasAudio: true,
        headers,
        source: `innertube-${res.clientName.toLowerCase()}`,
      }));

    const audioMaster = selectStrictAudioMaster(candidates, false);
    if (audioMaster) {
      return {
        audioMaster,
        durationSec: res.durationSec,
        title: res.title,
        author: res.author,
      };
    }
  }

  return {
    audioMaster: null,
    durationSec: 0,
    playabilityStatus: lastStatus,
    playabilityReason: lastReason,
  };
}

async function tier1OdesliMatch(
  query: MusicMatchQuery,
  diagnostics: string[],
  discoveredVideoIds: Set<string>,
): Promise<StudioAudioMatchResult | null> {
  if (!query.sourceUrl) return null;
  const apiKey =
    typeof process !== 'undefined' && process.env ? process.env['ODESLI_API_KEY'] : undefined;
  if (!apiKey && odesliPublicDeprecated) {
    return null;
  }

  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2200);
    const keyQuery = apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
    const resp = await fetch(
      `https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(query.sourceUrl)}&userCountry=US${keyQuery}`,
      {signal: ac.signal, headers: {Accept: 'application/json'}},
    );
    clearTimeout(timer);
    if (!resp.ok) {
      if ((resp.status === 401 || resp.status === 403) && !apiKey) {
        odesliPublicDeprecated = true;
      }
      diagnostics.push(`Odesli HTTP ${resp.status}`);
      return null;
    }

    const data = (await resp.json()) as {
      linksByPlatform?: {
        youtubeMusic?: {url?: string};
        youtube?: {url?: string};
      };
    };
    const ytUrl = data.linksByPlatform?.youtubeMusic?.url || data.linksByPlatform?.youtube?.url;
    if (!ytUrl) {
      diagnostics.push('Odesli: no YouTube match');
      return null;
    }

    const vidMatch = ytUrl.match(/(?:v=|\/)([a-zA-Z0-9_-]{11})(?:[?&/]|$)/);
    const videoId = vidMatch?.[1];
    if (!videoId) return null;
    discoveredVideoIds.add(videoId);

    const probed = await probeYouTubeAudioStreams(videoId);
    if (!probed.audioMaster) {
      diagnostics.push(`Odesli (${videoId}): ${probed.playabilityStatus || 'no audio stream'}`);
      return null;
    }
    if (!durationDeltaAllowed(probed.durationSec, query.durationSec)) return null;

    return {
      audioMaster: probed.audioMaster,
      matchedVideoId: videoId,
      matchTier: 'odesli',
      matchConfidence: 0.98,
      durationSec: probed.durationSec || query.durationSec || 0,
    };
  } catch {
    diagnostics.push('Odesli: timeout/unreachable');
    return null;
  }
}

interface YtmSearchHit {
  videoId: string;
  title: string;
  artist: string;
  durationSec: number;
  sourceRankBoost?: number;
}

function parseClockDuration(text: string): number {
  const parts = text
    .trim()
    .split(':')
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => !Number.isNaN(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function collectYtmSongs(node: unknown, out: YtmSearchHit[]): void {
  if (!node || typeof node !== 'object' || out.length >= 12) return;
  if (Array.isArray(node)) {
    for (const item of node) collectYtmSongs(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  const mrlir = obj['musicResponsiveListItemRenderer'] as
    | {
        playlistItemData?: {videoId?: string};
        flexColumns?: {
          musicResponsiveListItemFlexColumnRenderer?: {
            text?: {runs?: {text?: string}[]};
          };
        }[];
      }
    | undefined;

  if (mrlir?.playlistItemData?.videoId) {
    const col0 =
      mrlir.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
    const col1 =
      mrlir.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
    const title = col0.map((r) => r.text || '').join('').trim();
    const metaTexts = col1.map((r) => r.text || '').filter((t) => t.trim() && t.trim() !== '•');
    const durText = metaTexts.find((t) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(t.trim())) ?? '';
    const artist =
      metaTexts.find(
        (t) => !/^\d{1,2}:\d{2}/.test(t.trim()) && t.trim().toLowerCase() !== 'song',
      ) ?? '';
    if (title) {
      out.push({
        videoId: mrlir.playlistItemData.videoId,
        title,
        artist,
        durationSec: parseClockDuration(durText),
        sourceRankBoost: 4,
      });
    }
    return;
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') collectYtmSongs(val, out);
  }
}

function collectWebYouTubeVideos(node: unknown, out: YtmSearchHit[]): void {
  if (!node || typeof node !== 'object' || out.length >= 12) return;
  if (Array.isArray(node)) {
    for (const item of node) collectWebYouTubeVideos(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  const vr = obj['videoRenderer'] as
    | {
        videoId?: string;
        title?: {runs?: {text?: string}[]; simpleText?: string};
        ownerText?: {runs?: {text?: string}[]};
        lengthText?: {simpleText?: string};
      }
    | undefined;

  if (vr?.videoId && /^[a-zA-Z0-9_-]{11}$/.test(vr.videoId)) {
    const title =
      vr.title?.runs?.map((r) => r.text || '').join('').trim() ||
      vr.title?.simpleText?.trim() ||
      '';
    const artist = vr.ownerText?.runs?.map((r) => r.text || '').join('').trim() || '';
    const durText = vr.lengthText?.simpleText || '';
    if (title && durText) {
      out.push({
        videoId: vr.videoId,
        title,
        artist,
        durationSec: parseClockDuration(durText),
        sourceRankBoost: 0,
      });
    }
    return;
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') collectWebYouTubeVideos(val, out);
  }
}

async function searchYtmSongsFast(q: string): Promise<YtmSearchHit[]> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3800);
    const resp = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': BROWSER_UA,
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
      },
      body: JSON.stringify({
        query: q,
        params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20250201.01.00',
            hl: 'en',
            gl: 'US',
          },
        },
      }),
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const json = (await resp.json()) as unknown;
    const hits: YtmSearchHit[] = [];
    collectYtmSongs(json, hits);
    return hits;
  } catch {
    return [];
  }
}

async function searchWebYouTubeFast(q: string): Promise<YtmSearchHit[]> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3800);
    const resp = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': BROWSER_UA,
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
      },
      body: JSON.stringify({
        query: q,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250201.00.00',
            hl: 'en',
            gl: 'US',
          },
        },
      }),
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const json = (await resp.json()) as unknown;
    const hits: YtmSearchHit[] = [];
    collectWebYouTubeVideos(json, hits);
    return hits;
  } catch {
    return [];
  }
}

async function raceCandidateBatch(
  batch: {hit: YtmSearchHit; score: number}[],
  query: MusicMatchQuery,
): Promise<{winner: StudioAudioMatchResult | null; lastStatus?: string}> {
  if (batch.length === 0) return {winner: null};
  const batchAbort = new AbortController();
  let lastStatus: string | undefined;

  try {
    const winner = await Promise.any(
      batch.map(async ({hit, score}): Promise<StudioAudioMatchResult> => {
        const probed = await probeYouTubeAudioStreams(hit.videoId, batchAbort.signal);
        if (!probed.audioMaster) {
          if (probed.playabilityStatus) lastStatus = probed.playabilityStatus;
          throw new Error(probed.playabilityStatus || 'NO_AUDIO');
        }
        if (!durationDeltaAllowed(probed.durationSec, query.durationSec)) {
          throw new Error('DURATION_MISMATCH');
        }
        return {
          audioMaster: probed.audioMaster,
          matchedVideoId: hit.videoId,
          matchTier: 'innertube_art',
          matchConfidence: Math.min(0.96, score / 100),
          durationSec: probed.durationSec || hit.durationSec || query.durationSec || 0,
        };
      }),
    );
    batchAbort.abort();
    return {winner};
  } catch {
    return {winner: null, lastStatus};
  }
}

async function tier2InnerTubeArtTrackMatch(
  query: MusicMatchQuery,
  diagnostics: string[],
  discoveredVideoIds: Set<string>,
): Promise<StudioAudioMatchResult | null> {
  const searchQueries = buildSearchQueryVariants(query.artist, query.title);
  const cleanPairQuery = `${query.artist} - ${query.title}`.trim();
  const ytmPrimaryQuery = searchQueries[0] || cleanPairQuery;
  const translitFallback = searchQueries.find(
    (q) => q !== ytmPrimaryQuery && q !== cleanPairQuery,
  );

  // Fire YTM Art Track search + Standard YouTube search + visitorData warm-up IN PARALLEL!
  const [ytmHits, webHits, altHits] = await Promise.all([
    searchYtmSongsFast(ytmPrimaryQuery),
    searchWebYouTubeFast(cleanPairQuery),
    translitFallback ? searchWebYouTubeFast(translitFallback) : Promise.resolve([]),
    fetchFastYouTubeVisitorData(),
  ]);

  const byVideoId = new Map<string, {hit: YtmSearchHit; score: number}>();
  for (const hit of [...ytmHits, ...webHits, ...altHits]) {
    const rawScore = scoreTrackCandidate(hit.title, hit.artist, hit.durationSec, query);
    if (rawScore < 35) continue;
    const totalScore = rawScore + (hit.sourceRankBoost ?? 0);
    const existing = byVideoId.get(hit.videoId);
    if (!existing || totalScore > existing.score) {
      byVideoId.set(hit.videoId, {hit, score: totalScore});
    }
  }

  // Interleave best YTM Art Track + best Web YouTube official upload in Batch 1 so even if Art Tracks
  // hit LOGIN_REQUIRED on a datacenter IP, Batch 1 exits immediately in ~250ms with the playable Web hit!
  const sorted = [...byVideoId.values()].sort((a, b) => b.score - a.score);
  const topArt = sorted.filter((r) => (r.hit.sourceRankBoost ?? 0) > 0);
  const topWeb = sorted.filter((r) => (r.hit.sourceRankBoost ?? 0) === 0);

  const ordered: {hit: YtmSearchHit; score: number}[] = [];
  const seen = new Set<string>();
  const pushItem = (item?: {hit: YtmSearchHit; score: number}) => {
    if (!item || seen.has(item.hit.videoId)) return;
    seen.add(item.hit.videoId);
    ordered.push(item);
    discoveredVideoIds.add(item.hit.videoId);
  };

  for (let i = 0; i < 4; i++) {
    pushItem(topArt[i]);
    pushItem(topWeb[i]);
  }
  for (const item of sorted) pushItem(item);

  // Race Batch 1 (top 3 interleaved candidates) with Promise.any fast-exit!
  const batch1 = ordered.slice(0, 3);
  const res1 = await raceCandidateBatch(batch1, query);
  if (res1.winner) return res1.winner;

  // Race Batch 2 (next 3 candidates) if Batch 1 was unavailable
  const batch2 = ordered.slice(3, 6);
  const res2 = await raceCandidateBatch(batch2, query);
  if (res2.winner) return res2.winner;

  const statusNote = res1.lastStatus || res2.lastStatus;
  diagnostics.push(
    statusNote
      ? `InnerTube (${batch1.length + batch2.length} candidates): ${statusNote}`
      : `InnerTube: no playable audio match (${batch1.length + batch2.length} checked)`,
  );
  return null;
}

let cachedScClientId: string | null = null;

async function fetchSoundCloudClientId(): Promise<string | null> {
  if (cachedScClientId) return cachedScClientId;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4000);
    const homeResp = await fetch('https://soundcloud.com/', {
      signal: ac.signal,
      headers: {'User-Agent': BROWSER_UA},
    });
    const html = await homeResp.text();
    const scriptMatches = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[a-zA-Z0-9_-]+\.js/g)]
      .map((m) => m[0])
      .slice(-5);
    for (const scriptUrl of scriptMatches) {
      const jsResp = await fetch(scriptUrl, {signal: ac.signal});
      const jsText = await jsResp.text();
      const cidMatch = jsText.match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{24,40})["']/);
      if (cidMatch?.[1]) {
        cachedScClientId = cidMatch[1];
        clearTimeout(timer);
        return cachedScClientId;
      }
    }
    clearTimeout(timer);
  } catch {
    // Ignore
  }
  return null;
}

async function tier3SoundCloudMatch(
  query: MusicMatchQuery,
  diagnostics: string[],
): Promise<StudioAudioMatchResult | null> {
  const clientId = await fetchSoundCloudClientId();
  if (!clientId) {
    diagnostics.push('SoundCloud: client_id unavailable');
    return null;
  }
  try {
    const q = `${query.artist} ${query.title}`.trim();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4000);
    const resp = await fetch(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&client_id=${encodeURIComponent(clientId)}&limit=10`,
      {signal: ac.signal, headers: {'User-Agent': BROWSER_UA}},
    );
    clearTimeout(timer);
    if (!resp.ok) {
      diagnostics.push(`SoundCloud HTTP ${resp.status}`);
      return null;
    }
    const data = (await resp.json()) as {
      collection?: {
        title?: string;
        duration?: number;
        track_authorization?: string;
        user?: {username?: string};
        media?: {
          transcodings?: {
            url?: string;
            snipped?: boolean;
            format?: {protocol?: string; mime_type?: string};
          }[];
        };
      }[];
    };

    const tracks = data.collection ?? [];
    for (const tr of tracks) {
      const durSec = Math.round((tr.duration ?? 0) / 1000);
      const score = scoreTrackCandidate(tr.title || '', tr.user?.username || '', durSec, query);
      if (score < 40) continue;

      const transcodings = tr.media?.transcodings ?? [];
      const chosen =
        transcodings.find((t) => !t.snipped && t.format?.protocol === 'progressive' && t.url) ??
        transcodings.find(
          (t) =>
            !t.snipped &&
            t.format?.protocol === 'hls' &&
            (t.format?.mime_type ?? '').includes('mp4') &&
            t.url,
        ) ??
        transcodings.find((t) => !t.snipped && t.format?.protocol === 'hls' && t.url);
      if (!chosen?.url) continue;

      const authParam = tr.track_authorization
        ? `&track_authorization=${encodeURIComponent(tr.track_authorization)}`
        : '';
      const streamResp = await fetch(
        `${chosen.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
        {headers: {'User-Agent': BROWSER_UA}},
      );
      if (!streamResp.ok) continue;
      const streamJson = (await streamResp.json()) as {url?: string};
      if (!streamJson.url) continue;

      const isHls = chosen.format?.protocol === 'hls' || streamJson.url.includes('.m3u8');
      const rawMime = (chosen.format?.mime_type || '').toLowerCase();
      const isMp4 = rawMime.includes('mp4') || rawMime.includes('aac');
      const resolvedMime = isMp4 ? 'audio/mp4' : 'audio/mpeg';

      if (isHls) {
        return {
          audioMaster: {
            id: isMp4 ? 'sc-hls-aac' : 'sc-hls-mp3',
            ext: isMp4 ? 'm4a' : 'mp3',
            mimeType: resolvedMime,
            codec: isMp4 ? 'AAC Studio' : 'MP3 Direct',
            bitrateKbps: isMp4 ? 160 : 128,
            bitrateLabel: isMp4 ? '160 kbps AAC' : '128 kbps MP3',
            sampleRateHz: 44100,
            estimatedBytes: 0,
            url: streamJson.url,
            headers: {userAgent: BROWSER_UA},
            source: 'soundcloud-hls',
            isHls: true,
            recommended: true,
          },
          matchTier: 'soundcloud',
          matchConfidence: Math.min(0.88, score / 100),
          durationSec: durSec,
        };
      }

      const audioMaster = selectStrictAudioMaster(
        [
          {
            id: 'sc-progressive',
            url: streamJson.url,
            mimeType: rawMime.split(';')[0] || 'audio/mpeg',
            bitrateBps: 128_000,
            hasAudio: true,
            hasVideo: false,
            headers: {userAgent: BROWSER_UA},
            source: 'soundcloud',
          },
        ],
        false,
      );
      if (audioMaster) {
        return {
          audioMaster,
          matchTier: 'soundcloud',
          matchConfidence: Math.min(0.88, score / 100),
          durationSec: durSec,
        };
      }
    }
    diagnostics.push('SoundCloud: no strict match');
  } catch {
    diagnostics.push('SoundCloud: request failed');
  }
  return null;
}

const PIPED_MIRRORS = [
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
];
const INVIDIOUS_MIRRORS = ['https://inv.nadeko.net', 'https://invidious.nerdvpn.de'];

async function probeMirrorByVideoId(
  videoId: string,
): Promise<{audioMaster: AudioMasterVariant; durationSec: number} | null> {
  const raceAbort = new AbortController();
  const raceTimer = setTimeout(() => raceAbort.abort(), 3200);

  const pipedTasks = PIPED_MIRRORS.map(async (host) => {
    const resp = await fetch(`${host}/streams/${encodeURIComponent(videoId)}`, {
      signal: raceAbort.signal,
      headers: {Accept: 'application/json', 'User-Agent': BROWSER_UA},
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const stJson = (await resp.json()) as {
      duration?: number;
      audioStreams?: {url?: string; mimeType?: string; bitrate?: number; codec?: string}[];
    };
    const candidates: RawStreamCandidate[] = (stJson.audioStreams ?? [])
      .filter((a) => Boolean(a.url) && Boolean(a.mimeType))
      .map((a, idx) => ({
        id: `piped-${idx}`,
        url: a.url!,
        mimeType: a.mimeType!.split(';')[0],
        codecs: a.codec,
        bitrateBps: a.bitrate,
        hasVideo: false,
        hasAudio: true,
        headers: {userAgent: BROWSER_UA},
        source: 'piped-mirror',
      }));
    const audioMaster = selectStrictAudioMaster(candidates, false);
    if (!audioMaster) throw new Error('empty');
    return {audioMaster, durationSec: stJson.duration || 0};
  });

  const invTasks = INVIDIOUS_MIRRORS.map(async (host) => {
    const resp = await fetch(`${host}/api/v1/videos/${encodeURIComponent(videoId)}`, {
      signal: raceAbort.signal,
      headers: {Accept: 'application/json', 'User-Agent': BROWSER_UA},
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      lengthSeconds?: number;
      adaptiveFormats?: {url?: string; type?: string; bitrate?: string; clen?: string}[];
    };
    const candidates: RawStreamCandidate[] = (data.adaptiveFormats ?? [])
      .filter((a) => Boolean(a.url) && (a.type ?? '').toLowerCase().startsWith('audio/'))
      .map((a, idx) => ({
        id: `inv-${idx}`,
        url: a.url!,
        mimeType: a.type!.split(';')[0],
        codecs: a.type,
        bitrateBps: Number(a.bitrate || 0),
        contentLength: Number(a.clen || 0),
        hasVideo: false,
        hasAudio: true,
        headers: {userAgent: BROWSER_UA},
        source: 'invidious-mirror',
      }));
    const audioMaster = selectStrictAudioMaster(candidates, false);
    if (!audioMaster) throw new Error('empty');
    return {audioMaster, durationSec: data.lengthSeconds || 0};
  });

  try {
    const winner = await Promise.any([...pipedTasks, ...invTasks]);
    raceAbort.abort();
    return winner;
  } catch {
    return null;
  } finally {
    clearTimeout(raceTimer);
  }
}

async function tier4MirrorMatch(
  query: MusicMatchQuery,
  diagnostics: string[],
  discoveredVideoIds: Set<string>,
): Promise<StudioAudioMatchResult | null> {
  for (const vid of [...discoveredVideoIds].slice(0, 3)) {
    const res = await probeMirrorByVideoId(vid);
    if (res && durationDeltaAllowed(res.durationSec, query.durationSec)) {
      return {
        audioMaster: res.audioMaster,
        matchedVideoId: vid,
        matchTier: 'mirror',
        matchConfidence: 0.9,
        durationSec: res.durationSec || query.durationSec || 0,
      };
    }
  }

  diagnostics.push('Mirrors: unavailable');
  return null;
}

export async function resolveStudioAudioMaster(
  query: MusicMatchQuery,
): Promise<StudioAudioMatchResult> {
  const cacheKey = getMatchCacheKey(query);
  const cached = getCachedMatch(cacheKey);
  if (cached) return cached;

  const diagnostics: string[] = [];
  const discoveredVideoIds = new Set<string>();

  const tier1 = await tier1OdesliMatch(query, diagnostics, discoveredVideoIds);
  if (tier1) {
    setCachedMatch(cacheKey, tier1);
    return tier1;
  }

  const tier2 = await tier2InnerTubeArtTrackMatch(query, diagnostics, discoveredVideoIds);
  if (tier2) {
    setCachedMatch(cacheKey, tier2);
    return tier2;
  }

  const tier3 = await tier3SoundCloudMatch(query, diagnostics);
  if (tier3) {
    setCachedMatch(cacheKey, tier3);
    return tier3;
  }

  const tier4 = await tier4MirrorMatch(query, diagnostics, discoveredVideoIds);
  if (tier4) {
    setCachedMatch(cacheKey, tier4);
    return tier4;
  }

  const trace = diagnostics.length > 0 ? ` [${diagnostics.join(' | ')}]` : '';
  throw new ResolveStageError({
    message: `Could not match a verified Studio Master audio stream for "${query.artist} - ${query.title}".${trace}`,
    stage: 'music_match',
    errorCode: 'STUDIO_MASTER_UNAVAILABLE',
    httpStatus: 422,
  });
}

/**
 * Tier 3 Lightweight Shared Backend Handler for Synced Lyrics & Transcripts.
 * Web-Standard (Request -> Response) so it runs identically on Angular SSR (Node/Express)
 * and Cloudflare Pages Functions.
 *
 * Only invoked on:
 * - Tier 3 fallback (`GET /api/lyrics/captions?videoId=...&lang=...`): YouTube timedtext captions
 * - Contextual code-switching batch translation (`POST /api/lyrics/translate`)
 *
 * High-Concurrency Protection:
 * - Bounded LRU caches (`transcriptCache`, `translationCache`) serve repeat hits in <1ms.
 * - In-Flight Request Coalescing (`captionsInFlight`, `translateInFlight`) merges identical
 *   concurrent requests into a single upstream call so traffic spikes never overload YouTube or GTX.
 */

import {isArabiziLine, normalizeArabiziLine} from './arabiziNormalizer';
import {
  type EdgeRuntimeHooks,
  hashEdgeKey,
  readEdgeCacheJson,
  writeEdgeCacheJson,
} from '../shared/edgeCache';
import {
  API_SECURITY_HEADERS,
  verifyApiCallerGuard,
  verifyOptionalTurnstile,
} from '../shared/apiSecurity';

export interface LyricsApiRuntimeHooks extends EdgeRuntimeHooks {
  turnstileSecretKey?: string;
}

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const CAPTION_LANG_HINT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const EDGE_CACHE_TTL_SEC = 86_400; // 24h Cloudflare Edge s-maxage

const ALLOWED_LANGS = new Set([
  'ar',
  'en',
  'fr',
  'es',
  'de',
  'tr',
  'it',
  'pt',
  'ja',
  'ko',
  'ru',
  'hi',
  'zh-CN',
]);

const PRIORITY_SPOKEN_LANGS = new Set(['fr', 'ar', 'en', 'es', 'pt']);

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const NEGATIVE_CACHE_TTL_MS = 1000 * 60 * 30; // 30 minutes
const MAX_CACHE_ENTRIES = 250;

interface CachedCaptionPayload {
  format: 'json3' | 'vtt';
  content: string;
  language: string;
}

const transcriptCache = new Map<string, CacheEntry<CachedCaptionPayload | null>>();
const translationCache = new Map<string, CacheEntry<string[]>>();

// In-Flight Request Coalescing Maps: N concurrent callers for the same key share 1 upstream Promise
const captionsInFlight = new Map<string, Promise<CachedCaptionPayload | null>>();
const translateInFlight = new Map<string, Promise<string[]>>();

function getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
}

function setCached<T>(
  map: Map<string, CacheEntry<T>>,
  key: string,
  value: T,
  ttlMs = CACHE_TTL_MS,
): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, {value, expiresAt: Date.now() + ttlMs});
}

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

interface YtCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  vssId?: string;
  isTranslatable?: boolean;
}

interface YtAudioTrack {
  defaultCaptionTrackIndex?: number;
  captionTrackIndices?: number[];
}

function normalizeLangBase(code: string | undefined): string {
  if (!code) return '';
  return code.trim().toLowerCase().split(/[-_]/)[0] || '';
}

function matchesLangHint(trackLang: string | undefined, hint: string): boolean {
  if (!trackLang || !hint) return false;
  const t = trackLang.trim().toLowerCase();
  const h = hint.trim().toLowerCase();
  return t === h || t.startsWith(`${h}-`) || normalizeLangBase(t) === normalizeLangBase(h);
}

function scoreCaptionTrack(
  track: YtCaptionTrack,
  index: number,
  langHint: string,
  defaultCaptionIndex: number | undefined,
): number {
  let score = 0;
  const isManual = track.kind !== 'asr';
  const baseLang = normalizeLangBase(track.languageCode);

  // Strongly prefer human-authored captions over auto-generated (asr)
  if (isManual) score += 100;

  // Prefer track matching the song's inferred language hint (e.g. `fr` or `ar` for Rai/bilingual)
  if (langHint && matchesLangHint(track.languageCode, langHint)) {
    score += 65;
  }

  // Respect the creator's default caption track when available
  if (defaultCaptionIndex !== undefined && index === defaultCaptionIndex) {
    score += 30;
  }

  // Prefer primary supported lyric languages over unrelated translated tracks
  if (PRIORITY_SPOKEN_LANGS.has(baseLang)) {
    score += 14;
  }

  // Slight tie-breaker for original-language vssId (`.fr`, `.ar`, `a.fr`) vs forced translations
  if (track.vssId && !track.vssId.includes('t.')) {
    score += 4;
  }

  return score;
}

function isAllowedYoutubeCaptionUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== 'https:' ||
      (!parsed.hostname.endsWith('.youtube.com') && parsed.hostname !== 'www.youtube.com')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function downloadCaptionTrack(
  track: YtCaptionTrack,
  signal: AbortSignal,
): Promise<CachedCaptionPayload | null> {
  if (!track.baseUrl) return null;
  const captionUrl = isAllowedYoutubeCaptionUrl(track.baseUrl);
  if (!captionUrl) return null;

  const lang = track.languageCode || 'und';

  // Primary: `fmt=json3` preserves word-level segment timings
  const json3Url = new URL(captionUrl.toString());
  json3Url.searchParams.set('fmt', 'json3');
  const json3Res = await fetch(json3Url.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Accept: 'application/json,text/plain,*/*',
    },
    signal,
  }).catch(() => null);

  if (json3Res?.ok) {
    const json3Text = await json3Res.text();
    if (json3Text && json3Text.trim().startsWith('{') && json3Text.includes('"events"')) {
      return {
        format: 'json3',
        content: json3Text,
        language: lang,
      };
    }
  }

  // Secondary: `fmt=vtt`
  const vttUrl = new URL(captionUrl.toString());
  vttUrl.searchParams.set('fmt', 'vtt');
  const vttRes = await fetch(vttUrl.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Accept: 'text/vtt,text/plain,*/*',
    },
    signal,
  }).catch(() => null);

  if (!vttRes?.ok) return null;
  const content = await vttRes.text();
  if (!content || !content.includes('-->')) return null;

  return {
    format: 'vtt',
    content,
    language: lang,
  };
}

async function fetchYoutubeTimedText(
  videoId: string,
  langHint = '',
): Promise<CachedCaptionPayload | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7_500);

  try {
    const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.android.youtube/19.29.37 (Linux; U; Android 14) gzip',
        'X-YouTube-Client-Name': '3',
        'X-YouTube-Client-Version': '19.29.37',
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '19.29.37',
            androidSdkVersion: 34,
            hl: langHint || 'en',
            gl: 'US',
          },
        },
      }),
      signal: controller.signal,
    });

    if (!playerRes.ok) return null;
    const playerJson = (await playerRes.json()) as {
      captions?: {
        playerCaptionsTracklistRenderer?: {
          captionTracks?: YtCaptionTrack[];
          audioTracks?: YtAudioTrack[];
        };
      };
    };

    const renderer = playerJson.captions?.playerCaptionsTracklistRenderer;
    const tracks = renderer?.captionTracks ?? [];
    if (tracks.length === 0) return null;

    const defaultCaptionIndex = renderer?.audioTracks?.[0]?.defaultCaptionTrackIndex;

    const ranked = tracks
      .map((track, index) => ({
        track,
        score: scoreCaptionTrack(track, index, langHint, defaultCaptionIndex),
      }))
      .filter((entry) => Boolean(entry.track.baseUrl))
      .sort((a, b) => b.score - a.score);

    // Try top-ranked caption track first, then fall back to second-best if empty
    for (const candidate of ranked.slice(0, 2)) {
      const payload = await downloadCaptionTrack(candidate.track, controller.signal);
      if (payload) return payload;
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ─── Context-Aware Code-Switching Translation (FR / AR / EN / ES / PT) ───

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/g;
const LATIN_CHAR_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]/g;
const JAPANESE_KANA_RE = /[\u3040-\u30FF]/;
const CJK_RE = /[\u4E00-\u9FFF]/;
const HANGUL_RE = /[\uAC00-\uD7AF]/;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const DEVANAGARI_RE = /[\u0900-\u097F]/;

const NON_TRANSLATABLE_LINE_RE =
  /^(?:[\s\d.,!?'"()\-–—♪♫*~]+|(?:oh|ooh|ah|aah|uh|yeah|yea|hey|la|na|da|woah|whoa|eh|hm|hmm|mm|ay|aye|yo|ha|haha)(?:[\s,!-]+(?:oh|ooh|ah|aah|uh|yeah|yea|hey|la|na|da|woah|whoa|eh|hm|hmm|mm|ay|aye|yo|ha|haha))*)$/i;

const FRENCH_DIACRITIC_RE = /[éèêëàâùûôîïœ]/i;
const FRENCH_WORDS_RE =
  /\b(?:je|tu|il|elle|nous|vous|ils|elles|c'est|j'ai|n'est|qu'il|qu'elle|d'un|d'une|pour|avec|dans|mais|comme|tout|tous|rien|mon|ton|son|mes|tes|ses|une|des|les|aux|qui|que|quoi|pas|plus|jamais|toujours|coeur|cœur|amour|vie|écoute|ecoute|répond|donne|veux|peux|suis|sont|moi|toi|lui|sans|elle|côté|cote|passée|existais)\b/gi;

const SPANISH_DIACRITIC_RE = /[ñ¿¡]/i;
const SPANISH_WORDS_RE =
  /\b(?:yo|tú|ella|nosotros|que|para|con|por|pero|como|todo|todos|nada|mis|tus|sus|una|uno|los|las|del|sin|más|mas|siempre|nunca|corazón|corazon|amor|vida|quiero|puedo|estoy|eres|somos|contigo|conmigo|noche|beso|dime|ven|mira|porque|cuando|donde|aqui|aquí)\b/gi;

const PORTUGUESE_DIACRITIC_RE = /[ãõ]/i;
const PORTUGUESE_WORDS_RE =
  /\b(?:eu|você|voce|vocês|ele|ela|nós|pra|com|mas|tudo|todos|meu|minha|teu|tua|seu|sua|uma|uns|umas|dos|das|sem|mais|sempre|nunca|coração|coracao|saudade|não|nao|estou|sou|quero|posso|noite|beijo|vem|olha|aqui|quando|onde|também|tambem)\b/gi;

const ENGLISH_WORDS_RE =
  /\b(?:the|and|you|your|you're|i'm|i'll|don't|can't|won't|didn't|with|from|that|this|they|them|have|been|will|would|could|should|what|when|where|why|know|just|like|love|heart|baby|never|always|about|around|through|because|really|wanna|gonna|gotta|right|night|light|feel|back|down)\b/gi;

interface LineLangDetection {
  lang: string; // 'ar' | 'fr' | 'es' | 'pt' | 'en' | 'ja' | 'ko' | 'ru' | 'hi' | 'zh-CN' | 'auto' | 'skip'
  confident: boolean;
}

function countMatches(text: string, re: RegExp): number {
  const m = text.match(re);
  return m ? m.length : 0;
}

function detectLineSourceLang(line: string): LineLangDetection {
  const trimmed = line.trim();
  if (!trimmed || NON_TRANSLATABLE_LINE_RE.test(trimmed)) {
    return {lang: 'skip', confident: true};
  }

  const arabicCount = countMatches(trimmed, ARABIC_CHAR_RE);
  const latinCount = countMatches(trimmed, LATIN_CHAR_RE);

  if (arabicCount >= 2 && latinCount === 0) {
    return {lang: 'ar', confident: true};
  }
  if (arabicCount >= 2 && latinCount >= 2) {
    // Mixed intra-line code-switching (e.g. French + Arabic on one line): let GTX auto-detect segmentally
    return {lang: 'auto', confident: false};
  }
  if (arabicCount >= 2 && arabicCount > latinCount) {
    return {lang: 'ar', confident: true};
  }

  if (JAPANESE_KANA_RE.test(trimmed)) return {lang: 'ja', confident: true};
  if (HANGUL_RE.test(trimmed)) return {lang: 'ko', confident: true};
  if (CYRILLIC_RE.test(trimmed)) return {lang: 'ru', confident: true};
  if (DEVANAGARI_RE.test(trimmed)) return {lang: 'hi', confident: true};
  if (CJK_RE.test(trimmed)) return {lang: 'zh-CN', confident: true};

  // Detect Maghrebi / Arabic Arabizi BEFORE Latin language heuristics
  // (e.g. "Ndoweb 9elbi m3ak", "Chada chma3... tafya")
  if (isArabiziLine(trimmed)) {
    return {lang: 'arabizi', confident: true};
  }

  if (latinCount >= 3) {
    const frScore =
      countMatches(trimmed, FRENCH_WORDS_RE) + (FRENCH_DIACRITIC_RE.test(trimmed) ? 1.5 : 0);
    const esScore =
      countMatches(trimmed, SPANISH_WORDS_RE) + (SPANISH_DIACRITIC_RE.test(trimmed) ? 2 : 0);
    const ptScore =
      countMatches(trimmed, PORTUGUESE_WORDS_RE) + (PORTUGUESE_DIACRITIC_RE.test(trimmed) ? 2.5 : 0);
    const enScore = countMatches(trimmed, ENGLISH_WORDS_RE);

    const scores: {lang: string; score: number}[] = [
      {lang: 'fr', score: frScore},
      {lang: 'es', score: esScore},
      {lang: 'pt', score: ptScore},
      {lang: 'en', score: enScore},
    ].sort((a, b) => b.score - a.score);

    const top = scores[0];
    const second = scores[1];
    if (top.score >= 1.5 && top.score > second.score + 0.4) {
      return {lang: top.lang, confident: top.score >= 2};
    }
  }

  return {lang: 'auto', confident: false};
}

async function translateChunk(
  lines: string[],
  targetLang: string,
  sourceLang = 'auto',
): Promise<string[]> {
  if (lines.length === 0) return [];

  // Join with an unambiguous numeric tag per line so multi-line poetic context is preserved
  // while keeping exact 1-to-1 line alignment after batch translation.
  const numberedInput = lines.map((line, i) => `⟪${i}⟫ ${line}`).join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const sl = sourceLang || 'auto';
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(numberedInput)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; A7MusicLyrics/1.0)',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return lines;

    const payload = (await res.json()) as unknown[];
    const segments = Array.isArray(payload[0]) ? (payload[0] as unknown[]) : [];
    const combined = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('');

    if (!combined.trim()) return lines;

    // Parse back by `⟪index⟫` markers first
    const mapped = new Array<string>(lines.length);
    const markerRe = /⟪\s*(\d+)\s*⟫\s*([\s\S]*?)(?=(?:\n?\s*⟪\s*\d+\s*⟫)|$)/g;
    let m: RegExpExecArray | null;
    let matchedCount = 0;
    while ((m = markerRe.exec(combined)) !== null) {
      const idx = Number.parseInt(m[1], 10);
      if (idx >= 0 && idx < lines.length) {
        mapped[idx] = m[2].replace(/\s+/g, ' ').trim();
        matchedCount++;
      }
    }

    if (matchedCount >= Math.ceil(lines.length * 0.6)) {
      return lines.map((orig, i) => mapped[i] || orig);
    }

    // Fallback: line-by-line split if translation engine altered markers
    const splitLines = combined
      .split('\n')
      .map((l) => l.replace(/^⟪\s*\d+\s*⟫\s*/, '').trim())
      .filter(Boolean);

    return lines.map((orig, i) => splitLines[i] || orig);
  } catch {
    return lines;
  } finally {
    clearTimeout(timer);
  }
}

interface IndexedChunk {
  sourceLang: string;
  indices: number[];
  items: string[];
}

function packIntoChunks(
  sourceLang: string,
  entries: {index: number; text: string}[],
): IndexedChunk[] {
  const chunks: IndexedChunk[] = [];
  let currentIndices: number[] = [];
  let currentItems: string[] = [];
  let currentChars = 0;

  for (const entry of entries) {
    const lineLen = entry.text.length + 10;
    if (currentItems.length > 0 && currentChars + lineLen > 1650) {
      chunks.push({sourceLang, indices: currentIndices, items: currentItems});
      currentIndices = [];
      currentItems = [];
      currentChars = 0;
    }
    currentIndices.push(entry.index);
    currentItems.push(entry.text);
    currentChars += lineLen;
  }

  if (currentItems.length > 0) {
    chunks.push({sourceLang, indices: currentIndices, items: currentItems});
  }
  return chunks;
}

/**
 * Translates an entire lyric sheet in ONE request while gracefully handling code-switching
 * (e.g., French + Arabic in Rai, English + Spanish, Portuguese + English):
 * - Preserves lines already written in `targetLang` untouched (never mangles Arabic choruses when tl=ar).
 * - Groups distinct source languages so each language translates with explicit `sl=<lang>` context
 *   in parallel and reassembles cleanly by original line index.
 */
async function translateLinesContextAware(
  cleanLines: string[],
  targetLang: string,
): Promise<string[]> {
  const results = cleanLines.slice();
  const baseTarget = normalizeLangBase(targetLang);

  const detections = cleanLines.map((line) => detectLineSourceLang(line));

  // Count distinct confident source languages to detect true code-switching
  const langCounts = new Map<string, number>();
  for (const det of detections) {
    if (det.lang !== 'skip' && det.lang !== 'auto') {
      langCounts.set(det.lang, (langCounts.get(det.lang) ?? 0) + 1);
    }
  }

  // Find the dominant language for uncertain/short Latin lines when a song has one clear main language
  let dominantLang = 'auto';
  let dominantCount = 0;
  for (const [lang, count] of langCounts.entries()) {
    if (count > dominantCount) {
      dominantCount = count;
      dominantLang = lang;
    }
  }

  const isCodeSwitching = langCounts.size >= 2;
  const groups = new Map<string, {index: number; text: string}[]>();

  for (let i = 0; i < cleanLines.length; i++) {
    const text = cleanLines[i];
    const det = detections[i];

    // Skip blank/vocalization lines
    if (det.lang === 'skip') continue;

    // Arabizi / Maghrebi Darija pre-normalization (e.g. "Ndoweb 9elbi m3ak" -> "نذوّب قلبي معاك")
    if (det.lang === 'arabizi') {
      const normalized = normalizeArabiziLine(text);
      if (baseTarget === 'ar') {
        if (!normalized.hasRemainingLatin) {
          // Pure Arabizi -> cohesive Arabic script directly, zero mangled digits!
          results[i] = normalized.arabicLine;
          continue;
        }
        // Mixed Arabizi + French line -> translate only the remaining French words into Arabic
        const bucket = groups.get('fr');
        if (bucket) bucket.push({index: i, text: normalized.arabicLine});
        else groups.set('fr', [{index: i, text: normalized.arabicLine}]);
        continue;
      }

      // Translating Arabizi to EN / FR / ES / etc.: send normalized Arabic script via `sl=ar`
      const bucket = groups.get('ar');
      if (bucket) bucket.push({index: i, text: normalized.arabicLine});
      else groups.set('ar', [{index: i, text: normalized.arabicLine}]);
      continue;
    }

    // Preserve lines already written in the target language (e.g. Arabic chorus when translating to Arabic)
    if (det.confident && normalizeLangBase(det.lang) === baseTarget) {
      continue;
    }

    let assignedLang: string;
    if (isCodeSwitching) {
      // Group each detected language separately so FR lines use sl=fr and AR lines use sl=ar
      assignedLang = det.lang !== 'auto' ? det.lang : dominantLang;
      // Avoid forcing non-Latin dominant language onto a Latin 'auto' line
      if (
        det.lang === 'auto' &&
        assignedLang === 'ar' &&
        countMatches(text, ARABIC_CHAR_RE) === 0
      ) {
        assignedLang = 'auto';
      }
    } else {
      // Single-language song: keep full sequential stanza context in one group
      assignedLang = dominantCount >= 3 ? dominantLang : 'auto';
    }

    // Do not translate lines whose resolved group matches targetLang
    if (assignedLang !== 'auto' && normalizeLangBase(assignedLang) === baseTarget) {
      continue;
    }

    const bucket = groups.get(assignedLang);
    if (bucket) {
      bucket.push({index: i, text});
    } else {
      groups.set(assignedLang, [{index: i, text}]);
    }
  }

  const allChunks: IndexedChunk[] = [];
  for (const [srcLang, entries] of groups.entries()) {
    allChunks.push(...packIntoChunks(srcLang, entries));
  }

  if (allChunks.length === 0) {
    return results;
  }

  const translatedChunks = await Promise.all(
    allChunks.map((chunk) => translateChunk(chunk.items, targetLang, chunk.sourceLang)),
  );

  for (let ci = 0; ci < allChunks.length; ci++) {
    const chunk = allChunks[ci];
    const translated = translatedChunks[ci];
    for (let j = 0; j < chunk.indices.length; j++) {
      const targetIdx = chunk.indices[j];
      const value = translated[j]?.trim();
      if (value) {
        results[targetIdx] = value;
      }
    }
  }

  return results;
}

function hashTranslationKey(targetLang: string, lines: string[]): string {
  const raw = `v3::${targetLang}::${lines.join('\n')}`;
  return `${targetLang}:${lines.length}:${hashEdgeKey(raw)}`;
}

async function handleFallbackGet(url: URL, hooks?: EdgeRuntimeHooks): Promise<Response> {
  const videoId = (url.searchParams.get('videoId') ?? '').trim();
  if (!YOUTUBE_ID_RE.test(videoId)) {
    return jsonResponse({error: 'Invalid videoId parameter.'}, 400);
  }

  const rawLang = (url.searchParams.get('lang') ?? '').trim().toLowerCase();
  const langHint = CAPTION_LANG_HINT_RE.test(rawLang) ? normalizeLangBase(rawLang) : '';
  const cacheKey = langHint ? `${videoId}:${langHint}` : videoId;

  // Layer 1: In-isolate LRU (<1ms)
  const cached = getCached(transcriptCache, cacheKey);
  if (cached !== undefined) {
    if (!cached) {
      return jsonResponse({error: 'No timed transcript available.'}, 404, {
        'Cache-Control': 'public, max-age=1800, s-maxage=1800',
      });
    }
    return jsonResponse({...cached, cached: true}, 200, {
      'Cache-Control': `public, max-age=3600, s-maxage=${EDGE_CACHE_TTL_SEC}`,
    });
  }

  // Layer 2: Cloudflare Edge Cache (`caches.default`) across all worker isolates (<20ms globally)
  const edgeHit = await readEdgeCacheJson<CachedCaptionPayload>('lyrics-captions-v2', cacheKey);
  if (edgeHit) {
    setCached(transcriptCache, cacheKey, edgeHit);
    return jsonResponse({...edgeHit, cached: true, edgeCache: true}, 200, {
      'Cache-Control': `public, max-age=3600, s-maxage=${EDGE_CACHE_TTL_SEC}`,
    });
  }

  // Layer 3: In-Flight Request Coalescing -> single upstream YouTube fetch per videoId
  let pending = captionsInFlight.get(cacheKey);
  if (!pending) {
    pending = fetchYoutubeTimedText(videoId, langHint)
      .then((fetched) => {
        setCached(
          transcriptCache,
          cacheKey,
          fetched,
          fetched ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS,
        );
        if (fetched) {
          writeEdgeCacheJson('lyrics-captions-v2', cacheKey, fetched, EDGE_CACHE_TTL_SEC, hooks);
        }
        return fetched;
      })
      .finally(() => {
        captionsInFlight.delete(cacheKey);
      });
    captionsInFlight.set(cacheKey, pending);
  }

  const fetched = await pending;
  if (!fetched) {
    return jsonResponse({error: 'No timed transcript available.'}, 404, {
      'Cache-Control': 'public, max-age=1800, s-maxage=1800',
    });
  }

  return jsonResponse({...fetched, cached: false}, 200, {
    'Cache-Control': `public, max-age=3600, s-maxage=${EDGE_CACHE_TTL_SEC}`,
  });
}

async function handleTranslatePost(request: Request, hooks?: EdgeRuntimeHooks): Promise<Response> {
  let body: {targetLang?: unknown; lines?: unknown};
  try {
    body = (await request.json()) as {targetLang?: unknown; lines?: unknown};
  } catch {
    return jsonResponse({error: 'Invalid JSON payload.'}, 400);
  }

  const targetLangRaw = typeof body.targetLang === 'string' ? body.targetLang.trim() : 'en';
  const targetLang = ALLOWED_LANGS.has(targetLangRaw) ? targetLangRaw : 'en';

  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    return jsonResponse({error: 'Lines array is required.'}, 400);
  }

  const cleanLines = body.lines
    .slice(0, 260)
    .map((line) => (typeof line === 'string' ? line.trim().slice(0, 240) : ''));

  const cacheKey = hashTranslationKey(targetLang, cleanLines);

  // Layer 1: In-isolate LRU (<1ms)
  const cached = getCached(translationCache, cacheKey);
  if (cached) {
    return jsonResponse({targetLang, lines: cached, cached: true}, 200, {
      'Cache-Control': `public, max-age=3600, s-maxage=${EDGE_CACHE_TTL_SEC}`,
    });
  }

  // Layer 2: Cloudflare Edge Cache (`caches.default`) shared across all users worldwide
  const edgeHit = await readEdgeCacheJson<{targetLang: string; lines: string[]}>(
    'lyrics-translate-v3',
    cacheKey,
  );
  if (edgeHit && Array.isArray(edgeHit.lines) && edgeHit.lines.length === cleanLines.length) {
    setCached(translationCache, cacheKey, edgeHit.lines);
    return jsonResponse({targetLang, lines: edgeHit.lines, cached: true, edgeCache: true}, 200, {
      'Cache-Control': `public, max-age=3600, s-maxage=${EDGE_CACHE_TTL_SEC}`,
    });
  }

  // Layer 3: In-Flight Request Coalescing -> N concurrent users await 1 translation call
  let pending = translateInFlight.get(cacheKey);
  if (!pending) {
    pending = translateLinesContextAware(cleanLines, targetLang)
      .then((results) => {
        setCached(translationCache, cacheKey, results);
        writeEdgeCacheJson(
          'lyrics-translate-v3',
          cacheKey,
          {targetLang, lines: results},
          EDGE_CACHE_TTL_SEC,
          hooks,
        );
        return results;
      })
      .finally(() => {
        translateInFlight.delete(cacheKey);
      });
    translateInFlight.set(cacheKey, pending);
  }

  const results = await pending;
  return jsonResponse({targetLang, lines: results, cached: false}, 200, {
    'Cache-Control': `public, max-age=3600, s-maxage=${EDGE_CACHE_TTL_SEC}`,
  });
}

export async function handleLyricsApiRequest(
  request: Request,
  hooks?: LyricsApiRuntimeHooks,
): Promise<Response> {
  const callerCheck = verifyApiCallerGuard(request);
  if (!callerCheck.ok) {
    return jsonResponse(
      {error: 'Forbidden origin', code: callerCheck.reason || 'ORIGIN_NOT_ALLOWED'},
      403,
    );
  }

  const turnstile = await verifyOptionalTurnstile(request, hooks?.turnstileSecretKey);
  if (!turnstile.ok) {
    return jsonResponse(
      {error: 'Verification failed', code: turnstile.reason || 'TURNSTILE_REJECTED'},
      403,
    );
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');

  if (
    (path === '/api/lyrics/captions' || path === '/api/lyrics/fallback') &&
    request.method === 'GET'
  ) {
    return handleFallbackGet(url, hooks);
  }

  if (path === '/api/lyrics/translate' && request.method === 'POST') {
    return handleTranslatePost(request, hooks);
  }

  return jsonResponse({error: 'Not found'}, 404);
}

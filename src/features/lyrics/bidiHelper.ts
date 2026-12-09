/**
 * Bidirectional (BiDi) Script Isolation Helper for Mixed Arabic / Latin Lyrics.
 *
 * Fixes visual reversal glitches in code-switching Maghrebi / Arabic + French / English lines
 * (e.g. `بvirage` or `بـ virage` visually flipping to `virageب`) by:
 * 1. Detecting whether a line's dominant reading flow is RTL or LTR.
 * 2. Separating glued single-letter Arabic prepositions (`ب`, `و`, `ف`, `ل`, `ك`) before Latin tokens.
 * 3. Splitting mixed-script lines into isolated `<bdi dir="ltr">` / `<bdi dir="rtl">` segments.
 */

export interface BidiSegment {
  text: string;
  isolateDir: 'ltr' | 'rtl' | null;
}

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0590-\u05FF]/;
const LTR_CHAR_RE = /[A-Za-z\u00C0-\u024F]/;
const LATIN_RUN_RE = /([A-Za-z\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F''’\-./]*)/g;
const ARABIC_RUN_RE =
  /([\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+(?:\s+[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+)*)/g;

const GLUED_ARABIC_PREFIX_RE = /(^|[\s،,.;:!?()[\]"'«»])([بوفلك])([A-Za-z\u00C0-\u024F]{2,})/g;

const segmentCache = new Map<string, readonly BidiSegment[]>();
const MAX_BIDI_CACHE = 400;

/**
 * Determines base reading direction for a lyric line (`rtl`, `ltr`, or `auto`).
 * Mixed Arabic + Latin lines default to `rtl` whenever Arabic letters are at least 30% of
 * strong directional characters, preventing a leading French word from flipping Arabic prefixes.
 */
export function detectBidiLineDir(raw: string): 'rtl' | 'ltr' | 'auto' {
  if (!raw) return 'auto';
  let rtlCount = 0;
  let ltrCount = 0;
  for (const ch of raw) {
    if (RTL_CHAR_RE.test(ch)) rtlCount++;
    else if (LTR_CHAR_RE.test(ch)) ltrCount++;
  }
  if (rtlCount === 0 && ltrCount === 0) return 'auto';
  if (rtlCount === 0) return 'ltr';
  if (ltrCount === 0) return 'rtl';
  return rtlCount / (rtlCount + ltrCount) >= 0.3 ? 'rtl' : 'ltr';
}

export function detectWordDir(word: string): 'rtl' | 'ltr' | 'auto' {
  if (!word) return 'auto';
  const hasRtl = RTL_CHAR_RE.test(word);
  const hasLtr = LTR_CHAR_RE.test(word);
  if (hasRtl && !hasLtr) return 'rtl';
  if (hasLtr && !hasRtl) return 'ltr';
  return detectBidiLineDir(word);
}

/**
 * Splits a lyric line into BiDi-safe segments so embedded Latin tokens inside Arabic lines
 * (and Arabic tokens inside Latin lines) are wrapped in `<bdi>` with explicit direction isolation.
 */
export function splitBidiSegments(raw: string): readonly BidiSegment[] {
  if (!raw) return [];
  const cached = segmentCache.get(raw);
  if (cached) return cached;

  const hasRtl = RTL_CHAR_RE.test(raw);
  const hasLtr = LTR_CHAR_RE.test(raw);
  if (!hasRtl || !hasLtr) {
    const single: readonly BidiSegment[] = [{text: raw, isolateDir: null}];
    cacheSegments(raw, single);
    return single;
  }

  // Separate glued single-letter Arabic prepositions before Latin words (e.g. "بvirage" -> "بـ virage")
  const normalized = raw.replace(GLUED_ARABIC_PREFIX_RE, '$1$2ـ $3');
  const baseDir = detectBidiLineDir(normalized);
  const regex = baseDir === 'rtl' ? LATIN_RUN_RE : ARABIC_RUN_RE;
  const isolateDir: 'ltr' | 'rtl' = baseDir === 'rtl' ? 'ltr' : 'rtl';

  const parts: BidiSegment[] = [];
  let lastIdx = 0;
  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(normalized);
  while (match !== null) {
    if (match.index > lastIdx) {
      parts.push({text: normalized.slice(lastIdx, match.index), isolateDir: null});
    }
    parts.push({text: match[0], isolateDir});
    lastIdx = match.index + match[0].length;
    match = regex.exec(normalized);
  }
  if (lastIdx < normalized.length) {
    parts.push({text: normalized.slice(lastIdx), isolateDir: null});
  }

  cacheSegments(raw, parts);
  return parts;
}

function cacheSegments(key: string, value: readonly BidiSegment[]): void {
  if (segmentCache.size >= MAX_BIDI_CACHE) {
    const oldest = segmentCache.keys().next().value;
    if (oldest !== undefined) segmentCache.delete(oldest);
  }
  segmentCache.set(key, value);
}

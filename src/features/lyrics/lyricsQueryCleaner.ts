import {
  computeTokenSimilarity,
  normalizeMusicText,
  stripArabicDiacritics,
  transliterateArabicToLatin,
} from '../downloads/core/transliteration';

export interface SanitizedLyricsQuery {
  /** Clean human-readable query ideal for pre-filling manual search (e.g. "Khaled Aicha") */
  displayQuery: string;
  /** Best cleaned song title for LRCLIB `/api/get` */
  cleanTitle: string;
  /** Best cleaned artist name (empty string when the original uploader was a noisy aggregator channel) */
  cleanArtist: string;
  /** True when the track's artist field looked like an aggregator channel (e.g. "Mega Mix") */
  artistWasNoisyChannel: boolean;
  /** True when live-performance markers were detected in title/artist (relaxes duration to ±45s) */
  isLive: boolean;
  /** Inferred spoken/lyric language hint (`ar` | `fr` | `en` | `es` | `pt` | undefined) */
  languageHint?: string;
  /** Ordered deduplicated search strings for LRCLIB `/api/search?q=...` */
  fuzzyQueries: string[];
  /** Normalized Latin text for token similarity scoring */
  scoringText: string;
}

const ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;
const LATIN_SCRIPT_RE = /[a-zA-Z]/;

/**
 * Aggregator, compilation, and unofficial YouTube channel patterns that should NOT be
 * treated as the real performing artist when querying LRCLIB.
 */
const GENERIC_CHANNEL_RE =
  /\b(?:mega\s*mix|music\s*mix|top\s*hits?|best\s*of|various\s*artists?|rai\s*(?:music|mix|hits|dz|club|tv|tube)|arabic\s*(?:music|songs?|hits?)|maghreb\s*music|dz\s*music|maroc\s*music|lyrics?\s*(?:channel|hub|video|tv|world)?|music\s*(?:tv|tube|world|channel|official|box|station|club|house|records?|prod(?:uction)?)|prod(?:uction)?s?|records?|entertainment|media|studios?|channel|officiel|official\s*channel|clips?\s*tv|dj\s*mix|non\s*stop|compilation|playlist|radio\s*fm)\b/i;

/**
 * Live recording markers (English, French, Spanish, Arabic).
 * When matched, live tags are stripped before searching studio lyrics and duration tolerance expands to ±45s.
 */
const LIVE_MARKER_RE =
  /\b(?:live(?:\s+(?:at|in|from|à|a|en|performance|version|session|concert|tour))?|en\s+direct|concert|unplugged|acoustic\s+session|tiny\s+desk|colors\s+show|festival|olympia|bercy|z[eé]nith|stage\s+version|live\s+in\s+\d{4})\b|(?:حفلة|حفل\s+مباشر|مباشر|لايف|على\s+المسرح|سهرة)/i;

const LIVE_STRIP_BRACKET_RE =
  /\s*[([【「]\s*(?:[^)\]】」]*\b(?:live|en\s+direct|concert|unplugged|session|festival|bercy|olympia|z[eé]nith)\b[^)\]】」]*|[^)\]】」]*(?:حفلة|مباشر|لايف|سهرة)[^)\]】」]*)[)\]】」]/gi;

const LIVE_STRIP_INLINE_RE =
  /\b(?:live\s+(?:at|in|from|à|a|en)\s+[\p{L}\p{N}\s'-]{2,28}|live\s+(?:performance|version|session|concert)|en\s+direct|unplugged|live)\b|(?:حفلة\s+مباشرة|حفل\s+مباشر|حفلة|مباشر|لايف)/giu;

/**
 * YouTube video noise tokens stripped from song titles before querying lyrics databases.
 */
const BRACKETED_NOISE_RE =
  /\s*[([【「]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|clip)|clip\s*officiel|video\s*oficial|videoclip\s*oficial|lyrics?|paroles?|audio|hd|4k|8k|hq|mv|remix|remaster(?:ed)?(?:\s*\d{4})?|explicit|clean|radio\s*edit|single\s*version|album\s*version|mega\s*mix|exclusiv(?:it[eé]|e)?|new\s*20\d{2}|20\d{2}|حصريا|حصرياً|فيديو\s*كليب|كليب\s*رسمي|كلمات|أغنية\s*جديدة|جديد\s*20\d{2})[^)\]】」]*[)\]】」]/gi;

const INLINE_NOISE_RE =
  /\b(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|clip)|clip\s*officiel|video\s*oficial|mega\s*mix|music\s*video|lyric\s*video|lyrics?|paroles?|full\s*audio|hq\s*audio|hd|4k|8k|hq|mv|vevo|exclusiv(?:it[eé]|e)?)\b/gi;

const ARABIC_NOISE_RE =
  /(?:فيديو\s*كليب\s*رسمي|فيديو\s*كليب|كليب\s*رسمي|أغنية\s*جديدة|اغنية\s*جديدة|حصرياً|حصريا|بالكلمات|مع\s*الكلمات|كلمات\s*الأغنية|كلمات|جديد\s*20\d{2}|نسخة\s*أصلية|صوت\s*فقط|ميجا\s*ميكس|ميغا\s*ميكس)/g;

/**
 * Arabic / Maghrebi / French iconic titles and artist aliases applied BEFORE generic char transliteration
 * so queries like "عيشة - Khaled" map directly to "Aicha" + "Khaled" (and "Cheb Khaled").
 */
const ARABIC_TITLE_AND_ARTIST_ALIASES: [RegExp, string][] = [
  [/(?:الشاب|شاب)\s+خالد/g, 'Cheb Khaled'],
  [/(?:الشاب|شاب)\s+حسني/g, 'Cheb Hasni'],
  [/(?:الشاب|شاب)\s+مامي/g, 'Cheb Mami'],
  [/(?:الشاب|شاب)\s+بلال/g, 'Cheb Bilal'],
  [/(?:الشاب|شاب)\s+نصرو/g, 'Cheb Nasro'],
  [/عيش[ةه]|عايش[ةه]|عائش[ةه]/g, 'Aicha'],
  [/عبد\s*القادر/g, 'Abdel Kader'],
  [/يا\s*رايح/g, 'Ya Rayah'],
  [/سي\s*لا\s*في|سي\s*لافي/g, "C'est La Vie"],
  [/ديدي/g, 'Didi'],
  [/نبغيك/g, 'Nebghik'],
  [/وهران/g, 'Oran'],
  [/المعلم/g, 'Lm3allem'],
  [/تملي\s*معاك/g, 'Tamally Maak'],
  [/نور\s*العين/g, 'Nour El Ein'],
  [/خالد/g, 'Khaled'],
];

const MAGHREBI_PHONETIC_FIXES: [RegExp, string][] = [
  [/\b(?:shab|chab|chebb)\b/gi, 'Cheb'],
  [/\b(?:shaba|chaba|chebba)\b/gi, 'Cheba'],
  [/\b(?:khaled|khalid)\b/gi, 'Khaled'],
  [/\b(?:a[ïiî]cha|aisha|aysha|aycha|3icha)\b/gi, 'Aicha'],
  [/\b(?:nbghyk|nabghik|nebghik|nbghik)\b/gi, 'Nebghik'],
  [/\b(?:nhebek|nhabek|nhbk)\b/gi, 'Nhebek'],
  [/\b(?:habibi|7abibi)\b/gi, 'Habibi'],
  [/\b(?:omri|3omri)\b/gi, 'Omri'],
  [/\b(?:galbi|9albi|kalbi)\b/gi, 'Galbi'],
  [/\b(?:didi)\b/gi, 'Didi'],
  [/\b(?:abdelkader|abdel\s+kader)\b/gi, 'Abdel Kader'],
  [/\b(?:c'?est\s+la\s+vie)\b/gi, "C'est La Vie"],
];

/**
 * Common honorifics / prefixes that must NOT satisfy the Artist Identity Gate on their own
 * (e.g., "Lil Baby" must NOT match "Lil Wayne"; "Cheb Khaled" SHOULD match "Khaled").
 */
const NON_DISTINCTIVE_ARTIST_PREFIXES = new Set([
  'cheb',
  'cheba',
  'chab',
  'shab',
  'dj',
  'mc',
  'lil',
  'little',
  'young',
  'yung',
  'big',
  'the',
  'el',
  'al',
  'la',
  'le',
  'les',
  'los',
  'las',
  'mr',
  'mrs',
  'ms',
  'dr',
  'sir',
  'king',
  'queen',
  'saint',
  'st',
]);

export function isGenericChannelName(rawArtist: string): boolean {
  const cleaned = (rawArtist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+VEVO$/i, '')
    .trim();
  if (!cleaned) return true;
  if (GENERIC_CHANNEL_RE.test(cleaned)) return true;
  return false;
}

export function detectLiveRecording(rawTitle: string, rawArtist: string): boolean {
  return LIVE_MARKER_RE.test(`${rawTitle || ''} ${rawArtist || ''}`);
}

function applyArabicAndMaghrebiAliases(input: string): string {
  let out = input || '';
  for (const [re, replacement] of ARABIC_TITLE_AND_ARTIST_ALIASES) {
    out = out.replace(re, replacement);
  }
  for (const [re, replacement] of MAGHREBI_PHONETIC_FIXES) {
    out = out.replace(re, replacement);
  }
  return out;
}

function stripDiacriticsLower(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeArtistForGate(raw: string): string {
  const aliased = applyArabicAndMaghrebiAliases(raw || '');
  const base = ARABIC_SCRIPT_RE.test(aliased)
    ? transliterateArabicToLatin(aliased)
    : stripDiacriticsLower(aliased);
  return base
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\bvevo\b/gi, '')
    .replace(/\b(?:official|officiel|music|channel)\b/gi, '')
    .replace(/[^a-z0-9\s,&/+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractDistinctiveArtistTokens(raw: string): string[] {
  const norm = normalizeArtistForGate(raw);
  const all = norm
    .replace(/[,&/+]/g, ' ')
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const distinctive = all.filter((t) => !NON_DISTINCTIVE_ARTIST_PREFIXES.has(t));
  return distinctive.length > 0 ? distinctive : all;
}

function splitArtistCredits(raw: string): string[] {
  return (raw || '')
    .split(/\s*(?:,|&|\+|\/|\bx\b|\b×\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\band\b|\bet\b|\bwith\b|\bavec\b|\bو\b|\bمع\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

/**
 * Strict Artist Identity Matcher supporting Arabic <-> Latin transliteration and
 * honorific equivalences (`Khaled` <-> `Cheb Khaled`, `خالد` <-> `Khaled`), while
 * rejecting unrelated artists (`Khaled` vs `Mero`, `Lil Baby` vs `Lil Wayne`).
 *
 * Returns a score in `[0, 1]`: `>= 0.5` passes the Artist Identity Gate.
 */
export function computeArtistMatchScore(targetArtist: string, candidateArtist: string): number {
  const targetNorm = normalizeArtistForGate(targetArtist);
  const candNorm = normalizeArtistForGate(candidateArtist);
  if (!targetNorm || !candNorm) return 0;

  if (targetNorm === candNorm) return 1;

  // Compare each credited artist segment (handles duets/features cleanly)
  const targetParts = splitArtistCredits(targetArtist);
  const candParts = splitArtistCredits(candidateArtist);

  let best = 0;
  for (const tp of targetParts.length > 0 ? targetParts : [targetArtist]) {
    const tTokens = extractDistinctiveArtistTokens(tp);
    if (tTokens.length === 0) continue;
    const tCore = tTokens.join(' ');

    for (const cp of candParts.length > 0 ? candParts : [candidateArtist]) {
      const cTokens = extractDistinctiveArtistTokens(cp);
      if (cTokens.length === 0) continue;
      const cCore = cTokens.join(' ');

      if (tCore === cCore) return 1;

      // Exact single distinctive stage-name match (e.g. "khaled" vs "cheb khaled" -> both core "khaled")
      const tSet = new Set(tTokens);
      const cSet = new Set(cTokens);
      let overlap = 0;
      for (const tok of tSet) {
        if (cSet.has(tok)) {
          overlap++;
        } else if (tok.length >= 5) {
          // Allow minor 1-char spelling variants (e.g. khaled / khalid, hasni / hassni)
          for (const cTok of cSet) {
            if (cTok.length >= 5 && Math.abs(cTok.length - tok.length) <= 1 && isEditDistanceAtMostOne(tok, cTok)) {
              overlap += 0.9;
              break;
            }
          }
        }
      }

      if (overlap > 0) {
        const dice = (2 * overlap) / (tSet.size + cSet.size);
        const recall = overlap / tSet.size;
        const score = Math.max(dice, recall >= 0.9 ? 0.85 : 0);
        if (score > best) best = score;
      }
    }
  }

  return best;
}

function isEditDistanceAtMostOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < la || j < lb) edits++;
  return edits <= 1;
}

function inferLanguageHint(rawTitle: string, rawArtist: string): string | undefined {
  const combined = `${rawTitle || ''} ${rawArtist || ''}`;
  const hasArabic = ARABIC_SCRIPT_RE.test(combined);
  if (hasArabic) {
    // Rai / Maghrebi bilingual tracks often have French/Arabic captions
    if (/\b(?:cheb|khaled|a[ïi]cha|c'est|en\s+direct|clip\s+officiel|avec|pour)\b/i.test(combined)) {
      return 'fr';
    }
    return 'ar';
  }
  if (/[éèêëàâçùûôîïœ]|(?:\b(?:en\s+direct|clip\s+officiel|avec|dans|pour|c'est|je\s+t'aime|mon\s+amour)\b)/i.test(combined)) {
    return 'fr';
  }
  if (/[ñ¿¡]|(?:\b(?:video\s+oficial|en\s+vivo|coraz[oó]n|contigo|siempre|noche|canción|cancion)\b)/i.test(combined)) {
    return 'es';
  }
  if (/[ãõ]|(?:\b(?:ao\s+vivo|voc[eê]|cora[cç][aã]o|saudade|n[aã]o|oficial\s+brasil)\b)/i.test(combined)) {
    return 'pt';
  }
  return undefined;
}

function stripTitleNoise(raw: string, stripLive: boolean): string {
  let out = raw || '';
  if (stripLive) {
    out = out.replace(LIVE_STRIP_BRACKET_RE, ' ').replace(LIVE_STRIP_INLINE_RE, ' ');
  }
  return out
    .replace(BRACKETED_NOISE_RE, ' ')
    .replace(INLINE_NOISE_RE, ' ')
    .replace(ARABIC_NOISE_RE, ' ')
    .replace(/[#@]\S+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/\s*\.{2,}\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripFeaturedTokens(raw: string): string {
  return raw
    .replace(/\s*(?:[([]\s*)?(?:feat\.?|ft\.?|featuring|with|avec|مع|و)\s+[^)\]]+[)\]]?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanChannelSuffix(raw: string): string {
  return (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+VEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTruncatedFragment(seg: string): boolean {
  const trimmed = seg.trim();
  return /(?:\.\.\.|…)$/.test(trimmed) || trimmed.length <= 2;
}

/**
 * Sanitizes noisy YouTube / bilingual / Maghrebi / Live track metadata into clean strict & fuzzy
 * lyrics queries plus a user-friendly `displayQuery` for manual search pre-fill.
 */
export function sanitizeTrackForLyrics(
  rawTitle: string,
  rawArtist: string,
): SanitizedLyricsQuery {
  const isLive = detectLiveRecording(rawTitle, rawArtist);
  const languageHint = inferLanguageHint(rawTitle, rawArtist);

  const artistClean = cleanChannelSuffix(rawArtist || '');
  const artistNoisy = isGenericChannelName(artistClean);
  const trustedArtist = artistNoisy ? '' : applyArabicAndMaghrebiAliases(artistClean);

  const rawSegments = (rawTitle || '')
    .split(/\s*(?:\|\||\|+|—|–|\s+-\s+|\s+\/\s+|•)\s*/)
    .map((seg) => seg.trim())
    .filter(Boolean);

  const arabicSegments: string[] = [];
  const latinSegments: string[] = [];

  for (const seg of rawSegments) {
    const truncated = isTruncatedFragment(seg);
    const cleaned = stripTitleNoise(seg, isLive);
    if (!cleaned || cleaned.length < 2) continue;

    const hasAr = ARABIC_SCRIPT_RE.test(cleaned);
    const hasLat = LATIN_SCRIPT_RE.test(cleaned);

    if (hasAr && !hasLat) {
      if (!truncated) arabicSegments.push(cleaned);
    } else if (hasLat && !hasAr) {
      if (!truncated) {
        latinSegments.push(applyArabicAndMaghrebiAliases(cleaned));
      }
    } else if (hasAr && hasLat) {
      const arPart = cleaned.replace(/[a-zA-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
      const latPart = applyArabicAndMaghrebiAliases(
        cleaned.replace(/[\u0600-\u06FF]+/g, ' ').replace(/\s+/g, ' ').trim(),
      );
      if (arPart.length >= 2) arabicSegments.push(arPart);
      if (latPart.length >= 2 && !truncated) latinSegments.push(latPart);
    }
  }

  let inferredArtist = trustedArtist;
  let inferredTitle = '';

  if (latinSegments.length >= 2) {
    if (!inferredArtist) {
      inferredArtist = latinSegments[0];
      inferredTitle =
        latinSegments.length >= 3
          ? latinSegments[latinSegments.length - 1]
          : latinSegments[1];
    } else {
      const nonArtistLat = latinSegments.filter(
        (seg) => computeArtistMatchScore(inferredArtist, seg) < 0.7,
      );
      inferredTitle = nonArtistLat.join(' ') || latinSegments[latinSegments.length - 1];
    }
  } else if (latinSegments.length === 1) {
    if (!inferredArtist && arabicSegments.length > 0) {
      const latSeg = latinSegments[0];
      const translitAr = applyArabicAndMaghrebiAliases(
        transliterateArabicToLatin(applyArabicAndMaghrebiAliases(arabicSegments[0])),
      );
      const artistTokens = new Set(normalizeMusicText(latSeg).split(' ').filter(Boolean));
      const remainingTokens = translitAr
        .split(' ')
        .filter((tok) => tok.length >= 2 && !artistTokens.has(normalizeMusicText(tok)));

      if (remainingTokens.length > 0) {
        inferredArtist = latSeg;
        inferredTitle = remainingTokens.join(' ');
      } else {
        inferredTitle = latSeg;
      }
    } else {
      inferredTitle = latinSegments[0];
    }
  }

  if (!inferredTitle && arabicSegments.length > 0) {
    if (!inferredArtist && arabicSegments.length >= 2) {
      inferredArtist = arabicSegments[0];
      inferredTitle = arabicSegments[arabicSegments.length - 1];
    } else {
      inferredTitle = arabicSegments[0];
    }
  }

  if (!inferredTitle) {
    inferredTitle =
      applyArabicAndMaghrebiAliases(stripTitleNoise(rawTitle || '', isLive)) ||
      (rawTitle || '').trim();
  }

  // Apply Arabic/Maghrebi title aliases (e.g., "عيشة" -> "Aicha") while preserving original Arabic too
  const aliasedTitle = applyArabicAndMaghrebiAliases(inferredTitle);
  const coreTitle = stripFeaturedTokens(aliasedTitle) || aliasedTitle;
  const primaryArtist =
    stripFeaturedTokens(applyArabicAndMaghrebiAliases(inferredArtist)).split(/[,&×+]/)[0]?.trim() ||
    applyArabicAndMaghrebiAliases(inferredArtist);

  const fuzzyQueries: string[] = [];
  const pushQuery = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (!fuzzyQueries.some((existing) => existing.toLowerCase() === key)) {
      fuzzyQueries.push(clean);
    }
  };

  // 1. Primary Artist + Core Latin/Aliased Title (e.g. "Khaled Aicha", "Cheb Khaled Nebghik")
  if (primaryArtist && coreTitle) {
    pushQuery(`${primaryArtist} ${coreTitle}`);
    // For single-word Rai artists like "Khaled", also try "Cheb Khaled <Title>"
    if (/^khaled$/i.test(primaryArtist)) {
      pushQuery(`Cheb Khaled ${coreTitle}`);
    }
  }

  // 2. Transliterated Arabic + Native Arabic variants
  if (arabicSegments.length > 0) {
    const arJoined = arabicSegments.join(' ');
    const arAliased = applyArabicAndMaghrebiAliases(arJoined);
    const arTranslit = ARABIC_SCRIPT_RE.test(arAliased)
      ? applyArabicAndMaghrebiAliases(transliterateArabicToLatin(arAliased))
      : arAliased;

    if (arTranslit) {
      const compactTranslit = arTranslit.replace(/\bw\b/g, ' ').replace(/\s+/g, ' ').trim();
      if (primaryArtist && !compactTranslit.toLowerCase().includes(primaryArtist.toLowerCase())) {
        pushQuery(`${primaryArtist} ${compactTranslit}`);
      }
      pushQuery(compactTranslit);
    }
    const cleanArabic = stripArabicDiacritics(arJoined);
    if (primaryArtist && !ARABIC_SCRIPT_RE.test(primaryArtist)) {
      pushQuery(`${primaryArtist} ${cleanArabic}`);
    }
    pushQuery(cleanArabic);
  }

  // 3. Combined Latin segments
  if (latinSegments.length >= 2) {
    pushQuery(latinSegments.join(' '));
  }

  // 4. Core title alone (safe now because Artist Identity Gate strictly filters wrong artists!)
  if (coreTitle && coreTitle.length >= 3) {
    pushQuery(coreTitle);
  }

  const displayQuery =
    (primaryArtist && coreTitle && !coreTitle.toLowerCase().includes(primaryArtist.toLowerCase())
      ? `${primaryArtist} ${coreTitle}`
      : coreTitle || primaryArtist || stripTitleNoise(rawTitle, isLive))
      .replace(/\s+/g, ' ')
      .trim();

  const scoringText = normalizeMusicText(
    [
      primaryArtist,
      coreTitle,
      ...latinSegments,
      ...arabicSegments.map((s) =>
        applyArabicAndMaghrebiAliases(transliterateArabicToLatin(applyArabicAndMaghrebiAliases(s))),
      ),
    ]
      .filter(Boolean)
      .join(' '),
  );

  return {
    displayQuery,
    cleanTitle: coreTitle,
    cleanArtist: primaryArtist,
    artistWasNoisyChannel: artistNoisy,
    isLive,
    languageHint,
    fuzzyQueries: fuzzyQueries.slice(0, 6),
    scoringText,
  };
}

export interface ScoreCandidateOptions {
  /** Enforces the Artist Identity Gate when true (default: true for automatic matching) */
  enforceArtistGate?: boolean;
}

/**
 * Scores a candidate LRCLIB record against our sanitized track query + duration.
 *
 * CRITICAL SAFEGUARDS:
 * 1. Artist Identity Gate: When a real artist is known, candidates whose `artistName` fails
 *    to match (even after Arabic <-> Latin transliteration and Cheb/Khaled equivalence) are
 *    HARD-REJECTED (`-1000`), preventing cross-artist mismatches like German rap matching "Khaled".
 * 2. Live Version Relaxation: When `query.isLive` is true, duration tolerance relaxes from
 *    ±6s to ±45s so official studio lyrics match live concert recordings cleanly.
 */
export function scoreLyricsCandidate(
  candidate: {
    trackName?: string;
    name?: string;
    artistName?: string;
    duration?: number;
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
    instrumental?: boolean;
  },
  query: SanitizedLyricsQuery,
  durationSec: number,
  options?: ScoreCandidateOptions,
): number {
  if (!candidate.syncedLyrics && !candidate.plainLyrics && !candidate.instrumental) {
    return -1000;
  }

  const enforceGate = options?.enforceArtistGate ?? true;
  const candTitleRaw = candidate.trackName || candidate.name || '';
  const candArtistRaw = candidate.artistName || '';

  // ── 1. STRICT ARTIST IDENTITY GATE ──
  let artistSim = 0;
  const hasExpectedArtist = Boolean(query.cleanArtist) && !query.artistWasNoisyChannel;
  if (query.cleanArtist) {
    artistSim = computeArtistMatchScore(query.cleanArtist, candArtistRaw);
    if (enforceGate && hasExpectedArtist && artistSim < 0.45) {
      // Hard reject wrong artist even if song title & duration match identically!
      return -1000;
    }
    // Even if inferred from a noisy channel title, penalize complete artist mismatch heavily
    if (enforceGate && !hasExpectedArtist && artistSim < 0.4) {
      return -500;
    }
  }

  let score = 0;
  if (candidate.syncedLyrics) score += 34;
  else if (candidate.plainLyrics) score += 14;

  // ── 2. DURATION SCORING (Strict ±6s for studio; Relaxed ±45s for Live recordings) ──
  const candDur = typeof candidate.duration === 'number' ? candidate.duration : 0;
  if (durationSec > 15 && candDur > 0) {
    const diff = Math.abs(candDur - durationSec);
    if (query.isLive) {
      if (diff <= 10) score += 32;
      else if (diff <= 45) score += 24;
      else if (diff <= 75) score += 8;
      else score -= 18;
    } else {
      if (diff <= 3) score += 40;
      else if (diff <= 6) score += 30;
      else if (diff <= 14) score += 12;
      else if (diff <= 28) score -= 6;
      else score -= 34;
    }
  }

  // ── 3. TRANSLITERATION-AWARE TITLE & ARTIST SIMILARITY ──
  const candTitleNorm = applyArabicAndMaghrebiAliases(candTitleRaw);
  const candArtistNorm = applyArabicAndMaghrebiAliases(candArtistRaw);
  const candCombined = `${candArtistNorm} ${candTitleNorm}`.trim();

  const titleSim = computeTokenSimilarity(candTitleNorm, query.cleanTitle);
  const combinedSim = computeTokenSimilarity(candCombined, query.scoringText);

  if (enforceGate && titleSim < 0.25 && combinedSim < 0.3) {
    return -500;
  }

  score += Math.round(titleSim * 36);
  score += Math.round(combinedSim * 28);
  score += Math.round(artistSim * 44);

  return score;
}

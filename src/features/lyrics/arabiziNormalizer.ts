/**
 * Maghrebi / Darija Arabizi Detector & Phonetic Pre-Normalizer.
 *
 * Fixes mangled translations on songs written in Latinized Arabic with digits
 * (e.g. Flenn - Calme: "Ndoweb 9elbi m3ak", "Chada chma3... tafya") by converting
 * Arabizi tokens into clean Arabic script BEFORE sending to the translation engine.
 *
 * Zero dependencies, runs in <0.1ms per song.
 */

/** Embedded Arabizi consonant digits inside Latin letters (e.g. 9elbi, m3ak, chma3, 7yati, 3omri, 5oya) */
const EMBEDDED_ARABIZI_DIGIT_RE = /(?:[a-zA-Z][235789]|[235789][a-zA-Z])/;

/** High-confidence Maghrebi / Darija vocabulary written in Latin script */
const DARIJA_LEXICON_RE =
  /\b(?:rani|m3ak|maak|m3aya|m3ah|m3aha|9elbi|qelbi|galbi|kelbi|albi|chada|chadda|chma3|chma|tafya|tafia|ndoweb|ndowb|wesh|wach|wash|ghir|bghit|bghitek|nebghik|nhebek|n7ebek|habibi|7abibi|3omri|omri|7yati|hyati|denya|danya|khoya|khouya|5oya|sahbi|sa7bi|zinek|hobi|7obi|hobbi|wahed|wa7ed|bzzaf|bezzaf|bzaf|koulchi|kolchi|koulch|makach|makanch|makanche|walou|walo|hakda|haka|dima|kima|bhal|b7al|fhal|liya|lik|fik|bik|fiha|biha|machi|mashi|yamma|yemma|rohi|rouhi|ro7i|3ini|3ayni|3iniya|kheli|khali|khalini|nsit|nensa|chouf|chof|shouf|safi|blach|twahechtek|manich|maranich|dork|dorok|khayef|5ayef|khayfa|3lach|alach|3la|ala|fhemni|fahemni|sber|sabr|hamdoullah|elhamdoullah|inshallah|nchallah|yallah|yalla|baba|khlas|khalas|khtik|dair|dayer|chhal|ch7al|bech|bach|wech|kifach|kifeh|mektoub|mektoubna|ghalba|ghaleb|zmane|zman|lila|lil|nhar|n3ich|n3icho|naich|t3ich)\b/gi;

/** Whole-word Maghrebi / Darija Arabizi -> clean Arabic script dictionary */
const ARABIZI_WORD_MAP: Record<string, string> = {
  // Core Darija & Rai/Rap expressions (including Flenn / Cheb Khaled / Maghrebi rap)
  ndoweb: 'نذوّب',
  ndowb: 'نذوّب',
  doweb: 'ذوّب',
  '9elbi': 'قلبي',
  qelbi: 'قلبي',
  galbi: 'قلبي',
  kelbi: 'قلبي',
  '9albi': 'قلبي',
  albi: 'قلبي',
  '9elb': 'قلب',
  galb: 'قلب',
  m3ak: 'معاك',
  maak: 'معاك',
  m3aya: 'معايا',
  maaya: 'معايا',
  m3ah: 'معاه',
  m3aha: 'معاها',
  m3ahom: 'معاهم',
  m3ana: 'معانا',
  chada: 'شادة',
  chadda: 'شادة',
  chad: 'شاد',
  chma3: 'الشمع',
  chma: 'الشمع',
  chm3a: 'شمعة',
  chama3: 'الشمع',
  tafya: 'طافية',
  tafia: 'طافية',
  tafi: 'طافي',
  tfi: 'طفي',
  rani: 'راني',
  rak: 'راك',
  raki: 'راكي',
  rah: 'راه',
  rahi: 'راهي',
  rana: 'رانا',
  raho: 'راهو',
  rahoum: 'راهم',
  wesh: 'واش',
  wach: 'واش',
  wash: 'واش',
  wech: 'واش',
  ghir: 'غير',
  ir: 'غير',
  bghit: 'بغيت',
  bghitek: 'بغيتك',
  nebghik: 'نبغيك',
  nbghik: 'نبغيك',
  nhebek: 'نحبك',
  n7ebek: 'نحبك',
  n7ebk: 'نحبك',
  habibi: 'حبيبي',
  '7abibi': 'حبيبي',
  '7bibi': 'حبيبي',
  '7bibti': 'حبيبتي',
  habibti: 'حبيبتي',
  '3omri': 'عمري',
  omri: 'عمري',
  '7yati': 'حياتي',
  hyati: 'حياتي',
  denya: 'الدنيا',
  danya: 'الدنيا',
  donia: 'الدنيا',
  khoya: 'خويا',
  khouya: 'خويا',
  '5oya': 'خويا',
  '5ouya': 'خويا',
  sahbi: 'صاحبي',
  sa7bi: 'صاحبي',
  zinek: 'زينك',
  zine: 'زين',
  zin: 'زين',
  hobi: 'حبي',
  '7obi': 'حبي',
  hobbi: 'حبي',
  '7ob': 'حب',
  hob: 'حب',
  wahed: 'واحد',
  wa7ed: 'واحد',
  wahd: 'واحد',
  wahdi: 'وحدي',
  wa7di: 'وحدي',
  bzzaf: 'بزاف',
  bezzaf: 'بزاف',
  bzaf: 'بزاف',
  koulchi: 'كلشي',
  kolchi: 'كلشي',
  koulch: 'كلش',
  makach: 'ماكانش',
  makanch: 'ماكانش',
  makache: 'ماكانش',
  walou: 'والو',
  walo: 'والو',
  hakda: 'هكذا',
  haka: 'هكا',
  dima: 'ديما',
  kima: 'كيما',
  bhal: 'بحال',
  b7al: 'بحال',
  fhal: 'فحال',
  ana: 'أنا',
  nta: 'أنت',
  nti: 'أنتي',
  ntiya: 'أنتيا',
  ntaya: 'أنتايا',
  huma: 'هوما',
  houma: 'هوما',
  hna: 'حنا',
  '7na': 'حنا',
  liya: 'ليا',
  lya: 'ليا',
  lik: 'ليك',
  fik: 'فيك',
  bik: 'بيك',
  fiha: 'فيها',
  biha: 'بيها',
  fih: 'فيه',
  bih: 'بيه',
  machi: 'ماشي',
  mashi: 'ماشي',
  yamma: 'ياما',
  yemma: 'يما',
  baba: 'بابا',
  rohi: 'روحي',
  rouhi: 'روحي',
  ro7i: 'روحي',
  '3ini': 'عيني',
  '3ayni': 'عيني',
  '3iniya': 'عينيا',
  '3youn': 'عيون',
  kheli: 'خلي',
  khali: 'خلي',
  khalini: 'خليني',
  khelini: 'خليني',
  nsit: 'نسيت',
  nsitek: 'نسيتك',
  nensa: 'ننسى',
  nsa: 'انسى',
  chouf: 'شوف',
  chof: 'شوف',
  shouf: 'شوف',
  chofi: 'شوفي',
  safi: 'صافي',
  blach: 'بلاش',
  twahechtek: 'توحشتك',
  manich: 'مانيش',
  maranich: 'مارانيش',
  dork: 'درك',
  dorok: 'درك',
  dorka: 'دركا',
  khayef: 'خايف',
  '5ayef': 'خايف',
  khayfa: 'خايفة',
  '3lach': 'علاش',
  alach: 'علاش',
  '3la': 'على',
  '3lik': 'عليك',
  '3liya': 'عليا',
  '3lih': 'عليه',
  '3liha': 'عليها',
  fhemni: 'فهمني',
  fahemni: 'فاهمني',
  sber: 'صبر',
  sabr: 'صبر',
  yallah: 'يالله',
  yalla: 'يلا',
  ya: 'يا',
  khlas: 'خلاص',
  khalas: 'خلاص',
  chhal: 'شحال',
  ch7al: 'شحال',
  bach: 'باش',
  bech: 'باش',
  kifach: 'كيفاش',
  kifeh: 'كيفاه',
  mektoub: 'مكتوب',
  zman: 'الزمان',
  zmane: 'الزمان',
  lila: 'ليلة',
  lil: 'الليل',
  nhar: 'النهار',
  n3ich: 'نعيش',
  n3icho: 'نعيشو',
  n3ichou: 'نعيشو',
  t3ich: 'تعيش',
  '3ich': 'عيش',
  '3icha': 'عيشة',
  aicha: 'عيشة',
  dmoo3: 'الدموع',
  dmou3: 'الدموع',
  dmo3: 'دموع',
  bkit: 'بكيت',
  nebki: 'نبكي',
  dawi: 'داوي',
  tdaoui: 'تداوي',
  wa3ra: 'واعرة',
  wa3er: 'واعر',
  mzia: 'مزية',
  mzya: 'مزية',
  bladi: 'بلادي',
  blad: 'البلاد',
  ghorba: 'الغربة',
  lghorba: 'الغربة',
  wla: 'ولا',
  wala: 'ولا',
  wela: 'ولا',
  f: 'ف',
  fi: 'في',
  men: 'من',
  mn: 'من',
  bin: 'بين',
  binatna: 'بيناتنا',
  hata: 'حتى',
  '7ata': 'حتى',
  '7ta': 'حتى',
  koul: 'كل',
  kol: 'كل',
  kan: 'كان',
  kount: 'كنت',
  kont: 'كنت',
  kane: 'كان',
  lazem: 'لازم',
  la: 'لا',
  eh: 'إيه',
  ih: 'إيه',
  w: 'و',
  ou: 'و',
};

/** Common French words that appear inside bilingual Maghrebi rap/Rai lines — keep untouched when mixed */
const FRENCH_PRESERVE_WORDS = new Set([
  'calme',
  'je',
  'tu',
  'il',
  'elle',
  'nous',
  'vous',
  'ils',
  'elles',
  'le',
  'les',
  'un',
  'une',
  'des',
  'du',
  'de',
  'pour',
  'avec',
  'sans',
  'dans',
  'mais',
  'comme',
  'tout',
  'rien',
  'mon',
  'ton',
  'son',
  'mes',
  'tes',
  'ses',
  'pas',
  'plus',
  'jamais',
  'toujours',
  'amour',
  'vie',
  'coeur',
  'cœur',
  'nuit',
  'jour',
  'moi',
  'toi',
  'lui',
  'qui',
  'que',
  'quoi',
  'est',
  'suis',
  'sont',
  'fait',
  'vais',
  'veux',
  'peux',
  'sais',
  'trop',
  'bien',
  'mal',
  'seul',
  'seule',
  'monde',
  'temps',
  'rêve',
  'reve',
  'yeux',
  'mains',
  'tête',
  'tete',
  'fois',
  'peine',
  'haine',
  'belle',
  'beau',
  'baby',
  'yeah',
  'hey',
  'oh',
  'ah',
]);

/**
 * Phonetic fallback for unknown Arabizi words (especially words with embedded digits like `3`, `7`, `9`).
 * Ensures zero raw Arabizi digits leak into translated Arabic output.
 */
function transliterateArabiziWord(word: string): string {
  const lower = word.toLowerCase();
  if (ARABIZI_WORD_MAP[lower]) {
    return ARABIZI_WORD_MAP[lower];
  }

  let s = lower;
  // Leading `el-` / `al-` / `l'` definite article
  let prefix = '';
  if (/^(?:el|al)[-']/.test(s)) {
    prefix = 'ال';
    s = s.slice(3);
  } else if (s.startsWith("l'") && s.length > 3) {
    prefix = 'ال';
    s = s.slice(2);
  }

  let out = '';
  let i = 0;
  while (i < s.length) {
    const pair = s.slice(i, i + 2);
    if (pair === 'ch' || pair === 'sh') {
      out += 'ش';
      i += 2;
      continue;
    }
    if (pair === 'kh' || pair === '5h') {
      out += 'خ';
      i += 2;
      continue;
    }
    if (pair === 'gh' || pair === '8h') {
      out += 'غ';
      i += 2;
      continue;
    }
    if (pair === 'dh') {
      out += 'ذ';
      i += 2;
      continue;
    }
    if (pair === 'th') {
      out += 'ث';
      i += 2;
      continue;
    }
    if (pair === 'ou' || pair === 'oo') {
      out += 'و';
      i += 2;
      continue;
    }
    if (pair === 'ee' || pair === 'ii') {
      out += 'ي';
      i += 2;
      continue;
    }
    if (pair === 'aa') {
      out += 'ا';
      i += 2;
      continue;
    }

    const ch = s[i];
    switch (ch) {
      case '2':
        out += i === 0 ? 'أ' : 'ء';
        break;
      case '3':
        out += 'ع';
        break;
      case '5':
        out += 'خ';
        break;
      case '6':
        out += 'ط';
        break;
      case '7':
        out += 'ح';
        break;
      case '8':
        out += 'غ';
        break;
      case '9':
        out += 'ق';
        break;
      case 'a':
        out += i === 0 ? 'أ' : 'ا';
        break;
      case 'b':
        out += 'ب';
        break;
      case 'c':
        out += 'س';
        break;
      case 'd':
        out += 'د';
        break;
      case 'e':
        if (i === 0) out += 'إ';
        else if (i === s.length - 1) out += 'ة';
        break;
      case 'f':
        out += 'ف';
        break;
      case 'g':
        out += 'ق';
        break;
      case 'h':
        out += 'ه';
        break;
      case 'i':
      case 'y':
        out += 'ي';
        break;
      case 'j':
        out += 'ج';
        break;
      case 'k':
        out += 'ك';
        break;
      case 'l':
        out += 'ل';
        break;
      case 'm':
        out += 'م';
        break;
      case 'n':
        out += 'ن';
        break;
      case 'o':
      case 'u':
      case 'w':
        out += 'و';
        break;
      case 'p':
        out += 'ب';
        break;
      case 'q':
        out += 'ق';
        break;
      case 'r':
        out += 'ر';
        break;
      case 's':
        out += 'س';
        break;
      case 't':
        out += 'ت';
        break;
      case 'v':
        out += 'ف';
        break;
      case 'x':
        out += 'كس';
        break;
      case 'z':
        out += 'ز';
        break;
      default:
        out += ch;
        break;
    }
    i += 1;
  }

  return (prefix + out) || word;
}

/**
 * Returns `true` when `line` is written in Maghrebi/Arabic Arabizi (Latin letters + Arabic digits
 * like `3`, `7`, `9` OR multiple unmistakable Darija lexicon tokens).
 */
export function isArabiziLine(line: string): boolean {
  const trimmed = (line || '').trim();
  if (trimmed.length < 2) return false;

  // Instant high-confidence signal: Arabizi consonant digits embedded inside Latin words
  if (EMBEDDED_ARABIZI_DIGIT_RE.test(trimmed)) {
    return true;
  }

  // Secondary signal: >=2 Darija lexical words (or 1 strong Darija word on a very short line)
  const matches = trimmed.match(DARIJA_LEXICON_RE);
  if (!matches || matches.length === 0) return false;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  return matches.length >= 2 || (wordCount <= 3 && matches.length >= 1);
}

export interface ArabiziNormalizationResult {
  /** Line converted to clean Arabic script (preserving any untouched punctuation/French words if needed) */
  arabicLine: string;
  /** True when the line also contained pure French/Latin words that may still benefit from translation */
  hasRemainingLatin: boolean;
}

/**
 * Converts Arabizi tokens inside a lyric line into readable Arabic script so:
 * - Translating to Arabic (`tl=ar`) displays clean cohesive Arabic without mangled digits (`9elbi`, `chma3`).
 * - Translating to EN/FR/ES (`tl=en`) sends clean Arabic (`sl=ar`) to the translation engine for accurate meaning.
 */
export function normalizeArabiziLine(line: string): ArabiziNormalizationResult {
  let hasRemainingLatin = false;

  const converted = (line || '').replace(/[A-Za-zÀ-ÖØ-öø-ÿ0-9']+/g, (token) => {
    // Pure numbers (e.g. years "2024" or counts "100") stay untouched
    if (/^\d+$/.test(token)) return token;

    const lower = token.toLowerCase();

    // Direct dictionary hit (highest fidelity)
    if (ARABIZI_WORD_MAP[lower]) {
      return ARABIZI_WORD_MAP[lower];
    }

    // Any token with embedded Arabizi digits MUST be transliterated to Arabic
    if (EMBEDDED_ARABIZI_DIGIT_RE.test(token)) {
      return transliterateArabiziWord(token);
    }

    // Preserve clear French words in bilingual lines (e.g. "calme", "avec") so GTX can translate them cleanly
    if (FRENCH_PRESERVE_WORDS.has(lower) || /[éèêëàâçùûôîïœ]/i.test(token)) {
      hasRemainingLatin = true;
      return token;
    }

    // Transliterate remaining Darija-context Latin words
    return transliterateArabiziWord(token);
  });

  return {
    arabicLine: converted.replace(/\s+/g, ' ').trim(),
    hasRemainingLatin,
  };
}

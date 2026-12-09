const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;

const MAGHREBI_ARABIC_ALIASES: [RegExp, string][] = [
  [/\b(?:الشاب|شاب)\b/gi, 'cheb'],
  [/\bchab\b/gi, 'cheb'],
  [/\bcheba\b/gi, 'cheba'],
  [/\b(?:الشابة|شابة)\b/gi, 'cheba'],
  [/\bخالد\b/gi, 'khaled'],
  [/\bمامي\b/gi, 'mami'],
  [/\bحسني\b/gi, 'hasni'],
  [/\bبلال\b/gi, 'bilal'],
  [/\bنصرو\b/gi, 'nasro'],
  [/\bأصالة|اصالة|أصاله|اصاله\b/gi, 'assala'],
  [/\bعمرو\s+دياب\b/gi, 'amr diab'],
  [/\bفيروز\b/gi, 'fairuz'],
  [/\bأم\s+كلثوم|ام\s+كلثوم\b/gi, 'umm kulthum'],
  [/\bكاظم\s+الساهر\b/gi, 'kadim al sahir'],
  [/\bتامر\s+حسني\b/gi, 'tamer hosny'],
  [/\bنانسي\s+عجرم\b/gi, 'nancy ajram'],
  [/\bإليسا|اليسا\b/gi, 'elissa'],
  [/\bسعد\s+لمجرد\b/gi, 'saad lamjarred'],
  [/\bشيرين\b/gi, 'sherine'],
  [/\bحسين\s+الجسمي\b/gi, 'hussain al jassmi'],
  [/\bراشد\s+الماجد\b/gi, 'rashed almajid'],
  [/\bعبد\s*المجيد\s+عبد\s*الله\b/gi, 'abdul majeed abdullah'],
  [/\bبلطي\b/gi, 'balti'],
  [/\bسولكينغ|سولكينج\b/gi, 'soolking'],
  [/\bديدين\s+كانون\b/gi, 'didine canon'],
  [/\bأحمد\s+سعد|احمد\s+سعد\b/gi, 'ahmed saad'],
  [/\bويجز\b/gi, 'wegzz'],
  [/\bمروان\s+بابلو\b/gi, 'marwan pablo'],
  [/\bمسلم\b/gi, 'muslim'],
  [/\bجورج\s+وسوف\b/gi, 'george wassouf'],
  [/\bوائل\s+كفوري\b/gi, 'wael kfoury'],
];

const ARABIC_CHAR_MAP: Record<string, string> = {
  ا: 'a', أ: 'a', إ: 'i', آ: 'a', ى: 'a', ب: 'b', ت: 't', ة: 'a', ث: 'th',
  ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'dh', ر: 'r', ز: 'z', س: 's', ش: 'sh',
  ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ك: 'k',
  ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w', ؤ: 'w', ي: 'y', ئ: 'y', ء: '',
};

const ARABIZI_REPLACEMENTS: [RegExp, string][] = [
  [/([a-z])3([a-z])/gi, '$1a$2'],
  [/\b3([a-z])/gi, 'a$1'],
  [/([a-z])7([a-z])/gi, '$1h$2'],
  [/\b7([a-z])/gi, 'h$1'],
  [/([a-z])5([a-z])/gi, '$1kh$2'],
  [/\b5([a-z])/gi, 'kh$1'],
  [/([a-z])9([a-z])/gi, '$1q$2'],
  [/\b9([a-z])/gi, 'q$1'],
  [/([a-z])2([a-z])/gi, '$1a$2'],
  [/([a-z])8([a-z])/gi, '$1gh$2'],
];

export function stripArabicDiacritics(input: string): string {
  return (input || '')
    .normalize('NFKC')
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

export function transliterateArabicToLatin(input: string): string {
  if (!input) return '';
  let text = input.normalize('NFKC').replace(ARABIC_DIACRITICS_RE, '');
  for (const [re, replacement] of MAGHREBI_ARABIC_ALIASES) {
    text = text.replace(re, replacement);
  }
  let out = '';
  for (const ch of text) {
    out += ARABIC_CHAR_MAP[ch] ?? ch;
  }
  for (const [re, replacement] of ARABIZI_REPLACEMENTS) {
    out = out.replace(re, replacement);
  }
  return out
    .replace(/\bchab\b/gi, 'cheb')
    .replace(/\bou\b/gi, 'u')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeMusicText(input: string): string {
  if (!input) return '';
  const hasArabic = /[\u0600-\u06FF]/.test(input);
  const base = hasArabic
    ? transliterateArabicToLatin(input)
    : input
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

  let normalized = base;
  for (const [re, replacement] of ARABIZI_REPLACEMENTS) {
    normalized = normalized.replace(re, replacement);
  }
  return normalized
    .replace(/\bchab\b/gi, 'cheb')
    .replace(/\b(?:feat|ft|featuring)\b\.?/gi, ' ')
    .replace(/\b(?:official|audio|video|lyrics?|hq|hd|4k|visualizer|topic|vevo)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSearchQueryVariants(artist: string, title: string): string[] {
  const cleanTitle = (title || '')
    .replace(/\s*[([]\s*(?:feat\.?|ft\.?|official|remaster(?:ed)?|explicit|album\s+version|radio\s+edit)[^)\]]*[)\]]/gi, '')
    .trim();
  const cleanArtist = (artist || '').replace(/\s*-\s*Topic$/i, '').trim();
  const variants: string[] = [];
  const pushUnique = (q: string) => {
    const t = q.replace(/\s+/g, ' ').trim();
    if (t.length >= 2 && !variants.includes(t)) variants.push(t);
  };

  pushUnique(`${cleanArtist} ${cleanTitle} official audio`);
  pushUnique(`${cleanArtist} - ${cleanTitle}`);
  if (/[\u0600-\u06FF]/.test(`${cleanArtist} ${cleanTitle}`)) {
    const latinArtist = transliterateArabicToLatin(cleanArtist);
    const latinTitle = transliterateArabicToLatin(cleanTitle);
    pushUnique(`${latinArtist} ${latinTitle}`);
    pushUnique(`${stripArabicDiacritics(cleanArtist)} ${stripArabicDiacritics(cleanTitle)}`);
  }
  return variants.slice(0, 3);
}

export function computeTokenSimilarity(a: string, b: string): number {
  const tokensA = new Set(normalizeMusicText(a).split(' ').filter((w) => w.length >= 2));
  const tokensB = new Set(normalizeMusicText(b).split(' ').filter((w) => w.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) overlap++;
  }
  return (2 * overlap) / (tokensA.size + tokensB.size);
}

/**
 * A7 Music Web-Standard API Core (Cloudflare Workers + Node.js compatible).
 * Zero Node-only globals (no Express, no fs, no Buffer) — runs identically on
 * Cloudflare Pages Functions (Edge) and local Angular Express SSR.
 */

import {
  createDemuxedM4aResponse,
  createFragmentedMp4MuxResponse,
  createStandardM4aFromDashResponse,
} from './mp4-stream-muxer';
import {
  fetchInnerTubePlayerData,
  type InnerTubePlayerResult,
} from './features/downloads/core/musicMatcher';
import {
  selectBestInlineH264Variant,
  type RawStreamCandidate,
} from './features/downloads/core/qualityRanker';
import {assertAllowedMediaUrl, signStreamGrant} from './features/downloads/core/urlSecurity';
import {computeClientFingerprint} from './features/shared/apiSecurity';

const IS_WORKERS_RUNTIME =
  typeof (globalThis as {WebSocketPair?: unknown}).WebSocketPair !== 'undefined';

class SafeInFlightMap<V> {
  private readonly inner = new Map<string, Promise<V>>();
  get size(): number {
    return this.inner.size;
  }
  get(key: string): Promise<V> | undefined {
    return IS_WORKERS_RUNTIME ? undefined : this.inner.get(key);
  }
  set(key: string, value: Promise<V>): this {
    if (!IS_WORKERS_RUNTIME) {
      this.inner.set(key, value);
    }
    return this;
  }
  delete(key: string): boolean {
    return IS_WORKERS_RUNTIME ? false : this.inner.delete(key);
  }
}
interface AtmosphericPalette {
  primary: string;
  secondary: string;
  glow: string;
  accent: string;
}

type VideoSourceKind = 'art_track' | 'official_video' | 'unofficial_upload';
type ArtworkSource = 'studio' | 'art_track' | 'hd_video' | 'fallback';
type ReleaseKind = 'album' | 'ep' | 'single' | 'playlist' | 'standalone';

interface TrackItem {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  channelId?: string;
  album: string;
  albumId?: string;
  releaseKind?: ReleaseKind;
  releaseYear?: string;
  thumbnail: string;
  durationSec: number;
  durationLabel: string;
  category: string;
  bpm?: number;
  isOfficial: boolean;
  artworkSource: ArtworkSource;
  isSquareArt: boolean;
  sourceKind: VideoSourceKind;
  trackNumber?: number;
  explicit?: boolean;
  channelVerified?: boolean;
  channelKind?: string;
  palette: AtmosphericPalette;
}

interface CoverResolution {
  videoId: string;
  artworkUrl: string;
  artworkSource: ArtworkSource;
  sourceKind: VideoSourceKind;
  isSquareArt: boolean;
  album?: string;
  albumId?: string;
  releaseKind?: ReleaseKind;
  cached: boolean;
}

type VerificationTier = 'official_artist' | 'topic_artist' | 'verified_channel' | 'unofficial';

interface ArtistResult {
  id: string;
  name: string;
  channelId?: string;
  channelName?: string;
  channelHandle?: string;
  itunesArtistId?: string;
  avatar: string;
  verified: boolean;
  channelKind: string;
  verificationTier?: VerificationTier;
  isStudioOrLabel?: boolean;
  channelTypeLabel?: string;
  genre: string;
  subtitle: string;
  subscriberLabel?: string;
  bio?: string;
  score: number;
  palette: AtmosphericPalette;
}

interface AlbumResult {
  id: string;
  collectionId?: string;
  title: string;
  artist: string;
  cover: string;
  year: string;
  releaseDate?: string;
  kind?: 'album' | 'single' | 'ep';
  collectionType?: 'album' | 'single' | 'ep';
  genre: string;
  trackCount: number;
  isOfficial: boolean;
  explicit?: boolean;
  copyright?: string;
  editorialNote?: string;
  palette: AtmosphericPalette;
}

interface PlaylistResult {
  id: string;
  title: string;
  curator: string;
  cover: string;
  trackCount: number;
  query: string;
  palette: AtmosphericPalette;
}

interface TopResultItem {
  kind: 'artist' | 'song' | 'album';
  id: string;
  title: string;
  subtitle: string;
  image: string;
  verified: boolean;
  verificationTier?: VerificationTier;
  channelTypeLabel?: string;
  isSquareArt: boolean;
  artist?: ArtistResult;
  album?: AlbumResult;
  track?: TrackItem;
}

interface SearchSuggestEntity {
  kind: 'artist' | 'song' | 'album';
  id: string;
  title: string;
  subtitle: string;
  image: string;
  artist: string;
  album?: string;
  explicit?: boolean;
  collectionId?: string;
  track?: TrackItem;
}

interface SearchSuggestResponse {
  engine: string;
  query: string;
  cached: boolean;
  latencyMs: number;
  queries: string[];
  items: SearchSuggestEntity[];
}

interface StructuredSearchResponse {
  engine: string;
  query: string;
  cached: boolean;
  latencyMs: number;
  topResult: TopResultItem | null;
  topResults?: TopResultItem[];
  artists: ArtistResult[];
  albums: AlbumResult[];
  playlists: PlaylistResult[];
  songs: TrackItem[];
  videos: TrackItem[];
  shorts?: TrackItem[];
}

interface ArtistProfileResponse {
  engine: string;
  artist: ArtistResult;
  bannerCover: string;
  latestRelease: AlbumResult | null;
  topSongs: TrackItem[];
  essentialAlbums: AlbumResult[];
  albums: AlbumResult[];
  singles: AlbumResult[];
  liveAlbums?: AlbumResult[];
  appearsOn: AlbumResult[];
  musicVideos: TrackItem[];
  playlists: PlaylistResult[];
  cached: boolean;
}

interface AlbumDetailResponse {
  engine: string;
  album: AlbumResult;
  totalDurationLabel: string;
  tracks: TrackItem[];
  musicVideos: TrackItem[];
  moreByArtist: AlbumResult[];
  cached: boolean;
}

interface PlaylistDetailResponse {
  engine: string;
  playlist: PlaylistResult;
  description?: string;
  totalDurationLabel: string;
  tracks: TrackItem[];
  musicVideos: TrackItem[];
  cached: boolean;
}

function hslToHex(h: number, s: number, l: number): string {
  const hf = ((h % 360) + 360) % 360;
  const sf = s / 100;
  const lf = l / 100;
  const a = sf * Math.min(lf, 1 - lf);
  const f = (n: number) => {
    const k = (n + hf / 30) % 12;
    const color = lf - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function derivePalette(seed: string, category: string): AtmosphericPalette {
  let baseHue: number;
  switch (category) {
    case 'rai':
      baseHue = 348;
      break;
    case 'running':
      baseHue = 352;
      break;
    case 'cardio':
      baseHue = 18;
      break;
    case 'walking':
      baseHue = 206;
      break;
    case 'focus':
      baseHue = 164;
      break;
    default: {
      let hash = 2166136261;
      for (let i = 0; i < seed.length; i++) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      baseHue = Math.abs(hash) % 360;
    }
  }
  return {
    primary: hslToHex(baseHue, 84, 54),
    secondary: hslToHex((baseHue + 38) % 360, 82, 52),
    glow: hslToHex((baseHue + 320) % 360, 78, 56),
    accent: hslToHex(baseHue, 90, 58),
  };
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseDurationSec(label: string): number {
  const parts = label
    .split(':')
    .map((p) => Number.parseInt(p.trim(), 10))
    .filter((n) => !Number.isNaN(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
}

function nameSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  if (a.startsWith(b) || b.startsWith(a)) return 0.85;
  if (a.includes(b) || b.includes(a)) return 0.72;
  const setA = new Set(a.split(' ').filter(Boolean));
  const setB = new Set(b.split(' ').filter(Boolean));
  let hits = 0;
  for (const tok of setA) {
    if (setB.has(tok)) hits++;
  }
  const denom = Math.max(setA.size, setB.size, 1);
  return hits / denom;
}

function slugify(s: string): string {
  return normalizeText(s).replace(/\s+/g, '-') || 'item';
}

// ─── Smart Video Source Classification & Title Normalization ─────────
function classifyVideoSource(rawTitle: string, rawArtist: string): VideoSourceKind {
  const artistL = rawArtist.toLowerCase();
  const titleL = rawTitle.toLowerCase();
  if (artistL.endsWith('- topic') || artistL.includes(' - topic')) {
    return 'art_track';
  }
  if (
    artistL.includes('vevo') ||
    artistL.includes('official') ||
    artistL.includes('officiel') ||
    artistL.includes('nocopyrightsounds') ||
    artistL === 'ncs' ||
    titleL.includes('official music video') ||
    titleL.includes('official audio') ||
    titleL.includes('clip officiel')
  ) {
    return 'official_video';
  }
  return 'unofficial_upload';
}

function stripVideoNoise(input: string): string {
  return input
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\|/g, ' ')
    .replace(
      /\b(official music video|official visualizer|official video|official audio|visualizer|clip officiel|audio officiel|lyric video|lyrics|paroles|hq audio|full audio|hd|4k)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function stripFeaturedClause(input: string): string {
  return input
    .replace(/\b(feat\.?|ft\.?|featuring|prod\.?\s*by)\b.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMusicIdentity(rawTitle: string, rawArtist: string): {artist: string; title: string} {
  const cleanedTitle = stripVideoNoise(rawTitle);
  const cleanedArtist = rawArtist
    .replace(/\s*[-–—]\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\b(Official|Officiel|Music)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Split cleanly on ASCII hyphen, en-dash (–), or em-dash (—)
  const sepMatch = cleanedTitle.match(/\s+[-–—]\s+/);
  if (sepMatch && sepMatch.index !== undefined && sepMatch.index > 1 && sepMatch.index < 56) {
    const left = cleanedTitle.slice(0, sepMatch.index).trim();
    const right = cleanedTitle.slice(sepMatch.index + sepMatch[0].length).trim();
    if (left.length >= 2 && right.length >= 2) {
      return {artist: left, title: right};
    }
  }
  return {artist: cleanedArtist, title: cleanedTitle};
}

const STOP_TOKENS = new Set([
  'feat',
  'ft',
  'featuring',
  'the',
  'official',
  'officiel',
  'audio',
  'video',
  'visualizer',
  'clip',
  'music',
  'lyrics',
  'paroles',
  'hd',
  'hq',
  '4k',
  'topic',
  'vevo',
]);

function tokenize(text: string): Set<string> {
  const tokens = normalizeText(text)
    .split(' ')
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t));
  return new Set(tokens);
}

/**
 * Prevents classic artist collisions like "Khaled" matching "DJ Khaled" or "Baby" matching "Lil Baby"
 * when the requested artist does not include that prefix.
 */
function hasArtistPrefixCollision(targetArtist: string, candidateText: string): boolean {
  const targetNorm = normalizeText(targetArtist);
  const candNorm = normalizeText(candidateText);
  if (!targetNorm || !candNorm) return false;

  const prefixes = ['dj', 'mc', 'lil', 'big', 'young', 'yung', 'mr', 'dr'];
  const targetWords = targetNorm.split(' ').filter((w) => w.length >= 2 && !STOP_TOKENS.has(w));
  if (targetWords.length === 0) return false;
  const primary = targetWords[0];

  for (const pfx of prefixes) {
    if (targetNorm.includes(`${pfx} `) || targetNorm === pfx) continue;
    if (candNorm.includes(`${pfx} ${primary}`)) {
      return true;
    }
  }
  return false;
}

function tokenOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hits = 0;
  for (const tok of a) {
    if (b.has(tok)) hits++;
  }
  return hits / a.size;
}

// ─── Bounded Cache Helper ────────────────────────────────────────────
function setBounded<T>(map: Map<string, {ts: number; data: T}>, key: string, data: T, max: number): void {
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, {ts: Date.now(), data});
}

// ─── Smart High-Concurrency HD Cover Art Engine ──────────────────────
const MAX_COVER_CACHE = 1000;
const COVER_TTL_MS = 6 * 60 * 60 * 1000;
const coverCache = new Map<string, {ts: number; data: CoverResolution}>();
const inFlightCovers = new SafeInFlightMap<CoverResolution>();

const COVER_VARIANT_PENALTY_KEYWORDS = [
  'remix',
  'karaoke',
  'instrumental',
  'tribute',
  'cover',
  'live',
  'sessions',
  'acoustic',
  'slowed',
  'sped up',
  'nightcore',
  'mashup',
  'medley',
];

function coverVariantPenalty(candTitle: string, candAlbum: string, targetTitle: string): number {
  const candNorm = normalizeText(`${candTitle} ${candAlbum}`);
  const targetNorm = normalizeText(targetTitle);
  for (const kw of COVER_VARIANT_PENALTY_KEYWORDS) {
    if (hasWholeWordOrPhrase(candNorm, kw) && !hasWholeWordOrPhrase(targetNorm, kw)) {
      return 0.24;
    }
  }
  return 0;
}

function isGenericCompilationTitle(colName: string): boolean {
  const l = colName.toLowerCase();
  return (
    l.includes('greatest hits') ||
    l.includes('best of') ||
    l.includes('the essential') ||
    l.includes('anthology') ||
    l.includes('compilation') ||
    l.includes('various artists') ||
    l.includes('top hits') ||
    l.includes('100% ')
  );
}

function classifySongCollectionEdge(
  rawCol?: string,
  trackCount?: number,
  trackName?: string,
): {album?: string; releaseKind: ReleaseKind} {
  const col = (rawCol ?? '').trim();
  if (!col) return {releaseKind: 'standalone'};
  const colL = col.toLowerCase();
  if (colL === 'youtube music' || colL === 'unknown album' || colL === 'a7 music') {
    return {releaseKind: 'standalone'};
  }
  const tc = trackCount ?? 0;
  if (colL.endsWith('- single') || colL.endsWith('(single)') || (tc > 0 && tc <= 3)) {
    const stripped = col.replace(/\s*-\s*single$/i, '').replace(/\s*\(single\)$/i, '').trim();
    return {
      album: stripped || trackName?.trim() || undefined,
      releaseKind: 'single',
    };
  }
  if (colL.endsWith('- ep') || colL.endsWith('(ep)') || (tc >= 4 && tc <= 6)) {
    return {album: col, releaseKind: 'ep'};
  }
  return {album: col, releaseKind: 'album'};
}

async function lookupItunesStudioCover(
  artist: string,
  title: string,
): Promise<{
  url: string;
  album?: string;
  albumId?: string;
  releaseKind: ReleaseKind;
  score: number;
} | null> {
  const cleanTitle = stripFeaturedClause(title);
  const cleanArtist = stripFeaturedClause(artist);
  const term = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
  if (term.trim().length < 3) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=8`,
      {signal: controller.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return null;

    const json = (await resp.json()) as {
      results?: {
        trackName?: string;
        artistName?: string;
        collectionId?: number;
        collectionName?: string;
        trackCount?: number;
        artworkUrl100?: string;
      }[];
    };

    const targetArtistTokens = tokenize(cleanArtist);
    const targetTitleTokens = new Set(
      [...tokenize(cleanTitle)].filter((t) => !targetArtistTokens.has(t)),
    );
    const effectiveTitleTokens = targetTitleTokens.size > 0 ? targetTitleTokens : tokenize(cleanTitle);
    let best: {
      score: number;
      url: string;
      album?: string;
      albumId?: string;
      releaseKind: ReleaseKind;
    } | null = null;

    for (const item of json.results ?? []) {
      if (!item.artworkUrl100 || !item.trackName) continue;
      if (hasArtistPrefixCollision(cleanArtist, item.artistName ?? '')) continue;

      const candTitleTokens = tokenize(stripFeaturedClause(stripVideoNoise(item.trackName)));
      const candArtistTokens = tokenize(item.artistName ?? '');
      const titleScore = tokenOverlap(effectiveTitleTokens, candTitleTokens);
      const artistScore =
        targetArtistTokens.size === 0
          ? 0.65
          : Math.max(
              tokenOverlap(targetArtistTokens, candArtistTokens),
              tokenOverlap(candArtistTokens, targetArtistTokens) * 0.92,
            );
      const rawCol = item.collectionName ?? '';
      const penalty =
        coverVariantPenalty(item.trackName, rawCol, title) +
        (isGenericCompilationTitle(rawCol) ? 0.08 : 0);
      const classified = classifySongCollectionEdge(rawCol, item.trackCount, item.trackName);
      const albumBonus =
        classified.releaseKind === 'album' && !isGenericCompilationTitle(rawCol)
          ? 0.07
          : classified.releaseKind === 'ep'
            ? 0.03
            : 0;
      const combined = titleScore * 0.62 + artistScore * 0.38 + albumBonus - penalty;

      if (titleScore >= 0.6 && (targetArtistTokens.size === 0 || artistScore >= 0.48) && combined >= 0.54) {
        // Ultra-HD 1200x1200 Apple Music master artwork directly from mzstatic CDN
        const hdUrl = item.artworkUrl100.replace(/\/\d+x\d+bb\./i, '/1200x1200bb.');
        if (!best || combined > best.score) {
          best = {
            score: combined,
            url: hdUrl,
            album: classified.album,
            albumId: item.collectionId ? String(item.collectionId) : undefined,
            releaseKind: classified.releaseKind,
          };
        }
      }
    }

    return best;
  } catch {
    return null;
  }
}

/**
 * Parallel Deezer public catalog studio artwork resolver (1000x1000 cover_xl, zero API key).
 * Excels on international, Arabic, French, Raï, and European releases where iTunes misses.
 */
async function lookupDeezerStudioCover(
  artist: string,
  title: string,
): Promise<{
  url: string;
  album?: string;
  albumId?: string;
  releaseKind: ReleaseKind;
  score: number;
} | null> {
  const cleanTitle = stripFeaturedClause(title);
  const cleanArtist = stripFeaturedClause(artist);
  const term = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
  if (term.trim().length < 3) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const resp = await fetch(
      `https://api.deezer.com/search/track?q=${encodeURIComponent(term)}&limit=6`,
      {signal: controller.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return null;

    const json = (await resp.json()) as {
      data?: {
        title?: string;
        title_short?: string;
        artist?: {name?: string};
        album?: {title?: string; cover_xl?: string; cover_big?: string};
      }[];
    };

    const targetArtistTokens = tokenize(cleanArtist);
    const targetTitleTokens = new Set(
      [...tokenize(cleanTitle)].filter((t) => !targetArtistTokens.has(t)),
    );
    const effectiveTitleTokens = targetTitleTokens.size > 0 ? targetTitleTokens : tokenize(cleanTitle);
    let best: {
      score: number;
      url: string;
      album?: string;
      albumId?: string;
      releaseKind: ReleaseKind;
    } | null = null;

    for (const item of json.data ?? []) {
      const rawCover = item.album?.cover_xl || item.album?.cover_big;
      const candTitle = item.title_short || item.title;
      if (!rawCover || !candTitle) continue;
      if (hasArtistPrefixCollision(cleanArtist, item.artist?.name ?? '')) continue;

      const candTitleTokens = tokenize(stripFeaturedClause(stripVideoNoise(candTitle)));
      const candArtistTokens = tokenize(item.artist?.name ?? '');
      const titleScore = tokenOverlap(effectiveTitleTokens, candTitleTokens);
      const artistScore =
        targetArtistTokens.size === 0
          ? 0.65
          : Math.max(
              tokenOverlap(targetArtistTokens, candArtistTokens),
              tokenOverlap(candArtistTokens, targetArtistTokens) * 0.92,
            );
      const rawCol = item.album?.title ?? '';
      const penalty =
        coverVariantPenalty(candTitle, rawCol, title) +
        (isGenericCompilationTitle(rawCol) ? 0.08 : 0);
      const sameAsTrack =
        rawCol.trim().length > 0 &&
        normalizeText(rawCol) === normalizeText(stripFeaturedClause(stripVideoNoise(candTitle)));
      const classified = classifySongCollectionEdge(rawCol, sameAsTrack ? 1 : 8, candTitle);
      const albumBonus =
        classified.releaseKind === 'album' && !isGenericCompilationTitle(rawCol) ? 0.05 : 0;
      const combined = titleScore * 0.62 + artistScore * 0.38 + albumBonus - penalty;

      if (titleScore >= 0.6 && (targetArtistTokens.size === 0 || artistScore >= 0.48) && combined >= 0.54) {
        const hdUrl = rawCover.replace(/\/\d+x\d+-/i, '/1000x1000-');
        if (!best || combined > best.score) {
          best = {
            score: combined,
            url: hdUrl,
            album: classified.album,
            albumId: undefined,
            releaseKind: classified.releaseKind,
          };
        }
      }
    }

    return best;
  } catch {
    return null;
  }
}

async function lookupStudioCover(
  artist: string,
  title: string,
): Promise<{url: string; album?: string; albumId?: string; releaseKind: ReleaseKind} | null> {
  const [itunes, deezer] = await Promise.all([
    lookupItunesStudioCover(artist, title),
    lookupDeezerStudioCover(artist, title),
  ]);
  if (itunes && deezer) {
    // Prefer Apple 1200x1200 + exact collectionId when scores are close; pick Deezer if significantly tighter
    return deezer.score > itunes.score + 0.14
      ? {url: deezer.url, album: deezer.album, albumId: deezer.albumId, releaseKind: deezer.releaseKind}
      : {url: itunes.url, album: itunes.album, albumId: itunes.albumId, releaseKind: itunes.releaseKind};
  }
  if (itunes) return {url: itunes.url, album: itunes.album, albumId: itunes.albumId, releaseKind: itunes.releaseKind};
  if (deezer) return {url: deezer.url, album: deezer.album, albumId: deezer.albumId, releaseKind: deezer.releaseKind};
  return null;
}

async function probeImageExists(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const resp = await fetch(url, {method: 'HEAD', signal: controller.signal});
    clearTimeout(timer);
    if (!resp.ok) return false;
    const len = Number.parseInt(resp.headers.get('content-length') ?? '4096', 10);
    return Number.isNaN(len) || len > 2500;
  } catch {
    return false;
  }
}

async function resolveCoverUncached(
  videoId: string,
  rawTitle: string,
  rawArtist: string,
): Promise<CoverResolution> {
  const sourceKind = classifyVideoSource(rawTitle, rawArtist);
  const {artist, title} = extractMusicIdentity(rawTitle, rawArtist);

  const maxres = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
  const hq720 = `https://i.ytimg.com/vi/${videoId}/hq720.jpg`;

  // Run studio artwork lookup concurrently with YouTube HD probes (eliminates multi-second waterfall)
  const [studio, maxresOk, hq720Ok] = await Promise.all([
    lookupStudioCover(artist, title),
    probeImageExists(maxres),
    probeImageExists(hq720),
  ]);

  if (studio) {
    return {
      videoId,
      artworkUrl: studio.url,
      artworkSource: 'studio',
      sourceKind,
      isSquareArt: true,
      album: studio.album,
      albumId: studio.albumId,
      releaseKind: studio.releaseKind,
      cached: false,
    };
  }

  if (maxresOk) {
    return {
      videoId,
      artworkUrl: maxres,
      artworkSource: 'hd_video',
      sourceKind,
      isSquareArt: false,
      releaseKind: 'standalone',
      cached: false,
    };
  }

  if (hq720Ok) {
    return {
      videoId,
      artworkUrl: hq720,
      artworkSource: 'hd_video',
      sourceKind,
      isSquareArt: false,
      releaseKind: 'standalone',
      cached: false,
    };
  }

  const sd = `https://i.ytimg.com/vi/${videoId}/sddefault.jpg`;
  if (await probeImageExists(sd)) {
    return {
      videoId,
      artworkUrl: sd,
      artworkSource: 'hd_video',
      sourceKind,
      isSquareArt: false,
      releaseKind: 'standalone',
      cached: false,
    };
  }

  return {
    videoId,
    artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    artworkSource: 'fallback',
    sourceKind,
    isSquareArt: false,
    releaseKind: 'standalone',
    cached: false,
  };
}

const COVER_FALLBACK_TTL_MS = 2 * 60 * 1000;

async function resolveCoverSmart(
  videoId: string,
  title: string,
  artist: string,
): Promise<CoverResolution> {
  const cleanVid = videoId.trim();
  const key = `v2:${cleanVid}`;
  const cached = coverCache.get(key);
  const ttl = cached?.data.artworkSource === 'fallback' ? COVER_FALLBACK_TTL_MS : COVER_TTL_MS;
  if (cached && Date.now() - cached.ts < ttl) {
    return {...cached.data, cached: true};
  }

  let pending = inFlightCovers.get(key);
  if (!pending) {
    pending = resolveCoverUncached(cleanVid, title, artist)
      .then((res) => {
        setBounded(coverCache, key, res, MAX_COVER_CACHE);
        return res;
      })
      .finally(() => {
        inFlightCovers.delete(key);
      });
    inFlightCovers.set(key, pending);
  }
  return pending;
}

async function enrichTracksWithCovers(tracks: TrackItem[], budgetMs = 1200): Promise<void> {
  const targets = tracks.slice(0, 20);
  const work = Promise.allSettled(
    targets.map(async (track) => {
      const res = await resolveCoverSmart(track.videoId, track.title, track.artist);
      track.thumbnail = res.artworkUrl;
      track.artworkSource = res.artworkSource;
      track.isSquareArt = res.isSquareArt;
      track.sourceKind = res.sourceKind;
      if (
        res.album &&
        (!track.album || track.album === 'YouTube Music' || track.album === 'Single')
      ) {
        track.album = res.album;
      } else if (track.album === 'YouTube Music') {
        track.album = '';
      }
      if (!track.albumId && res.albumId) {
        track.albumId = res.albumId;
      }
      if (!track.releaseKind && res.releaseKind) {
        track.releaseKind = res.releaseKind;
      }
    }),
  );

  await Promise.race([
    work,
    new Promise<void>((resolve) => setTimeout(resolve, budgetMs)),
  ]);
}

// ─── Exact YouTube Channel Identity, Verification Classification & Strict Disambiguation ───
const YT_CHANNEL_FILTER_PARAMS = 'EgIQAg==';
const YT_PLAYLIST_FILTER_PARAMS = 'EgIQAw==';
const YT_CHANNEL_VIDEOS_PARAMS = 'EgZ2aWRlb3PyBgQKAjoA';
const YT_CHANNEL_PLAYLISTS_PARAMS = 'EglwbGF5bGlzdHPyBgQKAkIA';

const STUDIO_CUES = [
  'records',
  'recordings',
  'record label',
  'music group',
  'entertainment',
  'studio',
  'studios',
  'production',
  'productions',
  'vevo',
  'network',
  'distribution',
  'publishing',
  'media',
  'colors',
  'boiler room',
  'television',
];

const FAN_CUES = [
  'fan',
  'fans',
  'fanpage',
  'lyrics',
  'paroles',
  'slowed',
  'reverb',
  'archive',
  'unofficial',
  'reupload',
  'clips',
  'highlights',
  'updates',
  'edits',
  'playlist',
  'playlists',
];

const PERSONA_MODIFIERS = new Set([
  'dj',
  'mc',
  'lil',
  'big',
  'young',
  'cheb',
  'cheba',
  'el',
  'mr',
  'dr',
  'ms',
  'sir',
  'king',
  'queen',
  'tv',
  'live',
  'hd',
  'home',
  'playz',
  'gaming',
  'clips',
  'fan',
  'fans',
  'remix',
  'vevo',
  'studio',
  'studios',
  'records',
  'official',
  'officiel',
]);

interface ChannelClassification {
  verificationTier: VerificationTier;
  channelKind: string;
  isStudioOrLabel: boolean;
  channelTypeLabel: string;
  verified: boolean;
}

function containsWord(haystack: string, word: string): boolean {
  return haystack.split(/[^a-z0-9\u0600-\u06ff]+/).includes(word);
}

function classifyYoutubeChannel(
  rawName: string,
  handle: string | undefined,
  bio: string | undefined,
  isOfficialArtist: boolean,
  isVerified: boolean,
): ChannelClassification {
  const nameL = rawName.toLowerCase();
  const isTopic = nameL.endsWith('- topic') || nameL.includes(' - topic');

  if (isOfficialArtist) {
    return {
      verificationTier: 'official_artist',
      channelKind: 'verified_artist',
      isStudioOrLabel: false,
      channelTypeLabel: 'Official Artist Channel',
      verified: true,
    };
  }

  if (isTopic) {
    return {
      verificationTier: 'topic_artist',
      channelKind: 'topic_artist',
      isStudioOrLabel: false,
      channelTypeLabel: 'Artist Topic Channel',
      verified: true,
    };
  }

  const combined = `${nameL} ${(handle ?? '').toLowerCase()} ${(bio ?? '').toLowerCase()}`;
  const hasFanCue = FAN_CUES.some((kw) => containsWord(combined, kw));
  const hasStudioCue = STUDIO_CUES.some((kw) => combined.includes(kw) || containsWord(combined, kw));

  if (isVerified) {
    const isStudio = hasStudioCue && !hasFanCue;
    return {
      verificationTier: 'verified_channel',
      channelKind: 'verified_channel',
      isStudioOrLabel: isStudio,
      channelTypeLabel: isStudio ? 'Verified Studio / Label' : 'Verified Channel',
      verified: true,
    };
  }

  const isStudio = hasStudioCue && !hasFanCue;
  return {
    verificationTier: 'unofficial',
    channelKind: 'channel',
    isStudioOrLabel: isStudio,
    channelTypeLabel: hasFanCue
      ? 'Fan / Unofficial Channel'
      : isStudio
        ? 'Studio / Media Channel'
        : 'Unofficial / Community Channel',
    verified: false,
  };
}

function parseSubscriberCount(label?: string): number {
  if (!label) return 0;
  const lower = label.toLowerCase().trim();
  const m = lower.match(/^([0-9]+(?:\.[0-9]+)?)\s*([kmb])?/i);
  if (!m) return 0;
  const val = Number.parseFloat(m[1]);
  if (Number.isNaN(val) || val <= 0) return 0;
  const unit = (m[2] ?? '').toLowerCase();
  const mult = unit === 'b' ? 1e9 : unit === 'm' ? 1e6 : unit === 'k' ? 1e3 : 1;
  return Math.round(val * mult);
}

interface YtRun {
  text?: string;
  navigationEndpoint?: {browseEndpoint?: {browseId?: string}};
}

interface YtChannelRenderer {
  channelId?: string;
  title?: {simpleText?: string};
  thumbnail?: {thumbnails?: {url?: string}[]};
  subscriberCountText?: {simpleText?: string};
  videoCountText?: {simpleText?: string};
  ownerBadges?: {
    metadataBadgeRenderer?: {style?: string; tooltip?: string};
  }[];
}

interface YtPlaylistRenderer {
  playlistId?: string;
  title?: {simpleText?: string; runs?: YtRun[]};
  shortBylineText?: {runs?: YtRun[]};
  thumbnails?: {thumbnails?: {url?: string}[]}[];
  thumbnail?: {thumbnails?: {url?: string}[]};
  videoCount?: string;
}

interface YtVideoRenderer {
  videoId?: string;
  title?: {runs?: YtRun[]; simpleText?: string};
  ownerText?: {runs?: YtRun[]};
  shortBylineText?: {runs?: YtRun[]};
  lengthText?: {simpleText?: string};
  thumbnailOverlays?: {
    thumbnailOverlayTimeStatusRenderer?: {text?: {simpleText?: string}};
  }[];
  publishedTimeText?: {simpleText?: string};
}

interface YtSearchPayload {
  contents?: {
    twoColumnSearchResultsRenderer?: {
      primaryContents?: {
        sectionListRenderer?: {
          contents?: {
            itemSectionRenderer?: {
              contents?: {
                channelRenderer?: YtChannelRenderer;
                playlistRenderer?: YtPlaylistRenderer;
                videoRenderer?: YtVideoRenderer;
                lockupViewModel?: YtSearchLockupViewModel;
              }[];
            };
          }[];
        };
      };
    };
  };
}

interface YtSearchLockupViewModel {
  contentId?: string;
  contentType?: string;
  contentImage?: {
    collectionThumbnailViewModel?: {
      primaryThumbnail?: {
        thumbnailViewModel?: {
          image?: {sources?: {url?: string}[]};
          overlays?: {
            thumbnailOverlayBadgeViewModel?: {
              thumbnailBadges?: {thumbnailBadgeViewModel?: {text?: string}}[];
            };
          }[];
        };
      };
    };
  };
  metadata?: {
    lockupMetadataViewModel?: {
      title?: {content?: string};
      metadata?: {
        contentMetadataViewModel?: {
          metadataRows?: {
            metadataParts?: {
              text?: {
                content?: string;
                commandRuns?: {
                  onTap?: {
                    innertubeCommand?: {
                      browseEndpoint?: {browseId?: string};
                    };
                  };
                }[];
              };
            }[];
          }[];
        };
      };
    };
  };
}

interface ChannelBrowseData {
  name?: string;
  handle?: string;
  avatar?: string;
  banner?: string;
  subscribers?: string;
  bio?: string;
  verified: boolean;
  isOfficialArtist: boolean;
  classification: ChannelClassification;
  tracks: TrackItem[];
  videos: TrackItem[];
  playlists: PlaylistResult[];
}

function normalizeHttpsUrl(url: string): string {
  if (!url) return '';
  return url.startsWith('//') ? `https:${url}` : url;
}

function upgradeYtAvatar(raw: string): string {
  const url = normalizeHttpsUrl(raw);
  if (url.includes('yt3.googleusercontent.com') || url.includes('yt3.ggpht.com')) {
    const eqIdx = url.lastIndexOf('=');
    if (eqIdx > 0) {
      return `${url.slice(0, eqIdx)}=s800-c-k-c0x00ffffff-no-rj`;
    }
  }
  return url;
}

function extractYtVideoIdFromThumb(url: string): string | null {
  const m = url.match(/i\.ytimg\.com\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//);
  return m?.[1] ?? null;
}

function upgradeYtPlaylistCover(raw: string): string {
  const url = normalizeHttpsUrl(raw);
  if (!url) return '';
  if (url.includes('yt3.googleusercontent.com') || url.includes('lh3.googleusercontent.com')) {
    const eqIdx = url.lastIndexOf('=');
    if (eqIdx > 0) {
      return `${url.slice(0, eqIdx)}=s800-c-k-c0x00ffffff-no-rj`;
    }
  }
  const vid = extractYtVideoIdFromThumb(url);
  if (vid && (url.includes('/hqdefault') || url.includes('/mqdefault') || url.includes('?sqp='))) {
    return `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
  }
  return url;
}

function buildChannelSubtitle(
  handle?: string,
  subscribers?: string,
  typeLabel = 'Channel',
): string {
  const parts: string[] = [];
  if (handle) parts.push(handle);
  if (subscribers) parts.push(subscribers);
  if (parts.length === 0) {
    return typeLabel;
  }
  return parts.join(' · ');
}

function parseChannelRenderer(ch: YtChannelRenderer): ArtistResult | null {
  if (!ch.channelId || !ch.title?.simpleText) return null;
  const rawName = ch.title.simpleText.trim();
  if (!rawName) return null;

  const badges = ch.ownerBadges ?? [];
  const isOfficialArtist = badges.some((b) => {
    const st = b.metadataBadgeRenderer?.style ?? '';
    const tip = (b.metadataBadgeRenderer?.tooltip ?? '').toLowerCase();
    return (
      st.includes('OFFICIAL_ARTIST') ||
      st.includes('VERIFIED_ARTIST') ||
      tip.includes('official artist')
    );
  });
  const isVerified =
    isOfficialArtist ||
    badges.some((b) => {
      const st = b.metadataBadgeRenderer?.style ?? '';
      const tip = (b.metadataBadgeRenderer?.tooltip ?? '').toLowerCase();
      return st.includes('VERIFIED') || tip.includes('verified');
    });

  const isTopic = rawName.toLowerCase().endsWith('- topic');
  const cleanName = rawName.replace(/\s*-\s*Topic$/i, '').trim();

  const thumbs = ch.thumbnail?.thumbnails ?? [];
  const bestThumb = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url ?? '';
  const avatar = upgradeYtAvatar(bestThumb);

  let channelHandle: string | undefined;
  let subscriberLabel: string | undefined;
  for (const cand of [ch.subscriberCountText?.simpleText, ch.videoCountText?.simpleText]) {
    if (!cand) continue;
    if (cand.startsWith('@')) {
      channelHandle = cand;
    } else if (cand.toLowerCase().includes('subscriber')) {
      subscriberLabel = cand;
    }
  }

  const classification = classifyYoutubeChannel(
    rawName,
    channelHandle,
    undefined,
    isOfficialArtist,
    isVerified,
  );

  return {
    id: `yt-${ch.channelId}`,
    name: cleanName,
    channelId: ch.channelId,
    channelName: rawName,
    channelHandle,
    avatar,
    verified: classification.verified,
    channelKind: classification.channelKind,
    verificationTier: classification.verificationTier,
    isStudioOrLabel: classification.isStudioOrLabel,
    channelTypeLabel: classification.channelTypeLabel,
    genre: classification.isStudioOrLabel ? 'Studio / Label' : 'Music',
    subtitle: buildChannelSubtitle(
      channelHandle,
      subscriberLabel,
      classification.channelTypeLabel,
    ),
    subscriberLabel,
    score: isOfficialArtist ? 1.15 : isTopic ? 0.85 : isVerified ? 0.7 : 0.25,
    palette: derivePalette(cleanName, 'search'),
  };
}

function parsePlaylistRenderer(pl: YtPlaylistRenderer, fallbackCurator = 'YouTube Music'): PlaylistResult | null {
  const title = pl.title?.simpleText ?? pl.title?.runs?.[0]?.text ?? '';
  if (!pl.playlistId || !title.trim()) return null;
  const curator = pl.shortBylineText?.runs?.[0]?.text || fallbackCurator || 'YouTube Music';
  const nestedThumbs = pl.thumbnails?.[0]?.thumbnails ?? pl.thumbnail?.thumbnails ?? [];
  const rawCover = nestedThumbs[nestedThumbs.length - 1]?.url ?? nestedThumbs[0]?.url ?? '';
  const count = Number.parseInt(pl.videoCount ?? '12', 10) || 12;
  return {
    id: `pl-${pl.playlistId}`,
    title: title.trim(),
    curator,
    cover: upgradeYtPlaylistCover(rawCover),
    trackCount: count,
    query: `${title.trim()} ${curator} music`,
    palette: derivePalette(title, 'search'),
  };
}

function parseVideoRenderer(v: YtVideoRenderer): {track: TrackItem; isMv: boolean} | null {
  const videoId = v.videoId;
  const title = v.title?.runs?.[0]?.text ?? v.title?.simpleText;
  if (!videoId || !title) return null;

  const ownerRun = v.ownerText?.runs?.[0] ?? v.shortBylineText?.runs?.[0];
  const rawArtist = ownerRun?.text ?? 'Unknown Artist';
  const channelId = ownerRun?.navigationEndpoint?.browseEndpoint?.browseId;
  const durationLabel =
    v.lengthText?.simpleText ??
    v.thumbnailOverlays?.[0]?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText ??
    '3:30';
  const durationSec = parseDurationSec(durationLabel);
  if (durationSec === 0 || durationSec > 900) return null;

  const sourceKind = classifyVideoSource(title, rawArtist);
  const titleL = title.toLowerCase();
  const isMv =
    titleL.includes('official video') ||
    titleL.includes('official music video') ||
    titleL.includes('clip officiel') ||
    titleL.includes('video oficial') ||
    titleL.includes('videoclip oficial') ||
    titleL.includes('official visual') ||
    titleL.includes('music video');

  const track: TrackItem = {
    id: videoId,
    videoId,
    title,
    artist: rawArtist.replace(/\s*-\s*Topic$/i, '').trim(),
    channelId,
    album: 'YouTube Music',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec,
    durationLabel,
    category: isMv ? 'video' : 'song',
    isOfficial: sourceKind !== 'unofficial_upload',
    artworkSource: 'fallback',
    isSquareArt: false,
    sourceKind,
    palette: derivePalette(videoId, 'search'),
  };
  return {track, isMv};
}

function parseSearchLockupPlaylist(
  lockup: YtSearchLockupViewModel,
  fallbackCurator = 'YouTube Music',
): PlaylistResult | null {
  const contentId = lockup.contentId?.trim() ?? '';
  const contentType = lockup.contentType ?? '';
  const isPlaylist =
    contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' ||
    Boolean(lockup.contentImage?.collectionThumbnailViewModel);
  if (!contentId || !isPlaylist) return null;

  const metaVm = lockup.metadata?.lockupMetadataViewModel;
  const title = metaVm?.title?.content?.trim() ?? '';
  if (!title) return null;

  const rows = metaVm?.metadata?.contentMetadataViewModel?.metadataRows ?? [];
  let curator = '';
  for (const row of rows) {
    for (const part of row.metadataParts ?? []) {
      const txt = part.text?.content?.trim();
      const cid = part.text?.commandRuns?.[0]?.onTap?.innertubeCommand?.browseEndpoint?.browseId;
      if (cid && cid.startsWith('UC') && txt && txt.toLowerCase() !== 'playlist') {
        curator = txt;
        break;
      }
      if (!curator && txt && txt.toLowerCase() !== 'playlist' && !txt.includes('·')) {
        curator = txt;
      }
    }
    if (curator) break;
  }
  const cleanCurator = curator || fallbackCurator;

  const primaryThumb =
    lockup.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel;
  const imgs = primaryThumb?.image?.sources ?? [];
  const rawCover = imgs[imgs.length - 1]?.url ?? imgs[0]?.url ?? '';
  let badgeTxt = '';
  for (const ov of primaryThumb?.overlays ?? []) {
    const t = ov.thumbnailOverlayBadgeViewModel?.thumbnailBadges?.[0]?.thumbnailBadgeViewModel?.text;
    if (t) {
      badgeTxt = t;
      break;
    }
  }
  const countMatch = badgeTxt.match(/(\d+)/);
  const trackCount = countMatch ? Number.parseInt(countMatch[1], 10) : 12;

  return {
    id: `pl-${contentId.replace(/^VL/i, '')}`,
    title,
    curator: cleanCurator,
    cover: upgradeYtPlaylistCover(rawCover),
    trackCount,
    query: `${title} ${cleanCurator} music`,
    palette: derivePalette(title, 'search'),
  };
}

async function fetchYoutubeEntities(
  query: string,
  params?: string,
): Promise<{
  artists: ArtistResult[];
  playlists: PlaylistResult[];
  songs: TrackItem[];
  videos: TrackItem[];
}> {
  const artists: ArtistResult[] = [];
  const playlists: PlaylistResult[] = [];
  const songs: TrackItem[] = [];
  const videos: TrackItem[] = [];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    const bodyObj: Record<string, unknown> = {
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250101.00.00',
          hl: 'en',
          gl: 'US',
        },
      },
      query,
    };
    if (params) bodyObj['params'] = params;

    const resp = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
      body: JSON.stringify(bodyObj),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return {artists, playlists, songs, videos};

    const json = (await resp.json()) as YtSearchPayload;
    const sections =
      json.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
        ?.contents ?? [];

    for (const sec of sections) {
      for (const item of sec.itemSectionRenderer?.contents ?? []) {
        if (item.channelRenderer) {
          const parsed = parseChannelRenderer(item.channelRenderer);
          if (parsed) artists.push(parsed);
          continue;
        }
        if (item.playlistRenderer) {
          const parsed = parsePlaylistRenderer(item.playlistRenderer);
          if (parsed) playlists.push(parsed);
          continue;
        }
        if (item.lockupViewModel) {
          const parsed = parseSearchLockupPlaylist(item.lockupViewModel);
          if (parsed && !playlists.some((p) => p.id === parsed.id)) {
            playlists.push(parsed);
          }
          continue;
        }
        if (item.videoRenderer) {
          const parsed = parseVideoRenderer(item.videoRenderer);
          if (parsed) {
            if (songs.length < 18) songs.push(parsed.track);
            if (parsed.isMv && videos.length < 10) videos.push(parsed.track);
          }
        }
      }
    }
  } catch {
    // Graceful empty return; never inject fake fallback data
  }

  return {artists, playlists, songs, videos};
}

async function fetchYoutubeChannels(query: string): Promise<ArtistResult[]> {
  const {artists} = await fetchYoutubeEntities(query, YT_CHANNEL_FILTER_PARAMS);
  return artists;
}

async function fetchYoutubePlaylists(query: string): Promise<PlaylistResult[]> {
  const {playlists} = await fetchYoutubeEntities(query, YT_PLAYLIST_FILTER_PARAMS);
  return playlists;
}

function collectBrowseItems(
  node: unknown,
  channelId: string,
  channelName: string,
  classification: ChannelClassification,
  isOwnUploadsTab: boolean,
  tracks: TrackItem[],
  playlists: PlaylistResult[],
): void {
  if (!node || typeof node !== 'object' || (tracks.length >= 24 && playlists.length >= 10)) return;

  if (Array.isArray(node)) {
    for (const child of node) {
      collectBrowseItems(
        child,
        channelId,
        channelName,
        classification,
        isOwnUploadsTab,
        tracks,
        playlists,
      );
    }
    return;
  }

  const obj = node as Record<string, unknown>;
  const vidObj = (obj['gridVideoRenderer'] ??
    obj['videoRenderer'] ??
    obj['playlistVideoRenderer'] ??
    obj['compactVideoRenderer']) as YtVideoRenderer | undefined;
  if (vidObj && tracks.length < 24) {
    const parsed = parseVideoRenderer(vidObj);
    if (parsed) {
      const explicitCid = parsed.track.channelId;
      const belongs = explicitCid
        ? explicitCid === channelId
        : isOwnUploadsTab ||
          normalizeText(parsed.track.artist) === normalizeText(channelName) ||
          parsed.track.artist === 'Unknown Artist';

      if (belongs) {
        if (!parsed.track.channelId) parsed.track.channelId = channelId;
        if ((parsed.track.artist === 'Unknown Artist' || isOwnUploadsTab) && channelName) {
          parsed.track.artist = channelName.replace(/\s*-\s*Topic$/i, '').trim();
        }
        parsed.track.channelVerified = classification.verified;
        parsed.track.channelKind = classification.channelKind;
        parsed.track.isOfficial = classification.verified;
        tracks.push(parsed.track);
      }
    }
  }

  const plObj = (obj['gridPlaylistRenderer'] ?? obj['playlistRenderer']) as
    | YtPlaylistRenderer
    | undefined;
  if (plObj && playlists.length < 10) {
    const parsed = parsePlaylistRenderer(plObj, channelName);
    if (parsed) playlists.push(parsed);
  }

  const lockup = obj['lockupViewModel'] as
    | {
        contentId?: string;
        contentType?: string;
        contentImage?: {
          thumbnailViewModel?: {
            image?: {sources?: {url?: string}[]};
            overlays?: {
              thumbnailBottomOverlayViewModel?: {
                badges?: {thumbnailBadgeViewModel?: {text?: string}}[];
              };
              thumbnailOverlayBadgeViewModel?: {
                thumbnailBadges?: {thumbnailBadgeViewModel?: {text?: string}}[];
              };
            }[];
          };
          collectionThumbnailViewModel?: {
            primaryThumbnail?: {
              thumbnailViewModel?: {
                image?: {sources?: {url?: string}[]};
                overlays?: {
                  thumbnailOverlayBadgeViewModel?: {
                    thumbnailBadges?: {thumbnailBadgeViewModel?: {text?: string}}[];
                  };
                }[];
              };
            };
          };
        };
        metadata?: {
          lockupMetadataViewModel?: {
            title?: {content?: string};
            metadata?: {
              contentMetadataViewModel?: {
                metadataRows?: {
                  metadataParts?: {
                    text?: {
                      content?: string;
                      commandRuns?: {
                        onTap?: {
                          innertubeCommand?: {
                            browseEndpoint?: {browseId?: string};
                          };
                        };
                      }[];
                    };
                  }[];
                }[];
              };
            };
          };
        };
      }
    | undefined;

  if (lockup?.contentId) {
    const contentId = lockup.contentId.trim();
    const contentType = lockup.contentType ?? '';
    const metaVm = lockup.metadata?.lockupMetadataViewModel;
    const title = metaVm?.title?.content?.trim() ?? '';
    const rows = metaVm?.metadata?.contentMetadataViewModel?.metadataRows ?? [];

    let explicitUcChannelId: string | undefined;
    let explicitOwnerText: string | undefined;
    for (const row of rows) {
      for (const part of row.metadataParts ?? []) {
        const txt = part.text?.content?.trim();
        const cid =
          part.text?.commandRuns?.[0]?.onTap?.innertubeCommand?.browseEndpoint?.browseId;
        if (cid && cid.startsWith('UC') && !explicitUcChannelId) {
          explicitUcChannelId = cid;
          if (txt && txt.toLowerCase() !== 'playlist') explicitOwnerText = txt;
        }
      }
    }

    const isPlaylist =
      contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' ||
      Boolean(lockup.contentImage?.collectionThumbnailViewModel);
    const isVideo =
      contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' ||
      (!isPlaylist && /^[a-zA-Z0-9_-]{11}$/.test(contentId));

    if (isPlaylist && title && playlists.length < 10) {
      const belongs = !explicitUcChannelId || explicitUcChannelId === channelId;
      if (belongs) {
        const primaryThumb =
          lockup.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel;
        const imgs = primaryThumb?.image?.sources ?? [];
        const rawCover = imgs[imgs.length - 1]?.url ?? imgs[0]?.url ?? '';
        let badgeTxt = '';
        for (const ov of primaryThumb?.overlays ?? []) {
          const t = ov.thumbnailOverlayBadgeViewModel?.thumbnailBadges?.[0]?.thumbnailBadgeViewModel?.text;
          if (t) {
            badgeTxt = t;
            break;
          }
        }
        const countMatch = badgeTxt.match(/(\d+)/);
        const trackCount = countMatch ? Number.parseInt(countMatch[1], 10) : 12;
        const curator = explicitOwnerText || channelName || 'YouTube Music';
        playlists.push({
          id: `pl-${contentId.replace(/^VL/i, '')}`,
          title,
          curator,
          cover: upgradeYtPlaylistCover(rawCover),
          trackCount,
          query: `${title} ${curator} music`,
          palette: derivePalette(title, 'search'),
        });
      }
    } else if (isVideo && title && tracks.length < 24) {
      const belongs = explicitUcChannelId
        ? explicitUcChannelId === channelId
        : isOwnUploadsTab || !explicitOwnerText;
      if (belongs) {
        const thumbVm = lockup.contentImage?.thumbnailViewModel;
        let durationLabel = '3:30';
        for (const ov of thumbVm?.overlays ?? []) {
          const t =
            ov.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text ??
            ov.thumbnailOverlayBadgeViewModel?.thumbnailBadges?.[0]?.thumbnailBadgeViewModel?.text;
          if (t && /^\d+:\d{2}/.test(t.trim())) {
            durationLabel = t.trim();
            break;
          }
        }
        const durationSec = parseDurationSec(durationLabel);
        if (durationSec > 0 && durationSec <= 900) {
          const imgs = thumbVm?.image?.sources ?? [];
          const rawThumb =
            imgs[imgs.length - 1]?.url ??
            imgs[0]?.url ??
            `https://i.ytimg.com/vi/${contentId}/hqdefault.jpg`;
          const cleanArtist = (explicitOwnerText || channelName || 'Unknown Artist')
            .replace(/\s*-\s*Topic$/i, '')
            .trim();
          const titleL = title.toLowerCase();
          const isMv =
            titleL.includes('official video') ||
            titleL.includes('official music video') ||
            titleL.includes('clip officiel') ||
            titleL.includes('video oficial') ||
            titleL.includes('videoclip oficial') ||
            titleL.includes('official visual') ||
            titleL.includes('music video');
          const sourceKind = classification.verified
            ? classification.channelKind === 'topic_artist'
              ? 'art_track'
              : 'official_video'
            : classifyVideoSource(title, cleanArtist);

          tracks.push({
            id: contentId,
            videoId: contentId,
            title,
            artist: cleanArtist,
            channelId,
            album: 'YouTube Music',
            thumbnail: normalizeHttpsUrl(rawThumb),
            durationSec,
            durationLabel,
            category: isMv ? 'video' : 'song',
            isOfficial: classification.verified || sourceKind !== 'unofficial_upload',
            artworkSource: 'fallback',
            isSquareArt: false,
            sourceKind,
            channelVerified: classification.verified,
            channelKind: classification.channelKind,
            palette: derivePalette(contentId, 'search'),
          });
        }
      }
    }
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectBrowseItems(
        val,
        channelId,
        channelName,
        classification,
        isOwnUploadsTab,
        tracks,
        playlists,
      );
    }
  }
}

async function postYoutubeBrowse(
  channelId: string,
  params?: string,
): Promise<Record<string, unknown> | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4800);
    const bodyObj: Record<string, unknown> = {
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250101.00.00',
          hl: 'en',
          gl: 'US',
        },
      },
      browseId: channelId,
    };
    if (params) bodyObj['params'] = params;

    const resp = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
      body: JSON.stringify(bodyObj),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    return (await resp.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function browseYoutubeChannel(channelId: string): Promise<ChannelBrowseData | null> {
  if (!channelId || !/^UC[a-zA-Z0-9_-]{10,40}$/.test(channelId)) return null;
  try {
    const [homeRoot, videosRoot, playlistsRoot] = await Promise.all([
      postYoutubeBrowse(channelId),
      postYoutubeBrowse(channelId, YT_CHANNEL_VIDEOS_PARAMS),
      postYoutubeBrowse(channelId, YT_CHANNEL_PLAYLISTS_PARAMS),
    ]);

    const root = homeRoot ?? videosRoot;
    if (!root) return null;

    const metadata = (root['metadata'] as Record<string, unknown> | undefined)?.[
      'channelMetadataRenderer'
    ] as
      | {
          title?: string;
          description?: string;
          avatar?: {thumbnails?: {url?: string}[]};
        }
      | undefined;

    const name = metadata?.title?.trim();
    const bio = metadata?.description?.trim().slice(0, 360) || undefined;
    const metaThumbs = metadata?.avatar?.thumbnails ?? [];
    const avatar = metaThumbs.length
      ? upgradeYtAvatar(metaThumbs[metaThumbs.length - 1]?.url ?? '')
      : undefined;

    const header = root['header'] as Record<string, unknown> | undefined;
    const c4 = header?.['c4TabbedHeaderRenderer'] as
      | {
          banner?: {thumbnails?: {url?: string}[]};
          channelHandleText?: {runs?: {text?: string}[]};
          subscriberCountText?: {simpleText?: string};
        }
      | undefined;

    const pageHeader = header?.['pageHeaderRenderer'] as
      | {
          content?: {
            pageHeaderViewModel?: {
              banner?: {imageBannerViewModel?: {image?: {sources?: {url?: string}[]}}};
              metadata?: {
                contentMetadataViewModel?: {
                  metadataRows?: {metadataParts?: {text?: {content?: string}}[]}[];
                };
              };
            };
          };
        }
      | undefined;

    const bannerThumbs = c4?.banner?.thumbnails ?? [];
    const pageBannerThumbs =
      pageHeader?.content?.pageHeaderViewModel?.banner?.imageBannerViewModel?.image?.sources ?? [];
    const rawBanner =
      bannerThumbs[bannerThumbs.length - 1]?.url ??
      pageBannerThumbs[pageBannerThumbs.length - 1]?.url ??
      '';
    const banner = rawBanner ? normalizeHttpsUrl(rawBanner) : undefined;

    let handle = c4?.channelHandleText?.runs?.[0]?.text;
    let subscribers = c4?.subscriberCountText?.simpleText;

    const rows =
      pageHeader?.content?.pageHeaderViewModel?.metadata?.contentMetadataViewModel?.metadataRows ??
      [];
    for (const row of rows) {
      for (const part of row.metadataParts ?? []) {
        const txt = part.text?.content;
        if (!txt) continue;
        if (txt.startsWith('@') && !handle) handle = txt;
        else if (txt.toLowerCase().includes('subscriber') && !subscribers) subscribers = txt;
      }
    }

    const headerStr = header ? JSON.stringify(header) : '';
    const isOfficialArtist =
      headerStr.includes('OFFICIAL_ARTIST') ||
      headerStr.includes('VERIFIED_ARTIST') ||
      headerStr.includes('Official Artist') ||
      headerStr.includes('MUSIC_FILLED');
    const verified =
      isOfficialArtist ||
      headerStr.includes('VERIFIED') ||
      headerStr.includes('CHECK_CIRCLE_FILLED');

    const classification = classifyYoutubeChannel(
      name ?? '',
      handle,
      bio,
      isOfficialArtist,
      verified,
    );

    const videosTabTracks: TrackItem[] = [];
    const videosTabPlaylists: PlaylistResult[] = [];
    if (videosRoot) {
      collectBrowseItems(
        videosRoot,
        channelId,
        name ?? '',
        classification,
        true,
        videosTabTracks,
        videosTabPlaylists,
      );
    }

    const homeTracks: TrackItem[] = [];
    const homePlaylists: PlaylistResult[] = [];
    collectBrowseItems(
      root,
      channelId,
      name ?? '',
      classification,
      false,
      homeTracks,
      homePlaylists,
    );

    const playlistsTabItems: PlaylistResult[] = [];
    if (playlistsRoot) {
      collectBrowseItems(
        playlistsRoot,
        channelId,
        name ?? '',
        classification,
        true,
        [],
        playlistsTabItems,
      );
    }

    const seenVids = new Set<string>();
    const tracks: TrackItem[] = [];
    const videos: TrackItem[] = [];
    for (const t of [...videosTabTracks, ...homeTracks]) {
      if (seenVids.has(t.videoId)) continue;
      seenVids.add(t.videoId);
      t.channelVerified = classification.verified;
      t.channelKind = classification.channelKind;
      if (classification.verified) t.isOfficial = true;
      if (t.category === 'video') videos.push({...t});
      tracks.push(t);
      if (tracks.length >= 24) break;
    }

    const seenPls = new Set<string>();
    const playlists: PlaylistResult[] = [];
    for (const pl of [...playlistsTabItems, ...homePlaylists, ...videosTabPlaylists]) {
      if (seenPls.has(pl.id)) continue;
      seenPls.add(pl.id);
      playlists.push(pl);
      if (playlists.length >= 10) break;
    }

    return {
      name,
      handle,
      avatar,
      banner,
      subscribers,
      bio,
      verified: classification.verified,
      isOfficialArtist,
      classification,
      tracks,
      videos,
      playlists,
    };
  } catch {
    return null;
  }
}

async function fetchCatalogArtists(
  query: string,
): Promise<{name: string; artistId: string; genre: string}[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1300);
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=musicArtist&limit=8`,
      {signal: controller.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return [];

    const json = (await resp.json()) as {
      results?: {artistId?: number; artistName?: string; primaryGenreName?: string}[];
    };
    return (json.results ?? [])
      .filter((r) => Boolean(r.artistName && r.artistId))
      .map((r) => ({
        name: r.artistName!.trim(),
        artistId: String(r.artistId!),
        genre: r.primaryGenreName ?? 'Music',
      }));
  } catch {
    return [];
  }
}

function classifyReleaseKind(title: string, trackCount: number): 'album' | 'single' | 'ep' {
  const lower = title.toLowerCase();
  if (lower.endsWith('- single') || trackCount <= 3) return 'single';
  if (lower.endsWith('- ep') || trackCount <= 6) return 'ep';
  return 'album';
}

function formatReleaseDateLabel(isoDate?: string): string | undefined {
  if (!isoDate) return undefined;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate.slice(0, 10);
  return parsed.toLocaleDateString('en-US', {month: 'long', day: 'numeric', year: 'numeric'});
}

function formatFullDurationLabel(totalSec: number): string {
  const totalMins = Math.max(1, Math.round(totalSec / 60));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) {
    const hLabel = hours === 1 ? 'hour' : 'hours';
    if (mins > 0) {
      const mLabel = mins === 1 ? 'minute' : 'minutes';
      return `${hours} ${hLabel} ${mins} ${mLabel}`;
    }
    return `${hours} ${hLabel}`;
  }
  const mLabel = totalMins === 1 ? 'minute' : 'minutes';
  return `${totalMins} ${mLabel}`;
}

function canonicalReleaseKey(title: string): string {
  return normalizeText(
    title
      .replace(/\((deluxe edition|deluxe version|deluxe|expanded edition|explicit|clean|remastered)\)/gi, ' ')
      .replace(/\[deluxe\]/gi, ' ')
      .replace(/\s*-\s*(single|ep)$/i, ' '),
  );
}

function dedupeArtistReleases(releases: AlbumResult[]): AlbumResult[] {
  const best = new Map<string, AlbumResult>();
  const order: string[] = [];
  for (const alb of releases) {
    const kindTag = alb.kind ?? 'album';
    const canon = canonicalReleaseKey(alb.title);
    if (!canon) continue;
    const key = `${kindTag}::${canon}`;
    const existing = best.get(key);
    if (!existing) {
      order.push(key);
      best.set(key, alb);
    } else {
      const newExplicit = Boolean(alb.explicit);
      const oldExplicit = Boolean(existing.explicit);
      if (
        (newExplicit && !oldExplicit) ||
        (newExplicit === oldExplicit && alb.trackCount > existing.trackCount)
      ) {
        best.set(key, alb);
      }
    }
  }
  return order.map((k) => best.get(k)!).filter(Boolean);
}

const NOISE_VERSION_WORDS = [
  'cover',
  'reaction',
  'tutorial',
  'karaoke',
  'instrumental',
  'nightcore',
  '8d audio',
  'slowed',
  'reverb',
  'mashup',
  'parody',
  'teaser',
  'trailer',
  'interview',
  'review',
  'unboxing',
  'behind the scenes',
];

function cleanYtTrackTitle(rawTitle: string): string {
  return rawTitle
    .replace(
      /(\(|\[)\s*(official\s*(music\s*)?(video|audio|visualizer|lyric\s*video)|clip\s*officiel|video\s*oficial|videoclip\s*oficial|audio|lyrics)\s*(\)|\])/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function titleTokenSet(input: string): Set<string> {
  const toks = normalizeText(cleanYtTrackTitle(input))
    .split(' ')
    .filter((t) => t.length >= 2 && t !== 'feat' && t !== 'ft' && t !== 'with' && t !== 'official');
  return new Set(toks);
}

function tokenJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) {
    if (b.has(t)) inter++;
  }
  const union = new Set([...a, ...b]).size;
  return inter / Math.max(union, 1);
}

function strictAlbumTrackMatch(
  yt: TrackItem,
  targetTrackTitle: string,
  albumArtist: string,
  trackArtist: string,
): number {
  const ytL = yt.title.toLowerCase();
  const tgtL = targetTrackTitle.toLowerCase();
  for (const noise of NOISE_VERSION_WORDS) {
    if (ytL.includes(noise) && !tgtL.includes(noise)) return -1;
  }
  if (ytL.includes('live') && !tgtL.includes('live')) return -0.5;
  if (ytL.includes('remix') && !tgtL.includes('remix')) return -0.5;

  const ytCleanNorm = normalizeText(cleanYtTrackTitle(yt.title));
  const tgtNorm = normalizeText(targetTrackTitle);
  const titleSim = tokenJaccard(titleTokenSet(yt.title), titleTokenSet(targetTrackTitle));
  const containsExact = Boolean(tgtNorm && (ytCleanNorm === tgtNorm || ytCleanNorm.includes(tgtNorm)));

  if (!containsExact && titleSim < 0.48) return -1;

  let score = ytCleanNorm === tgtNorm ? 1.25 : containsExact ? 0.95 : titleSim;
  const albArtistNorm = normalizeText(albumArtist);
  const trkArtistNorm = normalizeText(trackArtist);
  const ytArtistNorm = normalizeText(yt.artist);

  if (
    (albArtistNorm && (ytArtistNorm.includes(albArtistNorm) || normalizeText(yt.title).includes(albArtistNorm))) ||
    (trkArtistNorm && ytArtistNorm.includes(trkArtistNorm))
  ) {
    score += 0.55;
  }
  if (yt.sourceKind === 'art_track') score += 0.35;
  if (yt.isOfficial) score += 0.2;
  return score;
}

function strictAlbumVideoMatch(
  yt: TrackItem,
  albumTrackTitles: string[],
  albumArtist: string,
): boolean {
  const ytL = yt.title.toLowerCase();
  for (const noise of NOISE_VERSION_WORDS) {
    if (ytL.includes(noise)) return false;
  }
  const albArtistNorm = normalizeText(albumArtist);
  const ytArtistNorm = normalizeText(yt.artist);
  const artistOk =
    !albArtistNorm ||
    ytArtistNorm.includes(albArtistNorm) ||
    normalizeText(yt.title).includes(albArtistNorm) ||
    yt.isOfficial;
  if (!artistOk) return false;

  const ytToks = titleTokenSet(yt.title);
  const ytCleanNorm = normalizeText(cleanYtTrackTitle(yt.title));
  return albumTrackTitles.some((t) => {
    const tgtNorm = normalizeText(t);
    const tgtToks = titleTokenSet(t);
    return (
      (tgtNorm.length >= 2 && ytCleanNorm.includes(tgtNorm)) ||
      tokenJaccard(ytToks, tgtToks) >= 0.55
    );
  });
}

function isCatalogKnockoff(title: string): boolean {
  const tl = title.toLowerCase();
  return (
    tl.includes('(cover') ||
    tl.includes('tribute to') ||
    tl.includes('karaoke') ||
    tl.includes('made famous by') ||
    tl.includes('piano version') ||
    tl.includes('lullaby') ||
    tl.includes('8-bit')
  );
}

/**
 * Verifies that `targetArtist` appears as a distinct, un-prefixed artist credit
 * inside `haystack` (rejecting homonym modifiers like "DJ Khaled" when targeting "Khaled").
 */
function hasExactArtistCredit(haystack: string, targetArtist: string): boolean {
  const hNorm = normalizeText(haystack);
  const tNorm = normalizeText(targetArtist);
  if (!hNorm || !tNorm) return false;
  if (hNorm === tNorm) return true;

  const hToks = hNorm.split(' ').filter(Boolean);
  const tToks = tNorm.split(' ').filter(Boolean);
  if (tToks.length === 0 || hToks.length < tToks.length) return false;

  for (let i = 0; i <= hToks.length - tToks.length; i++) {
    let matched = true;
    for (let j = 0; j < tToks.length; j++) {
      if (hToks[i + j] !== tToks[j]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    // Prevent persona modifier prefix clash ("dj khaled" !== "khaled") and self-repetition ("khaled khaled")
    if (i > 0 && (PERSONA_MODIFIERS.has(hToks[i - 1]) || hToks[i - 1] === hToks[i])) {
      if (hToks[i - 1] === hToks[i] || !tToks.includes(hToks[i - 1])) {
        continue;
      }
    }

    // For single-word names (e.g. "Dave" or "Khaled"), avoid surname collisions ("Dave Matthews")
    if (tToks.length === 1 && i + 1 < hToks.length) {
      const nextTok = hToks[i + 1];
      const allowedNext = new Set(['feat', 'ft', 'featuring', 'with', 'and', 'x', 'remix', 'version']);
      const rawLower = haystack.toLowerCase();
      const hasPunctAfter = new RegExp(
        `\\b${tToks[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[,&)×\\]/\\-]`,
        'i',
      ).test(rawLower);
      if (!allowedNext.has(nextTok) && !hasPunctAfter) {
        continue;
      }
    }
    return true;
  }
  return false;
}

function buildArtistCatalogSearchAliases(primaryName: string, requestedName?: string): string[] {
  const out: string[] = [];
  const pushUnique = (s: string | undefined) => {
    const clean = s?.trim();
    if (!clean || clean.length < 2) return;
    if (!out.some((x) => normalizeText(x) === normalizeText(clean))) {
      out.push(clean);
    }
  };
  pushUnique(primaryName);
  const stripped = primaryName
    .replace(/\s*(official|officiel|music|vevo|channel|tv)\s*$/i, '')
    .trim();
  pushUnique(stripped);
  if (/^cheb\s+/i.test(stripped)) {
    pushUnique(stripped.replace(/^cheb\s+/i, '').trim());
  }
  if (requestedName && normalizeText(requestedName) !== normalizeText(primaryName)) {
    const reqNorm = normalizeText(requestedName);
    const primNorm = normalizeText(stripped || primaryName);
    if (
      reqNorm.includes(primNorm) ||
      primNorm.includes(reqNorm) ||
      reqNorm.replace(/^cheb\s+/, '') === primNorm ||
      primNorm.replace(/^cheb\s+/, '') === reqNorm
    ) {
      pushUnique(requestedName);
    }
  }
  return out;
}

async function fetchExactArtistDiscography(
  artistName: string,
  requestedAlias?: string,
): Promise<{
  itunesArtistId?: string;
  genre?: string;
  releases: AlbumResult[];
}> {
  try {
    const aliases = buildArtistCatalogSearchAliases(artistName, requestedAlias);
    const aliasNorms = aliases.map((a) => normalizeText(a));
    const normPrimary = normalizeText(artistName);

    const candidateLists = await Promise.all(aliases.map((a) => fetchCatalogArtists(a)));
    const exactCandidates: {name: string; artistId: string; genre: string}[] = [];
    const seenIds = new Set<string>();

    for (const list of candidateLists) {
      for (const c of list) {
        if (seenIds.has(c.artistId)) continue;
        const cNorm = normalizeText(c.name);
        if (aliasNorms.includes(cNorm) || cNorm === normPrimary) {
          seenIds.add(c.artistId);
          exactCandidates.push(c);
        }
      }
    }

    if (exactCandidates.length === 0) return {releases: []};

    // Query top 2 exact iTunes artist IDs (unlocks regional/aliased studio catalogs hidden across split catalog profiles)
    const targetIds = exactCandidates.slice(0, 2);
    const lookupResponses = await Promise.all(
      targetIds.map(async (cand) => {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2100);
          const resp = await fetch(
            `https://itunes.apple.com/lookup?id=${encodeURIComponent(cand.artistId)}&entity=album&limit=200`,
            {signal: controller.signal},
          );
          clearTimeout(timer);
          if (!resp.ok) return null;
          return (await resp.json()) as {
            results?: {
              wrapperType?: string;
              collectionId?: number;
              collectionName?: string;
              artistName?: string;
              artworkUrl100?: string;
              releaseDate?: string;
              primaryGenreName?: string;
              trackCount?: number;
              collectionExplicitness?: string;
              copyright?: string;
            }[];
          };
        } catch {
          return null;
        }
      }),
    );

    const primaryCand = targetIds[0];
    const primaryGenreNorm = normalizeText(primaryCand.genre);
    const rawItems: {isoDate: string; album: AlbumResult}[] = [];

    lookupResponses.forEach((json, idx) => {
      if (!json?.results) return;
      const cand = targetIds[idx];
      // Prevent merging unrelated homonyms with completely mismatched genres when querying 2nd alias ID
      const candGenreNorm = normalizeText(cand.genre);
      if (idx > 0 && primaryGenreNorm && candGenreNorm && candGenreNorm !== primaryGenreNorm) {
        const shareWord = primaryGenreNorm.split(' ').some((w) => w.length >= 3 && candGenreNorm.includes(w));
        if (!shareWord && normalizeText(cand.name) !== normPrimary) {
          return;
        }
      }

      for (const item of json.results) {
        if (item.wrapperType !== 'collection') continue;
        if (!item.collectionName || !item.artistName || !item.artworkUrl100) continue;
        const cleanTitle = item.collectionName.trim();
        if (isCatalogKnockoff(cleanTitle)) continue;

        const isoDate = item.releaseDate ?? '2020-01-01';
        const trackCount = item.trackCount ?? 1;
        const cid = item.collectionId ? String(item.collectionId) : undefined;
        const kind = classifyReleaseKind(cleanTitle, trackCount);

        rawItems.push({
          isoDate,
          album: {
            id: cid ? `alb-${cid}` : `alb-${slugify(cleanTitle)}`,
            collectionId: cid,
            title: cleanTitle,
            artist: item.artistName.trim(),
            cover: item.artworkUrl100.replace('100x100bb', '600x600bb'),
            year: isoDate.slice(0, 4),
            releaseDate: formatReleaseDateLabel(isoDate),
            kind,
            collectionType: kind,
            genre: item.primaryGenreName ?? cand.genre ?? 'Music',
            trackCount,
            isOfficial: true,
            explicit: item.collectionExplicitness?.toLowerCase() === 'explicit',
            copyright: item.copyright?.trim(),
            palette: derivePalette(cleanTitle, 'search'),
          },
        });
      }
    });

    rawItems.sort((a, b) => b.isoDate.localeCompare(a.isoDate));
    const deduped = dedupeArtistReleases(rawItems.map((r) => r.album));
    return {
      itunesArtistId: primaryCand.artistId,
      genre: primaryCand.genre,
      releases: deduped,
    };
  } catch {
    return {releases: []};
  }
}

async function fetchArtistAppearsOn(
  artistName: string,
  primaryArtistId?: string,
  requestedAlias?: string,
): Promise<AlbumResult[]> {
  const searchNames = buildArtistCatalogSearchAliases(artistName, requestedAlias);
  const queryTerm = searchNames[0] || artistName;
  const normTargets = new Set(searchNames.map((n) => normalizeText(n)));

  try {
    const [albumResp, songResp, featSongResp] = await Promise.all([
      (async () => {
        try {
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 1900);
          const r = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(queryTerm)}&media=music&entity=album&limit=45`,
            {signal: c.signal},
          );
          clearTimeout(t);
          return r.ok ? ((await r.json()) as {results?: Record<string, unknown>[]}) : null;
        } catch {
          return null;
        }
      })(),
      (async () => {
        try {
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 1900);
          const r = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(queryTerm)}&media=music&entity=song&limit=50`,
            {signal: c.signal},
          );
          clearTimeout(t);
          return r.ok ? ((await r.json()) as {results?: Record<string, unknown>[]}) : null;
        } catch {
          return null;
        }
      })(),
      (async () => {
        try {
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 1900);
          const r = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(`${queryTerm} feat`)}&media=music&entity=song&limit=50`,
            {signal: c.signal},
          );
          clearTimeout(t);
          return r.ok ? ((await r.json()) as {results?: Record<string, unknown>[]}) : null;
        } catch {
          return null;
        }
      })(),
    ]);

    const candidates: {isoDate: string; album: AlbumResult}[] = [];
    const seenCids = new Set<string>();

    const isSoleTargetArtist = (artName: string): boolean => normTargets.has(normalizeText(artName));
    const isHomonymPersonaName = (artName: string): boolean => {
      const aToks = normalizeText(artName).split(' ').filter(Boolean);
      return searchNames.some((n) => {
        const tToks = normalizeText(n).split(' ').filter(Boolean);
        return (
          tToks.length > 0 &&
          aToks.some((t) => PERSONA_MODIFIERS.has(t) && !tToks.includes(t)) &&
          tToks.every((t) => aToks.includes(t))
        );
      });
    };
    const isGenericCompilation = (artName: string, title: string): boolean => {
      const aL = artName.toLowerCase();
      if (aL === 'various artists' || aL.includes('kids bop')) {
        return !searchNames.some(
          (n) => hasExactArtistCredit(title, n) && /(feat\.|ft\.|featuring|\bwith\b|&)/i.test(title),
        );
      }
      return false;
    };

    const extractPrimaryDisplayArtist = (rawArt: string): string => {
      const first = rawArt.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]?.trim();
      return first || rawArt.trim();
    };

    // 1. Collect collaborations discovered from track-level `entity=song` credits (direct + feat. query)
    const combinedSongs = [...(featSongResp?.results ?? []), ...(songResp?.results ?? [])];
    for (const item of combinedSongs) {
      const colId = item['collectionId'] ? String(item['collectionId']) : '';
      const colName = typeof item['collectionName'] === 'string' ? item['collectionName'].trim() : '';
      const trkName = typeof item['trackName'] === 'string' ? item['trackName'].trim() : '';
      const trkArtist = typeof item['artistName'] === 'string' ? item['artistName'].trim() : '';
      const art100 = typeof item['artworkUrl100'] === 'string' ? item['artworkUrl100'] : '';
      if (!colId || !colName || !trkArtist || !art100 || seenCids.has(colId)) continue;
      if (isCatalogKnockoff(colName) || isCatalogKnockoff(trkName)) continue;

      const isOwnTrackOnly = isSoleTargetArtist(trkArtist) && !/(feat\.|ft\.|with\s|&|,)/i.test(trkName);
      if (isOwnTrackOnly && item['collectionArtistId'] && String(item['collectionArtistId']) === primaryArtistId) {
        continue;
      }

      const creditInArtist = searchNames.some((n) => hasExactArtistCredit(trkArtist, n));
      const creditInTitle = searchNames.some(
        (n) =>
          hasExactArtistCredit(trkName, n) &&
          /(feat\.|ft\.|featuring|\bwith\b|&|×|\/)/i.test(trkName),
      );
      if (!creditInArtist && !creditInTitle) continue;

      const colArtistRaw =
        typeof item['collectionArtistName'] === 'string'
          ? item['collectionArtistName'].trim()
          : extractPrimaryDisplayArtist(trkArtist);
      if (isSoleTargetArtist(colArtistRaw) || isHomonymPersonaName(colArtistRaw)) continue;
      if (isGenericCompilation(colArtistRaw, colName)) continue;

      seenCids.add(colId);
      const isoDate =
        typeof item['releaseDate'] === 'string' ? item['releaseDate'] : '2020-01-01';
      const trackCount = typeof item['trackCount'] === 'number' ? item['trackCount'] : 1;
      const kind = classifyReleaseKind(colName, trackCount);

      candidates.push({
        isoDate,
        album: {
          id: `alb-${colId}`,
          collectionId: colId,
          title: colName,
          artist: colArtistRaw,
          cover: art100.replace('100x100bb', '600x600bb'),
          year: isoDate.slice(0, 4),
          releaseDate: formatReleaseDateLabel(isoDate),
          kind,
          collectionType: kind,
          genre: typeof item['primaryGenreName'] === 'string' ? item['primaryGenreName'] : 'Music',
          trackCount,
          isOfficial: true,
          explicit: String(item['collectionExplicitness'] ?? item['trackExplicitness'] ?? '').toLowerCase() === 'explicit',
          palette: derivePalette(colName, 'search'),
        },
      });
    }

    // 2. Supplement from `entity=album` results where another primary artist explicitly co-credits target artist
    for (const item of albumResp?.results ?? []) {
      const colId = item['collectionId'] ? String(item['collectionId']) : '';
      const colName = typeof item['collectionName'] === 'string' ? item['collectionName'].trim() : '';
      const rawArtist = typeof item['artistName'] === 'string' ? item['artistName'].trim() : '';
      const art100 = typeof item['artworkUrl100'] === 'string' ? item['artworkUrl100'] : '';
      if (!colId || !colName || !rawArtist || !art100 || seenCids.has(colId)) continue;
      if (isCatalogKnockoff(colName) || isSoleTargetArtist(rawArtist) || isHomonymPersonaName(rawArtist)) {
        continue;
      }
      if (isGenericCompilation(rawArtist, colName)) continue;

      const featured = searchNames.some(
        (n) =>
          hasExactArtistCredit(rawArtist, n) ||
          (hasExactArtistCredit(colName, n) && /(feat\.|ft\.|featuring|\bwith\b|&|×)/i.test(colName)),
      );
      if (!featured) continue;

      seenCids.add(colId);
      const isoDate =
        typeof item['releaseDate'] === 'string' ? item['releaseDate'] : '2020-01-01';
      const trackCount = typeof item['trackCount'] === 'number' ? item['trackCount'] : 1;
      const kind = classifyReleaseKind(colName, trackCount);

      candidates.push({
        isoDate,
        album: {
          id: `alb-${colId}`,
          collectionId: colId,
          title: colName,
          artist: extractPrimaryDisplayArtist(rawArtist),
          cover: art100.replace('100x100bb', '600x600bb'),
          year: isoDate.slice(0, 4),
          releaseDate: formatReleaseDateLabel(isoDate),
          kind,
          collectionType: kind,
          genre: typeof item['primaryGenreName'] === 'string' ? item['primaryGenreName'] : 'Music',
          trackCount,
          isOfficial: true,
          explicit: String(item['collectionExplicitness'] ?? '').toLowerCase() === 'explicit',
          palette: derivePalette(colName, 'search'),
        },
      });
    }

    candidates.sort((a, b) => b.isoDate.localeCompare(a.isoDate));
    return dedupeArtistReleases(candidates.map((c) => c.album)).slice(0, 16);
  } catch {
    return [];
  }
}

async function fetchCatalogAlbums(query: string): Promise<AlbumResult[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=album&limit=20`,
      {signal: controller.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return [];

    const json = (await resp.json()) as {
      results?: {
        collectionId?: number;
        collectionName?: string;
        artistName?: string;
        artworkUrl100?: string;
        releaseDate?: string;
        primaryGenreName?: string;
        trackCount?: number;
        collectionExplicitness?: string;
        copyright?: string;
      }[];
    };

    const qLow = query.toLowerCase();
    const raw = (json.results ?? [])
      .filter((r) => Boolean(r.collectionName && r.artistName && r.artworkUrl100))
      .filter((r) => {
        const tl = r.collectionName!.toLowerCase();
        const isCoverKnockoff =
          tl.includes('(cover') ||
          tl.includes('tribute to') ||
          tl.includes('karaoke') ||
          tl.includes('made famous by') ||
          tl.includes('piano version');
        return !isCoverKnockoff || qLow.includes('cover') || qLow.includes('karaoke') || qLow.includes('piano');
      })
      .map((r) => {
        const cid = r.collectionId ? String(r.collectionId) : undefined;
        const title = r.collectionName!.trim();
        const isoDate = r.releaseDate ?? '2025-01-01';
        const trackCount = r.trackCount ?? 1;
        const kind = classifyReleaseKind(title, trackCount);
        return {
          id: cid ? `alb-${cid}` : `alb-${slugify(title)}`,
          collectionId: cid,
          title,
          artist: r.artistName!.trim(),
          cover: r.artworkUrl100!.replace('100x100bb', '600x600bb'),
          year: isoDate.slice(0, 4),
          releaseDate: formatReleaseDateLabel(isoDate),
          kind,
          collectionType: kind,
          genre: r.primaryGenreName ?? 'Music',
          trackCount,
          isOfficial: true,
          explicit: r.collectionExplicitness?.toLowerCase() === 'explicit',
          copyright: r.copyright?.trim(),
          palette: derivePalette(title, 'search'),
        };
      });
    return dedupeArtistReleases(raw);
  } catch {
    return [];
  }
}

function upgradeYtmSquareThumbEdge(rawUrl: string): string {
  const url = normalizeHttpsUrl(rawUrl);
  if (url.includes('lh3.googleusercontent.com') || url.includes('yt3.googleusercontent.com')) {
    const eqIdx = url.lastIndexOf('=');
    if (eqIdx > 0) return `${url.slice(0, eqIdx)}=w600-h600-l90-rj`;
  }
  return url;
}

/**
 * Official YouTube Music (`WEB_REMIX`) Album Search (`params: EgWKAQIYAWoKEAkQChADEAUQBA==`).
 * Surfaces complete Arabic, Raï, French, and regional albums (`MPREb_...`) alongside iTunes.
 */
async function fetchYoutubeMusicAlbums(query: string, limit = 16): Promise<AlbumResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2400);
    const resp = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20250101.01.00',
            hl: 'en',
            gl: 'US',
          },
        },
        query: q,
        params: 'EgWKAQIYAWoKEAkQChADEAUQBA==',
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const root = (await resp.json()) as unknown;

    const out: AlbumResult[] = [];
    const seen = new Set<string>();
    const stack: unknown[] = [root];

    while (stack.length > 0 && out.length < limit) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
        continue;
      }
      const obj = node as Record<string, unknown>;
      const item = obj['musicResponsiveListItemRenderer'] as Record<string, unknown> | undefined;
      if (item) {
        const nav = item['navigationEndpoint'] as {browseEndpoint?: {browseId?: string}} | undefined;
        const browseId = nav?.browseEndpoint?.browseId ?? '';
        if (!browseId.startsWith('MPREb_') || seen.has(browseId)) continue;
        seen.add(browseId);

        const flex = (item['flexColumns'] as Record<string, unknown>[] | undefined) ?? [];
        const col0Runs =
          (
            (flex[0]?.['musicResponsiveListItemFlexColumnRenderer'] as Record<string, unknown> | undefined)?.[
              'text'
            ] as {runs?: {text?: string}[]} | undefined
          )?.runs ?? [];
        const title = (col0Runs[0]?.text ?? '').trim();
        if (!title || isCatalogKnockoff(title)) continue;

        const col1Runs =
          (
            (flex[1]?.['musicResponsiveListItemFlexColumnRenderer'] as Record<string, unknown> | undefined)?.[
              'text'
            ] as {runs?: {text?: string}[]} | undefined
          )?.runs ?? [];

        let kind: 'album' | 'ep' | 'single' = 'album';
        let artist = '';
        let year = '';
        for (const r of col1Runs) {
          const txt = (r.text ?? '').trim();
          if (!txt || txt === '•' || txt === '·' || txt === ',') continue;
          const tl = txt.toLowerCase();
          if (tl === 'album') {
            kind = 'album';
            continue;
          }
          if (tl === 'ep') {
            kind = 'ep';
            continue;
          }
          if (tl === 'single') {
            kind = 'single';
            continue;
          }
          if (/^\d{4}$/.test(txt)) {
            year = txt;
            continue;
          }
          if (!artist) artist = txt;
        }

        const thumbs =
          (
            (item['thumbnail'] as Record<string, unknown> | undefined)?.['musicThumbnailRenderer'] as {
              thumbnail?: {thumbnails?: {url?: string}[]};
            } | undefined
          )?.thumbnail?.thumbnails ?? [];
        const rawThumb = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url ?? '';
        const badges = (item['badges'] as Record<string, unknown>[] | undefined) ?? [];
        const explicit = badges.some(
          (b) =>
            (
              b['musicInlineBadgeRenderer'] as {icon?: {iconType?: string}} | undefined
            )?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE',
        );

        out.push({
          id: `ytm-${browseId}`,
          collectionId: browseId,
          title,
          artist: artist || 'Unknown Artist',
          cover: upgradeYtmSquareThumbEdge(rawThumb),
          year: year || '2024',
          kind,
          collectionType: kind,
          genre: 'Music',
          trackCount: kind === 'single' ? 1 : kind === 'ep' ? 5 : 10,
          isOfficial: true,
          explicit,
          palette: derivePalette(title, 'search'),
        });
        continue;
      }

      const vals = Object.values(obj);
      for (let i = vals.length - 1; i >= 0; i--) {
        if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function browseYoutubeMusicAlbum(
  browseId: string,
  fallbackTitle: string,
  fallbackArtist: string,
): Promise<{album: AlbumResult; tracks: TrackItem[]} | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const resp = await fetch('https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20250101.01.00',
            hl: 'en',
            gl: 'US',
          },
        },
        browseId,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const root = (await resp.json()) as unknown;

    let albumTitle = fallbackTitle.trim();
    let albumArtist = fallbackArtist.trim();
    let albumCover = '';
    let albumYear = '';
    let albumKind: 'album' | 'ep' | 'single' = 'album';
    const tracks: TrackItem[] = [];
    const seenVids = new Set<string>();
    const stack: unknown[] = [root];

    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
        continue;
      }
      const obj = node as Record<string, unknown>;
      const hdr = (obj['musicResponsiveHeaderRenderer'] ??
        obj['musicDetailHeaderRenderer']) as Record<string, unknown> | undefined;
      if (hdr) {
        const t = ((hdr['title'] as {runs?: {text?: string}[]} | undefined)?.runs?.[0]?.text ?? '').trim();
        if (t) albumTitle = t;
        const a = (
          (hdr['straplineTextOne'] as {runs?: {text?: string}[]} | undefined)?.runs?.[0]?.text ?? ''
        ).trim();
        if (a) albumArtist = a;
        const subRuns = (hdr['subtitle'] as {runs?: {text?: string}[]} | undefined)?.runs ?? [];
        for (const r of subRuns) {
          const txt = (r.text ?? '').trim();
          const tl = txt.toLowerCase();
          if (tl === 'single') albumKind = 'single';
          else if (tl === 'ep') albumKind = 'ep';
          else if (tl === 'album') albumKind = 'album';
          else if (/^\d{4}$/.test(txt)) albumYear = txt;
          else if (!albumArtist && txt && txt !== '•' && txt !== '·') albumArtist = txt;
        }
        const thumbObj = hdr['thumbnail'] as Record<string, unknown> | undefined;
        const thumbs =
          (
            (thumbObj?.['musicThumbnailRenderer'] ??
              thumbObj?.['croppedSquareThumbnailRenderer']) as {
              thumbnail?: {thumbnails?: {url?: string}[]};
            } | undefined
          )?.thumbnail?.thumbnails ?? [];
        const rawC = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url ?? '';
        if (rawC) albumCover = upgradeYtmSquareThumbEdge(rawC);
      }

      const item = obj['musicResponsiveListItemRenderer'] as Record<string, unknown> | undefined;
      if (item) {
        const flex = (item['flexColumns'] as Record<string, unknown>[] | undefined) ?? [];
        const col0Runs =
          (
            (flex[0]?.['musicResponsiveListItemFlexColumnRenderer'] as Record<string, unknown> | undefined)?.[
              'text'
            ] as {runs?: {text?: string; navigationEndpoint?: {watchEndpoint?: {videoId?: string}}}[]} | undefined
          )?.runs ?? [];
        const videoId =
          (item['playlistItemData'] as {videoId?: string} | undefined)?.videoId ??
          col0Runs[0]?.navigationEndpoint?.watchEndpoint?.videoId ??
          '';
        if (videoId.length === 11 && !seenVids.has(videoId)) {
          seenVids.add(videoId);
          const tTitle = (col0Runs[0]?.text ?? '').trim();
          if (tTitle) {
            const col1Runs =
              (
                (flex[1]?.['musicResponsiveListItemFlexColumnRenderer'] as Record<string, unknown> | undefined)?.[
                  'text'
                ] as {runs?: {text?: string}[]} | undefined
              )?.runs ?? [];
            const rawArt = (col1Runs[0]?.text ?? '').trim();
            const tArtist =
              rawArt && !/plays|views/i.test(rawArt) ? rawArt : albumArtist || 'Unknown Artist';
            const fixed = (item['fixedColumns'] as Record<string, unknown>[] | undefined) ?? [];
            const durLabel = (
              (
                (fixed[0]?.['musicResponsiveListItemFixedColumnRenderer'] as Record<string, unknown> | undefined)?.[
                  'text'
                ] as {runs?: {text?: string}[]} | undefined
              )?.runs?.[0]?.text ?? '3:30'
            ).trim();
            const durSec = Math.max(30, parseDurationSec(durLabel));
            const badges = (item['badges'] as Record<string, unknown>[] | undefined) ?? [];
            const explicit = badges.some(
              (b) =>
                (
                  b['musicInlineBadgeRenderer'] as {icon?: {iconType?: string}} | undefined
                )?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE',
            );
            tracks.push({
              id: videoId,
              videoId,
              title: tTitle,
              artist: tArtist,
              album: albumTitle,
              albumId: browseId,
              releaseKind: albumKind,
              releaseYear: albumYear || undefined,
              thumbnail: albumCover || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
              durationSec: durSec,
              durationLabel: durLabel,
              category: 'song',
              isOfficial: true,
              artworkSource: albumCover ? 'studio' : 'fallback',
              isSquareArt: Boolean(albumCover),
              sourceKind: 'art_track',
              trackNumber: tracks.length + 1,
              explicit,
              channelVerified: true,
              channelKind: 'verified_artist',
              palette: derivePalette(videoId, 'search'),
            });
          }
        }
        continue;
      }

      const vals = Object.values(obj);
      for (let i = vals.length - 1; i >= 0; i--) {
        if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
      }
    }

    if (tracks.length === 0) return null;
    if (albumCover) {
      for (const t of tracks) {
        t.album = albumTitle;
        t.releaseKind = albumKind;
        if (t.thumbnail.includes('i.ytimg.com')) {
          t.thumbnail = albumCover;
          t.isSquareArt = true;
          t.artworkSource = 'studio';
        }
      }
    }
    return {
      album: {
        id: `ytm-${browseId}`,
        collectionId: browseId,
        title: albumTitle || fallbackTitle,
        artist: albumArtist || fallbackArtist || 'Unknown Artist',
        cover: albumCover,
        year: albumYear || '2024',
        kind: albumKind,
        collectionType: albumKind,
        genre: 'Music',
        trackCount: tracks.length,
        isOfficial: true,
        explicit: tracks.some((t) => Boolean(t.explicit)),
        palette: derivePalette(albumTitle || fallbackTitle, 'search'),
      },
      tracks,
    };
  } catch {
    return null;
  }
}

function mergeSearchAlbumsEdge(itunes: AlbumResult[], ytm: AlbumResult[]): AlbumResult[] {
  const out: AlbumResult[] = [];
  const seen = new Set<string>();
  for (const alb of [...itunes, ...ytm]) {
    const key = `${canonicalReleaseKey(alb.title)}::${normalizeText(alb.artist)}`;
    if (!key || key.startsWith('::') || seen.has(key)) continue;
    seen.add(key);
    out.push(alb);
  }
  return out;
}

function scoreAlbumRelevanceEdge(
  alb: AlbumResult,
  qNorm: string,
  artists: ArtistResult[],
  songs: TrackItem[],
): number {
  const tNorm = normalizeText(alb.title);
  const aNorm = normalizeText(alb.artist);
  let sc = Math.max(
    nameSimilarity(tNorm, qNorm),
    nameSimilarity(aNorm, qNorm) * 0.9,
    nameSimilarity(`${aNorm} ${tNorm}`, qNorm) * 0.96,
  );
  if (tNorm === qNorm && qNorm) sc += 0.55;
  if (aNorm) {
    const matchesTopSong = songs.slice(0, 6).some((s) => {
      const sa = normalizeText(s.artist);
      return Boolean(sa && (sa === aNorm || sa.includes(aNorm) || aNorm.includes(sa)));
    });
    const matchesTopArtist = artists.slice(0, 4).some((a) => {
      const an = normalizeText(a.name);
      return Boolean(an && (an === aNorm || an.includes(aNorm) || aNorm.includes(an)));
    });
    if (matchesTopSong) sc += 0.45;
    if (matchesTopArtist) sc += 0.3;
  }
  if (alb.kind === 'album') sc += 0.22;
  else if (alb.kind === 'ep') sc += 0.12;
  sc += Math.min(alb.trackCount, 20) * 0.012;
  return sc;
}

function stripChannelNameSuffixesEdge(normName: string): string {
  let s = normName.trim();
  while (true) {
    const next = s.replace(/\s+(officiel|official|music|vevo)$/i, '').trim();
    if (next === s || next.length < 2) break;
    s = next;
  }
  return s;
}

function scoreChannelForQuery(query: string, ch: ArtistResult): number {
  const qTrimmed = query.trim();
  const isHandleQuery = qTrimmed.startsWith('@');
  const qNorm = normalizeText(qTrimmed.replace(/^@+/, ''));
  const nameNorm = normalizeText(ch.name);
  const baseNameNorm = stripChannelNameSuffixesEdge(nameNorm);

  let score = Math.max(nameSimilarity(nameNorm, qNorm), nameSimilarity(baseNameNorm, qNorm));
  if (qNorm.length > 0 && (nameNorm === qNorm || baseNameNorm === qNorm)) {
    score += 0.65;
  }

  const subs = parseSubscriberCount(ch.subscriberLabel);
  const tier = ch.verificationTier ?? ch.channelKind;

  if (ch.channelHandle) {
    const hNorm = normalizeText(ch.channelHandle.replace(/^@+/, ''));
    const qCompact = qNorm.replace(/\s+/g, '');
    if (hNorm && (hNorm === qCompact || hNorm === qNorm)) {
      if (isHandleQuery) {
        score += 2.2;
      } else if (tier !== 'unofficial' || subs >= 10_000) {
        score += 1.25;
      } else {
        score += 0.25;
      }
    } else if (qCompact && hNorm.includes(qCompact)) {
      score += tier !== 'unofficial' || subs >= 10_000 ? 0.45 : 0.1;
    }
  }

  // Persona modifier clash penalty: prevent `DJ Khaled`, `Khaled Home`, `Khaled Fan` from outranking `Khaled`
  const qTokens = new Set(qNorm.split(' ').filter(Boolean));
  const cTokens = nameNorm.split(' ').filter(Boolean);
  const hasForeignModifier = cTokens.some((tok) => !qTokens.has(tok) && PERSONA_MODIFIERS.has(tok));
  if (hasForeignModifier && nameNorm !== qNorm) {
    score -= 0.52;
  }

  const tierBoost =
    tier === 'official_artist' || tier === 'verified_artist'
      ? 1.15
      : tier === 'verified_channel'
        ? ch.isStudioOrLabel
          ? 0.46
          : 0.35
        : tier === 'topic_artist'
          ? 0.42
          : !isHandleQuery && subs < 1000
            ? -0.35
            : 0;
  score += tierBoost;

  if (subs > 0) {
    score += Math.min(0.76, Math.log10(subs + 10) * 0.095);
  }

  return score;
}

function mergeAndDisambiguateChannels(
  query: string,
  ytChannels: ArtistResult[],
  catalogArtists: {name: string; artistId: string; genre: string}[],
): ArtistResult[] {
  const isHandleQuery = query.trim().startsWith('@');
  const qNorm = normalizeText(query.replace(/^@+/, ''));
  const qCompact = qNorm.replace(/\s+/g, '');
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);
  const byChannelId = new Map<string, ArtistResult>();

  for (const ch of ytChannels) {
    if (!ch.channelId || !ch.avatar) continue;
    const nameNorm = normalizeText(ch.name);
    const nameCompact = nameNorm.replace(/\s+/g, '');
    const sim = nameSimilarity(nameNorm, qNorm);
    const handleNorm = ch.channelHandle ? normalizeText(ch.channelHandle.replace(/^@+/, '')) : '';
    const handleHit = Boolean(handleNorm && qCompact && (handleNorm.includes(qCompact) || qCompact.includes(handleNorm)));
    const nameInQuery = Boolean(nameCompact.length >= 3 && qCompact.includes(nameCompact));
    const tokenOverlap = qTokens.some((tok) => containsWord(nameNorm, tok));

    if (isHandleQuery) {
      if (!handleHit && !nameInQuery && sim < 0.45) continue;
    } else if (sim < 0.28 && !handleHit && !tokenOverlap) {
      continue;
    }

    const enriched: ArtistResult = {...ch};
    const tier = enriched.verificationTier ?? enriched.channelKind;
    if (tier === 'official_artist' || tier === 'verified_artist' || tier === 'topic_artist') {
      const exactCatalog = catalogArtists.find((c) => normalizeText(c.name) === nameNorm);
      if (exactCatalog) {
        enriched.genre = exactCatalog.genre;
        enriched.itunesArtistId = exactCatalog.artistId;
      }
    }

    enriched.score = scoreChannelForQuery(query, enriched);

    const existing = byChannelId.get(ch.channelId);
    if (!existing || enriched.score > existing.score) {
      byChannelId.set(ch.channelId, enriched);
    }
  }

  const verifiedArtistNames = new Set<string>();
  for (const ch of byChannelId.values()) {
    if (ch.channelKind === 'verified_artist') {
      verifiedArtistNames.add(normalizeText(ch.name));
    }
  }

  return [...byChannelId.values()]
    .filter(
      (a) =>
        !(
          a.channelKind === 'topic_artist' &&
          !a.subscriberLabel &&
          verifiedArtistNames.has(normalizeText(a.name))
        ),
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
}

function pickBestExactChannel(name: string, channels: ArtistResult[]): ArtistResult | undefined {
  let best: ArtistResult | undefined;
  let bestScore = -1e9;
  for (const ch of channels) {
    const score = scoreChannelForQuery(name, ch);
    if (score > bestScore) {
      bestScore = score;
      best = ch;
    }
  }
  return best;
}

function normalizeSongKey(title: string): string {
  return normalizeText(
    title
      .replace(/\(official\s*(audio|video|music\s*video|lyric\s*video)\)/gi, '')
      .replace(/\[official\s*(audio|video|music\s*video)\]/gi, '')
      .replace(/\(audio\)/gi, ''),
  );
}

function strictTrackBelongsToChannel(
  track: TrackItem,
  targetChannelId: string | undefined,
  normArtist: string,
  allowTopicSupplement: boolean,
): boolean {
  if (targetChannelId && track.channelId) {
    if (track.channelId === targetChannelId) {
      return true;
    }
    if (!allowTopicSupplement) {
      return false;
    }
    const trackArtistNorm = normalizeText(track.artist);
    if (track.sourceKind === 'art_track' && trackArtistNorm === normArtist) {
      return true;
    }
    const compact = normArtist.replace(/\s+/g, '');
    if (compact && trackArtistNorm === `${compact}vevo`) {
      return true;
    }
    return false;
  }

  if (targetChannelId) {
    return false;
  }

  return normalizeText(track.artist) === normArtist;
}

function strictChannelTrackScore(
  track: TrackItem,
  targetChannelId: string | undefined,
  normArtist: string,
): number {
  let score = 0;
  if (targetChannelId && track.channelId === targetChannelId) score += 2.0;
  if (normalizeText(track.artist) === normArtist) score += 0.65;
  if (track.isOfficial) score += 0.3;
  if (track.sourceKind === 'art_track') score += 0.25;
  return score;
}

function annotateTracksWithChannels(tracks: TrackItem[], artists: ArtistResult[]): void {
  const byId = new Map<string, ArtistResult>();
  for (const a of artists) {
    if (a.channelId) byId.set(a.channelId, a);
  }
  for (const t of tracks) {
    if (!t.channelId) continue;
    const ch = byId.get(t.channelId);
    if (!ch) continue;
    t.channelVerified = ch.verified;
    t.channelKind = ch.channelKind;
    if (ch.verified) {
      t.isOfficial = true;
      if (ch.channelKind === 'topic_artist') {
        t.sourceKind = 'art_track';
      } else if (t.sourceKind === 'unofficial_upload') {
        t.sourceKind = 'official_video';
      }
    }
  }
}

function scoreTrackRelevance(track: TrackItem, qNorm: string, artists: ArtistResult[]): number {
  const titleSim = nameSimilarity(normalizeText(track.title), qNorm);
  const artistNorm = normalizeText(track.artist);
  const artistSim = nameSimilarity(artistNorm, qNorm);
  let score = Math.max(titleSim, artistSim * 0.92);
  if (artistNorm === qNorm && qNorm.length > 0) score += 0.45;
  if (track.isOfficial) score += 0.25;
  if (track.artworkSource === 'studio') score += 0.22;
  if (track.sourceKind === 'art_track') score += 0.18;
  if (track.channelId) {
    const idx = artists.findIndex((a) => a.channelId === track.channelId);
    if (idx === 0 && artists[0].verified) score += 0.55;
    else if (idx > 0 && artists[idx].verified) score += 0.3;
  }
  return score;
}

function computeTopResult(
  query: string,
  artists: ArtistResult[],
  albums: AlbumResult[],
  songs: TrackItem[],
): TopResultItem | null {
  const qNorm = normalizeText(query.replace(/^@+/, ''));
  const bestArtist = artists[0];
  const handleHit = bestArtist?.channelHandle
    ? normalizeText(bestArtist.channelHandle.replace(/^@+/, '')) === qNorm.replace(/\s+/g, '')
    : false;
  if (
    bestArtist &&
    (bestArtist.verified || bestArtist.channelKind === 'verified_artist') &&
    (handleHit || nameSimilarity(normalizeText(bestArtist.name), qNorm) >= 0.65)
  ) {
    return {
      kind: 'artist',
      id: bestArtist.id,
      title: bestArtist.name,
      subtitle: bestArtist.subtitle,
      image: bestArtist.avatar,
      verified: bestArtist.verified,
      verificationTier: bestArtist.verificationTier,
      channelTypeLabel: bestArtist.channelTypeLabel,
      isSquareArt: true,
      artist: bestArtist,
    };
  }
  const bestAlbumTop = albums[0];
  if (
    bestAlbumTop &&
    bestAlbumTop.kind !== 'single' &&
    (nameSimilarity(normalizeText(bestAlbumTop.title), qNorm) >= 0.88 ||
      nameSimilarity(normalizeText(`${bestAlbumTop.artist} ${bestAlbumTop.title}`), qNorm) >= 0.85)
  ) {
    return {
      kind: 'album',
      id: bestAlbumTop.id,
      title: bestAlbumTop.title,
      subtitle: `${bestAlbumTop.kind === 'ep' ? 'EP' : 'Album'} · ${bestAlbumTop.artist}`,
      image: bestAlbumTop.cover,
      verified: bestAlbumTop.isOfficial,
      isSquareArt: true,
      album: bestAlbumTop,
    };
  }
  const bestSong = songs[0];
  if (bestSong) {
    return {
      kind: 'song',
      id: bestSong.videoId,
      title: bestSong.title,
      subtitle: `Song · ${bestSong.artist}`,
      image: bestSong.thumbnail,
      verified: bestSong.isOfficial,
      isSquareArt: bestSong.isSquareArt,
      track: bestSong,
    };
  }
  const bestAlbum = albums[0];
  if (bestAlbum) {
    return {
      kind: 'album',
      id: bestAlbum.id,
      title: bestAlbum.title,
      subtitle: `Album · ${bestAlbum.artist}`,
      image: bestAlbum.cover,
      verified: bestAlbum.isOfficial,
      isSquareArt: true,
      album: bestAlbum,
    };
  }
  return null;
}

// ─── Structured Search / Suggest / Artist / Album Caches + Request Coalescing ───
const CACHE_TTL_MS = 10 * 60 * 1000;
const SUGGEST_CACHE_TTL_MS = 15 * 60 * 1000;
const structuredCache = new Map<string, {ts: number; data: StructuredSearchResponse}>();
const suggestCache = new Map<string, {ts: number; data: SearchSuggestResponse}>();
const artistCache = new Map<string, {ts: number; data: ArtistProfileResponse}>();
const albumCache = new Map<string, {ts: number; data: AlbumDetailResponse}>();
const playlistCache = new Map<string, {ts: number; data: PlaylistDetailResponse}>();
const inFlightStructured = new SafeInFlightMap<StructuredSearchResponse>();
const inFlightSuggest = new SafeInFlightMap<SearchSuggestResponse>();
const inFlightArtist = new SafeInFlightMap<ArtistProfileResponse>();
const inFlightAlbum = new SafeInFlightMap<AlbumDetailResponse>();
const inFlightPlaylist = new SafeInFlightMap<PlaylistDetailResponse>();

interface DeezerSuggestArtist {
  id?: number;
  name?: string;
  picture_big?: string;
  picture_medium?: string;
  nb_fan?: number;
}

interface ItunesSuggestItem {
  wrapperType?: string;
  kind?: string;
  trackId?: number;
  collectionId?: number;
  artistName?: string;
  trackName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  trackExplicitness?: string;
  collectionExplicitness?: string;
  trackTimeMillis?: number;
  releaseDate?: string;
}

async function fetchDeezerArtistsForSearch(query: string, limit = 6): Promise<ArtistResult[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1650);
    const resp = await fetch(
      `https://api.deezer.com/search/artist?q=${encodeURIComponent(query)}&limit=${limit}`,
      {signal: ac.signal, headers: {Accept: 'application/json'}},
    );
    clearTimeout(t);
    if (!resp.ok) return [];
    const json = (await resp.json()) as {data?: DeezerSuggestArtist[]};
    const out: ArtistResult[] = [];
    for (const a of json.data ?? []) {
      const name = (a.name ?? '').trim();
      const pic = a.picture_big || a.picture_medium || '';
      if (!name || !pic) continue;
      const fans = Number(a.nb_fan ?? 0);
      const fanLabel =
        fans >= 1_000_000
          ? `${(fans / 1_000_000).toFixed(1)}M fans`
          : fans >= 1_000
            ? `${Math.round(fans / 1_000)}K fans`
            : undefined;
      out.push({
        id: `dz-art-${a.id ?? slugify(name)}`,
        name,
        avatar: pic,
        verified: fans >= 25_000,
        channelKind: 'verified_artist',
        verificationTier: fans >= 25_000 ? 'official_artist' : 'verified_channel',
        channelTypeLabel: 'Artist',
        genre: 'Music',
        subscriberLabel: fanLabel,
        subtitle: fanLabel ? `Artist · ${fanLabel}` : 'Artist',
        score: Math.log10(fans + 10) * 0.14,
        palette: derivePalette(name, 'search'),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchYoutubeShortsForSearch(query: string): Promise<TrackItem[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const resp = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': STREAM_BROWSER_UA,
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250101.00.00',
            hl: 'en',
            gl: 'US',
          },
        },
        query: `${query.trim()} music shorts`,
      }),
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const root = (await resp.json()) as Record<string, unknown>;

    const out: TrackItem[] = [];
    const seen = new Set<string>();
    const stack: unknown[] = [root];

    while (stack.length > 0 && out.length < 10) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
        continue;
      }

      const obj = node as Record<string, unknown>;

      // 1. Modern 2025/2026 YouTube Shorts (`shortsLockupViewModel`)
      const lockup = obj['shortsLockupViewModel'] as Record<string, unknown> | undefined;
      if (lockup && typeof lockup === 'object') {
        const onTap = lockup['onTap'] as Record<string, unknown> | undefined;
        const cmd = onTap?.['innertubeCommand'] as Record<string, unknown> | undefined;
        const rwe = cmd?.['reelWatchEndpoint'] as Record<string, unknown> | undefined;
        const videoId = typeof rwe?.['videoId'] === 'string' ? rwe['videoId'] : '';
        if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
          seen.add(videoId);
          const om = lockup['overlayMetadata'] as Record<string, unknown> | undefined;
          const primaryText = om?.['primaryText'] as Record<string, unknown> | undefined;
          const secondaryText = om?.['secondaryText'] as Record<string, unknown> | undefined;
          const title =
            (typeof primaryText?.['content'] === 'string' ? primaryText['content'].trim() : '') ||
            `${query.trim()} Short`;
          const viewsOrSub =
            (typeof secondaryText?.['content'] === 'string'
              ? secondaryText['content'].trim()
              : '') || 'YouTube Short';

          const tvm = lockup['thumbnailViewModel'] as Record<string, unknown> | undefined;
          const tvmImg = tvm?.['image'] as Record<string, unknown> | undefined;
          const tvmSources = tvmImg?.['sources'] as {url?: string}[] | undefined;
          const rweThumb = rwe?.['thumbnail'] as Record<string, unknown> | undefined;
          const rweThumbs = rweThumb?.['thumbnails'] as {url?: string}[] | undefined;
          const thumb =
            tvmSources?.[0]?.url ||
            rweThumbs?.[0]?.url ||
            `https://i.ytimg.com/vi/${videoId}/frame0.jpg`;

          out.push({
            id: `short-${videoId}`,
            videoId,
            title,
            artist: viewsOrSub,
            album: 'YouTube Shorts',
            thumbnail: thumb,
            durationSec: 45,
            durationLabel: 'Short',
            category: 'short',
            isOfficial: false,
            artworkSource: 'hd_video',
            isSquareArt: false,
            sourceKind: 'official_video',
            palette: derivePalette(title, 'video'),
          });
        }
        continue;
      }

      // 2. Classic `reelItemRenderer` fallback
      const reel = obj['reelItemRenderer'] as Record<string, unknown> | undefined;
      if (reel && typeof reel === 'object') {
        const videoId = typeof reel['videoId'] === 'string' ? reel['videoId'] : '';
        if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
          seen.add(videoId);
          const hl = reel['headline'] as Record<string, unknown> | undefined;
          const vc = reel['viewCountText'] as Record<string, unknown> | undefined;
          const title =
            (typeof hl?.['simpleText'] === 'string' ? hl['simpleText'].trim() : '') ||
            `${query.trim()} Short`;
          const views =
            (typeof vc?.['simpleText'] === 'string' ? vc['simpleText'].trim() : '') ||
            'YouTube Short';
          const thumbObj = reel['thumbnail'] as Record<string, unknown> | undefined;
          const thumbs = thumbObj?.['thumbnails'] as {url?: string}[] | undefined;
          const thumb = thumbs?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/frame0.jpg`;

          out.push({
            id: `short-${videoId}`,
            videoId,
            title,
            artist: views,
            album: 'YouTube Shorts',
            thumbnail: thumb,
            durationSec: 45,
            durationLabel: 'Short',
            category: 'short',
            isOfficial: false,
            artworkSource: 'hd_video',
            isSquareArt: false,
            sourceKind: 'official_video',
            palette: derivePalette(title, 'video'),
          });
        }
        continue;
      }

      const vals = Object.values(obj);
      for (let i = vals.length - 1; i >= 0; i--) {
        const v = vals[i];
        if (v && typeof v === 'object') stack.push(v);
      }
    }

    return out;
  } catch {
    return [];
  }
}

function buildTopResultsGrid(
  query: string,
  artists: ArtistResult[],
  albums: AlbumResult[],
  songs: TrackItem[],
): TopResultItem[] {
  const out: TopResultItem[] = [];
  const usedKeys = new Set<string>();

  const primary = computeTopResult(query, artists, albums, songs);
  if (primary) {
    out.push(primary);
    usedKeys.add(`${primary.kind}:${primary.id}`);
  }

  // Ensure top matching artist is in slot 1 or 2
  const firstArtist = artists[0];
  if (firstArtist && !usedKeys.has(`artist:${firstArtist.id}`)) {
    usedKeys.add(`artist:${firstArtist.id}`);
    out.push({
      kind: 'artist',
      id: firstArtist.id,
      title: firstArtist.name,
      subtitle: 'Artist',
      image: firstArtist.avatar,
      verified: firstArtist.verified,
      verificationTier: firstArtist.verificationTier,
      channelTypeLabel: firstArtist.channelTypeLabel,
      isSquareArt: true,
      artist: firstArtist,
    });
  }

  // Add top 3 distinct songs
  const seenSongTitles = new Set<string>();
  let songAdded = 0;
  for (const s of songs) {
    if (songAdded >= 3 || out.length >= 5) break;
    const tKey = normalizeText(s.title);
    if (usedKeys.has(`song:${s.videoId}`) || seenSongTitles.has(tKey)) continue;
    seenSongTitles.add(tKey);
    usedKeys.add(`song:${s.videoId}`);
    out.push({
      kind: 'song',
      id: s.videoId,
      title: s.title,
      subtitle: `Song · ${s.artist}`,
      image: s.thumbnail,
      verified: s.isOfficial,
      isSquareArt: s.isSquareArt ?? false,
      track: s,
    });
    songAdded++;
  }

  // Add top album card (just like Apple Music's 6-card Top Results mix)
  const firstAlbum = albums[0];
  if (firstAlbum && out.length < 6 && !usedKeys.has(`album:${firstAlbum.id}`)) {
    usedKeys.add(`album:${firstAlbum.id}`);
    out.push({
      kind: 'album',
      id: firstAlbum.id,
      title: firstAlbum.title,
      subtitle: `Album · ${firstAlbum.artist}`,
      image: firstAlbum.cover,
      verified: firstAlbum.isOfficial,
      isSquareArt: true,
      album: firstAlbum,
    });
  }

  // Fill up to 6 cards with next top song or artist
  for (const s of songs) {
    if (out.length >= 6) break;
    const tKey = normalizeText(s.title);
    if (usedKeys.has(`song:${s.videoId}`) || seenSongTitles.has(tKey)) continue;
    seenSongTitles.add(tKey);
    usedKeys.add(`song:${s.videoId}`);
    out.push({
      kind: 'song',
      id: s.videoId,
      title: s.title,
      subtitle: `Song · ${s.artist}`,
      image: s.thumbnail,
      verified: s.isOfficial,
      isSquareArt: s.isSquareArt ?? false,
      track: s,
    });
  }

  return out.slice(0, 6);
}

/**
 * Ultra-fast Apple Music–style live autocomplete (`/api/music/suggest`):
 * Runs YouTube autocomplete + Deezer portrait artists + iTunes songs/albums in parallel (~250–600ms, 0ms cached).
 */
async function suggestSearchSmart(rawQuery: string): Promise<SearchSuggestResponse> {
  const started = Date.now();
  const query = rawQuery.trim();
  const key = query.toLowerCase();

  if (query.length < 1) {
    return {
      engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.3' : 'a7-engine-compat/2.3',
      query: '',
      cached: true,
      latencyMs: 0,
      queries: [],
      items: [],
    };
  }

  const cached = suggestCache.get(key);
  if (cached && Date.now() - cached.ts < SUGGEST_CACHE_TTL_MS) {
    return {...cached.data, cached: true, latencyMs: Date.now() - started};
  }

  let pending = inFlightSuggest.get(key);
  if (!pending) {
    pending = (async (): Promise<SearchSuggestResponse> => {
      const qClean = query.replace(/^@+/, '');

      const fetchYtQueries = async (): Promise<string[]> => {
        try {
          const ac = new AbortController();
          const t = setTimeout(() => ac.abort(), 1450);
          const resp = await fetch(
            `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(qClean)}`,
            {signal: ac.signal, headers: {Accept: 'application/json'}},
          );
          clearTimeout(t);
          if (!resp.ok) return [];
          const json = (await resp.json()) as unknown[];
          const list = Array.isArray(json?.[1]) ? (json[1] as string[]) : [];
          return list
            .map((s) => String(s).trim())
            .filter((s) => s.length >= 2)
            .slice(0, 5);
        } catch {
          return [];
        }
      };

      const fetchItunesSuggest = async (): Promise<SearchSuggestEntity[]> => {
        try {
          const ac = new AbortController();
          const t = setTimeout(() => ac.abort(), 1650);
          const resp = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(qClean)}&media=music&entity=song,album&limit=8`,
            {signal: ac.signal, headers: {Accept: 'application/json'}},
          );
          clearTimeout(t);
          if (!resp.ok) return [];
          const json = (await resp.json()) as {results?: ItunesSuggestItem[]};
          const out: SearchSuggestEntity[] = [];
          const seen = new Set<string>();

          for (const item of json.results ?? []) {
            const artist = (item.artistName ?? '').trim();
            const cover = (item.artworkUrl100 ?? '').replace(/\/\d+x\d+bb\./i, '/300x300bb.');
            if (!artist || !cover) continue;

            if (item.wrapperType === 'track' && item.trackName) {
              const title = item.trackName.trim();
              const dk = `song:${normalizeText(artist)}::${normalizeText(title)}`;
              if (seen.has(dk)) continue;
              seen.add(dk);
              const tid = String(item.trackId ?? slugify(title));
              const durSec = item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 0;
              const explicit = (item.trackExplicitness ?? '').toLowerCase() === 'explicit';
              const album = item.collectionName?.trim() || '';
              const track: TrackItem = {
                id: `apple-${tid}`,
                videoId: `resolve:apple-${tid}`,
                title,
                artist,
                album,
                releaseYear: (item.releaseDate ?? '').slice(0, 4) || undefined,
                thumbnail: cover.replace('/300x300bb.', '/600x600bb.'),
                durationSec: durSec,
                durationLabel: durSec > 0 ? formatDuration(durSec) : '',
                category: 'search',
                isOfficial: true,
                explicit,
                artworkSource: 'studio',
                isSquareArt: true,
                sourceKind: 'art_track',
                palette: derivePalette(tid, 'search'),
              };
              out.push({
                kind: 'song',
                id: track.id,
                title,
                subtitle: `Song · ${artist}`,
                image: cover,
                artist,
                album,
                explicit,
                track,
              });
            } else if (item.wrapperType === 'collection' && item.collectionName) {
              const title = item.collectionName.trim();
              const dk = `album:${normalizeText(artist)}::${normalizeText(title)}`;
              if (seen.has(dk)) continue;
              seen.add(dk);
              const cid = String(item.collectionId ?? '');
              out.push({
                kind: 'album',
                id: `apple-alb-${cid || slugify(title)}`,
                title,
                subtitle: `Album · ${artist}`,
                image: cover,
                artist,
                collectionId: cid || undefined,
                explicit: (item.collectionExplicitness ?? '').toLowerCase() === 'explicit',
              });
            }
          }
          return out;
        } catch {
          return [];
        }
      };

      const [ytQueries, dzArtists, itunesEntities] = await Promise.all([
        fetchYtQueries(),
        fetchDeezerArtistsForSearch(qClean, 4),
        fetchItunesSuggest(),
      ]);

      // Build clean text predictions (ensuring exact query + music-relevant completions)
      const queries: string[] = [];
      const seenQ = new Set<string>();
      const pushQ = (s: string) => {
        const clean = s.trim();
        const k = clean.toLowerCase();
        if (!clean || seenQ.has(k) || queries.length >= 4) return;
        seenQ.add(k);
        queries.push(clean);
      };
      if (dzArtists[0] && dzArtists[0].name.toLowerCase() !== key) {
        pushQ(dzArtists[0].name.toLowerCase());
      }
      pushQ(qClean);
      for (const q of ytQueries) pushQ(q);

      // Interleave Artists, Songs, and Albums in Apple Music's signature dropdown order
      const artistItems: SearchSuggestEntity[] = dzArtists.slice(0, 3).map((a) => ({
        kind: 'artist',
        id: a.id,
        title: a.name,
        subtitle: 'Artist',
        image: a.avatar,
        artist: a.name,
      }));
      const songsOnly = itunesEntities.filter((e) => e.kind === 'song');
      const albumsOnly = itunesEntities.filter((e) => e.kind === 'album');

      const items: SearchSuggestEntity[] = [];
      if (artistItems[0]) items.push(artistItems[0]);
      items.push(...songsOnly.slice(0, 2));
      if (artistItems[1]) items.push(artistItems[1]);
      items.push(...songsOnly.slice(2, 4));
      if (albumsOnly[0]) items.push(albumsOnly[0]);
      if (artistItems[2]) items.push(artistItems[2]);
      items.push(...songsOnly.slice(4, 6));

      const res: SearchSuggestResponse = {
        engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.3' : 'a7-engine-compat/2.3',
        query,
        cached: false,
        latencyMs: Date.now() - started,
        queries,
        items: items.slice(0, 8),
      };

      setBounded(suggestCache, key, res, 500);
      return res;
    })().finally(() => {
      inFlightSuggest.delete(key);
    });
    inFlightSuggest.set(key, pending);
  }

  return pending;
}

async function searchStructuredSmart(rawQuery: string): Promise<StructuredSearchResponse> {
  const started = Date.now();
  const query = rawQuery.trim();
  const key = query.toLowerCase();

  const cached = structuredCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return {...cached.data, cached: true, latencyMs: Date.now() - started};
  }

  let pending = inFlightStructured.get(key);
  if (!pending) {
    pending = (async () => {
      const qClean = query.replace(/^@+/, '');
      const [yt, ytChannels, ytPlaylists, catArtists, catAlbums, ytmAlbums, dzArtists, ytShorts] =
        await Promise.all([
          fetchYoutubeEntities(query),
          fetchYoutubeChannels(query),
          fetchYoutubePlaylists(query),
          fetchCatalogArtists(qClean),
          fetchCatalogAlbums(qClean),
          fetchYoutubeMusicAlbums(qClean, 16),
          fetchDeezerArtistsForSearch(qClean, 8),
          fetchYoutubeShortsForSearch(qClean),
        ]);

      await enrichTracksWithCovers(yt.songs, 850);

      const ytMergedArtists = mergeAndDisambiguateChannels(
        query,
        [...yt.artists, ...ytChannels],
        catArtists,
      );

      // Merge crisp Deezer portrait artists alongside YouTube channels so the Artists rail is always rich
      const artists: ArtistResult[] = [...ytMergedArtists];
      const seenArtistNorms = new Set(artists.map((a) => normalizeText(a.name)));
      for (const da of dzArtists) {
        const an = normalizeText(da.name);
        if (!an || seenArtistNorms.has(an)) continue;
        seenArtistNorms.add(an);
        artists.push(da);
        if (artists.length >= 12) break;
      }

      annotateTracksWithChannels(yt.songs, artists);
      annotateTracksWithChannels(yt.videos, artists);

      const qNorm = normalizeText(qClean);
      yt.songs.sort(
        (a, b) => scoreTrackRelevance(b, qNorm, artists) - scoreTrackRelevance(a, qNorm, artists),
      );

      const albums = mergeSearchAlbumsEdge(catAlbums, ytmAlbums)
        .sort(
          (a, b) =>
            scoreAlbumRelevanceEdge(b, qNorm, artists, yt.songs) -
            scoreAlbumRelevanceEdge(a, qNorm, artists, yt.songs),
        )
        .slice(0, 20);

      const mergedPlaylists: PlaylistResult[] = [];
      const seenPlIds = new Set<string>();
      for (const pl of [...yt.playlists, ...ytPlaylists]) {
        if (seenPlIds.has(pl.id)) continue;
        seenPlIds.add(pl.id);
        mergedPlaylists.push(pl);
        if (mergedPlaylists.length >= 10) break;
      }

      await enrichTracksWithCovers(yt.videos, 450);

      const topResults = buildTopResultsGrid(query, artists, albums, yt.songs);

      const res: StructuredSearchResponse = {
        engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.3' : 'a7-engine-compat/2.3',
        query,
        cached: false,
        latencyMs: Date.now() - started,
        topResult: topResults[0] ?? computeTopResult(query, artists, albums, yt.songs),
        topResults,
        artists,
        albums,
        playlists: mergedPlaylists,
        songs: yt.songs,
        videos: yt.videos,
        shorts: ytShorts,
      };
      setBounded(structuredCache, key, res, 400);
      return res;
    })().finally(() => {
      inFlightStructured.delete(key);
    });
    inFlightStructured.set(key, pending);
  }

  return pending;
}

async function getArtistProfileSmart(
  rawName: string,
  requestedChannelId?: string,
): Promise<ArtistProfileResponse> {
  const name = rawName.trim();
  const reqCid = requestedChannelId?.trim() || undefined;
  const key = `${name.toLowerCase()}::${(reqCid ?? '').toLowerCase()}`;
  const cached = artistCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return {...cached.data, cached: true};
  }

  let pending = inFlightArtist.get(key);
  if (!pending) {
    pending = (async () => {
      // 1. Resolve exact real YouTube channel identity first (handles homonyms + subscriber rank)
      const discoveredChannels = await fetchYoutubeChannels(name);
      const matchedChannel = reqCid
        ? discoveredChannels.find((c) => c.channelId === reqCid)
        : pickBestExactChannel(name, discoveredChannels);

      const resolvedChannelId = reqCid || matchedChannel?.channelId;
      const resolvedName = matchedChannel?.name || name;

      const rankedHomonyms = mergeAndDisambiguateChannels(resolvedName, discoveredChannels, []);
      const topHomonymCid = rankedHomonyms.find(
        (c) =>
          normalizeText(c.name) === normalizeText(resolvedName) &&
          c.verificationTier === 'official_artist',
      )?.channelId;

      const handleHint = matchedChannel?.channelHandle ?? '';
      const searchSeed = handleHint
        ? `${resolvedName} ${handleHint}`
        : `${resolvedName} official audio`;

      // 2. Deep multi-tab YouTube Channel Browse + Official Audio + Featured Collaborations in parallel!
      const [browse, ytSongs, ytFeatRes] = await Promise.all([
        resolvedChannelId ? browseYoutubeChannel(resolvedChannelId) : Promise.resolve(null),
        fetchYoutubeEntities(searchSeed),
        fetchYoutubeEntities(`${resolvedName} feat official music video`),
      ]);

      const finalName = browse?.name || resolvedName;
      const normArtist = normalizeText(finalName);

      const handle = browse?.handle || matchedChannel?.channelHandle;
      const subscriberLabel = browse?.subscribers || matchedChannel?.subscriberLabel;
      const bio = browse?.bio;
      const isOfficialArtist =
        browse?.isOfficialArtist || matchedChannel?.channelKind === 'verified_artist';
      const verified = Boolean(isOfficialArtist || browse?.verified || matchedChannel?.verified);

      const classification = classifyYoutubeChannel(
        finalName,
        handle,
        bio,
        Boolean(isOfficialArtist),
        verified,
      );

      const isOfficialArtistTier =
        classification.verificationTier === 'official_artist' ||
        classification.verificationTier === 'topic_artist';

      // Prevent homonym channels from pulling the primary artist's `- Topic` tracks or studio discography
      const isNotSecondaryHomonym =
        !resolvedChannelId || !topHomonymCid || resolvedChannelId === topHomonymCid;
      const isPrimaryArtistForName =
        isNotSecondaryHomonym &&
        !classification.isStudioOrLabel &&
        (isOfficialArtistTier || classification.verified || !resolvedChannelId);
      const allowTopicSupplement = isOfficialArtistTier && isNotSecondaryHomonym;

      // 3. Strictly filter songs belonging ONLY to this exact channel + Topic art tracks (zero cross-channel contamination)
      const combinedSongs = [...(browse?.tracks ?? []), ...ytSongs.songs];
      const seenSongKeys = new Set<string>();
      const topSongs = combinedSongs
        .filter((t) =>
          strictTrackBelongsToChannel(t, resolvedChannelId, normArtist, allowTopicSupplement),
        )
        .filter((t) => {
          const sk = normalizeSongKey(t.title);
          if (!sk || seenSongKeys.has(sk)) return false;
          seenSongKeys.add(sk);
          return true;
        })
        .sort(
          (a, b) =>
            strictChannelTrackScore(b, resolvedChannelId, normArtist) -
            strictChannelTrackScore(a, resolvedChannelId, normArtist),
        )
        .slice(0, 30)
        .map((t) => ({
          ...t,
          channelVerified:
            t.channelId === resolvedChannelId
              ? classification.verified
              : t.sourceKind === 'art_track'
                ? true
                : t.channelVerified,
          channelKind:
            t.channelId === resolvedChannelId
              ? classification.channelKind
              : t.sourceKind === 'art_track'
                ? 'topic_artist'
                : t.channelKind,
        }));

      // 4. Filter Music Videos: own-channel official videos first, plus verified guest featured Music Videos
      const videoPool = [...(browse?.videos ?? []), ...ytSongs.videos, ...ytSongs.songs];
      const seenVids = new Set<string>();
      const ownVideos = videoPool.filter((v) => {
        if (seenVids.has(v.videoId)) return false;
        const ok = strictTrackBelongsToChannel(v, resolvedChannelId, normArtist, false);
        if (ok) seenVids.add(v.videoId);
        return ok;
      });

      const featVideos = allowTopicSupplement
        ? [...ytFeatRes.videos, ...ytFeatRes.songs.filter((s) => s.category === 'video')].filter(
            (v) => {
              if (seenVids.has(v.videoId)) return false;
              const isCredited =
                v.isOfficial &&
                hasExactArtistCredit(v.title, finalName) &&
                /(feat\.|ft\.|featuring|\bx\b|\bwith\b|&)/i.test(v.title) &&
                !isCatalogKnockoff(v.title);
              if (isCredited) seenVids.add(v.videoId);
              return isCredited;
            },
          )
        : [];

      const musicVideos = [...ownVideos, ...featVideos]
        .slice(0, 12)
        .map((v) => ({
          ...v,
          channelVerified:
            v.channelId === resolvedChannelId ? classification.verified : v.channelVerified,
          channelKind:
            v.channelId === resolvedChannelId ? classification.channelKind : v.channelKind,
        }));

      // 5. Fetch studio discography (iTunes + YouTube Music supplement), `Appears On`, AND HD covers concurrently!
      const [discography, ytmArtistAlbums, appearsOn] = await Promise.all([
        isPrimaryArtistForName
          ? fetchExactArtistDiscography(finalName, name)
          : Promise.resolve({itunesArtistId: undefined, genre: undefined, releases: [] as AlbumResult[]}),
        isPrimaryArtistForName
          ? fetchYoutubeMusicAlbums(finalName, 18)
          : Promise.resolve<AlbumResult[]>([]),
        isPrimaryArtistForName
          ? fetchArtistAppearsOn(finalName, undefined, name)
          : Promise.resolve<AlbumResult[]>([]),
        enrichTracksWithCovers(topSongs.slice(0, 12), 1200),
        enrichTracksWithCovers(musicVideos.slice(0, 8), 850),
      ]);

      const artistAliases = buildArtistCatalogSearchAliases(finalName, name);
      const mergedReleases = dedupeArtistReleases([
        ...discography.releases,
        ...ytmArtistAlbums.filter((a) =>
          artistAliases.some(
            (alias) =>
              normalizeText(a.artist) === normalizeText(alias) ||
              normalizeText(a.artist).replace(/^cheb\s+/, '') === normalizeText(alias),
          ),
        ),
      ]);

      const latestRelease = mergedReleases[0] ?? null;
      const isLiveRelease = (r: AlbumResult) =>
        /\b(live|en concert|olympia|bercy|unplugged|hafla|mtv live)\b/i.test(r.title);
      const allAlbums = mergedReleases.filter((r) => r.kind === 'album');
      const liveAlbums = allAlbums.filter(isLiveRelease);
      const studioAlbums = allAlbums.filter((r) => !isLiveRelease(r));
      const albums = studioAlbums.length > 0 ? studioAlbums : allAlbums;
      const singles = mergedReleases.filter((r) => r.kind !== 'album');
      const essentialAlbums = albums.slice(0, 4);

      // Deduplicate appearsOn against artist's own solo discography
      const ownCanonTitles = new Set(mergedReleases.map((r) => canonicalReleaseKey(r.title)));
      const cleanAppearsOn = appearsOn.filter(
        (rel) => !ownCanonTitles.has(canonicalReleaseKey(rel.title)),
      );

      // 6. Channel-owned playlists strictly from channel browse + Apple-style Artist Essentials playlist
      const realAvatar = browse?.avatar || matchedChannel?.avatar || '';
      const bannerCover = browse?.banner || realAvatar;
      const playlists: PlaylistResult[] = [...(browse?.playlists ?? [])];
      const hasEssentials = playlists.some((p) => p.title.toLowerCase().includes('essential'));
      if (!hasEssentials && topSongs.length >= 6 && (realAvatar || essentialAlbums[0]?.cover)) {
        playlists.unshift({
          id: `essentials-${slugify(finalName)}`,
          title: `${finalName} Essentials`,
          curator: 'A7 Music Essentials',
          cover: realAvatar || essentialAlbums[0]?.cover || '',
          trackCount: topSongs.length,
          query: `${finalName} greatest hits official audio`,
          palette: derivePalette(finalName, 'search'),
        });
      }

      const primary: ArtistResult = {
        id: resolvedChannelId ? `yt-${resolvedChannelId}` : `artist-${slugify(finalName)}`,
        name: finalName,
        channelId: resolvedChannelId,
        channelName: finalName,
        channelHandle: handle,
        itunesArtistId: discography.itunesArtistId,
        avatar: realAvatar,
        verified: classification.verified,
        channelKind: classification.channelKind,
        verificationTier: classification.verificationTier,
        isStudioOrLabel: classification.isStudioOrLabel,
        channelTypeLabel: classification.channelTypeLabel,
        genre:
          discography.genre || (classification.isStudioOrLabel ? 'Studio / Label' : 'Music'),
        subtitle: buildChannelSubtitle(
          handle,
          subscriberLabel,
          classification.channelTypeLabel,
        ),
        subscriberLabel,
        bio,
        score: 1.0,
        palette: derivePalette(finalName, 'search'),
      };

      const res: ArtistProfileResponse = {
        engine: 'a7-engine-compat/2.4',
        artist: primary,
        bannerCover,
        latestRelease,
        topSongs,
        essentialAlbums,
        albums,
        singles,
        liveAlbums,
        appearsOn: cleanAppearsOn,
        musicVideos,
        playlists,
        cached: false,
      };
      setBounded(artistCache, key, res, 300);
      return res;
    })().finally(() => {
      inFlightArtist.delete(key);
    });
    inFlightArtist.set(key, pending);
  }
  return pending;
}

async function getAlbumDetailSmart(
  rawTitle: string,
  rawArtist: string,
  collectionId?: string,
): Promise<AlbumDetailResponse> {
  const title = rawTitle.trim();
  const artist = rawArtist.trim();
  const key = `${title.toLowerCase()}::${artist.toLowerCase()}::${collectionId ?? ''}`;
  const cached = albumCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return {...cached.data, cached: true};
  }

  let pending = inFlightAlbum.get(key);
  if (!pending) {
    pending = (async () => {
      const artistDiscogPromise = artist
        ? fetchExactArtistDiscography(artist)
        : Promise.resolve({releases: [] as AlbumResult[]});

      let resolvedCid = collectionId?.trim() || undefined;

      // Fast-path: Native YouTube Music MPREb_ album browse
      if (resolvedCid && resolvedCid.startsWith('MPREb_')) {
        const [ytmRes, artistDiscog] = await Promise.all([
          browseYoutubeMusicAlbum(resolvedCid, title, artist),
          artistDiscogPromise,
        ]);
        if (ytmRes && ytmRes.tracks.length > 0) {
          const currentCanon = canonicalReleaseKey(ytmRes.album.title);
          const moreByArtist = dedupeArtistReleases(artistDiscog.releases)
            .filter(
              (a) =>
                a.collectionId !== resolvedCid &&
                canonicalReleaseKey(a.title) !== currentCanon,
            )
            .slice(0, 10);
          const totalSec = ytmRes.tracks.reduce((acc, t) => acc + t.durationSec, 0);
          const res: AlbumDetailResponse = {
            engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.4' : 'a7-engine-compat/2.4',
            album: ytmRes.album,
            totalDurationLabel: formatFullDurationLabel(totalSec),
            tracks: ytmRes.tracks,
            musicVideos: [],
            moreByArtist,
            cached: false,
          };
          setBounded(albumCache, key, res, 300);
          return res;
        }
      }
      let resolvedArtistDiscog: {
        itunesArtistId?: string;
        genre?: string;
        releases: AlbumResult[];
      } | null = null;

      if (!resolvedCid && title) {
        const normT = normalizeText(title);
        const canonT = canonicalReleaseKey(title);
        const normArt = normalizeText(artist);

        // 1. Resolve directly from the exact verified artist's official discography first
        resolvedArtistDiscog = await artistDiscogPromise;
        let bestDiscogScore = 0;
        for (const rel of resolvedArtistDiscog.releases) {
          if (!rel.collectionId) continue;
          const relNorm = normalizeText(rel.title);
          const sim = nameSimilarity(relNorm, normT);
          const canonMatch = canonT && canonicalReleaseKey(rel.title) === canonT;
          if (!canonMatch && sim < 0.6) continue;
          const sc = (canonMatch ? 100 : sim * 80) + Math.min(rel.trackCount, 24) * 1.5;
          if (sc > bestDiscogScore) {
            bestDiscogScore = sc;
            resolvedCid = rel.collectionId;
          }
        }

        // 2. Fallback to scored iTunes album search if not in primary discography
        if (!resolvedCid) {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 1600);
            const colResp = await fetch(
              `https://itunes.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`)}&media=music&entity=album&limit=15`,
              {signal: ctrl.signal},
            );
            clearTimeout(t);
            if (colResp.ok) {
              const cj = (await colResp.json()) as {
                results?: {
                  collectionId?: number;
                  collectionName?: string;
                  artistName?: string;
                  trackCount?: number;
                }[];
              };
              const titleLow = title.toLowerCase();
              let bestScore = -1e9;
              let bestCid: string | undefined;
              for (const r of cj.results ?? []) {
                if (!r.collectionId || !r.collectionName) continue;
                const tSim = nameSimilarity(normalizeText(r.collectionName), normT);
                const aSim = normArt
                  ? nameSimilarity(normalizeText(r.artistName ?? ''), normArt)
                  : 0.5;
                const rLow = r.collectionName.toLowerCase();
                const isKnockoff =
                  (rLow.includes('cover') && !titleLow.includes('cover')) ||
                  (rLow.includes('tribute') && !titleLow.includes('tribute')) ||
                  (rLow.includes('karaoke') && !titleLow.includes('karaoke')) ||
                  (rLow.includes('piano version') && !titleLow.includes('piano'));
                let sc = tSim * 90 + Math.min(r.trackCount ?? 1, 24) * 2;
                if (normArt) {
                  sc += aSim >= 0.8 ? 120 : aSim >= 0.5 ? 40 : -150;
                }
                if (isKnockoff) sc -= 95;
                if (sc > bestScore) {
                  bestScore = sc;
                  bestCid = String(r.collectionId);
                }
              }
              if (bestCid) resolvedCid = bestCid;
            }
          } catch {
            // ignore
          }
        }
      }

      const lookupUrl = resolvedCid
        ? `https://itunes.apple.com/lookup?id=${encodeURIComponent(resolvedCid)}&entity=song&limit=100`
        : `https://itunes.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`)}&media=music&entity=song&limit=30`;

      const [catalogResp, ytAudioRes, ytMvRes, artistDiscog] = await Promise.all([
        (async () => {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2400);
            const r = await fetch(lookupUrl, {signal: controller.signal});
            clearTimeout(timer);
            if (!r.ok) return null;
            return (await r.json()) as {
              results?: {
                wrapperType?: string;
                collectionId?: number;
                collectionName?: string;
                artistName?: string;
                artworkUrl100?: string;
                releaseDate?: string;
                primaryGenreName?: string;
                trackCount?: number;
                collectionExplicitness?: string;
                copyright?: string;
                description?: string;
                trackName?: string;
                trackTimeMillis?: number;
                trackNumber?: number;
                discNumber?: number;
                trackExplicitness?: string;
              }[];
            };
          } catch {
            return null;
          }
        })(),
        fetchYoutubeEntities(`${artist} ${title} official audio`),
        fetchYoutubeEntities(`${artist} ${title} official music video`),
        resolvedArtistDiscog ? Promise.resolve(resolvedArtistDiscog) : artistDiscogPromise,
      ]);

      let albumMeta: AlbumResult | null = null;
      const catalogTracks: {
        title: string;
        artist: string;
        durSec: number;
        trackNumber: number;
        discNumber: number;
        explicit: boolean;
      }[] = [];

      for (const item of catalogResp?.results ?? []) {
        if (item.wrapperType === 'collection' && !albumMeta && item.collectionName) {
          const cidOut = item.collectionId ? String(item.collectionId) : resolvedCid;
          const isoDate = item.releaseDate ?? '2025-01-01';
          const tc = item.trackCount ?? 1;
          const kind = classifyReleaseKind(item.collectionName, tc);
          albumMeta = {
            id: cidOut ? `alb-${cidOut}` : `alb-${slugify(item.collectionName)}`,
            collectionId: cidOut,
            title: item.collectionName.trim(),
            artist: item.artistName?.trim() ?? artist,
            cover: (item.artworkUrl100 ?? '').replace('100x100bb', '600x600bb'),
            year: isoDate.slice(0, 4),
            releaseDate: formatReleaseDateLabel(isoDate),
            kind,
            collectionType: kind,
            genre: item.primaryGenreName ?? 'Music',
            trackCount: tc,
            isOfficial: true,
            explicit: item.collectionExplicitness?.toLowerCase() === 'explicit',
            copyright: item.copyright?.trim(),
            editorialNote: item.description?.trim() || undefined,
            palette: derivePalette(item.collectionName, 'search'),
          };
        } else if (item.wrapperType === 'track' && item.trackName) {
          catalogTracks.push({
            title: item.trackName.trim(),
            artist: item.artistName?.trim() || artist,
            durSec: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 210,
            trackNumber: item.trackNumber ?? catalogTracks.length + 1,
            discNumber: item.discNumber ?? 1,
            explicit: item.trackExplicitness?.toLowerCase() === 'explicit',
          });
        }
      }

      catalogTracks.sort((a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber);

      const resolvedTitle = albumMeta?.title || title;
      const resolvedArtist = albumMeta?.artist || artist;
      const cover = albumMeta?.cover || ytAudioRes.songs[0]?.thumbnail || '';

      const candidatePool: TrackItem[] = [];
      for (const t of [...ytAudioRes.songs, ...ytMvRes.songs]) {
        if (!candidatePool.some((p) => p.videoId === t.videoId)) candidatePool.push(t);
      }

      const matchedByIdx: (TrackItem | null)[] = catalogTracks.map(() => null);
      const used = new Set<string>();

      catalogTracks.forEach((ct, idx) => {
        let bestScore = -1;
        let bestTrack: TrackItem | null = null;
        for (const yt of candidatePool) {
          if (used.has(yt.videoId)) continue;
          const sc = strictAlbumTrackMatch(yt, ct.title, resolvedArtist, ct.artist);
          if (sc > bestScore) {
            bestScore = sc;
            bestTrack = yt;
          }
        }
        if (bestTrack && bestScore > 0) {
          used.add(bestTrack.videoId);
          matchedByIdx[idx] = bestTrack;
        }
      });

      const missingIndices = matchedByIdx
        .map((val, idx) => (val === null ? idx : -1))
        .filter((idx) => idx >= 0)
        .slice(0, 8);

      if (missingIndices.length > 0) {
        const fetched = await Promise.all(
          missingIndices.map(async (idx) => {
            const ct = catalogTracks[idx];
            const res = await fetchYoutubeEntities(`${resolvedArtist} ${ct.title} official audio`);
            let bestScore = -1;
            let best: TrackItem | null = null;
            for (const yt of res.songs.slice(0, 6)) {
              if (used.has(yt.videoId)) continue;
              const sc = strictAlbumTrackMatch(yt, ct.title, resolvedArtist, ct.artist);
              if (sc > bestScore) {
                bestScore = sc;
                best = yt;
              }
            }
            return {idx, best: bestScore > 0 ? best : null};
          }),
        );
        for (const {idx, best} of fetched) {
          if (best && !used.has(best.videoId)) {
            used.add(best.videoId);
            matchedByIdx[idx] = best;
          }
        }
      }

      const resolvedAlbumCid = albumMeta?.collectionId ?? resolvedCid;
      const resolvedAlbumKind: ReleaseKind = albumMeta?.kind ?? 'album';

      const finalTracks: TrackItem[] = [];
      catalogTracks.forEach((ct, idx) => {
        const match = matchedByIdx[idx];
        if (!match) return;
        finalTracks.push({
          ...match,
          title: ct.title,
          artist: ct.artist || resolvedArtist,
          album: resolvedTitle,
          albumId: resolvedAlbumCid,
          releaseKind: resolvedAlbumKind,
          thumbnail: cover || match.thumbnail,
          isSquareArt: Boolean(cover) || match.isSquareArt,
          artworkSource: cover ? 'studio' : match.artworkSource,
          durationSec: ct.durSec,
          durationLabel: formatDuration(ct.durSec),
          trackNumber: ct.trackNumber || idx + 1,
          explicit: ct.explicit,
        });
      });

      if (finalTracks.length < 3 && catalogTracks.length === 0) {
        await enrichTracksWithCovers(ytAudioRes.songs, 700);
        finalTracks.length = 0;
        ytAudioRes.songs.slice(0, 16).forEach((tr, i) => {
          finalTracks.push({
            ...tr,
            album: resolvedTitle,
            albumId: resolvedAlbumCid,
            releaseKind: resolvedAlbumKind,
            thumbnail: cover && tr.artworkSource !== 'studio' ? cover : tr.thumbnail,
            isSquareArt: Boolean(cover) || tr.isSquareArt,
            trackNumber: i + 1,
          });
        });
      }

      // Strict album-bound Music Videos belonging ONLY to songs in THIS album
      const albumTrackTitles =
        catalogTracks.length > 0
          ? catalogTracks.map((c) => c.title)
          : finalTracks.map((t) => t.title);
      const seenMvs = new Set<string>();
      const musicVideos: TrackItem[] = [
        ...ytMvRes.videos,
        ...ytAudioRes.videos,
        ...ytMvRes.songs.filter((t) => t.category === 'video'),
      ]
        .filter((v) => {
          if (seenMvs.has(v.videoId)) return false;
          seenMvs.add(v.videoId);
          return strictAlbumVideoMatch(v, albumTrackTitles, resolvedArtist);
        })
        .slice(0, 10)
        .map((mv) => ({...mv, category: 'video', album: resolvedTitle}));

      const currentCanon = canonicalReleaseKey(resolvedTitle);
      const moreByArtist = artistDiscog.releases
        .filter((a) => {
          const sameCid = Boolean(resolvedCid && a.collectionId === resolvedCid);
          return !sameCid && canonicalReleaseKey(a.title) !== currentCanon;
        })
        .slice(0, 10);

      const totalSec = finalTracks.reduce((acc, t) => acc + t.durationSec, 0);

      const album: AlbumResult = albumMeta ?? {
        id: resolvedCid ? `alb-${resolvedCid}` : `alb-${slugify(title)}`,
        collectionId: resolvedCid,
        title: resolvedTitle,
        artist: resolvedArtist,
        cover,
        year: '2025',
        kind: 'album',
        collectionType: 'album',
        genre: 'Music',
        trackCount: finalTracks.length,
        isOfficial: true,
        palette: derivePalette(resolvedTitle, 'search'),
      };

      const res: AlbumDetailResponse = {
        engine: 'a7-engine-compat/2.2',
        album,
        totalDurationLabel: formatFullDurationLabel(totalSec),
        tracks: finalTracks,
        musicVideos,
        moreByArtist,
        cached: false,
      };
      setBounded(albumCache, key, res, 300);
      return res;
    })().finally(() => {
      inFlightAlbum.delete(key);
    });
    inFlightAlbum.set(key, pending);
  }
  return pending;
}

function collectPlaylistVideos(node: unknown, out: TrackItem[], fallbackArtist = 'YouTube Music'): void {
  if (!node || typeof node !== 'object' || out.length >= 50) return;
  if (Array.isArray(node)) {
    for (const child of node) collectPlaylistVideos(child, out, fallbackArtist);
    return;
  }
  const obj = node as Record<string, unknown>;
  const pvr = obj['playlistVideoRenderer'] as YtVideoRenderer | undefined;
  if (pvr) {
    const parsed = parseVideoRenderer(pvr);
    if (parsed && !out.some((x) => x.videoId === parsed.track.videoId)) {
      out.push(parsed.track);
    }
  }

  const lockup = obj['lockupViewModel'] as
    | {
        contentId?: string;
        contentType?: string;
        contentImage?: {
          thumbnailViewModel?: {
            image?: {sources?: {url?: string}[]};
            overlays?: {
              thumbnailBottomOverlayViewModel?: {
                badges?: {thumbnailBadgeViewModel?: {text?: string}}[];
              };
              thumbnailOverlayBadgeViewModel?: {
                thumbnailBadges?: {thumbnailBadgeViewModel?: {text?: string}}[];
              };
            }[];
          };
        };
        metadata?: {
          lockupMetadataViewModel?: {
            title?: {content?: string};
            metadata?: {
              contentMetadataViewModel?: {
                metadataRows?: {
                  metadataParts?: {
                    text?: {
                      content?: string;
                      commandRuns?: {
                        onTap?: {
                          innertubeCommand?: {
                            browseEndpoint?: {browseId?: string};
                          };
                        };
                      }[];
                    };
                  }[];
                }[];
              };
            };
          };
        };
      }
    | undefined;

  if (
    lockup?.contentId &&
    (lockup.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' ||
      /^[a-zA-Z0-9_-]{11}$/.test(lockup.contentId.trim()))
  ) {
    const videoId = lockup.contentId.trim();
    const metaVm = lockup.metadata?.lockupMetadataViewModel;
    const title = metaVm?.title?.content?.trim() ?? '';
    if (title && !out.some((x) => x.videoId === videoId)) {
      const rows = metaVm?.metadata?.contentMetadataViewModel?.metadataRows ?? [];
      let artist = '';
      let channelId: string | undefined;
      for (const row of rows) {
        for (const part of row.metadataParts ?? []) {
          const txt = part.text?.content?.trim();
          const cid = part.text?.commandRuns?.[0]?.onTap?.innertubeCommand?.browseEndpoint?.browseId;
          if (cid && cid.startsWith('UC') && txt) {
            channelId = cid;
            artist = txt;
            break;
          }
          if (!artist && txt && !txt.includes('views') && !txt.includes('ago')) {
            artist = txt;
          }
        }
        if (artist) break;
      }
      const cleanArtist = (artist || fallbackArtist).replace(/\s*-\s*Topic$/i, '').trim();
      const thumbVm = lockup.contentImage?.thumbnailViewModel;
      let durationLabel = '3:30';
      for (const ov of thumbVm?.overlays ?? []) {
        const t =
          ov.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text ??
          ov.thumbnailOverlayBadgeViewModel?.thumbnailBadges?.[0]?.thumbnailBadgeViewModel?.text;
        if (t && /^\d+:\d{2}/.test(t.trim())) {
          durationLabel = t.trim();
          break;
        }
      }
      const durationSec = parseDurationSec(durationLabel);
      if (durationSec > 0 && durationSec <= 900) {
        const sourceKind = classifyVideoSource(title, cleanArtist);
        const titleL = title.toLowerCase();
        const isMv =
          titleL.includes('official video') ||
          titleL.includes('official music video') ||
          titleL.includes('clip officiel') ||
          titleL.includes('video oficial') ||
          titleL.includes('videoclip oficial') ||
          titleL.includes('official visual') ||
          titleL.includes('music video');
        out.push({
          id: videoId,
          videoId,
          title,
          artist: cleanArtist,
          channelId,
          album: 'YouTube Music',
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          durationSec,
          durationLabel,
          category: isMv ? 'video' : 'song',
          isOfficial: sourceKind !== 'unofficial_upload',
          artworkSource: 'fallback',
          isSquareArt: false,
          sourceKind,
          palette: derivePalette(videoId, 'search'),
        });
      }
    }
  }

  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') collectPlaylistVideos(v, out, fallbackArtist);
  }
}

async function getPlaylistDetailSmart(
  rawId: string,
  fallbackTitle = '',
  fallbackCurator = '',
): Promise<PlaylistDetailResponse> {
  const cleanId = rawId.trim().replace(/^pl-/i, '').replace(/^VL/i, '');
  const key = cleanId.toLowerCase();
  const cached = playlistCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return {...cached.data, cached: true};
  }

  let pending = inFlightPlaylist.get(key);
  if (!pending) {
    pending = (async () => {
      let title = fallbackTitle.trim() || 'Playlist';
      let curator = fallbackCurator.trim() || 'YouTube Music';
      let cover = '';
      let description: string | undefined;
      const tracks: TrackItem[] = [];

      const editorialMix = EDITORIAL_MOOD_MIXES.find((m) => m.id === rawId.trim());
      if (editorialMix) {
        title = editorialMix.title;
        curator = 'A7 Music Editorial';
        description = editorialMix.subtitle;
        const ytMix = await fetchYoutubeEntities(editorialMix.query);
        tracks.push(...ytMix.songs.slice(0, 18));
      } else if (cleanId && cleanId.length >= 10) {
        const root = await postYoutubeBrowse(`VL${cleanId}`);
        if (root) {
          const hdr = (root['header'] as Record<string, unknown> | undefined)?.[
            'playlistHeaderRenderer'
          ] as
            | {
                title?: {simpleText?: string};
                ownerText?: {runs?: {text?: string}[]};
                descriptionText?: {simpleText?: string};
                playlistHeaderBanner?: {
                  heroPlaylistThumbnailRenderer?: {
                    thumbnail?: {thumbnails?: {url?: string}[]};
                  };
                };
              }
            | undefined;
          if (hdr) {
            if (hdr.title?.simpleText?.trim()) title = hdr.title.simpleText.trim();
            if (hdr.ownerText?.runs?.[0]?.text?.trim()) {
              curator = hdr.ownerText.runs[0].text.trim();
            }
            if (hdr.descriptionText?.simpleText?.trim()) {
              description = hdr.descriptionText.simpleText.trim().slice(0, 420);
            }
            const thumbs =
              hdr.playlistHeaderBanner?.heroPlaylistThumbnailRenderer?.thumbnail?.thumbnails ?? [];
            const rawC = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url;
            if (rawC) cover = normalizeHttpsUrl(rawC);
          }

          const ph = (
            (root['header'] as Record<string, unknown> | undefined)?.['pageHeaderRenderer'] as
              | {
                  content?: {
                    pageHeaderViewModel?: {
                      title?: {dynamicTextViewModel?: {text?: {content?: string}}};
                      heroImage?: {
                        contentPreviewImageViewModel?: {image?: {sources?: {url?: string}[]}};
                      };
                    };
                  };
                }
              | undefined
          )?.content?.pageHeaderViewModel;
          if (ph) {
            const pTitle = ph.title?.dynamicTextViewModel?.text?.content?.trim();
            if (pTitle) title = pTitle;
            const srcs = ph.heroImage?.contentPreviewImageViewModel?.image?.sources ?? [];
            const rawC = srcs[srcs.length - 1]?.url ?? srcs[0]?.url;
            if (rawC && !cover) cover = normalizeHttpsUrl(rawC);
          }

          collectPlaylistVideos(root, tracks, curator);
        }
      }

      if (tracks.length === 0 && (fallbackTitle || fallbackCurator)) {
        const ytFallback = await fetchYoutubeEntities(`${title} ${curator} music`);
        tracks.push(...ytFallback.songs.slice(0, 18));
      }

      tracks.forEach((tr, i) => {
        tr.trackNumber = i + 1;
        tr.album = '';
        tr.albumId = undefined;
      });

      await enrichTracksWithCovers(tracks, 1350);

      for (const tr of tracks) {
        if (!tr.album && !tr.releaseKind) {
          tr.releaseKind = 'playlist';
        }
      }

      // Upgrade low-res YouTube hqdefault playlist hero cover to verified studio cover or maxres HD
      cover = upgradeYtPlaylistCover(cover);
      const heroVidFromCover = cover ? extractYtVideoIdFromThumb(cover) : null;
      const isLowResYtCover =
        !cover ||
        cover.includes('/hqdefault') ||
        cover.includes('/mqdefault') ||
        cover.includes('/default.jpg');

      if (isLowResYtCover) {
        const firstStudioTrack = tracks.find(
          (t) => t.artworkSource === 'studio' || t.artworkSource === 'hd_video',
        );
        if (heroVidFromCover) {
          const matchedHeroTrack = tracks.find((t) => t.videoId === heroVidFromCover);
          const heroRes = await resolveCoverSmart(
            heroVidFromCover,
            matchedHeroTrack?.title || tracks[0]?.title || title,
            matchedHeroTrack?.artist || tracks[0]?.artist || curator,
          );
          cover = heroRes.artworkUrl;
        } else if (firstStudioTrack?.thumbnail) {
          cover = firstStudioTrack.thumbnail;
        } else if (tracks[0]) {
          cover = tracks[0].thumbnail;
        }
      }

      const musicVideos = tracks.filter((t) => t.category === 'video').slice(0, 12);
      const totalSec = tracks.reduce((acc, t) => acc + t.durationSec, 0);

      const res: PlaylistDetailResponse = {
        engine: 'a7-engine-compat/2.3',
        playlist: {
          id: `pl-${cleanId}`,
          title,
          curator,
          cover,
          trackCount: tracks.length,
          query: `${title} ${curator} music`,
          palette: derivePalette(title, 'search'),
        },
        description,
        totalDurationLabel: formatFullDurationLabel(totalSec),
        tracks,
        musicVideos,
        cached: false,
      };
      setBounded(playlistCache, key, res, 300);
      return res;
    })().finally(() => {
      inFlightPlaylist.delete(key);
    });
    inFlightPlaylist.set(key, pending);
  }
  return pending;
}

const CURATED_TRACKS: TrackItem[] = (
  [
    ['sLfqapBIqME', 'Suavemente', 'Soolking', 'Maghreb Essentials', 228, 'rai', 138],
    ['vU6qmNxOa44', 'Courage', 'Djalil Palermo', 'Algiers Sessions', 205, 'rai', 130],
    ['r2Y2D-4cAdk', 'Bébé allô', 'Soolking', 'Single', 302, 'rai', 124],
    ['z_Llfr0Ca3s', 'Rockstar', 'Soolking', 'Single', 203, 'rai', 132],
    ['K4DyBUG242c', 'On & On (feat. Daniel Levi)', 'Cartoon & Jéja', 'NCS Essentials', 208, 'running', 160],
    ['TW9d8vYrVFQ', 'Sky High', 'Elektronomia', 'Cadence Vol. 1', 238, 'running', 160],
    ['TN_8D-79BZg', 'Puzzle (High Cadence)', 'RetroVision', 'Cadence Vol. 1', 170, 'running', 150],
    ['jK2aIUmmdP4', 'My Heart', 'Different Heaven & EH!DE', 'Electronic Drive', 267, 'cardio', 145],
    ['J2X5mJ3HDYE', 'Invincible', 'DEAF KEV', 'Electronic Drive', 273, 'cardio', 140],
    ['yJg-Y5byMMw', 'Mortals (feat. Laura Brehm)', 'Warriyo', 'Power Cadence', 230, 'cardio', 140],
    ['3nQNiWdeH2Q', 'Heroes Tonight (feat. Johnning)', 'Janji', 'NCS Essentials', 208, 'cardio', 138],
    ['SHFTHDncw0g', 'Dreams', 'Lost Sky', 'Walking Stride', 216, 'walking', 120],
    ['6FNHe3kf8_s', 'Nekozilla', 'Different Heaven', 'Cool Down', 165, 'focus', 128],
  ] as const
).map(([videoId, title, artist, album, durationSec, category, bpm]) => ({
  id: videoId,
  videoId,
  title,
  artist,
  album,
  thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  durationSec,
  durationLabel: formatDuration(durationSec),
  category,
  bpm,
  isOfficial: true,
  artworkSource: 'fallback' as ArtworkSource,
  isSquareArt: false,
  sourceKind: 'official_video' as VideoSourceKind,
  palette: derivePalette(videoId, category),
}));

let homeWarmed = false;
function warmHomeCovers(): void {
  if (homeWarmed) return;
  homeWarmed = true;
  void enrichTracksWithCovers(CURATED_TRACKS, 3500);
}
// Note: warmHomeCovers() intentionally not invoked at top-level so Cloudflare Workers never runs global-scope I/O.

const MAX_CACHE_ENTRIES = 500;
const searchCache = new Map<string, {ts: number; data: TrackItem[]}>();
const inFlightSearches = new SafeInFlightMap<TrackItem[]>();

async function searchYouTubeMusic(
  rawQuery: string,
  limit: number,
): Promise<{tracks: TrackItem[]; cached: boolean}> {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) {
    return {tracks: CURATED_TRACKS.slice(0, limit), cached: true};
  }

  const cachedEntry = searchCache.get(normalized);
  if (cachedEntry && Date.now() - cachedEntry.ts < CACHE_TTL_MS) {
    return {tracks: cachedEntry.data.slice(0, limit), cached: true};
  }

  let pending = inFlightSearches.get(normalized);
  if (!pending) {
    pending = (async () => {
      const q =
        normalized.includes('music') || normalized.includes('audio') || normalized.includes('song')
          ? rawQuery.trim()
          : `${rawQuery.trim()} official audio`;
      const {songs} = await fetchYoutubeEntities(q);
      if (songs.length > 0) {
        await enrichTracksWithCovers(songs, 900);
        setBounded(searchCache, normalized, songs, MAX_CACHE_ENTRIES);
        return songs;
      }
      return CURATED_TRACKS.filter(
        (t) =>
          t.title.toLowerCase().includes(normalized) ||
          t.artist.toLowerCase().includes(normalized) ||
          t.category.toLowerCase().includes(normalized),
      );
    })().finally(() => {
      inFlightSearches.delete(normalized);
    });
    inFlightSearches.set(normalized, pending);
  }

  const allTracks = await pending;
  return {tracks: allTracks.slice(0, limit), cached: false};
}

interface MoodMixCardItem {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  query: string;
  colors: [string, string, string];
  seed: string;
  motif: 'waves' | 'orbs' | 'rings' | 'prism';
}

const EDITORIAL_MOOD_MIXES: MoodMixCardItem[] = [
  {
    id: 'mix-maghreb-pulse',
    kicker: 'A7 Essentials',
    title: 'Maghreb Pulse',
    subtitle: 'Raï, North African pop & modern club anthems',
    query: 'Soolking Khaled Algerian Rai Maghreb hits official audio',
    colors: ['#FA243C', '#E11D48', '#7C2D12'],
    seed: 'maghreb-pulse',
    motif: 'waves',
  },
  {
    id: 'mix-late-night',
    kicker: 'After Hours',
    title: 'Late Night Drive',
    subtitle: 'Atmospheric R&B, synthwave & dark pop grooves',
    query: 'The Weeknd Don Toliver late night chill drive official audio',
    colors: ['#1E1B4B', '#4338CA', '#0EA5E9'],
    seed: 'late-night-drive',
    motif: 'orbs',
  },
  {
    id: 'mix-cadence-run',
    kicker: 'Energy Mix',
    title: 'High-Cadence Run',
    subtitle: 'Fast electronic & workout anthems',
    query: 'high energy electronic workout running hits official audio',
    colors: ['#F97316', '#EF4444', '#DB2777'],
    seed: 'cadence-run',
    motif: 'rings',
  },
  {
    id: 'mix-pure-focus',
    kicker: 'Deep Flow',
    title: 'Pure Focus',
    subtitle: 'Minimal ambient & crisp instrumental clarity',
    query: 'ambient chill electronic focus instrumental music',
    colors: ['#0F766E', '#0284C7', '#1D4ED8'],
    seed: 'pure-focus',
    motif: 'prism',
  },
  {
    id: 'mix-global-heat',
    kicker: 'Chart Radar',
    title: 'Global Heat',
    subtitle: 'Top charting global pop & hip-hop releases',
    query: 'global top hits pop hip hop official audio',
    colors: ['#7C3AED', '#EC4899', '#F43F5E'],
    seed: 'global-heat',
    motif: 'waves',
  },
  {
    id: 'mix-golden-hour',
    kicker: 'Sunset Mood',
    title: 'Golden Hour',
    subtitle: 'Warm afrobeats, indie & acoustic vibes',
    query: 'chill afrobeats acoustic sunset vibes official audio',
    colors: ['#D97706', '#EA580C', '#BE185D'],
    seed: 'golden-hour',
    motif: 'orbs',
  },
  {
    id: 'mix-top-global',
    kicker: 'Top 100 Charts',
    title: 'Global Top 100',
    subtitle: 'The biggest streamed songs worldwide right now',
    query: 'top 100 global hits 2026 official audio',
    colors: ['#2563EB', '#06B6D4', '#4F46E5'],
    seed: 'global-top-100',
    motif: 'rings',
  },
  {
    id: 'mix-hiphop-heavy',
    kicker: 'Rap Life',
    title: 'Hip-Hop Heavyweights',
    subtitle: 'Hard-hitting rap, trap & fresh studio drops',
    query: 'hip hop rap new releases official audio',
    colors: ['#DC2626', '#F97316', '#991B1B'],
    seed: 'hiphop-heavy',
    motif: 'prism',
  },
];

const HOLIDAY_CATALOG_RE =
  /\b(christmas|xmas|jingle|santa|noel|mistletoe|snowman|holiday|winter wonderland|underneath the tree|rockin'? around|feliz navidad|sleigh|silent night|o holy night|it's the most wonderful time|all i want for christmas|last christmas|let it snow|white christmas|blue christmas|holly jolly)\b/i;

function computeReleaseAgeDays(releaseDate?: string): number {
  if (!releaseDate) return 9999;
  const parsed = Date.parse(releaseDate);
  if (!Number.isFinite(parsed)) return 9999;
  return Math.max(0, (Date.now() - parsed) / 86_400_000);
}

function isSeasonalHolidayCatalog(title: string, ageDays: number): boolean {
  if (!title) return false;
  if (HOLIDAY_CATALOG_RE.test(title) && ageDays > 90) return true;
  if (/\b(christmas|xmas|holiday|noel|santa|jingle)\b/i.test(title)) return true;
  return false;
}

function canonicalAlbumDedupeKey(artist: string, title: string): string {
  const cleanTitle = title
    .replace(/\s*[\(\[]\s*(deluxe|explicit|clean|edition|version|remastered|bonus track)[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*-\s*(single|ep)$/i, '')
    .trim();
  return `${normalizeText(artist)}::${normalizeText(cleanTitle || title)}`;
}

function primaryArtistKey(artist: string): string {
  const base = artist
    .split(/\s*(?:,|&|feat\.?|ft\.?|x|×)\s*/i)[0]
    ?.trim();
  return normalizeText(base || artist);
}

const DISCOVERY_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface AppleRssEntry {
  id?: string;
  artistName?: string;
  name?: string;
  releaseDate?: string;
  artworkUrl100?: string;
  contentAdvisoryRating?: string;
  genres?: {name?: string}[];
}

interface ItunesLegacyRssEntry {
  id?: {label?: string; attributes?: {'im:id'?: string}};
  'im:name'?: {label?: string};
  'im:artist'?: {label?: string};
  'im:image'?: {label?: string}[];
  'im:collection'?: {'im:name'?: {label?: string}};
  'im:itemCount'?: {label?: string};
  'im:releaseDate'?: {label?: string};
  category?: {attributes?: {label?: string}};
}

interface DeezerChartAlbum {
  id?: number;
  title?: string;
  record_type?: string;
  explicit_lyrics?: boolean;
  cover_xl?: string;
  cover_big?: string;
  cover_medium?: string;
  artist?: {name?: string};
}

interface DeezerChartTrack {
  id?: number;
  title?: string;
  title_short?: string;
  duration?: number;
  explicit_lyrics?: boolean;
  artist?: {name?: string};
  album?: {title?: string; cover_xl?: string; cover_big?: string; cover_medium?: string};
}

interface RankedChartTrack {
  track: TrackItem;
  ageDays: number;
  rank: number;
  source: string;
}

interface RankedChartAlbum {
  album: AlbumResult;
  ageDays: number;
  rank: number;
  source: string;
}

async function fetchItunesTopSongs(limit = 40): Promise<RankedChartTrack[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3500);
    const resp = await fetch(`https://itunes.apple.com/us/rss/topsongs/limit=${limit}/json`, {
      signal: ac.signal,
      headers: {Accept: 'application/json', 'User-Agent': DISCOVERY_UA},
    });
    clearTimeout(t);
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      feed?: {entry?: ItunesLegacyRssEntry | ItunesLegacyRssEntry[]};
    };
    const raw = data.feed?.entry;
    const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const out: RankedChartTrack[] = [];
    const seen = new Set<string>();

    entries.forEach((item, idx) => {
      const id = String(item.id?.attributes?.['im:id'] ?? '').trim();
      const title = (item['im:name']?.label ?? '').trim();
      const artist = (item['im:artist']?.label ?? '').trim();
      if (!id || !title || !artist) return;
      const dedupKey = `${normalizeText(artist)}::${normalizeText(title)}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      const imgs = item['im:image'] ?? [];
      const rawImg = imgs[imgs.length - 1]?.label ?? '';
      const art = rawImg.replace(/\/\d+x\d+bb\.[a-z]+$/i, '/600x600bb.jpg');
      const album = (item['im:collection']?.['im:name']?.label ?? '').trim();
      const relDate = (item['im:releaseDate']?.label ?? '').slice(0, 10);
      const ageDays = computeReleaseAgeDays(relDate);

      out.push({
        ageDays,
        rank: idx + 1,
        source: 'itunes-us',
        track: {
          id: `apple-${id}`,
          videoId: `resolve:apple-${id}`,
          title,
          artist,
          album,
          releaseYear: relDate.slice(0, 4) || undefined,
          thumbnail: art || 'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg',
          durationSec: 0,
          durationLabel: '',
          category: (item.category?.attributes?.label ?? 'Pop').toLowerCase(),
          isOfficial: true,
          explicit: false,
          artworkSource: 'studio',
          isSquareArt: true,
          sourceKind: 'art_track',
          palette: derivePalette(id, 'pop'),
        },
      });
    });
    return out;
  } catch {
    return [];
  }
}

async function fetchAppleMarketingSongsByCountry(
  country: 'us' | 'gb' | 'fr' | 'dz',
  limit: 15 | 25 | 50,
): Promise<RankedChartTrack[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 6800);
    const resp = await fetch(
      `https://rss.applemarketingtools.com/api/v2/${country}/music/most-played/${limit}/songs.json`,
      {signal: ac.signal, headers: {Accept: 'application/json'}},
    );
    clearTimeout(t);
    if (!resp.ok) return [];
    const data = (await resp.json()) as {feed?: {results?: AppleRssEntry[]}};
    const items = data.feed?.results ?? [];
    const out: RankedChartTrack[] = [];
    const seen = new Set<string>();

    items.forEach((item, idx) => {
      const id = String(item.id ?? '').trim();
      const title = (item.name ?? '').trim();
      const artist = (item.artistName ?? '').trim();
      if (!id || !title || !artist) return;
      const dedupKey = `${normalizeText(artist)}::${normalizeText(title)}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      const art = (item.artworkUrl100 ?? '')
        .trim()
        .replace(/\/\d+x\d+bb\./i, '/600x600bb.');
      const releaseDate = (item.releaseDate ?? '').trim();
      const ageDays = computeReleaseAgeDays(releaseDate);
      const advisory = (item.contentAdvisoryRating ?? '').toLowerCase();

      out.push({
        ageDays,
        rank: idx + 1,
        source: `apple-${country}`,
        track: {
          id: `apple-${id}`,
          videoId: `resolve:apple-${id}`,
          title,
          artist,
          album: '',
          releaseYear: releaseDate.slice(0, 4) || undefined,
          thumbnail: art || 'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg',
          durationSec: 0,
          durationLabel: '',
          category: (item.genres?.[0]?.name ?? 'Pop').toLowerCase(),
          isOfficial: true,
          explicit: advisory.includes('expl'),
          artworkSource: 'studio',
          isSquareArt: true,
          sourceKind: 'art_track',
          palette: derivePalette(id, 'pop'),
        },
      });
    });
    return out;
  } catch {
    return [];
  }
}

async function fetchItunesTopAlbums(limit = 25): Promise<RankedChartAlbum[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3500);
    const resp = await fetch(`https://itunes.apple.com/us/rss/topalbums/limit=${limit}/json`, {
      signal: ac.signal,
      headers: {Accept: 'application/json', 'User-Agent': DISCOVERY_UA},
    });
    clearTimeout(t);
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      feed?: {entry?: ItunesLegacyRssEntry | ItunesLegacyRssEntry[]};
    };
    const raw = data.feed?.entry;
    const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const out: RankedChartAlbum[] = [];
    const seen = new Set<string>();

    entries.forEach((item, idx) => {
      const id = String(item.id?.attributes?.['im:id'] ?? '').trim();
      const title = (item['im:name']?.label ?? '').trim();
      const artist = (item['im:artist']?.label ?? '').trim();
      if (!id || !title || !artist) return;
      const dedupKey = canonicalAlbumDedupeKey(artist, title);
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      const imgs = item['im:image'] ?? [];
      const rawImg = imgs[imgs.length - 1]?.label ?? '';
      const art = rawImg.replace(/\/\d+x\d+bb\.[a-z]+$/i, '/600x600bb.jpg');
      const releaseDate = (item['im:releaseDate']?.label ?? '').slice(0, 10) || undefined;
      const ageDays = computeReleaseAgeDays(releaseDate);

      const lower = title.toLowerCase();
      const tc = Number.parseInt(item['im:itemCount']?.label ?? '0', 10) || 0;
      const kind: 'album' | 'single' | 'ep' =
        lower.includes(' - single') || tc === 1
          ? 'single'
          : lower.includes(' - ep') || (tc > 1 && tc <= 6)
            ? 'ep'
            : 'album';

      out.push({
        ageDays,
        rank: idx + 1,
        source: 'itunes-us',
        album: {
          id: `apple-alb-${id}`,
          collectionId: id,
          title,
          artist,
          cover: art,
          year: (releaseDate ?? '').slice(0, 4) || String(new Date().getFullYear()),
          releaseDate,
          kind,
          collectionType: kind,
          genre: item.category?.attributes?.label ?? 'Music',
          trackCount: tc,
          isOfficial: true,
          explicit: false,
          palette: derivePalette(id, 'album'),
        },
      });
    });

    return out;
  } catch {
    return [];
  }
}

async function fetchDeezerChartAlbums(limit = 20): Promise<AlbumResult[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3000);
    const resp = await fetch(`https://api.deezer.com/chart/0/albums?limit=${limit}`, {
      signal: ac.signal,
      headers: {Accept: 'application/json', 'User-Agent': DISCOVERY_UA},
    });
    clearTimeout(t);
    if (!resp.ok) return [];
    const json = (await resp.json()) as {data?: DeezerChartAlbum[]};
    const out: AlbumResult[] = [];
    for (const item of json.data ?? []) {
      const id = String(item.id ?? '').trim();
      const title = (item.title ?? '').trim();
      const artist = (item.artist?.name ?? '').trim();
      if (!id || !title || !artist) continue;
      if (isSeasonalHolidayCatalog(title, 365)) continue;
      const cover = item.cover_xl || item.cover_big || item.cover_medium || '';
      const rt = (item.record_type ?? 'album').toLowerCase();
      const kind: 'album' | 'single' | 'ep' =
        rt === 'single' ? 'single' : rt === 'ep' ? 'ep' : 'album';
      out.push({
        id: `dz-alb-${id}`,
        title,
        artist,
        cover,
        year: String(new Date().getFullYear()),
        kind,
        collectionType: kind,
        genre: 'Music',
        trackCount: 0,
        isOfficial: true,
        explicit: Boolean(item.explicit_lyrics),
        palette: derivePalette(id, 'album'),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchDeezerPlaylistTracks(
  playlistId: string,
  limit = 28,
): Promise<TrackItem[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3000);
    const resp = await fetch(
      `https://api.deezer.com/playlist/${encodeURIComponent(playlistId)}/tracks?limit=${limit}`,
      {signal: ac.signal, headers: {Accept: 'application/json'}},
    );
    clearTimeout(t);
    if (!resp.ok) return [];
    const json = (await resp.json()) as {data?: DeezerChartTrack[]};
    const out: TrackItem[] = [];
    const seen = new Set<string>();
    for (const item of json.data ?? []) {
      const id = String(item.id ?? '').trim();
      const title = (item.title_short || item.title || '').trim();
      const artist = (item.artist?.name ?? '').trim();
      if (!id || !title || !artist) continue;
      if (isSeasonalHolidayCatalog(title, 365)) continue;
      const dedupKey = `${normalizeText(artist)}::${normalizeText(title)}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const cover =
        item.album?.cover_xl ||
        item.album?.cover_big ||
        item.album?.cover_medium ||
        'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg';
      const dur = Math.max(0, Math.round(item.duration ?? 0));
      out.push({
        id: `dz-${id}`,
        videoId: `resolve:dz-${id}`,
        title,
        artist,
        album: item.album?.title?.trim() || '',
        thumbnail: cover,
        durationSec: dur,
        durationLabel: dur > 0 ? formatDuration(dur) : '',
        category: 'trending',
        isOfficial: true,
        explicit: Boolean(item.explicit_lyrics),
        artworkSource: 'studio',
        isSquareArt: true,
        sourceKind: 'art_track',
        palette: derivePalette(id, 'trending'),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchAppleMarketingAlbumsByCountry(
  country: 'us' | 'gb' | 'fr',
  limit: 25 | 50,
): Promise<RankedChartAlbum[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 6800);
    const resp = await fetch(
      `https://rss.applemarketingtools.com/api/v2/${country}/music/most-played/${limit}/albums.json`,
      {signal: ac.signal, headers: {Accept: 'application/json'}},
    );
    clearTimeout(t);
    if (!resp.ok) return [];
    const data = (await resp.json()) as {feed?: {results?: AppleRssEntry[]}};
    const items = data.feed?.results ?? [];
    const byKey = new Map<string, RankedChartAlbum>();

    items.forEach((item, idx) => {
      const id = String(item.id ?? '').trim();
      const title = (item.name ?? '').trim();
      const artist = (item.artistName ?? '').trim();
      if (!id || !title || !artist) return;

      const art = (item.artworkUrl100 ?? '')
        .trim()
        .replace(/\/\d+x\d+bb\./i, '/600x600bb.');
      const releaseDate = (item.releaseDate ?? '').trim() || undefined;
      const ageDays = computeReleaseAgeDays(releaseDate);
      const lower = title.toLowerCase();
      const kind: 'album' | 'single' | 'ep' = lower.includes(' - single')
        ? 'single'
        : lower.includes(' - ep')
          ? 'ep'
          : 'album';
      const advisory = (item.contentAdvisoryRating ?? '').toLowerCase();
      const explicit = advisory.includes('expl');

      const entry: RankedChartAlbum = {
        ageDays,
        rank: idx + 1,
        source: `apple-${country}`,
        album: {
          id: `apple-alb-${id}`,
          collectionId: id,
          title,
          artist,
          cover: art,
          year: (releaseDate ?? '').slice(0, 4) || String(new Date().getFullYear()),
          releaseDate,
          kind,
          collectionType: kind,
          genre: item.genres?.[0]?.name ?? 'Music',
          trackCount: kind === 'single' ? 1 : 0,
          isOfficial: true,
          explicit,
          palette: derivePalette(id, 'album'),
        },
      };

      const dedupKey = canonicalAlbumDedupeKey(artist, title);
      const prev = byKey.get(dedupKey);
      // Prefer Explicit edition or higher-ranked entry when clean+explicit coexist
      if (!prev || (!prev.album.explicit && explicit)) {
        byKey.set(dedupKey, prev ? {...entry, rank: Math.min(prev.rank, entry.rank)} : entry);
      }
    });

    return [...byKey.values()];
  } catch {
    return [];
  }
}

async function fetchDeezerTrendingTracks(limit = 25): Promise<TrackItem[]> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 2600);
    const resp = await fetch(`https://api.deezer.com/chart/0/tracks?limit=${limit}`, {
      signal: ac.signal,
      headers: {Accept: 'application/json'},
    });
    clearTimeout(t);
    if (!resp.ok) return [];
    const json = (await resp.json()) as {data?: DeezerChartTrack[]};
    const items = json.data ?? [];
    const out: TrackItem[] = [];
    const seen = new Set<string>();

    for (const item of items) {
      const id = String(item.id ?? '').trim();
      const title = (item.title_short || item.title || '').trim();
      const artist = (item.artist?.name ?? '').trim();
      if (!id || !title || !artist) continue;
      if (isSeasonalHolidayCatalog(title, 365)) continue;
      const dedupKey = `${normalizeText(artist)}::${normalizeText(title)}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const cover =
        item.album?.cover_xl ||
        item.album?.cover_big ||
        item.album?.cover_medium ||
        'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg';
      const dur = Math.max(0, Math.round(item.duration ?? 0));
      out.push({
        id: `dz-${id}`,
        videoId: `resolve:dz-${id}`,
        title,
        artist,
        album: item.album?.title?.trim() || '',
        thumbnail: cover,
        durationSec: dur,
        durationLabel: dur > 0 ? formatDuration(dur) : '',
        category: 'trending',
        isOfficial: true,
        explicit: Boolean(item.explicit_lyrics),
        artworkSource: 'studio',
        isSquareArt: true,
        sourceKind: 'art_track',
        palette: derivePalette(id, 'trending'),
      });
    }
    return out;
  } catch {
    return [];
  }
}

interface AppleMusicNewHubResult {
  bestNewSongs: TrackItem[];
  newThisWeek: AlbumResult[];
  recentReleases: AlbumResult[];
  trendingSongs: TrackItem[];
}

function resolveAppleArtworkTemplate(rawUrl?: string, size = 600): string {
  const s = (rawUrl ?? '').trim();
  if (!s) return '';
  if (s.includes('{w}') || s.includes('{h}')) {
    return s
      .replace(/\{w\}/gi, String(size))
      .replace(/\{h\}/gi, String(size))
      .replace(/\{c\}/gi, 'bb')
      .replace(/\{f\}/gi, 'jpg');
  }
  return s.replace(/\/\d+x\d+[a-z]*\.[a-z]+$/i, `/${size}x${size}bb.jpg`);
}

interface AppleHubRawItem {
  id?: string;
  title?: string;
  artistName?: string;
  titleLinks?: {title?: string}[];
  subtitleLinks?: {title?: string}[];
  tertiaryLinks?: {title?: string}[];
  showExplicitBadge?: boolean;
  explicitBadge?: boolean;
  trackCount?: number;
  artwork?: {dictionary?: {url?: string}; url?: string};
  contentDescriptor?: {kind?: string; identifiers?: {storeAdamID?: string}; url?: string};
}

interface AppleHubRawSection {
  id?: string;
  header?: {item?: {title?: string; titleLink?: {title?: string}}};
  items?: AppleHubRawItem[];
}

async function fetchAppleMusicNewHub(): Promise<AppleMusicNewHubResult> {
  const empty: AppleMusicNewHubResult = {
    bestNewSongs: [],
    newThisWeek: [],
    recentReleases: [],
    trendingSongs: [],
  };
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5200);
    const resp = await fetch('https://music.apple.com/us/new', {
      signal: ac.signal,
      headers: {
        'User-Agent': DISCOVERY_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    clearTimeout(t);
    if (!resp.ok) return empty;
    const html = await resp.text();
    const marker = 'id="serialized-server-data">';
    const startIdx = html.indexOf(marker);
    if (startIdx === -1) return empty;
    const endIdx = html.indexOf('</script>', startIdx + marker.length);
    if (endIdx === -1) return empty;

    const json = JSON.parse(html.slice(startIdx + marker.length, endIdx)) as unknown;
    const sections: AppleHubRawSection[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const el of node) walk(el);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (Array.isArray(rec['sections'])) {
        for (const s of rec['sections'] as AppleHubRawSection[]) {
          sections.push(s);
        }
        return;
      }
      for (const val of Object.values(rec)) {
        if (val && typeof val === 'object') walk(val);
      }
    };
    walk(json);

    const findSection = (re: RegExp): AppleHubRawItem[] => {
      const sec = sections.find((s) => {
        const heading = (
          s.header?.item?.titleLink?.title ||
          s.header?.item?.title ||
          ''
        ).trim();
        return re.test(heading);
      });
      return sec?.items ?? [];
    };

    const currentYear = String(new Date().getFullYear());

    const parseSongs = (items: AppleHubRawItem[], holidayAge: number, cat: string): TrackItem[] => {
      const out: TrackItem[] = [];
      const seen = new Set<string>();
      for (const it of items) {
        const title = (it.title || it.titleLinks?.[0]?.title || '').trim();
        const artist = (
          it.subtitleLinks?.map((l) => l.title?.trim()).filter(Boolean).join(', ') ||
          it.artistName ||
          ''
        ).trim();
        const adamId = String(it.contentDescriptor?.identifiers?.storeAdamID ?? '').trim();
        const art = resolveAppleArtworkTemplate(it.artwork?.dictionary?.url || it.artwork?.url, 600);
        if (!title || !artist || !art) continue;
        if (isSeasonalHolidayCatalog(title, holidayAge)) continue;
        const key = `${normalizeText(artist)}::${normalizeText(title)}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const id = adamId || `hub-${out.length + 1}`;
        const albumTitle = (it.tertiaryLinks?.[0]?.title ?? '').trim();
        out.push({
          id: `apple-${id}`,
          videoId: `resolve:apple-${id}`,
          title,
          artist,
          album: albumTitle,
          releaseYear: currentYear,
          thumbnail: art,
          durationSec: 0,
          durationLabel: '',
          category: cat,
          isOfficial: true,
          explicit: Boolean(it.showExplicitBadge || it.explicitBadge),
          artworkSource: 'studio',
          isSquareArt: true,
          sourceKind: 'art_track',
          palette: derivePalette(id, cat),
        });
      }
      return out;
    };

    const parseAlbums = (items: AppleHubRawItem[], holidayAge: number): AlbumResult[] => {
      const out: AlbumResult[] = [];
      const seen = new Set<string>();
      for (const it of items) {
        const kindRaw = (it.contentDescriptor?.kind ?? '').toLowerCase();
        if (kindRaw && kindRaw !== 'album') continue;
        const title = (it.titleLinks?.[0]?.title || it.title || '').trim();
        const artist = (
          it.subtitleLinks?.map((l) => l.title?.trim()).filter(Boolean).join(', ') ||
          it.artistName ||
          ''
        ).trim();
        const adamId = String(it.contentDescriptor?.identifiers?.storeAdamID ?? '').trim();
        const art = resolveAppleArtworkTemplate(it.artwork?.dictionary?.url || it.artwork?.url, 600);
        if (!title || !artist || !art) continue;
        if (isSeasonalHolidayCatalog(title, holidayAge)) continue;
        const key = canonicalAlbumDedupeKey(artist, title);
        if (seen.has(key)) continue;
        seen.add(key);

        const lower = title.toLowerCase();
        const tc = typeof it.trackCount === 'number' ? it.trackCount : 0;
        const kind: 'album' | 'single' | 'ep' =
          lower.includes(' - single') || tc === 1
            ? 'single'
            : lower.includes(' - ep') || (tc > 1 && tc <= 6)
              ? 'ep'
              : 'album';
        const id = adamId || `hub-alb-${out.length + 1}`;
        out.push({
          id: `apple-alb-${id}`,
          collectionId: adamId || undefined,
          title,
          artist,
          cover: art,
          year: currentYear,
          kind,
          collectionType: kind,
          genre: 'Music',
          trackCount: tc,
          isOfficial: true,
          explicit: Boolean(it.showExplicitBadge || it.explicitBadge),
          palette: derivePalette(id, 'album'),
        });
      }
      return out;
    };

    return {
      bestNewSongs: parseSongs(findSection(/^best new songs$/i), 7, 'pop'),
      newThisWeek: parseAlbums(findSection(/^new this week$/i), 7),
      recentReleases: parseAlbums(findSection(/^recent releases$/i), 180),
      trendingSongs: parseSongs(findSection(/^trending songs$/i), 365, 'trending'),
    };
  } catch {
    return empty;
  }
}

const HOME_FEED_CACHE_TTL_MS = 30 * 60 * 1000;
let homeFeedCache: {ts: number; data: Record<string, unknown>} | null = null;
const inFlightHomeFeed = new SafeInFlightMap<Record<string, unknown>>();

async function buildHomeFeedSmart(): Promise<Record<string, unknown>> {
  if (homeFeedCache && Date.now() - homeFeedCache.ts < HOME_FEED_CACHE_TTL_MS) {
    return homeFeedCache.data;
  }

  let pending = inFlightHomeFeed.get('home:v5');
  if (!pending) {
    pending = (async () => {
      // Primary live editorial source: Apple Music /us/new SSR hub (~360ms, 100% live Best New Songs,
      // New This Week, Recent Releases, Trending Songs) paired with sub-300ms Deezer Global/FR charts.
      const [appleHub, deezerTrending, deezerGlobalTop100, deezerFrTop, deezerAlbums] =
        await Promise.all([
          fetchAppleMusicNewHub(),
          fetchDeezerTrendingTracks(25),
          fetchDeezerPlaylistTracks('3155776842', 30),
          fetchDeezerPlaylistTracks('1109890291', 25),
          fetchDeezerChartAlbums(20),
          enrichTracksWithCovers(CURATED_TRACKS, 700),
        ]);

      // Resilience fallback ONLY if Apple Music hub was unavailable or sparse
      let fallbackSongs: RankedChartTrack[] = [];
      let fallbackAlbums: RankedChartAlbum[] = [];
      if (
        appleHub.bestNewSongs.length < 10 ||
        appleHub.newThisWeek.length < 8 ||
        appleHub.recentReleases.length < 8
      ) {
        const [aSongs, aAlbs, iSongs, iAlbs] = await Promise.all([
          fetchAppleMarketingSongsByCountry('us', 50),
          fetchAppleMarketingAlbumsByCountry('us', 50),
          fetchItunesTopSongs(35),
          fetchItunesTopAlbums(25),
        ]);
        fallbackSongs = aSongs.length >= 12 ? aSongs : [...aSongs, ...iSongs];
        fallbackAlbums = aAlbs.length >= 12 ? aAlbs : [...aAlbs, ...iAlbs];
      }

      const base = buildHomeFeed();

      // 1. BEST NEW SONGS — Official Apple Music "Best New Songs" editorial picks (20 tracks),
      //    enforcing artist diversity (max 1 per artist in Top 12) + zero holiday catalog.
      const bestNewSongs: TrackItem[] = [];
      const overflowSongs: TrackItem[] = [];
      const seenSongKeys = new Set<string>();
      const artistCounts = new Map<string, number>();

      const pushSongDiverse = (t: TrackItem) => {
        const k = `${normalizeText(t.artist)}::${normalizeText(t.title)}`;
        if (seenSongKeys.has(k)) return;
        seenSongKeys.add(k);
        const aKey = primaryArtistKey(t.artist);
        const c = artistCounts.get(aKey) ?? 0;
        if (c === 0 && bestNewSongs.length < 24) {
          artistCounts.set(aKey, 1);
          bestNewSongs.push(t);
        } else if (c < 2) {
          artistCounts.set(aKey, c + 1);
          overflowSongs.push(t);
        }
      };

      for (const t of appleHub.bestNewSongs) pushSongDiverse(t);
      for (const e of fallbackSongs) {
        if (bestNewSongs.length >= 24) break;
        if (isSeasonalHolidayCatalog(e.track.title, e.ageDays) || e.ageDays > 180) continue;
        pushSongDiverse(e.track);
      }
      for (const t of [...overflowSongs, ...deezerGlobalTop100, ...deezerTrending]) {
        if (bestNewSongs.length >= 24) break;
        const k = `${normalizeText(t.artist)}::${normalizeText(t.title)}`;
        if (seenSongKeys.has(k)) continue;
        seenSongKeys.add(k);
        bestNewSongs.push(t);
      }

      // 2. NEW THIS WEEK (up to 16 cards) — Live Apple Music "New This Week" editorial carousel
      const newThisWeek: AlbumResult[] = [];
      const newWeekKeys = new Set<string>();
      for (const alb of appleHub.newThisWeek) {
        if (newThisWeek.length >= 16) break;
        const k = canonicalAlbumDedupeKey(alb.artist, alb.title);
        if (newWeekKeys.has(k)) continue;
        newWeekKeys.add(k);
        newThisWeek.push(alb);
      }
      if (newThisWeek.length < 10) {
        for (const entry of fallbackAlbums) {
          if (newThisWeek.length >= 14) break;
          if (isSeasonalHolidayCatalog(entry.album.title, entry.ageDays) || entry.ageDays > 35) continue;
          const k = canonicalAlbumDedupeKey(entry.album.artist, entry.album.title);
          if (newWeekKeys.has(k)) continue;
          newWeekKeys.add(k);
          newThisWeek.push(entry.album);
        }
      }

      // 3. RECENT RELEASES (up to 16 cards) — Live Apple Music "Recent Releases", zero overlap with New This Week
      const recentReleases: AlbumResult[] = [];
      const recentKeys = new Set<string>(newWeekKeys);
      for (const alb of appleHub.recentReleases) {
        if (recentReleases.length >= 16) break;
        const k = canonicalAlbumDedupeKey(alb.artist, alb.title);
        if (recentKeys.has(k)) continue;
        recentKeys.add(k);
        recentReleases.push(alb);
      }
      if (recentReleases.length < 10) {
        for (const entry of fallbackAlbums) {
          if (recentReleases.length >= 14) break;
          if (isSeasonalHolidayCatalog(entry.album.title, entry.ageDays) || entry.ageDays <= 21 || entry.ageDays > 420) continue;
          const k = canonicalAlbumDedupeKey(entry.album.artist, entry.album.title);
          if (recentKeys.has(k)) continue;
          recentKeys.add(k);
          recentReleases.push(entry.album);
        }
        for (const alb of deezerAlbums) {
          if (recentReleases.length >= 14) break;
          const k = canonicalAlbumDedupeKey(alb.artist, alb.title);
          if (recentKeys.has(k)) continue;
          recentKeys.add(k);
          recentReleases.push(alb);
        }
      }

      // 4. TRENDING SOUNDS ("Everyone's Listening") — Apple Music Trending Songs + Deezer Global Top 100 + FR/Maghreb Top
      //    Deduplicated against Best New Songs Top 12 and capped at max 2 tracks per artist.
      const top12Keys = new Set(
        bestNewSongs.slice(0, 12).map((t) => `${normalizeText(t.artist)}::${normalizeText(t.title)}`),
      );
      const trendingTracks: TrackItem[] = [];
      const seenTrending = new Set<string>(top12Keys);
      const trendingArtistCounts = new Map<string, number>();

      const crossRegionViral: TrackItem[] = [];
      const maxLen = Math.max(
        appleHub.trendingSongs.length,
        deezerGlobalTop100.length,
        deezerFrTop.length,
        deezerTrending.length,
      );
      for (let i = 0; i < maxLen; i++) {
        if (appleHub.trendingSongs[i]) crossRegionViral.push(appleHub.trendingSongs[i]);
        if (deezerGlobalTop100[i]) crossRegionViral.push(deezerGlobalTop100[i]);
        if (deezerFrTop[i]) crossRegionViral.push(deezerFrTop[i]);
        if (deezerTrending[i]) crossRegionViral.push(deezerTrending[i]);
      }

      for (const t of crossRegionViral) {
        if (trendingTracks.length >= 18) break;
        const k = `${normalizeText(t.artist)}::${normalizeText(t.title)}`;
        if (seenTrending.has(k)) continue;
        const aKey = primaryArtistKey(t.artist);
        const c = trendingArtistCounts.get(aKey) ?? 0;
        if (c >= 2) continue;
        seenTrending.add(k);
        trendingArtistCounts.set(aKey, c + 1);
        trendingTracks.push(t);
      }

      const finalTrending =
        trendingTracks.length >= 6
          ? trendingTracks
          : [...trendingTracks, ...CURATED_TRACKS.slice(0, 12 - trendingTracks.length)];

      // Refresh Home spotlight artwork dynamically from fresh live releases
      const dynamicSpotlights = base.spotlights.map((spot, idx) => {
        if (idx === 1 && newThisWeek[0]?.cover) {
          return {
            ...spot,
            kicker: 'New This Week',
            title: `${newThisWeek[0].title} & Fresh Drops`,
            subtitle: `Featuring ${newThisWeek[0].artist} and this week's top charting studio releases.`,
            cover: newThisWeek[0].cover,
            tracks: bestNewSongs.slice(0, 12),
          };
        }
        return spot;
      });

      const payload = {
        ...base,
        engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.4' : 'a7-engine-compat/2.4',
        spotlights: dynamicSpotlights,
        quickPicks: bestNewSongs.length >= 6 ? bestNewSongs : base.quickPicks,
        newReleases: newThisWeek,
        recentReleases,
        trendingTracks: finalTrending,
        moodMixes: EDITORIAL_MOOD_MIXES,
        updatedAt: new Date().toISOString(),
      };

      homeFeedCache = {ts: Date.now(), data: payload};
      return payload;
    })().finally(() => {
      inFlightHomeFeed.delete('home:v5');
    });
    inFlightHomeFeed.set('home:v5', pending);
  }

  return pending;
}

function buildHomeFeed() {
  const rai = CURATED_TRACKS.filter((t) => t.category === 'rai');
  const energy = CURATED_TRACKS.filter((t) => t.category === 'running' || t.category === 'cardio');
  const chill = CURATED_TRACKS.filter((t) => t.category === 'walking' || t.category === 'focus');

  return {
    engine: 'a7-engine-compat/1.3',
    spotlights: [
      {
        id: 'spotlight-maghreb',
        kicker: 'Featured Essentials',
        title: 'Algerian Raï & Maghreb Pulse',
        subtitle: 'Modern North African anthems for Liquid Glass listening.',
        cover: rai[0]?.thumbnail ?? 'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg',
        accent: '#FA243C',
        seedTrackId: 'sLfqapBIqME',
        tracks: rai,
      },
      {
        id: 'spotlight-cadence',
        kicker: 'A7 Spatial Mix',
        title: 'High-Cadence Electronic',
        subtitle: 'Crisp electronic anthems from the A7 Music catalog.',
        cover: energy[0]?.thumbnail ?? 'https://i.ytimg.com/vi/K4DyBUG242c/hqdefault.jpg',
        accent: '#0071E3',
        seedTrackId: 'K4DyBUG242c',
        tracks: energy,
      },
    ],
    quickPicks: CURATED_TRACKS,
    shelves: [
      {
        id: 'shelf-rai',
        title: 'New This Week',
        subtitle: 'Maghreb & Raï selections',
        tracks: rai,
      },
      {
        id: 'shelf-energy',
        title: 'Recent Releases',
        subtitle: 'Electronic & high-cadence hits',
        tracks: energy,
      },
      {
        id: 'shelf-chill',
        title: 'Focus & Recovery',
        subtitle: 'Atmospheric chill grooves',
        tracks: chill,
      },
    ],
    stations: [
      {
        id: 'station-a7-one',
        title: 'A7 Music 1',
        subtitle: 'Global hits, Raï, and new discoveries',
        mood: 'hits',
        query: 'top music hits 2025 official audio',
        gradient: 'linear-gradient(135deg, #FA243C 0%, #FF375F 50%, #7C3AED 100%)',
        seedVideoId: 'sLfqapBIqME',
      },
      {
        id: 'station-rai',
        title: 'Algiers Night Radio',
        subtitle: 'Continuous Raï & Maghreb urban mix',
        mood: 'rai',
        query: 'Soolking Djalil Palermo Algerian Rai music',
        gradient: 'linear-gradient(135deg, #F97316 0%, #FA243C 55%, #BE123C 100%)',
        seedVideoId: 'vU6qmNxOa44',
      },
      {
        id: 'station-pulse',
        title: 'Cadence Pulse',
        subtitle: 'High-energy electronic & drive',
        mood: 'energy',
        query: 'Elektronomia Cartoon Warriyo NCS electronic',
        gradient: 'linear-gradient(135deg, #0071E3 0%, #2997FF 55%, #4F46E5 100%)',
        seedVideoId: 'K4DyBUG242c',
      },
      {
        id: 'station-glass',
        title: 'Liquid Focus',
        subtitle: 'Ambient chill & studio clarity',
        mood: 'focus',
        query: 'chill electronic ambient study music',
        gradient: 'linear-gradient(135deg, #10B981 0%, #0EA5E9 55%, #0284C7 100%)',
        seedVideoId: 'SHFTHDncw0g',
      },
    ],
  };
}


// ─── Web-Standard Request Handler (Cloudflare Workers + Node Express) ────────

export interface MusicApiOptions {
  rustEngineUrl?: string;
  downloadProxySecret?: string;
}

export interface DirectInlineVideoInfo {
  videoId: string;
  hlsUrl: string | null;
  mp4Url: string | null;
  qualityLabel: string;
  codec: string;
  expiresAtMs: number;
}

const INLINE_VIDEO_PROBE_TTL_MS = 4 * 60 * 1000;
const MAX_INLINE_VIDEO_PROBE_CACHE = 80;
const inlineVideoProbeCache = new Map<string, {ts: number; results: InnerTubePlayerResult[]}>();
const inFlightInlineVideoProbes = new SafeInFlightMap<InnerTubePlayerResult[]>();

async function probeInnerTubeInlineVideoCached(
  videoId: string,
  signal?: AbortSignal,
): Promise<{results: InnerTubePlayerResult[]; reason: string}> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return {results: [], reason: 'invalid_video_id'};
  }

  const hit = inlineVideoProbeCache.get(videoId);
  if (hit && Date.now() - hit.ts < INLINE_VIDEO_PROBE_TTL_MS) {
    return {results: hit.results, reason: 'cached'};
  }

  const pending = inFlightInlineVideoProbes.get(videoId);
  if (pending) {
    const res = await pending;
    return {results: res, reason: res.length > 0 ? 'in_flight_ok' : 'in_flight_empty'};
  }

  let failureReason = 'innertube_empty';
  const work = (async (): Promise<InnerTubePlayerResult[]> => {
    try {
      const {results, lastStatus, lastReason} = await fetchInnerTubePlayerData(videoId, {
        preferInlineVideo: true,
        signal,
      });
      const usable = results.filter((r) => Boolean(r.hlsManifestUrl) || r.formats.length > 0);
      if (usable.length > 0) {
        if (inlineVideoProbeCache.size >= MAX_INLINE_VIDEO_PROBE_CACHE) {
          const oldest = inlineVideoProbeCache.keys().next().value;
          if (oldest !== undefined) inlineVideoProbeCache.delete(oldest);
        }
        inlineVideoProbeCache.set(videoId, {ts: Date.now(), results: usable});
        return usable;
      }
      failureReason = lastStatus
        ? `innertube:${lastStatus}${lastReason ? ` (${lastReason.slice(0, 64)})` : ''}`
        : 'innertube:no_inline_h264_or_hls';
      return [];
    } catch (err) {
      failureReason = `innertube:exception:${err instanceof Error ? err.message.slice(0, 48) : 'unknown'}`;
      return [];
    } finally {
      inFlightInlineVideoProbes.delete(videoId);
    }
  })();

  inFlightInlineVideoProbes.set(videoId, work);
  const results = await work;
  return {
    results,
    reason: results.length > 0 ? 'ok' : failureReason,
  };
}

async function probeAndSignDirectInlineVideo(
  videoId: string,
  clientFp: string,
  fileName: string,
  downloadProxySecret?: string,
  signal?: AbortSignal,
): Promise<{directVideo: DirectInlineVideoInfo | null; reason: string}> {
  const probed = await probeInnerTubeInlineVideoCached(videoId, signal);
  const players = probed.results;
  if (players.length === 0) {
    return {directVideo: null, reason: probed.reason};
  }

  let hlsUrl: string | null = null;
  let mp4Url: string | null = null;
  let qualityLabel = '720p';
  let codec = 'H.264';

  const ttlSeconds = 300;
  const expiresAtMs = Date.now() + ttlSeconds * 1000;

  const hlsOwner = players.find((p) => Boolean(p.hlsManifestUrl));
  if (hlsOwner?.hlsManifestUrl) {
    try {
      assertAllowedMediaUrl(hlsOwner.hlsManifestUrl);
      const hlsToken = await signStreamGrant(
        {
          mode: 'hls_video',
          url: hlsOwner.hlsManifestUrl,
          headers: {
            userAgent: hlsOwner.userAgent,
            referer: 'https://www.youtube.com/',
            origin: 'https://www.youtube.com',
          },
          mimeType: 'application/vnd.apple.mpegurl',
          fileName: fileName || 'A7 Music Video',
          ext: 'm3u8',
          codecLabel: 'H.264 HLS',
          fp: clientFp,
        },
        ttlSeconds,
        downloadProxySecret,
      );
      hlsUrl = `/api/downloads/stream?token=${encodeURIComponent(hlsToken)}&inline=1`;
      codec = 'H.264 HLS';
    } catch {
      // Ignore non-allowlisted HLS manifest
    }
  }

  const rawProgressive: RawStreamCandidate[] = [];
  for (const player of players) {
    const headers = {
      userAgent: player.userAgent,
      referer: 'https://www.youtube.com/',
      origin: 'https://www.youtube.com',
    };
    for (const fmt of player.formats) {
      if (!fmt.url || !fmt.mimeType) continue;
      const baseMime = fmt.mimeType.split(';')[0].trim().toLowerCase();
      const codecsMatch = fmt.mimeType.match(/codecs="([^"]+)"/i);
      rawProgressive.push({
        id: `yt-prog-${player.clientName}-${fmt.itag ?? rawProgressive.length}`,
        itag: fmt.itag,
        url: fmt.url,
        mimeType: baseMime,
        codecs: codecsMatch?.[1],
        width: fmt.width,
        height: fmt.height,
        fps: fmt.fps,
        bitrateBps: fmt.bitrate ?? fmt.averageBitrate,
        contentLength: fmt.contentLength ? Number.parseInt(fmt.contentLength, 10) || 0 : 0,
        hasVideo: baseMime.startsWith('video/'),
        hasAudio: true,
        qualityLabel: fmt.qualityLabel,
        headers,
        source: `innertube:${player.clientName}`,
      });
    }
  }

  const inlineMp4 = selectBestInlineH264Variant(rawProgressive);
  if (inlineMp4?.url) {
    try {
      assertAllowedMediaUrl(inlineMp4.url);
      const mp4Token = await signStreamGrant(
        {
          mode: 'passthrough',
          url: inlineMp4.url,
          headers: inlineMp4.headers,
          mimeType: 'video/mp4',
          fileName: fileName || 'A7 Music Video',
          ext: 'mp4',
          codecLabel: inlineMp4.codec,
          fp: clientFp,
        },
        ttlSeconds,
        downloadProxySecret,
      );
      mp4Url = `/api/downloads/stream?token=${encodeURIComponent(mp4Token)}&inline=1`;
      qualityLabel = inlineMp4.qualityLabel || qualityLabel;
      codec = hlsUrl ? 'H.264 HLS / MP4' : 'H.264 MP4';
    } catch {
      // Ignore signing failure on progressive stream
    }
  }

  if (!hlsUrl && !mp4Url) {
    return {
      directVideo: null,
      reason: `no_signed_h264_or_hls (clients=${players.map((p) => p.clientName).join(',')})`,
    };
  }

  const streamKind = hlsUrl && mp4Url ? 'hls+mp4' : hlsUrl ? 'hls' : 'mp4';
  return {
    directVideo: {
      videoId,
      hlsUrl,
      mp4Url,
      qualityLabel,
      codec,
      expiresAtMs,
    },
    reason: `ok:${streamKind} (${players.map((p) => p.clientName).join(',')})`,
  };
}

interface StreamResolution {
  schemaVersion: string;
  videoId: string;
  engine: string;
  mode: 'direct_audio' | 'hls_audio' | 'youtube_fallback';
  source: string;
  streamUrl: string | null;
  mimeType: string | null;
  qualityLabel: string | null;
  durationSec: number | null;
  backgroundCapable: boolean;
  expiresAtMs: number;
  cached: boolean;
  latencyMs: number;
}

const STREAM_CACHE_TTL_MS = 15 * 60 * 1000;
const STREAM_NEG_TTL_MS = 3 * 60 * 1000;
const MAX_STREAM_CACHE = 400;
const SC_CLIENT_ID_TTL_MS = 25 * 60 * 1000;
const STREAM_CIRCUIT_THRESHOLD = 4;
const STREAM_CIRCUIT_COOLDOWN_MS = 60 * 1000;
const STREAM_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const STREAM_BAD_KEYWORDS = [
  'instrumental',
  'karaoke',
  'remix',
  'remake',
  'rework',
  'edit',
  'flip',
  'mashup',
  'bootleg',
  'slowed',
  'reverb',
  'nightcore',
  'chipmunk',
  'bass',
  '8d',
  'type beat',
  'beat',
  'cover',
  'tribute',
  'acoustic',
  'piano',
  'guitar',
  'violin',
  'orchestral',
  'acapella',
  'capella',
  'speed up',
  'sped up',
  'pitched',
  'loop',
  'teaser',
  'snippet',
  'preview',
  'live',
  'concert',
  'session',
  'freestyle',
  'parody',
  'reaction',
  'tutorial',
  'extended',
  'mix',
  'medley',
];

const streamCache = new Map<string, {ts: number; ttl: number; data: StreamResolution}>();
const inFlightStreams = new SafeInFlightMap<StreamResolution>();
let cachedScClientId: {ts: number; id: string} | null = null;
let streamConsecutiveFailures = 0;
let streamCircuitOpenUntil = 0;

function streamFallback(videoId: string, latencyMs: number, cached = false): StreamResolution {
  return {
    schemaVersion: '2.0',
    videoId,
    engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.0' : 'a7-engine-compat/2.0',
    mode: 'youtube_fallback',
    source: 'youtube-iframe',
    streamUrl: null,
    mimeType: null,
    qualityLabel: null,
    durationSec: null,
    backgroundCapable: false,
    expiresAtMs: 0,
    cached,
    latencyMs,
  };
}

function cleanStreamSearchText(raw: string): string {
  return raw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(
      /\b(official music video|official video|official audio|clip officiel|lyrics|lyric video|hq audio|hd|4k)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

async function getScClientId(forceRefresh = false): Promise<string | null> {
  if (
    !forceRefresh &&
    cachedScClientId &&
    Date.now() - cachedScClientId.ts < SC_CLIENT_ID_TTL_MS
  ) {
    return cachedScClientId.id;
  }

  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3000);
    const homeResp = await fetch('https://soundcloud.com/', {
      signal: ac.signal,
      headers: {'User-Agent': STREAM_BROWSER_UA},
    });
    clearTimeout(t);
    if (!homeResp.ok) return cachedScClientId?.id ?? null;

    const html = await homeResp.text();
    const scripts = Array.from(
      html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g),
    ).map((m) => m[1]);

    for (const scriptUrl of scripts.slice(-4).reverse()) {
      const sAc = new AbortController();
      const sT = setTimeout(() => sAc.abort(), 2600);
      try {
        const jsResp = await fetch(scriptUrl, {
          signal: sAc.signal,
          headers: {'User-Agent': STREAM_BROWSER_UA},
        });
        if (!jsResp.ok) continue;
        const js = await jsResp.text();
        const m = js.match(/client_id\s*:\s*"([a-zA-Z0-9]{20,40})"/);
        if (m?.[1]) {
          cachedScClientId = {ts: Date.now(), id: m[1]};
          return m[1];
        }
      } catch {
        // Try next asset script
      } finally {
        clearTimeout(sT);
      }
    }
  } catch {
    // Fall back to previous client_id if any
  }
  return cachedScClientId?.id ?? null;
}

interface ScTranscoding {
  url?: string;
  snipped?: boolean;
  format?: {protocol?: string; mime_type?: string};
}

interface ScTrackItem {
  title?: string;
  duration?: number;
  policy?: string;
  monetization_model?: string;
  track_authorization?: string;
  user?: {username?: string; verified?: boolean};
  publisher_metadata?: {artist?: string; isrc?: string};
  media?: {transcodings?: ScTranscoding[]};
}

function hasWholeWordOrPhrase(normHaystack: string, keyword: string): boolean {
  const normKw = normalizeText(keyword);
  if (!normKw) return false;
  return ` ${normHaystack} `.includes(` ${normKw} `);
}

/**
 * Strict 5-Gate Track Verification Scorer.
 * Guarantees ZERO wrong-song mismatches: rejects remixes/covers/snippets, enforces full whole-word
 * title token coverage on `item.title` alone, checks reverse precision, enforces artist match with
 * DJ/prefix collision guard (e.g. Khaled != DJ Khaled), and locks duration within tight bounds.
 * Any uncertain candidate is rejected (-9999) so the exact YouTube `videoId` plays instead.
 */
function scoreScTrack(
  item: ScTrackItem,
  targetTitle: string,
  targetArtist: string,
  rawTargetTitle: string,
  targetDurMs: number,
): number {
  const dur = item.duration ?? 0;
  if (dur < 45_000 || item.policy === 'SNIP' || item.policy === 'BLOCK') return -9999;

  const trs = item.media?.transcodings ?? [];
  const hasFullTranscoding = trs.some((tr) => !tr.snipped && Boolean(tr.url));
  if (!hasFullTranscoding) return -9999;

  const scRawTitle = item.title ?? '';
  const scUser = item.user?.username ?? '';
  const scPubArtist = item.publisher_metadata?.artist ?? '';
  const candTitleNorm = normalizeText(scRawTitle);
  const origNorm = normalizeText(`${rawTargetTitle} ${targetArtist}`);

  // Gate 1: Reject remixes, covers, instrumentals, live versions, edits, mashups unless requested
  for (const kw of STREAM_BAD_KEYWORDS) {
    if (hasWholeWordOrPhrase(candTitleNorm, kw) && !hasWholeWordOrPhrase(origNorm, kw)) {
      return -9999;
    }
  }

  // Gate 2: Artist Disambiguation Guard (blocks "DJ Khaled" when user requested "Khaled", etc.)
  if (hasArtistPrefixCollision(targetArtist, `${scRawTitle} ${scUser} ${scPubArtist}`)) {
    return -9999;
  }

  // Gate 3: Strict Duration Lock (blocks 30s previews, DJ sets, and different tracks)
  let durScore = 0;
  if (targetDurMs > 30_000) {
    const diffMs = Math.abs(dur - targetDurMs);
    const diffRatio = diffMs / targetDurMs;
    if (diffMs > 18_000 && diffRatio > 0.1) {
      return -9999;
    }
    if (diffMs <= 6_000) durScore = 130;
    else if (diffMs <= 12_000) durScore = 80;
    else durScore = 25;
  }

  // Separate pure song title tokens from artist tokens so artist name NEVER fakes a title match
  const artistTokens = tokenize(stripFeaturedClause(targetArtist));
  const rawTitleTokens = tokenize(stripFeaturedClause(targetTitle));
  const pureTitleTokens = new Set([...rawTitleTokens].filter((t) => !artistTokens.has(t)));
  const effectiveTitleTokens = pureTitleTokens.size > 0 ? pureTitleTokens : rawTitleTokens;
  if (effectiveTitleTokens.size === 0) return -9999;

  // Clean candidate title (parse "Artist - Title" on SoundCloud too when present)
  const candIdentity = extractMusicIdentity(scRawTitle, scPubArtist || scUser);
  const candFullTitleTokens = tokenize(stripFeaturedClause(stripVideoNoise(scRawTitle)));
  const candPureTitleTokens = new Set(
    [...tokenize(stripFeaturedClause(candIdentity.title))].filter((t) => !artistTokens.has(t)),
  );
  const candTitlePool = candPureTitleTokens.size > 0 ? candPureTitleTokens : candFullTitleTokens;

  // Gate 4: Strict Whole-Word Title Coverage & Reverse Precision (against item.title ONLY)
  let titleHits = 0;
  for (const tok of effectiveTitleTokens) {
    if (candFullTitleTokens.has(tok) || candTitlePool.has(tok)) {
      titleHits++;
    }
  }
  const titleCoverage = titleHits / effectiveTitleTokens.size;
  const requiredTitleCoverage = effectiveTitleTokens.size <= 3 ? 1.0 : 0.85;
  if (titleCoverage < requiredTitleCoverage) {
    return -9999;
  }

  let matchedInCand = 0;
  for (const tok of candTitlePool) {
    if (effectiveTitleTokens.has(tok) || rawTitleTokens.has(tok)) {
      matchedInCand++;
    }
  }
  const reversePrecision = candTitlePool.size > 0 ? matchedInCand / candTitlePool.size : 0;
  if (reversePrecision < 0.58) {
    return -9999;
  }

  // Gate 5: Strict Whole-Word Artist Verification
  let artistScore = 0;
  if (artistTokens.size > 0) {
    const candArtistPool = tokenize(`${scPubArtist} ${scUser} ${candIdentity.artist} ${scRawTitle}`);
    let artistHits = 0;
    for (const tok of artistTokens) {
      if (candArtistPool.has(tok)) artistHits++;
    }
    const artistCoverage = artistHits / artistTokens.size;
    const requiredArtistCoverage = artistTokens.size <= 2 ? 1.0 : 0.8;
    if (artistCoverage < requiredArtistCoverage) {
      return -9999;
    }
    artistScore = Math.round(artistCoverage * 120);
  } else {
    // Without a known artist, require exact phrase match and tight duration to avoid false matches
    const cleanTargetNorm = normalizeText(stripFeaturedClause(targetTitle));
    if (!cleanTargetNorm || !candTitleNorm.includes(cleanTargetNorm)) {
      return -9999;
    }
    if (targetDurMs > 30_000 && Math.abs(dur - targetDurMs) > 10_000) {
      return -9999;
    }
  }

  let score = Math.round(titleCoverage * 160) + Math.round(reversePrecision * 80) + artistScore + durScore;

  const pureTargetPhrase = normalizeText(stripFeaturedClause(targetTitle));
  if (pureTargetPhrase.length >= 3 && candTitleNorm.includes(pureTargetPhrase)) {
    score += 75;
  }
  if (item.user?.verified || item.publisher_metadata?.isrc) {
    score += 45;
  }

  if (trs.some((tr) => tr.format?.protocol === 'progressive' && !tr.snipped)) score += 35;
  else if (
    trs.some(
      (tr) =>
        tr.format?.protocol === 'hls' &&
        (tr.format?.mime_type ?? '').includes('mp4') &&
        !tr.snipped,
    )
  ) {
    score += 28;
  }

  return score;
}

async function resolveStreamUncached(
  videoId: string,
  rawTitle: string,
  rawArtist: string,
  durationSec: number,
  started: number,
): Promise<StreamResolution> {
  const identity = extractMusicIdentity(rawTitle, rawArtist);
  const cleanTitle = cleanStreamSearchText(identity.title);
  const cleanArtist = cleanStreamSearchText(identity.artist);
  if (cleanTitle.length < 2) {
    return streamFallback(videoId, Date.now() - started);
  }

  let cid = await getScClientId(false);
  if (!cid) {
    streamConsecutiveFailures += 1;
    if (streamConsecutiveFailures >= STREAM_CIRCUIT_THRESHOLD) {
      streamCircuitOpenUntil = Date.now() + STREAM_CIRCUIT_COOLDOWN_MS;
    }
    return streamFallback(videoId, Date.now() - started);
  }

  const query =
    cleanArtist.length >= 2 && !cleanTitle.toLowerCase().includes(cleanArtist.toLowerCase())
      ? `${cleanArtist} ${cleanTitle}`
      : cleanTitle;

  const fetchSearch = async (activeCid: string) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 2600);
    try {
      return await fetch(
        `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${encodeURIComponent(activeCid)}&limit=10`,
        {signal: ac.signal, headers: {'User-Agent': STREAM_BROWSER_UA}},
      );
    } finally {
      clearTimeout(t);
    }
  };

  try {
    let resp = await fetchSearch(cid);
    if (resp.status === 401 || resp.status === 403) {
      const refreshed = await getScClientId(true);
      if (!refreshed) {
        return streamFallback(videoId, Date.now() - started);
      }
      cid = refreshed;
      resp = await fetchSearch(cid);
    }
    if (!resp.ok) {
      streamConsecutiveFailures += 1;
      if (streamConsecutiveFailures >= STREAM_CIRCUIT_THRESHOLD) {
        streamCircuitOpenUntil = Date.now() + STREAM_CIRCUIT_COOLDOWN_MS;
      }
      return streamFallback(videoId, Date.now() - started);
    }

    const json = (await resp.json()) as {collection?: ScTrackItem[]};
    const collection = json.collection ?? [];
    const targetDurMs = Math.max(0, durationSec) * 1000;

    let best: {score: number; item: ScTrackItem} | null = null;
    for (const item of collection) {
      const score = scoreScTrack(item, cleanTitle, cleanArtist, rawTitle, targetDurMs);
      if (score >= 280 && (!best || score > best.score)) {
        best = {score, item};
      }
    }

    if (!best) {
      streamConsecutiveFailures = 0;
      return streamFallback(videoId, Date.now() - started);
    }

    const trs = best.item.media?.transcodings ?? [];
    const chosen =
      trs.find((tr) => !tr.snipped && tr.format?.protocol === 'progressive') ??
      trs.find(
        (tr) =>
          !tr.snipped &&
          tr.format?.protocol === 'hls' &&
          (tr.format?.mime_type ?? '').includes('mp4'),
      ) ??
      trs.find((tr) => !tr.snipped && tr.format?.protocol === 'hls');

    if (!chosen?.url) {
      return streamFallback(videoId, Date.now() - started);
    }

    const authParam = best.item.track_authorization
      ? `&track_authorization=${encodeURIComponent(best.item.track_authorization)}`
      : '';
    const rAc = new AbortController();
    const rT = setTimeout(() => rAc.abort(), 2400);
    const streamResp = await fetch(
      `${chosen.url}?client_id=${encodeURIComponent(cid)}${authParam}`,
      {signal: rAc.signal, headers: {'User-Agent': STREAM_BROWSER_UA}},
    );
    clearTimeout(rT);
    if (!streamResp.ok) {
      return streamFallback(videoId, Date.now() - started);
    }

    const streamData = (await streamResp.json()) as {url?: string};
    if (!streamData.url || !streamData.url.startsWith('https://')) {
      return streamFallback(videoId, Date.now() - started);
    }

    streamConsecutiveFailures = 0;
    streamCircuitOpenUntil = 0;

    const isProgressive = chosen.format?.protocol === 'progressive';
    const rawMime = chosen.format?.mime_type ?? 'audio/mp4';

    return {
      schemaVersion: '2.0',
      videoId,
      engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.0' : 'a7-engine-compat/2.0',
      mode: isProgressive ? 'direct_audio' : 'hls_audio',
      source: 'direct-cdn',
      streamUrl: streamData.url,
      mimeType: isProgressive
        ? 'audio/mpeg'
        : rawMime.includes('mp4')
          ? 'application/vnd.apple.mpegurl'
          : rawMime,
      qualityLabel: isProgressive
        ? 'Direct MP3'
        : rawMime.includes('mp4')
          ? 'HQ AAC Stream'
          : 'HQ HLS Audio',
      durationSec: best.item.duration ? Math.round(best.item.duration / 1000) : null,
      backgroundCapable: true,
      expiresAtMs: Date.now() + STREAM_CACHE_TTL_MS,
      cached: false,
      latencyMs: Date.now() - started,
    };
  } catch {
    streamConsecutiveFailures += 1;
    if (streamConsecutiveFailures >= STREAM_CIRCUIT_THRESHOLD) {
      streamCircuitOpenUntil = Date.now() + STREAM_CIRCUIT_COOLDOWN_MS;
    }
    return streamFallback(videoId, Date.now() - started);
  }
}

async function resolveStreamSmart(
  videoId: string,
  title: string,
  artist: string,
  durationSec: number,
  allowYoutubeProxyFallback = true,
): Promise<StreamResolution> {
  const started = Date.now();
  const cleanVid = videoId.trim();
  const key = `${allowYoutubeProxyFallback ? 'v4' : 'v4sc'}:${cleanVid || `${artist.trim().toLowerCase()}::${title.trim().toLowerCase()}`}`;

  const hit = streamCache.get(key);
  if (hit && Date.now() - hit.ts < hit.ttl) {
    return {...hit.data, cached: true, latencyMs: Date.now() - started};
  }

  let pending = inFlightStreams.get(key);
  if (!pending) {
    pending = (async (): Promise<StreamResolution> => {
      let res: StreamResolution =
        Date.now() < streamCircuitOpenUntil
          ? streamFallback(cleanVid, Date.now() - started)
          : await resolveStreamUncached(cleanVid, title, artist, durationSec, started);

      // Zero-Drop Playback Upgrade: if SoundCloud had no strict match, resolve YouTube Direct
      // ANDROID audio proxy (HTTP 206 Range streaming in native <audio> -> ZERO YouTube Error 150!)
      if (!res.streamUrl && allowYoutubeProxyFallback) {
        const direct = await resolveDirectYoutubeAudioEntry(cleanVid, title, artist, durationSec);
        if (direct) {
          const proxyUrl =
            `/api/music/audio-proxy?videoId=${encodeURIComponent(direct.resolvedVideoId)}` +
            `&title=${encodeURIComponent(title)}` +
            `&artist=${encodeURIComponent(artist)}`;
          res = {
            schemaVersion: '2.0',
            videoId: direct.resolvedVideoId,
            engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/2.2' : 'a7-engine-compat/2.2',
            mode: 'direct_audio',
            source: 'youtube-direct-proxy',
            streamUrl: proxyUrl,
            mimeType: 'audio/mp4',
            qualityLabel: direct.bitrateLabel || 'YouTube Direct Audio',
            durationSec: durationSec > 0 ? durationSec : null,
            backgroundCapable: true,
            expiresAtMs: Date.now() + 40 * 60 * 1000,
            cached: false,
            latencyMs: Date.now() - started,
          };
        }
      }

      if (streamCache.size >= MAX_STREAM_CACHE) {
        const oldest = streamCache.keys().next().value;
        if (oldest !== undefined) streamCache.delete(oldest);
      }
      streamCache.set(key, {
        ts: Date.now(),
        ttl: res.streamUrl ? STREAM_CACHE_TTL_MS : STREAM_NEG_TTL_MS,
        data: res,
      });
      return res;
    })().finally(() => {
      inFlightStreams.delete(key);
    });
    inFlightStreams.set(key, pending);
  }

  return pending;
}

// ─── Bulletproof Playable YouTube Mirror Resolver (/api/music/playable) ──────

interface PlayableMirrorsResponse {
  videoId: string;
  query: string;
  candidates: TrackItem[];
  embeddableCount: number;
  latencyMs: number;
  cached: boolean;
}

const PLAYABLE_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const PLAYABLE_NEG_TTL_MS = 5 * 60 * 1000;
const MAX_PLAYABLE_CACHE = 320;
const playableCache = new Map<string, {ts: number; ttl: number; data: PlayableMirrorsResponse}>();
const inFlightPlayable = new SafeInFlightMap<PlayableMirrorsResponse>();

const MIRROR_BAD_KEYWORDS = [
  'remix',
  'remake',
  'cover',
  'karaoke',
  'instrumental',
  '8d audio',
  '8d',
  'slowed',
  'sped up',
  'speed up',
  'nightcore',
  'bass boosted',
  'mashup',
  'reaction',
  'tutorial',
  'piano cover',
  'guitar cover',
  'chipmunk',
  'ringtone',
  'teaser',
  'trailer',
  'interview',
  'podcast',
  'behind the scenes',
  'live at',
  'live performance',
  'concert',
];

async function checkYoutubeEmbeddable(videoId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return false;
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1450);
    const resp = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
      {
        signal: ac.signal,
        headers: {
          'User-Agent': STREAM_BROWSER_UA,
          Accept: 'application/json',
        },
      },
    );
    clearTimeout(t);
    return resp.status === 200;
  } catch {
    return false;
  }
}

const FAN_LYRICS_KEYWORDS = [
  'lyrics',
  'lyric video',
  'lyric',
  'كلمات',
  'بالكلمات',
  'paroles',
  'avec paroles',
  'sous-titres',
  'subtitles',
  'traduction',
  'karaoke',
  'slowed',
  'reverb',
  'nightcore',
  'sped up',
  'speed up',
  'fan made',
  'fan video',
  'amv',
  'letra',
  'letras',
];

const OFFICIAL_VIDEO_TITLE_RE =
  /\b(official\s+music\s+video|official\s+video|clip\s+officiel|video\s+oficial|videoclip\s+oficial|official\s+mv|music\s+video)\b|فيديو\s*كليب|كليب\s*رسمي|فيديو\s*رسمي/i;

const OFFICIAL_AUDIO_ONLY_RE =
  /\b(official\s+audio|audio\s+officiel|full\s+audio|audio\s+only|\(audio\)|\[audio\])\b/i;

function isFanLyricsTitle(rawTitle: string, origNorm: string): boolean {
  const lower = rawTitle.toLowerCase();
  const norm = normalizeText(rawTitle);
  for (const kw of FAN_LYRICS_KEYWORDS) {
    const isArabic = /[\u0600-\u06FF]/.test(kw);
    const matchesCand = isArabic ? lower.includes(kw) : hasWholeWordOrPhrase(norm, kw);
    const matchesOrig = isArabic ? origNorm.includes(kw) : hasWholeWordOrPhrase(origNorm, kw);
    if (matchesCand && !matchesOrig) {
      return true;
    }
  }
  return false;
}

function isOfficialArtistChannelMatch(candArtistRaw: string, targetArtist: string): boolean {
  if (!candArtistRaw || !targetArtist) return false;
  const cleanChannel = normalizeText(
    candArtistRaw
      .replace(/\s*-\s*topic$/i, '')
      .replace(/vevo$/i, '')
      .replace(/\b(official|officiel|officielle|music|tv|channel|records)\b/gi, ' '),
  );
  const cleanTarget = normalizeText(stripFeaturedClause(targetArtist));
  if (!cleanChannel || !cleanTarget) return false;
  if (cleanChannel === cleanTarget) return true;
  if (cleanTarget.length >= 4 && (cleanChannel.includes(cleanTarget) || cleanTarget.includes(cleanChannel))) {
    return true;
  }
  const targetTokens = tokenize(cleanTarget);
  const chanTokens = tokenize(cleanChannel);
  if (targetTokens.size === 0 || chanTokens.size === 0) return false;
  let hits = 0;
  for (const tok of targetTokens) {
    if (chanTokens.has(tok)) hits++;
  }
  return hits / targetTokens.size >= 0.75;
}

function scorePlayableMirror(
  cand: TrackItem,
  targetTitle: string,
  targetArtist: string,
  rawTargetTitle: string,
  targetDurSec: number,
  excludeSet: Set<string>,
  purpose: 'audio' | 'video' = 'audio',
): {score: number; isFanLyrics: boolean; isOfficialVideo: boolean} {
  if (!cand.videoId || excludeSet.has(cand.videoId)) {
    return {score: -9999, isFanLyrics: false, isOfficialVideo: false};
  }
  if (cand.durationSec > 0 && (cand.durationSec < 45 || cand.durationSec > 660)) {
    return {score: -9999, isFanLyrics: false, isOfficialVideo: false};
  }

  const candTitleRaw = cand.title ?? '';
  const candArtistRaw = cand.artist ?? '';
  const candTitleNorm = normalizeText(candTitleRaw);
  const origNorm = normalizeText(`${rawTargetTitle} ${targetArtist}`);
  const fanLyrics = isFanLyricsTitle(candTitleRaw, origNorm);

  // Reject covers/remixes/slowed/live versions unless requested
  for (const kw of MIRROR_BAD_KEYWORDS) {
    if (hasWholeWordOrPhrase(candTitleNorm, kw) && !hasWholeWordOrPhrase(origNorm, kw)) {
      return {score: -9999, isFanLyrics: fanLyrics, isOfficialVideo: false};
    }
  }

  // Reject artist prefix collisions (e.g. DJ Khaled vs Khaled)
  if (targetArtist && hasArtistPrefixCollision(targetArtist, `${candTitleRaw} ${candArtistRaw}`)) {
    return {score: -9999, isFanLyrics: fanLyrics, isOfficialVideo: false};
  }

  // Duration sanity check when duration is known
  let durScore = 0;
  if (targetDurSec > 45 && cand.durationSec > 45) {
    const diff = Math.abs(cand.durationSec - targetDurSec);
    if (diff > Math.max(45, targetDurSec * 0.35)) {
      return {score: -9999, isFanLyrics: fanLyrics, isOfficialVideo: false};
    }
    if (purpose === 'video') {
      // Official video mode: tight ±8s sync match gets highest priority
      if (diff <= 8) durScore = 145;
      else if (diff <= 16) durScore = 75;
      else if (diff <= 28) durScore = 25;
      else durScore = -20;
    } else {
      if (diff <= 8) durScore = 95;
      else if (diff <= 16) durScore = 60;
      else if (diff <= 26) durScore = 25;
      else durScore = 5;
    }
  }

  const artistTokens = tokenize(stripFeaturedClause(targetArtist));
  const rawTitleTokens = tokenize(stripFeaturedClause(targetTitle));
  const pureTitleTokens = new Set([...rawTitleTokens].filter((t) => !artistTokens.has(t)));
  const effectiveTitleTokens = pureTitleTokens.size > 0 ? pureTitleTokens : rawTitleTokens;

  const candIdentity = extractMusicIdentity(candTitleRaw, candArtistRaw);
  const candTitleTokens = tokenize(
    `${stripFeaturedClause(stripVideoNoise(candTitleRaw))} ${stripFeaturedClause(candIdentity.title)}`,
  );

  let titleCoverage = 0;
  if (effectiveTitleTokens.size > 0) {
    let hits = 0;
    for (const tok of effectiveTitleTokens) {
      if (candTitleTokens.has(tok)) hits++;
    }
    titleCoverage = hits / effectiveTitleTokens.size;
    const minReq = effectiveTitleTokens.size <= 3 ? 0.72 : 0.6;
    if (titleCoverage < minReq) {
      return {score: -9999, isFanLyrics: fanLyrics, isOfficialVideo: false};
    }
  } else {
    const cleanTargetNorm = normalizeText(stripFeaturedClause(targetTitle));
    if (!cleanTargetNorm || !candTitleNorm.includes(cleanTargetNorm)) {
      return {score: -9999, isFanLyrics: fanLyrics, isOfficialVideo: false};
    }
    titleCoverage = 1;
  }

  let artistScore = 0;
  if (artistTokens.size > 0) {
    const candArtistPool = tokenize(`${candArtistRaw} ${candIdentity.artist} ${candTitleRaw}`);
    let artistHits = 0;
    for (const tok of artistTokens) {
      if (candArtistPool.has(tok)) artistHits++;
    }
    const artistCoverage = artistHits / artistTokens.size;
    if (artistCoverage < 0.5) {
      // Allow only if exact multi-word song phrase matches cleanly
      const purePhrase = normalizeText(stripFeaturedClause(targetTitle));
      if (purePhrase.length < 6 || !candTitleNorm.includes(purePhrase)) {
        return {score: -9999, isFanLyrics: fanLyrics, isOfficialVideo: false};
      }
    }
    artistScore = Math.round(artistCoverage * 110);
  }

  let score = Math.round(titleCoverage * 165) + artistScore + durScore;

  const lowerTitle = candTitleRaw.toLowerCase();
  const lowerArtist = candArtistRaw.toLowerCase();
  const isTopic = cand.sourceKind === 'art_track' || lowerArtist.includes(' - topic');
  const isVevo = lowerArtist.includes('vevo');
  const channelMatchesArtist = isOfficialArtistChannelMatch(candArtistRaw, targetArtist);
  const hasOfficialVideoTitle = OFFICIAL_VIDEO_TITLE_RE.test(candTitleRaw);
  const isAudioOnlyTitle = OFFICIAL_AUDIO_ONLY_RE.test(candTitleRaw);
  const isOfficialVideo =
    !fanLyrics &&
    !isTopic &&
    !isAudioOnlyTitle &&
    (hasOfficialVideoTitle ||
      cand.sourceKind === 'official_video' ||
      isVevo ||
      channelMatchesArtist);

  if (purpose === 'video') {
    // Strictly prioritize Official Music Videos & Official Artist Channels over fan uploads
    if (channelMatchesArtist && !isTopic) {
      score += 165;
    }
    if (isVevo) {
      score += 135;
    }
    if (hasOfficialVideoTitle) {
      score += 130;
    }
    if (cand.sourceKind === 'official_video') {
      score += 65;
    }
    if (lowerTitle.includes('official visualizer') || lowerTitle.includes('visualizer')) {
      score += 35;
    }
    if (isTopic || isAudioOnlyTitle) {
      // Static audio/topic videos are acceptable only as a fallback when no real clip exists
      score -= 45;
    }
    if (fanLyrics) {
      // Heavy penalty against unofficial fan lyrics/paroles/كلمات channels (e.g. Rikos dz lyrics)
      score -= 320;
    }
  } else {
    // Audio fallback mode: prioritize official Art Track / Topic / Official Audio first
    if (isTopic) {
      score += 70;
    }
    if (isAudioOnlyTitle) {
      score += 52;
    }
    if (channelMatchesArtist) {
      score += 45;
    }
    if (hasOfficialVideoTitle) {
      score += 15;
    }
    if (fanLyrics) {
      score -= 25;
    }
  }

  const purePhrase = normalizeText(stripFeaturedClause(targetTitle));
  if (purePhrase.length >= 3 && candTitleNorm.includes(purePhrase)) {
    score += 65;
  }

  return {score, isFanLyrics: fanLyrics, isOfficialVideo};
}

async function resolvePlayableMirrorsSmart(
  videoId: string,
  rawTitle: string,
  rawArtist: string,
  durationSec: number,
  excludeIds: string[],
  purpose: 'audio' | 'video' = 'audio',
): Promise<PlayableMirrorsResponse> {
  const started = Date.now();
  const identity = extractMusicIdentity(rawTitle, rawArtist);
  const cleanTitle = cleanStreamSearchText(identity.title) || rawTitle.trim();
  const rawCleanArtist = cleanStreamSearchText(identity.artist) || rawArtist.trim();
  const cleanArtist = /^(youtube music|a7 music|various artists|topic)$/i.test(rawCleanArtist)
    ? ''
    : rawCleanArtist;

  const excludeSet = new Set<string>(excludeIds);
  if (purpose === 'audio' && /^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    excludeSet.add(videoId);
  }

  const baseQuery =
    cleanArtist.length >= 2 && !cleanTitle.toLowerCase().includes(cleanArtist.toLowerCase())
      ? `${cleanArtist} ${cleanTitle}`
      : cleanTitle;

  const cacheKey = `${purpose}::${baseQuery.toLowerCase()}::${Math.round(durationSec / 4)}::${[...excludeSet].sort().join(',')}`;
  const hit = playableCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < hit.ttl) {
    return {...hit.data, cached: true, latencyMs: Date.now() - started};
  }

  let pending = inFlightPlayable.get(cacheKey);
  if (!pending) {
    pending = (async (): Promise<PlayableMirrorsResponse> => {
      if (baseQuery.length < 2) {
        return {
          videoId,
          query: baseQuery,
          candidates: [],
          embeddableCount: 0,
          latencyMs: Date.now() - started,
          cached: false,
        };
      }

      // Parallel targeted search: Official Music Video / Clip Officiel in video mode; Official Audio in audio mode
      const [primaryRes, secondaryRes] =
        purpose === 'video'
          ? await Promise.all([
              fetchYoutubeEntities(`${baseQuery} official music video`).catch(() => ({
                songs: [] as TrackItem[],
                channels: [],
                playlists: [],
              })),
              fetchYoutubeEntities(`${baseQuery} clip officiel`).catch(() => ({
                songs: [] as TrackItem[],
                channels: [],
                playlists: [],
              })),
            ])
          : await Promise.all([
              fetchYoutubeEntities(`${baseQuery} official audio`).catch(() => ({
                songs: [] as TrackItem[],
                channels: [],
                playlists: [],
              })),
              fetchYoutubeEntities(baseQuery).catch(() => ({
                songs: [] as TrackItem[],
                channels: [],
                playlists: [],
              })),
            ]);

      const merged = new Map<string, TrackItem>();
      for (const s of [...primaryRes.songs, ...secondaryRes.songs]) {
        if (s.videoId && !excludeSet.has(s.videoId) && !merged.has(s.videoId)) {
          merged.set(s.videoId, s);
        }
      }

      const rankPool = (pool: Iterable<TrackItem>) => {
        const out: {
          score: number;
          track: TrackItem;
          isFanLyrics: boolean;
          isOfficialVideo: boolean;
        }[] = [];
        for (const cand of pool) {
          const evalRes = scorePlayableMirror(
            cand,
            cleanTitle,
            cleanArtist,
            rawTitle,
            durationSec,
            excludeSet,
            purpose,
          );
          if (evalRes.score >= 120) {
            out.push({
              score: evalRes.score,
              track: cand,
              isFanLyrics: evalRes.isFanLyrics,
              isOfficialVideo: evalRes.isOfficialVideo,
            });
          }
        }
        out.sort((a, b) => b.score - a.score);
        return out;
      };

      let scored = rankPool(merged.values());

      // Broad fallback query for regional/Arabic/French songs when strict queries yield few official matches
      const hasStrongOfficial = scored.some((x) => x.isOfficialVideo && !x.isFanLyrics);
      if (scored.length < 3 || (purpose === 'video' && !hasStrongOfficial)) {
        const broadRes = await fetchYoutubeEntities(baseQuery).catch(() => ({
          songs: [] as TrackItem[],
          channels: [],
          playlists: [],
        }));
        for (const s of broadRes.songs) {
          if (s.videoId && !excludeSet.has(s.videoId) && !merged.has(s.videoId)) {
            merged.set(s.videoId, s);
          }
        }
        scored = rankPool(merged.values());
      }

      // In video mode, strictly drop unofficial fan-lyrics videos whenever ANY clean/official candidate exists
      if (purpose === 'video') {
        const officialOnly = scored.filter((x) => x.isOfficialVideo && !x.isFanLyrics);
        const nonFanLyrics = scored.filter((x) => !x.isFanLyrics);
        if (officialOnly.length > 0) {
          scored = [...officialOnly, ...nonFanLyrics.filter((x) => !x.isOfficialVideo)];
        } else if (nonFanLyrics.length > 0) {
          scored = nonFanLyrics;
        }
      }

      const topProbe = scored.slice(0, 6);
      if (purpose === 'video') {
        // Primary video stage uses direct H.264 HTML5 <video>, so NEVER demote an Official Music Video
        // below an unofficial upload due to YouTube iframe embed restrictions (VEVO Error 150).
        const finalCandidates = topProbe.map((entry) => entry.track).slice(0, 5);
        const result: PlayableMirrorsResponse = {
          videoId,
          query: baseQuery,
          candidates: finalCandidates,
          embeddableCount: finalCandidates.length,
          latencyMs: Date.now() - started,
          cached: false,
        };
        if (playableCache.size >= MAX_PLAYABLE_CACHE) {
          const oldest = playableCache.keys().next().value;
          if (oldest !== undefined) playableCache.delete(oldest);
        }
        playableCache.set(cacheKey, {
          ts: Date.now(),
          ttl: finalCandidates.length > 0 ? PLAYABLE_CACHE_TTL_MS : PLAYABLE_NEG_TTL_MS,
          data: result,
        });
        return result;
      }

      // Audio iframe fallback: parallel oEmbed verification on top 6 candidates to confirm web embedding
      const embedChecks = await Promise.all(
        topProbe.map(async (entry) => ({
          entry,
          embeddable: await checkYoutubeEmbeddable(entry.track.videoId),
        })),
      );

      const verifiedEmbeddable = embedChecks
        .filter((x) => x.embeddable)
        .map((x) => x.entry.track);
      const fallbackUnchecked = embedChecks
        .filter((x) => !x.embeddable)
        .map((x) => x.entry.track);

      // Prefer embeddable-verified mirrors exclusively when available, else fall back to top scored
      const finalCandidates = (
        verifiedEmbeddable.length > 0 ? verifiedEmbeddable : fallbackUnchecked
      ).slice(0, 5);

      const result: PlayableMirrorsResponse = {
        videoId,
        query: baseQuery,
        candidates: finalCandidates,
        embeddableCount: verifiedEmbeddable.length,
        latencyMs: Date.now() - started,
        cached: false,
      };

      if (playableCache.size >= MAX_PLAYABLE_CACHE) {
        const oldest = playableCache.keys().next().value;
        if (oldest !== undefined) playableCache.delete(oldest);
      }
      playableCache.set(cacheKey, {
        ts: Date.now(),
        ttl: finalCandidates.length > 0 ? PLAYABLE_CACHE_TTL_MS : PLAYABLE_NEG_TTL_MS,
        data: result,
      });

      return result;
    })().finally(() => {
      inFlightPlayable.delete(cacheKey);
    });

    inFlightPlayable.set(cacheKey, pending);
  }

  return pending;
}

// ─── Raw Master YouTube Audio Download Engine (/api/music/download) ──────────
// Inspired by A7 Music iPhone `streamProbeService.ts` — 3-tier extraction:
//   Tier 1: YouTube InnerTube (ANDROID + IOS raw adaptive master: AAC-LC M4A / 48kHz Opus)
//   Tier 2: Strict-Verified SoundCloud Direct MP3 / HLS-AAC Stream Assembler
//   Tier 3: Piped / Invidious public raw audio fallback
// Zero-copy streamed straight to the user's PC storage (NEVER stored on cloud DB).

interface MasterAudioCandidate {
  url: string;
  ext: 'm4a' | 'webm' | 'mp3' | 'mp4';
  mimeType: string;
  codecLabel: string;
  bitrateLabel: string;
  bitrateBps: number;
  contentLength: number;
  source: 'youtube-master' | 'youtube-direct' | 'soundcloud-direct' | 'soundcloud-hls' | 'piped-master';
  userAgent: string;
  isHls?: boolean;
  needsPast1MbCheck?: boolean;
}

const YT_DL_VISIONOS_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const YT_DL_IOS_UA =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
const YT_DL_ANDROID_UA =
  'com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US; Pixel 8 Pro) gzip';
const YT_DL_PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
];
const YT_DL_INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
];

let cachedYtDlSession: {apiKey: string; visitorData: string; ts: number} | null = null;
let cachedFastVisitorData: {visitorData: string; ts: number} | null = null;

/** Fast 2.5 KB visitorData probe (`sw.js_data`), cached 10 min -> unlocks VISIONOS 1.02 4K/HD + pure 140 M4A! */
async function fetchFastVisitorData(): Promise<string> {
  if (cachedFastVisitorData && Date.now() - cachedFastVisitorData.ts < 10 * 60 * 1000) {
    return cachedFastVisitorData.visitorData;
  }
  if (cachedYtDlSession?.visitorData && Date.now() - cachedYtDlSession.ts < 15 * 60 * 1000) {
    return cachedYtDlSession.visitorData;
  }
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3200);
    const resp = await fetch('https://www.youtube.com/sw.js_data', {
      signal: ac.signal,
      headers: {'User-Agent': STREAM_BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9'},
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
    // Fall through to cached or watch session
  }
  return cachedFastVisitorData?.visitorData ?? cachedYtDlSession?.visitorData ?? '';
}

async function checkEdgeTailReachable(url: string, ua: string, contentLength: number): Promise<boolean> {
  const off = contentLength > 32_768 ? Math.floor(contentLength * 0.85) : 1_100_000;
  const end = contentLength > 0 ? Math.min(off + 4095, contentLength - 1) : off + 4095;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 2400);
  try {
    const resp = await fetch(url, {
      signal: ac.signal,
      headers: {'User-Agent': ua, Range: `bytes=${off}-${end}`},
    });
    clearTimeout(t);
    return resp.status === 206 || resp.status === 200;
  } catch {
    clearTimeout(t);
    return false;
  }
}

async function fetchYtDownloadSession(videoId: string): Promise<{apiKey: string; visitorData: string} | null> {
  if (cachedYtDlSession && Date.now() - cachedYtDlSession.ts < 15 * 60 * 1000) {
    return cachedYtDlSession;
  }
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 4000);
    const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: ac.signal,
      headers: {'User-Agent': STREAM_BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9'},
    });
    clearTimeout(t);
    if (!resp.ok) return cachedYtDlSession;
    const html = await resp.text();
    const apiKey = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)?.[1];
    const visitorData = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/)?.[1] ?? '';
    if (apiKey) {
      cachedYtDlSession = {apiKey, visitorData, ts: Date.now()};
      return cachedYtDlSession;
    }
  } catch {
    // Ignore session fallback error
  }
  return cachedYtDlSession;
}

interface YtAdaptiveAudioFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  audioSampleRate?: string;
  contentLength?: string;
}

function rankYoutubeAudioFormats(
  formats: YtAdaptiveAudioFormat[],
  preferredFormat: 'm4a' | 'opus',
  ua: string,
): MasterAudioCandidate[] {
  const valid = formats.filter(
    (f) =>
      typeof f?.url === 'string' &&
      f.url.startsWith('http') &&
      !f.url.includes('.m3u8') &&
      (f.mimeType ?? '').toLowerCase().startsWith('audio/'),
  );
  if (valid.length === 0) return [];

  const mapped: MasterAudioCandidate[] = valid.map((f) => {
    const rawMime = (f.mimeType ?? 'audio/mp4').toLowerCase();
    const isOpus = rawMime.includes('webm') || rawMime.includes('opus');
    const ext: 'm4a' | 'webm' = isOpus ? 'webm' : 'm4a';
    const mimeType = isOpus ? 'audio/webm' : 'audio/mp4';
    const bps = Number(f.averageBitrate || f.bitrate || 0);
    const kbps = Math.max(32, Math.round(bps / 1000));
    const srHz = Number.parseInt(f.audioSampleRate ?? (isOpus ? '48000' : '44100'), 10) || (isOpus ? 48000 : 44100);
    const srKhz = srHz >= 48000 ? '48kHz' : srHz >= 44100 ? '44.1kHz' : `${Math.round(srHz / 1000)}kHz`;
    const codecLabel = isOpus ? `Opus ${srKhz}` : `AAC-LC ${srKhz}`;
    const bitrateLabel = isOpus ? `${kbps} kbps Opus` : `${kbps} kbps AAC`;
    const contentLength = Number.parseInt(f.contentLength ?? '0', 10) || 0;

    return {
      url: f.url!,
      ext,
      mimeType,
      codecLabel,
      bitrateLabel,
      bitrateBps: bps,
      contentLength,
      source: 'youtube-master',
      userAgent: ua,
      needsPast1MbCheck: true,
    };
  });

  mapped.sort((a, b) => {
    const aPref = preferredFormat === 'opus' ? (a.ext === 'webm' ? 1 : 0) : a.ext === 'm4a' ? 1 : 0;
    const bPref = preferredFormat === 'opus' ? (b.ext === 'webm' ? 1 : 0) : b.ext === 'm4a' ? 1 : 0;
    if (aPref !== bPref) return bPref - aPref;
    return b.bitrateBps - a.bitrateBps;
  });

  return mapped;
}

interface YtMuxedFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  audioSampleRate?: string;
  contentLength?: string;
}

function extractYoutubeDirectMuxed(
  formats: YtMuxedFormat[],
  ua: string,
): MasterAudioCandidate[] {
  const valid = formats.filter(
    (f) => typeof f?.url === 'string' && f.url.startsWith('http') && !f.url.includes('.m3u8'),
  );
  if (valid.length === 0) return [];
  const sorted = [...valid].sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  return sorted.slice(0, 2).map((f) => {
    const srHz = Number.parseInt(f.audioSampleRate ?? '44100', 10) || 44100;
    const srKhz = srHz >= 44100 ? '44.1kHz' : `${Math.round(srHz / 1000)}kHz`;
    const isHd = f.itag === 22;
    return {
      url: f.url!,
      ext: 'mp4',
      mimeType: 'video/mp4',
      codecLabel: `YouTube AAC-LC ${srKhz}`,
      bitrateLabel: isHd ? '192 kbps AAC' : 'YouTube AAC Master',
      bitrateBps: isHd ? 192000 : 128000,
      contentLength: Number.parseInt(f.contentLength ?? '0', 10) || 0,
      source: 'youtube-direct',
      userAgent: ua,
      needsPast1MbCheck: false,
    };
  });
}

async function extractYoutubeMasterAudio(
  videoId: string,
  preferredFormat: 'm4a' | 'opus',
): Promise<{adaptive: MasterAudioCandidate[]; directMuxed: MasterAudioCandidate[]}> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return {adaptive: [], directMuxed: []};

  const runPass = async (session: {apiKey?: string; visitorData?: string} | null) => {
    const endpoint = session?.apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(session.apiKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

    const clients: {
      priority: number;
      clientName: string;
      clientVersion: string;
      clientNameId: string;
      ua: string;
      extra: Record<string, unknown>;
      needsVisitor?: boolean;
    }[] = [
      {
        priority: 0,
        clientName: 'VISIONOS',
        clientVersion: '1.02',
        clientNameId: '101',
        ua: YT_DL_VISIONOS_UA,
        needsVisitor: true,
        extra: {
          deviceMake: 'Apple',
          deviceModel: 'RealityDevice17,1',
          osName: 'visionOS',
          osVersion: '26.5.23O471',
          userAgent: YT_DL_VISIONOS_UA,
        },
      },
      {
        priority: 1,
        clientName: 'ANDROID',
        clientVersion: '20.10.38',
        clientNameId: '3',
        ua: YT_DL_ANDROID_UA,
        extra: {androidSdkVersion: 34},
      },
    ];

    const settled = await Promise.allSettled(
      clients
        .filter((c) => !c.needsVisitor || Boolean(session?.visitorData))
        .map(async (c) => {
          const ac = new AbortController();
          const t = setTimeout(() => ac.abort(), 4500);
          try {
            const headers: Record<string, string> = {
              'Content-Type': 'application/json',
              'User-Agent': c.ua,
              'X-YouTube-Client-Name': c.clientNameId,
              'X-YouTube-Client-Version': c.clientVersion,
              Origin: 'https://www.youtube.com',
            };
            if (session?.visitorData) {
              headers['X-Goog-Visitor-Id'] = session.visitorData;
            }
            const resp = await fetch(endpoint, {
              method: 'POST',
              signal: ac.signal,
              headers,
              body: JSON.stringify({
                videoId,
                context: {
                  client: {
                    clientName: c.clientName,
                    clientVersion: c.clientVersion,
                    hl: 'en',
                    gl: 'US',
                    ...c.extra,
                    ...(session?.visitorData ? {visitorData: session.visitorData} : {}),
                  },
                },
                contentCheckOk: true,
                racyCheckOk: true,
              }),
            });
            if (!resp.ok) {
              return {
                priority: c.priority,
                adaptive: [] as MasterAudioCandidate[],
                directMuxed: [] as MasterAudioCandidate[],
              };
            }
            const json = (await resp.json()) as {
              streamingData?: {
                adaptiveFormats?: YtAdaptiveAudioFormat[];
                formats?: YtMuxedFormat[];
              };
            };
            const adaptive = rankYoutubeAudioFormats(
              json.streamingData?.adaptiveFormats ?? [],
              preferredFormat,
              c.ua,
            );
            const directMuxed = extractYoutubeDirectMuxed(json.streamingData?.formats ?? [], c.ua);
            return {priority: c.priority, adaptive, directMuxed};
          } finally {
            clearTimeout(t);
          }
        }),
    );

    const groups: {
      priority: number;
      adaptive: MasterAudioCandidate[];
      directMuxed: MasterAudioCandidate[];
    }[] = [];
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        groups.push(s.value);
      }
    }
    groups.sort((a, b) => a.priority - b.priority);
    return {
      adaptive: groups.flatMap((g) => g.adaptive),
      directMuxed: groups.flatMap((g) => g.directMuxed),
    };
  };

  // Fast pass with cached 2.5KB sw.js_data visitorData (unlocks VISIONOS 1.02 pure 140 M4A!)
  const vd = await fetchFastVisitorData();
  const direct = await runPass(vd ? {visitorData: vd} : null);
  if (direct.adaptive.length > 0 || direct.directMuxed.length > 0) {
    return direct;
  }

  const session = await fetchYtDownloadSession(videoId);
  if (session) {
    return runPass(session);
  }
  return {adaptive: [], directMuxed: []};
}

async function extractPipedFallbackAudio(
  videoId: string,
  preferredFormat: 'm4a' | 'opus',
): Promise<MasterAudioCandidate[]> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return [];

  const pipedTasks = YT_DL_PIPED_INSTANCES.map(async (inst): Promise<MasterAudioCandidate[]> => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3200);
    try {
      const resp = await fetch(`${inst}/streams/${encodeURIComponent(videoId)}`, {
        signal: ac.signal,
        headers: {Accept: 'application/json', 'User-Agent': STREAM_BROWSER_UA},
      });
      if (!resp.ok) throw new Error('piped non-ok');
      const data = (await resp.json()) as {
        audioStreams?: {url?: string; mimeType?: string; bitrate?: number; contentLength?: number}[];
      };
      const mapped = rankYoutubeAudioFormats(
        (data.audioStreams ?? []).map((s) => ({
          url: s.url,
          mimeType: s.mimeType,
          bitrate: s.bitrate,
          contentLength: s.contentLength ? String(s.contentLength) : undefined,
        })),
        preferredFormat,
        STREAM_BROWSER_UA,
      ).map((c) => ({...c, source: 'piped-master' as const}));
      if (mapped.length === 0) throw new Error('empty piped');
      return mapped;
    } finally {
      clearTimeout(t);
    }
  });

  const invTasks = YT_DL_INVIDIOUS_INSTANCES.map(async (inst): Promise<MasterAudioCandidate[]> => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3400);
    try {
      const resp = await fetch(`${inst}/api/v1/videos/${encodeURIComponent(videoId)}`, {
        signal: ac.signal,
        headers: {Accept: 'application/json', 'User-Agent': STREAM_BROWSER_UA},
      });
      if (!resp.ok) throw new Error('inv non-ok');
      const data = (await resp.json()) as {
        adaptiveFormats?: {url?: string; type?: string; bitrate?: string; clen?: string}[];
      };
      const mapped = rankYoutubeAudioFormats(
        (data.adaptiveFormats ?? []).map((s) => ({
          url: s.url,
          mimeType: s.type,
          bitrate: Number(s.bitrate ?? 0),
          contentLength: s.clen,
        })),
        preferredFormat,
        STREAM_BROWSER_UA,
      ).map((c) => ({...c, source: 'piped-master' as const}));
      if (mapped.length === 0) throw new Error('empty inv');
      return mapped;
    } finally {
      clearTimeout(t);
    }
  });

  try {
    return await Promise.any([...pipedTasks, ...invTasks]);
  } catch {
    return [];
  }
}

function sanitizeDownloadFilename(artist: string, title: string, ext: string): string {
  const raw = artist && !title.toLowerCase().includes(artist.toLowerCase())
    ? `${artist} - ${title}`
    : title || 'A7 Music Track';
  const clean = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return `${clean || 'A7 Music Track'}.${ext}`;
}

async function streamAssembledHlsAudio(
  manifestUrl: string,
  candidate: MasterAudioCandidate,
  fileName: string,
  resolvedVideoId: string,
): Promise<Response | null> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5000);
    const mResp = await fetch(manifestUrl, {
      signal: ac.signal,
      headers: {'User-Agent': candidate.userAgent},
    });
    clearTimeout(t);
    if (!mResp.ok) return null;
    const text = await mResp.text();
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const segmentUrls: string[] = [];
    for (const line of lines) {
      if (line.startsWith('#EXT-X-MAP:')) {
        const uriMatch = line.match(/URI="([^"]+)"/);
        if (uriMatch?.[1]) {
          segmentUrls.push(new URL(uriMatch[1], manifestUrl).toString());
        }
      } else if (!line.startsWith('#')) {
        segmentUrls.push(new URL(line, manifestUrl).toString());
      }
    }
    if (segmentUrls.length === 0) return null;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const BATCH = 4;
          for (let i = 0; i < segmentUrls.length; i += BATCH) {
            const batch = segmentUrls.slice(i, i + BATCH);
            const chunks = await Promise.all(
              batch.map(async (segUrl) => {
                const segResp = await fetch(segUrl, {
                  headers: {'User-Agent': candidate.userAgent},
                });
                if (!segResp.ok) throw new Error(`HLS segment ${segResp.status}`);
                return new Uint8Array(await segResp.arrayBuffer());
              }),
            );
            for (const buf of chunks) {
              controller.enqueue(buf);
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_');
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': candidate.mimeType,
        'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Expose-Headers':
          'Content-Length, Content-Disposition, X-A7-Audio-Ext, X-A7-Audio-Codec, X-A7-Audio-Bitrate, X-A7-Audio-Source, X-A7-Resolved-VideoId, X-A7-Audio-Bytes',
        'X-A7-Audio-Ext': candidate.ext,
        'X-A7-Audio-Codec': candidate.codecLabel,
        'X-A7-Audio-Bitrate': candidate.bitrateLabel,
        'X-A7-Audio-Source': candidate.source,
        'X-A7-Resolved-VideoId': resolvedVideoId,
      },
    });
  } catch {
    return null;
  }
}

async function handleAudioDownloadRequest(
  request: Request,
  rawVideoId: string,
  title: string,
  artist: string,
  durationSec: number,
  preferredFormat: 'm4a' | 'opus',
): Promise<Response> {
  const clientRange = request.headers.get('range');
  // 1. Resolve chart-indexed (`resolve:...`) tracks to real verified YouTube videoId
  let resolvedVideoId = rawVideoId.trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId)) {
    const mirrors = await resolvePlayableMirrorsSmart(
      resolvedVideoId,
      title,
      artist,
      durationSec,
      [],
    );
    if (mirrors.candidates[0]?.videoId) {
      resolvedVideoId = mirrors.candidates[0].videoId;
    }
  }

  // 2. Run Tier 1 (VISIONOS + ANDROID pure audio) and Tier 2 (SoundCloud studio audio) IN PARALLEL
  const [ytExtracted, scRes] = await Promise.all([
    /^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId)
      ? extractYoutubeMasterAudio(resolvedVideoId, preferredFormat)
      : Promise.resolve({adaptive: [] as MasterAudioCandidate[], directMuxed: [] as MasterAudioCandidate[]}),
    resolveStreamSmart(resolvedVideoId || rawVideoId, title, artist, durationSec, false),
  ]);

  const pureAudioCandidates: MasterAudioCandidate[] = [];
  const demuxSources: MasterAudioCandidate[] = [...ytExtracted.directMuxed.slice(0, 2)];

  // Layer 1: Pure audio-only YouTube adaptive master (AAC M4A 140 / 48kHz Opus 251)
  pureAudioCandidates.push(...ytExtracted.adaptive.slice(0, 3));

  // Layer 2: Strict-Verified SoundCloud pure studio audio (.m4a AAC / .mp3 Direct)
  if (scRes?.streamUrl) {
    const isHls = scRes.mode === 'hls_audio' || scRes.streamUrl.includes('.m3u8');
    const isMp4 = (scRes.mimeType ?? '').includes('mp4') || (scRes.qualityLabel ?? '').includes('AAC');
    pureAudioCandidates.push({
      url: scRes.streamUrl,
      ext: isMp4 ? 'm4a' : 'mp3',
      mimeType: isMp4 ? 'audio/mp4' : 'audio/mpeg',
      codecLabel: isMp4 ? 'AAC Studio' : 'MP3 Direct',
      bitrateLabel: scRes.qualityLabel || (isMp4 ? 'HQ AAC' : 'HQ MP3'),
      bitrateBps: 192000,
      contentLength: 0,
      source: isHls ? 'soundcloud-hls' : 'soundcloud-direct',
      userAgent: STREAM_BROWSER_UA,
      isHls,
    });
  }

  // Layer 4: If original video returned zero adaptive & no SoundCloud match, try official audio mirror
  if (pureAudioCandidates.length === 0 && demuxSources.length === 0 && title) {
    const mirrors = await resolvePlayableMirrorsSmart(
      resolvedVideoId,
      title,
      artist,
      durationSec,
      /^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId) ? [resolvedVideoId] : [],
    );
    const altVid = mirrors.candidates[0]?.videoId;
    if (altVid) {
      resolvedVideoId = altVid;
      const altYt = await extractYoutubeMasterAudio(altVid, preferredFormat);
      pureAudioCandidates.push(...altYt.adaptive.slice(0, 2));
      demuxSources.push(...altYt.directMuxed.slice(0, 2));
    }
  }

  // Layer 5: Piped / Invidious public pure-audio relay fallback if still empty
  if (pureAudioCandidates.length === 0 && demuxSources.length === 0 && /^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId)) {
    const piped = await extractPipedFallbackAudio(resolvedVideoId, preferredFormat);
    pureAudioCandidates.push(...piped.slice(0, 2));
  }

  // 3. Try PURE AUDIO candidates first (100% audio-only — NEVER video!)
  for (const cand of pureAudioCandidates) {
    if (cand.ext === 'mp4' || cand.mimeType.startsWith('video/')) continue;
    const fileName = sanitizeDownloadFilename(artist, title, cand.ext);

    if (cand.isHls) {
      const hlsResp = await streamAssembledHlsAudio(cand.url, cand, fileName, resolvedVideoId);
      if (hlsResp) return hlsResp;
      continue;
    }

    try {
      // Fast @85% tail probe for YouTube adaptive streams to guarantee full-file reachability
      if (cand.needsPast1MbCheck) {
        const tailOk = await checkEdgeTailReachable(cand.url, cand.userAgent, cand.contentLength);
        if (!tailOk) continue;
      }

      // Convert YouTube DASH fragmented `.m4a` (`itag=140`) into 100% classic standard `.m4a`
      // (`ftyp M4A ` -> `[mdat...]` -> standard `moov`) so Windows 11 Media Player, File Explorer,
      // iTunes, and iPhone show embedded HD cover art, exact 128kbps bitrate, and instant seeking!
      if (cand.ext === 'm4a' && !clientRange && cand.source === 'youtube-master') {
        const stdM4a = await createStandardM4aFromDashResponse(
          cand.url,
          {'User-Agent': cand.userAgent, Accept: '*/*'},
          cand.contentLength,
          fileName,
          {
            'X-A7-Media-Kind': 'audio',
            'X-A7-Audio-Ext': 'm4a',
            'X-A7-Audio-Codec': cand.codecLabel,
            'X-A7-Audio-Bitrate': cand.bitrateLabel,
            'X-A7-Audio-Source': 'edge-std-m4a',
            'X-A7-Delivery': 'edge-std-m4a',
            'X-A7-Resolved-VideoId': resolvedVideoId,
          },
        );
        if (stdM4a) return stdM4a;
      }

      const hdrs: Record<string, string> = {
        'User-Agent': cand.userAgent,
        Accept: '*/*',
      };
      if (clientRange) hdrs['Range'] = clientRange;

      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 11000);
      const upstream = await fetch(cand.url, {signal: ac.signal, headers: hdrs});
      clearTimeout(t);

      if ((!upstream.ok && upstream.status !== 206) || !upstream.body) continue;
      const upstreamType = (upstream.headers.get('content-type') ?? '').toLowerCase();
      if (
        upstreamType.includes('text/html') ||
        upstreamType.includes('application/json') ||
        upstreamType.startsWith('video/')
      ) {
        continue;
      }

      const lenHeader = upstream.headers.get('content-length');
      const totalBytes = lenHeader ? Number.parseInt(lenHeader, 10) : cand.contentLength;
      if (totalBytes > 0 && totalBytes < 40_000 && !clientRange) {
        continue;
      }

      const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_');
      const outHeaders = new Headers({
        'Content-Type': cand.mimeType,
        'Accept-Ranges': 'bytes',
        'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Expose-Headers':
          'Content-Length, Content-Range, Accept-Ranges, Content-Disposition, X-A7-Media-Kind, X-A7-Audio-Ext, X-A7-Audio-Codec, X-A7-Audio-Bitrate, X-A7-Audio-Source, X-A7-Resolved-VideoId, X-A7-Audio-Bytes',
        'X-A7-Media-Kind': 'audio',
        'X-A7-Audio-Ext': cand.ext,
        'X-A7-Audio-Codec': cand.codecLabel,
        'X-A7-Audio-Bitrate': cand.bitrateLabel,
        'X-A7-Audio-Source': cand.source,
        'X-A7-Resolved-VideoId': resolvedVideoId,
      });
      if (totalBytes > 0) {
        outHeaders.set('Content-Length', String(totalBytes));
        outHeaders.set('X-A7-Audio-Bytes', String(cand.contentLength || totalBytes));
      }
      const cr = upstream.headers.get('content-range');
      if (cr) outHeaders.set('Content-Range', cr);

      return new Response(upstream.body, {
        status: upstream.status === 206 ? 206 : 200,
        headers: outHeaders,
      });
    } catch {
      // Try next pure audio candidate
    }
  }

  // 4. Layer 3 (Zero-Transcode Pure `.m4a` Audio Demuxer):
  // Strips 100% of video track from progressive MP4 and emits a genuine `audio/mp4` `.m4a`!
  // NEVER returns a `video/mp4` file for Only Music!
  for (const mux of demuxSources) {
    const fileName = sanitizeDownloadFilename(artist, title, 'm4a');
    try {
      const demuxed = await createDemuxedM4aResponse(
        mux.url,
        {'User-Agent': mux.userAgent, Accept: '*/*'},
        mux.contentLength,
        clientRange,
        fileName,
        {
          'X-A7-Media-Kind': 'audio',
          'X-A7-Audio-Ext': 'm4a',
          'X-A7-Audio-Codec': 'Studio AAC',
          'X-A7-Audio-Bitrate': 'Studio Quality',
          'X-A7-Audio-Source': 'edge-m4a-demux',
          'X-A7-Delivery': 'edge-m4a-demux',
          'X-A7-Resolved-VideoId': resolvedVideoId,
        },
      );
      if (demuxed) return demuxed;
    } catch {
      // Try next demux source
    }
  }

  return jsonResponse(
    {error: 'No pure audio stream was available for this track right now. Please try again.'},
    'no-store',
    502,
  );
}

// ─── Range-Supported Direct YouTube Audio Stream Proxy (/api/music/audio-proxy) ───
// Streams verified ANDROID YouTube master audio straight into native HTML5 `<audio>`
// with full HTTP 206 Partial Content seeking — eliminates YouTube IFrame Error 150 drops!

interface CachedDirectAudioEntry {
  url: string;
  mimeType: string;
  userAgent: string;
  bitrateLabel: string;
  resolvedVideoId: string;
  ts: number;
}

const DIRECT_AUDIO_CACHE_TTL_MS = 45 * 60 * 1000;
const MAX_DIRECT_AUDIO_CACHE = 240;
const directAudioUrlCache = new Map<string, CachedDirectAudioEntry>();
const inFlightDirectAudio = new SafeInFlightMap<CachedDirectAudioEntry | null>();

async function resolveDirectYoutubeAudioEntry(
  rawVideoId: string,
  title: string,
  artist: string,
  durationSec = 0,
  forceRefresh = false,
): Promise<CachedDirectAudioEntry | null> {
  const cleanRaw = rawVideoId.trim();
  const cacheKey = cleanRaw || `${artist.toLowerCase()}::${title.toLowerCase()}`;

  if (!forceRefresh) {
    const hit = directAudioUrlCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < DIRECT_AUDIO_CACHE_TTL_MS) {
      return hit;
    }
  } else {
    directAudioUrlCache.delete(cacheKey);
  }

  let pending = inFlightDirectAudio.get(cacheKey);
  if (!pending) {
    pending = (async (): Promise<CachedDirectAudioEntry | null> => {
      let vid = cleanRaw;
      if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) {
        const mirrors = await resolvePlayableMirrorsSmart(vid, title, artist, durationSec, []);
        vid = mirrors.candidates[0]?.videoId ?? '';
      }
      if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return null;

      let extracted = await extractYoutubeMasterAudio(vid, 'm4a');
      let pick = extracted.directMuxed[0];

      // If VEVO video ciphered its direct muxed format, resolve an official audio/lyrics mirror
      if (!pick && title) {
        const mirrors = await resolvePlayableMirrorsSmart(vid, title, artist, durationSec, [vid]);
        for (const m of mirrors.candidates.slice(0, 2)) {
          const alt = await extractYoutubeMasterAudio(m.videoId, 'm4a');
          if (alt.directMuxed[0]) {
            vid = m.videoId;
            pick = alt.directMuxed[0];
            break;
          }
        }
      }

      if (!pick) return null;

      const entry: CachedDirectAudioEntry = {
        url: pick.url,
        mimeType: 'audio/mp4',
        userAgent: pick.userAgent,
        bitrateLabel: pick.bitrateLabel || 'YouTube AAC Master',
        resolvedVideoId: vid,
        ts: Date.now(),
      };
      if (directAudioUrlCache.size >= MAX_DIRECT_AUDIO_CACHE) {
        const oldest = directAudioUrlCache.keys().next().value;
        if (oldest !== undefined) directAudioUrlCache.delete(oldest);
      }
      directAudioUrlCache.set(cacheKey, entry);
      directAudioUrlCache.set(vid, entry);
      return entry;
    })().finally(() => {
      inFlightDirectAudio.delete(cacheKey);
    });
    inFlightDirectAudio.set(cacheKey, pending);
  }

  return pending;
}

async function handleAudioProxyRequest(
  request: Request,
  videoId: string,
  title: string,
  artist: string,
): Promise<Response> {
  const rangeHeader = request.headers.get('range');
  let entry = await resolveDirectYoutubeAudioEntry(videoId, title, artist, 0, false);
  if (!entry) {
    return jsonResponse({error: 'Audio stream unavailable'}, 'no-store', 502);
  }

  const fetchUpstream = async (target: CachedDirectAudioEntry) => {
    const hdrs: Record<string, string> = {
      'User-Agent': target.userAgent,
      Accept: '*/*',
    };
    if (rangeHeader) {
      hdrs['Range'] = rangeHeader;
    }
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 9000);
    try {
      return await fetch(target.url, {signal: ac.signal, headers: hdrs});
    } finally {
      clearTimeout(t);
    }
  };

  let upstream: Response;
  try {
    upstream = await fetchUpstream(entry);
    if ((upstream.status === 403 || upstream.status === 410) && !request.signal?.aborted) {
      // Signed URL expired — refresh once seamlessly
      const refreshed = await resolveDirectYoutubeAudioEntry(videoId, title, artist, 0, true);
      if (refreshed) {
        entry = refreshed;
        upstream = await fetchUpstream(entry);
      }
    }
  } catch {
    return jsonResponse({error: 'Upstream audio timeout'}, 'no-store', 504);
  }

  if (!upstream.ok && upstream.status !== 206) {
    return jsonResponse({error: `Upstream audio status ${upstream.status}`}, 'no-store', 502);
  }

  const outHeaders = new Headers({
    'Content-Type': entry.mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const cl = upstream.headers.get('content-length');
  const cr = upstream.headers.get('content-range');
  if (cl) outHeaders.set('Content-Length', cl);
  if (cr) outHeaders.set('Content-Range', cr);

  return new Response(upstream.body, {
    status: upstream.status === 206 ? 206 : 200,
    headers: outHeaders,
  });
}

const ALLOWED_ARTWORK_HOSTS = new Set([
  'yt3.googleusercontent.com',
  'yt3.ggpht.com',
  'lh3.googleusercontent.com',
  'i.ytimg.com',
  'is1-ssl.mzstatic.com',
  'is2-ssl.mzstatic.com',
  'is3-ssl.mzstatic.com',
  'is4-ssl.mzstatic.com',
  'is5-ssl.mzstatic.com',
  'cdn-images.dzcdn.net',
  'e-cdns-images.dzcdn.net',
  'e-cdn-images.dzcdn.net',
]);

const MAX_IMG_CACHE_ITEMS = 160;
const MAX_IMG_CACHE_BYTES = 16 * 1024 * 1024;
interface CachedImageEntry {
  bytes: Uint8Array;
  contentType: string;
  etag: string;
  ts: number;
}
const imgBinaryCache = new Map<string, CachedImageEntry>();
let imgBinaryBytes = 0;

function putCachedImage(key: string, entry: CachedImageEntry): void {
  const existing = imgBinaryCache.get(key);
  if (existing) {
    imgBinaryBytes -= existing.bytes.byteLength;
    imgBinaryCache.delete(key);
  }
  while (
    (imgBinaryCache.size >= MAX_IMG_CACHE_ITEMS ||
      imgBinaryBytes + entry.bytes.byteLength > MAX_IMG_CACHE_BYTES) &&
    imgBinaryCache.size > 0
  ) {
    const oldestKey = imgBinaryCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldEntry = imgBinaryCache.get(oldestKey);
    if (oldEntry) imgBinaryBytes -= oldEntry.bytes.byteLength;
    imgBinaryCache.delete(oldestKey);
  }
  imgBinaryCache.set(key, entry);
  imgBinaryBytes += entry.bytes.byteLength;
}

function bytesToHexPrefix(bytes: Uint8Array, maxLen = 12): string {
  const n = Math.min(bytes.byteLength, maxLen);
  let hex = '';
  for (let i = 0; i < n; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Downscales artwork URLs when fetched solely for 36x36 Canvas dominant color extraction.
 * Cuts `/api/music/img` bandwidth by ~95% (from ~80 KB to ~4 KB) with zero color accuracy loss.
 */
function downscaleForColorSampling(parsed: URL): string {
  const host = parsed.hostname;
  let href = parsed.toString();

  if (host.endsWith('mzstatic.com')) {
    href = href.replace(/\/\d+x\d+bb\./i, '/100x100bb.');
    return href;
  }

  if (host.endsWith('dzcdn.net')) {
    href = href.replace(/\/\d+x\d+-/i, '/250x250-');
    return href;
  }

  if (host === 'i.ytimg.com') {
    href = href.replace(
      /\/(maxresdefault|hq720|sddefault|hqdefault)\.jpg(\?.*)?$/i,
      '/mqdefault.jpg',
    );
    return href;
  }

  if (
    host === 'yt3.googleusercontent.com' ||
    host === 'yt3.ggpht.com' ||
    host === 'lh3.googleusercontent.com'
  ) {
    if (/=s\d+/i.test(href)) {
      href = href.replace(/=s\d+/i, '=s96');
    } else if (/=w\d+-h\d+/i.test(href)) {
      href = href.replace(/=w\d+-h\d+/i, '=w96-h96');
    }
    return href;
  }

  return href;
}

function isAllowedOriginHost(hostname: string, requestHost: string): boolean {
  const h = hostname.toLowerCase();
  const reqH = requestHost.toLowerCase();
  if (h === reqH) return true;
  if (h === 'music.a7guide.click' || h.endsWith('.a7guide.click')) return true;
  if (h.endsWith('.pages.dev')) return true;
  if (h === 'localhost' || h === '127.0.0.1') return true;
  return false;
}

function checkClientOriginAllowed(request: Request, reqUrl: URL): boolean {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (!isAllowedOriginHost(parsed.hostname, reqUrl.hostname)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  const referer = request.headers.get('referer');
  if (referer && !origin) {
    try {
      const parsed = new URL(referer);
      if (!isAllowedOriginHost(parsed.hostname, reqUrl.hostname)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

function jsonResponse(
  payload: unknown,
  cacheControl: string,
  status = 200,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

interface EdgeVideoFormatOption {
  id: string;
  itag: number;
  qualityLabel: string;
  displayLabel: string;
  height: number;
  width: number;
  fps: number;
  codec: string;
  container: string;
  bitrateKbps: number;
  estimatedBytes: number;
  hasAudio: boolean;
  requiresMux: boolean;
  verifiedFullFile: boolean;
  deliveryMethod: string;
  recommended: boolean;
}

interface EdgeVideoFormatsResponse {
  engine: string;
  videoId: string;
  resolvedVideoId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnail: string;
  recommendedQuality: string;
  maxVerifiedHeight: number;
  ytdlpAvailable: boolean;
  audioOptions: {
    id: string;
    format: 'm4a' | 'opus';
    label: string;
    codec: string;
    bitrateKbps: number;
    estimatedBytes: number;
    recommended: boolean;
  }[];
  videoOptions: EdgeVideoFormatOption[];
  cached: boolean;
  latencyMs: number;
}

interface EdgeRawYtVideoFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  width?: number;
  height?: number;
  fps?: number;
  qualityLabel?: string;
  contentLength?: string;
}

const VIDEO_FORMATS_CACHE_TTL_MS = 12 * 60 * 1000;
interface EdgeAdaptiveCandidate {
  itag: number;
  url: string;
  ua: string;
  height: number;
  width: number;
  fps: number;
  codec: string;
  container: 'mp4' | 'webm' | 'm4a';
  bitrateBps: number;
  contentLength: number;
  verifiedFullFile: boolean;
}

const videoFormatsCache = new Map<
  string,
  {
    ts: number;
    data: EdgeVideoFormatsResponse;
    muxed: {url: string; ua: string; height: number; fps: number; contentLength: number}[];
    adaptiveVideos: EdgeAdaptiveCandidate[];
    adaptiveAudios: EdgeAdaptiveCandidate[];
  }
>();

function canonicalEdgeVideoHeight(f: {
  height?: number;
  width?: number;
  qualityLabel?: string;
}): number {
  const ql = (f.qualityLabel ?? '').trim();
  const m = ql.match(/^(\d{3,4})p/i);
  if (m) {
    const parsed = Number.parseInt(m[1], 10);
    if (parsed >= 144) return normalizeVideoHeightBucket(parsed);
  }
  const h = f.height || 0;
  const widthEquiv = f.width ? Math.round((f.width * 9) / 16) : 0;
  return normalizeVideoHeightBucket(Math.max(h, widthEquiv));
}

function normalizeVideoHeightBucket(h: number): number {
  if (h >= 2000) return 2160;
  if (h >= 1350) return 1440;
  if (h >= 980) return 1080;
  if (h >= 680) return 720;
  if (h >= 440) return 480;
  if (h >= 320) return 360;
  if (h >= 200) return 240;
  return h;
}

async function probeVideoFormatsEdge(
  rawVideoId: string,
  title: string,
  artist: string,
  durationSec: number,
): Promise<{
  response: EdgeVideoFormatsResponse;
  muxed: {url: string; ua: string; height: number; fps: number; contentLength: number}[];
  adaptiveVideos: EdgeAdaptiveCandidate[];
  adaptiveAudios: EdgeAdaptiveCandidate[];
}> {
  const started = Date.now();
  let resolvedVideoId = rawVideoId.trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId) && (title || artist)) {
    const mirrors = await resolvePlayableMirrorsSmart(resolvedVideoId, title, artist, durationSec, []);
    if (mirrors.candidates[0]?.videoId) {
      resolvedVideoId = mirrors.candidates[0].videoId;
    }
  }

  const cached = videoFormatsCache.get(resolvedVideoId);
  if (cached && Date.now() - cached.ts < VIDEO_FORMATS_CACHE_TTL_MS) {
    return {
      response: {...cached.data, cached: true, latencyMs: Date.now() - started},
      muxed: cached.muxed,
      adaptiveVideos: cached.adaptiveVideos,
      adaptiveAudios: cached.adaptiveAudios,
    };
  }

  let metaTitle = title.trim();
  let metaArtist = artist.trim();
  let metaDur = durationSec;
  let metaThumb = /^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId)
    ? `https://i.ytimg.com/vi/${resolvedVideoId}/hqdefault.jpg`
    : '';

  const muxedOut: {url: string; ua: string; height: number; fps: number; contentLength: number}[] = [];
  const adaptiveVideos: EdgeAdaptiveCandidate[] = [];
  const adaptiveAudios: EdgeAdaptiveCandidate[] = [];
  const seenVidItags = new Set<number>();
  const seenAudItags = new Set<number>();

  if (/^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId)) {
    const queryClient = async (
      clientName: 'VISIONOS' | 'ANDROID' | 'IOS',
      session: {apiKey?: string; visitorData?: string} | null,
    ) => {
      if (clientName === 'VISIONOS' && !session?.visitorData) return null;
      const endpoint = session?.apiKey
        ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(session.apiKey)}&prettyPrint=false`
        : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
      const ua =
        clientName === 'VISIONOS'
          ? YT_DL_VISIONOS_UA
          : clientName === 'IOS'
            ? YT_DL_IOS_UA
            : YT_DL_ANDROID_UA;
      const ver = clientName === 'VISIONOS' ? '1.02' : clientName === 'IOS' ? '20.10.4' : '20.10.38';
      const cid = clientName === 'VISIONOS' ? '101' : clientName === 'IOS' ? '5' : '3';
      const extra =
        clientName === 'VISIONOS'
          ? {
              deviceMake: 'Apple',
              deviceModel: 'RealityDevice17,1',
              osName: 'visionOS',
              osVersion: '26.5.23O471',
              userAgent: YT_DL_VISIONOS_UA,
            }
          : clientName === 'IOS'
            ? {deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82'}
            : {androidSdkVersion: 34};
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 4500);
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'User-Agent': ua,
          'X-YouTube-Client-Name': cid,
          'X-YouTube-Client-Version': ver,
          Origin: 'https://www.youtube.com',
        };
        if (session?.visitorData) headers['X-Goog-Visitor-Id'] = session.visitorData;
        const resp = await fetch(endpoint, {
          method: 'POST',
          signal: ac.signal,
          headers,
          body: JSON.stringify({
            videoId: resolvedVideoId,
            context: {
              client: {
                clientName,
                clientVersion: ver,
                hl: 'en',
                gl: 'US',
                ...extra,
                ...(session?.visitorData ? {visitorData: session.visitorData} : {}),
              },
            },
            contentCheckOk: true,
            racyCheckOk: true,
          }),
        });
        if (!resp.ok) return null;
        return {ua, isVisionOs: clientName === 'VISIONOS', json: (await resp.json()) as Record<string, unknown>};
      } catch {
        return null;
      } finally {
        clearTimeout(t);
      }
    };

    const collect = (
      res: {ua: string; isVisionOs: boolean; json: Record<string, unknown>} | null,
    ) => {
      if (!res) return;
      const details = res.json['videoDetails'] as Record<string, unknown> | undefined;
      if (details) {
        if (!metaTitle && typeof details['title'] === 'string') metaTitle = details['title'];
        if (!metaArtist && typeof details['author'] === 'string') {
          metaArtist = details['author'].replace(/\s*-\s*Topic$/i, '').trim();
        }
        if (metaDur === 0 && typeof details['lengthSeconds'] === 'string') {
          metaDur = Number.parseInt(details['lengthSeconds'], 10) || 0;
        }
      }
      const sd = res.json['streamingData'] as
        | {formats?: EdgeRawYtVideoFormat[]; adaptiveFormats?: EdgeRawYtVideoFormat[]}
        | undefined;
      for (const f of sd?.formats ?? []) {
        if (typeof f.url === 'string' && f.url.startsWith('http') && !f.url.includes('.m3u8')) {
          const canonH = canonicalEdgeVideoHeight(f) || 360;
          if (!muxedOut.some((m) => m.height === canonH)) {
            muxedOut.push({
              url: f.url,
              ua: res.ua,
              height: canonH,
              fps: f.fps || 30,
              contentLength: Number.parseInt(f.contentLength ?? '0', 10) || 0,
            });
          }
        }
      }
      for (const f of sd?.adaptiveFormats ?? []) {
        if (typeof f.url !== 'string' || !f.url.startsWith('http') || f.url.includes('.m3u8')) continue;
        const m = (f.mimeType ?? '').toLowerCase();
        const itag = f.itag || 0;
        const bps = Number(f.averageBitrate || f.bitrate || 0);
        const clen = Number.parseInt(f.contentLength ?? '0', 10) || 0;
        if (m.startsWith('video/')) {
          // VISIONOS entries are collected first so their verified full-file URLs win every itag slot!
          if (itag > 0 && seenVidItags.has(itag)) continue;
          if (itag > 0) seenVidItags.add(itag);
          const canonH = canonicalEdgeVideoHeight(f);
          const isMp4 = m.includes('mp4');
          const codec = m.includes('avc1')
            ? 'H.264'
            : m.includes('av01')
              ? 'AV1'
              : m.includes('vp9') || m.includes('vp09')
                ? 'VP9'
                : 'MP4';
          adaptiveVideos.push({
            itag,
            url: f.url,
            ua: res.ua,
            height: canonH,
            width: f.width || Math.round((canonH * 16) / 9),
            fps: f.fps || 30,
            codec,
            container: isMp4 ? 'mp4' : 'webm',
            bitrateBps: bps,
            contentLength: clen,
            verifiedFullFile: false,
          });
        } else if (m.startsWith('audio/')) {
          if (itag > 0 && seenAudItags.has(itag)) continue;
          if (itag > 0) seenAudItags.add(itag);
          const isWebm = m.includes('webm') || m.includes('opus');
          adaptiveAudios.push({
            itag,
            url: f.url,
            ua: res.ua,
            height: 0,
            width: 0,
            fps: 0,
            codec: isWebm ? 'Opus 48kHz' : 'AAC-LC',
            container: isWebm ? 'webm' : 'm4a',
            bitrateBps: bps,
            contentLength: clen,
            verifiedFullFile: false,
          });
        }
      }
    };

    const vd = await fetchFastVisitorData();
    const sessionObj = vd ? {visitorData: vd} : null;
    const [visRes, andRes] = await Promise.all([
      queryClient('VISIONOS', sessionObj),
      queryClient('ANDROID', sessionObj),
    ]);
    // Collect VISIONOS FIRST so its HTTP 206 full-file adaptive URLs win every itag!
    collect(visRes);
    collect(andRes);

    if (adaptiveVideos.length === 0 && muxedOut.length === 0) {
      const sess = await fetchYtDownloadSession(resolvedVideoId);
      if (sess) {
        const [vis2, and2] = await Promise.all([
          queryClient('VISIONOS', sess),
          queryClient('ANDROID', sess),
        ]);
        collect(vis2);
        collect(and2);
      }
    }

    // Real parallel @85% tail-byte reachability verification on top MP4 video + 140 audio
    const topVid =
      adaptiveVideos.find((v) => v.container === 'mp4' && v.height >= 1080) ??
      adaptiveVideos.find((v) => v.container === 'mp4' && v.height >= 720) ??
      adaptiveVideos.find((v) => v.container === 'mp4');
    const topAud =
      adaptiveAudios.find((a) => a.itag === 140) ??
      adaptiveAudios.find((a) => a.container === 'm4a');

    const [vidTailOk, audTailOk] = await Promise.all([
      topVid ? checkEdgeTailReachable(topVid.url, topVid.ua, topVid.contentLength) : Promise.resolve(false),
      topAud ? checkEdgeTailReachable(topAud.url, topAud.ua, topAud.contentLength) : Promise.resolve(false),
    ]);

    if (vidTailOk && topVid) {
      for (const v of adaptiveVideos) {
        if (v.ua === topVid.ua && v.contentLength > 0) {
          v.verifiedFullFile = true;
        }
      }
    }
    if (audTailOk && topAud) {
      for (const a of adaptiveAudios) {
        if (a.ua === topAud.ua && a.contentLength > 0) {
          a.verifiedFullFile = true;
        }
      }
    }
  }

  const bestAac = adaptiveAudios
    .filter((a) => a.container === 'm4a')
    .sort((a, b) => Number(b.verifiedFullFile) - Number(a.verifiedFullFile) || b.bitrateBps - a.bitrateBps)[0];
  const bestOpus = adaptiveAudios
    .filter((a) => a.container === 'webm')
    .sort((a, b) => Number(b.verifiedFullFile) - Number(a.verifiedFullFile) || b.bitrateBps - a.bitrateBps)[0];

  const aacKbps = Math.max(128, Math.round((bestAac?.bitrateBps || 128000) / 1000));
  const opusKbps = Math.max(128, Math.round((bestOpus?.bitrateBps || 160000) / 1000));
  const aacBytes = bestAac?.contentLength || (metaDur || 210) * aacKbps * 125;
  const canMuxAudio = Boolean(bestAac?.verifiedFullFile || muxedOut.length > 0);

  // Deduplicate video qualities by canonical resolution bucket (prefer MP4 H.264 <=1080p, AV1 MP4 2K/4K!)
  const byHeight = new Map<number, EdgeVideoFormatOption>();
  for (const m of muxedOut) {
    const h = normalizeVideoHeightBucket(m.height || 360);
    byHeight.set(h, {
      id: `v-${h}-mux`,
      itag: h >= 720 ? 22 : 18,
      qualityLabel: `${h}p`,
      displayLabel: h >= 720 ? `${h}p · HD` : `${h}p · Standard`,
      height: h,
      width: Math.round((h * 16) / 9),
      fps: m.fps || 30,
      codec: 'H.264',
      container: 'mp4',
      bitrateKbps: h >= 720 ? 1500 : 650,
      estimatedBytes: m.contentLength || (metaDur > 0 ? metaDur * (h >= 720 ? 190_000 : 85_000) : 0),
      hasAudio: true,
      requiresMux: false,
      verifiedFullFile: true,
      deliveryMethod: 'direct-mp4',
      recommended: false,
    });
  }

  for (const v of adaptiveVideos) {
    const h = v.height;
    if (h < 240) continue;
    const canMuxThis = v.verifiedFullFile && v.container === 'mp4' && canMuxAudio;
    const existing = byHeight.get(h);
    // Keep direct muxed MP4 at 360p (supports HTTP 206 fast resume), upgrade everything else with verified MP4 fMP4 mux!
    if (existing?.hasAudio && existing.verifiedFullFile) continue;

    const score =
      (canMuxThis ? 500 : 0) +
      (v.container === 'mp4' ? 150 : 0) +
      (h <= 1080 && v.codec === 'H.264' ? 90 : h > 1080 && v.codec === 'AV1' ? 60 : 0) +
      (v.fps >= 50 ? 20 : 0);
    const prevScore = existing
      ? (existing.verifiedFullFile ? 500 : 0) +
        (existing.container === 'mp4' ? 150 : 0) +
        (h <= 1080 && existing.codec === 'H.264' ? 90 : h > 1080 && existing.codec === 'AV1' ? 60 : 0) +
        (existing.fps >= 50 ? 20 : 0)
      : -1;
    if (score <= prevScore) continue;

    const fps = v.fps || 30;
    const qTag = fps >= 50 && h >= 720 ? `${h}p${fps}` : `${h}p`;
    const displayLabel =
      h >= 2160
        ? `${qTag} · 4K Ultra HD`
        : h >= 1440
          ? `${qTag} · 2K QHD`
          : h >= 1080
            ? `${qTag} · Full HD`
            : h >= 720
              ? `${qTag} · HD`
              : h >= 480
                ? `${qTag} · Standard`
                : h >= 360
                  ? `${qTag}`
                  : `${qTag} · Data Saver`;
    const rawVidBytes = v.contentLength || (metaDur > 0 && v.bitrateBps > 0 ? Math.round((v.bitrateBps / 8) * metaDur) : 0);
    const totalEstBytes = rawVidBytes > 0 ? rawVidBytes + aacBytes : 0;

    byHeight.set(h, {
      id: `v-${h}-${v.itag || 0}`,
      itag: v.itag || 0,
      qualityLabel: `${h}p`,
      displayLabel,
      height: h,
      width: v.width,
      fps,
      codec: v.codec,
      container: canMuxThis ? 'mp4' : v.container,
      bitrateKbps: Math.round(v.bitrateBps / 1000),
      estimatedBytes: totalEstBytes,
      hasAudio: false,
      requiresMux: true,
      verifiedFullFile: canMuxThis,
      deliveryMethod: canMuxThis ? 'edge-fmp4-mux' : 'adaptive-limited',
      recommended: false,
    });
  }

  const videoOptions = [...byHeight.values()].sort((a, b) => b.height - a.height);
  const rec =
    videoOptions.find((o) => o.height === 720 && o.verifiedFullFile) ??
    videoOptions.find((o) => o.height === 1080 && o.verifiedFullFile) ??
    videoOptions.find((o) => o.verifiedFullFile) ??
    videoOptions[0];
  if (rec) rec.recommended = true;

  const maxVerifiedHeight = videoOptions
    .filter((o) => o.verifiedFullFile)
    .reduce((m, o) => Math.max(m, o.height), 0);

  const response: EdgeVideoFormatsResponse = {
    engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/3.0' : 'a7-engine-compat/3.0',
    videoId: rawVideoId,
    resolvedVideoId,
    title: metaTitle || title,
    artist: metaArtist || artist,
    durationSec: metaDur,
    thumbnail: metaThumb,
    recommendedQuality: rec?.qualityLabel ?? '720p',
    maxVerifiedHeight,
    ytdlpAvailable: false,
    audioOptions: [
      {
        id: 'audio-m4a',
        format: 'm4a',
        label: 'AAC Master (.m4a)',
        codec: 'AAC-LC + HD Cover',
        bitrateKbps: aacKbps,
        estimatedBytes: aacBytes,
        recommended: true,
      },
      {
        id: 'audio-opus',
        format: 'opus',
        label: 'Opus Raw 48kHz (.webm)',
        codec: 'Opus 48kHz',
        bitrateKbps: opusKbps,
        estimatedBytes: bestOpus?.contentLength || (metaDur || 210) * opusKbps * 125,
        recommended: false,
      },
    ],
    videoOptions,
    cached: false,
    latencyMs: Date.now() - started,
  };

  if (/^[a-zA-Z0-9_-]{11}$/.test(resolvedVideoId) && (muxedOut.length > 0 || adaptiveVideos.length > 0)) {
    if (videoFormatsCache.size > 160) {
      const oldest = videoFormatsCache.keys().next().value;
      if (oldest !== undefined) videoFormatsCache.delete(oldest);
    }
    videoFormatsCache.set(resolvedVideoId, {
      ts: Date.now(),
      data: response,
      muxed: muxedOut,
      adaptiveVideos,
      adaptiveAudios,
    });
  }

  return {response, muxed: muxedOut, adaptiveVideos, adaptiveAudios};
}

async function handleVideoDownloadEdge(
  request: Request,
  rawVideoId: string,
  title: string,
  artist: string,
  durationSec: number,
  requestedQuality: string,
  requestedItag?: number,
): Promise<Response> {
  const {response: formats, muxed, adaptiveVideos, adaptiveAudios} = await probeVideoFormatsEdge(
    rawVideoId,
    title,
    artist,
    durationSec,
  );

  const reqQ = (requestedQuality || 'auto').trim().toLowerCase();
  const targetHeight =
    reqQ === '' || reqQ === 'auto' || reqQ === 'balanced'
      ? 720
      : reqQ === '4k' || reqQ === 'max' || reqQ === 'best'
        ? 2160
        : Number.parseInt(reqQ.replace(/p$/i, ''), 10) || 720;

  // Pick matching verified MP4 adaptive video candidate (honors exact itag OR closest canonical height!)
  const verifiedMp4Videos = adaptiveVideos.filter((v) => v.verifiedFullFile && v.container === 'mp4');
  let chosenAdaptive: EdgeAdaptiveCandidate | undefined;
  if (requestedItag && requestedItag > 0) {
    chosenAdaptive = verifiedMp4Videos.find((v) => v.itag === requestedItag);
  }
  if (!chosenAdaptive && verifiedMp4Videos.length > 0) {
    const ranked = [...verifiedMp4Videos].sort((a, b) => {
      const aExact = a.height === targetHeight ? 1 : 0;
      const bExact = b.height === targetHeight ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      const aLe = a.height <= targetHeight ? 1 : 0;
      const bLe = b.height <= targetHeight ? 1 : 0;
      if (aLe !== bLe) return bLe - aLe;
      const distDiff = Math.abs(a.height - targetHeight) - Math.abs(b.height - targetHeight);
      if (distDiff !== 0) return distDiff;
      const aH264 = targetHeight <= 1080 && a.codec === 'H.264' ? 1 : 0;
      const bH264 = targetHeight <= 1080 && b.codec === 'H.264' ? 1 : 0;
      if (aH264 !== bH264) return bH264 - aH264;
      return b.fps - a.fps;
    });
    chosenAdaptive = ranked[0];
  }

  // Prefer direct muxed MP4 ONLY if user specifically asked for <= muxed height (e.g. 360p)
  // OR if no verified adaptive MP4 exists!
  const bestMux = [...muxed].sort((a, b) => b.height - a.height)[0];
  const useDirectMuxFirst =
    Boolean(bestMux) &&
    (!chosenAdaptive ||
      (requestedItag === 18 || requestedItag === 22) ||
      (reqQ !== 'auto' && targetHeight <= bestMux.height && chosenAdaptive.height <= bestMux.height));

  if (!useDirectMuxFirst && chosenAdaptive) {
    const audioCand =
      adaptiveAudios
        .filter((a) => a.verifiedFullFile && a.container === 'm4a')
        .sort((a, b) => b.bitrateBps - a.bitrateBps)[0] ??
      (bestMux
        ? {
            itag: 18,
            url: bestMux.url,
            ua: bestMux.ua,
            height: 0,
            width: 0,
            fps: 0,
            codec: 'AAC-LC',
            container: 'm4a' as const,
            bitrateBps: 128000,
            contentLength: bestMux.contentLength,
            verifiedFullFile: true,
          }
        : undefined);

    if (audioCand) {
      const qTag = `${chosenAdaptive.height}p`;
      const fileName = sanitizeDownloadFilename(
        artist || formats.artist,
        `${title || formats.title} [${qTag}]`,
        'mp4',
      );
      const muxedResp = await createFragmentedMp4MuxResponse(
        chosenAdaptive.url,
        {'User-Agent': chosenAdaptive.ua, Accept: '*/*'},
        chosenAdaptive.contentLength,
        audioCand.url,
        {'User-Agent': audioCand.ua, Accept: '*/*'},
        audioCand.contentLength,
        fileName,
        {
          'X-A7-Media-Kind': 'video',
          'X-A7-Video-Ext': 'mp4',
          'X-A7-Video-Quality': qTag,
          'X-A7-Requested-Quality': reqQ || 'auto',
          'X-A7-Video-Codec': `${chosenAdaptive.codec} + AAC`,
          'X-A7-Video-Fps': String(chosenAdaptive.fps || 30),
          'X-A7-Delivery': 'edge-std-mp4-mux',
          'X-A7-Resolved-VideoId': formats.resolvedVideoId,
        },
      );
      if (muxedResp) return muxedResp;
    }
  }

  if (!bestMux) {
    return jsonResponse(
      {error: 'No playable video stream available right now.'},
      'no-store',
      502,
    );
  }

  const rangeHeader = request.headers.get('range');
  const hdrs: Record<string, string> = {'User-Agent': bestMux.ua, Accept: '*/*'};
  if (rangeHeader) hdrs['Range'] = rangeHeader;

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 14000);
  try {
    const upstream = await fetch(bestMux.url, {signal: ac.signal, headers: hdrs});
    clearTimeout(t);
    if (!upstream.ok && upstream.status !== 206) {
      return jsonResponse({error: `Upstream video status ${upstream.status}`}, 'no-store', 502);
    }
    const qTag = `${bestMux.height || 360}p`;
    const fileName = sanitizeDownloadFilename(
      artist || formats.artist,
      `${title || formats.title} [${qTag}]`,
      'mp4',
    );
    const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_');
    const outHeaders = new Headers({
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Access-Control-Expose-Headers':
        'Content-Length, Content-Range, Accept-Ranges, Content-Disposition, X-A7-Media-Kind, X-A7-Video-Ext, X-A7-Video-Quality, X-A7-Requested-Quality, X-A7-Video-Codec, X-A7-Video-Fps, X-A7-Delivery, X-A7-Resolved-VideoId, X-A7-Fallback-Reason',
      'X-A7-Media-Kind': 'video',
      'X-A7-Video-Ext': 'mp4',
      'X-A7-Video-Quality': qTag,
      'X-A7-Requested-Quality': reqQ || 'auto',
      'X-A7-Video-Codec': 'H.264 + AAC',
      'X-A7-Video-Fps': String(bestMux.fps || 30),
      'X-A7-Delivery': 'edge-direct-mp4',
      'X-A7-Resolved-VideoId': formats.resolvedVideoId,
    });
    const cl = upstream.headers.get('content-length');
    const cr = upstream.headers.get('content-range');
    if (cl) outHeaders.set('Content-Length', cl);
    if (cr) outHeaders.set('Content-Range', cr);
    if (reqQ && reqQ !== 'auto' && reqQ !== qTag) {
      outHeaders.set('X-A7-Fallback-Reason', 'edge-served-verified-mp4');
    }
    return new Response(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers: outHeaders,
    });
  } catch {
    clearTimeout(t);
    return jsonResponse({error: 'Upstream video timeout'}, 'no-store', 504);
  }
}

async function tryProxyToRustBinary(
  request: Request,
  reqUrl: URL,
  rustEngineUrl?: string,
): Promise<Response | null> {
  const rustBase = rustEngineUrl?.trim().replace(/\/+$/, '');
  if (!rustBase) return null;

  try {
    const targetUrl = `${rustBase}${reqUrl.pathname}${reqUrl.search}`;
    const hdrs: Record<string, string> = {};
    const range = request.headers.get('range');
    if (range) hdrs['Range'] = range;
    const upstream = await fetch(targetUrl, {
      method: 'GET',
      headers: hdrs,
      signal: request.signal,
    });
    if (upstream.ok || upstream.status === 206) {
      const outHeaders = new Headers(upstream.headers);
      outHeaders.set('X-A7-Upstream', 'rust-engine');
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    }
  } catch {
    // Fall back to compatible Edge/Node engine
  }
  return null;
}

async function tryProxyToRust(
  reqUrl: URL,
  rustEngineUrl?: string,
): Promise<Response | null> {
  const rustBase = rustEngineUrl?.trim().replace(/\/+$/, '');
  if (!rustBase) return null;

  try {
    const targetUrl = `${rustBase}${reqUrl.pathname}${reqUrl.search}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const upstream = await fetch(targetUrl, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (upstream.ok) {
      const text = await upstream.text();
      const hasEmptyVideoProbe =
        reqUrl.pathname.endsWith('/video-formats') && text.includes('"videoOptions":[]');
      return new Response(text, {
        status: upstream.status,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': hasEmptyVideoProbe
            ? 'no-store'
            : 'public, max-age=180, s-maxage=900, stale-while-revalidate=3600',
          'X-A7-Upstream': 'rust-engine',
        },
      });
    }
  } catch {
    // Fall back to compatible Edge/Node engine
  }
  return null;
}

export async function handleMusicApiRequest(
  request: Request,
  options?: MusicApiOptions,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse({error: 'Method not allowed'}, 'no-store', 405);
  }

  const reqUrl = new URL(request.url);
  if (!checkClientOriginAllowed(request, reqUrl)) {
    return jsonResponse({error: 'Forbidden origin'}, 'no-store', 403);
  }

  const path = reqUrl.pathname.replace(/\/+$/, '');
  const sp = reqUrl.searchParams;
  const rustUrl = options?.rustEngineUrl;

  if (path === '/api/music/health') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    return jsonResponse(
      {
        status: 'ok',
        schemaVersion: '2.0',
        engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge' : 'a7-engine-compat',
        version: '2.0.0',
        circuitOpen: Date.now() < streamCircuitOpenUntil,
        cacheEntries:
          searchCache.size +
          coverCache.size +
          structuredCache.size +
          artistCache.size +
          albumCache.size +
          playlistCache.size +
          streamCache.size +
          imgBinaryCache.size,
        streamCacheEntries: streamCache.size,
        inFlightRequests:
          inFlightSearches.size +
          inFlightCovers.size +
          inFlightStructured.size +
          inFlightArtist.size +
          inFlightAlbum.size +
          inFlightPlaylist.size +
          inFlightStreams.size,
      },
      'no-cache',
    );
  }

  if (path === '/api/music/home') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const feed = await buildHomeFeedSmart();
    return jsonResponse(
      feed,
      'public, max-age=600, s-maxage=1800, stale-while-revalidate=7200',
    );
  }

  if (path === '/api/music/search') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const q = sp.get('q') ?? '';
    const limitRaw = sp.has('limit') ? Number.parseInt(sp.get('limit') ?? '16', 10) : 16;
    const limit = Number.isNaN(limitRaw) ? 16 : Math.min(Math.max(limitRaw, 1), 30);
    const {tracks, cached} = await searchYouTubeMusic(q, limit);
    return jsonResponse(
      {
        engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/1.4' : 'a7-engine-compat/1.4',
        query: q,
        cached,
        tracks,
      },
      'public, max-age=180, s-maxage=900, stale-while-revalidate=3600',
    );
  }

  if (path === '/api/music/suggest') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const q = (sp.get('q') ?? '').trim();
    const result = await suggestSearchSmart(q);
    return jsonResponse(
      result,
      'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
    );
  }

  if (path === '/api/music/search/structured') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const q = (sp.get('q') ?? '').trim();
    if (!q) {
      return jsonResponse(
        {
          engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/1.4' : 'a7-engine-compat/1.4',
          query: '',
          cached: true,
          latencyMs: 0,
          topResult: null,
          artists: [],
          albums: [],
          playlists: [],
          songs: [],
          videos: [],
        },
        'public, max-age=300, s-maxage=900',
      );
    }
    const result = await searchStructuredSmart(q);
    return jsonResponse(
      result,
      'public, max-age=180, s-maxage=900, stale-while-revalidate=3600',
    );
  }

  if (path === '/api/music/artist') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const name = (sp.get('name') ?? '').trim();
    const channelId = (sp.get('channelId') ?? '').trim() || undefined;
    if (!name) {
      return jsonResponse({error: 'Missing artist name'}, 'no-store', 400);
    }
    const profile = await getArtistProfileSmart(name, channelId);
    return jsonResponse(
      profile,
      'public, max-age=300, s-maxage=1800, stale-while-revalidate=7200',
    );
  }

  if (path === '/api/music/album') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    const collectionId = (sp.get('collectionId') ?? '').trim() || undefined;
    if (!title) {
      return jsonResponse({error: 'Missing album title'}, 'no-store', 400);
    }
    const detail = await getAlbumDetailSmart(title, artist, collectionId);
    return jsonResponse(
      detail,
      'public, max-age=300, s-maxage=1800, stale-while-revalidate=7200',
    );
  }

  if (path === '/api/music/playlist') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const id = (sp.get('id') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const curator = (sp.get('curator') ?? '').trim();
    if (!id && !title) {
      return jsonResponse({error: 'Missing playlist id or title'}, 'no-store', 400);
    }
    const detail = await getPlaylistDetailSmart(id, title, curator);
    return jsonResponse(
      detail,
      'public, max-age=300, s-maxage=1800, stale-while-revalidate=7200',
    );
  }

  if (path === '/api/music/cover') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = sp.get('title') ?? '';
    const artist = sp.get('artist') ?? '';
    if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
      return jsonResponse({error: 'Invalid videoId'}, 'no-store', 400);
    }
    const cover = await resolveCoverSmart(videoId, title, artist);
    return jsonResponse(
      cover,
      'public, max-age=21600, s-maxage=86400, stale-while-revalidate=172800',
    );
  }

  if (path === '/api/music/stream') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    const durRaw = sp.has('durationSec') ? Number.parseInt(sp.get('durationSec') ?? '0', 10) : 0;
    const durationSec = Number.isNaN(durRaw) ? 0 : Math.max(0, Math.min(durRaw, 3600));
    if (!videoId && !title) {
      return jsonResponse({error: 'Missing videoId or title'}, 'no-store', 400);
    }
    const resolved = await resolveStreamSmart(videoId, title, artist, durationSec);
    const cacheHeader = resolved.streamUrl
      ? 'public, max-age=300, s-maxage=600, stale-while-revalidate=900'
      : 'public, max-age=60, s-maxage=120';
    return jsonResponse(resolved, cacheHeader);
  }

  if (path === '/api/music/playable') {
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    const purpose: 'audio' | 'video' =
      (sp.get('purpose') ?? '').trim().toLowerCase() === 'video' ? 'video' : 'audio';
    const includeStreams = sp.get('includeStreams') === '1';
    const durRaw = sp.has('durationSec') ? Number.parseInt(sp.get('durationSec') ?? '0', 10) : 0;
    const durationSec = Number.isNaN(durRaw) ? 0 : Math.max(0, Math.min(durRaw, 3600));
    const excludeRaw = (sp.get('exclude') ?? '').trim();
    const excludeIds = excludeRaw
      ? excludeRaw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => /^[a-zA-Z0-9_-]{6,20}$/.test(s))
          .slice(0, 12)
      : [];
    if (!title && !videoId) {
      return jsonResponse({error: 'Missing title or videoId'}, 'no-store', 400);
    }
    const resolved = await resolvePlayableMirrorsSmart(
      videoId,
      title,
      artist,
      durationSec,
      excludeIds,
      purpose,
    );

    if (includeStreams) {
      const targetVideoId =
        resolved.candidates[0]?.videoId ||
        (/^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : '');
      const clientFp = await computeClientFingerprint(request);
      const safeLabel = [artist, title].filter(Boolean).join(' - ') || 'A7 Music Video';

      const [directResult, audioStream] = await Promise.all([
        targetVideoId
          ? probeAndSignDirectInlineVideo(
              targetVideoId,
              clientFp,
              safeLabel,
              options?.downloadProxySecret,
              request.signal,
            ).catch(() => ({directVideo: null, reason: 'probe_rejected'}))
          : Promise.resolve({directVideo: null, reason: 'no_target_video_id'}),
        resolveStreamSmart(
          /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : targetVideoId,
          title,
          artist,
          durationSec,
        ).catch(() => null),
      ]);

      // Signed stream URLs are IP+UA-bound (`clientFp`), so NEVER allow shared/edge caching.
      return jsonResponse(
        {
          ...resolved,
          directVideo: directResult.directVideo,
          directVideoReason: directResult.reason,
          audioStream,
        },
        'private, no-store',
      );
    }

    const cacheHeader =
      resolved.candidates.length > 0
        ? 'public, max-age=600, s-maxage=3600, stale-while-revalidate=7200'
        : 'public, max-age=60, s-maxage=120';
    return jsonResponse(resolved, cacheHeader);
  }

  if (path === '/api/music/video-formats') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    const durRaw = sp.has('durationSec') ? Number.parseInt(sp.get('durationSec') ?? '0', 10) : 0;
    const durationSec = Number.isNaN(durRaw) ? 0 : Math.max(0, Math.min(durRaw, 43200));
    if (!videoId && !title) {
      return jsonResponse({error: 'Missing videoId or title'}, 'no-store', 400);
    }
    const {response} = await probeVideoFormatsEdge(videoId, title, artist, durationSec);
    return jsonResponse(
      response,
      response.videoOptions.length > 0
        ? 'public, max-age=300, s-maxage=600, stale-while-revalidate=1200'
        : 'no-store',
    );
  }

  if (path === '/api/music/download-video') {
    const proxied = await tryProxyToRustBinary(request, reqUrl, rustUrl);
    if (proxied) return proxied;
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    const durRaw = sp.has('durationSec') ? Number.parseInt(sp.get('durationSec') ?? '0', 10) : 0;
    const durationSec = Number.isNaN(durRaw) ? 0 : Math.max(0, Math.min(durRaw, 43200));
    const quality = (sp.get('quality') ?? 'auto').trim().toLowerCase();
    const itagRaw = sp.has('itag') ? Number.parseInt(sp.get('itag') ?? '0', 10) : 0;
    const requestedItag = !Number.isNaN(itagRaw) && itagRaw > 0 ? itagRaw : undefined;
    if (!videoId && !title) {
      return jsonResponse({error: 'Missing videoId or title'}, 'no-store', 400);
    }
    return handleVideoDownloadEdge(
      request,
      videoId,
      title,
      artist,
      durationSec,
      quality,
      requestedItag,
    );
  }

  if (path === '/api/music/download') {
    const proxied = await tryProxyToRustBinary(request, reqUrl, rustUrl);
    if (proxied) return proxied;
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    const durRaw = sp.has('durationSec') ? Number.parseInt(sp.get('durationSec') ?? '0', 10) : 0;
    const durationSec = Number.isNaN(durRaw) ? 0 : Math.max(0, Math.min(durRaw, 43200));
    const formatParam = (sp.get('format') ?? 'm4a').toLowerCase();
    const preferredFormat: 'm4a' | 'opus' = formatParam === 'opus' ? 'opus' : 'm4a';
    if (!videoId && !title) {
      return jsonResponse({error: 'Missing videoId or title'}, 'no-store', 400);
    }
    return handleAudioDownloadRequest(request, videoId, title, artist, durationSec, preferredFormat);
  }

  if (path === '/api/music/audio-proxy') {
    const videoId = (sp.get('videoId') ?? '').trim();
    const title = (sp.get('title') ?? '').trim();
    const artist = (sp.get('artist') ?? '').trim();
    if (!videoId && !title) {
      return jsonResponse({error: 'Missing videoId or title'}, 'no-store', 400);
    }
    return handleAudioProxyRequest(request, videoId, title, artist);
  }

  if (path === '/api/music/radio') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const seed = sp.get('seed') ?? '';
    const mood = sp.get('mood') ?? 'hits';

    let query: string;
    if (seed.trim()) {
      query = `${seed.trim()} mix music`;
    } else {
      switch (mood) {
        case 'rai':
          query = 'Algerian Rai Soolking Djalil Palermo hits';
          break;
        case 'energy':
          query = 'electronic high energy workout music mix';
          break;
        case 'chill':
          query = 'chill lofi synthwave evening music';
          break;
        case 'focus':
          query = 'deep focus ambient electronic instrumental';
          break;
        default:
          query = 'top pop electronic hits official audio';
          break;
      }
    }

    const {tracks} = await searchYouTubeMusic(query, 14);
    return jsonResponse(
      {
        engine: IS_WORKERS_RUNTIME ? 'a7-cloudflare-edge/1.4' : 'a7-engine-compat/1.4',
        mood,
        seed,
        tracks: tracks.length >= 4 ? tracks : CURATED_TRACKS,
      },
      'public, max-age=180, s-maxage=900, stale-while-revalidate=3600',
    );
  }

  if (path === '/api/music/palette') {
    const proxied = await tryProxyToRust(reqUrl, rustUrl);
    if (proxied) return proxied;
    const id = sp.get('id') ?? 'a7music';
    const category = sp.get('category') ?? 'search';
    return jsonResponse(
      derivePalette(id, category),
      'public, max-age=86400, s-maxage=604800, immutable',
    );
  }

  if (path === '/api/music/img') {
    const rawUrl = (sp.get('url') ?? '').trim();
    if (!rawUrl) {
      return new Response(null, {status: 400});
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return new Response(null, {status: 400});
    }
    if (parsed.protocol !== 'https:' || !ALLOWED_ARTWORK_HOSTS.has(parsed.hostname)) {
      return new Response(null, {status: 403});
    }

    const colorMode = sp.get('mode') === 'color';
    const fetchUrl = colorMode ? downscaleForColorSampling(parsed) : parsed.toString();
    const cached = imgBinaryCache.get(fetchUrl);
    if (cached) {
      imgBinaryCache.delete(fetchUrl);
      imgBinaryCache.set(fetchUrl, cached);
      const headers = new Headers({
        ETag: cached.etag,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
      });
      if (request.headers.get('if-none-match') === cached.etag) {
        return new Response(null, {status: 304, headers});
      }
      headers.set('Content-Type', cached.contentType);
      return new Response(cached.bytes.buffer.slice(
        cached.bytes.byteOffset,
        cached.bytes.byteOffset + cached.bytes.byteLength,
      ) as ArrayBuffer, {status: 200, headers});
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      let upstream = await fetch(fetchUrl, {
        signal: controller.signal,
        headers: {Accept: 'image/*'},
      });
      // Fallback to original URL if downscaled variant returned 404
      if (!upstream.ok && colorMode && fetchUrl !== parsed.toString()) {
        upstream = await fetch(parsed.toString(), {
          signal: controller.signal,
          headers: {Accept: 'image/*'},
        });
      }
      clearTimeout(timer);
      if (!upstream.ok) {
        return new Response(null, {status: upstream.status});
      }
      const contentType = upstream.headers.get('content-type') ?? '';
      if (!contentType.startsWith('image/')) {
        return new Response(null, {status: 415});
      }
      const arrayBuf = await upstream.arrayBuffer();
      if (arrayBuf.byteLength > 2 * 1024 * 1024) {
        return new Response(null, {status: 413});
      }
      const bytes = new Uint8Array(arrayBuf);
      const etag = `W/"${bytes.byteLength.toString(16)}-${bytesToHexPrefix(bytes, 12)}"`;
      putCachedImage(fetchUrl, {bytes, contentType, etag, ts: Date.now()});

      return new Response(arrayBuf, {
        status: 200,
        headers: {
          ETag: etag,
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
        },
      });
    } catch {
      return new Response(null, {status: 502});
    }
  }

  return jsonResponse({error: 'Not found'}, 'no-store', 404);
}

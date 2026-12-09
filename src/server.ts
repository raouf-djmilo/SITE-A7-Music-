import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express, {Request, Response} from 'express';
import {join} from 'node:path';

interface AtmosphericPalette {
  primary: string;
  secondary: string;
  glow: string;
  accent: string;
}

type VideoSourceKind = 'art_track' | 'official_video' | 'unofficial_upload';
type ArtworkSource = 'studio' | 'art_track' | 'hd_video' | 'fallback';

interface TrackItem {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  channelId?: string;
  album: string;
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

interface StructuredSearchResponse {
  engine: string;
  query: string;
  cached: boolean;
  latencyMs: number;
  topResult: TopResultItem | null;
  artists: ArtistResult[];
  albums: AlbumResult[];
  playlists: PlaylistResult[];
  songs: TrackItem[];
  videos: TrackItem[];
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
      /\b(official video|official music video|official audio|clip officiel|lyrics|lyric video|hd|4k)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMusicIdentity(rawTitle: string, rawArtist: string): {artist: string; title: string} {
  const cleanedTitle = stripVideoNoise(rawTitle);
  const cleanedArtist = rawArtist
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\b(Official|Officiel)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const dashIdx = cleanedTitle.indexOf(' - ');
  if (dashIdx > 1 && dashIdx < 48) {
    const left = cleanedTitle.slice(0, dashIdx).trim();
    const right = cleanedTitle.slice(dashIdx + 3).trim();
    if (left.length >= 2 && right.length >= 2) {
      return {artist: left, title: right};
    }
  }
  return {artist: cleanedArtist, title: cleanedTitle};
}

function tokenize(text: string): Set<string> {
  const tokens = normalizeText(text)
    .split(' ')
    .filter(
      (t) => t.length >= 2 && t !== 'feat' && t !== 'ft' && t !== 'the' && t !== 'official',
    );
  return new Set(tokens);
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
const inFlightCovers = new Map<string, Promise<CoverResolution>>();

async function lookupStudioCover(
  artist: string,
  title: string,
): Promise<{url: string; album?: string} | null> {
  const term = artist ? `${artist} ${title}` : title;
  if (term.trim().length < 3) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1400);
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=4`,
      {signal: controller.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return null;

    const json = (await resp.json()) as {
      results?: {
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        artworkUrl100?: string;
      }[];
    };

    const targetTitleTokens = tokenize(title);
    const targetArtistTokens = tokenize(artist);
    let best: {score: number; url: string; album?: string} | null = null;

    for (const item of json.results ?? []) {
      if (!item.artworkUrl100 || !item.trackName) continue;
      const titleScore = tokenOverlap(targetTitleTokens, tokenize(item.trackName));
      const artistScore =
        targetArtistTokens.size === 0
          ? 0.7
          : tokenOverlap(targetArtistTokens, tokenize(item.artistName ?? ''));
      const combined = titleScore * 0.65 + artistScore * 0.35;

      if (titleScore >= 0.45 && combined >= 0.52) {
        const hdUrl = item.artworkUrl100.replace('100x100bb', '600x600bb');
        if (!best || combined > best.score) {
          best = {score: combined, url: hdUrl, album: item.collectionName};
        }
      }
    }

    return best ? {url: best.url, album: best.album} : null;
  } catch {
    return null;
  }
}

async function probeImageExists(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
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
      cached: false,
    };
  }

  return {
    videoId,
    artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    artworkSource: 'fallback',
    sourceKind,
    isSquareArt: false,
    cached: false,
  };
}

async function resolveCoverSmart(
  videoId: string,
  title: string,
  artist: string,
): Promise<CoverResolution> {
  const key = videoId.trim();
  const cached = coverCache.get(key);
  if (cached && Date.now() - cached.ts < COVER_TTL_MS) {
    return {...cached.data, cached: true};
  }

  let pending = inFlightCovers.get(key);
  if (!pending) {
    pending = resolveCoverUncached(key, title, artist)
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
    .replace(/\s*(official|officiel|music|vevo)\s*$/i, '')
    .trim();
  pushUnique(stripped);
  if (requestedName && normalizeText(requestedName) !== normalizeText(primaryName)) {
    const reqNorm = normalizeText(requestedName);
    const primNorm = normalizeText(primaryName);
    if (
      reqNorm.includes(primNorm) ||
      primNorm.includes(reqNorm) ||
      reqNorm.replace(/^cheb\s+/, '') === primNorm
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
            `https://itunes.apple.com/lookup?id=${encodeURIComponent(cand.artistId)}&entity=album&limit=100`,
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
    const timer = setTimeout(() => controller.abort(), 1400);
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=album&limit=12`,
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

function scoreChannelForQuery(query: string, ch: ArtistResult): number {
  const qTrimmed = query.trim();
  const isHandleQuery = qTrimmed.startsWith('@');
  const qNorm = normalizeText(qTrimmed.replace(/^@+/, ''));
  const nameNorm = normalizeText(ch.name);

  let score = nameSimilarity(nameNorm, qNorm);
  if (nameNorm === qNorm && qNorm.length > 0) {
    score += 0.65;
  }

  if (ch.channelHandle) {
    const hNorm = normalizeText(ch.channelHandle.replace(/^@+/, ''));
    const qCompact = qNorm.replace(/\s+/g, '');
    if (hNorm && (hNorm === qCompact || hNorm === qNorm)) {
      score += isHandleQuery ? 2.2 : 1.4;
    } else if (qCompact && hNorm.includes(qCompact)) {
      score += 0.45;
    }
  }

  // Persona modifier clash penalty: prevent `DJ Khaled`, `Khaled Home`, `Khaled Fan` from outranking `Khaled`
  const qTokens = new Set(qNorm.split(' ').filter(Boolean));
  const cTokens = nameNorm.split(' ').filter(Boolean);
  const hasForeignModifier = cTokens.some((tok) => !qTokens.has(tok) && PERSONA_MODIFIERS.has(tok));
  if (hasForeignModifier && nameNorm !== qNorm) {
    score -= 0.52;
  }

  const tier = ch.verificationTier ?? ch.channelKind;
  const tierBoost =
    tier === 'official_artist' || tier === 'verified_artist'
      ? 0.9
      : tier === 'verified_channel'
        ? ch.isStudioOrLabel
          ? 0.46
          : 0.24
        : tier === 'topic_artist'
          ? 0.34
          : 0;
  score += tierBoost;

  const subs = parseSubscriberCount(ch.subscriberLabel);
  if (subs > 0) {
    score += Math.min(0.68, Math.log10(subs + 10) * 0.085);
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

// ─── Structured Search / Artist / Album Caches + Request Coalescing ───
const CACHE_TTL_MS = 10 * 60 * 1000;
const structuredCache = new Map<string, {ts: number; data: StructuredSearchResponse}>();
const artistCache = new Map<string, {ts: number; data: ArtistProfileResponse}>();
const albumCache = new Map<string, {ts: number; data: AlbumDetailResponse}>();
const playlistCache = new Map<string, {ts: number; data: PlaylistDetailResponse}>();
const inFlightStructured = new Map<string, Promise<StructuredSearchResponse>>();
const inFlightArtist = new Map<string, Promise<ArtistProfileResponse>>();
const inFlightAlbum = new Map<string, Promise<AlbumDetailResponse>>();
const inFlightPlaylist = new Map<string, Promise<PlaylistDetailResponse>>();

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
      const [yt, ytChannels, ytPlaylists, catArtists, catAlbums] = await Promise.all([
        fetchYoutubeEntities(query),
        fetchYoutubeChannels(query),
        fetchYoutubePlaylists(query),
        fetchCatalogArtists(qClean),
        fetchCatalogAlbums(qClean),
      ]);

      await enrichTracksWithCovers(yt.songs, 850);

      const artists = mergeAndDisambiguateChannels(
        query,
        [...yt.artists, ...ytChannels],
        catArtists,
      );

      annotateTracksWithChannels(yt.songs, artists);
      annotateTracksWithChannels(yt.videos, artists);

      const qNorm = normalizeText(qClean);
      yt.songs.sort(
        (a, b) => scoreTrackRelevance(b, qNorm, artists) - scoreTrackRelevance(a, qNorm, artists),
      );

      const albums = [...catAlbums]
        .sort((a, b) => {
          const sa =
            Math.max(
              nameSimilarity(normalizeText(a.title), qNorm),
              nameSimilarity(normalizeText(a.artist), qNorm) * 0.9,
            ) + Math.min(a.trackCount, 20) * 0.015;
          const sb =
            Math.max(
              nameSimilarity(normalizeText(b.title), qNorm),
              nameSimilarity(normalizeText(b.artist), qNorm) * 0.9,
            ) + Math.min(b.trackCount, 20) * 0.015;
          return sb - sa;
        })
        .slice(0, 12);

      const mergedPlaylists: PlaylistResult[] = [];
      const seenPlIds = new Set<string>();
      for (const pl of [...yt.playlists, ...ytPlaylists]) {
        if (seenPlIds.has(pl.id)) continue;
        seenPlIds.add(pl.id);
        mergedPlaylists.push(pl);
        if (mergedPlaylists.length >= 10) break;
      }

      await enrichTracksWithCovers(yt.videos, 450);

      const res: StructuredSearchResponse = {
        engine: 'a7-engine-compat/2.1',
        query,
        cached: false,
        latencyMs: Date.now() - started,
        topResult: computeTopResult(query, artists, albums, yt.songs),
        artists,
        albums,
        playlists: mergedPlaylists,
        songs: yt.songs,
        videos: yt.videos,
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
      const isPrimaryArtistForName =
        isOfficialArtistTier &&
        (!resolvedChannelId || !topHomonymCid || resolvedChannelId === topHomonymCid);
      const allowTopicSupplement = isPrimaryArtistForName;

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
        .slice(0, 16)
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

      // 5. Fetch studio discography (including split/alias IDs & up to 100 releases), `Appears On`, AND HD covers concurrently!
      const [discography, appearsOn] = await Promise.all([
        isPrimaryArtistForName
          ? fetchExactArtistDiscography(finalName, name)
          : Promise.resolve({itunesArtistId: undefined, genre: undefined, releases: []}),
        isPrimaryArtistForName
          ? fetchArtistAppearsOn(finalName, undefined, name)
          : Promise.resolve<AlbumResult[]>([]),
        enrichTracksWithCovers(topSongs, 1200),
        enrichTracksWithCovers(musicVideos, 850),
      ]);

      const latestRelease = discography.releases[0] ?? null;
      const albums = discography.releases.filter((r) => r.kind === 'album');
      const singles = discography.releases.filter((r) => r.kind !== 'album');
      const essentialAlbums = albums.slice(0, 4);

      // Deduplicate appearsOn against artist's own solo discography
      const ownCanonTitles = new Set(discography.releases.map((r) => canonicalReleaseKey(r.title)));
      const cleanAppearsOn = appearsOn.filter(
        (rel) => !ownCanonTitles.has(canonicalReleaseKey(rel.title)),
      );

      // 6. Channel-owned playlists strictly from channel browse (already HD-upgraded)
      const playlists: PlaylistResult[] = [...(browse?.playlists ?? [])];

      const realAvatar = browse?.avatar || matchedChannel?.avatar || '';
      const bannerCover = browse?.banner || realAvatar;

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
        engine: 'a7-engine-compat/2.3',
        artist: primary,
        bannerCover,
        latestRelease,
        topSongs,
        essentialAlbums,
        albums,
        singles,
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

      const finalTracks: TrackItem[] = [];
      catalogTracks.forEach((ct, idx) => {
        const match = matchedByIdx[idx];
        if (!match) return;
        finalTracks.push({
          ...match,
          title: ct.title,
          artist: ct.artist || resolvedArtist,
          album: resolvedTitle,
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

      if (cleanId && cleanId.length >= 10) {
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
        tr.album = title;
      });

      await enrichTracksWithCovers(tracks, 1350);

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
warmHomeCovers();

const MAX_CACHE_ENTRIES = 500;
const searchCache = new Map<string, {ts: number; data: TrackItem[]}>();
const inFlightSearches = new Map<string, Promise<TrackItem[]>>();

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

async function tryProxyToRust(req: Request, res: Response): Promise<boolean> {
  const rustBase = process.env['RUST_ENGINE_URL']?.trim().replace(/\/+$/, '');
  if (!rustBase) return false;

  try {
    const targetUrl = `${rustBase}${req.originalUrl}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const upstream = await fetch(targetUrl, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (upstream.ok) {
      const body = await upstream.json();
      res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
      res.status(upstream.status).json(body);
      return true;
    }
  } catch {
    // Fall back to local compatible engine
  }
  return false;
}

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();

// ─── A7 Music Engine API (Auto-proxies to Rust Axum Engine when RUST_ENGINE_URL is set) ───
app.get('/api/music/health', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    status: 'ok',
    engine: 'a7-engine-compat',
    version: '1.3.0',
    cacheEntries:
      searchCache.size +
      coverCache.size +
      structuredCache.size +
      artistCache.size +
      albumCache.size +
      playlistCache.size +
      imgBinaryCache.size,
    inFlightRequests:
      inFlightSearches.size +
      inFlightCovers.size +
      inFlightStructured.size +
      inFlightArtist.size +
      inFlightAlbum.size +
      inFlightPlaylist.size,
  });
});

app.get('/api/music/home', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  await enrichTracksWithCovers(CURATED_TRACKS, 700);
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
  res.json(buildHomeFeed());
});

app.get('/api/music/search', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const q = typeof req.query['q'] === 'string' ? req.query['q'] : '';
  const limitRaw =
    typeof req.query['limit'] === 'string' ? Number.parseInt(req.query['limit'], 10) : 16;
  const limit = Number.isNaN(limitRaw) ? 16 : Math.min(Math.max(limitRaw, 1), 30);
  const {tracks, cached} = await searchYouTubeMusic(q, limit);
  res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
  res.json({
    engine: 'a7-engine-compat/1.3',
    query: q,
    cached,
    tracks,
  });
});

app.get('/api/music/search/structured', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
  if (!q) {
    res.json({
      engine: 'a7-engine-compat/1.3',
      query: '',
      cached: true,
      latencyMs: 0,
      topResult: null,
      artists: [],
      albums: [],
      playlists: [],
      songs: [],
      videos: [],
    });
    return;
  }
  const result = await searchStructuredSmart(q);
  res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
  res.json(result);
});

app.get('/api/music/artist', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const name = typeof req.query['name'] === 'string' ? req.query['name'].trim() : '';
  const channelId =
    typeof req.query['channelId'] === 'string' ? req.query['channelId'].trim() : undefined;
  if (!name) {
    res.status(400).json({error: 'Missing artist name'});
    return;
  }
  const profile = await getArtistProfileSmart(name, channelId);
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
  res.json(profile);
});

app.get('/api/music/album', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const title = typeof req.query['title'] === 'string' ? req.query['title'].trim() : '';
  const artist = typeof req.query['artist'] === 'string' ? req.query['artist'].trim() : '';
  const collectionId =
    typeof req.query['collectionId'] === 'string' ? req.query['collectionId'].trim() : undefined;
  if (!title) {
    res.status(400).json({error: 'Missing album title'});
    return;
  }
  const detail = await getAlbumDetailSmart(title, artist, collectionId);
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
  res.json(detail);
});

app.get('/api/music/playlist', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const id = typeof req.query['id'] === 'string' ? req.query['id'].trim() : '';
  const title = typeof req.query['title'] === 'string' ? req.query['title'].trim() : '';
  const curator = typeof req.query['curator'] === 'string' ? req.query['curator'].trim() : '';
  if (!id && !title) {
    res.status(400).json({error: 'Missing playlist id or title'});
    return;
  }
  const detail = await getPlaylistDetailSmart(id, title, curator);
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
  res.json(detail);
});

app.get('/api/music/cover', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const videoId = typeof req.query['videoId'] === 'string' ? req.query['videoId'].trim() : '';
  const title = typeof req.query['title'] === 'string' ? req.query['title'] : '';
  const artist = typeof req.query['artist'] === 'string' ? req.query['artist'] : '';
  if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    res.status(400).json({error: 'Invalid videoId'});
    return;
  }
  const cover = await resolveCoverSmart(videoId, title, artist);
  res.setHeader('Cache-Control', 'public, max-age=21600, stale-while-revalidate=86400');
  res.json(cover);
});

app.get('/api/music/radio', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const seed = typeof req.query['seed'] === 'string' ? req.query['seed'] : '';
  const mood = typeof req.query['mood'] === 'string' ? req.query['mood'] : 'hits';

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
  res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
  res.json({
    engine: 'a7-engine-compat/1.3',
    mood,
    seed,
    tracks: tracks.length >= 4 ? tracks : CURATED_TRACKS,
  });
});

app.get('/api/music/palette', async (req, res) => {
  if (await tryProxyToRust(req, res)) return;
  const id = typeof req.query['id'] === 'string' ? req.query['id'] : 'a7music';
  const category = typeof req.query['category'] === 'string' ? req.query['category'] : 'search';
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.json(derivePalette(id, category));
});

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
]);

const MAX_IMG_CACHE_ITEMS = 240;
const MAX_IMG_CACHE_BYTES = 32 * 1024 * 1024;
interface CachedImageEntry {
  buf: Buffer;
  contentType: string;
  etag: string;
  ts: number;
}
const imgBinaryCache = new Map<string, CachedImageEntry>();
let imgBinaryBytes = 0;

function putCachedImage(key: string, entry: CachedImageEntry): void {
  const existing = imgBinaryCache.get(key);
  if (existing) {
    imgBinaryBytes -= existing.buf.byteLength;
    imgBinaryCache.delete(key);
  }
  while (
    (imgBinaryCache.size >= MAX_IMG_CACHE_ITEMS || imgBinaryBytes + entry.buf.byteLength > MAX_IMG_CACHE_BYTES) &&
    imgBinaryCache.size > 0
  ) {
    const oldestKey = imgBinaryCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldEntry = imgBinaryCache.get(oldestKey);
    if (oldEntry) imgBinaryBytes -= oldEntry.buf.byteLength;
    imgBinaryCache.delete(oldestKey);
  }
  imgBinaryCache.set(key, entry);
  imgBinaryBytes += entry.buf.byteLength;
}

app.get('/api/music/img', async (req, res) => {
  const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'].trim() : '';
  if (!rawUrl) {
    res.status(400).end();
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    res.status(400).end();
    return;
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_ARTWORK_HOSTS.has(parsed.hostname)) {
    res.status(403).end();
    return;
  }

  const cacheKey = parsed.toString();
  const cached = imgBinaryCache.get(cacheKey);
  if (cached) {
    // Refresh LRU order
    imgBinaryCache.delete(cacheKey);
    imgBinaryCache.set(cacheKey, cached);
    res.setHeader('ETag', cached.etag);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    if (req.headers['if-none-match'] === cached.etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('Content-Type', cached.contentType);
    res.send(cached.buf);
    return;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const upstream = await fetch(cacheKey, {
      signal: controller.signal,
      headers: {Accept: 'image/*'},
    });
    clearTimeout(timer);
    if (!upstream.ok) {
      res.status(upstream.status).end();
      return;
    }
    const contentType = upstream.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/')) {
      res.status(415).end();
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > 2 * 1024 * 1024) {
      res.status(413).end();
      return;
    }
    const etag = `W/"${buf.byteLength.toString(16)}-${buf.subarray(0, 12).toString('hex')}"`;
    putCachedImage(cacheKey, {buf, contentType, etag, ts: Date.now()});

    res.setHeader('ETag', etag);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.send(buf);
  } catch {
    res.status(502).end();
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

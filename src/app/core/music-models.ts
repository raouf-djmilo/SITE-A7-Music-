export interface AtmosphericPalette {
  primary: string;
  secondary: string;
  glow: string;
  accent: string;
}

/**
 * Zero-cost client-side HD artwork CDN upgrader (inspired by the iOS app's artworkHelper).
 * Upgrades Apple mzstatic, YouTube Music googleusercontent, and Deezer CDN URLs to crisp
 * Retina 1200x1200 masters for the Full-Screen Now Playing stage without any extra API call.
 */
export function upgradeArtworkToHd(rawUrl?: string | null, targetSize: 600 | 1200 = 1200): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let url = rawUrl.trim();
  if (!url) return '';
  if (url.startsWith('//')) url = `https:${url}`;

  // Protect signed Google/YouTube URLs from breaking query signatures
  if (url.includes('sqp=') || url.includes('Signature=') || url.includes('X-Goog-')) {
    return url;
  }

  // 1. Apple Music / iTunes CDN -> 1200x1200bb (or 600x600bb)
  if (url.includes('mzstatic.com')) {
    return url.replace(/\/\d+x\d+bb\./i, `/${targetSize}x${targetSize}bb.`);
  }

  // 2. Deezer CDN -> 1000x1000 cover_xl
  if (url.includes('dzcdn.net')) {
    const dzSize = targetSize >= 1000 ? 1000 : 500;
    return url.replace(/\/\d+x\d+-/i, `/${dzSize}x${dzSize}-`);
  }

  // 3. YouTube Music / Googleusercontent unsigned square art -> w1200-h1200-l95-rj
  if (
    url.includes('lh3.googleusercontent.com') ||
    url.includes('yt3.googleusercontent.com') ||
    url.includes('yt3.ggpht.com')
  ) {
    if (/=w\d+-h\d+[^?&]*/.test(url)) {
      const hasPortrait = /=w\d+-h\d+[^?&]*-p\b/.test(url);
      return url.replace(
        /=w\d+-h\d+[^?&]*/,
        hasPortrait
          ? `=w${targetSize}-h${targetSize}-p-l95-rj`
          : `=w${targetSize}-h${targetSize}-l95-rj`,
      );
    }
    if (/=s\d+[^?&]*/.test(url)) {
      return url.replace(/=s\d+[^?&]*/, `=s${targetSize}-l95-rj`);
    }
  }

  return url;
}

export type VideoSourceKind = 'art_track' | 'official_video' | 'unofficial_upload';
export type ArtworkSource = 'studio' | 'art_track' | 'hd_video' | 'fallback';
export type ReleaseKind = 'album' | 'ep' | 'single' | 'playlist' | 'standalone';

export interface Track {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  channelId?: string;
  album?: string;
  albumId?: string;
  releaseKind?: ReleaseKind;
  releaseYear?: string;
  thumbnail: string;
  durationSec: number;
  durationLabel: string;
  category: string;
  bpm?: number;
  isOfficial: boolean;
  artworkSource?: ArtworkSource;
  isSquareArt?: boolean;
  sourceKind?: VideoSourceKind;
  trackNumber?: number;
  explicit?: boolean;
  channelVerified?: boolean;
  channelKind?: string;
  palette: AtmosphericPalette;
}

export interface CoverResolution {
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

export interface StreamResolution {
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

export interface DirectInlineVideoInfo {
  videoId: string;
  hlsUrl: string | null;
  mp4Url: string | null;
  qualityLabel: string;
  codec: string;
  expiresAtMs: number;
}

export interface PlayableMirrorsResponse {
  videoId: string;
  query: string;
  candidates: Track[];
  embeddableCount: number;
  latencyMs: number;
  cached: boolean;
  directVideo?: DirectInlineVideoInfo | null;
  directVideoReason?: string | null;
  audioStream?: StreamResolution | null;
}

export interface MoodMixCard {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  query: string;
  colors: [string, string, string];
  seed: string;
  motif: 'waves' | 'orbs' | 'rings' | 'prism';
}

export type VerificationTier = 'official_artist' | 'topic_artist' | 'verified_channel' | 'unofficial';

export interface ArtistResult {
  id: string;
  name: string;
  channelName?: string;
  channelHandle?: string;
  channelId?: string;
  itunesArtistId?: string;
  avatar: string;
  verified: boolean;
  channelKind: string;
  verificationTier?: VerificationTier;
  isStudioOrLabel?: boolean;
  channelTypeLabel?: string;
  genre: string;
  subscriberLabel?: string;
  bio?: string;
  subtitle: string;
  score: number;
  palette: AtmosphericPalette;
}

export interface AlbumResult {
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

export interface PlaylistResult {
  id: string;
  title: string;
  curator: string;
  cover: string;
  trackCount: number;
  query: string;
  palette: AtmosphericPalette;
}

export interface TopResultItem {
  kind: 'artist' | 'song' | 'album';
  id: string;
  title: string;
  subtitle: string;
  image: string;
  verified: boolean;
  verificationTier?: VerificationTier;
  channelTypeLabel?: string;
  isSquareArt?: boolean;
  artist?: ArtistResult;
  track?: Track;
  album?: AlbumResult;
}

export interface SearchSuggestEntity {
  kind: 'artist' | 'song' | 'album';
  id: string;
  title: string;
  subtitle: string;
  image: string;
  artist: string;
  album?: string;
  explicit?: boolean;
  collectionId?: string;
  track?: Track;
}

export interface SearchSuggestResponse {
  engine: string;
  query: string;
  cached: boolean;
  latencyMs: number;
  queries: string[];
  items: SearchSuggestEntity[];
}

export interface StructuredSearchResponse {
  engine: string;
  query: string;
  cached: boolean;
  latencyMs: number;
  topResult: TopResultItem | null;
  topResults?: TopResultItem[];
  artists: ArtistResult[];
  albums: AlbumResult[];
  playlists: PlaylistResult[];
  songs: Track[];
  videos: Track[];
  shorts?: Track[];
}

export interface ArtistProfileResponse {
  engine: string;
  artist: ArtistResult;
  bannerCover: string;
  latestRelease: AlbumResult | null;
  topSongs: Track[];
  essentialAlbums: AlbumResult[];
  albums: AlbumResult[];
  singles: AlbumResult[];
  liveAlbums?: AlbumResult[];
  appearsOn: AlbumResult[];
  musicVideos: Track[];
  playlists: PlaylistResult[];
  cached: boolean;
}

export interface AlbumDetailResponse {
  engine: string;
  album: AlbumResult;
  totalDurationLabel: string;
  tracks: Track[];
  musicVideos: Track[];
  moreByArtist: AlbumResult[];
  cached: boolean;
}

export interface PlaylistDetailResponse {
  engine: string;
  playlist: PlaylistResult;
  description?: string;
  totalDurationLabel: string;
  tracks: Track[];
  musicVideos: Track[];
  cached: boolean;
}

export interface EditorialSpotlight {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  cover: string;
  accent: string;
  seedTrackId: string;
  tracks: Track[];
}

export interface RadioStation {
  id: string;
  title: string;
  subtitle: string;
  mood: string;
  query: string;
  gradient: string;
  seedVideoId: string;
}

export interface Shelf {
  id: string;
  title: string;
  subtitle: string;
  tracks: Track[];
}

export interface HomeFeedResponse {
  engine: string;
  spotlights: EditorialSpotlight[];
  quickPicks: Track[];
  newReleases?: AlbumResult[];
  recentReleases?: AlbumResult[];
  trendingTracks?: Track[];
  moodMixes?: MoodMixCard[];
  shelves: Shelf[];
  stations: RadioStation[];
  updatedAt?: string;
}

export interface SearchResponse {
  engine: string;
  query: string;
  cached: boolean;
  tracks: Track[];
}

export interface RadioResponse {
  engine: string;
  mood: string;
  seed: string;
  tracks: Track[];
}

export interface UserPlaylist {
  id: string;
  name: string;
  description?: string;
  cover?: string;
  createdAt: number;
  updatedAt?: number;
  tracks: Track[];
}

export interface FavoriteArtistItem {
  id: string;
  name: string;
  avatar: string;
  channelId?: string;
  addedAt: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export const STATIC_FALLBACK_TRACKS: Track[] = [
  {
    id: 'sLfqapBIqME',
    videoId: 'sLfqapBIqME',
    title: 'Suavemente',
    artist: 'Soolking',
    album: 'Maghreb Essentials',
    thumbnail: 'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg',
    durationSec: 228,
    durationLabel: '3:48',
    category: 'rai',
    bpm: 138,
    isOfficial: true,
    palette: {primary: '#eb264d', secondary: '#eb8326', glow: '#c437e8', accent: '#f43259'},
  },
  {
    id: 'vU6qmNxOa44',
    videoId: 'vU6qmNxOa44',
    title: 'Courage',
    artist: 'Djalil Palermo',
    album: 'Algiers Sessions',
    thumbnail: 'https://i.ytimg.com/vi/vU6qmNxOa44/hqdefault.jpg',
    durationSec: 205,
    durationLabel: '3:25',
    category: 'rai',
    bpm: 130,
    isOfficial: true,
    palette: {primary: '#eb264d', secondary: '#eb8326', glow: '#c437e8', accent: '#f43259'},
  },
  {
    id: 'r2Y2D-4cAdk',
    videoId: 'r2Y2D-4cAdk',
    title: 'Bébé allô',
    artist: 'Soolking',
    album: 'Single',
    thumbnail: 'https://i.ytimg.com/vi/r2Y2D-4cAdk/hqdefault.jpg',
    durationSec: 302,
    durationLabel: '5:02',
    category: 'rai',
    bpm: 124,
    isOfficial: true,
    palette: {primary: '#eb264d', secondary: '#eb8326', glow: '#c437e8', accent: '#f43259'},
  },
  {
    id: 'z_Llfr0Ca3s',
    videoId: 'z_Llfr0Ca3s',
    title: 'Rockstar',
    artist: 'Soolking',
    album: 'Single',
    thumbnail: 'https://i.ytimg.com/vi/z_Llfr0Ca3s/hqdefault.jpg',
    durationSec: 203,
    durationLabel: '3:23',
    category: 'rai',
    bpm: 132,
    isOfficial: true,
    palette: {primary: '#eb264d', secondary: '#eb8326', glow: '#c437e8', accent: '#f43259'},
  },
  {
    id: 'K4DyBUG242c',
    videoId: 'K4DyBUG242c',
    title: 'On & On (feat. Daniel Levi)',
    artist: 'Cartoon & Jéja',
    album: 'NCS Essentials',
    thumbnail: 'https://i.ytimg.com/vi/K4DyBUG242c/hqdefault.jpg',
    durationSec: 208,
    durationLabel: '3:28',
    category: 'running',
    bpm: 160,
    isOfficial: true,
    palette: {primary: '#eb2640', secondary: '#eb8826', glow: '#e837be', accent: '#f4324c'},
  },
  {
    id: 'TW9d8vYrVFQ',
    videoId: 'TW9d8vYrVFQ',
    title: 'Sky High',
    artist: 'Elektronomia',
    album: 'Cadence Vol. 1',
    thumbnail: 'https://i.ytimg.com/vi/TW9d8vYrVFQ/hqdefault.jpg',
    durationSec: 238,
    durationLabel: '3:58',
    category: 'running',
    bpm: 160,
    isOfficial: true,
    palette: {primary: '#0071E3', secondary: '#38BDF8', glow: '#6366F1', accent: '#2997FF'},
  },
  {
    id: 'TN_8D-79BZg',
    videoId: 'TN_8D-79BZg',
    title: 'Puzzle (High Cadence)',
    artist: 'RetroVision',
    album: 'Cadence Vol. 1',
    thumbnail: 'https://i.ytimg.com/vi/TN_8D-79BZg/hqdefault.jpg',
    durationSec: 170,
    durationLabel: '2:50',
    category: 'running',
    bpm: 150,
    isOfficial: true,
    palette: {primary: '#f97316', secondary: '#fa243c', glow: '#f59e0b', accent: '#fb923c'},
  },
  {
    id: 'jK2aIUmmdP4',
    videoId: 'jK2aIUmmdP4',
    title: 'My Heart',
    artist: 'Different Heaven & EH!DE',
    album: 'Electronic Drive',
    thumbnail: 'https://i.ytimg.com/vi/jK2aIUmmdP4/hqdefault.jpg',
    durationSec: 267,
    durationLabel: '4:27',
    category: 'cardio',
    bpm: 145,
    isOfficial: true,
    palette: {primary: '#eb6126', secondary: '#e1eb26', glow: '#e83769', accent: '#f46c32'},
  },
  {
    id: 'J2X5mJ3HDYE',
    videoId: 'J2X5mJ3HDYE',
    title: 'Invincible',
    artist: 'DEAF KEV',
    album: 'Electronic Drive',
    thumbnail: 'https://i.ytimg.com/vi/J2X5mJ3HDYE/hqdefault.jpg',
    durationSec: 273,
    durationLabel: '4:33',
    category: 'cardio',
    bpm: 140,
    isOfficial: true,
    palette: {primary: '#eb6126', secondary: '#e1eb26', glow: '#e83769', accent: '#f46c32'},
  },
  {
    id: 'yJg-Y5byMMw',
    videoId: 'yJg-Y5byMMw',
    title: 'Mortals (feat. Laura Brehm)',
    artist: 'Warriyo',
    album: 'Power Cadence',
    thumbnail: 'https://i.ytimg.com/vi/yJg-Y5byMMw/hqdefault.jpg',
    durationSec: 230,
    durationLabel: '3:50',
    category: 'cardio',
    bpm: 140,
    isOfficial: true,
    palette: {primary: '#7c3aed', secondary: '#fa243c', glow: '#2997ff', accent: '#a855f7'},
  },
  {
    id: '3nQNiWdeH2Q',
    videoId: '3nQNiWdeH2Q',
    title: 'Heroes Tonight (feat. Johnning)',
    artist: 'Janji',
    album: 'NCS Essentials',
    thumbnail: 'https://i.ytimg.com/vi/3nQNiWdeH2Q/hqdefault.jpg',
    durationSec: 208,
    durationLabel: '3:28',
    category: 'cardio',
    bpm: 138,
    isOfficial: true,
    palette: {primary: '#0ea5e9', secondary: '#6366f1', glow: '#38bdf8', accent: '#2997ff'},
  },
  {
    id: 'SHFTHDncw0g',
    videoId: 'SHFTHDncw0g',
    title: 'Dreams',
    artist: 'Lost Sky',
    album: 'Walking Stride',
    thumbnail: 'https://i.ytimg.com/vi/SHFTHDncw0g/hqdefault.jpg',
    durationSec: 216,
    durationLabel: '3:36',
    category: 'walking',
    bpm: 120,
    isOfficial: true,
    palette: {primary: '#269ceb', secondary: '#3426eb', glow: '#37e8cf', accent: '#32a6f4'},
  },
  {
    id: '6FNHe3kf8_s',
    videoId: '6FNHe3kf8_s',
    title: 'Nekozilla',
    artist: 'Different Heaven',
    album: 'Cool Down',
    thumbnail: 'https://i.ytimg.com/vi/6FNHe3kf8_s/hqdefault.jpg',
    durationSec: 165,
    durationLabel: '2:45',
    category: 'focus',
    bpm: 128,
    isOfficial: true,
    palette: {primary: '#26ebba', secondary: '#269ceb', glow: '#4ce837', accent: '#32f4c3'},
  },
];

export const STATIC_FALLBACK_HOME: HomeFeedResponse = {
  engine: 'a7-client-fallback/1.0',
  spotlights: [
    {
      id: 'spotlight-maghreb',
      kicker: 'Featured Essentials',
      title: 'Algerian Raï & Maghreb Pulse',
      subtitle:
        'Modern North African anthems crafted for late-night drives and pure Liquid Glass listening.',
      cover: 'https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg',
      accent: '#FA243C',
      seedTrackId: 'sLfqapBIqME',
      tracks: STATIC_FALLBACK_TRACKS.filter((t) => t.category === 'rai'),
    },
    {
      id: 'spotlight-cadence',
      kicker: 'A7 Spatial Mix',
      title: 'High-Cadence Electronic',
      subtitle:
        'Crisp 140–160 BPM anthems pulled straight from the A7 Music iOS curated catalog.',
      cover: 'https://i.ytimg.com/vi/K4DyBUG242c/hqdefault.jpg',
      accent: '#0071E3',
      seedTrackId: 'K4DyBUG242c',
      tracks: STATIC_FALLBACK_TRACKS.filter(
        (t) => t.category === 'running' || t.category === 'cardio',
      ),
    },
  ],
  quickPicks: STATIC_FALLBACK_TRACKS,
  newReleases: [],
  trendingTracks: [],
  moodMixes: [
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
  ],
  shelves: [
    {
      id: 'shelf-rai',
      title: 'Maghreb & Raï Vibes',
      subtitle: 'Signature A7 Music selections',
      tracks: STATIC_FALLBACK_TRACKS.filter((t) => t.category === 'rai'),
    },
    {
      id: 'shelf-energy',
      title: 'High-Energy & Workout',
      subtitle: 'Electronic, drumstep, and running cadence',
      tracks: STATIC_FALLBACK_TRACKS.filter(
        (t) => t.category === 'running' || t.category === 'cardio',
      ),
    },
    {
      id: 'shelf-chill',
      title: 'Focus & Recovery',
      subtitle: 'Atmospheric chill and walking grooves',
      tracks: STATIC_FALLBACK_TRACKS.filter(
        (t) => t.category === 'walking' || t.category === 'focus',
      ),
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
      subtitle: '145+ BPM electronic & cardio drive',
      mood: 'energy',
      query: 'Elektronomia Cartoon Warriyo NCS electronic',
      gradient: 'linear-gradient(135deg, #0071E3 0%, #2997FF 55%, #4F46E5 100%)',
      seedVideoId: 'K4DyBUG242c',
    },
    {
      id: 'station-glass',
      title: 'Liquid Focus',
      subtitle: 'Ambient chill & deep studio clarity',
      mood: 'focus',
      query: 'chill electronic ambient study music',
      gradient: 'linear-gradient(135deg, #10B981 0%, #0EA5E9 55%, #0284C7 100%)',
      seedVideoId: 'SHFTHDncw0g',
    },
  ],
};

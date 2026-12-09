import type {
  CollectionManifest,
  CollectionTrackItem,
} from '../types/universalDownload.types';
import {
  DESKTOP_CHROME_UA,
  decodeHtmlEntities,
  extractJsonLdBlocks,
  extractMetaTag,
  fetchPageHtml,
  formatDurationLabel,
  upgradeCoverTo1200,
} from '../extractors/extractor.interface';

interface ItunesResult {
  wrapperType?: string;
  kind?: string;
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  trackId?: number;
  trackName?: string;
  trackTimeMillis?: number;
  trackViewUrl?: string;
  trackExplicitness?: string;
}

function parseAppleCollectionInfo(urlStr: string): {
  country: string;
  type: 'album' | 'playlist';
  id: string;
} | null {
  try {
    const u = new URL(urlStr);
    const parts = u.pathname.split('/').filter(Boolean);
    const country = parts[0] && parts[0].length === 2 ? parts[0].toLowerCase() : 'us';
    const albumIdx = parts.indexOf('album');
    if (albumIdx >= 0) {
      const id = parts[parts.length - 1] ?? '';
      if (/^\d+$/.test(id)) return {country, type: 'album', id};
    }
    const plIdx = parts.indexOf('playlist');
    if (plIdx >= 0) {
      const id = parts[parts.length - 1] ?? '';
      if (id.startsWith('pl.')) return {country, type: 'playlist', id};
    }
    return null;
  } catch {
    return null;
  }
}

function parseIsoDurationSec(iso?: string): number {
  if (!iso || typeof iso !== 'string') return 0;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

async function resolveAppleAlbumViaItunes(
  country: string,
  albumId: string,
  sourceUrl: string,
  normalizedUrl: string,
): Promise<CollectionManifest | null> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    const resp = await fetch(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(albumId)}&country=${encodeURIComponent(country)}&entity=song&limit=200`,
      {signal: ac.signal},
    );
    clearTimeout(timer);
    if (!resp.ok) return null;

    const json = (await resp.json()) as {results?: ItunesResult[]};
    const results = json.results ?? [];
    if (!results.length) return null;

    const collection = results.find((r) => r.wrapperType === 'collection') ?? results[0];
    const songItems = results.filter((r) => r.wrapperType === 'track' && r.kind === 'song');
    if (!songItems.length) return null;

    const cover = upgradeCoverTo1200(collection.artworkUrl100 || songItems[0]?.artworkUrl100 || '');
    const albumTitle = collection.collectionName?.trim() || 'Apple Music Album';
    const albumArtist = collection.artistName?.trim() || songItems[0]?.artistName?.trim() || 'Various Artists';

    const tracks: CollectionTrackItem[] = songItems.map((item, idx) => {
      const durationSec = Math.round((item.trackTimeMillis ?? 0) / 1000);
      const trackId = String(item.trackId ?? `${albumId}-${idx + 1}`);
      return {
        index: idx + 1,
        id: `am-${trackId}`,
        title: item.trackName?.trim() || `Track ${idx + 1}`,
        artist: item.artistName?.trim() || albumArtist,
        album: albumTitle,
        durationSec,
        durationLabel: formatDurationLabel(durationSec),
        thumbnail: upgradeCoverTo1200(item.artworkUrl100 || cover),
        sourceUrl:
          item.trackViewUrl ||
          `https://music.apple.com/${country}/album/${albumId}?i=${encodeURIComponent(trackId)}`,
        explicit: item.trackExplicitness === 'explicit',
        platform: 'apple_music',
      };
    });

    return {
      kind: 'collection',
      collectionType: 'album',
      platform: 'apple_music',
      platformLabel: 'Apple Music',
      sourceUrl,
      normalizedUrl,
      id: `am-album-${albumId}`,
      title: albumTitle,
      subtitle: `${albumArtist} • ${tracks.length} tracks`,
      creator: albumArtist,
      thumbnail: cover,
      trackCount: tracks.length,
      tracks,
      resolvedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

interface AppleSerializedTrack {
  title?: string;
  artistName?: string;
  subtitleLinks?: {title?: string}[];
  duration?: number;
  artwork?: {dictionary?: {url?: string}};
  contentDescriptor?: {url?: string; identifiers?: {storeAdamID?: string}};
}

function collectSerializedTracks(
  node: unknown,
  out: CollectionTrackItem[],
  seenIds: Set<string>,
  fallbackCover: string,
  country: string,
  collectionTitle: string,
): void {
  if (!node || typeof node !== 'object' || out.length >= 150) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectSerializedTracks(item, out, seenIds, fallbackCover, country, collectionTitle);
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  const item = obj as AppleSerializedTrack;
  const adamId = item.contentDescriptor?.identifiers?.storeAdamID;
  if (
    typeof item.title === 'string' &&
    item.title.trim().length > 0 &&
    typeof item.duration === 'number' &&
    item.duration > 10_000 &&
    item.duration < 3_600_000 &&
    (item.artistName || (Array.isArray(item.subtitleLinks) && item.subtitleLinks.length > 0))
  ) {
    const artist =
      item.artistName?.trim() ||
      item.subtitleLinks?.map((s) => s.title?.trim()).filter(Boolean).join(', ') ||
      'Unknown Artist';
    const key = adamId || `${item.title.toLowerCase()}::${artist.toLowerCase()}`;
    if (!seenIds.has(key)) {
      seenIds.add(key);
      const rawArt = item.artwork?.dictionary?.url
        ?.replace('{w}', '1200')
        .replace('{h}', '1200')
        .replace('{f}', 'jpg');
      const durationSec = Math.round(item.duration / 1000);
      out.push({
        index: out.length + 1,
        id: `am-${adamId || out.length + 1}`,
        title: decodeHtmlEntities(item.title.trim()),
        artist: decodeHtmlEntities(artist),
        album: collectionTitle,
        durationSec,
        durationLabel: formatDurationLabel(durationSec),
        thumbnail: upgradeCoverTo1200(rawArt || fallbackCover),
        sourceUrl:
          item.contentDescriptor?.url ||
          (adamId ? `https://music.apple.com/${country}/song/${adamId}` : ''),
        platform: 'apple_music',
      });
      return;
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectSerializedTracks(val, out, seenIds, fallbackCover, country, collectionTitle);
    }
  }
}

async function resolveApplePlaylistViaSsr(
  country: string,
  collectionId: string,
  collectionType: 'album' | 'playlist',
  sourceUrl: string,
  normalizedUrl: string,
): Promise<CollectionManifest> {
  const {html} = await fetchPageHtml(normalizedUrl, DESKTOP_CHROME_UA);

  const ogTitle =
    extractMetaTag(html, 'og:title')?.replace(/\s+on\s+Apple\s+Music$/i, '').trim() ||
    'Apple Music Playlist';
  const cover = upgradeCoverTo1200(extractMetaTag(html, 'og:image') || '');
  let creator = 'Apple Music';

  const tracks: CollectionTrackItem[] = [];
  const seen = new Set<string>();

  for (const block of extractJsonLdBlocks(html)) {
    const obj = block as {
      author?: {name?: string} | string;
      byArtist?: {name?: string} | {name?: string}[];
      track?: {
        name?: string;
        duration?: string;
        url?: string;
        byArtist?: {name?: string} | {name?: string}[];
        inAlbum?: {name?: string};
      }[];
    };
    if (typeof obj.author === 'string') creator = obj.author;
    else if (obj.author?.name) creator = obj.author.name;
    else if (obj.byArtist && !Array.isArray(obj.byArtist) && obj.byArtist.name) {
      creator = obj.byArtist.name;
    }

    if (Array.isArray(obj.track) && obj.track.length > 0) {
      for (const t of obj.track) {
        if (!t.name) continue;
        const artistName = Array.isArray(t.byArtist)
          ? t.byArtist.map((a) => a.name).filter(Boolean).join(', ')
          : t.byArtist?.name || creator;
        const key = `${t.name.toLowerCase()}::${artistName.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const durSec = parseIsoDurationSec(t.duration);
        tracks.push({
          index: tracks.length + 1,
          id: `am-ld-${tracks.length + 1}`,
          title: decodeHtmlEntities(t.name),
          artist: decodeHtmlEntities(artistName || 'Unknown Artist'),
          album: t.inAlbum?.name ? decodeHtmlEntities(t.inAlbum.name) : ogTitle,
          durationSec: durSec,
          durationLabel: formatDurationLabel(durSec),
          thumbnail: cover,
          sourceUrl: t.url || normalizedUrl,
          platform: 'apple_music',
        });
      }
    }
  }

  if (tracks.length < 3) {
    const dataMatch = html.match(
      /<script[^>]+id=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i,
    );
    if (dataMatch?.[1]) {
      try {
        collectSerializedTracks(JSON.parse(dataMatch[1].trim()), tracks, seen, cover, country, ogTitle);
      } catch {
        // Ignore
      }
    }
  }

  if (tracks.length === 0) {
    throw new Error('Could not extract tracks from this Apple Music collection. Make sure it is public.');
  }

  return {
    kind: 'collection',
    collectionType,
    platform: 'apple_music',
    platformLabel: 'Apple Music',
    sourceUrl,
    normalizedUrl,
    id: `am-${collectionType}-${collectionId}`,
    title: ogTitle,
    subtitle: `${creator} • ${tracks.length} tracks`,
    creator,
    thumbnail: cover || tracks[0]?.thumbnail || '',
    trackCount: tracks.length,
    tracks,
    resolvedAt: Date.now(),
  };
}

export async function resolveAppleMusicCollection(
  sourceUrl: string,
  normalizedUrl: string,
): Promise<CollectionManifest> {
  const info = parseAppleCollectionInfo(normalizedUrl);
  if (!info) throw new Error('Invalid Apple Music album or playlist link.');

  if (info.type === 'album') {
    const itunesAlbum = await resolveAppleAlbumViaItunes(info.country, info.id, sourceUrl, normalizedUrl);
    if (itunesAlbum) return itunesAlbum;
  }

  return resolveApplePlaylistViaSsr(info.country, info.id, info.type, sourceUrl, normalizedUrl);
}

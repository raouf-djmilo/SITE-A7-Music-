import type {
  CollectionManifest,
  CollectionTrackItem,
} from '../types/universalDownload.types';
import {
  DESKTOP_CHROME_UA,
  extractNextData,
  fetchPageHtml,
  formatDurationLabel,
} from '../extractors/extractor.interface';

interface SpotifyEmbedTrack {
  uid?: string;
  uri?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
  isExplicit?: boolean;
}

interface SpotifyEmbedEntity {
  id?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  coverArt?: {sources?: {url?: string; width?: number}[]};
  visualIdentity?: {image?: {url?: string; maxWidth?: number}[]};
  trackList?: SpotifyEmbedTrack[];
}

function parseSpotifyCollectionUrl(urlStr: string): {type: 'album' | 'playlist'; id: string} | null {
  try {
    const u = new URL(urlStr);
    const m = u.pathname.match(/\/(album|playlist)\/([a-zA-Z0-9]{16,32})/);
    if (!m) return null;
    return {type: m[1] as 'album' | 'playlist', id: m[2]};
  } catch {
    return null;
  }
}

function pickBestCover(entity?: SpotifyEmbedEntity): string {
  const sources = entity?.coverArt?.sources ?? [];
  if (sources.length > 0) {
    const sorted = [...sources].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  const vis = entity?.visualIdentity?.image ?? [];
  if (vis.length > 0) {
    const sorted = [...vis].sort((a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  return '';
}

function trackUriToUrl(uri?: string): string {
  if (!uri) return '';
  const m = uri.match(/spotify:track:([a-zA-Z0-9]+)/);
  return m?.[1] ? `https://open.spotify.com/track/${m[1]}` : '';
}

export async function resolveSpotifyCollection(
  sourceUrl: string,
  normalizedUrl: string,
): Promise<CollectionManifest> {
  const parsed = parseSpotifyCollectionUrl(normalizedUrl);
  if (!parsed) throw new Error('Invalid Spotify album or playlist URL.');

  const embedUrl = `https://open.spotify.com/embed/${parsed.type}/${parsed.id}`;
  const [{html}, oembedResp] = await Promise.all([
    fetchPageHtml(embedUrl, DESKTOP_CHROME_UA),
    fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(normalizedUrl)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{title?: string; thumbnail_url?: string}>) : null))
      .catch(() => null),
  ]);

  const nextData = extractNextData(html) as {
    props?: {pageProps?: {state?: {data?: {entity?: SpotifyEmbedEntity}}}};
  } | null;

  const entity = nextData?.props?.pageProps?.state?.data?.entity;
  const rawList = entity?.trackList ?? [];
  if (!rawList.length) {
    throw new Error('Could not load tracks from this Spotify collection. Ensure the album or playlist is public.');
  }

  const title = entity?.name?.trim() || entity?.title?.trim() || oembedResp?.title?.trim() || 'Spotify Collection';
  const creator =
    entity?.subtitle?.trim() ||
    (parsed.type === 'album' ? rawList[0]?.subtitle?.trim() || 'Spotify Artist' : 'Spotify Playlist');
  const thumbnail = pickBestCover(entity) || oembedResp?.thumbnail_url || '';

  const tracks: CollectionTrackItem[] = rawList.slice(0, 100).map((item, idx) => {
    const durationSec = Math.round((item.duration ?? 0) / 1000);
    const trackIdMatch = item.uri?.match(/spotify:track:([a-zA-Z0-9]+)/);
    const trackId = trackIdMatch?.[1] || item.uid || `${parsed.id}-${idx + 1}`;
    return {
      index: idx + 1,
      id: `sp-${trackId}`,
      title: item.title?.trim() || `Track ${idx + 1}`,
      artist: item.subtitle?.trim() || creator,
      album: parsed.type === 'album' ? title : undefined,
      durationSec,
      durationLabel: formatDurationLabel(durationSec),
      thumbnail,
      sourceUrl: trackUriToUrl(item.uri) || normalizedUrl,
      explicit: Boolean(item.isExplicit),
      platform: 'spotify',
    };
  });

  return {
    kind: 'collection',
    collectionType: parsed.type,
    platform: 'spotify',
    platformLabel: 'Spotify',
    sourceUrl,
    normalizedUrl,
    id: `sp-${parsed.type}-${parsed.id}`,
    title,
    subtitle: `${creator} • ${tracks.length} tracks`,
    creator,
    thumbnail,
    trackCount: tracks.length,
    tracks,
    resolvedAt: Date.now(),
  };
}

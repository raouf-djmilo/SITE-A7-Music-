import type {
  CollectionManifest,
  CollectionTrackItem,
  SupportedPlatform,
} from '../types/universalDownload.types';
import {formatDurationLabel, upgradeCoverTo1200} from '../extractors/extractor.interface';

interface YtRunsText {
  simpleText?: string;
  runs?: {text?: string}[];
}

function readYtText(obj?: YtRunsText): string {
  if (!obj) return '';
  if (obj.simpleText) return obj.simpleText.trim();
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || '').join('').trim();
  return '';
}

function parseClockDuration(label: string): number {
  const parts = label.trim().split(':').map((n) => Number.parseInt(n, 10)).filter((n) => !Number.isNaN(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function walkPlaylistItems(node: unknown, out: CollectionTrackItem[], seen: Set<string>, isMusic: boolean): void {
  if (!node || typeof node !== 'object' || out.length >= 100) return;
  if (Array.isArray(node)) {
    for (const item of node) walkPlaylistItems(item, out, seen, isMusic);
    return;
  }

  const obj = node as Record<string, unknown>;
  const renderer = obj['playlistVideoRenderer'] as
    | {
        videoId?: string;
        title?: YtRunsText;
        shortBylineText?: YtRunsText;
        lengthSeconds?: string;
        lengthText?: YtRunsText;
        thumbnail?: {thumbnails?: {url?: string}[]};
      }
    | undefined;

  if (renderer?.videoId && !seen.has(renderer.videoId)) {
    seen.add(renderer.videoId);
    const title = readYtText(renderer.title) || `Track ${out.length + 1}`;
    const artist = readYtText(renderer.shortBylineText).replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube';
    const durSec =
      Number.parseInt(renderer.lengthSeconds ?? '', 10) ||
      parseClockDuration(readYtText(renderer.lengthText));
    const thumb =
      renderer.thumbnail?.thumbnails?.at(-1)?.url ||
      `https://i.ytimg.com/vi/${renderer.videoId}/hqdefault.jpg`;
    out.push({
      index: out.length + 1,
      id: renderer.videoId,
      title,
      artist,
      durationSec: Number.isFinite(durSec) ? durSec : 0,
      durationLabel: formatDurationLabel(Number.isFinite(durSec) ? durSec : 0),
      thumbnail: upgradeCoverTo1200(thumb),
      sourceUrl: isMusic
        ? `https://music.youtube.com/watch?v=${renderer.videoId}`
        : `https://www.youtube.com/watch?v=${renderer.videoId}`,
      platform: isMusic ? 'youtube_music' : 'youtube',
    });
    return;
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') walkPlaylistItems(val, out, seen, isMusic);
  }
}

export async function resolveYoutubeCollection(
  sourceUrl: string,
  normalizedUrl: string,
  platform: SupportedPlatform,
): Promise<CollectionManifest> {
  const u = new URL(normalizedUrl);
  const listId = u.searchParams.get('list')?.trim();
  if (!listId) throw new Error('Missing YouTube playlist ID.');

  const browseId = listId.startsWith('VL') ? listId : `VL${listId}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 6500);
  const resp = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    method: 'POST',
    signal: ac.signal,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({
      browseId,
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250201.00.00',
          hl: 'en',
          gl: 'US',
        },
      },
    }),
  });
  clearTimeout(timer);

  if (!resp.ok) throw new Error(`YouTube playlist lookup failed (HTTP ${resp.status}).`);

  const json = (await resp.json()) as {
    metadata?: {playlistMetadataRenderer?: {title?: string}};
    header?: {playlistHeaderRenderer?: {title?: YtRunsText; ownerText?: YtRunsText}};
  };

  const isMusic = platform === 'youtube_music' || listId.startsWith('OLAK');
  const tracks: CollectionTrackItem[] = [];
  const seen = new Set<string>();
  walkPlaylistItems(json, tracks, seen, isMusic);

  if (tracks.length === 0) throw new Error('No playable tracks found in this YouTube playlist.');

  const title =
    json.metadata?.playlistMetadataRenderer?.title ||
    readYtText(json.header?.playlistHeaderRenderer?.title) ||
    'YouTube Playlist';
  const creator =
    readYtText(json.header?.playlistHeaderRenderer?.ownerText) ||
    (isMusic ? 'YouTube Music' : 'YouTube');

  return {
    kind: 'collection',
    collectionType: listId.startsWith('OLAK') ? 'album' : 'playlist',
    platform: isMusic ? 'youtube_music' : 'youtube',
    platformLabel: isMusic ? 'YouTube Music' : 'YouTube',
    sourceUrl,
    normalizedUrl,
    id: `yt-list-${listId}`,
    title,
    subtitle: `${creator} • ${tracks.length} tracks`,
    creator,
    thumbnail: tracks[0]?.thumbnail || '',
    trackCount: tracks.length,
    tracks,
    resolvedAt: Date.now(),
  };
}

import type {MediaManifest} from '../types/universalDownload.types';
import {resolveStudioAudioMaster} from '../core/musicMatcher';
import {
  DESKTOP_CHROME_UA,
  extractMetaTag,
  fetchPageHtml,
  formatDurationLabel,
  upgradeCoverTo1200,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

interface ItunesTrackLookup {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
  trackExplicitness?: string;
}

function parseAppleTrackIds(urlStr: string): {country: string; trackId: string | null} {
  try {
    const u = new URL(urlStr);
    const parts = u.pathname.split('/').filter(Boolean);
    const country = parts[0] && parts[0].length === 2 ? parts[0].toLowerCase() : 'us';
    const qTrack = u.searchParams.get('i');
    if (qTrack && /^\d+$/.test(qTrack)) return {country, trackId: qTrack};
    const songIdx = parts.indexOf('song');
    if (songIdx >= 0) {
      const id = parts[parts.length - 1];
      if (id && /^\d+$/.test(id)) return {country, trackId: id};
    }
    return {country, trackId: null};
  } catch {
    return {country: 'us', trackId: null};
  }
}

export const appleMusicExtractor: PlatformExtractorPlugin = {
  platform: 'apple_music',
  isMusicOnly: true,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const {country, trackId} = parseAppleTrackIds(ctx.normalizedUrl);

    let title = ctx.request?.hintTitle?.trim() || '';
    let artist = ctx.request?.hintArtist?.trim() || '';
    let album = ctx.request?.hintAlbum?.trim();
    let durationSec = ctx.request?.hintDurationSec || 0;
    let cover = ctx.request?.hintThumbnail || '';
    let explicit = false;

    if (trackId) {
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 4500);
        const resp = await fetch(
          `https://itunes.apple.com/lookup?id=${encodeURIComponent(trackId)}&country=${encodeURIComponent(country)}`,
          {signal: ac.signal},
        );
        clearTimeout(timer);
        if (resp.ok) {
          const json = (await resp.json()) as {results?: ItunesTrackLookup[]};
          const item = json.results?.[0];
          if (item?.trackName) {
            title = item.trackName;
            artist = item.artistName || artist;
            album = item.collectionName || album;
            durationSec = Math.round((item.trackTimeMillis ?? 0) / 1000) || durationSec;
            cover = upgradeCoverTo1200(item.artworkUrl100 || cover);
            explicit = item.trackExplicitness === 'explicit';
          }
        }
      } catch {
        // Fallback to HTML meta extraction
      }
    }

    if (!title) {
      try {
        const {html} = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA);
        const ogTitle = extractMetaTag(html, 'og:title') || '';
        const cleaned = ogTitle.replace(/\s+on\s+Apple\s+Music$/i, '').trim();
        const byMatch = cleaned.match(/^(.+?)\s+by\s+(.+)$/i);
        if (byMatch) {
          title = byMatch[1].trim();
          artist = artist || byMatch[2].trim();
        } else {
          title = cleaned;
        }
        cover = cover || upgradeCoverTo1200(extractMetaTag(html, 'og:image') || '');
      } catch {
        // Ignore
      }
    }

    if (!title) {
      throw new Error('Could not resolve track details from this Apple Music link.');
    }

    const matched = await resolveStudioAudioMaster({
      title,
      artist,
      album,
      durationSec,
      sourceUrl: ctx.normalizedUrl,
    });

    const finalDur = durationSec || matched.durationSec;

    return {
      kind: 'music_only',
      platform: 'apple_music',
      platformLabel: 'Apple Music',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `am-${trackId || matched.matchedVideoId || Date.now()}`,
      title,
      artist: artist || 'Apple Music Artist',
      album,
      durationSec: finalDur,
      durationLabel: formatDurationLabel(finalDur),
      thumbnail: upgradeCoverTo1200(cover),
      isSquareArt: true,
      explicit,
      videoVariants: [],
      audioMaster: matched.audioMaster,
      defaultAudioOnly: true,
      matchedVideoId: matched.matchedVideoId,
      matchTier: matched.matchTier,
      matchConfidence: matched.matchConfidence,
      resolvedAt: Date.now(),
    };
  },
};

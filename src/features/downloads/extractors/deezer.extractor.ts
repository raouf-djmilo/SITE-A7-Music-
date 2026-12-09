import type {MediaManifest} from '../types/universalDownload.types';
import {resolveStudioAudioMaster} from '../core/musicMatcher';
import {
  formatDurationLabel,
  lookupItunesHdArtwork,
  upgradeCoverTo1200,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

export const deezerExtractor: PlatformExtractorPlugin = {
  platform: 'deezer',
  isMusicOnly: true,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const trackId = ctx.normalizedUrl.match(/\/track\/(\d+)/)?.[1];
    if (!trackId) {
      throw new Error('Could not find a Deezer track ID in this URL.');
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    const resp = await fetch(`https://api.deezer.com/track/${encodeURIComponent(trackId)}`, {
      signal: ac.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`Deezer metadata lookup failed (HTTP ${resp.status}).`);
    }

    const data = (await resp.json()) as {
      id?: number;
      title?: string;
      duration?: number;
      isrc?: string;
      explicit_lyrics?: boolean;
      artist?: {name?: string};
      album?: {title?: string; cover_xl?: string; cover_big?: string};
      error?: {message?: string};
    };

    if (data.error || !data.title) {
      throw new Error(data.error?.message || 'Could not load Deezer track details.');
    }

    const title = data.title.trim();
    const artist = data.artist?.name?.trim() || 'Deezer Artist';
    const album = data.album?.title?.trim();
    const durationSec = data.duration ?? 0;

    const [matched, hdCover] = await Promise.all([
      resolveStudioAudioMaster({
        title,
        artist,
        album,
        durationSec,
        sourceUrl: ctx.normalizedUrl,
        isrc: data.isrc,
      }),
      lookupItunesHdArtwork(artist, title),
    ]);

    const cover = hdCover || upgradeCoverTo1200(data.album?.cover_xl || data.album?.cover_big || '');
    const finalDur = durationSec || matched.durationSec;

    return {
      kind: 'music_only',
      platform: 'deezer',
      platformLabel: 'Deezer',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `dz-${trackId}`,
      title,
      artist,
      album,
      durationSec: finalDur,
      durationLabel: formatDurationLabel(finalDur),
      thumbnail: cover,
      isSquareArt: true,
      explicit: Boolean(data.explicit_lyrics),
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

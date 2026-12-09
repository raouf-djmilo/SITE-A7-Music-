import type {MediaManifest} from '../types/universalDownload.types';
import {resolveStudioAudioMaster} from '../core/musicMatcher';
import {
  DESKTOP_CHROME_UA,
  extractNextData,
  fetchPageHtml,
  formatDurationLabel,
  lookupItunesHdArtwork,
  upgradeCoverTo1200,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

interface SpotifyTrackEmbedEntity {
  id?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
  isExplicit?: boolean;
  artists?: {name?: string}[];
  coverArt?: {sources?: {url?: string; width?: number}[]};
  visualIdentity?: {image?: {url?: string; maxWidth?: number}[]};
}

export const spotifyExtractor: PlatformExtractorPlugin = {
  platform: 'spotify',
  isMusicOnly: true,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const trackId = ctx.normalizedUrl.match(/\/track\/([a-zA-Z0-9]{16,32})/)?.[1];
    let title = ctx.request?.hintTitle?.trim() || '';
    let artist = ctx.request?.hintArtist?.trim() || '';
    const album = ctx.request?.hintAlbum?.trim();
    let durationSec = ctx.request?.hintDurationSec || 0;
    let cover = ctx.request?.hintThumbnail || '';
    let explicit = false;

    if (trackId && (!title || !artist || !durationSec)) {
      try {
        const [{html}, oembed] = await Promise.all([
          fetchPageHtml(`https://open.spotify.com/embed/track/${trackId}`, DESKTOP_CHROME_UA),
          fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(ctx.normalizedUrl)}`)
            .then((r) => (r.ok ? (r.json() as Promise<{title?: string; thumbnail_url?: string}>) : null))
            .catch(() => null),
        ]);

        const nextData = extractNextData(html) as {
          props?: {pageProps?: {state?: {data?: {entity?: SpotifyTrackEmbedEntity}}}};
        } | null;

        const entity = nextData?.props?.pageProps?.state?.data?.entity;
        if (entity) {
          title = title || entity.name?.trim() || entity.title?.trim() || '';
          artist =
            artist ||
            entity.artists?.map((a) => a.name).filter(Boolean).join(', ') ||
            entity.subtitle?.trim() ||
            '';
          if (!durationSec && entity.duration) {
            durationSec = Math.round(entity.duration / 1000);
          }
          explicit = Boolean(entity.isExplicit);
          const sources = entity.coverArt?.sources ?? [];
          const bestSrc = [...sources].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url;
          const visSrc = [...(entity.visualIdentity?.image ?? [])].sort(
            (a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0),
          )[0]?.url;
          cover = cover || bestSrc || visSrc || oembed?.thumbnail_url || '';
        } else if (oembed?.title) {
          title = title || oembed.title;
          cover = cover || oembed.thumbnail_url || '';
        }
      } catch {
        // Continue with hint metadata if provided
      }
    }

    if (!title) {
      throw new Error('Could not read track metadata from this Spotify link.');
    }

    const [matched, hdCover] = await Promise.all([
      resolveStudioAudioMaster({
        title,
        artist,
        album,
        durationSec,
        sourceUrl: ctx.normalizedUrl,
      }),
      lookupItunesHdArtwork(artist, title),
    ]);

    const finalDur = durationSec || matched.durationSec;

    return {
      kind: 'music_only',
      platform: 'spotify',
      platformLabel: 'Spotify',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `sp-${trackId || matched.matchedVideoId || Date.now()}`,
      title,
      artist: artist || 'Spotify Artist',
      album,
      durationSec: finalDur,
      durationLabel: formatDurationLabel(finalDur),
      thumbnail: hdCover || upgradeCoverTo1200(cover),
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

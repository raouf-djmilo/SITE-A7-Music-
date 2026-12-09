import type {MediaManifest} from '../types/universalDownload.types';
import {probeYouTubeAudioStreams} from '../core/musicMatcher';
import {
  formatDurationLabel,
  lookupItunesHdArtwork,
  upgradeCoverTo1200,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

function extractYtmVideoId(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const v = u.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    return null;
  } catch {
    return null;
  }
}

export const youtubeMusicExtractor: PlatformExtractorPlugin = {
  platform: 'youtube_music',
  isMusicOnly: true,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const videoId = extractYtmVideoId(ctx.normalizedUrl);
    if (!videoId) {
      throw new Error('Could not find a valid YouTube Music track ID.');
    }

    const probed = await probeYouTubeAudioStreams(videoId);
    if (!probed.audioMaster) {
      throw new Error('Could not extract a Studio M4A audio stream from YouTube Music.');
    }

    const title = (ctx.request?.hintTitle || probed.title || 'YouTube Music Track').trim();
    const artist = (ctx.request?.hintArtist || probed.author || 'Unknown Artist')
      .replace(/\s*-\s*Topic$/i, '')
      .trim();

    const itunesArt = await lookupItunesHdArtwork(artist, title);
    const thumb =
      itunesArt ||
      upgradeCoverTo1200(ctx.request?.hintThumbnail) ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    const dur = probed.durationSec || ctx.request?.hintDurationSec || 0;

    return {
      kind: 'music_only',
      platform: 'youtube_music',
      platformLabel: 'YouTube Music',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: ctx.normalizedUrl,
      id: `ytm-${videoId}`,
      title,
      artist,
      album: ctx.request?.hintAlbum,
      durationSec: dur,
      durationLabel: formatDurationLabel(dur),
      thumbnail: thumb,
      isSquareArt: true,
      videoVariants: [],
      audioMaster: probed.audioMaster,
      defaultAudioOnly: true,
      matchedVideoId: videoId,
      matchTier: 'direct',
      matchConfidence: 1,
      resolvedAt: Date.now(),
    };
  },
};

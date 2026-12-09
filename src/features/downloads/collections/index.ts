import type {CollectionManifest, SupportedPlatform} from '../types/universalDownload.types';
import {resolveAppleMusicCollection} from './appleMusicCollection.resolver';
import {resolveSpotifyCollection} from './spotifyCollection.resolver';
import {resolveYoutubeCollection} from './youtubeCollection.resolver';

export async function resolveCollectionManifest(
  sourceUrl: string,
  normalizedUrl: string,
  platform: SupportedPlatform,
): Promise<CollectionManifest> {
  if (platform === 'apple_music') return resolveAppleMusicCollection(sourceUrl, normalizedUrl);
  if (platform === 'spotify') return resolveSpotifyCollection(sourceUrl, normalizedUrl);
  if (platform === 'youtube' || platform === 'youtube_music') {
    return resolveYoutubeCollection(sourceUrl, normalizedUrl, platform);
  }
  throw new Error('Collection resolution is currently supported for Spotify, Apple Music, and YouTube playlists/albums.');
}

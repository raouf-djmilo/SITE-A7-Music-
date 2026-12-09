import type {SupportedPlatform} from '../types/universalDownload.types';
import type {PlatformExtractorPlugin} from './extractor.interface';
import {youtubeExtractor} from './youtube.extractor';
import {youtubeMusicExtractor} from './youtubeMusic.extractor';
import {tiktokExtractor} from './tiktok.extractor';
import {instagramExtractor} from './instagram.extractor';
import {facebookExtractor} from './facebook.extractor';
import {twitterXExtractor} from './twitterX.extractor';
import {pinterestExtractor} from './pinterest.extractor';
import {snapchatExtractor} from './snapchat.extractor';
import {threadsExtractor} from './threads.extractor';
import {soundcloudExtractor} from './soundcloud.extractor';
import {telegramExtractor} from './telegram.extractor';
import {discordExtractor} from './discord.extractor';
import {spotifyExtractor} from './spotify.extractor';
import {appleMusicExtractor} from './appleMusic.extractor';
import {deezerExtractor} from './deezer.extractor';

const EXTRACTOR_REGISTRY: Partial<Record<SupportedPlatform, PlatformExtractorPlugin>> = {
  youtube: youtubeExtractor,
  youtube_music: youtubeMusicExtractor,
  tiktok: tiktokExtractor,
  instagram: instagramExtractor,
  facebook: facebookExtractor,
  twitter_x: twitterXExtractor,
  pinterest: pinterestExtractor,
  snapchat: snapchatExtractor,
  threads: threadsExtractor,
  soundcloud: soundcloudExtractor,
  telegram: telegramExtractor,
  discord: discordExtractor,
  spotify: spotifyExtractor,
  apple_music: appleMusicExtractor,
  deezer: deezerExtractor,
};

export function getPlatformExtractor(platform: SupportedPlatform): PlatformExtractorPlugin | null {
  return EXTRACTOR_REGISTRY[platform] ?? null;
}

export * from './extractor.interface';

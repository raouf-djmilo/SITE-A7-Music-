import {prepareCleanCoverJpeg} from '../../../app/core/audio-metadata-tagger';

const MAX_COVER_CACHE = 40;
const coverCache = new Map<string, Promise<Uint8Array | null>>();

/**
 * Deduplicated HD Cover Art cache for Albums & Playlists.
 * An album with 13–50 tracks shares the same cover URL: fetch, auto-crop, and JPEG-encode
 * ONCE, then serve the exact 1200x1200 JPEG buffer in 0ms to all concurrent workers.
 */
export function prepareCleanCoverJpegCached(rawArtworkUrl: string): Promise<Uint8Array | null> {
  const key = (rawArtworkUrl || '').trim();
  if (!key) return Promise.resolve(null);

  const existing = coverCache.get(key);
  if (existing) return existing;

  if (coverCache.size >= MAX_COVER_CACHE) {
    const oldest = coverCache.keys().next().value;
    if (oldest !== undefined) coverCache.delete(oldest);
  }

  const pending = prepareCleanCoverJpeg(key)
    .then((bytes) => {
      if (!bytes) coverCache.delete(key);
      return bytes;
    })
    .catch(() => {
      coverCache.delete(key);
      return null;
    });

  coverCache.set(key, pending);
  return pending;
}

export function clearCoverArtCache(): void {
  coverCache.clear();
}

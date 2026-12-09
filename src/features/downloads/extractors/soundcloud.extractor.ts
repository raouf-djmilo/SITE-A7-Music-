import type {MediaManifest} from '../types/universalDownload.types';
import {selectStrictAudioMaster} from '../core/qualityRanker';
import {resolveStudioAudioMaster} from '../core/musicMatcher';
import {
  DESKTOP_CHROME_UA,
  extractMetaTag,
  fetchPageHtml,
  formatDurationLabel,
  type ExtractorContext,
  type PlatformExtractorPlugin,
} from './extractor.interface';

let cachedClientId: string | null = null;

async function getSoundCloudClientId(pageHtml: string): Promise<string | null> {
  if (cachedClientId) return cachedClientId;
  const scripts = [...pageHtml.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[a-zA-Z0-9_-]+\.js/g)]
    .map((m) => m[0])
    .slice(-5);
  for (const scriptUrl of scripts) {
    try {
      const r = await fetch(scriptUrl);
      const js = await r.text();
      const cid = js.match(/client_id:"([a-zA-Z0-9]{24,40})"/)?.[1];
      if (cid) {
        cachedClientId = cid;
        return cid;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

export const soundcloudExtractor: PlatformExtractorPlugin = {
  platform: 'soundcloud',
  isMusicOnly: true,

  async extract(ctx: ExtractorContext): Promise<MediaManifest> {
    const {html, finalUrl} = await fetchPageHtml(ctx.normalizedUrl, DESKTOP_CHROME_UA);
    const clientId = await getSoundCloudClientId(html);

    let title = extractMetaTag(html, 'og:title') || 'SoundCloud Track';
    let artist = 'SoundCloud Artist';
    let thumb = extractMetaTag(html, 'og:image') || '';
    let durationSec = 0;

    if (clientId) {
      try {
        const resResp = await fetch(
          `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(finalUrl)}&client_id=${encodeURIComponent(clientId)}`,
        );
        if (resResp.ok) {
          const track = (await resResp.json()) as {
            id?: number;
            title?: string;
            duration?: number;
            artwork_url?: string;
            user?: {username?: string; avatar_url?: string};
            media?: {
              transcodings?: {
                url?: string;
                format?: {protocol?: string; mime_type?: string};
              }[];
            };
          };
          title = track.title || title;
          artist = track.user?.username || artist;
          durationSec = Math.round((track.duration ?? 0) / 1000);
          thumb = (track.artwork_url || track.user?.avatar_url || thumb).replace('-large.', '-t500x500.');

          const progressive = track.media?.transcodings?.find(
            (t) => t.format?.protocol === 'progressive' && t.url,
          );
          if (progressive?.url) {
            const stResp = await fetch(`${progressive.url}?client_id=${encodeURIComponent(clientId)}`);
            if (stResp.ok) {
              const stJson = (await stResp.json()) as {url?: string};
              if (stJson.url) {
                const audioMaster = selectStrictAudioMaster(
                  [
                    {
                      id: `sc-${track.id ?? Date.now()}`,
                      url: stJson.url,
                      mimeType: progressive.format?.mime_type?.split(';')[0] || 'audio/mpeg',
                      bitrateBps: 128_000,
                      hasAudio: true,
                      hasVideo: false,
                      headers: {userAgent: DESKTOP_CHROME_UA},
                      source: 'soundcloud-direct',
                    },
                  ],
                  false,
                );
                if (audioMaster) {
                  return {
                    kind: 'music_only',
                    platform: 'soundcloud',
                    platformLabel: 'SoundCloud',
                    sourceUrl: ctx.sourceUrl,
                    normalizedUrl: finalUrl,
                    id: `sc-${track.id ?? Date.now()}`,
                    title,
                    artist,
                    durationSec,
                    durationLabel: formatDurationLabel(durationSec),
                    thumbnail: thumb,
                    isSquareArt: true,
                    videoVariants: [],
                    audioMaster,
                    defaultAudioOnly: true,
                    matchTier: 'direct',
                    matchConfidence: 1,
                    resolvedAt: Date.now(),
                  };
                }
              }
            }
          }
        }
      } catch {
        // Fall through to Studio Master waterfall
      }
    }

    const matched = await resolveStudioAudioMaster({
      title,
      artist,
      durationSec,
      sourceUrl: finalUrl,
    });

    return {
      kind: 'music_only',
      platform: 'soundcloud',
      platformLabel: 'SoundCloud',
      sourceUrl: ctx.sourceUrl,
      normalizedUrl: finalUrl,
      id: `sc-${matched.matchedVideoId || Date.now()}`,
      title,
      artist,
      durationSec: matched.durationSec || durationSec,
      durationLabel: formatDurationLabel(matched.durationSec || durationSec),
      thumbnail: thumb,
      isSquareArt: true,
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

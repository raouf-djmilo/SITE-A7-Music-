import {isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

import {
  AlbumDetailResponse,
  AlbumResult,
  ArtistProfileResponse,
  CoverResolution,
  DirectInlineVideoInfo,
  HomeFeedResponse,
  PlayableMirrorsResponse,
  PlaylistDetailResponse,
  PlaylistResult,
  RadioResponse,
  SearchResponse,
  SearchSuggestResponse,
  STATIC_FALLBACK_HOME,
  STATIC_FALLBACK_TRACKS,
  StreamResolution,
  StructuredSearchResponse,
  Track,
} from './music-models';

@Injectable({providedIn: 'root'})
export class MusicEngine {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly clientSearchCache = new Map<string, Track[]>();
  private readonly clientStructuredCache = new Map<string, StructuredSearchResponse>();
  private readonly clientSuggestCache = new Map<string, SearchSuggestResponse>();
  private readonly clientArtistCache = new Map<string, ArtistProfileResponse>();
  private readonly clientAlbumCache = new Map<string, AlbumDetailResponse>();
  private readonly clientPlaylistCache = new Map<string, PlaylistDetailResponse>();
  private readonly clientCoverCache = new Map<string, CoverResolution>();
  private readonly inFlightCovers = new Map<string, Promise<CoverResolution | null>>();
  private readonly clientStreamCache = new Map<string, StreamResolution>();
  private readonly inFlightStreams = new Map<string, Promise<StreamResolution | null>>();
  private readonly clientPlayableCache = new Map<string, Track[]>();
  private readonly inFlightPlayable = new Map<string, Promise<Track[]>>();
  private readonly clientVideoBundleCache = new Map<
    string,
    {
      officialTrack: Track | null;
      directVideo: DirectInlineVideoInfo | null;
      audioStream: StreamResolution | null;
      cachedAt: number;
    }
  >();
  private readonly inFlightVideoBundles = new Map<
    string,
    Promise<{
      officialTrack: Track | null;
      directVideo: DirectInlineVideoInfo | null;
      audioStream: StreamResolution | null;
    } | null>
  >();

  private homeLoaded = false;
  private homeInFlight: Promise<HomeFeedResponse | null> | null = null;
  private searchAbort: AbortController | null = null;
  private suggestAbort: AbortController | null = null;
  private artistAbort: AbortController | null = null;
  private albumAbort: AbortController | null = null;
  private playlistAbort: AbortController | null = null;

  readonly homeFeed = signal<HomeFeedResponse>(STATIC_FALLBACK_HOME);
  readonly loadingHome = signal(false);
  /** Real network readiness for the initial live catalog — strictly driven by actual fetch state (zero fake timers). */
  readonly homeStatus = signal<'loading' | 'ready' | 'offline'>(
    isPlatformBrowser(this.platformId) ? 'loading' : 'ready',
  );
  readonly homeSlow = signal(false);
  readonly searching = signal(false);
  readonly searchResults = signal<Track[]>([]);
  readonly structuredSearch = signal<StructuredSearchResponse | null>(null);
  readonly searchSuggest = signal<SearchSuggestResponse | null>(null);
  readonly suggesting = signal(false);
  readonly lastQuery = signal('');
  readonly radioLoading = signal(false);

  readonly loadingArtist = signal(false);
  readonly artistProfile = signal<ArtistProfileResponse | null>(null);
  readonly loadingAlbum = signal(false);
  readonly albumDetail = signal<AlbumDetailResponse | null>(null);
  readonly loadingPlaylist = signal(false);
  readonly playlistDetail = signal<PlaylistDetailResponse | null>(null);

  async loadHome(forceRetry = false): Promise<HomeFeedResponse | null> {
    if (!isPlatformBrowser(this.platformId)) {
      this.homeStatus.set('ready');
      return this.homeFeed();
    }
    if (this.homeLoaded && !forceRetry) {
      this.homeStatus.set('ready');
      return this.homeFeed();
    }
    if (this.homeInFlight && !forceRetry) {
      return this.homeInFlight;
    }

    const work = (async (): Promise<HomeFeedResponse | null> => {
      this.loadingHome.set(true);
      this.homeStatus.set('loading');
      this.homeSlow.set(false);

      const slowTimer = window.setTimeout(() => {
        if (this.loadingHome()) {
          this.homeSlow.set(true);
        }
      }, 3500);

      const ac = new AbortController();
      const abortTimer = window.setTimeout(() => ac.abort(), 14000);

      try {
        const resp = await fetch('/api/music/home?v=5', {signal: ac.signal});
        if (resp.ok) {
          const data = (await resp.json()) as HomeFeedResponse;
          if (data?.quickPicks?.length) {
            this.homeFeed.set(data);
            this.homeLoaded = true;
            this.homeStatus.set('ready');
            return data;
          }
        }
        this.homeStatus.set(navigator.onLine === false ? 'offline' : 'ready');
      } catch {
        this.homeStatus.set('offline');
      } finally {
        window.clearTimeout(slowTimer);
        window.clearTimeout(abortTimer);
        this.loadingHome.set(false);
        this.homeSlow.set(false);
        this.homeInFlight = null;
      }
      return null;
    })();

    this.homeInFlight = work;
    return work;
  }

  async resolveCover(track: Track): Promise<CoverResolution | null> {
    if (
      !isPlatformBrowser(this.platformId) ||
      !track?.videoId ||
      track.videoId.startsWith('resolve:')
    ) {
      return null;
    }
    const hit = this.clientCoverCache.get(track.videoId);
    if (hit) return hit;

    const pending = this.inFlightCovers.get(track.videoId);
    if (pending) return pending;

    const work = (async (): Promise<CoverResolution | null> => {
      try {
        const url =
          `/api/music/cover?videoId=${encodeURIComponent(track.videoId)}` +
          `&title=${encodeURIComponent(track.title)}` +
          `&artist=${encodeURIComponent(track.artist)}&v=2`;
        const resp = await fetch(url);
        if (resp.ok) {
          const data = (await resp.json()) as CoverResolution;
          if (data?.artworkUrl) {
            this.setBoundedCache(this.clientCoverCache, track.videoId, data, 160);
            return data;
          }
        }
      } catch {
        // Ignore network hiccups
      } finally {
        this.inFlightCovers.delete(track.videoId);
      }
      return null;
    })();

    this.inFlightCovers.set(track.videoId, work);
    return work;
  }

  /**
   * Resolves a strict-verified direct/HLS background-playable audio stream via `/api/music/stream`
   * (served by Rust Engine v2 or Cloudflare Edge v2) with client-side TTL cache
   * and in-flight request deduplication.
   */
  async resolveStream(track: Track): Promise<StreamResolution | null> {
    if (!isPlatformBrowser(this.platformId) || !track?.videoId) return null;

    const hit = this.clientStreamCache.get(track.videoId);
    if (hit && (hit.expiresAtMs === 0 || Date.now() < hit.expiresAtMs - 60_000)) {
      return hit;
    }

    const pending = this.inFlightStreams.get(track.videoId);
    if (pending) return pending;

    const work = (async (): Promise<StreamResolution | null> => {
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 5500);
        const url =
          `/api/music/stream?videoId=${encodeURIComponent(track.videoId)}` +
          `&title=${encodeURIComponent(track.title)}` +
          `&artist=${encodeURIComponent(track.artist)}` +
          `&durationSec=${encodeURIComponent(String(Math.round(track.durationSec || 0)))}&v=4`;
        const resp = await fetch(url, {signal: ac.signal});
        clearTimeout(timer);
        if (resp.ok) {
          const data = (await resp.json()) as StreamResolution;
          if (data?.mode) {
            this.setBoundedCache(this.clientStreamCache, track.videoId, data, 80);
            return data;
          }
        }
      } catch {
        // Silent fallback to YouTube IFrame engine
      } finally {
        this.inFlightStreams.delete(track.videoId);
      }
      return null;
    })();

    this.inFlightStreams.set(track.videoId, work);
    return work;
  }

  /** Pre-resolves the next track's direct audio stream silently in the background for 0ms transitions. */
  prefetchStream(track: Track | null | undefined): void {
    if (!track || !isPlatformBrowser(this.platformId)) return;
    if (this.clientStreamCache.has(track.videoId) || this.inFlightStreams.has(track.videoId)) {
      return;
    }
    void this.resolveStream(track);
  }

  /**
   * Finds playable YouTube candidates for an embed-restricted or chart-indexed track (`purpose='audio'`)
   * OR strictly matches the Official Music Video (`purpose='video'`) with anti-fan-lyrics filtering.
   */
  async resolvePlayableMirrors(
    track: Track,
    excludeIds: string[] = [],
    options?: {purpose?: 'audio' | 'video'; signal?: AbortSignal},
  ): Promise<Track[]> {
    if (!isPlatformBrowser(this.platformId) || !track?.title) return [];
    const purpose: 'audio' | 'video' = options?.purpose === 'video' ? 'video' : 'audio';
    const sortedExclude = [...new Set(excludeIds.filter(Boolean))].sort();
    const key = `${purpose}::${track.artist.toLowerCase()}::${track.title.toLowerCase()}::${sortedExclude.join(',')}`;

    const hit = this.clientPlayableCache.get(key);
    if (hit) return hit;

    if (options?.signal?.aborted) return [];

    const pending = this.inFlightPlayable.get(key);
    if (pending) return pending;

    const work = (async (): Promise<Track[]> => {
      const ac = new AbortController();
      const onExternalAbort = () => ac.abort();
      options?.signal?.addEventListener('abort', onExternalAbort, {once: true});
      const timer = setTimeout(() => ac.abort(), 5500);
      try {
        let url =
          `/api/music/playable?videoId=${encodeURIComponent(track.videoId)}` +
          `&title=${encodeURIComponent(track.title)}` +
          `&artist=${encodeURIComponent(track.artist)}` +
          `&durationSec=${encodeURIComponent(String(Math.round(track.durationSec || 0)))}` +
          `&purpose=${purpose}`;
        if (sortedExclude.length > 0) {
          url += `&exclude=${encodeURIComponent(sortedExclude.join(','))}`;
        }
        const resp = await fetch(url, {signal: ac.signal});
        if (resp.ok) {
          const data = (await resp.json()) as PlayableMirrorsResponse;
          const candidates = data?.candidates ?? [];
          if (candidates.length > 0) {
            this.setBoundedCache(this.clientPlayableCache, key, candidates, 120);
          }
          return candidates;
        }
      } catch {
        // Silent recovery fallback handled by caller
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onExternalAbort);
        this.inFlightPlayable.delete(key);
      }
      return [];
    })();

    this.inFlightPlayable.set(key, work);
    return work;
  }

  /**
   * Resolves the highest-confidence Official Music Video for a track (prioritizing official artist channel,
   * VEVO, Clip Officiel, and ±8s duration sync while rejecting fan-uploaded lyrics videos).
   */
  async resolveOfficialVideo(track: Track, signal?: AbortSignal): Promise<Track | null> {
    const candidates = await this.resolvePlayableMirrors(track, [], {
      purpose: 'video',
      signal,
    });
    return candidates[0] ?? null;
  }

  /**
   * Single-shot resolver returning BOTH the verified Official Music Video candidate AND
   * signed direct inline video URLs (H.264 `.m3u8` HLS + progressive H.264 `.mp4`) + audio stream
   * in ONE network round-trip. Respects signed token expiry before serving from cache.
   */
  async resolveOfficialVideoBundle(
    track: Track,
    signal?: AbortSignal,
  ): Promise<{
    officialTrack: Track | null;
    directVideo: DirectInlineVideoInfo | null;
    audioStream: StreamResolution | null;
  } | null> {
    if (!isPlatformBrowser(this.platformId) || !track?.title) return null;
    const key = `vidbundle::${track.videoId}::${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;

    const hit = this.clientVideoBundleCache.get(key);
    if (hit) {
      const expiresAt = hit.directVideo?.expiresAtMs ?? 0;
      const directStillFresh =
        Boolean(hit.directVideo && (hit.directVideo.hlsUrl || hit.directVideo.mp4Url)) &&
        (expiresAt === 0 || Date.now() < expiresAt - 45_000);
      const metadataStillFresh = Date.now() - hit.cachedAt < 4 * 60 * 1000;
      if (directStillFresh && metadataStillFresh) {
        return {
          officialTrack: hit.officialTrack,
          directVideo: hit.directVideo,
          audioStream: hit.audioStream,
        };
      }
      this.clientVideoBundleCache.delete(key);
    }

    if (signal?.aborted) return null;

    const pending = this.inFlightVideoBundles.get(key);
    if (pending) return pending;

    const work = (async () => {
      const ac = new AbortController();
      const onExternalAbort = () => ac.abort();
      signal?.addEventListener('abort', onExternalAbort, {once: true});
      const timer = setTimeout(() => ac.abort(), 9500);
      try {
        const url =
          `/api/music/playable?videoId=${encodeURIComponent(track.videoId)}` +
          `&title=${encodeURIComponent(track.title)}` +
          `&artist=${encodeURIComponent(track.artist)}` +
          `&durationSec=${encodeURIComponent(String(Math.round(track.durationSec || 0)))}` +
          `&purpose=video&includeStreams=1`;
        const resp = await fetch(url, {signal: ac.signal});
        if (resp.ok) {
          const data = (await resp.json()) as PlayableMirrorsResponse;
          const candidates = data?.candidates ?? [];
          const officialTrack = candidates[0] ?? null;
          const directVideo = data?.directVideo ?? null;
          const audioStream = data?.audioStream ?? null;

          if (candidates.length > 0) {
            const playableKey = `video::${track.artist.toLowerCase()}::${track.title.toLowerCase()}::`;
            this.setBoundedCache(this.clientPlayableCache, playableKey, candidates, 120);
          }
          if (audioStream?.mode && track.videoId) {
            this.setBoundedCache(this.clientStreamCache, track.videoId, audioStream, 80);
          }

          const bundle = {
            officialTrack,
            directVideo,
            audioStream,
            cachedAt: Date.now(),
          };
          if (directVideo) {
            this.setBoundedCache(this.clientVideoBundleCache, key, bundle, 60);
          }
          return {
            officialTrack,
            directVideo,
            audioStream,
          };
        }
      } catch {
        // Handled by caller fallback
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExternalAbort);
        this.inFlightVideoBundles.delete(key);
      }
      return null;
    })();

    this.inFlightVideoBundles.set(key, work);
    return work;
  }

  /**
   * Silently pre-resolves the next track's Official Video + direct H.264/HLS stream + audio stream
   * in the background (invoked once current track passes 5s playback).
   */
  prefetchOfficialVideoBundle(track: Track | null | undefined): void {
    if (!track || !isPlatformBrowser(this.platformId) || !track.title) return;
    const key = `vidbundle::${track.videoId}::${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;
    if (this.clientVideoBundleCache.has(key) || this.inFlightVideoBundles.has(key)) {
      return;
    }
    void this.resolveOfficialVideoBundle(track);
  }

  /** Pre-resolves playable YouTube mirrors for lazy chart tracks silently in the background. */
  prefetchPlayable(track: Track | null | undefined): void {
    if (!track || !isPlatformBrowser(this.platformId)) return;
    if (!track.videoId.startsWith('resolve:')) return;
    void this.resolvePlayableMirrors(track);
  }

  /**
   * Ultra-fast Apple Music–style instant autocomplete predictions (text completions +
   * Artists with circular portraits + Songs with covers & Explicit badges + Albums).
   */
  async suggestSearch(query: string): Promise<SearchSuggestResponse | null> {
    const trimmed = query.trim();
    const key = trimmed.toLowerCase();

    if (!trimmed) {
      this.suggestAbort?.abort();
      this.suggesting.set(false);
      this.searchSuggest.set(null);
      return null;
    }

    const cached = this.clientSuggestCache.get(key);
    if (cached) {
      this.searchSuggest.set(cached);
      this.suggesting.set(false);
      return cached;
    }

    if (!isPlatformBrowser(this.platformId)) return null;

    this.suggestAbort?.abort();
    const controller = new AbortController();
    this.suggestAbort = controller;
    this.suggesting.set(true);

    try {
      const resp = await fetch(`/api/music/suggest?q=${encodeURIComponent(trimmed)}`, {
        signal: controller.signal,
      });
      if (resp.ok) {
        const data = (await resp.json()) as SearchSuggestResponse;
        if (controller.signal.aborted) return null;
        this.setBoundedCache(this.clientSuggestCache, key, data, 120);
        this.searchSuggest.set(data);
        return data;
      }
    } catch (err) {
      if ((err as {name?: string})?.name === 'AbortError') return null;
    } finally {
      if (this.suggestAbort === controller) {
        this.suggesting.set(false);
      }
    }
    return null;
  }

  /**
   * Ultra-fast Apple Music structured search (Top Results grid, Verified Artists,
   * Studio Albums, Playlists, Songs, Music Videos, and Shorts / Video Extracts) with
   * AbortController cancellation and 0ms client cache.
   */
  async searchStructured(query: string): Promise<StructuredSearchResponse | null> {
    const trimmed = query.trim();
    const key = trimmed.toLowerCase();
    this.lastQuery.set(trimmed);

    if (!trimmed) {
      this.searchAbort?.abort();
      this.searching.set(false);
      this.structuredSearch.set(null);
      this.searchResults.set([]);
      return null;
    }

    const cached = this.clientStructuredCache.get(key);
    if (cached) {
      this.structuredSearch.set(cached);
      this.searchResults.set(cached.songs);
      this.searching.set(false);
      return cached;
    }

    if (!isPlatformBrowser(this.platformId)) {
      return null;
    }

    this.searchAbort?.abort();
    const controller = new AbortController();
    this.searchAbort = controller;
    this.searching.set(true);

    try {
      const url = `/api/music/search/structured?q=${encodeURIComponent(trimmed)}`;
      const resp = await fetch(url, {signal: controller.signal});
      if (resp.ok) {
        const data = (await resp.json()) as StructuredSearchResponse;
        if (controller.signal.aborted) return null;

        this.setBoundedCache(this.clientStructuredCache, key, data, 50);
        this.structuredSearch.set(data);
        this.searchResults.set(data.songs ?? []);
        return data;
      }
    } catch (err) {
      if ((err as {name?: string})?.name === 'AbortError') {
        return null;
      }
    } finally {
      if (this.searchAbort === controller) {
        this.searching.set(false);
      }
    }

    // Clean empty result on network outage — NEVER inject fake/fixed artists or songs
    const empty: StructuredSearchResponse = {
      engine: 'a7-search-unavailable',
      query: trimmed,
      cached: false,
      latencyMs: 0,
      topResult: null,
      artists: [],
      albums: [],
      playlists: [],
      songs: [],
      videos: [],
    };
    this.structuredSearch.set(empty);
    this.searchResults.set([]);
    return empty;
  }

  async loadArtistProfile(name: string, channelId?: string): Promise<ArtistProfileResponse | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;

    const key = `${trimmed.toLowerCase()}::${(channelId ?? '').toLowerCase()}`;
    const cached = this.clientArtistCache.get(key);
    if (cached) {
      this.artistProfile.set(cached);
      this.loadingArtist.set(false);
      return cached;
    }

    if (!isPlatformBrowser(this.platformId)) return null;

    this.artistAbort?.abort();
    const controller = new AbortController();
    this.artistAbort = controller;
    this.artistProfile.set(null);
    this.loadingArtist.set(true);

    try {
      let url = `/api/music/artist?name=${encodeURIComponent(trimmed)}&v=2`;
      if (channelId) {
        url += `&channelId=${encodeURIComponent(channelId)}`;
      }
      const resp = await fetch(url, {signal: controller.signal});
      if (resp.ok) {
        const data = (await resp.json()) as ArtistProfileResponse;
        if (controller.signal.aborted) return null;

        this.setBoundedCache(this.clientArtistCache, key, data, 30);
        this.artistProfile.set(data);
        return data;
      }
    } catch (err) {
      if ((err as {name?: string})?.name === 'AbortError') return null;
    } finally {
      if (this.artistAbort === controller) {
        this.loadingArtist.set(false);
      }
    }

    // Never return fake/fixed fallback tracks or avatars for an artist profile
    this.artistProfile.set(null);
    return null;
  }

  async loadAlbumDetail(
    title: string,
    artist: string,
    collectionId?: string,
    previewAlbum?: AlbumResult,
  ): Promise<AlbumDetailResponse | null> {
    const cleanTitle = title.trim();
    const cleanArtist = artist.trim();
    if (!cleanTitle) return null;

    const key = `${cleanTitle.toLowerCase()}::${cleanArtist.toLowerCase()}::${collectionId ?? ''}`;
    const cached = this.clientAlbumCache.get(key);
    if (cached) {
      this.albumDetail.set(cached);
      this.loadingAlbum.set(false);
      return cached;
    }

    if (!isPlatformBrowser(this.platformId)) return null;

    // 0ms progressive optimistic hero preview (cover, title, artist, palette render immediately)
    if (previewAlbum) {
      this.albumDetail.set({
        engine: 'preview',
        album: previewAlbum,
        totalDurationLabel: '',
        tracks: [],
        musicVideos: [],
        moreByArtist: [],
        cached: false,
      });
    } else {
      this.albumDetail.set(null);
    }

    this.albumAbort?.abort();
    const controller = new AbortController();
    this.albumAbort = controller;
    this.loadingAlbum.set(true);

    try {
      let url = `/api/music/album?title=${encodeURIComponent(cleanTitle)}&artist=${encodeURIComponent(cleanArtist)}`;
      if (collectionId) {
        url += `&collectionId=${encodeURIComponent(collectionId)}`;
      }
      const resp = await fetch(url, {signal: controller.signal});
      if (resp.ok) {
        const data = (await resp.json()) as AlbumDetailResponse;
        if (controller.signal.aborted) return null;

        this.setBoundedCache(this.clientAlbumCache, key, data, 30);
        this.albumDetail.set(data);
        return data;
      }
    } catch (err) {
      if ((err as {name?: string})?.name === 'AbortError') return null;
    } finally {
      if (this.albumAbort === controller) {
        this.loadingAlbum.set(false);
      }
    }

    return null;
  }

  async loadPlaylistDetail(
    id: string,
    title: string,
    curator: string,
    previewPlaylist?: PlaylistResult,
  ): Promise<PlaylistDetailResponse | null> {
    const cleanId = id.trim();
    const cleanTitle = title.trim();
    const cleanCurator = curator.trim();
    if (!cleanId && !cleanTitle) return null;

    const key = `${cleanId.toLowerCase()}::${cleanTitle.toLowerCase()}`;
    const cached = this.clientPlaylistCache.get(key);
    if (cached) {
      this.playlistDetail.set(cached);
      this.loadingPlaylist.set(false);
      return cached;
    }

    if (!isPlatformBrowser(this.platformId)) return null;

    if (previewPlaylist) {
      this.playlistDetail.set({
        engine: 'preview',
        playlist: previewPlaylist,
        totalDurationLabel: '',
        tracks: [],
        musicVideos: [],
        cached: false,
      });
    } else {
      this.playlistDetail.set(null);
    }

    this.playlistAbort?.abort();
    const controller = new AbortController();
    this.playlistAbort = controller;
    this.loadingPlaylist.set(true);

    try {
      const url = `/api/music/playlist?id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(cleanTitle)}&curator=${encodeURIComponent(cleanCurator)}`;
      const resp = await fetch(url, {signal: controller.signal});
      if (resp.ok) {
        const data = (await resp.json()) as PlaylistDetailResponse;
        if (controller.signal.aborted) return null;

        this.setBoundedCache(this.clientPlaylistCache, key, data, 30);
        this.playlistDetail.set(data);
        return data;
      }
    } catch (err) {
      if ((err as {name?: string})?.name === 'AbortError') return null;
    } finally {
      if (this.playlistAbort === controller) {
        this.loadingPlaylist.set(false);
      }
    }

    return null;
  }

  async search(query: string, limit = 18): Promise<Track[]> {
    const trimmed = query.trim();
    const key = trimmed.toLowerCase();
    this.lastQuery.set(trimmed);

    if (!trimmed) {
      this.searchResults.set([]);
      return [];
    }

    const cached = this.clientSearchCache.get(key);
    if (cached) {
      this.searchResults.set(cached);
      return cached;
    }

    if (!isPlatformBrowser(this.platformId)) {
      return [];
    }

    this.searching.set(true);
    try {
      const url = `/api/music/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const data = (await resp.json()) as SearchResponse;
        const tracks = data.tracks ?? [];
        if (tracks.length > 0) {
          this.setBoundedCache(this.clientSearchCache, key, tracks, 40);
        }
        this.searchResults.set(tracks);
        return tracks;
      }
    } catch {
      // Fallback to client-side curated filtering if static hosting has no API route
    } finally {
      this.searching.set(false);
    }

    this.searchResults.set([]);
    return [];
  }

  /** Lightweight query used by PlayerEngine to find an embeddable audio fallback without mutating Search UI */
  async searchSilent(query: string, limit = 6): Promise<Track[]> {
    const trimmed = query.trim();
    if (!trimmed || !isPlatformBrowser(this.platformId)) return [];
    try {
      const url = `/api/music/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const data = (await resp.json()) as SearchResponse;
        return data.tracks ?? [];
      }
    } catch {
      // Ignore network failure during silent recovery
    }
    return [];
  }

  async fetchRadio(seed: string, mood = 'hits'): Promise<Track[]> {
    if (!isPlatformBrowser(this.platformId)) {
      return STATIC_FALLBACK_TRACKS;
    }
    this.radioLoading.set(true);
    try {
      const url = `/api/music/radio?seed=${encodeURIComponent(seed)}&mood=${encodeURIComponent(mood)}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const data = (await resp.json()) as RadioResponse;
        if (data.tracks?.length) {
          return data.tracks;
        }
      }
    } catch {
      // Fall back to curated mix
    } finally {
      this.radioLoading.set(false);
    }
    return [...STATIC_FALLBACK_TRACKS].sort(() => Math.random() - 0.5);
  }

  private setBoundedCache<T>(map: Map<string, T>, key: string, value: T, max: number): void {
    if (map.size >= max) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }
}

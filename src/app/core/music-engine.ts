import {isPlatformBrowser} from '@angular/common';
import {inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

import {
  AlbumDetailResponse,
  AlbumResult,
  ArtistProfileResponse,
  CoverResolution,
  HomeFeedResponse,
  PlaylistDetailResponse,
  PlaylistResult,
  RadioResponse,
  SearchResponse,
  STATIC_FALLBACK_HOME,
  STATIC_FALLBACK_TRACKS,
  StructuredSearchResponse,
  Track,
} from './music-models';

@Injectable({providedIn: 'root'})
export class MusicEngine {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly clientSearchCache = new Map<string, Track[]>();
  private readonly clientStructuredCache = new Map<string, StructuredSearchResponse>();
  private readonly clientArtistCache = new Map<string, ArtistProfileResponse>();
  private readonly clientAlbumCache = new Map<string, AlbumDetailResponse>();
  private readonly clientPlaylistCache = new Map<string, PlaylistDetailResponse>();
  private readonly clientCoverCache = new Map<string, CoverResolution>();

  private homeLoaded = false;
  private searchAbort: AbortController | null = null;
  private artistAbort: AbortController | null = null;
  private albumAbort: AbortController | null = null;
  private playlistAbort: AbortController | null = null;

  readonly homeFeed = signal<HomeFeedResponse>(STATIC_FALLBACK_HOME);
  readonly loadingHome = signal(false);
  readonly searching = signal(false);
  readonly searchResults = signal<Track[]>([]);
  readonly structuredSearch = signal<StructuredSearchResponse | null>(null);
  readonly lastQuery = signal('');
  readonly radioLoading = signal(false);

  readonly loadingArtist = signal(false);
  readonly artistProfile = signal<ArtistProfileResponse | null>(null);
  readonly loadingAlbum = signal(false);
  readonly albumDetail = signal<AlbumDetailResponse | null>(null);
  readonly loadingPlaylist = signal(false);
  readonly playlistDetail = signal<PlaylistDetailResponse | null>(null);

  async loadHome(): Promise<HomeFeedResponse | null> {
    if (!isPlatformBrowser(this.platformId) || this.homeLoaded) {
      return this.homeFeed();
    }
    this.loadingHome.set(true);
    try {
      const resp = await fetch('/api/music/home');
      if (resp.ok) {
        const data = (await resp.json()) as HomeFeedResponse;
        if (data?.quickPicks?.length) {
          this.homeFeed.set(data);
          this.homeLoaded = true;
          return data;
        }
      }
    } catch {
      // Curated fallback is already loaded synchronously at 0ms
    } finally {
      this.loadingHome.set(false);
    }
    return null;
  }

  async resolveCover(track: Track): Promise<CoverResolution | null> {
    if (!isPlatformBrowser(this.platformId)) return null;
    const hit = this.clientCoverCache.get(track.videoId);
    if (hit) return hit;

    try {
      const url = `/api/music/cover?videoId=${encodeURIComponent(track.videoId)}&title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist)}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const data = (await resp.json()) as CoverResolution;
        if (data?.artworkUrl) {
          this.clientCoverCache.set(track.videoId, data);
          return data;
        }
      }
    } catch {
      // Ignore network hiccups
    }
    return null;
  }

  /**
   * Ultra-fast Apple Music structured search (Top Result, Verified Artists,
   * Studio Albums, Playlists, Songs, Music Videos) with AbortController
   * cancellation and 0ms client cache.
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
      let url = `/api/music/artist?name=${encodeURIComponent(trimmed)}`;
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

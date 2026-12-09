import {isPlatformBrowser} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  OnDestroy,
  OnInit,
  PLATFORM_ID,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {RouterLink} from '@angular/router';

import {CloudAccountService, normalizeArtistKey} from '../core/cloud-account';
import {
  DownloadMediaMode,
  DownloadVideoQuality,
  LocalDownloadedTrack,
  LocalDownloadEngine,
} from '../core/download-engine';
import {
  ArtistAtmosphere,
  buildInstantCoverFluidPalette,
  CoverFluidPalette,
  createDefaultArtistAtmosphere,
  createDefaultCoverFluidPalette,
  extractAvatarAtmosphere,
  extractCoverFluidPalette,
  getCachedCoverFluidPalette,
  prefetchCoverFluidPalette,
} from '../core/color-extractor';
import {MusicEngine} from '../core/music-engine';
import {
  AlbumResult,
  ArtistResult,
  MoodMixCard,
  PlaylistResult,
  RadioStation,
  ReleaseKind,
  SearchSuggestEntity,
  StructuredSearchResponse,
  TopResultItem,
  Track,
  upgradeArtworkToHd,
  UserPlaylist,
} from '../core/music-models';
import {PlayerEngine} from '../core/player-engine';
import {ThemeState} from '../core/theme';
import {AppleFluidBackdrop} from '../shared/apple-fluid-backdrop';
import {ArtworkImg} from '../shared/artwork-img';
import {BrandLogo} from '../shared/brand-logo';
import {DownloadButton} from '../shared/download-button';
import {DownloadOptionsModal} from '../shared/download-options-modal';
import {ProceduralMixCover} from '../shared/procedural-mix-cover';
import {SmartLinkBar} from '../../features/downloads/client/smart-link-bar';
import {LyricsOverlayView} from '../../features/lyrics/lyrics-overlay-view';
import {PipController} from '../../features/player/pipController';
import {StageMediaViewport} from '../../features/player/stage-media-viewport';
import {PwaInstall} from '../../features/pwa/pwa-install';
import {PwaInstallButton} from '../../features/pwa/pwa-install-button';

type PlayerTab =
  | 'new'
  | 'new-songs-all'
  | 'home'
  | 'radio'
  | 'search'
  | 'artist'
  | 'artist-top-songs'
  | 'artist-albums'
  | 'artist-singles'
  | 'album'
  | 'yt-playlist'
  | 'recent'
  | 'liked'
  | 'artists'
  | 'downloads'
  | 'playlist';

type SearchFilter = 'all' | 'artists' | 'albums' | 'songs' | 'playlists' | 'shorts';

interface RecentSearchEntry {
  query: string;
  kind: 'query' | 'artist';
  image?: string;
  channelId?: string;
}

interface BrowseCategoryCard {
  id: string;
  title: string;
  query: string;
  gradient: string;
}

@Component({
  selector: 'app-listen-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ArtworkImg, AppleFluidBackdrop, BrandLogo, DownloadButton, DownloadOptionsModal, ProceduralMixCover, SmartLinkBar, LyricsOverlayView, StageMediaViewport, PwaInstallButton],
  host: {
    '(window:keydown)': 'onStageKeydown($event)',
  },
  template: `
    <!-- Full-viewport Dynamic Flex Shell: guarantees ZERO overlap between Center Page, Bottom Player Bar & Up Next Panel -->
    <div
      class="relative h-screen w-full overflow-hidden flex transition-colors duration-500 ease-out"
      [class.bg-[var(--player-canvas-bg)]]="_notArtistTheme()"
      [class.text-[#1d1d1f]]="_notArtistTheme()"
      [class.dark:text-[#f5f5f7]]="_notArtistTheme()"
      [class.text-white]="artistThemeActive()"
      [style.backgroundColor]="artistThemeActive() ? activeAtmosphere().canvasBg : null"
    >
      <!-- Mobile Left Sidebar Backdrop -->
      @if (sidebarOpen()) {
        <button
          type="button"
          (click)="sidebarOpen.set(false)"
          aria-label="Close sidebar"
          class="fixed inset-0 z-[39] bg-black/35 lg:hidden"
        ></button>
      }

      <!-- ─── 1. FLOATING APPLE LIQUID GLASS LEFT SIDEBAR (Refracts Bleed-Through Carousels & Artist/Album Backdrops Live) ─── -->
      <aside
        class="fixed top-0 left-0 z-40 lg:z-30 h-screen w-[244px] flex flex-col apple-liquid-sidebar transition-[transform,background-color,border-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] lg:translate-x-0"
        [class.apple-liquid-sidebar-atmospheric]="artistThemeActive()"
        [class.text-white]="artistThemeActive()"
        [class.translate-x-0]="sidebarOpen()"
        [class.-translate-x-full]="!sidebarOpen()"
      >
        <!-- Brand Header (High-Resolution A7 Music Wordmark Image — No Icon, Apple Music Grade) -->
        <div class="px-5 pt-5 pb-4 flex items-center justify-between gap-2">
          <button
            type="button"
            (click)="selectTab('new')"
            aria-label="A7 Music Home"
            class="flex items-center cursor-pointer select-none transition-opacity focus:outline-none hover:opacity-85"
          >
            <app-brand-logo [height]="22" [forceLight]="artistThemeActive()" />
          </button>

          <button
            type="button"
            (click)="sidebarOpen.set(false)"
            aria-label="Close navigation"
            class="lg:hidden w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            [class.text-[#6e6e73]]="_notArtistTheme()"
            [class.text-white/80]="artistThemeActive()"
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        <!-- Primary Navigation (Pure White Icons in Dark/Artist Mode, Crisp Charcoal in Light Mode) -->
        <div class="flex-1 overflow-y-auto px-3 pb-6 space-y-6 no-scrollbar">
          <nav aria-label="Discover" class="space-y-0.5">
            <button
              type="button"
              (click)="selectTab('search')"
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14px] font-medium transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'search'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'search'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'search'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'search'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'search'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.text-white/90]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <span>Search</span>
            </button>

            <button
              type="button"
              (click)="selectTab('home')"
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'home'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'home'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'home'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'home'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'home'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.text-white/90]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                <polyline points="9 22 9 12 15 12 15 22" />
              </svg>
              <span>Home</span>
            </button>

            <button
              type="button"
              (click)="selectTab('new')"
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'new'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'new'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'new'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'new'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'new'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.text-white/90]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <rect width="7" height="7" x="3" y="3" rx="1.5" />
                <rect width="7" height="7" x="14" y="3" rx="1.5" />
                <rect width="7" height="7" x="14" y="14" rx="1.5" />
                <rect width="7" height="7" x="3" y="14" rx="1.5" />
              </svg>
              <span>New</span>
            </button>

            <button
              type="button"
              (click)="selectTab('radio')"
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'radio'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'radio'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'radio'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'radio'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.text-white/90]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
                <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
                <circle cx="12" cy="12" r="2" />
                <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
                <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
              </svg>
              <span>Radio</span>
            </button>
          </nav>

          <!-- Library (Guest Local ⇄ Cloud Synced — Monochrome Clean Icons) -->
          <div class="space-y-0.5">
            <div class="px-3 pb-1 flex items-center justify-between gap-2">
              <p
                class="text-[11.5px] font-semibold tracking-tight"
                [class.text-[#86868b]]="_notArtistTheme()"
                [class.text-white/50]="artistThemeActive()"
              >
                Library
              </p>
              @if (cloud.isSignedIn()) {
                <span
                  class="inline-flex items-center gap-1 text-[10.5px] font-medium"
                  [class.text-emerald-600]="_notArtistTheme() && cloud.syncStatus() === 'synced'"
                  [class.dark:text-emerald-400]="_notArtistTheme() && cloud.syncStatus() === 'synced'"
                  [class.text-emerald-300]="artistThemeActive() && cloud.syncStatus() === 'synced'"
                  [class.text-amber-500]="cloud.syncStatus() === 'syncing'"
                  [class.text-[#FA243C]]="cloud.syncStatus() === 'error'"
                >
                  <span
                    class="w-1.5 h-1.5 rounded-full"
                    [class.bg-emerald-500]="cloud.syncStatus() === 'synced'"
                    [class.bg-amber-400]="cloud.syncStatus() === 'syncing'"
                    [class.animate-pulse]="cloud.syncStatus() === 'syncing'"
                    [class.bg-[#FA243C]]="cloud.syncStatus() === 'error'"
                  ></span>
                  {{ cloud.syncStatus() === 'syncing' ? 'Syncing' : cloud.syncStatus() === 'error' ? 'Retry' : 'Synced' }}
                </span>
              }
            </div>

            <button
              type="button"
              (click)="selectTab('recent')"
              class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'recent'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'recent'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'recent'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'recent'"
              [class.text-[#515154]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <span class="flex items-center gap-2.5 truncate">
                <svg
                  class="w-4 h-4 shrink-0"
                  [class.text-[#1d1d1f]/85]="_notArtistTheme()"
                  [class.dark:text-white/90]="_notArtistTheme()"
                  [class.text-white/90]="artistThemeActive()"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                <span class="truncate">Recently Played</span>
              </span>
              @if (player.recentlyPlayed().length > 0) {
                <span
                  class="text-[11px] tabular-nums"
                  [class.text-[#86868b]]="_notArtistTheme()"
                  [class.text-white/55]="artistThemeActive()"
                >
                  {{ player.recentlyPlayed().length }}
                </span>
              }
            </button>

            <button
              type="button"
              (click)="selectTab('liked')"
              class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'liked'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'liked'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'liked'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'liked'"
              [class.text-[#515154]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <span class="flex items-center gap-2.5 truncate">
                <svg
                  class="w-4 h-4 shrink-0"
                  [class.text-[#1d1d1f]/85]="_notArtistTheme()"
                  [class.dark:text-white/90]="_notArtistTheme()"
                  [class.text-white/90]="artistThemeActive()"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
                <span class="truncate">Liked Songs</span>
              </span>
              @if (player.likedTracks().length > 0) {
                <span
                  class="text-[11px] tabular-nums"
                  [class.text-[#86868b]]="_notArtistTheme()"
                  [class.text-white/55]="artistThemeActive()"
                >
                  {{ player.likedTracks().length }}
                </span>
              }
            </button>

            <button
              type="button"
              (click)="selectTab('artists')"
              class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'artists'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'artists'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'artists'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'artists'"
              [class.text-[#515154]]="_notArtistTheme() && activeTab() !== 'artists'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'artists'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'artists'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'artists'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <span class="flex items-center gap-2.5 truncate">
                <svg
                  class="w-4 h-4 shrink-0"
                  [class.text-[#1d1d1f]/85]="_notArtistTheme()"
                  [class.dark:text-white/90]="_notArtistTheme()"
                  [class.text-white/90]="artistThemeActive()"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
                <span class="truncate">Artists</span>
              </span>
              @if (cloud.favoriteArtists().length > 0) {
                <span
                  class="text-[11px] tabular-nums"
                  [class.text-[#86868b]]="_notArtistTheme()"
                  [class.text-white/55]="artistThemeActive()"
                >
                  {{ cloud.favoriteArtists().length }}
                </span>
              }
            </button>

            <button
              type="button"
              (click)="selectTab('downloads')"
              class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer focus:outline-none"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'downloads'"
              [class.dark:bg-white/[0.11]]="_notArtistTheme() && activeTab() === 'downloads'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'downloads'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'downloads'"
              [class.text-[#515154]]="_notArtistTheme() && activeTab() !== 'downloads'"
              [class.dark:text-white/80]="_notArtistTheme() && activeTab() !== 'downloads'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'downloads'"
              [class.dark:hover:bg-white/[0.06]]="_notArtistTheme() && activeTab() !== 'downloads'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <span class="flex items-center gap-2.5 truncate">
                <svg
                  class="w-4 h-4 shrink-0"
                  [class.text-[#1d1d1f]/85]="_notArtistTheme()"
                  [class.dark:text-white/90]="_notArtistTheme()"
                  [class.text-white/90]="artistThemeActive()"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" x2="12" y1="15" y2="3" />
                </svg>
                <span class="truncate">Downloads</span>
              </span>
              <span class="flex items-center gap-1.5 shrink-0">
                @if (downloads.activeCount() > 0) {
                  <span class="w-2 h-2 rounded-full bg-[#FA243C] animate-pulse" title="Downloading..."></span>
                }
                @if (downloads.downloadCount() > 0) {
                  <span
                    class="text-[11px] tabular-nums"
                    [class.text-[#86868b]]="_notArtistTheme()"
                    [class.text-white/55]="artistThemeActive()"
                  >
                    {{ downloads.downloadCount() }}
                  </span>
                }
              </span>
            </button>
          </div>

          <!-- Playlists -->
          <div class="space-y-1">
            <div class="px-3 flex items-center justify-between">
              <p
                class="text-[11.5px] font-semibold tracking-tight"
                [class.text-[#86868b]]="_notArtistTheme()"
                [class.text-white/50]="artistThemeActive()"
              >
                Playlists
              </p>
              <button
                type="button"
                (click)="creatingPlaylist.set(!creatingPlaylist())"
                aria-label="Create new playlist"
                class="w-6 h-6 rounded-md flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer focus:outline-none"
                [class.text-[#1d1d1f]/80]="_notArtistTheme()"
                [class.dark:text-white/85]="_notArtistTheme()"
                [class.text-white/85]="artistThemeActive()"
              >
                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14" />
                  <path d="M12 5v14" />
                </svg>
              </button>
            </div>

            @if (creatingPlaylist()) {
              <form (submit)="createNewPlaylist($event)" class="px-2 flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  [value]="newPlaylistName()"
                  (input)="onNewPlaylistInput($event)"
                  placeholder="Playlist name"
                  class="flex-1 min-w-0 h-8 px-2.5 rounded-lg text-xs bg-black/[0.05] dark:bg-white/[0.08] border border-black/[0.08] dark:border-white/[0.12] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/50"
                />
                <button
                  type="submit"
                  class="h-8 px-2.5 rounded-lg text-xs font-semibold bg-[#FA243C] text-white cursor-pointer shrink-0"
                >
                  Add
                </button>
              </form>
            }

            @for (pl of player.playlists(); track pl.id) {
              <button
                type="button"
                (click)="openPlaylist(pl.id)"
                class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer"
                [class.bg-black/[0.06]]="activeTab() === 'playlist' && activePlaylistId() === pl.id"
                [class.dark:bg-white/[0.09]]="activeTab() === 'playlist' && activePlaylistId() === pl.id"
                [class.text-[#1d1d1f]]="activeTab() === 'playlist' && activePlaylistId() === pl.id"
                [class.dark:text-white]="activeTab() === 'playlist' && activePlaylistId() === pl.id"
                [class.text-[#515154]]="!(activeTab() === 'playlist' && activePlaylistId() === pl.id)"
                [class.dark:text-[#b4b4bd]]="!(activeTab() === 'playlist' && activePlaylistId() === pl.id)"
                [class.hover:bg-black/[0.04]]="!(activeTab() === 'playlist' && activePlaylistId() === pl.id)"
                [class.dark:hover:bg-white/[0.05]]="!(activeTab() === 'playlist' && activePlaylistId() === pl.id)"
              >
                <span class="truncate">{{ pl.name }}</span>
                <span class="text-[11px] tabular-nums text-[#86868b]">{{ pl.tracks.length }}</span>
              </button>
            }
          </div>
        </div>

        <!-- Sidebar Bottom Account Sync, Appearance & Portal Links (Seamless — Zero Harsh Border Lines) -->
        <div class="px-3.5 py-3.5 space-y-2.5 transition-colors">
          <app-pwa-install-button variant="sidebar" />
          <!-- Unified A7 Account (Google Sign-In ⇄ Live Cloud Sync · Borderless Seamless Surface) -->
          @if (cloud.user(); as user) {
            <div
              class="rounded-2xl p-2.5 transition-colors"
              [class]="artistThemeActive() ? 'bg-white/[0.09]' : 'bg-black/[0.035] dark:bg-white/[0.055]'"
            >
              <div class="flex items-center gap-2.5 min-w-0">
                <div class="relative shrink-0">
                  @if (user.photoURL) {
                    <img
                      [src]="user.photoURL"
                      [alt]="user.displayName"
                      referrerpolicy="no-referrer"
                      class="w-9 h-9 rounded-full object-cover"
                    />
                  } @else {
                    <div class="w-9 h-9 rounded-full bg-gradient-to-br from-[#FA243C] to-[#FF375F] text-white text-xs font-bold flex items-center justify-center">
                      {{ user.displayName.slice(0, 1).toUpperCase() }}
                    </div>
                  }
                  <span
                    class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2"
                    [class.ring-[#f5f5f7]]="_notArtistTheme() && !theme.isDark()"
                    [class.ring-[#1c1c1e]]="_notArtistTheme() && theme.isDark()"
                    [class.ring-black/60]="artistThemeActive()"
                    [class.bg-emerald-500]="cloud.syncStatus() === 'synced'"
                    [class.bg-amber-400]="cloud.syncStatus() === 'syncing'"
                    [class.bg-[#FA243C]]="cloud.syncStatus() === 'error'"
                  ></span>
                </div>

                <div class="min-w-0 flex-1">
                  <p
                    class="text-[12.5px] font-semibold truncate leading-tight"
                    [class.text-[#1d1d1f]]="_notArtistTheme()"
                    [class.dark:text-white]="_notArtistTheme()"
                    [class.text-white]="artistThemeActive()"
                  >
                    {{ user.displayName }}
                  </p>
                  <p
                    class="text-[11px] truncate leading-tight mt-0.5"
                    [class.text-[#6e6e73]]="_notArtistTheme()"
                    [class.dark:text-[#98989f]]="_notArtistTheme()"
                    [class.text-white/60]="artistThemeActive()"
                  >
                    {{ user.email || 'Cloud Sync Active' }}
                  </p>
                </div>
              </div>

              <div class="mt-2 pt-1.5 flex items-center justify-between gap-1">
                <button
                  type="button"
                  (click)="cloud.refreshCloudLibrary()"
                  class="flex-1 h-7 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  [class.text-[#515154]]="_notArtistTheme()"
                  [class.dark:text-[#d1d1d6]]="_notArtistTheme()"
                  [class.hover:bg-black/[0.05]]="_notArtistTheme()"
                  [class.dark:hover:bg-white/[0.08]]="_notArtistTheme()"
                  [class.text-white/85]="artistThemeActive()"
                  [class.hover:bg-white/[0.1]]="artistThemeActive()"
                >
                  <svg
                    class="w-3 h-3"
                    [class.animate-spin]="cloud.syncStatus() === 'syncing'"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                    <path d="M16 16h5v5" />
                  </svg>
                  <span>Sync</span>
                </button>
                <button
                  type="button"
                  (click)="cloud.signOut()"
                  class="flex-1 h-7 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  [class.text-[#FA243C]]="_notArtistTheme()"
                  [class.dark:text-[#FF375F]]="_notArtistTheme()"
                  [class.hover:bg-[#FA243C]/10]="_notArtistTheme()"
                  [class.text-rose-300]="artistThemeActive()"
                  [class.hover:bg-white/[0.1]]="artistThemeActive()"
                >
                  <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" x2="9" y1="12" y2="12" />
                  </svg>
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          } @else {
            <div class="space-y-1.5">
              <button
                type="button"
                (click)="signInWithGoogle()"
                [disabled]="cloud.signingIn()"
                class="w-full h-9 px-3 rounded-full text-[13px] font-semibold text-white inline-flex items-center justify-center gap-2 transition-all cursor-pointer apple-press disabled:opacity-60 focus:outline-none shadow-sm"
                [class.bg-[#111114]]="_notArtistTheme()"
                [class.hover:bg-black]="_notArtistTheme()"
                [class.dark:bg-white]="_notArtistTheme()"
                [class.dark:hover:bg-white/90]="_notArtistTheme()"
                [class.dark:text-[#111114]]="_notArtistTheme()"
                [class.bg-black/75]="artistThemeActive()"
                [class.hover:bg-black/90]="artistThemeActive()"
              >
                @if (cloud.signingIn()) {
                  <span class="w-3.5 h-3.5 rounded-full border-2 border-current/35 border-t-current animate-spin"></span>
                  <span>Connecting...</span>
                } @else {
                  <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="currentColor" d="M21.35 11.1H12v2.92h5.35c-.23 1.48-1.6 4.35-5.35 4.35-3.22 0-5.85-2.67-5.85-5.95s2.63-5.95 5.85-5.95c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.68 3.92 14.55 3 12 3 7.03 3 3 7.03 3 12s4.03 9 9 9c5.2 0 8.64-3.65 8.64-8.8 0-.59-.06-1.04-.15-1.45l-.14.35Z" />
                  </svg>
                  <span>Sign In with Google</span>
                }
              </button>
              <p
                class="text-[10.5px] text-center leading-snug px-1"
                [class.text-[#86868b]]="_notArtistTheme()"
                [class.text-white/55]="artistThemeActive()"
              >
                Sync library with iPhone &amp; Android
              </p>
              @if (cloud.authError(); as errMsg) {
                <p class="text-[11px] text-[#FA243C] dark:text-[#FF6482] text-center leading-snug px-1">
                  {{ errMsg }}
                </p>
              }
            </div>
          }

          <button
            type="button"
            (click)="theme.toggleTheme()"
            class="w-full flex items-center justify-between px-3 py-2 rounded-[10px] text-[13px] font-medium transition-colors cursor-pointer apple-press focus:outline-none"
            [class.text-[#515154]]="_notArtistTheme()"
            [class.dark:text-white/80]="_notArtistTheme()"
            [class.hover:bg-black/[0.04]]="_notArtistTheme()"
            [class.dark:hover:bg-white/[0.06]]="_notArtistTheme()"
            [class.text-white/85]="artistThemeActive()"
            [class.hover:bg-white/[0.09]]="artistThemeActive()"
          >
            <span>{{ theme.isDark() ? 'Light Appearance' : 'Dark Appearance' }}</span>
            @if (theme.isDark()) {
              <svg class="w-4 h-4 text-white/85" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" />
                <path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" />
                <path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" />
                <path d="m19.07 4.93-1.41 1.41" />
              </svg>
            } @else {
              <svg
                class="w-4 h-4"
                [class.text-[#1d1d1f]/80]="_notArtistTheme()"
                [class.text-white/85]="artistThemeActive()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            }
          </button>

          <div
            class="px-1 flex items-center justify-center gap-6 text-[12px]"
            [class.text-[#86868b]]="_notArtistTheme()"
            [class.text-white/55]="artistThemeActive()"
          >
            <a routerLink="/privacy" class="hover:opacity-100 transition-colors">Privacy</a>
            <span aria-hidden="true" class="opacity-40">&middot;</span>
            <a routerLink="/terms" class="hover:opacity-100 transition-colors">Terms</a>
          </div>
        </div>
      </aside>

      <!-- ─── 2. DYNAMIC CENTER STAGE (Automatically resizes & re-centers Bottom Bar when Up Next opens) ─── -->
      <div class="flex-1 min-w-0 relative flex flex-col h-screen overflow-hidden">
        <!-- Slim Mobile Header -->
        <header
          class="lg:hidden shrink-0 px-4 h-14 flex items-center justify-between backdrop-blur-md border-b z-20 transition-colors duration-500"
          [class.bg-[var(--player-canvas-bg)]/90]="_notArtistTheme()"
          [class.border-black/[0.06]]="_notArtistTheme()"
          [class.dark:border-white/[0.08]]="_notArtistTheme()"
          [class.border-white/[0.1]]="artistThemeActive()"
          [class.text-white]="artistThemeActive()"
          [style.backgroundColor]="artistThemeActive() ? activeAtmosphere().sidebarBg : null"
        >
          <div class="flex items-center gap-2.5">
            <button
              type="button"
              (click)="sidebarOpen.set(true)"
              aria-label="Open menu"
              class="w-9 h-9 -ml-1 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="4" x2="20" y1="8" y2="8" />
                <line x1="4" x2="20" y1="16" y2="16" />
              </svg>
            </button>
            <button
              type="button"
              (click)="selectTab('new')"
              aria-label="A7 Music"
              class="flex items-center select-none cursor-pointer focus:outline-none"
            >
              <app-brand-logo [height]="20" [forceLight]="artistThemeActive()" />
            </button>
          </div>

          <div class="flex items-center gap-1">
            @if (cloud.user(); as user) {
              <button
                type="button"
                (click)="sidebarOpen.set(true)"
                [attr.aria-label]="'Account: ' + user.displayName"
                class="w-8 h-8 rounded-full overflow-hidden ring-1 ring-black/10 dark:ring-white/20 mr-0.5 cursor-pointer"
              >
                @if (user.photoURL) {
                  <img [src]="user.photoURL" [alt]="user.displayName" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
                } @else {
                  <span class="w-full h-full bg-[#111114] dark:bg-white text-white dark:text-[#111114] text-xs font-bold flex items-center justify-center">
                    {{ user.displayName.slice(0, 1).toUpperCase() }}
                  </span>
                }
              </button>
            } @else {
              <button
                type="button"
                (click)="signInWithGoogle()"
                [disabled]="cloud.signingIn()"
                class="h-8 px-3 rounded-full bg-[#111114] dark:bg-white text-white dark:text-[#111114] text-xs font-semibold mr-0.5 cursor-pointer disabled:opacity-60"
              >
                {{ cloud.signingIn() ? '...' : 'Sign In' }}
              </button>
            }
            <button
              type="button"
              (click)="selectTab('search')"
              aria-label="Search"
              class="w-9 h-9 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              [class.text-[#1d1d1f]]="_notArtistTheme()"
              [class.dark:text-white]="_notArtistTheme()"
              [class.text-white]="artistThemeActive()"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
            </button>
            <button
              type="button"
              (click)="theme.toggleTheme()"
              [attr.aria-label]="theme.isDark() ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
              class="w-9 h-9 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              @if (theme.isDark()) {
                <svg class="w-4 h-4 text-white/90" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2" />
                  <path d="M12 20v2" />
                  <path d="m4.93 4.93 1.41 1.41" />
                  <path d="m17.66 17.66 1.41 1.41" />
                  <path d="M2 12h2" />
                  <path d="M20 12h2" />
                  <path d="m6.34 17.66-1.41 1.41" />
                  <path d="m19.07 4.93-1.41 1.41" />
                </svg>
              } @else {
                <svg
                  class="w-4 h-4"
                  [class.text-[#1d1d1f]]="_notArtistTheme()"
                  [class.text-white]="artistThemeActive()"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                </svg>
              }
            </button>
          </div>
        </header>

        <!-- Full-Bleed Scrollable Content Canvas (Spans behind the Floating Liquid Glass Sidebar so Carousels & Hero Backdrops refract live!) -->
        <main
          #mainScroll
          class="flex-1 overflow-y-auto overflow-x-hidden pb-36"
          [class.pt-6]="_notArtistTheme()"
          [class.lg:pt-9]="_notArtistTheme()"
        >
          <div class="w-full" [class.space-y-11]="_notArtistTheme()">
            @switch (activeTab()) {
              <!-- ═══ NEW VIEW (Live Real-Time Multi-Source Discovery + Full-Bleed Liquid Glass Carousels) ═══ -->
              @case ('new') {
                @if (music.homeStatus() === 'loading') {
                  <!-- Real-Condition Network Loading View (disappears the exact millisecond live catalog arrives — zero fake timer) -->
                  <div class="space-y-10 page-enter" role="status" aria-live="polite" aria-label="Loading music catalog">
                    <div class="a7-stage-pad flex flex-wrap items-center justify-between gap-3">
                      <div class="inline-flex items-center gap-2.5 px-4 py-2 rounded-full bg-black/[0.045] dark:bg-white/[0.07] ring-1 ring-black/[0.06] dark:ring-white/[0.1] backdrop-blur-md">
                        <span class="w-4 h-4 rounded-full border-2 border-[#FA243C] border-t-transparent animate-spin shrink-0"></span>
                        <span class="text-[13px] font-semibold text-[#1d1d1f] dark:text-white">
                          {{ music.homeSlow() ? 'Slow connection — still loading your music...' : 'Loading A7 Music...' }}
                        </span>
                      </div>
                      @if (music.homeSlow()) {
                        <button
                          type="button"
                          (click)="retryHomeFeed()"
                          class="px-3.5 py-1.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.1] dark:hover:bg-white/[0.16] text-[12px] font-semibold text-[#1d1d1f] dark:text-white cursor-pointer transition-colors"
                        >
                          Retry
                        </button>
                      }
                    </div>

                    <!-- Shimmering Best New Songs Skeleton -->
                    <section class="a7-stage-pad space-y-3.5">
                      <div class="h-6 w-44 rounded-lg a7-shimmer"></div>
                      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-8 gap-y-2.5">
                        @for (n of [1, 2, 3, 4, 5, 6, 7, 8, 9]; track n) {
                          <div class="flex items-center gap-3 py-2 border-b border-black/[0.06] dark:border-white/[0.06]">
                            <div class="w-11 h-11 rounded-[7px] a7-shimmer shrink-0"></div>
                            <div class="flex-1 space-y-2">
                              <div class="h-3.5 w-3/4 rounded a7-shimmer"></div>
                              <div class="h-3 w-1/2 rounded a7-shimmer"></div>
                            </div>
                          </div>
                        }
                      </div>
                    </section>

                    <!-- Shimmering Carousel Skeleton -->
                    <section class="a7-stage-pad space-y-3.5">
                      <div class="h-6 w-48 rounded-lg a7-shimmer"></div>
                      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-5">
                        @for (c of [1, 2, 3, 4, 5]; track c) {
                          <div class="space-y-2.5">
                            <div class="aspect-square rounded-[12px] a7-shimmer"></div>
                            <div class="h-3.5 w-3/4 rounded a7-shimmer"></div>
                            <div class="h-3 w-1/2 rounded a7-shimmer"></div>
                          </div>
                        }
                      </div>
                    </section>
                  </div>
                } @else {
                <div class="space-y-11 page-enter">
                  @if (music.homeStatus() === 'offline') {
                    <div class="a7-stage-pad">
                      <div class="rounded-[18px] px-4 py-3 bg-amber-500/[0.10] dark:bg-amber-400/[0.10] ring-1 ring-amber-500/20 flex flex-wrap items-center justify-between gap-3">
                        <div class="flex items-center gap-2.5 min-w-0">
                          <span class="w-2 h-2 rounded-full bg-amber-500 shrink-0"></span>
                          <p class="text-[13px] font-medium text-[#1d1d1f] dark:text-white truncate">
                            Weak or offline connection &mdash; showing saved catalog.
                          </p>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            (click)="retryHomeFeed()"
                            class="px-3.5 py-1.5 rounded-full bg-[#1d1d1f] dark:bg-white text-white dark:text-[#111113] text-[12px] font-semibold cursor-pointer apple-press"
                          >
                            Retry
                          </button>
                          @if (downloads.downloadCount() > 0) {
                            <button
                              type="button"
                              (click)="selectTab('downloads')"
                              class="px-3.5 py-1.5 rounded-full bg-black/[0.07] dark:bg-white/[0.12] text-[12px] font-semibold text-[#1d1d1f] dark:text-white cursor-pointer"
                            >
                              Offline Downloads ({{ downloads.downloadCount() }})
                            </button>
                          }
                        </div>
                      </div>
                    </div>
                  }
                  <!-- 1. Best New Songs (Verified Fresh Charting Hits · Clickable Header -> Full Vertical List) -->
                  <section aria-labelledby="best-new-songs-heading" class="a7-stage-pad space-y-3.5">
                    <div class="flex items-center justify-between gap-3">
                      <button
                        type="button"
                        (click)="openBestNewSongs()"
                        class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white cursor-pointer"
                      >
                        <span id="best-new-songs-heading">Best New Songs</span>
                        <svg class="w-5 h-5 text-[#86868b] group-hover:translate-x-0.5 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m9 18 6-6-6-6" />
                        </svg>
                      </button>

                      <button
                        type="button"
                        (click)="player.playCollection(music.homeFeed().quickPicks)"
                        class="text-[12.5px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                      >
                        Play All
                      </button>
                    </div>

                    <div
                      class="grid grid-cols-1 md:grid-cols-2 gap-x-8"
                      [class.xl:grid-cols-3]="!player.queueOpen()"
                      [class.2xl:grid-cols-3]="player.queueOpen()"
                    >
                      @for (track of music.homeFeed().quickPicks.slice(0, 12); track track.id) {
                        <div
                          class="group flex items-center gap-3 py-2 border-b border-black/[0.07] dark:border-white/[0.08]"
                        >
                          <button
                            type="button"
                            (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                            class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-black/5 dark:bg-white/10 ring-1 ring-black/[0.05] dark:ring-white/[0.08] cursor-pointer"
                          >
                            <img
                              [src]="track.thumbnail"
                              [alt]="track.title"
                              loading="lazy"
                              decoding="async"
                              referrerpolicy="no-referrer"
                              class="w-full h-full object-cover"
                              [class.scale-[1.35]]="isLetterboxedThumb(track)"
                            />
                            <div
                              class="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                              [class.opacity-100]="isTrackActive(track)"
                            >
                              <svg class="w-4.5 h-4.5 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                @if (isTrackActive(track) && player.isPlaying()) {
                                  <rect x="6" y="5" width="4" height="14" rx="1" />
                                  <rect x="14" y="5" width="4" height="14" rx="1" />
                                } @else {
                                  <polygon points="7 4 19 12 7 20 7 4" />
                                }
                              </svg>
                            </div>
                          </button>

                          <div class="flex-1 min-w-0">
                            <button
                              type="button"
                              (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                              class="flex items-center gap-1.5 w-full text-left cursor-pointer"
                            >
                              <span
                                class="text-[14px] font-medium truncate leading-snug"
                                [class.text-[#FA243C]]="isTrackActive(track)"
                                [class.dark:text-[#FF375F]]="isTrackActive(track)"
                                [class.text-[#1d1d1f]]="!isTrackActive(track)"
                                [class.dark:text-[#f5f5f7]]="!isTrackActive(track)"
                              >
                                {{ track.title }}
                              </span>
                              @if (track.explicit) {
                                <span
                                  class="inline-flex items-center justify-center w-[15px] h-[15px] rounded-[3px] text-[9px] font-bold shrink-0 bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80"
                                  title="Explicit"
                                >E</span>
                              }
                            </button>
                            <button
                              type="button"
                              (click)="openArtist(track.artist, track.channelId)"
                              class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate leading-snug cursor-pointer"
                            >
                              {{ track.artist }}
                            </button>
                          </div>

                          <app-download-button
                            [track]="track"
                            size="sm"
                            class="opacity-0 group-hover:opacity-100 transition-opacity"
                            [class.opacity-100]="downloads.isDownloaded(track) || !!downloads.getJobForTrack(track)"
                          />

                          <button
                            type="button"
                            (click)="openTrackPicker(track)"
                            [attr.aria-label]="'More options for ' + track.title"
                            class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] dark:text-[#98989f] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <circle cx="5" cy="12" r="1.7" />
                              <circle cx="12" cy="12" r="1.7" />
                              <circle cx="19" cy="12" r="1.7" />
                            </svg>
                          </button>
                        </div>
                      }
                    </div>
                  </section>

                  <!-- 2. New This Week (Full-Bleed Bleed-Through Carousel — Cards Glide Under Liquid Glass Sidebar!) -->
                  @if ((music.homeFeed().newReleases?.length ?? 0) > 0) {
                    <section aria-labelledby="new-this-week-heading" class="space-y-4">
                      <div class="a7-stage-pad flex items-center justify-between gap-2">
                        <h2
                          id="new-this-week-heading"
                          class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white"
                        >
                          <span>New This Week</span>
                          <svg class="w-5 h-5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </h2>
                        <span class="text-[12px] font-medium text-[#86868b]">Updated Live</span>
                      </div>

                      <div class="relative group/rail">
                        <div
                          #newWeekRail
                          class="a7-bleed-carousel gap-5 pb-2 no-scrollbar"
                        >
                          @for (alb of music.homeFeed().newReleases!; track alb.id) {
                            <article class="group shrink-0 w-[172px] sm:w-[198px] flex flex-col gap-2">
                              <div class="relative aspect-square rounded-[12px] overflow-hidden bg-black/5 dark:bg-white/10 ring-1 ring-black/[0.06] dark:ring-white/[0.08] shadow-[0_4px_16px_rgba(0,0,0,0.08)] dark:shadow-[0_8px_22px_rgba(0,0,0,0.45)]">
                                <button
                                  type="button"
                                  (click)="openAlbum(alb.title, alb.artist, alb.collectionId, alb)"
                                  class="block w-full h-full cursor-pointer"
                                >
                                  <img
                                    [src]="alb.cover"
                                    [alt]="alb.title"
                                    loading="lazy"
                                    decoding="async"
                                    referrerpolicy="no-referrer"
                                    class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                  />
                                </button>

                                <div class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"></div>

                                <button
                                  type="button"
                                  (click)="playAlbumQuick(alb)"
                                  [attr.aria-label]="'Play ' + alb.title"
                                  class="absolute bottom-2.5 left-2.5 w-8 h-8 rounded-full bg-white/90 dark:bg-black/75 backdrop-blur-md text-[#1d1d1f] dark:text-white flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                >
                                  <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <polygon points="6 4 20 12 6 20 6 4" />
                                  </svg>
                                </button>

                                <button
                                  type="button"
                                  (click)="openAlbumMenu(alb)"
                                  [attr.aria-label]="'Options for ' + alb.title"
                                  class="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-black/75 transition-all cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <circle cx="5" cy="12" r="1.7" />
                                    <circle cx="12" cy="12" r="1.7" />
                                    <circle cx="19" cy="12" r="1.7" />
                                  </svg>
                                </button>
                              </div>

                              <div class="min-w-0 px-0.5">
                                <button
                                  type="button"
                                  (click)="openAlbum(alb.title, alb.artist, alb.collectionId, alb)"
                                  class="flex items-center gap-1.5 max-w-full text-left cursor-pointer hover:underline"
                                >
                                  <span class="text-[13.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7] truncate leading-snug">
                                    {{ alb.title }}
                                  </span>
                                  @if (alb.explicit) {
                                    <span class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] text-[8.5px] font-bold shrink-0 bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80">E</span>
                                  }
                                </button>
                                <button
                                  type="button"
                                  (click)="openArtist(alb.artist)"
                                  class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate leading-snug cursor-pointer"
                                >
                                  {{ alb.artist }}
                                </button>
                              </div>
                            </article>
                          }
                        </div>

                        <button
                          type="button"
                          (click)="scrollCarousel(newWeekRail, -1)"
                          aria-label="Scroll New This Week left"
                          class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          (click)="scrollCarousel(newWeekRail, 1)"
                          aria-label="Scroll New This Week right"
                          class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                      </div>
                    </section>
                  }

                  <!-- 3. Recent Releases (Verified Recent Studio Albums & EPs — Full-Bleed Carousel Under Liquid Glass Sidebar!) -->
                  @if ((music.homeFeed().recentReleases?.length ?? 0) > 0) {
                    <section aria-labelledby="recent-releases-heading" class="space-y-4">
                      <div class="a7-stage-pad flex items-center justify-between gap-2">
                        <h2
                          id="recent-releases-heading"
                          class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white"
                        >
                          <span>Recent Releases</span>
                          <svg class="w-5 h-5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </h2>
                      </div>

                      <div class="relative group/rail">
                        <div
                          #recentReleasesRail
                          class="a7-bleed-carousel gap-5 pb-2 no-scrollbar"
                        >
                          @for (alb of music.homeFeed().recentReleases!; track alb.id) {
                            <article class="group shrink-0 w-[172px] sm:w-[198px] flex flex-col gap-2">
                              <div class="relative aspect-square rounded-[12px] overflow-hidden bg-black/5 dark:bg-white/10 ring-1 ring-black/[0.06] dark:ring-white/[0.08] shadow-[0_4px_16px_rgba(0,0,0,0.08)] dark:shadow-[0_8px_22px_rgba(0,0,0,0.45)]">
                                <button
                                  type="button"
                                  (click)="openAlbum(alb.title, alb.artist, alb.collectionId, alb)"
                                  class="block w-full h-full cursor-pointer"
                                >
                                  <img
                                    [src]="alb.cover"
                                    [alt]="alb.title"
                                    loading="lazy"
                                    decoding="async"
                                    referrerpolicy="no-referrer"
                                    class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                  />
                                </button>

                                <div class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"></div>

                                <button
                                  type="button"
                                  (click)="playAlbumQuick(alb)"
                                  [attr.aria-label]="'Play ' + alb.title"
                                  class="absolute bottom-2.5 left-2.5 w-8 h-8 rounded-full bg-white/90 dark:bg-black/75 backdrop-blur-md text-[#1d1d1f] dark:text-white flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                >
                                  <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <polygon points="6 4 20 12 6 20 6 4" />
                                  </svg>
                                </button>

                                <button
                                  type="button"
                                  (click)="openAlbumMenu(alb)"
                                  [attr.aria-label]="'Options for ' + alb.title"
                                  class="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-black/75 transition-all cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <circle cx="5" cy="12" r="1.7" />
                                    <circle cx="12" cy="12" r="1.7" />
                                    <circle cx="19" cy="12" r="1.7" />
                                  </svg>
                                </button>
                              </div>

                              <div class="min-w-0 px-0.5">
                                <button
                                  type="button"
                                  (click)="openAlbum(alb.title, alb.artist, alb.collectionId, alb)"
                                  class="flex items-center gap-1.5 max-w-full text-left cursor-pointer hover:underline"
                                >
                                  <span class="text-[13.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7] truncate leading-snug">
                                    {{ alb.title }}
                                  </span>
                                  @if (alb.explicit) {
                                    <span class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] text-[8.5px] font-bold shrink-0 bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80">E</span>
                                  }
                                </button>
                                <button
                                  type="button"
                                  (click)="openArtist(alb.artist)"
                                  class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate leading-snug cursor-pointer"
                                >
                                  {{ alb.artist }}
                                </button>
                              </div>
                            </article>
                          }
                        </div>

                        <button
                          type="button"
                          (click)="scrollCarousel(recentReleasesRail, -1)"
                          aria-label="Scroll Recent Releases left"
                          class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          (click)="scrollCarousel(recentReleasesRail, 1)"
                          aria-label="Scroll Recent Releases right"
                          class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                      </div>
                    </section>
                  }

                  <!-- 4. Trending Sounds ("Everyone's Listening" — Cross-Region Live Global + Maghreb Viral Charts) -->
                  @if ((music.homeFeed().trendingTracks?.length ?? 0) > 0) {
                    <section aria-labelledby="trending-sounds-heading" class="a7-stage-pad space-y-3.5">
                      <div class="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          (click)="player.playCollection(music.homeFeed().trendingTracks!)"
                          class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white cursor-pointer"
                        >
                          <span id="trending-sounds-heading">Trending Sounds</span>
                          <svg class="w-5 h-5 text-[#86868b] group-hover:translate-x-0.5 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                      </div>

                      <div
                        class="grid grid-cols-1 md:grid-cols-2 gap-x-8"
                        [class.xl:grid-cols-3]="!player.queueOpen()"
                        [class.2xl:grid-cols-3]="player.queueOpen()"
                      >
                        @for (track of music.homeFeed().trendingTracks!.slice(0, 12); track track.id) {
                          <div
                            class="group flex items-center gap-3 py-2 border-b border-black/[0.07] dark:border-white/[0.08]"
                          >
                            <button
                              type="button"
                              (click)="player.playTrack(track, music.homeFeed().trendingTracks!)"
                              class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-black/5 dark:bg-white/10 ring-1 ring-black/[0.05] dark:ring-white/[0.08] cursor-pointer"
                            >
                              <img
                                [src]="track.thumbnail"
                                [alt]="track.title"
                                loading="lazy"
                                decoding="async"
                                referrerpolicy="no-referrer"
                                class="w-full h-full object-cover"
                                [class.scale-[1.35]]="isLetterboxedThumb(track)"
                              />
                              <div
                                class="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                [class.opacity-100]="isTrackActive(track)"
                              >
                                <svg class="w-4.5 h-4.5 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  @if (isTrackActive(track) && player.isPlaying()) {
                                    <rect x="6" y="5" width="4" height="14" rx="1" />
                                    <rect x="14" y="5" width="4" height="14" rx="1" />
                                  } @else {
                                    <polygon points="7 4 19 12 7 20 7 4" />
                                  }
                                </svg>
                              </div>
                            </button>

                            <div class="flex-1 min-w-0">
                              <button
                                type="button"
                                (click)="player.playTrack(track, music.homeFeed().trendingTracks!)"
                                class="flex items-center gap-1.5 w-full text-left cursor-pointer"
                              >
                                <span
                                  class="text-[14px] font-medium truncate leading-snug"
                                  [class.text-[#FA243C]]="isTrackActive(track)"
                                  [class.dark:text-[#FF375F]]="isTrackActive(track)"
                                  [class.text-[#1d1d1f]]="!isTrackActive(track)"
                                  [class.dark:text-[#f5f5f7]]="!isTrackActive(track)"
                                >
                                  {{ track.title }}
                                </span>
                                @if (track.explicit) {
                                  <span class="inline-flex items-center justify-center w-[15px] h-[15px] rounded-[3px] text-[9px] font-bold shrink-0 bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80">E</span>
                                }
                              </button>
                              <button
                                type="button"
                                (click)="openArtist(track.artist, track.channelId)"
                                class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate leading-snug cursor-pointer"
                              >
                                {{ track.artist }}@if (hasNavigableAlbum(track.album)) { &middot; {{ track.album }} }
                              </button>
                            </div>

                            <app-download-button
                              [track]="track"
                              size="sm"
                              class="opacity-0 group-hover:opacity-100 transition-opacity"
                              [class.opacity-100]="downloads.isDownloaded(track) || !!downloads.getJobForTrack(track)"
                            />

                            <button
                              type="button"
                              (click)="openTrackPicker(track)"
                              [attr.aria-label]="'More options for ' + track.title"
                              class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] dark:text-[#98989f] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="19" cy="12" r="1.7" />
                              </svg>
                            </button>
                          </div>
                        }
                      </div>
                    </section>
                  }

                  <!-- 5. Updated Mixes & More Ways to Play (Full-Bleed Vivid Editorial Carousel Under Liquid Glass Sidebar!) -->
                  @if ((music.homeFeed().moodMixes?.length ?? 0) > 0) {
                    <section aria-labelledby="more-ways-heading" class="space-y-4">
                      <div class="a7-stage-pad flex items-center justify-between gap-2">
                        <h2
                          id="more-ways-heading"
                          class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white"
                        >
                          <span>Updated Playlists &amp; Mixes</span>
                          <svg class="w-5 h-5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </h2>
                      </div>

                      <div class="relative group/rail">
                        <div
                          #moodMixesRail
                          class="a7-bleed-carousel gap-5 pb-2 no-scrollbar"
                        >
                          @for (mix of music.homeFeed().moodMixes!; track mix.id) {
                            <article class="group shrink-0 w-[176px] sm:w-[202px] flex flex-col gap-2">
                              <div class="relative aspect-square rounded-[14px] overflow-hidden shadow-[0_6px_22px_rgba(0,0,0,0.12)] dark:shadow-[0_10px_28px_rgba(0,0,0,0.48)] ring-1 ring-black/[0.06] dark:ring-white/[0.1]">
                                <button
                                  type="button"
                                  (click)="openMoodMix(mix)"
                                  class="block w-full h-full cursor-pointer transition-transform duration-300 group-hover:scale-[1.03]"
                                >
                                  <app-procedural-mix-cover
                                    [title]="mix.title"
                                    [kicker]="mix.kicker"
                                    [colors]="mix.colors"
                                    [seed]="mix.seed"
                                    [motif]="mix.motif"
                                  />
                                </button>

                                <button
                                  type="button"
                                  (click)="playMoodMix(mix)"
                                  [attr.aria-label]="'Play ' + mix.title"
                                  class="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full bg-white/90 text-[#1d1d1f] flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                >
                                  <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <polygon points="6 4 20 12 6 20 6 4" />
                                  </svg>
                                </button>
                              </div>

                              <div class="min-w-0 px-0.5">
                                <button
                                  type="button"
                                  (click)="openMoodMix(mix)"
                                  class="block max-w-full text-left text-[13.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] hover:underline truncate leading-snug cursor-pointer"
                                >
                                  {{ mix.title }}
                                </button>
                                <p class="text-[12px] text-[#6e6e73] dark:text-[#98989f] line-clamp-1 leading-snug">
                                  {{ mix.subtitle }}
                                </p>
                              </div>
                            </article>
                          }
                        </div>

                        <button
                          type="button"
                          (click)="scrollCarousel(moodMixesRail, -1)"
                          aria-label="Scroll mixes left"
                          class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          (click)="scrollCarousel(moodMixesRail, 1)"
                          aria-label="Scroll mixes right"
                          class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                      </div>
                    </section>
                  }

                  <!-- Curated Shelves Fallback (only shown if live albums didn't populate) -->
                  @if ((music.homeFeed().newReleases?.length ?? 0) === 0) {
                    @for (shelf of music.homeFeed().shelves; track shelf.id) {
                      <section class="a7-stage-pad space-y-4">
                        <button
                          type="button"
                          (click)="player.playCollection(shelf.tracks)"
                          class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white cursor-pointer"
                        >
                          <span>{{ shelf.title }}</span>
                          <svg class="w-5 h-5 text-[#86868b] group-hover:translate-x-0.5 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>

                        <div
                          class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-5 gap-y-6"
                          [class.xl:grid-cols-5]="!player.queueOpen()"
                          [class.2xl:grid-cols-5]="player.queueOpen()"
                        >
                          @for (track of shelf.tracks; track track.id) {
                            <article class="group flex flex-col gap-2">
                              <div class="relative aspect-square rounded-[12px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_2px_10px_rgba(0,0,0,0.08)] dark:shadow-[0_6px_18px_rgba(0,0,0,0.45)]">
                                <button
                                  type="button"
                                  (click)="player.playTrack(track, shelf.tracks)"
                                  class="block w-full h-full cursor-pointer"
                                >
                                  <img
                                    [src]="track.thumbnail"
                                    [alt]="track.title"
                                    loading="lazy"
                                    decoding="async"
                                    referrerpolicy="no-referrer"
                                    class="w-full h-full object-cover transition-transform duration-300"
                                    [class.scale-[1.35]]="isLetterboxedThumb(track)"
                                    [class.group-hover:scale-[1.39]]="isLetterboxedThumb(track)"
                                    [class.group-hover:scale-[1.03]]="!isLetterboxedThumb(track)"
                                  />
                                </button>
                              </div>
                              <div class="min-w-0 px-0.5">
                                <p class="text-[13.5px] font-medium truncate leading-snug text-[#1d1d1f] dark:text-[#f5f5f7]">
                                  {{ track.title }}
                                </p>
                                <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] truncate leading-snug">
                                  {{ track.artist }}
                                </p>
                              </div>
                            </article>
                          }
                        </div>
                      </section>
                    }
                  }

                  <!-- Clean Radio Row -->
                  <section aria-labelledby="radio-strip-heading" class="a7-stage-pad space-y-4">
                    <button
                      type="button"
                      (click)="selectTab('radio')"
                      class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white cursor-pointer"
                    >
                      <span id="radio-strip-heading">Radio Stations</span>
                      <svg class="w-5 h-5 text-[#86868b] group-hover:translate-x-0.5 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </button>

                    <div class="grid grid-cols-2 lg:grid-cols-4 gap-5">
                      @for (station of music.homeFeed().stations; track station.id) {
                        <button
                          type="button"
                          (click)="startStation(station)"
                          class="group text-left flex flex-col gap-2 cursor-pointer"
                        >
                          <div
                            class="relative aspect-[16/10] rounded-[12px] overflow-hidden p-4 flex flex-col justify-between text-white shadow-sm transition-transform duration-200 group-hover:scale-[1.02]"
                            [style.background]="station.gradient"
                          >
                            <span class="text-[11px] font-semibold uppercase tracking-wider text-white/85">
                              Live Radio
                            </span>
                            <div class="flex items-end justify-between gap-2">
                              <span class="font-display text-lg font-bold leading-tight">
                                {{ station.title }}
                              </span>
                              <span class="w-8 h-8 rounded-full bg-white/25 backdrop-blur-sm flex items-center justify-center shrink-0">
                                <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <polygon points="6 4 20 12 6 20 6 4" />
                                </svg>
                              </span>
                            </div>
                          </div>
                          <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] truncate px-0.5">
                            {{ station.subtitle }}
                          </p>
                        </button>
                      }
                    </div>
                  </section>
                </div>
                }
              }

              <!-- ═══ BEST NEW SONGS FULL CHART VIEW ═══ -->
              @case ('new-songs-all') {
                <div class="a7-stage-pad space-y-6 page-enter">
                  <div class="flex flex-wrap items-center justify-between gap-4 border-b border-black/[0.07] dark:border-white/[0.08] pb-4">
                    <div class="flex items-center gap-3">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        aria-label="Back to New"
                        class="w-9 h-9 rounded-full inline-flex items-center justify-center bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-white transition-colors cursor-pointer"
                      >
                        <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                      </button>
                      <div>
                        <h1 class="font-display text-2xl sm:text-[30px] font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-white">
                          Best New Songs
                        </h1>
                        <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f]">
                          {{ music.homeFeed().quickPicks.length }} live charting tracks &middot; Updated automatically
                        </p>
                      </div>
                    </div>

                    <div class="flex items-center gap-2.5">
                      <button
                        type="button"
                        (click)="player.playCollection(music.homeFeed().quickPicks, 0)"
                        class="h-9 px-4 rounded-full bg-[#FA243C] hover:bg-[#e11d34] text-white text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-sm cursor-pointer apple-press"
                      >
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <polygon points="6 4 20 12 6 20 6 4" />
                        </svg>
                        <span>Play</span>
                      </button>
                      <button
                        type="button"
                        (click)="player.playShuffled(music.homeFeed().quickPicks)"
                        class="h-9 px-4 rounded-full bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] text-[#1d1d1f] dark:text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer apple-press"
                      >
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                          <path d="m18 2 4 4-4 4" />
                          <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                          <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                          <path d="m18 14 4 4-4 4" />
                        </svg>
                        <span>Shuffle</span>
                      </button>
                    </div>
                  </div>

                  <div class="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                    @for (track of music.homeFeed().quickPicks; track track.id; let i = $index) {
                      <div class="group py-2.5 px-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/[0.04] flex items-center gap-3.5 transition-colors">
                        <span class="w-6 text-right text-[12.5px] font-semibold tabular-nums text-[#86868b] shrink-0">
                          {{ i + 1 }}
                        </span>

                        <button
                          type="button"
                          (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                          class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-black/5 dark:bg-white/10 ring-1 ring-black/[0.05] dark:ring-white/[0.08] cursor-pointer"
                        >
                          <img
                            [src]="track.thumbnail"
                            [alt]="track.title"
                            loading="lazy"
                            decoding="async"
                            referrerpolicy="no-referrer"
                            class="w-full h-full object-cover"
                            [class.scale-[1.35]]="isLetterboxedThumb(track)"
                          />
                          <div
                            class="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                            [class.opacity-100]="isTrackActive(track)"
                          >
                            <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              @if (isTrackActive(track) && player.isPlaying()) {
                                <rect x="6" y="5" width="4" height="14" rx="1" />
                                <rect x="14" y="5" width="4" height="14" rx="1" />
                              } @else {
                                <polygon points="7 4 19 12 7 20 7 4" />
                              }
                            </svg>
                          </div>
                        </button>

                        <div class="flex-1 min-w-0">
                          <button
                            type="button"
                            (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                            class="flex items-center gap-1.5 max-w-full text-left cursor-pointer"
                          >
                            <span
                              class="text-[14px] font-medium truncate"
                              [class.text-[#FA243C]]="isTrackActive(track)"
                              [class.dark:text-[#FF375F]]="isTrackActive(track)"
                              [class.text-[#1d1d1f]]="!isTrackActive(track)"
                              [class.dark:text-[#f5f5f7]]="!isTrackActive(track)"
                            >
                              {{ track.title }}
                            </span>
                            @if (track.explicit) {
                              <span class="inline-flex items-center justify-center w-[15px] h-[15px] rounded-[3px] text-[9px] font-bold shrink-0 bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80">E</span>
                            }
                          </button>
                          <button
                            type="button"
                            (click)="openArtist(track.artist, track.channelId)"
                            class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate cursor-pointer"
                          >
                            {{ track.artist }}
                          </button>
                        </div>

                        @if (track.releaseYear) {
                          <span class="hidden sm:inline text-[12px] tabular-nums text-[#86868b] shrink-0">
                            {{ track.releaseYear }}
                          </span>
                        }

                        <button
                          type="button"
                          (click)="openTrackPicker(track)"
                          [attr.aria-label]="'More options for ' + track.title"
                          class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] dark:text-[#98989f] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <circle cx="5" cy="12" r="1.7" />
                            <circle cx="12" cy="12" r="1.7" />
                            <circle cx="19" cy="12" r="1.7" />
                          </svg>
                        </button>
                      </div>
                    }
                  </div>
                </div>
              }

              <!-- ═══ HOME VIEW (Full-Bleed Carousels Gliding Under Floating Liquid Glass Sidebar) ═══ -->
              @case ('home') {
                <div class="space-y-11 page-enter">
                  <div class="a7-stage-pad">
                    <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3">
                      <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Home</h1>
                    </div>
                  </div>

                  <section aria-label="Top Picks" class="a7-stage-pad space-y-4">
                    <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Top Picks for You</h2>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                      @for (spot of music.homeFeed().spotlights; track spot.id) {
                        <article class="group flex flex-col gap-2.5">
                          <div class="relative aspect-[16/9] rounded-[14px] overflow-hidden shadow-sm bg-black/5 dark:bg-white/10">
                            <img
                              [src]="spot.cover"
                              [alt]="spot.title"
                              loading="lazy"
                              decoding="async"
                              referrerpolicy="no-referrer"
                              class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                            />
                            <div class="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent"></div>
                            <div class="absolute inset-x-4 bottom-4 flex items-end justify-between gap-3">
                              <div class="min-w-0">
                                <p class="text-[11px] font-semibold uppercase tracking-wider text-white/80">
                                  {{ spot.kicker }}
                                </p>
                                <h3 class="font-display text-xl font-bold text-white truncate">
                                  {{ spot.title }}
                                </h3>
                              </div>
                              <button
                                type="button"
                                (click)="player.playCollection(spot.tracks)"
                                aria-label="Play featured collection"
                                class="w-10 h-10 rounded-full bg-white/90 text-[#1d1d1f] flex items-center justify-center shadow-lg hover:bg-white transition-transform hover:scale-105 cursor-pointer shrink-0"
                              >
                                <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <polygon points="6 4 20 12 6 20 6 4" />
                                </svg>
                              </button>
                            </div>
                          </div>
                        </article>
                      }
                    </div>
                  </section>

                  @if (player.recentlyPlayed().length > 0) {
                    <section class="space-y-4">
                      <div class="a7-stage-pad flex items-center justify-between">
                        <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Recently Played</h2>
                      </div>
                      <div class="relative group/rail">
                        <div #homeRecentRail class="a7-bleed-carousel gap-5 pb-2 no-scrollbar">
                          @for (track of player.recentlyPlayed().slice(0, 14); track track.videoId) {
                            <article class="group shrink-0 w-[166px] sm:w-[188px] flex flex-col gap-2">
                              <button
                                type="button"
                                (click)="player.playTrack(track, player.recentlyPlayed())"
                                class="relative aspect-square rounded-[12px] overflow-hidden shadow-sm ring-1 ring-black/[0.06] dark:ring-white/[0.08] cursor-pointer"
                              >
                                <img
                                  [src]="track.thumbnail"
                                  [alt]="track.title"
                                  loading="lazy"
                                  decoding="async"
                                  referrerpolicy="no-referrer"
                                  class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                  [class.scale-[1.35]]="isLetterboxedThumb(track)"
                                />
                              </button>
                              <div class="min-w-0 px-0.5">
                                <p class="text-[13.5px] font-medium truncate">{{ track.title }}</p>
                                <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ track.artist }}</p>
                              </div>
                            </article>
                          }
                        </div>
                        <button
                          type="button"
                          (click)="scrollCarousel(homeRecentRail, -1)"
                          aria-label="Scroll Recently Played left"
                          class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          (click)="scrollCarousel(homeRecentRail, 1)"
                          aria-label="Scroll Recently Played right"
                          class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                      </div>
                    </section>
                  }

                  @if ((music.homeFeed().newReleases?.length ?? 0) > 0) {
                    <section class="space-y-4">
                      <div class="a7-stage-pad flex items-center justify-between">
                        <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">New Releases For You</h2>
                      </div>
                      <div class="relative group/rail">
                        <div #homeNewRelRail class="a7-bleed-carousel gap-5 pb-2 no-scrollbar">
                          @for (alb of music.homeFeed().newReleases!.slice(0, 14); track alb.id) {
                            <article class="group shrink-0 w-[166px] sm:w-[188px] flex flex-col gap-2">
                              <button
                                type="button"
                                (click)="openAlbum(alb.title, alb.artist, alb.collectionId, alb)"
                                class="relative aspect-square rounded-[12px] overflow-hidden shadow-sm ring-1 ring-black/[0.06] dark:ring-white/[0.08] cursor-pointer"
                              >
                                <img
                                  [src]="alb.cover"
                                  [alt]="alb.title"
                                  loading="lazy"
                                  decoding="async"
                                  referrerpolicy="no-referrer"
                                  class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              </button>
                              <div class="min-w-0 px-0.5">
                                <p class="text-[13.5px] font-medium truncate">{{ alb.title }}</p>
                                <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ alb.artist }}</p>
                              </div>
                            </article>
                          }
                        </div>
                        <button
                          type="button"
                          (click)="scrollCarousel(homeNewRelRail, -1)"
                          aria-label="Scroll New Releases left"
                          class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          (click)="scrollCarousel(homeNewRelRail, 1)"
                          aria-label="Scroll New Releases right"
                          class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                        </button>
                      </div>
                    </section>
                  }

                  <section class="space-y-4">
                    <div class="a7-stage-pad flex items-center justify-between">
                      <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Everyone&rsquo;s Listening</h2>
                    </div>
                    <div class="relative group/rail">
                      <div #homeEssentialsRail class="a7-bleed-carousel gap-5 pb-2 no-scrollbar">
                        @for (track of music.homeFeed().quickPicks.slice(0, 16); track track.id) {
                          <article class="group shrink-0 w-[166px] sm:w-[188px] flex flex-col gap-2">
                            <button
                              type="button"
                              (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                              class="relative aspect-square rounded-[12px] overflow-hidden shadow-sm ring-1 ring-black/[0.06] dark:ring-white/[0.08] cursor-pointer"
                            >
                              <img
                                [src]="track.thumbnail"
                                [alt]="track.title"
                                loading="lazy"
                                decoding="async"
                                referrerpolicy="no-referrer"
                                class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                [class.scale-[1.35]]="isLetterboxedThumb(track)"
                              />
                            </button>
                            <div class="min-w-0 px-0.5">
                              <p class="text-[13.5px] font-medium truncate">{{ track.title }}</p>
                              <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ track.artist }}</p>
                            </div>
                          </article>
                        }
                      </div>
                      <button
                        type="button"
                        (click)="scrollCarousel(homeEssentialsRail, -1)"
                        aria-label="Scroll Essentials left"
                        class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        (click)="scrollCarousel(homeEssentialsRail, 1)"
                        aria-label="Scroll Essentials right"
                        class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-8 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m9 18 6-6-6-6" />
                        </svg>
                      </button>
                    </div>
                  </section>
                </div>
              }

              <!-- ═══ RADIO VIEW ═══ -->
              @case ('radio') {
                <div class="a7-stage-pad space-y-8 page-enter">
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3">
                    <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Radio</h1>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-6">
                    @for (station of music.homeFeed().stations; track station.id) {
                      <article
                        class="relative rounded-[16px] overflow-hidden p-6 min-h-[190px] flex flex-col justify-between text-white shadow-sm"
                        [style.background]="station.gradient"
                      >
                        <div class="space-y-1">
                          <p class="text-[11px] font-semibold uppercase tracking-wider text-white/80">
                            A7 Radio
                          </p>
                          <h2 class="font-display text-2xl font-bold tracking-tight">
                            {{ station.title }}
                          </h2>
                          <p class="text-[14px] text-white/90 max-w-sm">
                            {{ station.subtitle }}
                          </p>
                        </div>

                        <div class="pt-5">
                          <button
                            type="button"
                            (click)="startStation(station)"
                            class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white text-[#1d1d1f] text-xs font-semibold shadow-sm hover:brightness-95 transition-all cursor-pointer"
                          >
                            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <polygon points="6 4 20 12 6 20 6 4" />
                            </svg>
                            <span>{{ music.radioLoading() ? 'Tuning...' : 'Listen Now' }}</span>
                          </button>
                        </div>
                      </article>
                    }
                  </div>
                </div>
              }

              <!-- ═══ STRUCTURED APPLE MUSIC SEARCH VIEW (Liquid Glass Autocomplete + Top Results 6-Card Grid + Shorts) ═══ -->
              @case ('search') {
                <div class="space-y-9 page-enter">
                  <!-- Centered Apple Music Search Pill + Floating Liquid Glass Live Autocomplete -->
                  <div class="a7-stage-pad relative z-30 pt-1">
                    <div class="max-w-[560px] mx-auto w-full relative">
                    <form (submit)="submitSearch($event)" class="relative">
                      <div
                        class="relative flex items-center h-11 rounded-full bg-black/[0.055] dark:bg-white/[0.085] border transition-all duration-200 shadow-[0_1px_3px_rgba(0,0,0,0.04)]"
                        [class.border-[#0071E3]]="searchFocused()"
                        [class.ring-[3px]]="searchFocused()"
                        [class.ring-[#0071E3]/25]="searchFocused()"
                        [class.bg-white]="searchFocused() && !theme.isDark()"
                        [class.dark:bg-[#1c1c20]]="searchFocused() && theme.isDark()"
                        [class.border-black/[0.07]]="!searchFocused()"
                        [class.dark:border-white/[0.09]]="!searchFocused()"
                      >
                        <svg
                          class="w-4 h-4 ml-4 shrink-0 text-[#86868b] pointer-events-none"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2.2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          <circle cx="11" cy="11" r="8" />
                          <path d="m21 21-4.3-4.3" />
                        </svg>
                        <input
                          type="search"
                          autocomplete="off"
                          spellcheck="false"
                          [value]="searchQuery()"
                          (focus)="onSearchFocus()"
                          (blur)="onSearchBlur()"
                          (input)="onSearchInput($event)"
                          placeholder="Search artists, songs, albums, or shorts"
                          class="flex-1 min-w-0 h-full px-3 bg-transparent text-[14.5px] text-[#1d1d1f] dark:text-white placeholder:text-[#86868b] focus:outline-none [&::-webkit-search-cancel-button]:hidden"
                        />
                        @if (music.suggesting()) {
                          <span class="w-3.5 h-3.5 mr-2.5 rounded-full border-[1.75px] border-[#86868b]/30 border-t-[#FA243C] animate-spin shrink-0"></span>
                        }
                        @if (searchQuery().length > 0) {
                          <button
                            type="button"
                            (mousedown)="$event.preventDefault()"
                            (click)="clearSearch()"
                            aria-label="Clear search"
                            class="mr-2.5 w-5.5 h-5.5 rounded-full bg-black/15 dark:bg-white/20 text-white dark:text-[#111114] flex items-center justify-center hover:bg-black/25 dark:hover:bg-white/35 transition-colors cursor-pointer shrink-0"
                          >
                            <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true">
                              <path d="M18 6 6 18" />
                              <path d="m6 6 12 12" />
                            </svg>
                          </button>
                        }
                      </div>
                    </form>

                    <!-- Floating Liquid Glass Autocomplete Dropdown -->
                    @if (
                      searchFocused() &&
                      searchQuery().trim().length >= 1 &&
                      music.searchSuggest(); as sug
                    ) {
                      @if (sug.queries.length > 0 || sug.items.length > 0) {
                        <div
                          (mousedown)="$event.preventDefault()"
                          class="apple-suggest-glass absolute left-0 right-0 top-[calc(100%+8px)] rounded-[18px] overflow-hidden z-40 max-h-[68vh] overflow-y-auto no-scrollbar py-1.5"
                        >
                          <!-- Instant Query Predictions -->
                          @if (sug.queries.length > 0) {
                            <div class="px-1.5 py-0.5">
                              @for (qText of sug.queries.slice(0, 4); track $index) {
                                <button
                                  type="button"
                                  (click)="selectSuggestionQuery(qText)"
                                  class="w-full px-3 py-2 rounded-[11px] flex items-center gap-3 text-left text-[14px] hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                                >
                                  <svg class="w-3.5 h-3.5 text-[#86868b] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <circle cx="11" cy="11" r="8" />
                                    <path d="m21 21-4.3-4.3" />
                                  </svg>
                                  <span class="truncate text-[#515154] dark:text-[#b4b4bd]">
                                    @let seg = splitQueryHighlight(qText, searchQuery());
                                    <span>{{ seg.before }}</span><strong class="font-semibold text-[#1d1d1f] dark:text-white">{{ seg.match }}</strong><span>{{ seg.after }}</span>
                                  </span>
                                </button>
                              }
                            </div>
                          }

                          @if (sug.queries.length > 0 && sug.items.length > 0) {
                            <div class="mx-3.5 my-1 h-px bg-black/[0.08] dark:bg-white/[0.1]"></div>
                          }

                          <!-- Instant Rich Entities (Portrait Artists, Songs with E badge, Albums) -->
                          @if (sug.items.length > 0) {
                            <div class="px-1.5 py-0.5 divide-y divide-black/[0.055] dark:divide-white/[0.06]">
                              @for (item of sug.items.slice(0, 8); track item.id) {
                                <button
                                  type="button"
                                  (click)="selectSuggestionEntity(item)"
                                  class="w-full px-3 py-2 flex items-center gap-3 text-left hover:bg-black/[0.055] dark:hover:bg-white/[0.08] transition-colors cursor-pointer group"
                                >
                                  <div
                                    class="w-11 h-11 overflow-hidden shrink-0 bg-black/[0.08] dark:bg-white/[0.1] shadow-xs ring-1 ring-black/[0.05] dark:ring-white/[0.08]"
                                    [class.rounded-full]="item.kind === 'artist'"
                                    [class.rounded-[8px]]="item.kind !== 'artist'"
                                  >
                                    @if (item.image) {
                                      <img
                                        [src]="item.image"
                                        [alt]="item.title"
                                        loading="lazy"
                                        decoding="async"
                                        referrerpolicy="no-referrer"
                                        class="w-full h-full object-cover"
                                      />
                                    }
                                  </div>
                                  <div class="flex-1 min-w-0">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                      <span class="text-[14px] font-medium truncate text-[#1d1d1f] dark:text-white group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">
                                        {{ item.title }}
                                      </span>
                                      @if (item.explicit) {
                                        <span class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] bg-black/[0.14] dark:bg-white/[0.2] text-[#515154] dark:text-white/85 text-[8.5px] font-extrabold leading-none shrink-0">E</span>
                                      }
                                    </div>
                                    <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">
                                      {{ item.subtitle }}
                                    </p>
                                  </div>
                                  <svg class="w-4 h-4 text-[#86868b]/60 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m9 18 6-6-6-6" />
                                  </svg>
                                </button>
                              }
                            </div>
                          }
                        </div>
                      }
                    }
                    </div>
                  </div>

                  <!-- Empty Search State: Recently Searched + Vibrant Browse Categories (Apple Music Style) -->
                  @if (!music.structuredSearch() && !music.searching()) {
                    <div class="a7-stage-pad space-y-9">
                      @if (recentSearches().length > 0) {
                        <section class="space-y-3.5">
                          <div class="flex items-center justify-between">
                            <h2 class="font-display text-[19px] font-bold tracking-[-0.02em]">Recently Searched</h2>
                            <button
                              type="button"
                              (click)="clearRecentSearches()"
                              class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                            >
                              Clear
                            </button>
                          </div>
                          <div class="flex flex-wrap gap-3">
                            @for (rec of recentSearches(); track rec.query) {
                              <div
                                class="group relative flex items-center gap-3 pl-3 pr-9 py-2.5 rounded-[14px] bg-black/[0.045] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.11] transition-colors min-w-[205px] max-w-[260px]"
                              >
                                <button
                                  type="button"
                                  (click)="openRecentSearch(rec)"
                                  class="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
                                >
                                  @if (rec.image) {
                                    <img
                                      [src]="rec.image"
                                      [alt]="rec.query"
                                      referrerpolicy="no-referrer"
                                      class="w-11 h-11 object-cover shrink-0 shadow-xs"
                                      [class.rounded-full]="rec.kind === 'artist'"
                                      [class.rounded-[8px]]="rec.kind !== 'artist'"
                                    />
                                  } @else {
                                    <span class="w-11 h-11 rounded-full bg-black/[0.07] dark:bg-white/[0.1] flex items-center justify-center shrink-0 text-[#6e6e73] dark:text-[#b4b4bd]">
                                      <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <circle cx="11" cy="11" r="8" />
                                        <path d="m21 21-4.3-4.3" />
                                      </svg>
                                    </span>
                                  }
                                  <div class="min-w-0">
                                    <p class="text-[14px] font-semibold truncate text-[#1d1d1f] dark:text-white">{{ rec.query }}</p>
                                    <p class="text-[12px] text-[#6e6e73] dark:text-[#98989f]">
                                      {{ rec.kind === 'artist' ? 'Artist' : 'Search' }}
                                    </p>
                                  </div>
                                </button>
                                <button
                                  type="button"
                                  (click)="removeRecentSearch(rec.query, $event)"
                                  aria-label="Remove recent search"
                                  class="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-[#86868b] opacity-0 group-hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/15 transition-all cursor-pointer"
                                >
                                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
                                    <path d="M18 6 6 18" />
                                    <path d="m6 6 12 12" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>
                        </section>
                      }

                      <section class="space-y-4">
                        <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Browse Categories</h2>
                        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                          @for (cat of browseCategories; track cat.id) {
                            <button
                              type="button"
                              (click)="runQuickSearch(cat.query)"
                              class="group relative aspect-[16/10] rounded-[14px] overflow-hidden p-4 flex items-end text-left shadow-sm hover:shadow-md transition-all duration-200 hover:-translate-y-0.5 cursor-pointer"
                              [style.background]="cat.gradient"
                            >
                              <div class="pointer-events-none absolute -top-6 -right-6 w-28 h-28 rounded-full bg-white/15 blur-xl group-hover:scale-125 transition-transform duration-500"></div>
                              <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-white/10"></div>
                              <span class="relative z-10 font-display text-[17px] font-bold tracking-[-0.02em] text-white drop-shadow-xs">
                                {{ cat.title }}
                              </span>
                            </button>
                          }
                        </div>
                      </section>
                    </div>
                  }

                  <!-- Loading Skeleton -->
                  @if (music.searching()) {
                    <div class="a7-stage-pad space-y-8 animate-pulse">
                      <div class="space-y-3">
                        <div class="h-5 w-32 rounded bg-black/[0.08] dark:bg-white/[0.08]"></div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                          @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                            <div class="h-24 rounded-[14px] bg-black/[0.05] dark:bg-white/[0.06] p-3 flex items-center gap-3.5">
                              <div class="w-[70px] h-[70px] rounded-[10px] bg-black/[0.08] dark:bg-white/[0.09] shrink-0" [class.rounded-full]="n === 1"></div>
                              <div class="flex-1 space-y-2">
                                <div class="h-3.5 w-32 rounded bg-black/[0.08] dark:bg-white/[0.09]"></div>
                                <div class="h-3 w-24 rounded bg-black/[0.05] dark:bg-white/[0.06]"></div>
                              </div>
                            </div>
                          }
                        </div>
                      </div>
                      <div class="flex gap-5 overflow-hidden">
                        @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                          <div class="w-[136px] shrink-0 space-y-2.5 flex flex-col items-center">
                            <div class="w-[136px] h-[136px] rounded-full bg-black/[0.07] dark:bg-white/[0.08]"></div>
                            <div class="h-3 w-20 rounded bg-black/[0.07] dark:bg-white/[0.08]"></div>
                          </div>
                        }
                      </div>
                    </div>
                  } @else if (music.structuredSearch(); as res) {
                    @if (res.songs.length === 0 && res.artists.length === 0 && res.albums.length === 0 && (res.shorts?.length ?? 0) === 0) {
                      <p class="a7-stage-pad text-sm text-[#6e6e73] dark:text-[#98989f] py-8 text-center">
                        No results found for &ldquo;{{ res.query }}&rdquo;.
                      </p>
                    } @else {
                      <!-- Category Filter Pills -->
                      <div class="a7-stage-pad flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                        @for (f of searchFilters; track f.id) {
                          <button
                            type="button"
                            (click)="searchFilter.set(f.id)"
                            class="px-3.5 py-1.5 rounded-full text-[13px] font-semibold transition-colors cursor-pointer shrink-0"
                            [class.bg-[#FA243C]]="searchFilter() === f.id"
                            [class.text-white]="searchFilter() === f.id"
                            [class.bg-black/[0.05]]="searchFilter() !== f.id"
                            [class.dark:bg-white/[0.08]]="searchFilter() !== f.id"
                            [class.text-[#1d1d1f]]="searchFilter() !== f.id"
                            [class.dark:text-[#e5e5ea]]="searchFilter() !== f.id"
                            [class.hover:bg-black/[0.09]]="searchFilter() !== f.id"
                            [class.dark:hover:bg-white/[0.14]]="searchFilter() !== f.id"
                          >
                            {{ f.label }}
                          </button>
                        }
                      </div>

                      <!-- TOP RESULTS 6-CARD APPLE MUSIC GRID (All view) -->
                      @let topCards = topResultCards(res);
                      @if (searchFilter() === 'all' && topCards.length > 0) {
                        <section class="a7-stage-pad space-y-3.5">
                          <div class="flex items-center gap-1">
                            <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Top Results</h2>
                            <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </div>

                          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                            @for (card of topCards; track card.kind + '-' + card.id) {
                              <div
                                class="group relative rounded-[14px] p-3 bg-black/[0.042] dark:bg-white/[0.055] hover:bg-black/[0.072] dark:hover:bg-white/[0.09] transition-colors flex items-center gap-3.5 min-w-0"
                              >
                                <button
                                  type="button"
                                  (click)="card.kind === 'song' ? playTopResult(card, res.songs) : openTopResult(card)"
                                  class="relative w-[74px] h-[74px] overflow-hidden shrink-0 shadow-sm bg-black/10 dark:bg-white/10 cursor-pointer ring-1 ring-black/[0.05] dark:ring-white/[0.08]"
                                  [class.rounded-full]="card.kind === 'artist'"
                                  [class.rounded-[10px]]="card.kind !== 'artist'"
                                >
                                  @if (card.image) {
                                    <img
                                      [src]="card.image"
                                      [alt]="card.title"
                                      loading="lazy"
                                      decoding="async"
                                      referrerpolicy="no-referrer"
                                      class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                                      [class.scale-[1.35]]="isLetterboxedUrl(card.image, card.isSquareArt)"
                                    />
                                  }
                                  @if (card.kind !== 'artist') {
                                    <div class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                      <svg class="w-6 h-6 text-white ml-0.5 drop-shadow" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="7 4 19 12 7 20 7 4" />
                                      </svg>
                                    </div>
                                  }
                                </button>

                                <button
                                  type="button"
                                  (click)="openTopResult(card)"
                                  class="flex-1 min-w-0 text-left space-y-0.5 cursor-pointer pr-6"
                                >
                                  <div class="flex items-center gap-1.5 min-w-0">
                                    <p class="text-[14.5px] font-semibold truncate text-[#1d1d1f] dark:text-white leading-snug">
                                      {{ card.title }}
                                    </p>
                                    @if (card.kind === 'artist' && card.verified) {
                                      @if (isOfficialArtistTier(card.artist) || card.verificationTier === 'official_artist') {
                                        <svg class="w-3.5 h-3.5 text-[#0071E3] dark:text-[#2997FF] shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-label="Official Artist Channel">
                                          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
                                        </svg>
                                      } @else {
                                        <svg class="w-3.5 h-3.5 text-[#0071E3] dark:text-[#2997FF] shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-label="Verified Channel">
                                          <path d="M12 2 14.9 4.2l3.6-.3 1.1 3.4 3 2-1.1 3.4 1.1 3.4-3 2-1.1 3.4-3.6-.3L12 22l-2.9-2.2-3.6.3-1.1-3.4-3-2 1.1-3.4-1.1-3.4 3-2 1.1-3.4 3.6.3L12 2zm-1.2 13.4 5.7-5.7-1.4-1.4-4.3 4.3-2-2-1.4 1.4 3.4 3.4z" />
                                        </svg>
                                      }
                                    }
                                    @if ((card.track?.explicit) || (card.album?.explicit)) {
                                      <span class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] bg-black/[0.14] dark:bg-white/[0.2] text-[#515154] dark:text-white/85 text-[8.5px] font-extrabold leading-none shrink-0">E</span>
                                    }
                                  </div>
                                  <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">
                                    {{ card.subtitle }}
                                  </p>
                                </button>

                                @if (card.kind === 'song' && card.track; as topTrack) {
                                  <button
                                    type="button"
                                    (click)="openTrackPicker(topTrack)"
                                    aria-label="More options"
                                    class="absolute right-2.5 bottom-2.5 w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] dark:text-[#98989f] opacity-0 group-hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/15 transition-all cursor-pointer"
                                  >
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <circle cx="5" cy="12" r="1.7" />
                                      <circle cx="12" cy="12" r="1.7" />
                                      <circle cx="19" cy="12" r="1.7" />
                                    </svg>
                                  </button>
                                } @else if (card.kind === 'album' && card.album; as topAlb) {
                                  <button
                                    type="button"
                                    (click)="openAlbumMenu(topAlb)"
                                    aria-label="Album options"
                                    class="absolute right-2.5 bottom-2.5 w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] dark:text-[#98989f] opacity-0 group-hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/15 transition-all cursor-pointer"
                                  >
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <circle cx="5" cy="12" r="1.7" />
                                      <circle cx="12" cy="12" r="1.7" />
                                      <circle cx="19" cy="12" r="1.7" />
                                    </svg>
                                  </button>
                                }
                              </div>
                            }
                          </div>
                        </section>
                      }

                      <!-- ARTISTS SECTION (Apple Circular Portrait Horizontal Rail in All view, Full Grid in Artists view) -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'artists') && res.artists.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between">
                            <button
                              type="button"
                              (click)="searchFilter.set('artists')"
                              class="inline-flex items-center gap-1 group cursor-pointer"
                            >
                              <h2 class="font-display text-[20px] font-bold tracking-[-0.02em] group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">Artists</h2>
                              <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #searchArtistsRail
                              [class]="searchFilter() === 'all' ? 'a7-bleed-carousel gap-5 no-scrollbar pb-2' : 'a7-stage-pad grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-x-5 gap-y-6'"
                            >
                            @for (artist of res.artists; track artist.id) {
                              <button
                                type="button"
                                (click)="openSearchArtist(artist)"
                                class="group flex flex-col items-center text-center gap-2.5 cursor-pointer"
                                [class.w-[136px]]="searchFilter() === 'all'"
                                [class.sm:w-[148px]]="searchFilter() === 'all'"
                                [class.shrink-0]="searchFilter() === 'all'"
                              >
                                <div class="relative w-full aspect-square rounded-full overflow-hidden bg-black/[0.06] dark:bg-white/[0.08] shadow-[0_4px_16px_rgba(0,0,0,0.09)] dark:shadow-[0_6px_22px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.05] dark:ring-white/[0.08]">
                                  @if (artist.avatar) {
                                    <img
                                      [src]="artist.avatar"
                                      [alt]="artist.name"
                                      loading="lazy"
                                      decoding="async"
                                      referrerpolicy="no-referrer"
                                      class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.05]"
                                      [class.scale-[1.35]]="isLetterboxedUrl(artist.avatar, false)"
                                    />
                                  } @else {
                                    <div
                                      class="w-full h-full flex items-center justify-center text-white font-display text-3xl font-bold"
                                      [style.background]="artist.palette.primary"
                                    >
                                      {{ artist.name.slice(0, 1).toUpperCase() }}
                                    </div>
                                  }
                                </div>
                                <div class="w-full min-w-0 px-1 space-y-0.5">
                                  <div class="inline-flex items-center justify-center gap-1 max-w-full">
                                    <p class="text-[13.5px] font-semibold truncate text-[#1d1d1f] dark:text-white group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">
                                      {{ artist.channelName || artist.name }}
                                    </p>
                                    @if (artist.verified) {
                                      @if (isOfficialArtistTier(artist)) {
                                        <svg class="w-3.5 h-3.5 text-[#0071E3] dark:text-[#2997FF] shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-label="Official Artist Channel">
                                          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
                                        </svg>
                                      } @else {
                                        <svg class="w-3.5 h-3.5 text-[#0071E3] dark:text-[#2997FF] shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-label="Verified Channel">
                                          <path d="M12 2 14.9 4.2l3.6-.3 1.1 3.4 3 2-1.1 3.4 1.1 3.4-3 2-1.1 3.4-3.6-.3L12 22l-2.9-2.2-3.6.3-1.1-3.4-3-2 1.1-3.4-1.1-3.4 3-2 1.1-3.4 3.6.3L12 2zm-1.2 13.4 5.7-5.7-1.4-1.4-4.3 4.3-2-2-1.4 1.4 3.4 3.4z" />
                                        </svg>
                                      }
                                    }
                                  </div>
                                  @if (artist.subscriberLabel || artist.channelHandle) {
                                    <p class="text-[11.5px] text-[#6e6e73] dark:text-[#98989f] truncate">
                                      {{ formatArtistCardMeta(artist) }}
                                    </p>
                                  }
                                </div>
                              </button>
                            }
                            </div>

                            @if (searchFilter() === 'all' && res.artists.length > 4) {
                              <button
                                type="button"
                                (click)="scrollCarousel(searchArtistsRail, -1)"
                                aria-label="Scroll artists left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(searchArtistsRail, 1)"
                                aria-label="Scroll artists right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- ALBUMS SECTION (Horizontal Rail in All view, Full Grid in Albums view) -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'albums') && res.albums.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between">
                            <button
                              type="button"
                              (click)="searchFilter.set('albums')"
                              class="inline-flex items-center gap-1 group cursor-pointer"
                            >
                              <h2 class="font-display text-[20px] font-bold tracking-[-0.02em] group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">Albums</h2>
                              <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #searchAlbumsRail
                              [class]="searchFilter() === 'all' ? 'a7-bleed-carousel gap-5 no-scrollbar pb-2' : 'a7-stage-pad grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-6'"
                            >
                            @for (album of res.albums; track album.id) {
                              <article
                                class="group flex flex-col gap-2"
                                [class.w-[164px]]="searchFilter() === 'all'"
                                [class.sm:w-[178px]]="searchFilter() === 'all'"
                                [class.shrink-0]="searchFilter() === 'all'"
                              >
                                <div class="relative aspect-square rounded-[12px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_2px_10px_rgba(0,0,0,0.08)] dark:shadow-[0_6px_18px_rgba(0,0,0,0.45)]">
                                  <button
                                    type="button"
                                    (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                    class="block w-full h-full cursor-pointer"
                                  >
                                    <app-artwork-img
                                      [src]="album.cover"
                                      [alt]="album.title"
                                      [fallbackColor]="album.palette.primary"
                                      class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    (click)="playAlbumCollection(album)"
                                    [attr.aria-label]="'Play ' + album.title"
                                    class="absolute bottom-2.5 left-2.5 w-8 h-8 rounded-full bg-white/90 text-[#1d1d1f] flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 hover:scale-105 transition-all cursor-pointer"
                                  >
                                    <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="6 4 20 12 6 20 6 4" />
                                    </svg>
                                  </button>
                                  <button
                                    type="button"
                                    (click)="openAlbumMenu(album)"
                                    [attr.aria-label]="'More options for ' + album.title"
                                    class="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full bg-black/55 text-white flex items-center justify-center backdrop-blur-md opacity-0 group-hover:opacity-100 hover:bg-black/75 transition-all cursor-pointer"
                                  >
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <circle cx="5" cy="12" r="1.7" />
                                      <circle cx="12" cy="12" r="1.7" />
                                      <circle cx="19" cy="12" r="1.7" />
                                    </svg>
                                  </button>
                                </div>
                                <div class="min-w-0 px-0.5">
                                  <button
                                    type="button"
                                    (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                    class="flex items-center gap-1 w-full text-left cursor-pointer"
                                  >
                                    <p class="text-[13.5px] font-medium truncate text-[#1d1d1f] dark:text-[#f5f5f7] leading-snug">
                                      {{ album.title }}
                                    </p>
                                    @if (album.explicit) {
                                      <span
                                        class="inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-[#86868b] text-white text-[8.5px] font-extrabold leading-none shrink-0"
                                        title="Explicit"
                                      >
                                        E
                                      </span>
                                    }
                                  </button>
                                  <button
                                    type="button"
                                    (click)="openArtist(album.artist)"
                                    class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate leading-snug cursor-pointer"
                                  >
                                    {{ album.artist }} &middot; {{ album.year }}
                                  </button>
                                </div>
                              </article>
                            }
                            </div>

                            @if (searchFilter() === 'all' && res.albums.length > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(searchAlbumsRail, -1)"
                                aria-label="Scroll albums left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(searchAlbumsRail, 1)"
                                aria-label="Scroll albums right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- SONGS SECTION (Clean 2-Col / 3-Col Hairline Grid with PC Download + Explicit Badge) -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'songs') && res.songs.length > 0) {
                        <section class="a7-stage-pad space-y-3.5">
                          <div class="flex items-center justify-between">
                            <button
                              type="button"
                              (click)="searchFilter.set('songs')"
                              class="inline-flex items-center gap-1 group cursor-pointer"
                            >
                              <h2 class="font-display text-[20px] font-bold tracking-[-0.02em] group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">Songs</h2>
                              <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                            @if (searchFilter() === 'all' && res.songs.length > 8) {
                              <button
                                type="button"
                                (click)="searchFilter.set('songs')"
                                class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                              >
                                See All
                              </button>
                            }
                          </div>
                          <div
                            class="grid grid-cols-1 md:grid-cols-2 gap-x-7"
                            [class.xl:grid-cols-3]="searchFilter() === 'songs' && !player.queueOpen()"
                          >
                            @for (track of searchFilter() === 'all' ? res.songs.slice(0, 8) : res.songs; track track.videoId) {
                              <div class="group flex items-center gap-3 py-2 border-b border-black/[0.07] dark:border-white/[0.08]">
                                <button
                                  type="button"
                                  (click)="player.playTrack(track, res.songs)"
                                  class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-black/5 dark:bg-white/10 cursor-pointer"
                                >
                                  <app-artwork-img
                                    [src]="track.thumbnail"
                                    [alt]="track.title"
                                    [fallbackColor]="track.palette.primary"
                                    [letterboxed]="isLetterboxedThumb(track)"
                                    class="block w-full h-full"
                                  />
                                  <div
                                    class="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                    [class.opacity-100]="isActiveTrack(track.videoId)"
                                  >
                                    <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      @if (isActiveTrack(track.videoId) && player.isPlaying()) {
                                        <rect x="6" y="5" width="4" height="14" rx="1" />
                                        <rect x="14" y="5" width="4" height="14" rx="1" />
                                      } @else {
                                        <polygon points="7 4 19 12 7 20 7 4" />
                                      }
                                    </svg>
                                  </div>
                                </button>
                                <div class="flex-1 min-w-0">
                                  <button
                                    type="button"
                                    (click)="player.playTrack(track, res.songs)"
                                    class="flex items-center gap-1.5 max-w-full text-left cursor-pointer"
                                  >
                                    <p
                                      class="text-[14px] font-medium truncate"
                                      [class.text-[#FA243C]]="isActiveTrack(track.videoId)"
                                      [class.dark:text-[#FF375F]]="isActiveTrack(track.videoId)"
                                    >
                                      {{ track.title }}
                                    </p>
                                    @if (track.explicit) {
                                      <span class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80 text-[8.5px] font-extrabold leading-none shrink-0">E</span>
                                    }
                                  </button>
                                  <div class="flex items-center gap-1 min-w-0 text-[12.5px] text-[#6e6e73] dark:text-[#98989f]">
                                    <button
                                      type="button"
                                      (click)="openArtist(track.artist, track.channelId)"
                                      class="truncate hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline cursor-pointer shrink min-w-0 text-left"
                                    >
                                      {{ track.artist }}
                                    </button>
                                    @if (hasNavigableAlbum(track.album, track.releaseKind)) {
                                      <span class="shrink-0 opacity-60" aria-hidden="true">&middot;</span>
                                      <button
                                        type="button"
                                        (click)="openAlbum(track.album!, track.artist, track.albumId)"
                                        class="truncate hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline cursor-pointer shrink min-w-0 text-left"
                                      >
                                        {{ track.album }}
                                      </button>
                                    } @else if (isSingleTrack(track)) {
                                      <span class="shrink-0 opacity-60" aria-hidden="true">&middot;</span>
                                      @if (track.albumId && track.album) {
                                        <button
                                          type="button"
                                          (click)="openAlbum(track.album!, track.artist, track.albumId)"
                                          class="shrink-0 hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline cursor-pointer"
                                        >
                                          Single
                                        </button>
                                      } @else {
                                        <span class="shrink-0 opacity-80">Single</span>
                                      }
                                    }
                                  </div>
                                </div>
                                <span class="text-xs tabular-nums text-[#86868b] hidden sm:inline shrink-0">{{ track.durationLabel }}</span>
                                <app-download-button [track]="track" />
                                <button
                                  type="button"
                                  (click)="openTrackPicker(track)"
                                  [attr.aria-label]="'More options for ' + track.title"
                                  class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <circle cx="5" cy="12" r="1.7" />
                                    <circle cx="12" cy="12" r="1.7" />
                                    <circle cx="19" cy="12" r="1.7" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>
                        </section>
                      }

                      <!-- PLAYLISTS SECTION -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'playlists') && res.playlists.length > 0) {
                        <section class="a7-stage-pad space-y-4">
                          <div class="flex items-center gap-1">
                            <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Playlists</h2>
                            <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </div>
                          <div
                            class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-5 gap-y-6"
                            [class.xl:grid-cols-5]="!player.queueOpen()"
                            [class.2xl:grid-cols-5]="player.queueOpen()"
                          >
                            @for (pl of res.playlists; track pl.id) {
                              <button
                                type="button"
                                (click)="openExternalPlaylist(pl)"
                                class="group text-left flex flex-col gap-2 cursor-pointer"
                              >
                                <div class="relative aspect-square rounded-[12px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_2px_10px_rgba(0,0,0,0.08)] dark:shadow-[0_6px_18px_rgba(0,0,0,0.45)]">
                                  <app-artwork-img
                                    [src]="pl.cover"
                                    [alt]="pl.title"
                                    [fallbackColor]="pl.palette.primary"
                                    [letterboxed]="isLetterboxedUrl(pl.cover, false)"
                                    fallbackIcon="queue_music"
                                    class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                  />
                                  <div class="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full bg-white/90 text-[#1d1d1f] flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 transition-opacity">
                                    <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="6 4 20 12 6 20 6 4" />
                                    </svg>
                                  </div>
                                </div>
                                <div class="min-w-0 px-0.5">
                                  <p class="text-[13.5px] font-medium truncate text-[#1d1d1f] dark:text-[#f5f5f7]">
                                    {{ pl.title }}
                                  </p>
                                  <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">
                                    {{ pl.curator }}
                                  </p>
                                </div>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- MUSIC VIDEOS SECTION (All view) -->
                      @if (searchFilter() === 'all' && res.videos.length > 0) {
                        <section class="a7-stage-pad space-y-4">
                          <div class="flex items-center gap-1">
                            <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Music Videos</h2>
                            <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </div>
                          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                            @for (video of res.videos.slice(0, 4); track video.videoId) {
                              <article class="group text-left flex flex-col gap-2">
                                <div class="relative aspect-video rounded-[12px] overflow-hidden bg-black/10 dark:bg-white/10 shadow-sm">
                                  <button
                                    type="button"
                                    (click)="playVideoTrack(video, res.videos)"
                                    [attr.aria-label]="'Watch ' + video.title"
                                    class="block w-full h-full cursor-pointer"
                                  >
                                    <app-artwork-img
                                      [src]="video.thumbnail"
                                      [alt]="video.title"
                                      [fallbackColor]="video.palette.primary"
                                      [letterboxed]="isLetterboxedThumb(video)"
                                      class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                    />
                                    <div class="absolute inset-0 bg-black/20 group-hover:bg-black/35 transition-colors flex items-center justify-center">
                                      <span class="w-10 h-10 rounded-full bg-white/90 text-[#1d1d1f] flex items-center justify-center shadow-lg">
                                        <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                          <polygon points="6 4 20 12 6 20 6 4" />
                                        </svg>
                                      </span>
                                    </div>
                                  </button>
                                  <div
                                    class="absolute top-2.5 right-2.5 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
                                    [class.opacity-100]="downloads.hasDownloadedVideo(video) || !!downloads.getJobForTrack(video, 'video')"
                                  >
                                    <app-download-button [track]="video" defaultMode="video" tone="glass" size="sm" />
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  (click)="playVideoTrack(video, res.videos)"
                                  class="min-w-0 px-0.5 text-left cursor-pointer"
                                >
                                  <p class="text-[13.5px] font-medium truncate group-hover:underline">{{ video.title }}</p>
                                  <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ video.artist }}</p>
                                </button>
                              </article>
                            }
                          </div>
                        </section>
                      }

                      <!-- VIDEO EXTRACTS & SHORTS RAIL (Vertical 9:14 Portrait Cards -> Cinema Video Stage) -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'shorts') && (res.shorts?.length ?? 0) > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between">
                            <button
                              type="button"
                              (click)="searchFilter.set('shorts')"
                              class="inline-flex items-center gap-1 group cursor-pointer"
                            >
                              <h2 class="font-display text-[20px] font-bold tracking-[-0.02em] group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">Video Extracts &amp; Shorts</h2>
                              <svg class="w-4.5 h-4.5 text-[#86868b]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #searchShortsRail
                              [class]="searchFilter() === 'all' ? 'a7-bleed-carousel gap-4 no-scrollbar pb-2' : 'a7-stage-pad grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4'"
                            >
                            @for (short of res.shorts ?? []; track short.videoId) {
                              <article
                                class="group relative aspect-[9/14] rounded-[16px] overflow-hidden bg-black/15 dark:bg-white/10 shadow-sm hover:shadow-lg transition-all text-left"
                                [class.w-[156px]]="searchFilter() === 'all'"
                                [class.sm:w-[172px]]="searchFilter() === 'all'"
                                [class.shrink-0]="searchFilter() === 'all'"
                              >
                                <button
                                  type="button"
                                  (click)="playVideoTrack(short, res.shorts ?? [])"
                                  [attr.aria-label]="'Watch short ' + short.title"
                                  class="block w-full h-full cursor-pointer text-left"
                                >
                                  <app-artwork-img
                                    [src]="short.thumbnail"
                                    [alt]="short.title"
                                    [fallbackColor]="short.palette.primary"
                                    class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.05]"
                                  />
                                  <div class="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent"></div>
                                  <div class="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                                    <span class="px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase tracking-wider bg-black/45 backdrop-blur-md text-white/95 border border-white/15">
                                      Short
                                    </span>
                                    @if (short.durationLabel && short.durationLabel !== 'Short') {
                                      <span class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tabular-nums bg-black/45 backdrop-blur-md text-white/90">
                                        {{ short.durationLabel }}
                                      </span>
                                    }
                                  </div>
                                  <div class="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                    <span class="w-11 h-11 rounded-full bg-white/92 text-[#1d1d1f] flex items-center justify-center shadow-lg">
                                      <svg class="w-4.5 h-4.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </span>
                                  </div>
                                  <div class="absolute inset-x-3 bottom-3 space-y-0.5">
                                    <p class="text-[12.5px] font-semibold text-white line-clamp-2 leading-snug drop-shadow-xs">
                                      {{ short.title }}
                                    </p>
                                    <p class="text-[11px] text-white/75 truncate">
                                      {{ short.artist }}
                                    </p>
                                  </div>
                                </button>
                                <div
                                  class="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
                                  [class.opacity-100]="downloads.hasDownloadedVideo(short) || !!downloads.getJobForTrack(short, 'video')"
                                >
                                  <app-download-button [track]="short" defaultMode="video" tone="glass" size="sm" />
                                </div>
                              </article>
                            }
                            </div>

                            @if (searchFilter() === 'all' && (res.shorts?.length ?? 0) > 4) {
                              <button
                                type="button"
                                (click)="scrollCarousel(searchShortsRail, -1)"
                                aria-label="Scroll shorts left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-1/2 -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(searchShortsRail, 1)"
                                aria-label="Scroll shorts right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }
                    }
                  }
                </div>
              }

              <!-- ═══ APPLE MUSIC AVATAR-REACTIVE ARTIST PROFILE SCREEN (100% Full-Bleed Seamless Glass) ═══ -->
              @case ('artist') {
                <div class="relative min-h-full page-enter text-white">
                  <!-- Continuous Edge-to-Edge Frosted Avatar Atmosphere (Zero side crop, zero bottom cut-off seam) -->
                  <div
                    class="pointer-events-none absolute inset-x-0 top-0 h-[840px] select-none transition-[background] duration-500"
                    aria-hidden="true"
                    [style.background]="artistHeroBackdrop()"
                  ></div>

                  @if (music.loadingArtist()) {
                    <!-- Seamless Atmospheric Skeleton -->
                    <div class="relative z-10 a7-stage-pad pt-6 sm:pt-8 pb-16 min-h-[540px] flex flex-col justify-between">
                      <div class="flex items-center justify-between">
                        <button
                          type="button"
                          (click)="goBackFromDetail()"
                          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full apple-liquid-pill text-[13.5px] font-semibold text-white cursor-pointer"
                        >
                          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m15 18-6-6 6-6" />
                          </svg>
                          <span>Back</span>
                        </button>
                      </div>

                      <div class="py-12 flex flex-col items-center gap-5 animate-pulse">
                        <div class="w-44 h-44 sm:w-52 sm:h-52 rounded-full bg-white/15"></div>
                        <div class="h-10 w-60 rounded-xl bg-white/15"></div>
                        <div class="h-4 w-44 rounded bg-white/10"></div>
                        <div class="flex items-center gap-4 pt-2">
                          <div class="w-11 h-11 rounded-full bg-white/15"></div>
                          <div class="w-14 h-14 rounded-full bg-white/25"></div>
                          <div class="w-11 h-11 rounded-full bg-white/15"></div>
                        </div>
                      </div>
                    </div>
                  } @else if (music.artistProfile(); as profile) {
                    <!-- 1. SEAMLESS EDGE-TO-EDGE APPLE MUSIC ARTIST HERO -->
                    <section class="relative z-10 a7-stage-pad pt-5 sm:pt-7 pb-10 sm:pb-12">
                      <div class="w-full">
                        <!-- Top Floating Utility Controls (Left Back Pill + Right Share & ••• Glass Capsule) -->
                        <div class="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            (click)="goBackFromDetail()"
                            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full apple-liquid-pill hover:bg-white/[0.2] text-[13.5px] font-semibold text-white transition-colors cursor-pointer apple-press focus:outline-none"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m15 18-6-6 6-6" />
                            </svg>
                            <span>Back</span>
                          </button>

                          <div class="inline-flex items-center rounded-full apple-liquid-pill p-1 gap-0.5">
                            <button
                              type="button"
                              (click)="shareArtist(profile.artist)"
                              [attr.aria-label]="'Share ' + profile.artist.name"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer focus:outline-none"
                            >
                              @if (copiedArtistLink()) {
                                <svg class="w-4 h-4 text-emerald-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              } @else {
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                                  <polyline points="16 6 12 2 8 6" />
                                  <line x1="12" x2="12" y1="2" y2="15" />
                                </svg>
                              }
                            </button>
                            <button
                              type="button"
                              (click)="artistInfoOpen.set(!artistInfoOpen())"
                              aria-label="Artist info and channel details"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer focus:outline-none"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="19" cy="12" r="1.7" />
                              </svg>
                            </button>
                          </div>
                        </div>

                        <!-- Centered Real YouTube Account Portrait + Bold Name + Action Trio -->
                        <div class="pt-5 sm:pt-7 flex flex-col items-center text-center">
                          <div class="relative mb-5">
                            <div
                              class="w-44 h-44 sm:w-52 sm:h-52 rounded-full overflow-hidden ring-1 ring-white/25 shadow-[0_28px_72px_-12px_rgba(0,0,0,0.55)] bg-white/10"
                            >
                              @if (profile.artist.avatar) {
                                <img
                                  [src]="upgradeHdUrl(profile.artist.avatar)"
                                  [alt]="profile.artist.channelName || profile.artist.name"
                                  referrerpolicy="no-referrer"
                                  class="w-full h-full object-cover"
                                  [class.scale-[1.35]]="isLetterboxedUrl(profile.artist.avatar, false)"
                                />
                              } @else {
                                <div class="w-full h-full flex items-center justify-center font-display text-6xl font-bold text-white/90">
                                  {{ profile.artist.name.slice(0, 1).toUpperCase() }}
                                </div>
                              }
                            </div>
                          </div>

                          <div class="flex items-center justify-center gap-2 max-w-full px-2">
                            <h1 class="font-display text-4xl sm:text-[54px] font-bold tracking-[-0.03em] leading-[1.06] text-white truncate">
                              {{ profile.artist.name }}
                            </h1>
                            @if (profile.artist.verified) {
                              @if (isOfficialArtistTier(profile.artist)) {
                                <svg class="w-6 h-6 sm:w-7 sm:h-7 text-white/90 shrink-0 mt-1" viewBox="0 0 24 24" fill="currentColor" aria-label="Official Artist Channel">
                                  <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
                                </svg>
                              } @else {
                                <svg class="w-6 h-6 sm:w-7 sm:h-7 text-white/90 shrink-0 mt-1" viewBox="0 0 24 24" fill="currentColor" aria-label="Verified Channel">
                                  <path d="M12 2 14.9 4.2l3.6-.3 1.1 3.4 3 2-1.1 3.4 1.1 3.4-3 2-1.1 3.4-3.6-.3L12 22l-2.9-2.2-3.6.3-1.1-3.4-3-2 1.1-3.4-1.1-3.4 3-2 1.1-3.4 3.6.3L12 2zm-1.2 13.4 5.7-5.7-1.4-1.4-4.3 4.3-2-2-1.4 1.4 3.4 3.4z" />
                                </svg>
                              }
                            }
                          </div>

                          <!-- Exact Real YouTube Channel Identity Subtitle (@handle · subscribers · Channel Type) -->
                          <p class="mt-2.5 text-[13.5px] font-medium text-white/75 tracking-tight">
                            {{ formatArtistHeroMeta(profile.artist) }}
                          </p>

                          <!-- Centered Apple Music Trio: (i) Info + Large White Play Circle + ★ Favorite -->
                          <div class="mt-6 flex items-center justify-center gap-4">
                            <button
                              type="button"
                              (click)="artistInfoOpen.set(!artistInfoOpen())"
                              [attr.aria-pressed]="artistInfoOpen()"
                              aria-label="About artist"
                              class="w-11 h-11 rounded-full backdrop-blur-md border border-white/[0.16] flex items-center justify-center text-white transition-all hover:scale-105 cursor-pointer"
                              [class.bg-white/30]="artistInfoOpen()"
                              [class.bg-white/[0.14]]="!artistInfoOpen()"
                            >
                              <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <circle cx="12" cy="12" r="9.5" />
                                <path d="M12 16v-4" />
                                <path d="M12 8h.01" />
                              </svg>
                            </button>

                            <button
                              type="button"
                              (click)="playArtistTop(profile.topSongs)"
                              [disabled]="profile.topSongs.length === 0"
                              aria-label="Play artist top songs"
                              class="w-14 h-14 rounded-full bg-white text-[#111113] flex items-center justify-center shadow-[0_14px_34px_rgba(0,0,0,0.42)] hover:scale-105 active:scale-95 transition-transform disabled:opacity-45 cursor-pointer"
                            >
                              <svg class="w-6 h-6 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M7 4.8v14.4c0 .9 1 1.45 1.78.98l11.2-7.2a1.15 1.15 0 0 0 0-1.96l-11.2-7.2C8 3.35 7 3.9 7 4.8z" />
                              </svg>
                            </button>

                            <button
                              type="button"
                              (click)="toggleFavoriteArtist(profile.artist)"
                              [attr.aria-pressed]="isFavoriteArtist(profile.artist)"
                              aria-label="Favorite artist"
                              class="w-11 h-11 rounded-full bg-white/[0.14] hover:bg-white/[0.24] backdrop-blur-md border border-white/[0.16] flex items-center justify-center transition-all hover:scale-105 cursor-pointer"
                              [class.text-amber-300]="isFavoriteArtist(profile.artist)"
                              [class.text-white]="!isFavoriteArtist(profile.artist)"
                            >
                              <svg
                                class="w-5 h-5"
                                viewBox="0 0 24 24"
                                [attr.fill]="isFavoriteArtist(profile.artist) ? 'currentColor' : 'none'"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                aria-hidden="true"
                              >
                                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                              </svg>
                            </button>
                          </div>

                          <!-- Collapsible Translucent Glass Artist Bio & Channel Identity Card -->
                          @if (artistInfoOpen()) {
                            <div class="mt-6 w-full max-w-xl rounded-[20px] bg-white/[0.1] backdrop-blur-xl border border-white/[0.16] p-5 text-left space-y-2.5 shadow-xl">
                              <div class="flex items-center justify-between gap-2">
                                <p class="text-[12px] font-semibold uppercase tracking-wider text-white/65">
                                  About {{ profile.artist.name }}
                                </p>
                                @if (profile.artist.channelHandle) {
                                  <span class="text-[12px] font-medium text-white/75">
                                    {{ profile.artist.channelHandle }}
                                  </span>
                                }
                              </div>
                              <p class="text-[13.5px] leading-relaxed text-white/90">
                                {{
                                  profile.artist.bio ||
                                    (isOfficialArtistTier(profile.artist)
                                      ? ('Official YouTube channel catalog for ' + (profile.artist.channelName || profile.artist.name) + '.')
                                      : ((profile.artist.channelTypeLabel || 'YouTube channel') + ' uploads for ' + (profile.artist.channelName || profile.artist.name) + '.'))
                                }}
                              </p>
                              <div class="pt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-white/65">
                                @if (profile.artist.channelName) {
                                  <span>Channel: {{ profile.artist.channelName }}</span>
                                }
                                @if (profile.artist.subscriberLabel) {
                                  <span>{{ profile.artist.subscriberLabel }}</span>
                                }
                                @if (profile.artist.genre) {
                                  <span>Genre: {{ profile.artist.genre }}</span>
                                }
                              </div>
                            </div>
                          }
                        </div>
                      </div>
                    </section>

                    <!-- 2. CONTINUOUS SEAMLESS AVATAR-REACTIVE DISCOGRAPHY CANVAS -->
                    <div class="relative z-10 pt-4 pb-20 space-y-12">
                      <!-- LATEST RELEASE + TOP SONGS (Side-by-Side Apple Music Layout) -->
                      @if (profile.latestRelease || profile.topSongs.length > 0) {
                        <section class="a7-stage-pad grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
                          @if (profile.latestRelease; as latest) {
                            <div class="lg:col-span-4 space-y-4">
                              <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                                Latest Release
                              </h2>
                              <button
                                type="button"
                                (click)="openAlbum(latest.title, latest.artist, latest.collectionId, latest)"
                                class="group w-full text-left flex items-center gap-4 cursor-pointer"
                              >
                                <div class="relative w-32 h-32 sm:w-36 sm:h-36 rounded-[12px] overflow-hidden shrink-0 bg-white/10 shadow-[0_14px_34px_rgba(0,0,0,0.45)] ring-1 ring-white/15">
                                  <app-artwork-img
                                    [src]="latest.cover"
                                    [alt]="latest.title"
                                    [fallbackColor]="latest.palette.primary"
                                    class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.04]"
                                  />
                                </div>
                                <div class="min-w-0 space-y-1">
                                  <p class="text-[11px] font-semibold uppercase tracking-wider text-white/55">
                                    {{ formatReleaseDate(latest.releaseDate, latest.year) }}
                                  </p>
                                  <div class="flex items-center gap-1.5 min-w-0">
                                    <p class="text-[16px] font-semibold text-white leading-snug line-clamp-2 group-hover:underline">
                                      {{ latest.title }}
                                    </p>
                                    @if (latest.explicit) {
                                      <span
                                        class="inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                        title="Explicit"
                                      >
                                        E
                                      </span>
                                    }
                                  </div>
                                  @if (latest.trackCount > 0) {
                                    <p class="text-[13px] text-white/60">
                                      {{ latest.trackCount }} {{ latest.trackCount === 1 ? 'Song' : 'Songs' }}
                                    </p>
                                  }
                                </div>
                              </button>
                            </div>
                          }

                          @if (profile.topSongs.length > 0) {
                            <div
                              class="space-y-4"
                              [class.lg:col-span-8]="profile.latestRelease !== null"
                              [class.lg:col-span-12]="profile.latestRelease === null"
                            >
                              <div class="flex items-center justify-between gap-3">
                                <button
                                  type="button"
                                  (click)="openArtistTopSongs()"
                                  class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white hover:opacity-90 cursor-pointer focus:outline-none"
                                >
                                  <span>Top Songs</span>
                                  <svg class="w-5 h-5 text-white/60 group-hover:text-white group-hover:translate-x-0.5 transition-all" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m9 18 6-6-6-6" />
                                  </svg>
                                </button>
                                <div class="flex items-center gap-2">
                                  @if (profile.topSongs.length > 6) {
                                    <button
                                      type="button"
                                      (click)="openArtistTopSongs()"
                                      class="hidden sm:inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-[12px] font-semibold text-white/90 transition-colors cursor-pointer"
                                    >
                                      <span>See All ({{ profile.topSongs.length }})</span>
                                    </button>
                                  }
                                  <button
                                    type="button"
                                    (click)="player.playShuffled(profile.topSongs)"
                                    class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-[12px] font-semibold text-white/90 transition-colors cursor-pointer"
                                  >
                                    <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                      <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                                      <path d="m18 2 4 4-4 4" />
                                      <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                                      <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                                      <path d="m18 14 4 4-4 4" />
                                    </svg>
                                    <span>Shuffle</span>
                                  </button>
                                </div>
                              </div>

                              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-8">
                                @for (track of profile.topSongs.slice(0, profile.latestRelease ? 6 : 8); track track.videoId) {
                                  <div class="group flex items-center gap-3 py-2 border-b border-white/[0.11]">
                                    <button
                                      type="button"
                                      (click)="player.playTrack(track, profile.topSongs)"
                                      class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-white/10 cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="track.thumbnail"
                                        [alt]="track.title"
                                        [fallbackColor]="track.palette.primary"
                                        [letterboxed]="isLetterboxedThumb(track)"
                                        class="block w-full h-full"
                                      />
                                      <div
                                        class="absolute inset-0 bg-black/45 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                        [class.opacity-100]="isActiveTrack(track.videoId)"
                                      >
                                        <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                          @if (isActiveTrack(track.videoId) && player.isPlaying()) {
                                            <rect x="6" y="5" width="4" height="14" rx="1" />
                                            <rect x="14" y="5" width="4" height="14" rx="1" />
                                          } @else {
                                            <polygon points="7 4 19 12 7 20 7 4" />
                                          }
                                        </svg>
                                      </div>
                                    </button>

                                    <div class="flex-1 min-w-0">
                                      <button
                                        type="button"
                                        (click)="player.playTrack(track, profile.topSongs)"
                                        class="flex items-center gap-1.5 max-w-full text-left cursor-pointer"
                                      >
                                        <p
                                          class="text-[14px] font-medium truncate leading-snug"
                                          [class.text-[#FF5C77]]="isActiveTrack(track.videoId)"
                                          [class.text-white]="!isActiveTrack(track.videoId)"
                                        >
                                          {{ track.title }}
                                        </p>
                                        @if (track.explicit) {
                                          <span
                                            class="inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                            title="Explicit"
                                          >
                                            E
                                          </span>
                                        }
                                      </button>
                                      @if (hasNavigableAlbum(track.album, track.releaseKind)) {
                                        <button
                                          type="button"
                                          (click)="openAlbum(track.album!, profile.artist.name, track.albumId)"
                                          class="block max-w-full text-left text-[12.5px] text-white/60 hover:text-white hover:underline truncate leading-snug cursor-pointer"
                                        >
                                          {{ formatTrackSubline(track, profile.artist.name) }}
                                        </button>
                                      } @else {
                                        <p class="text-[12.5px] text-white/60 truncate leading-snug">
                                          {{ formatTrackSubline(track, profile.artist.name) }}
                                        </p>
                                      }
                                    </div>

                                    <span class="text-xs tabular-nums text-white/50 hidden sm:inline">
                                      {{ track.durationLabel }}
                                    </span>

                                    <app-download-button [track]="track" defaultMode="audio" tone="glass" size="sm" />

                                    <button
                                      type="button"
                                      (click)="openTrackPicker(track)"
                                      [attr.aria-label]="'More options for ' + track.title"
                                      class="w-7 h-7 rounded-full inline-flex items-center justify-center text-white/60 hover:text-white hover:bg-white/12 cursor-pointer shrink-0"
                                    >
                                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <circle cx="5" cy="12" r="1.7" />
                                        <circle cx="12" cy="12" r="1.7" />
                                        <circle cx="19" cy="12" r="1.7" />
                                      </svg>
                                    </button>
                                  </div>
                                }
                              </div>
                            </div>
                          }
                        </section>
                      }

                      <!-- ESSENTIAL ALBUMS -->
                      @if (profile.essentialAlbums.length > 0) {
                        <section class="a7-stage-pad space-y-4">
                          <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            Essential Albums
                          </h2>
                          <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-5 gap-y-6">
                            @for (album of profile.essentialAlbums; track album.id) {
                              <article class="group flex flex-col gap-2.5">
                                <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_14px_34px_rgba(0,0,0,0.45)] ring-1 ring-white/12">
                                  <button
                                    type="button"
                                    (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                    class="block w-full h-full cursor-pointer"
                                  >
                                    <app-artwork-img
                                      [src]="album.cover"
                                      [alt]="album.title"
                                      [fallbackColor]="album.palette.primary"
                                      class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                    />
                                  </button>
                                  <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                  <button
                                    type="button"
                                    (click)="playAlbumCollection(album)"
                                    [attr.aria-label]="'Play ' + album.title"
                                    class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                  >
                                    <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="6 4 20 12 6 20 6 4" />
                                    </svg>
                                  </button>

                                  <button
                                    type="button"
                                    (click)="openAlbumMenu(album)"
                                    [attr.aria-label]="'Options for ' + album.title"
                                    class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                  >
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <circle cx="5" cy="12" r="1.7" />
                                      <circle cx="12" cy="12" r="1.7" />
                                      <circle cx="19" cy="12" r="1.7" />
                                    </svg>
                                  </button>
                                </div>
                                <button
                                  type="button"
                                  (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                  class="min-w-0 px-0.5 text-left cursor-pointer"
                                >
                                  <div class="flex items-center gap-1 min-w-0">
                                    <p class="text-[14px] font-semibold truncate text-white leading-snug group-hover:underline">
                                      {{ album.title }}
                                    </p>
                                    @if (album.explicit) {
                                      <span
                                        class="inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                        title="Explicit"
                                      >
                                        E
                                      </span>
                                    }
                                  </div>
                                  <p class="text-[12.5px] text-white/60 truncate">
                                    {{ album.year }}
                                  </p>
                                </button>
                              </article>
                            }
                          </div>
                        </section>
                      }

                      <!-- ALBUMS (Apple Music Full-Bleed Horizontal Carousel + Clickable "See All Albums" Header) -->
                      @if (profile.albums.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between gap-3">
                            <button
                              type="button"
                              (click)="openArtistAlbums()"
                              class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white hover:opacity-90 cursor-pointer focus:outline-none"
                            >
                              <span>Albums</span>
                              <svg class="w-5 h-5 text-white/60 group-hover:text-white group-hover:translate-x-0.5 transition-all" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              (click)="openArtistAlbums()"
                              class="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-[12px] font-semibold text-white/90 transition-colors cursor-pointer"
                            >
                              <span>See All ({{ profile.albums.length + (profile.liveAlbums?.length ?? 0) }})</span>
                            </button>
                          </div>
                          <div class="relative group/rail">
                            <div
                              #artistAlbumsRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                              @for (album of profile.albums; track album.id) {
                                <article class="group w-[172px] sm:w-[196px] shrink-0 flex flex-col gap-2">
                                  <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                    <button
                                      type="button"
                                      (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                      class="block w-full h-full cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="album.cover"
                                        [alt]="album.title"
                                        [fallbackColor]="album.palette.primary"
                                        class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    </button>
                                    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                    <button
                                      type="button"
                                      (click)="playAlbumCollection(album)"
                                      [attr.aria-label]="'Play ' + album.title"
                                      class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </button>

                                    <button
                                      type="button"
                                      (click)="openAlbumMenu(album)"
                                      [attr.aria-label]="'Options for ' + album.title"
                                      class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <circle cx="5" cy="12" r="1.7" />
                                        <circle cx="12" cy="12" r="1.7" />
                                        <circle cx="19" cy="12" r="1.7" />
                                      </svg>
                                    </button>
                                  </div>

                                  <button
                                    type="button"
                                    (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                    class="min-w-0 px-0.5 text-left cursor-pointer"
                                  >
                                    <div class="flex items-start justify-between gap-1.5 min-w-0">
                                      <p class="text-[13.5px] font-medium line-clamp-2 text-white leading-snug group-hover:underline">
                                        {{ album.title }}
                                      </p>
                                      @if (album.explicit) {
                                        <span
                                          class="mt-0.5 inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                          title="Explicit"
                                        >
                                          E
                                        </span>
                                      }
                                    </div>
                                    <p class="text-[12.5px] text-white/60 truncate">
                                      {{ album.year }}
                                    </p>
                                  </button>
                                </article>
                              }
                            </div>

                            @if (profile.albums.length > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(artistAlbumsRail, -1)"
                                aria-label="Scroll albums left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistAlbumsRail, 1)"
                                aria-label="Scroll albums right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- SINGLES & EPs (Apple Music Full-Bleed Horizontal Carousel + Clickable "See All Singles & EPs" Header) -->
                      @if (profile.singles.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between gap-3">
                            <button
                              type="button"
                              (click)="openArtistSingles()"
                              class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white hover:opacity-90 cursor-pointer focus:outline-none"
                            >
                              <span>Singles &amp; EPs</span>
                              <svg class="w-5 h-5 text-white/60 group-hover:text-white group-hover:translate-x-0.5 transition-all" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                            @if (profile.singles.length > 4) {
                              <button
                                type="button"
                                (click)="openArtistSingles()"
                                class="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-[12px] font-semibold text-white/90 transition-colors cursor-pointer"
                              >
                                <span>See All ({{ profile.singles.length }})</span>
                              </button>
                            }
                          </div>

                          <div class="relative group/rail">
                            <div
                              #artistSinglesRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                              @for (single of profile.singles; track single.id) {
                                <article class="group w-[172px] sm:w-[196px] shrink-0 flex flex-col gap-2">
                                  <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                    <button
                                      type="button"
                                      (click)="openAlbum(single.title, single.artist, single.collectionId, single)"
                                      class="block w-full h-full cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="single.cover"
                                        [alt]="single.title"
                                        [fallbackColor]="single.palette.primary"
                                        class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    </button>
                                    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                    <button
                                      type="button"
                                      (click)="playAlbumCollection(single)"
                                      [attr.aria-label]="'Play ' + single.title"
                                      class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </button>

                                    <button
                                      type="button"
                                      (click)="openAlbumMenu(single)"
                                      [attr.aria-label]="'Options for ' + single.title"
                                      class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <circle cx="5" cy="12" r="1.7" />
                                        <circle cx="12" cy="12" r="1.7" />
                                        <circle cx="19" cy="12" r="1.7" />
                                      </svg>
                                    </button>
                                  </div>

                                  <button
                                    type="button"
                                    (click)="openAlbum(single.title, single.artist, single.collectionId, single)"
                                    class="min-w-0 px-0.5 text-left cursor-pointer"
                                  >
                                    <div class="flex items-start justify-between gap-1.5 min-w-0">
                                      <p class="text-[13.5px] font-medium line-clamp-2 text-white leading-snug group-hover:underline">
                                        {{ single.title }}
                                      </p>
                                      @if (single.explicit) {
                                        <span
                                          class="mt-0.5 inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                          title="Explicit"
                                        >
                                          E
                                        </span>
                                      }
                                    </div>
                                    <p class="text-[12.5px] text-white/60 truncate">
                                      {{ single.year }}
                                    </p>
                                  </button>
                                </article>
                              }
                            </div>

                            @if (profile.singles.length > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(artistSinglesRail, -1)"
                                aria-label="Scroll singles left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistSinglesRail, 1)"
                                aria-label="Scroll singles right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- APPEARS ON (Verified Features & Collaborations Full-Bleed Carousel) -->
                      @if (profile.appearsOn.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad">
                            <div class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              <h2>Appears On</h2>
                              <svg class="w-5 h-5 text-white/55" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </div>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #artistAppearsRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                              @for (rel of profile.appearsOn; track rel.id) {
                                <article class="group w-[172px] sm:w-[196px] shrink-0 flex flex-col gap-2">
                                  <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                    <button
                                      type="button"
                                      (click)="openAlbum(rel.title, rel.artist, rel.collectionId, rel)"
                                      class="block w-full h-full cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="rel.cover"
                                        [alt]="rel.title"
                                        [fallbackColor]="rel.palette.primary"
                                        class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    </button>
                                    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                    <button
                                      type="button"
                                      (click)="playAlbumCollection(rel)"
                                      [attr.aria-label]="'Play ' + rel.title"
                                      class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </button>

                                    <button
                                      type="button"
                                      (click)="openAlbumMenu(rel)"
                                      [attr.aria-label]="'Options for ' + rel.title"
                                      class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <circle cx="5" cy="12" r="1.7" />
                                        <circle cx="12" cy="12" r="1.7" />
                                        <circle cx="19" cy="12" r="1.7" />
                                      </svg>
                                    </button>
                                  </div>

                                  <button
                                    type="button"
                                    (click)="openAlbum(rel.title, rel.artist, rel.collectionId, rel)"
                                    class="min-w-0 px-0.5 text-left cursor-pointer"
                                  >
                                    <div class="flex items-start justify-between gap-1.5 min-w-0">
                                      <p class="text-[13.5px] font-medium line-clamp-2 text-white leading-snug group-hover:underline">
                                        {{ rel.title }}
                                      </p>
                                      @if (rel.explicit) {
                                        <span
                                          class="mt-0.5 inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                          title="Explicit"
                                        >
                                          E
                                        </span>
                                      }
                                    </div>
                                    <p class="text-[12.5px] text-white/60 truncate">
                                      {{ rel.artist }}
                                    </p>
                                  </button>
                                </article>
                              }
                            </div>

                            @if (profile.appearsOn.length > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(artistAppearsRail, -1)"
                                aria-label="Scroll collaborations left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistAppearsRail, 1)"
                                aria-label="Scroll collaborations right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- MUSIC VIDEOS (Widescreen 16:9 Full-Bleed Horizontal Carousel with Floating Glass Chevrons + Hover Play & •••) -->
                      @if (profile.musicVideos.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad">
                            <div class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              <h2>Music Videos</h2>
                              <svg class="w-5 h-5 text-white/55" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </div>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #artistMvRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                              @for (video of profile.musicVideos; track video.videoId) {
                                <article class="group w-[268px] sm:w-[308px] shrink-0 flex flex-col gap-2">
                                  <div class="relative aspect-video rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                    <button
                                      type="button"
                                      (click)="playVideoTrack(video, profile.musicVideos)"
                                      class="block w-full h-full cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="video.thumbnail"
                                        [alt]="video.title"
                                        [fallbackColor]="video.palette.primary"
                                        [letterboxed]="isLetterboxedThumb(video)"
                                        class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    </button>
                                    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                    <div
                                      class="absolute top-2.5 right-2.5 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
                                      [class.opacity-100]="downloads.hasDownloadedVideo(video) || !!downloads.getJobForTrack(video, 'video')"
                                    >
                                      <app-download-button [track]="video" defaultMode="video" tone="glass" size="sm" />
                                    </div>

                                    <button
                                      type="button"
                                      (click)="playVideoTrack(video, profile.musicVideos)"
                                      [attr.aria-label]="'Play video ' + video.title"
                                      class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </button>

                                    <button
                                      type="button"
                                      (click)="openTrackPicker(video)"
                                      [attr.aria-label]="'Options for ' + video.title"
                                      class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <circle cx="5" cy="12" r="1.7" />
                                        <circle cx="12" cy="12" r="1.7" />
                                        <circle cx="19" cy="12" r="1.7" />
                                      </svg>
                                    </button>
                                  </div>
                                  <button
                                    type="button"
                                    (click)="playVideoTrack(video, profile.musicVideos)"
                                    class="min-w-0 px-0.5 text-left cursor-pointer"
                                  >
                                    <div class="flex items-start justify-between gap-1.5 min-w-0">
                                      <p class="text-[13.5px] font-medium line-clamp-1 text-white leading-snug group-hover:underline">
                                        {{ video.title }}
                                      </p>
                                      @if (video.explicit) {
                                        <span
                                          class="mt-0.5 inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                          title="Explicit"
                                        >
                                          E
                                        </span>
                                      }
                                    </div>
                                    <p class="text-[12.5px] text-white/60 truncate">
                                      {{ video.releaseYear || video.durationLabel }}
                                    </p>
                                  </button>
                                </article>
                              }
                            </div>

                            @if (profile.musicVideos.length > 2) {
                              <button
                                type="button"
                                (click)="scrollCarousel(artistMvRail, -1)"
                                aria-label="Scroll music videos left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[34%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistMvRail, 1)"
                                aria-label="Scroll music videos right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[34%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- ARTIST PLAYLISTS (Full-Bleed Horizontal Carousel + Floating Liquid Glass Edge Chevrons) -->
                      @if (profile.playlists.length > 0) {
                        <section class="space-y-4">
                          <h2 class="a7-stage-pad font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            Artist Playlists
                          </h2>
                          <div class="relative group/rail">
                            <div
                              #artistPlaylistsRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                              @for (pl of profile.playlists; track pl.id) {
                                <article class="group w-[172px] sm:w-[196px] shrink-0 flex flex-col gap-2">
                                  <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                    <button
                                      type="button"
                                      (click)="openExternalPlaylist(pl)"
                                      class="block w-full h-full cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="pl.cover"
                                        [alt]="pl.title"
                                        [fallbackColor]="pl.palette.primary"
                                        [letterboxed]="isLetterboxedUrl(pl.cover, false)"
                                        fallbackIcon="queue_music"
                                        class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    </button>
                                    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                    <button
                                      type="button"
                                      (click)="playExternalPlaylist(pl)"
                                      [attr.aria-label]="'Play playlist ' + pl.title"
                                      class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </button>

                                    <button
                                      type="button"
                                      (click)="openExternalPlaylist(pl)"
                                      [attr.aria-label]="'Open playlist ' + pl.title"
                                      class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <circle cx="5" cy="12" r="1.7" />
                                        <circle cx="12" cy="12" r="1.7" />
                                        <circle cx="19" cy="12" r="1.7" />
                                      </svg>
                                    </button>
                                  </div>
                                  <button
                                    type="button"
                                    (click)="openExternalPlaylist(pl)"
                                    class="min-w-0 px-0.5 text-left cursor-pointer"
                                  >
                                    <p class="text-[13.5px] font-medium line-clamp-2 text-white leading-snug group-hover:underline">
                                      {{ pl.title }}
                                    </p>
                                    <p class="text-[12.5px] text-white/60 truncate">
                                      {{ pl.curator }}
                                    </p>
                                  </button>
                                </article>
                              }
                            </div>

                            @if (profile.playlists.length > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(artistPlaylistsRail, -1)"
                                aria-label="Scroll playlists left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistPlaylistsRail, 1)"
                                aria-label="Scroll playlists right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- LIVE ALBUMS (Matches Apple Music Live Albums Full-Bleed Section) -->
                      @if ((profile.liveAlbums?.length ?? 0) > 0) {
                        <section class="space-y-4">
                          <h2 class="a7-stage-pad font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            Live Albums
                          </h2>
                          <div class="relative group/rail">
                            <div
                              #artistLiveRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                              @for (album of profile.liveAlbums ?? []; track album.id) {
                                <article class="group w-[172px] sm:w-[196px] shrink-0 flex flex-col gap-2">
                                  <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                    <button
                                      type="button"
                                      (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                      class="block w-full h-full cursor-pointer"
                                    >
                                      <app-artwork-img
                                        [src]="album.cover"
                                        [alt]="album.title"
                                        [fallbackColor]="album.palette.primary"
                                        class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    </button>
                                    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
                                    <button
                                      type="button"
                                      (click)="playAlbumCollection(album)"
                                      [attr.aria-label]="'Play ' + album.title"
                                      class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                    >
                                      <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                    </button>
                                  </div>
                                  <button
                                    type="button"
                                    (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                    class="min-w-0 px-0.5 text-left cursor-pointer"
                                  >
                                    <p class="text-[13.5px] font-medium line-clamp-2 text-white leading-snug group-hover:underline">
                                      {{ album.title }}
                                    </p>
                                    <p class="text-[12.5px] text-white/60 truncate">
                                      {{ album.year }}
                                    </p>
                                  </button>
                                </article>
                              }
                            </div>

                            @if ((profile.liveAlbums?.length ?? 0) > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(artistLiveRail, -1)"
                                aria-label="Scroll live albums left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistLiveRail, 1)"
                                aria-label="Scroll live albums right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }
                    </div>
                  } @else {
                    <!-- Clean Unavailable State (Zero Fake Fallback Artists) -->
                    <div class="relative z-10 a7-stage-pad pt-10 pb-20 space-y-6">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full apple-liquid-pill text-[13.5px] font-semibold text-white cursor-pointer"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>Back</span>
                      </button>
                      <p class="text-sm text-white/70">
                        Could not load this artist&rsquo;s YouTube channel right now. Please try searching again.
                      </p>
                    </div>
                  }
                </div>
              }

              <!-- ═══ APPLE MUSIC FULL "TOP SONGS BY ARTIST" LIST SCREEN ═══ -->
              @case ('artist-top-songs') {
                @if (music.artistProfile(); as profile) {
                  <div class="a7-stage-pad space-y-6 page-enter">
                    <!-- Back Navigation + Bold Apple Music Title Header -->
                    <div class="space-y-4">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3 py-1.5 -ml-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[13.5px] font-semibold text-[#1d1d1f] dark:text-white transition-colors cursor-pointer apple-press focus:outline-none"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>{{ profile.artist.name }}</span>
                      </button>

                      <div class="flex flex-wrap items-end justify-between gap-4">
                        <div class="space-y-1">
                          <h1 class="font-display text-2xl sm:text-[32px] font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-white leading-tight">
                            Top Songs by {{ profile.artist.name }}
                          </h1>
                          <p class="text-[13.5px] text-[#6e6e73] dark:text-[#98989f]">
                            {{ profile.topSongs.length }} {{ profile.topSongs.length === 1 ? 'Song' : 'Songs' }}
                          </p>
                        </div>

                        @if (profile.topSongs.length > 0) {
                          <div class="flex items-center gap-2.5">
                            <button
                              type="button"
                              (click)="player.playCollection(profile.topSongs, 0)"
                              class="inline-flex items-center gap-2 h-9 px-5 rounded-full bg-[#1d1d1f] dark:bg-white text-white dark:text-[#111113] text-[13.5px] font-semibold hover:opacity-90 transition-opacity cursor-pointer apple-press focus:outline-none"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <polygon points="6 4 20 12 6 20 6 4" />
                              </svg>
                              <span>Play</span>
                            </button>
                            <button
                              type="button"
                              (click)="player.playShuffled(profile.topSongs)"
                              class="inline-flex items-center gap-2 h-9 px-4 rounded-full bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-[#1d1d1f] dark:text-white text-[13.5px] font-semibold transition-colors cursor-pointer apple-press focus:outline-none"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                                <path d="m18 2 4 4-4 4" />
                                <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                                <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                                <path d="m18 14 4 4-4 4" />
                              </svg>
                              <span>Shuffle</span>
                            </button>
                          </div>
                        }
                      </div>
                    </div>

                    <!-- Full Clean Apple Music Vertical Song List Table -->
                    <div class="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                      @for (track of profile.topSongs; track track.videoId; let i = $index) {
                        <div
                          class="group flex items-center gap-3.5 px-2.5 sm:px-3 py-2.5 rounded-[10px] transition-colors"
                          [class.bg-black/[0.055]]="isActiveTrack(track.videoId)"
                          [class.dark:bg-white/[0.09]]="isActiveTrack(track.videoId)"
                          [class.hover:bg-black/[0.035]]="!isActiveTrack(track.videoId)"
                          [class.dark:hover:bg-white/[0.06]]="!isActiveTrack(track.videoId)"
                        >
                          <!-- Thumbnail + Play Overlay -->
                          <button
                            type="button"
                            (click)="player.playTrack(track, profile.topSongs)"
                            class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-black/[0.06] dark:bg-white/10 shadow-xs cursor-pointer focus:outline-none"
                          >
                            <app-artwork-img
                              [src]="track.thumbnail"
                              [alt]="track.title"
                              [fallbackColor]="track.palette.primary"
                              [letterboxed]="isLetterboxedThumb(track)"
                              class="block w-full h-full"
                            />
                            <div
                              class="absolute inset-0 bg-black/45 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                              [class.opacity-100]="isActiveTrack(track.videoId)"
                            >
                              <svg class="w-4.5 h-4.5 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                @if (isActiveTrack(track.videoId) && player.isPlaying()) {
                                  <rect x="6" y="5" width="4" height="14" rx="1" />
                                  <rect x="14" y="5" width="4" height="14" rx="1" />
                                } @else {
                                  <polygon points="7 4 19 12 7 20 7 4" />
                                }
                              </svg>
                            </div>
                          </button>

                          <!-- Title & Mobile Subtitle -->
                          <button
                            type="button"
                            (click)="player.playTrack(track, profile.topSongs)"
                            class="flex-1 min-w-0 text-left cursor-pointer focus:outline-none"
                          >
                            <div class="flex items-center gap-1.5 min-w-0">
                              <p
                                class="text-[14.5px] font-medium truncate leading-snug"
                                [class.text-[#FA243C]]="isActiveTrack(track.videoId)"
                                [class.dark:text-[#FF375F]]="isActiveTrack(track.videoId)"
                                [class.font-semibold]="isActiveTrack(track.videoId)"
                                [class.text-[#1d1d1f]]="!isActiveTrack(track.videoId)"
                                [class.dark:text-white]="!isActiveTrack(track.videoId)"
                              >
                                {{ track.title }}
                              </p>
                              @if (track.explicit) {
                                <span
                                  class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] bg-black/20 dark:bg-white/25 text-[#1d1d1f] dark:text-white text-[9px] font-bold leading-none shrink-0"
                                  title="Explicit"
                                >
                                  E
                                </span>
                              }
                            </div>
                            <p class="md:hidden text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate leading-snug mt-0.5">
                              {{ formatTrackSubline(track, profile.artist.name) }}
                            </p>
                          </button>

                          <!-- Desktop Album / Release Column (Clickable Album Navigation!) -->
                          @if (hasNavigableAlbum(track.album, track.releaseKind)) {
                            <button
                              type="button"
                              (click)="openAlbum(track.album!, profile.artist.name, track.albumId)"
                              class="hidden md:block w-[220px] lg:w-[280px] text-left text-[13.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate shrink-0 cursor-pointer"
                            >
                              {{ formatTrackSubline(track, profile.artist.name) }}
                            </button>
                          } @else {
                            <span class="hidden md:block w-[220px] lg:w-[280px] text-[13.5px] text-[#6e6e73] dark:text-[#98989f] truncate shrink-0">
                              {{ formatTrackSubline(track, profile.artist.name) }}
                            </span>
                          }

                          <!-- Duration -->
                          <span class="text-[13px] tabular-nums text-[#6e6e73] dark:text-[#98989f] w-11 text-right shrink-0">
                            {{ track.durationLabel }}
                          </span>

                          <!-- Download Button -->
                          <app-download-button [track]="track" defaultMode="audio" size="sm" />

                          <!-- More Options Button -->
                          <button
                            type="button"
                            (click)="openTrackPicker(track)"
                            [attr.aria-label]="'More options for ' + track.title"
                            class="w-8 h-8 rounded-full inline-flex items-center justify-center text-[#6e6e73] dark:text-[#98989f] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/12 cursor-pointer shrink-0 focus:outline-none"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <circle cx="5" cy="12" r="1.7" />
                              <circle cx="12" cy="12" r="1.7" />
                              <circle cx="19" cy="12" r="1.7" />
                            </svg>
                          </button>
                        </div>
                      }
                    </div>
                  </div>
                }
              }

              <!-- ═══ APPLE MUSIC FULL "ALL ALBUMS BY ARTIST" GRID SCREEN ═══ -->
              @case ('artist-albums') {
                @if (music.artistProfile(); as profile) {
                  <div class="a7-stage-pad space-y-8 page-enter">
                    <div class="space-y-4">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3 py-1.5 -ml-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[13.5px] font-semibold text-[#1d1d1f] dark:text-white transition-colors cursor-pointer apple-press focus:outline-none"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>{{ profile.artist.name }}</span>
                      </button>

                      <div class="space-y-1">
                        <h1 class="font-display text-2xl sm:text-[32px] font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-white leading-tight">
                          Albums by {{ profile.artist.name }}
                        </h1>
                        <p class="text-[13.5px] text-[#6e6e73] dark:text-[#98989f]">
                          {{ profile.albums.length + (profile.liveAlbums?.length ?? 0) }}
                          {{ (profile.albums.length + (profile.liveAlbums?.length ?? 0)) === 1 ? 'Album' : 'Albums' }}
                        </p>
                      </div>
                    </div>

                    @if (profile.albums.length > 0) {
                      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-7">
                        @for (album of profile.albums; track album.id) {
                          <article class="group flex flex-col gap-2">
                            <div class="relative aspect-square rounded-[14px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_6px_22px_rgba(0,0,0,0.12)] dark:shadow-[0_12px_28px_rgba(0,0,0,0.45)]">
                              <button
                                type="button"
                                (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                class="block w-full h-full cursor-pointer"
                              >
                                <app-artwork-img
                                  [src]="album.cover"
                                  [alt]="album.title"
                                  [fallbackColor]="album.palette.primary"
                                  class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              </button>
                              <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
                              <button
                                type="button"
                                (click)="playAlbumCollection(album)"
                                [attr.aria-label]="'Play ' + album.title"
                                class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/90 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <polygon points="6 4 20 12 6 20 6 4" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="openAlbumMenu(album)"
                                [attr.aria-label]="'Options for ' + album.title"
                                class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <circle cx="5" cy="12" r="1.7" />
                                  <circle cx="12" cy="12" r="1.7" />
                                  <circle cx="19" cy="12" r="1.7" />
                                </svg>
                              </button>
                            </div>
                            <button
                              type="button"
                              (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                              class="min-w-0 px-0.5 text-left cursor-pointer"
                            >
                              <div class="flex items-start justify-between gap-1.5 min-w-0">
                                <p class="text-[14px] font-medium line-clamp-2 text-[#1d1d1f] dark:text-white leading-snug group-hover:underline">
                                  {{ album.title }}
                                </p>
                                @if (album.explicit) {
                                  <span class="mt-0.5 inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-black/20 dark:bg-white/30 text-[#1d1d1f] dark:text-white text-[8.5px] font-extrabold leading-none shrink-0" title="Explicit">E</span>
                                }
                              </div>
                              <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate mt-0.5">
                                {{ album.year }}@if (album.trackCount > 0) { &middot; {{ album.trackCount }} Songs }
                              </p>
                            </button>
                          </article>
                        }
                      </div>
                    }

                    @if ((profile.liveAlbums?.length ?? 0) > 0) {
                      <section class="space-y-4 pt-2">
                        <h2 class="font-display text-[20px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white">
                          Live Albums
                        </h2>
                        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-7">
                          @for (album of profile.liveAlbums ?? []; track album.id) {
                            <article class="group flex flex-col gap-2">
                              <div class="relative aspect-square rounded-[14px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_6px_22px_rgba(0,0,0,0.12)] dark:shadow-[0_12px_28px_rgba(0,0,0,0.45)]">
                                <button
                                  type="button"
                                  (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                  class="block w-full h-full cursor-pointer"
                                >
                                  <app-artwork-img
                                    [src]="album.cover"
                                    [alt]="album.title"
                                    [fallbackColor]="album.palette.primary"
                                    class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                  />
                                </button>
                                <button
                                  type="button"
                                  (click)="playAlbumCollection(album)"
                                  [attr.aria-label]="'Play ' + album.title"
                                  class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/90 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                >
                                  <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <polygon points="6 4 20 12 6 20 6 4" />
                                  </svg>
                                </button>
                              </div>
                              <button
                                type="button"
                                (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                class="min-w-0 px-0.5 text-left cursor-pointer"
                              >
                                <p class="text-[14px] font-medium line-clamp-2 text-[#1d1d1f] dark:text-white leading-snug group-hover:underline">
                                  {{ album.title }}
                                </p>
                                <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate mt-0.5">
                                  {{ album.year }}
                                </p>
                              </button>
                            </article>
                          }
                        </div>
                      </section>
                    }
                  </div>
                }
              }

              <!-- ═══ APPLE MUSIC FULL "ALL SINGLES & EPs BY ARTIST" GRID SCREEN ═══ -->
              @case ('artist-singles') {
                @if (music.artistProfile(); as profile) {
                  <div class="a7-stage-pad space-y-7 page-enter">
                    <div class="space-y-4">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3 py-1.5 -ml-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[13.5px] font-semibold text-[#1d1d1f] dark:text-white transition-colors cursor-pointer apple-press focus:outline-none"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>{{ profile.artist.name }}</span>
                      </button>

                      <div class="space-y-1">
                        <h1 class="font-display text-2xl sm:text-[32px] font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-white leading-tight">
                          Singles &amp; EPs by {{ profile.artist.name }}
                        </h1>
                        <p class="text-[13.5px] text-[#6e6e73] dark:text-[#98989f]">
                          {{ profile.singles.length }} {{ profile.singles.length === 1 ? 'Release' : 'Releases' }}
                        </p>
                      </div>
                    </div>

                    <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-7">
                      @for (single of profile.singles; track single.id) {
                        <article class="group flex flex-col gap-2">
                          <div class="relative aspect-square rounded-[14px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_6px_22px_rgba(0,0,0,0.12)] dark:shadow-[0_12px_28px_rgba(0,0,0,0.45)]">
                            <button
                              type="button"
                              (click)="openAlbum(single.title, single.artist, single.collectionId, single)"
                              class="block w-full h-full cursor-pointer"
                            >
                              <app-artwork-img
                                [src]="single.cover"
                                [alt]="single.title"
                                [fallbackColor]="single.palette.primary"
                                class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                              />
                            </button>
                            <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
                            <button
                              type="button"
                              (click)="playAlbumCollection(single)"
                              [attr.aria-label]="'Play ' + single.title"
                              class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/90 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                            >
                              <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <polygon points="6 4 20 12 6 20 6 4" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              (click)="openAlbumMenu(single)"
                              [attr.aria-label]="'Options for ' + single.title"
                              class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="19" cy="12" r="1.7" />
                              </svg>
                            </button>
                          </div>
                          <button
                            type="button"
                            (click)="openAlbum(single.title, single.artist, single.collectionId, single)"
                            class="min-w-0 px-0.5 text-left cursor-pointer"
                          >
                            <div class="flex items-start justify-between gap-1.5 min-w-0">
                              <p class="text-[14px] font-medium line-clamp-2 text-[#1d1d1f] dark:text-white leading-snug group-hover:underline">
                                {{ single.title }}
                              </p>
                              @if (single.explicit) {
                                <span class="mt-0.5 inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-black/20 dark:bg-white/30 text-[#1d1d1f] dark:text-white text-[8.5px] font-extrabold leading-none shrink-0" title="Explicit">E</span>
                              }
                            </div>
                            <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate mt-0.5">
                              {{ single.kind === 'ep' ? 'EP' : 'Single' }} &middot; {{ single.year }}
                            </p>
                          </button>
                        </article>
                      }
                    </div>
                  </div>
                }
              }

              <!-- ═══ APPLE MUSIC COVER-REACTIVE ALBUM DETAIL SCREEN (Full-Bleed Seamless Glass) ═══ -->
              @case ('album') {
                <div class="relative min-h-full page-enter text-white">
                  <div
                    class="pointer-events-none absolute inset-x-0 top-0 h-[760px] select-none transition-[background] duration-500"
                    aria-hidden="true"
                    [style.background]="artistHeroBackdrop()"
                  ></div>

                  @if (music.loadingAlbum() && !music.albumDetail()) {
                    <div class="relative z-10 a7-stage-pad pt-8 pb-16 space-y-8 animate-pulse">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full apple-liquid-pill text-[13.5px] font-semibold text-white cursor-pointer apple-press"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>Back</span>
                      </button>

                      <div class="flex flex-col sm:flex-row gap-7 items-center sm:items-end pt-4">
                        <div class="w-52 h-52 sm:w-64 sm:h-64 rounded-[14px] bg-white/15"></div>
                        <div class="flex-1 space-y-3 w-full">
                          <div class="h-8 w-64 rounded bg-white/15"></div>
                          <div class="h-5 w-40 rounded bg-white/12"></div>
                          <div class="h-10 w-44 rounded-full bg-white/15"></div>
                        </div>
                      </div>
                      <div class="space-y-2.5">
                        @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                          <div class="h-11 rounded-lg bg-white/[0.08]"></div>
                        }
                      </div>
                    </div>
                  } @else if (music.albumDetail(); as detail) {
                    <!-- Cover-Reactive Seamless Apple Music Album Hero -->
                    <section class="relative z-10 a7-stage-pad pt-6 sm:pt-8 pb-8 sm:pb-10">
                      <div class="w-full space-y-7">
                        <!-- Top Utility Bar (< Back + Share / ••• Capsule) -->
                        <div class="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            (click)="goBackFromDetail()"
                            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] backdrop-blur-md border border-white/[0.18] text-[13.5px] font-semibold text-white transition-colors cursor-pointer apple-press"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m15 18-6-6 6-6" />
                            </svg>
                            <span>Back</span>
                          </button>

                          <div class="relative inline-flex items-center rounded-full bg-white/[0.12] backdrop-blur-md border border-white/[0.18] p-1 gap-0.5">
                            <button
                              type="button"
                              (click)="shareCollection(detail.album.title, detail.album.artist)"
                              [attr.aria-label]="'Share ' + detail.album.title"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer"
                            >
                              @if (copiedCollectionLink()) {
                                <svg class="w-4 h-4 text-emerald-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              } @else {
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                                  <polyline points="16 6 12 2 8 6" />
                                  <line x1="12" x2="12" y1="2" y2="15" />
                                </svg>
                              }
                            </button>
                            <button
                              type="button"
                              (click)="collectionMenuOpen.set(!collectionMenuOpen())"
                              aria-label="Album options"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="19" cy="12" r="1.7" />
                              </svg>
                            </button>

                            @if (collectionMenuOpen()) {
                              <div class="absolute right-0 top-12 w-52 rounded-[16px] bg-black/80 backdrop-blur-2xl border border-white/15 shadow-2xl py-1.5 text-left z-30">
                                <button
                                  type="button"
                                  (click)="queueCollectionTracks(detail.tracks); collectionMenuOpen.set(false)"
                                  [disabled]="detail.tracks.length === 0"
                                  class="w-full px-4 py-2 text-[13px] font-medium text-white/90 hover:bg-white/12 text-left disabled:opacity-40 cursor-pointer"
                                >
                                  Add Album to Queue
                                </button>
                                <button
                                  type="button"
                                  (click)="collectionMenuOpen.set(false); openArtist(detail.album.artist)"
                                  class="w-full px-4 py-2 text-[13px] font-medium text-white/90 hover:bg-white/12 text-left cursor-pointer"
                                >
                                  Go to {{ detail.album.artist }}
                                </button>
                              </div>
                            }
                          </div>
                        </div>

                        <!-- Apple Music Split Album Hero -->
                        <div class="flex flex-col sm:flex-row items-center sm:items-end gap-7 sm:gap-9">
                          <div class="w-52 h-52 sm:w-64 sm:h-64 rounded-[14px] overflow-hidden shrink-0 shadow-[0_26px_60px_-12px_rgba(0,0,0,0.65)] bg-white/10 ring-1 ring-white/20">
                            <app-artwork-img
                              [src]="detail.album.cover"
                              [alt]="detail.album.title"
                              [fallbackColor]="detail.album.palette.primary"
                              [eager]="true"
                              class="block w-full h-full"
                            />
                          </div>

                          <div class="flex-1 min-w-0 text-center sm:text-left space-y-1.5 pb-1">
                            <div class="flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                              <h1 class="font-display text-2xl sm:text-[32px] lg:text-[36px] font-bold tracking-[-0.03em] leading-[1.12] text-white">
                                {{ detail.album.title }}
                              </h1>
                              @if (detail.album.explicit) {
                                <span
                                  class="inline-flex items-center justify-center w-[17px] h-[17px] rounded-[3px] bg-white/75 text-[#111113] text-[10.5px] font-extrabold leading-none shrink-0"
                                  title="Explicit"
                                >
                                  E
                                </span>
                              }
                            </div>

                            <button
                              type="button"
                              (click)="openArtist(detail.album.artist)"
                              class="font-display text-[19px] sm:text-[23px] font-medium text-white/85 hover:text-white hover:underline cursor-pointer block mx-auto sm:mx-0"
                            >
                              {{ detail.album.artist }}
                            </button>

                            <p class="text-[12px] font-semibold uppercase tracking-[0.04em] text-white/60">
                              {{ detail.album.genre || 'Music' }} &middot; {{ detail.album.year }}
                            </p>

                            @if (detail.album.editorialNote; as note) {
                              <div class="pt-2 max-w-2xl mx-auto sm:mx-0">
                                <p
                                  class="text-[13px] leading-relaxed text-white/75"
                                  [class.line-clamp-2]="!albumNoteExpanded()"
                                >
                                  {{ note }}
                                </p>
                                @if (note.length > 110) {
                                  <button
                                    type="button"
                                    (click)="albumNoteExpanded.set(!albumNoteExpanded())"
                                    class="mt-0.5 text-[11px] font-bold uppercase tracking-wider text-white/90 hover:underline cursor-pointer"
                                  >
                                    {{ albumNoteExpanded() ? 'LESS' : 'MORE' }}
                                  </button>
                                }
                              </div>
                            }

                            <div class="pt-3.5 flex flex-wrap items-center justify-center sm:justify-start gap-3">
                              <button
                                type="button"
                                (click)="player.playCollection(detail.tracks, 0)"
                                [disabled]="detail.tracks.length === 0"
                                class="inline-flex items-center gap-2 px-7 py-2.5 rounded-full bg-white hover:bg-white/92 text-[#111113] text-[14px] font-semibold shadow-lg transition-transform hover:scale-[1.02] disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer apple-press"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <polygon points="6 4 20 12 6 20 6 4" />
                                </svg>
                                <span>Play</span>
                              </button>

                              <button
                                type="button"
                                (click)="player.playShuffled(detail.tracks)"
                                [disabled]="detail.tracks.length === 0"
                                class="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-white/[0.15] hover:bg-white/[0.24] backdrop-blur-md border border-white/[0.16] text-white text-[14px] font-semibold transition-colors disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer apple-press"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                                  <path d="m18 2 4 4-4 4" />
                                  <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                                  <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                                  <path d="m18 14 4 4-4 4" />
                                </svg>
                                <span>Shuffle</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </section>

                    <!-- Continuous Cover-Reactive Tracklist, Release Metadata, Music Videos & More by Artist -->
                    <div class="relative z-10 pt-2 pb-20 space-y-11">
                      <div class="a7-stage-pad">
                      <section class="border-t border-white/[0.12]">
                        @if (music.loadingAlbum() && detail.tracks.length === 0) {
                          <div class="py-3 space-y-2">
                            @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                              <div class="h-11 rounded-[10px] a7-shimmer"></div>
                            }
                          </div>
                        } @else if (detail.tracks.length === 0) {
                          <p class="py-8 text-[14px] text-white/65">
                            No verified studio tracks matched this release yet.
                          </p>
                        } @else {
                          <div class="divide-y divide-white/[0.08]">
                            @for (track of detail.tracks; track track.videoId; let i = $index) {
                              <div
                                class="group grid grid-cols-[36px_1fr_56px_32px_36px] items-center gap-2.5 px-2.5 py-2.5 rounded-[10px] hover:bg-white/[0.07] transition-colors"
                                [class.bg-white/[0.09]]="isActiveTrack(track.videoId)"
                              >
                                <button
                                  type="button"
                                  (click)="player.playTrack(track, detail.tracks)"
                                  class="w-7 h-7 mx-auto flex items-center justify-center text-[13px] tabular-nums text-white/55 cursor-pointer"
                                >
                                  @if (isActiveTrack(track.videoId)) {
                                    <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      @if (player.isPlaying()) {
                                        <rect x="6" y="5" width="4" height="14" rx="1" />
                                        <rect x="14" y="5" width="4" height="14" rx="1" />
                                      } @else {
                                        <polygon points="7 4 19 12 7 20 7 4" />
                                      }
                                    </svg>
                                  } @else {
                                    <span class="group-hover:hidden">{{ track.trackNumber || i + 1 }}</span>
                                    <svg class="hidden group-hover:block w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="6 4 20 12 6 20 6 4" />
                                    </svg>
                                  }
                                </button>

                                <button
                                  type="button"
                                  (click)="player.playTrack(track, detail.tracks)"
                                  class="min-w-0 text-left cursor-pointer"
                                >
                                  <div class="flex items-center gap-1.5 min-w-0">
                                    <p
                                      class="text-[14px] font-medium truncate leading-snug"
                                      [class.text-white]="!isActiveTrack(track.videoId)"
                                      [class.font-semibold]="isActiveTrack(track.videoId)"
                                      [class.text-[#ff647c]]="isActiveTrack(track.videoId)"
                                    >
                                      {{ track.title }}
                                    </p>
                                    @if (track.explicit) {
                                      <span
                                        class="inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                        title="Explicit"
                                      >
                                        E
                                      </span>
                                    }
                                  </div>
                                  @if (hasDistinctTrackArtist(track.artist, detail.album.artist)) {
                                    <p class="text-[12px] text-white/60 truncate leading-snug">
                                      {{ track.artist }}
                                    </p>
                                  }
                                </button>

                                <span class="text-right text-[12.5px] tabular-nums text-white/55">
                                  {{ track.durationLabel }}
                                </span>

                                <div class="flex justify-center">
                                  <app-download-button [track]="track" defaultMode="audio" tone="glass" size="sm" />
                                </div>

                                <button
                                  type="button"
                                  (click)="openTrackPicker(track)"
                                  [attr.aria-label]="'More options for ' + track.title"
                                  class="w-7 h-7 mx-auto rounded-full inline-flex items-center justify-center text-white/55 hover:text-white hover:bg-white/12 cursor-pointer apple-press"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <circle cx="5" cy="12" r="1.7" />
                                    <circle cx="12" cy="12" r="1.7" />
                                    <circle cx="19" cy="12" r="1.7" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>
                        }

                        <!-- Apple Music Album Metadata Footer -->
                        @if (detail.tracks.length > 0 || detail.album.releaseDate || detail.album.copyright) {
                          <div class="pt-6 text-[12.5px] text-white/55 space-y-0.5 leading-relaxed">
                            @if (detail.album.releaseDate) {
                              <p>{{ detail.album.releaseDate }}</p>
                            }
                            @if (detail.tracks.length > 0) {
                              <p class="tabular-nums">
                                {{ detail.tracks.length }} {{ detail.tracks.length === 1 ? 'song' : 'songs' }}@if (detail.totalDurationLabel) {, {{ detail.totalDurationLabel }}}
                              </p>
                            }
                            @if (detail.album.copyright) {
                              <p>{{ detail.album.copyright }}</p>
                            }
                          </div>
                        }
                      </section>
                      </div>

                      <!-- Album-Bound Music Videos Full-Bleed Horizontal Carousel -->
                      @if (detail.musicVideos.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between">
                            <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              Music Videos
                            </h2>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #albumMvRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                            @for (video of detail.musicVideos; track video.videoId) {
                              <article class="group w-[260px] sm:w-[300px] shrink-0 flex flex-col gap-2">
                                <div class="relative aspect-video rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                  <button
                                    type="button"
                                    (click)="playVideoTrack(video, detail.musicVideos)"
                                    class="block w-full h-full cursor-pointer"
                                  >
                                    <app-artwork-img
                                      [src]="video.thumbnail"
                                      [alt]="video.title"
                                      [fallbackColor]="video.palette.primary"
                                      [letterboxed]="isLetterboxedThumb(video)"
                                      class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                    />
                                  </button>
                                  <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

                                  <div
                                    class="absolute top-2.5 right-2.5 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
                                    [class.opacity-100]="downloads.hasDownloadedVideo(video) || !!downloads.getJobForTrack(video, 'video')"
                                  >
                                    <app-download-button [track]="video" defaultMode="video" tone="glass" size="sm" />
                                  </div>

                                  <button
                                    type="button"
                                    (click)="playVideoTrack(video, detail.musicVideos)"
                                    [attr.aria-label]="'Play video ' + video.title"
                                    class="absolute bottom-3 left-3 w-9 h-9 rounded-full bg-white/85 backdrop-blur-md text-[#111113] flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                  >
                                    <svg class="w-4 h-4 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="6 4 20 12 6 20 6 4" />
                                    </svg>
                                  </button>

                                  <button
                                    type="button"
                                    (click)="openTrackPicker(video)"
                                    [attr.aria-label]="'Options for ' + video.title"
                                    class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                  >
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <circle cx="5" cy="12" r="1.7" />
                                      <circle cx="12" cy="12" r="1.7" />
                                      <circle cx="19" cy="12" r="1.7" />
                                    </svg>
                                  </button>
                                </div>
                                <div class="min-w-0 px-0.5">
                                  <p class="text-[13.5px] font-medium truncate text-white leading-snug">
                                    {{ video.title }}
                                  </p>
                                  <p class="text-[12.5px] text-white/60 truncate">
                                    {{ video.artist }}
                                  </p>
                                </div>
                              </article>
                            }
                            </div>

                            @if (detail.musicVideos.length > 2) {
                              <button
                                type="button"
                                (click)="scrollCarousel(albumMvRail, -1)"
                                aria-label="Scroll music videos left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[34%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(albumMvRail, 1)"
                                aria-label="Scroll music videos right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[34%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- More by [Artist] Full-Bleed Horizontal Carousel -->
                      @if (detail.moreByArtist.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between">
                            <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              More by {{ detail.album.artist }}
                            </h2>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #moreArtistRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                            @for (rel of detail.moreByArtist; track rel.id) {
                              <button
                                type="button"
                                (click)="openAlbum(rel.title, rel.artist, rel.collectionId, rel)"
                                class="group w-[165px] sm:w-[190px] shrink-0 text-left flex flex-col gap-2 cursor-pointer"
                              >
                                <div class="relative aspect-square rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                  <app-artwork-img
                                    [src]="rel.cover"
                                    [alt]="rel.title"
                                    [fallbackColor]="rel.palette.primary"
                                    class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                  />
                                </div>
                                <div class="min-w-0 px-0.5">
                                  <div class="flex items-center gap-1 min-w-0">
                                    <p class="text-[13.5px] font-medium truncate text-white leading-snug">
                                      {{ rel.title }}
                                    </p>
                                    @if (rel.explicit) {
                                      <span
                                        class="inline-flex items-center justify-center w-[13px] h-[13px] rounded-[2px] bg-white/65 text-[#111113] text-[8.5px] font-extrabold leading-none shrink-0"
                                        title="Explicit"
                                      >
                                        E
                                      </span>
                                    }
                                  </div>
                                  <p class="text-[12.5px] text-white/60 truncate">
                                    {{ rel.year }}
                                  </p>
                                </div>
                              </button>
                            }
                            </div>

                            @if (detail.moreByArtist.length > 3) {
                              <button
                                type="button"
                                (click)="scrollCarousel(moreArtistRail, -1)"
                                aria-label="Scroll more releases left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(moreArtistRail, 1)"
                                aria-label="Scroll more releases right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[38%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }
                    </div>
                  } @else {
                    <div class="a7-stage-pad pt-10 pb-20 space-y-6">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/15 text-[13.5px] font-semibold text-white cursor-pointer"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>Back</span>
                      </button>
                      <p class="text-sm text-white/70">
                        Could not load this album right now. Please try again.
                      </p>
                    </div>
                  }
                </div>
              }

              <!-- ═══ APPLE MUSIC COVER-REACTIVE EXTERNAL YOUTUBE PLAYLIST SCREEN (Full-Bleed Seamless Glass) ═══ -->
              @case ('yt-playlist') {
                <div class="relative min-h-full page-enter text-white">
                  <div
                    class="pointer-events-none absolute inset-x-0 top-0 h-[760px] select-none transition-[background] duration-500"
                    aria-hidden="true"
                    [style.background]="artistHeroBackdrop()"
                  ></div>

                  @if (music.loadingPlaylist() && !music.playlistDetail()) {
                    <div class="relative z-10 a7-stage-pad pt-8 pb-16 space-y-8 animate-pulse">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full apple-liquid-pill text-[13.5px] font-semibold text-white cursor-pointer apple-press"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>Back</span>
                      </button>

                      <div class="flex flex-col sm:flex-row gap-7 items-center sm:items-end pt-4">
                        <div class="w-52 h-52 sm:w-64 sm:h-64 rounded-[14px] bg-white/15"></div>
                        <div class="flex-1 space-y-3 w-full">
                          <div class="h-8 w-64 rounded bg-white/15"></div>
                          <div class="h-5 w-40 rounded bg-white/12"></div>
                          <div class="h-10 w-44 rounded-full bg-white/15"></div>
                        </div>
                      </div>
                      <div class="space-y-2.5">
                        @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                          <div class="h-12 rounded-lg bg-white/[0.08]"></div>
                        }
                      </div>
                    </div>
                  } @else if (music.playlistDetail(); as pDetail) {
                    <section class="relative z-10 a7-stage-pad pt-6 sm:pt-8 pb-8 sm:pb-10">
                      <div class="w-full space-y-7">
                        <div class="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            (click)="goBackFromDetail()"
                            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] backdrop-blur-md border border-white/[0.18] text-[13.5px] font-semibold text-white transition-colors cursor-pointer apple-press"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m15 18-6-6 6-6" />
                            </svg>
                            <span>Back</span>
                          </button>

                          <div class="relative inline-flex items-center rounded-full bg-white/[0.12] backdrop-blur-md border border-white/[0.18] p-1 gap-0.5">
                            <button
                              type="button"
                              (click)="shareCollection(pDetail.playlist.title, pDetail.playlist.curator)"
                              [attr.aria-label]="'Share ' + pDetail.playlist.title"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer"
                            >
                              @if (copiedCollectionLink()) {
                                <svg class="w-4 h-4 text-emerald-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              } @else {
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                                  <polyline points="16 6 12 2 8 6" />
                                  <line x1="12" x2="12" y1="2" y2="15" />
                                </svg>
                              }
                            </button>
                            <button
                              type="button"
                              (click)="collectionMenuOpen.set(!collectionMenuOpen())"
                              aria-label="Playlist options"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="19" cy="12" r="1.7" />
                              </svg>
                            </button>

                            @if (collectionMenuOpen()) {
                              <div class="absolute right-0 top-12 w-52 rounded-[16px] bg-black/80 backdrop-blur-2xl border border-white/15 shadow-2xl py-1.5 text-left z-30">
                                <button
                                  type="button"
                                  (click)="queueCollectionTracks(pDetail.tracks); collectionMenuOpen.set(false)"
                                  [disabled]="pDetail.tracks.length === 0"
                                  class="w-full px-4 py-2 text-[13px] font-medium text-white/90 hover:bg-white/12 text-left disabled:opacity-40 cursor-pointer"
                                >
                                  Add Playlist to Queue
                                </button>
                              </div>
                            }
                          </div>
                        </div>

                        <div class="flex flex-col sm:flex-row items-center sm:items-end gap-7 sm:gap-9">
                          <div class="w-52 h-52 sm:w-64 sm:h-64 rounded-[14px] overflow-hidden shrink-0 shadow-[0_26px_60px_-12px_rgba(0,0,0,0.65)] bg-white/10 ring-1 ring-white/20">
                            @if (findMoodMixById(pDetail.playlist.id); as activeMix) {
                              <app-procedural-mix-cover
                                [title]="activeMix.title"
                                [kicker]="activeMix.kicker"
                                [colors]="activeMix.colors"
                                [seed]="activeMix.seed"
                                [motif]="activeMix.motif"
                              />
                            } @else {
                              <app-artwork-img
                                [src]="pDetail.playlist.cover"
                                [alt]="pDetail.playlist.title"
                                [fallbackColor]="pDetail.playlist.palette.primary"
                                [letterboxed]="isLetterboxedUrl(pDetail.playlist.cover, false)"
                                fallbackIcon="queue_music"
                                [eager]="true"
                                class="block w-full h-full"
                              />
                            }
                          </div>

                          <div class="flex-1 min-w-0 text-center sm:text-left space-y-1.5 pb-1">
                            <h1 class="font-display text-2xl sm:text-[32px] lg:text-[36px] font-bold tracking-[-0.03em] leading-[1.12] text-white">
                              {{ pDetail.playlist.title }}
                            </h1>

                            <p class="font-display text-[19px] sm:text-[22px] font-medium text-white/85">
                              {{ pDetail.playlist.curator }}
                            </p>

                            <p class="text-[12px] font-semibold uppercase tracking-[0.04em] text-white/60 tabular-nums">
                              Playlist &middot; {{ pDetail.tracks.length || pDetail.playlist.trackCount }} {{ (pDetail.tracks.length || pDetail.playlist.trackCount) === 1 ? 'Song' : 'Songs' }}@if (pDetail.totalDurationLabel) { &middot; {{ pDetail.totalDurationLabel }}}
                            </p>

                            @if (pDetail.description; as desc) {
                              <div class="pt-2 max-w-2xl mx-auto sm:mx-0">
                                <p
                                  class="text-[13px] leading-relaxed text-white/75"
                                  [class.line-clamp-2]="!albumNoteExpanded()"
                                >
                                  {{ desc }}
                                </p>
                                @if (desc.length > 110) {
                                  <button
                                    type="button"
                                    (click)="albumNoteExpanded.set(!albumNoteExpanded())"
                                    class="mt-0.5 text-[11px] font-bold uppercase tracking-wider text-white/90 hover:underline cursor-pointer"
                                  >
                                    {{ albumNoteExpanded() ? 'LESS' : 'MORE' }}
                                  </button>
                                }
                              </div>
                            }

                            <div class="pt-3.5 flex flex-wrap items-center justify-center sm:justify-start gap-3">
                              <button
                                type="button"
                                (click)="player.playCollection(pDetail.tracks, 0)"
                                [disabled]="pDetail.tracks.length === 0"
                                class="inline-flex items-center gap-2 px-7 py-2.5 rounded-full bg-white hover:bg-white/92 text-[#111113] text-[14px] font-semibold shadow-lg transition-transform hover:scale-[1.02] disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer apple-press"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <polygon points="6 4 20 12 6 20 6 4" />
                                </svg>
                                <span>Play</span>
                              </button>

                              <button
                                type="button"
                                (click)="player.playShuffled(pDetail.tracks)"
                                [disabled]="pDetail.tracks.length === 0"
                                class="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-white/[0.15] hover:bg-white/[0.24] backdrop-blur-md border border-white/[0.16] text-white text-[14px] font-semibold transition-colors disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer apple-press"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                                  <path d="m18 2 4 4-4 4" />
                                  <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                                  <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                                  <path d="m18 14 4 4-4 4" />
                                </svg>
                                <span>Shuffle</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </section>

                    <div class="relative z-10 pt-2 pb-20 space-y-11">
                      <div class="a7-stage-pad">
                      <section class="border-t border-white/[0.12]">
                        @if (music.loadingPlaylist() && pDetail.tracks.length === 0) {
                          <div class="py-3 space-y-2">
                            @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                              <div class="h-12 rounded-[10px] a7-shimmer"></div>
                            }
                          </div>
                        } @else if (pDetail.tracks.length === 0) {
                          <p class="py-8 text-[14px] text-white/65">
                            No playable tracks found inside this playlist right now.
                          </p>
                        } @else {
                          <div class="divide-y divide-white/[0.08]">
                            @for (track of pDetail.tracks; track track.videoId; let i = $index) {
                              <div
                                class="group grid grid-cols-[32px_40px_1fr_56px_32px_36px] items-center gap-2.5 px-2.5 py-2.5 rounded-[10px] hover:bg-white/[0.07] transition-colors"
                                [class.bg-white/[0.09]]="isActiveTrack(track.videoId)"
                              >
                                <button
                                  type="button"
                                  (click)="player.playTrack(track, pDetail.tracks)"
                                  class="w-7 h-7 mx-auto flex items-center justify-center text-[13px] tabular-nums text-white/55 cursor-pointer"
                                >
                                  @if (isActiveTrack(track.videoId)) {
                                    <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      @if (player.isPlaying()) {
                                        <rect x="6" y="5" width="4" height="14" rx="1" />
                                        <rect x="14" y="5" width="4" height="14" rx="1" />
                                      } @else {
                                        <polygon points="7 4 19 12 7 20 7 4" />
                                      }
                                    </svg>
                                  } @else {
                                    <span class="group-hover:hidden">{{ i + 1 }}</span>
                                    <svg class="hidden group-hover:block w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="6 4 20 12 6 20 6 4" />
                                    </svg>
                                  }
                                </button>

                                <button
                                  type="button"
                                  (click)="player.playTrack(track, pDetail.tracks)"
                                  class="w-10 h-10 rounded-[6px] overflow-hidden bg-white/10 shrink-0 cursor-pointer"
                                >
                                  <app-artwork-img
                                    [src]="track.thumbnail"
                                    [alt]="track.title"
                                    [fallbackColor]="track.palette.primary"
                                    [letterboxed]="isLetterboxedThumb(track)"
                                    class="block w-full h-full"
                                  />
                                </button>

                                <button
                                  type="button"
                                  (click)="player.playTrack(track, pDetail.tracks)"
                                  class="min-w-0 text-left cursor-pointer"
                                >
                                  <p
                                    class="text-[14px] font-medium truncate leading-snug"
                                    [class.text-white]="!isActiveTrack(track.videoId)"
                                    [class.font-semibold]="isActiveTrack(track.videoId)"
                                    [class.text-[#ff647c]]="isActiveTrack(track.videoId)"
                                  >
                                    {{ track.title }}
                                  </p>
                                  <p class="text-[12px] text-white/60 truncate leading-snug">
                                    {{ track.artist }}
                                  </p>
                                </button>

                                <span class="text-right text-[12.5px] tabular-nums text-white/55">
                                  {{ track.durationLabel }}
                                </span>

                                <div class="flex justify-center">
                                  <app-download-button [track]="track" defaultMode="audio" tone="glass" size="sm" />
                                </div>

                                <button
                                  type="button"
                                  (click)="openTrackPicker(track)"
                                  [attr.aria-label]="'More options for ' + track.title"
                                  class="w-7 h-7 mx-auto rounded-full inline-flex items-center justify-center text-white/55 hover:text-white hover:bg-white/12 cursor-pointer apple-press"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <circle cx="5" cy="12" r="1.7" />
                                    <circle cx="12" cy="12" r="1.7" />
                                    <circle cx="19" cy="12" r="1.7" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>

                          <div class="pt-6 text-[12.5px] text-white/55 space-y-0.5 tabular-nums">
                            <p>Curated by {{ pDetail.playlist.curator }}</p>
                            <p>
                              {{ pDetail.tracks.length }} {{ pDetail.tracks.length === 1 ? 'song' : 'songs' }}@if (pDetail.totalDurationLabel) {, {{ pDetail.totalDurationLabel }}}
                            </p>
                          </div>
                        }
                      </section>
                      </div>

                      @if (pDetail.musicVideos.length > 0) {
                        <section class="space-y-4">
                          <div class="a7-stage-pad flex items-center justify-between">
                            <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              Music Videos
                            </h2>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #playlistMvRail
                              class="a7-bleed-carousel gap-5 no-scrollbar pb-1"
                            >
                            @for (video of pDetail.musicVideos; track video.videoId) {
                              <article class="group w-[260px] sm:w-[300px] shrink-0 flex flex-col gap-2">
                                <div class="relative aspect-video rounded-[12px] overflow-hidden bg-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.4)] ring-1 ring-white/12">
                                  <button
                                    type="button"
                                    (click)="playVideoTrack(video, pDetail.musicVideos)"
                                    class="block w-full h-full cursor-pointer"
                                  >
                                    <app-artwork-img
                                      [src]="video.thumbnail"
                                      [alt]="video.title"
                                      [fallbackColor]="video.palette.primary"
                                      [letterboxed]="isLetterboxedThumb(video)"
                                      class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                    />
                                  </button>
                                  <div
                                    class="absolute top-2.5 right-2.5 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
                                    [class.opacity-100]="downloads.hasDownloadedVideo(video) || !!downloads.getJobForTrack(video, 'video')"
                                  >
                                    <app-download-button [track]="video" defaultMode="video" tone="glass" size="sm" />
                                  </div>
                                  <button
                                    type="button"
                                    (click)="openTrackPicker(video)"
                                    [attr.aria-label]="'Options for ' + video.title"
                                    class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                                  >
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <circle cx="5" cy="12" r="1.7" />
                                      <circle cx="12" cy="12" r="1.7" />
                                      <circle cx="19" cy="12" r="1.7" />
                                    </svg>
                                  </button>
                                </div>
                                <div class="min-w-0 px-0.5">
                                  <p class="text-[13.5px] font-medium truncate text-white leading-snug">
                                    {{ video.title }}
                                  </p>
                                  <p class="text-[12.5px] text-white/60 truncate">
                                    {{ video.artist }}
                                  </p>
                                </div>
                              </article>
                            }
                            </div>

                            @if (pDetail.musicVideos.length > 2) {
                              <button
                                type="button"
                                (click)="scrollCarousel(playlistMvRail, -1)"
                                aria-label="Scroll music videos left"
                                class="hidden sm:flex absolute left-2 lg:left-[256px] top-[34%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(playlistMvRail, 1)"
                                aria-label="Scroll music videos right"
                                class="hidden sm:flex absolute right-2 lg:right-3 top-[34%] -translate-y-1/2 z-20 w-9 h-12 rounded-full apple-carousel-chevron apple-carousel-chevron-dark items-center justify-center opacity-0 group-hover/rail:opacity-100 transition-all hover:scale-105 cursor-pointer"
                              >
                                <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }
                    </div>
                  } @else {
                    <div class="a7-stage-pad pt-10 pb-20 space-y-6">
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/15 text-[13.5px] font-semibold text-white cursor-pointer"
                      >
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="m15 18-6-6 6-6" />
                        </svg>
                        <span>Back</span>
                      </button>
                      <p class="text-sm text-white/70">
                        Could not load this playlist right now. Please try again.
                      </p>
                    </div>
                  }
                </div>
              }

              <!-- ═══ RECENTLY PLAYED ═══ -->
              @case ('recent') {
                <div class="a7-stage-pad space-y-6 page-enter">
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3 flex items-end justify-between">
                    <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Recently Played</h1>
                    @if (player.recentlyPlayed().length > 0) {
                      <button
                        type="button"
                        (click)="player.playCollection(player.recentlyPlayed())"
                        class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                      >
                        Play All
                      </button>
                    }
                  </div>

                  @if (player.recentlyPlayed().length === 0) {
                    <p class="text-sm text-[#6e6e73] dark:text-[#98989f] py-10">
                      Tracks you play will appear here automatically.
                    </p>
                  } @else {
                    <div class="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                      @for (track of player.recentlyPlayed(); track track.videoId) {
                        <div class="group py-2.5 flex items-center gap-3">
                          <button
                            type="button"
                            (click)="player.playTrack(track, player.recentlyPlayed())"
                            class="w-11 h-11 rounded-[7px] overflow-hidden shrink-0 cursor-pointer"
                          >
                            <img [src]="track.thumbnail" [alt]="track.title" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" [class.scale-[1.35]]="isLetterboxedThumb(track)" />
                          </button>
                          <button
                            type="button"
                            (click)="player.playTrack(track, player.recentlyPlayed())"
                            class="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <p class="text-[14px] font-medium truncate" [class.text-[#FA243C]]="isActiveTrack(track.videoId)">
                              {{ track.title }}
                            </p>
                            <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ track.artist }}</p>
                          </button>
                          <span class="text-xs tabular-nums text-[#86868b] mr-1">{{ track.durationLabel }}</span>
                          <app-download-button [track]="track" defaultMode="audio" size="sm" />
                          <button
                            type="button"
                            (click)="openTrackPicker(track)"
                            aria-label="More options"
                            class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#6e6e73] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <circle cx="5" cy="12" r="1.7" />
                              <circle cx="12" cy="12" r="1.7" />
                              <circle cx="19" cy="12" r="1.7" />
                            </svg>
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>
              }

              <!-- ═══ LIKED SONGS ═══ -->
              @case ('liked') {
                <div class="a7-stage-pad space-y-6 page-enter">
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3 flex items-end justify-between">
                    <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Liked Songs</h1>
                    @if (player.likedTracks().length > 0) {
                      <button
                        type="button"
                        (click)="player.playCollection(player.likedTracks())"
                        class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                      >
                        Play All
                      </button>
                    }
                  </div>

                  @if (player.likedTracks().length === 0) {
                    <p class="text-sm text-[#6e6e73] dark:text-[#98989f] py-10">
                      Tap the menu on any song to save it to your Liked Songs.
                    </p>
                  } @else {
                    <div class="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                      @for (track of player.likedTracks(); track track.videoId) {
                        <div class="group py-2.5 flex items-center gap-3">
                          <button
                            type="button"
                            (click)="player.playTrack(track, player.likedTracks())"
                            class="w-11 h-11 rounded-[7px] overflow-hidden shrink-0 cursor-pointer"
                          >
                            <img [src]="track.thumbnail" [alt]="track.title" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" [class.scale-[1.35]]="isLetterboxedThumb(track)" />
                          </button>
                          <button
                            type="button"
                            (click)="player.playTrack(track, player.likedTracks())"
                            class="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <p class="text-[14px] font-medium truncate" [class.text-[#FA243C]]="isActiveTrack(track.videoId)">
                              {{ track.title }}
                            </p>
                            <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ track.artist }}</p>
                          </button>
                          <span class="text-xs tabular-nums text-[#86868b] mr-1">{{ track.durationLabel }}</span>
                          <app-download-button [track]="track" defaultMode="audio" size="sm" />
                          <button
                            type="button"
                            (click)="player.toggleLike(track)"
                            aria-label="Remove from Liked Songs"
                            class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#FA243C] dark:text-[#FF375F] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                            </svg>
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>
              }

              <!-- ═══ FAVORITE ARTISTS VIEW (Synced with iPhone & Android) ═══ -->
              @case ('artists') {
                <div class="a7-stage-pad space-y-6 page-enter">
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3 flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Artists</h1>
                      <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] mt-0.5">
                        @if (cloud.isSignedIn()) {
                          {{ cloud.favoriteArtists().length }} favorite artists · Synced with iPhone &amp; Android
                        } @else {
                          Sign in with Google to sync your favorite artists across devices
                        }
                      </p>
                    </div>
                    @if (!cloud.isSignedIn()) {
                      <button
                        type="button"
                        (click)="signInWithGoogle()"
                        class="px-4 py-1.5 rounded-full bg-[#FA243C] text-white text-xs font-semibold cursor-pointer"
                      >
                        Sign In with Google
                      </button>
                    }
                  </div>

                  @if (cloud.favoriteArtists().length === 0) {
                    <div class="py-12 text-center space-y-3">
                      <p class="text-sm text-[#6e6e73] dark:text-[#98989f]">
                        @if (cloud.isSignedIn()) {
                          No favorite artists yet. Star any artist in A7 Music on iPhone, Android, or Web to see them here.
                        } @else {
                          Your favorite artists from A7 Music mobile will appear here automatically once you sign in.
                        }
                      </p>
                      <button
                        type="button"
                        (click)="selectTab('search')"
                        class="px-4 py-2 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-xs font-semibold cursor-pointer"
                      >
                        Explore Artists
                      </button>
                    </div>
                  } @else {
                    <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-5">
                      @for (artist of cloud.favoriteArtists(); track artist.id) {
                        <div class="group flex flex-col items-center text-center gap-2.5 p-3 rounded-2xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors">
                          <button
                            type="button"
                            (click)="openArtist(artist.name, artist.channelId)"
                            class="w-full flex flex-col items-center gap-2.5 cursor-pointer focus-visible:outline-none"
                          >
                            <div class="w-28 h-28 sm:w-32 sm:h-32 rounded-full overflow-hidden shadow-md ring-1 ring-black/[0.06] dark:ring-white/[0.1] transition-transform duration-300 group-hover:scale-[1.03]">
                              <app-artwork-img
                                [src]="artist.avatar"
                                [alt]="artist.name"
                                fallbackIcon="person"
                                containerClass="w-full h-full rounded-full"
                              />
                            </div>
                            <p class="text-[14px] font-semibold truncate w-full text-[#1d1d1f] dark:text-[#f5f5f7]">
                              {{ artist.name }}
                            </p>
                          </button>
                          <button
                            type="button"
                            (click)="removeSyncedFavoriteArtist(artist)"
                            class="text-[11px] font-medium text-[#86868b] hover:text-[#FA243C] transition-colors cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>
              }

              <!-- ═══ LOCAL PC DOWNLOADS VIEW (100% Local Disk Storage — Music & Video — Zero Cloud DB) ═══ -->
              @case ('downloads') {
                <div class="a7-stage-pad space-y-6 page-enter">
                  <!-- Header & Compact Top Controls Bar -->
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Downloads</h1>
                      @if (downloads.downloadCount() > 0) {
                        <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] mt-0.5 tabular-nums">
                          {{ downloads.audioCount() }} music
                          &middot;
                          {{ downloads.videoCount() }} {{ downloads.videoCount() === 1 ? 'video' : 'videos' }}
                          &middot;
                          {{ downloads.totalSizeLabel() }}
                        </p>
                      }
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                      <!-- Compact PC Folder Status Button (replaces giant folder card) -->
                      <button
                        type="button"
                        (click)="downloads.folderPermission() === 'prompt' ? downloads.requestFolderPermission() : downloads.chooseDownloadFolder()"
                        [title]="downloads.folderPermission() === 'granted' ? 'Connected to PC Folder: ' + (downloads.folderName() || '') + ' (click to switch)' : downloads.folderPermission() === 'prompt' ? 'Reconnect PC Folder: ' + (downloads.folderName() || '') : 'Link a PC download folder (currently using Browser Offline Library)'"
                        class="h-9 px-3.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.14] border border-black/[0.06] dark:border-white/[0.08] text-[#111114] dark:text-white text-[12.5px] font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span
                          class="w-2 h-2 rounded-full shrink-0"
                          [class.bg-emerald-500]="downloads.folderPermission() === 'granted'"
                          [class.bg-amber-500]="downloads.folderPermission() === 'prompt'"
                          [class.bg-[#8e8e93]]="downloads.folderPermission() === 'none'"
                          aria-hidden="true"
                        ></span>
                        <svg class="w-3.5 h-3.5 opacity-75 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
                        </svg>
                        <span class="max-w-[140px] truncate">
                          @if (downloads.folderPermission() === 'granted' && downloads.folderName()) {
                            {{ downloads.folderName() }}
                          } @else if (downloads.folderPermission() === 'prompt' && downloads.folderName()) {
                            Reconnect {{ downloads.folderName() }}
                          } @else {
                            PC Folder
                          }
                        </span>
                      </button>

                      @if (downloads.audioCount() > 0) {
                        <button
                          type="button"
                          (click)="playAllDownloads(false)"
                          class="h-9 px-4 rounded-full bg-[#111114] hover:bg-[#27272a] dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-[#111114] text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer apple-press whitespace-nowrap"
                        >
                          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <polygon points="6 4 20 12 6 20 6 4" />
                          </svg>
                          <span>Play Music</span>
                        </button>
                        <button
                          type="button"
                          (click)="playAllDownloads(true)"
                          class="h-9 px-4 rounded-full bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] text-[#111114] dark:text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer apple-press whitespace-nowrap"
                        >
                          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                            <path d="m18 2 4 4-4 4" />
                            <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                            <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                            <path d="m18 14 4 4-4 4" />
                          </svg>
                          <span>Shuffle</span>
                        </button>
                      }
                    </div>
                  </div>

                  <!-- Clean Obsidian Glass Preferences Strip -->
                  <div class="rounded-[20px] p-3.5 bg-black/[0.03] dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] space-y-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2.5">
                      <!-- Default Mode Selector -->
                      <div class="inline-flex items-center p-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[12px] font-semibold">
                        @for (modeOpt of downloadModeOptions; track modeOpt.id) {
                          <button
                            type="button"
                            (click)="downloads.setPreferredMode(modeOpt.id)"
                            class="px-3.5 py-1 rounded-full transition-all cursor-pointer whitespace-nowrap"
                            [class.bg-[#111114]]="downloads.preferredMode() === modeOpt.id"
                            [class.dark:bg-white]="downloads.preferredMode() === modeOpt.id"
                            [class.text-white]="downloads.preferredMode() === modeOpt.id"
                            [class.dark:text-[#111114]]="downloads.preferredMode() === modeOpt.id"
                            [class.text-[#6e6e73]]="downloads.preferredMode() !== modeOpt.id"
                            [class.dark:text-white/65]="downloads.preferredMode() !== modeOpt.id"
                          >
                            {{ modeOpt.label }}
                          </button>
                        }
                      </div>

                      <!-- One-Click Download Toggle -->
                      <button
                        type="button"
                        role="switch"
                        [attr.aria-checked]="downloads.directDownload()"
                        (click)="downloads.setDirectDownload(!downloads.directDownload())"
                        class="inline-flex items-center gap-2.5 px-3 py-1.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                      >
                        <span class="text-[12px] font-semibold text-[#111114] dark:text-white">
                          One-Click Download
                        </span>
                        <span
                          class="relative inline-flex w-9 h-5 rounded-full transition-colors duration-200 shrink-0"
                          [class.bg-[#111114]]="downloads.directDownload()"
                          [class.dark:bg-white]="downloads.directDownload()"
                          [class.bg-black/20]="!downloads.directDownload()"
                          [class.dark:bg-white/25]="!downloads.directDownload()"
                        >
                          <span
                            class="inline-block w-4 h-4 rounded-full bg-white shadow-sm transform transition-transform duration-200 mt-0.5 ml-0.5"
                            [class.dark:bg-[#111114]]="downloads.directDownload()"
                            [class.translate-x-4]="downloads.directDownload()"
                          ></span>
                        </span>
                      </button>
                    </div>

                    <!-- Preferred Video Quality Selector Row -->
                    <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
                      <span class="text-[11.5px] font-medium text-[#6e6e73] dark:text-[#98989f] mr-1">
                        Video Quality
                      </span>
                      @for (qOpt of downloadVideoQualityOptions; track qOpt.id) {
                        <button
                          type="button"
                          (click)="downloads.setPreferredVideoQuality(qOpt.id)"
                          class="px-2.5 py-1 rounded-lg text-[11.5px] font-semibold transition-all cursor-pointer tabular-nums"
                          [class.bg-[#111114]]="downloads.preferredVideoQuality() === qOpt.id"
                          [class.dark:bg-white]="downloads.preferredVideoQuality() === qOpt.id"
                          [class.text-white]="downloads.preferredVideoQuality() === qOpt.id"
                          [class.dark:text-[#111114]]="downloads.preferredVideoQuality() === qOpt.id"
                          [class.bg-black/[0.05]]="downloads.preferredVideoQuality() !== qOpt.id"
                          [class.dark:bg-white/[0.08]]="downloads.preferredVideoQuality() !== qOpt.id"
                          [class.text-[#515154]]="downloads.preferredVideoQuality() !== qOpt.id"
                          [class.dark:text-white/70]="downloads.preferredVideoQuality() !== qOpt.id"
                        >
                          {{ qOpt.label }}
                        </button>
                      }
                    </div>
                  </div>

                  <!-- Universal Smart Link & Collection Downloader Bar -->
                  <app-smart-link-bar (downloadCompleted)="onSmartDownloadCompleted($event)" />

                  <!-- Active Downloads Live Progress Queue (Supports Resumable Video + Music Speed/ETA) -->
                  @if (downloads.activeJobsList().length > 0) {
                    <section class="space-y-2.5">
                      <h2 class="font-display text-[16px] font-bold text-[#1d1d1f] dark:text-white">
                        Downloading Now ({{ downloads.activeJobsList().length }})
                      </h2>
                      <div class="space-y-2">
                        @for (job of downloads.activeJobsList(); track job.jobId) {
                          <div class="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] flex items-center gap-3.5">
                            <div class="w-11 h-11 rounded-[8px] overflow-hidden shrink-0 bg-black/10">
                              <img [src]="job.thumbnail" [alt]="job.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
                            </div>
                            <div class="flex-1 min-w-0 space-y-1.5">
                              <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2 min-w-0">
                                  <p class="text-[13.5px] font-semibold truncate text-[#111114] dark:text-white">
                                    {{ job.title }}
                                    <span class="font-normal text-[#6e6e73] dark:text-[#98989f]">&mdash; {{ job.artist }}</span>
                                  </p>
                                  @if (job.qualityLabel) {
                                    <span class="hidden md:inline text-[11px] font-medium text-[#86868b] shrink-0">
                                      &middot; {{ job.qualityLabel }}
                                    </span>
                                  }
                                </div>

                                <span
                                  class="text-[12px] font-semibold tabular-nums shrink-0"
                                  [class.text-amber-600]="job.status === 'reconnecting'"
                                  [class.dark:text-amber-300]="job.status === 'reconnecting'"
                                  [class.text-[#111114]]="job.status !== 'reconnecting'"
                                  [class.dark:text-white]="job.status !== 'reconnecting'"
                                >
                                  @if (job.status === 'probing') {
                                    Extracting master...
                                  } @else if (job.status === 'reconnecting') {
                                    Reconnecting &amp; resuming ({{ job.retryCount || 1 }}/8)...
                                  } @else {
                                    {{ formatDownloadPercent(job.progress) }}%
                                    @if (job.totalBytes > 0) {
                                      &middot; {{ downloads.formatBytes(job.writtenBytes) }} / {{ downloads.formatBytes(job.totalBytes) }}
                                    } @else if (job.writtenBytes > 0) {
                                      &middot; {{ downloads.formatBytes(job.writtenBytes) }}
                                    }
                                    @if (job.speedLabel) {
                                      &middot; {{ job.speedLabel }}
                                    }
                                    @if (job.etaLabel) {
                                      &middot; {{ job.etaLabel }}
                                    }
                                  }
                                </span>
                              </div>
                              <div class="h-1.5 w-full rounded-full bg-black/[0.08] dark:bg-white/[0.12] overflow-hidden">
                                <div
                                  class="h-full rounded-full transition-[width] duration-150"
                                  [class.bg-amber-500]="job.status === 'reconnecting'"
                                  [class.bg-[#111114]]="job.status !== 'reconnecting'"
                                  [class.dark:bg-white]="job.status !== 'reconnecting'"
                                  [style.width.%]="job.progress * 100"
                                ></div>
                              </div>
                            </div>
                            <button
                              type="button"
                              (click)="downloads.cancelDownload({id: job.trackKey, videoId: job.trackKey}, job.jobId)"
                              class="px-3 py-1 rounded-full bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.12] dark:hover:bg-white/[0.16] text-[12px] font-semibold text-[#111114] dark:text-white cursor-pointer shrink-0 transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        }
                      </div>
                    </section>
                  }

                  <!-- Clean Separation Filter Tabs (App Music / Imported / Videos) + Search -->
                  @if (downloads.downloadCount() > 0) {
                    <div class="flex flex-wrap items-center justify-between gap-3">
                      <div class="inline-flex items-center p-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[12.5px] font-semibold">
                        <button
                          type="button"
                          (click)="downloadMediaFilter.set('app_music')"
                          class="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
                          [class.bg-white]="downloadMediaFilter() === 'app_music'"
                          [class.dark:bg-white/20]="downloadMediaFilter() === 'app_music'"
                          [class.text-[#1d1d1f]]="downloadMediaFilter() === 'app_music'"
                          [class.dark:text-white]="downloadMediaFilter() === 'app_music'"
                          [class.shadow-xs]="downloadMediaFilter() === 'app_music'"
                          [class.text-[#6e6e73]]="downloadMediaFilter() !== 'app_music'"
                          [class.dark:text-white/60]="downloadMediaFilter() !== 'app_music'"
                        >
                          App Music ({{ downloads.appMusicCount() }})
                        </button>
                        <button
                          type="button"
                          (click)="downloadMediaFilter.set('imported')"
                          class="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
                          [class.bg-white]="downloadMediaFilter() === 'imported'"
                          [class.dark:bg-white/20]="downloadMediaFilter() === 'imported'"
                          [class.text-[#1d1d1f]]="downloadMediaFilter() === 'imported'"
                          [class.dark:text-white]="downloadMediaFilter() === 'imported'"
                          [class.shadow-xs]="downloadMediaFilter() === 'imported'"
                          [class.text-[#6e6e73]]="downloadMediaFilter() !== 'imported'"
                          [class.dark:text-white/60]="downloadMediaFilter() !== 'imported'"
                        >
                          Imported ({{ downloads.importedCount() }})
                        </button>
                        <button
                          type="button"
                          (click)="downloadMediaFilter.set('video')"
                          class="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
                          [class.bg-white]="downloadMediaFilter() === 'video'"
                          [class.dark:bg-white/20]="downloadMediaFilter() === 'video'"
                          [class.text-[#1d1d1f]]="downloadMediaFilter() === 'video'"
                          [class.dark:text-white]="downloadMediaFilter() === 'video'"
                          [class.shadow-xs]="downloadMediaFilter() === 'video'"
                          [class.text-[#6e6e73]]="downloadMediaFilter() !== 'video'"
                          [class.dark:text-white/60]="downloadMediaFilter() !== 'video'"
                        >
                          Videos ({{ downloads.videoCount() }})
                        </button>
                      </div>

                      @if (downloads.downloadCount() > 3) {
                        <div class="relative w-full sm:w-64">
                          <svg class="w-4 h-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <circle cx="11" cy="11" r="8" />
                            <path d="m21 21-4.3-4.3" />
                          </svg>
                          <input
                            type="search"
                            [value]="downloadFilterQuery()"
                            (input)="onDownloadFilterInput($event)"
                            placeholder="Filter saved files..."
                            class="w-full h-9 pl-10 pr-4 rounded-full bg-black/[0.045] dark:bg-white/[0.07] text-[13.5px] text-[#111114] dark:text-white placeholder:text-[#86868b] focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/25"
                          />
                        </div>
                      }
                    </div>
                  }

                  <!-- Downloaded Music & Videos List -->
                  @if (filteredDownloads().length === 0) {
                    <div class="py-12 text-center space-y-3">
                      <p class="text-[14px] text-[#6e6e73] dark:text-[#98989f]">
                        @if (downloads.downloadCount() > 0 && downloadFilterQuery().trim()) {
                          No downloaded files match "{{ downloadFilterQuery() }}".
                        } @else if (downloads.downloadCount() > 0) {
                          No {{ downloadMediaFilter() === 'video' ? 'videos' : downloadMediaFilter() === 'imported' ? 'imported links' : 'app music files' }} saved in this section yet.
                        } @else {
                          No music or videos downloaded yet. Paste any smart link above or click the download icon on any song or video.
                        }
                      </p>
                      @if (downloads.downloadCount() === 0) {
                        <button
                          type="button"
                          (click)="selectTab('new')"
                          class="px-4 py-2 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-xs font-semibold cursor-pointer"
                        >
                          Browse New Music
                        </button>
                      }
                    </div>
                  } @else {
                    <div class="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                      @for (item of filteredDownloads(); track item.id + '|' + item.fileName) {
                        <div class="group py-2.5 px-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/[0.04] flex items-center gap-3.5 transition-colors">
                          <button
                            type="button"
                            (click)="playDownloadedItem(item)"
                            class="relative shrink-0 overflow-hidden bg-black/5 dark:bg-white/10 ring-1 ring-black/[0.05] dark:ring-white/[0.08] cursor-pointer"
                            [class.w-16]="item.mediaKind === 'video'"
                            [class.h-10]="item.mediaKind === 'video'"
                            [class.rounded-[8px]]="item.mediaKind === 'video'"
                            [class.w-11]="item.mediaKind !== 'video'"
                            [class.h-11]="item.mediaKind !== 'video'"
                            [class.rounded-[7px]]="item.mediaKind !== 'video'"
                          >
                            <img
                              [src]="item.thumbnail"
                              [alt]="item.title"
                              loading="lazy"
                              decoding="async"
                              referrerpolicy="no-referrer"
                              class="w-full h-full object-cover"
                            />
                            <div
                              class="absolute inset-0 bg-black/45 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                              [class.opacity-100]="item.mediaKind !== 'video' && isActiveTrack(item.id)"
                            >
                              <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                @if (item.mediaKind !== 'video' && isActiveTrack(item.id) && player.isPlaying()) {
                                  <rect x="6" y="5" width="4" height="14" rx="1" />
                                  <rect x="14" y="5" width="4" height="14" rx="1" />
                                } @else {
                                  <polygon points="7 4 19 12 7 20 7 4" />
                                }
                              </svg>
                            </div>
                          </button>

                          <div class="flex-1 min-w-0">
                            <button
                              type="button"
                              (click)="playDownloadedItem(item)"
                              class="flex items-center gap-1.5 max-w-full text-left cursor-pointer"
                            >
                              <span
                                class="text-[14px] font-medium truncate"
                                [class.font-semibold]="item.mediaKind !== 'video' && isActiveTrack(item.id)"
                                [class.text-[#111114]]="true"
                                [class.dark:text-white]="true"
                              >
                                {{ item.title }}
                              </span>
                              @if (item.explicit) {
                                <span class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] text-[8.5px] font-bold shrink-0 bg-black/[0.12] dark:bg-white/[0.18] text-[#515154] dark:text-white/80">E</span>
                              }
                            </button>
                            <button
                              type="button"
                              (click)="openArtist(item.artist, item.channelId)"
                              class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#111114] dark:hover:text-white hover:underline truncate cursor-pointer"
                            >
                              {{ item.artist }}@if (hasNavigableAlbum(item.album)) { &middot; {{ item.album }} }
                            </button>
                          </div>

                          <span
                            class="hidden sm:inline text-[11.5px] font-medium text-[#6e6e73] dark:text-[#98989f] shrink-0 tabular-nums"
                            [title]="item.fileName"
                          >
                            {{ item.mediaKind === 'video' ? 'Video' : 'Audio' }} &middot; {{ item.bitrateLabel }}
                          </span>

                          <span class="text-[12px] tabular-nums text-[#86868b] shrink-0">
                            {{ item.fileSizeLabel }}
                          </span>

                          <button
                            type="button"
                            (click)="openCompanionDownloadOptions(item)"
                            [attr.title]="item.mediaKind === 'video' ? 'Also download Music or another resolution' : 'Also download Video version'"
                            class="hidden md:inline-flex items-center px-2.5 h-7 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.14] text-[11px] font-semibold text-[#515154] dark:text-white/80 cursor-pointer shrink-0 transition-colors"
                          >
                            {{ item.mediaKind === 'video' ? '+ Music' : '+ Video' }}
                          </button>

                          <button
                            type="button"
                            (click)="downloads.removeDownload(item)"
                            [attr.aria-label]="'Remove ' + item.title + ' from PC'"
                            title="Remove saved file"
                            class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#86868b] hover:text-[#111114] dark:hover:text-white hover:bg-black/[0.07] dark:hover:bg-white/[0.12] cursor-pointer shrink-0 transition-colors"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="M3 6h18" />
                              <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                              <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                            </svg>
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>
              }

              <!-- ═══ USER PLAYLIST VIEW ═══ -->
              @case ('playlist') {
                @if (activePlaylist(); as pl) {
                  <div class="a7-stage-pad space-y-6 page-enter">
                    <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3 flex flex-wrap items-end justify-between gap-3">
                      <div>
                        <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">{{ pl.name }}</h1>
                        <p class="text-[13px] text-[#6e6e73] dark:text-[#98989f] mt-0.5">
                          {{ pl.tracks.length }} tracks
                        </p>
                      </div>
                      <div class="flex items-center gap-3">
                        @if (pl.tracks.length > 0) {
                          <button
                            type="button"
                            (click)="player.playCollection(pl.tracks)"
                            class="px-4 py-1.5 rounded-full bg-[#FA243C] text-white text-xs font-semibold cursor-pointer"
                          >
                            Play
                          </button>
                        }
                        <button
                          type="button"
                          (click)="removePlaylist(pl.id)"
                          class="text-xs font-medium text-[#6e6e73] hover:text-[#FA243C] cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>

                    @if (pl.tracks.length === 0) {
                      <p class="text-sm text-[#6e6e73] dark:text-[#98989f] py-10">
                        This playlist is empty. Click &bull;&bull;&bull; on any song to add it here.
                      </p>
                    } @else {
                      <div class="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                        @for (track of pl.tracks; track track.videoId) {
                          <div class="py-2.5 flex items-center gap-3">
                            <button
                              type="button"
                              (click)="player.playTrack(track, pl.tracks)"
                              class="w-11 h-11 rounded-[7px] overflow-hidden shrink-0 cursor-pointer"
                            >
                              <img [src]="track.thumbnail" [alt]="track.title" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" [class.scale-[1.35]]="isLetterboxedThumb(track)" />
                            </button>
                            <button
                              type="button"
                              (click)="player.playTrack(track, pl.tracks)"
                              class="flex-1 min-w-0 text-left cursor-pointer"
                            >
                              <p class="text-[14px] font-medium truncate" [class.text-[#FA243C]]="isActiveTrack(track.videoId)">
                                {{ track.title }}
                              </p>
                              <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ track.artist }}</p>
                            </button>
                            <span class="text-xs tabular-nums text-[#86868b] mr-1">{{ track.durationLabel }}</span>
                            <app-download-button [track]="track" defaultMode="audio" size="sm" />
                            <button
                              type="button"
                              (click)="player.removeTrackFromPlaylist(pl.id, track.videoId)"
                              aria-label="Remove track"
                              class="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#86868b] hover:text-[#FA243C] cursor-pointer"
                            >
                              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M18 6 6 18" />
                                <path d="m6 6 12 12" />
                              </svg>
                            </button>
                          </div>
                        }
                      </div>
                    }
                  </div>
                }
              }
            }
          </div>
        </main>

        <!-- Subtle Playback Recovery, PiP & Local Download Status Notice Pill -->
        @if (player.playbackNotice() || downloads.statusMessage() || (!player.stageOpen() ? pip.pipNotice() : null); as notice) {
          <div class="pointer-events-none absolute bottom-[92px] inset-x-0 lg:left-[244px] z-30 px-4 flex justify-center">
            <div class="px-4 py-1.5 rounded-full text-[12.5px] font-medium bg-[#1d1d1f]/88 dark:bg-white/92 text-white dark:text-[#1d1d1f] backdrop-blur-md shadow-md">
              {{ notice }}
            </div>
          </div>
        }

        <!-- ─── FLOATING APPLE iOS 26 LIQUID GLASS BOTTOM MINI-PLAYER BAR ─── -->
        <!-- Automatically hidden while the Floating Mini-Video Window is active to eliminate duplicate controls -->
        <div
          class="pointer-events-none absolute bottom-4 sm:bottom-5 inset-x-0 lg:left-[244px] z-30 px-3 sm:px-6 flex justify-center"
          [class.hidden]="floatingMiniVideoActive()"
        >
          <div
            class="pointer-events-auto relative w-full max-w-[700px] apple-liquid-bar rounded-full h-[64px] px-3.5 sm:px-5 flex items-center gap-2.5 sm:gap-4"
            [class.apple-liquid-bar-atmospheric]="artistThemeActive()"
          >
            <!-- Left: Pure Monochrome Apple Transport Controls (Muted & Idle when no track is playing) -->
            <div
              class="flex items-center gap-0.5 sm:gap-1.5 shrink-0 transition-opacity duration-200"
              [class.opacity-35]="!player.currentTrack()"
              [class.pointer-events-none]="!player.currentTrack()"
            >
              <button
                type="button"
                [disabled]="!player.currentTrack()"
                (click)="player.toggleShuffle()"
                [attr.aria-pressed]="player.shuffle()"
                aria-label="Shuffle"
                class="hidden sm:inline-flex w-7 h-7 rounded-full items-center justify-center transition-colors cursor-pointer apple-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                [class.text-[#FA243C]]="player.shuffle() && !!player.currentTrack()"
                [class.dark:text-[#FF375F]]="player.shuffle() && !!player.currentTrack()"
                [class.text-[#3a3a3c]]="_notArtistTheme() && (!player.shuffle() || !player.currentTrack())"
                [class.dark:text-[#d1d1d6]]="_notArtistTheme() && (!player.shuffle() || !player.currentTrack())"
                [class.text-white/85]="artistThemeActive() && (!player.shuffle() || !player.currentTrack())"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                  <path d="m18 2 4 4-4 4" />
                  <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                  <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                  <path d="m18 14 4 4-4 4" />
                </svg>
              </button>

              <button
                type="button"
                [disabled]="!player.currentTrack()"
                (click)="player.previous()"
                aria-label="Previous"
                class="w-7 h-7 rounded-full inline-flex items-center justify-center hover:opacity-70 transition-all cursor-pointer apple-press focus-visible:outline-none"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
              >
                <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M11 18V6l-8.5 6 8.5 6zm.5-6 8.5 6V6l-8.5 6z" />
                </svg>
              </button>

              <button
                type="button"
                [disabled]="!player.currentTrack()"
                (click)="player.togglePlay()"
                [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
                class="w-9 h-9 rounded-full inline-flex items-center justify-center hover:scale-105 transition-transform cursor-pointer apple-press focus-visible:outline-none"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
              >
                @if (player.isPlaying()) {
                  <svg class="w-[22px] h-[22px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="4" width="4.2" height="16" rx="1.2" />
                    <rect x="13.8" y="4" width="4.2" height="16" rx="1.2" />
                  </svg>
                } @else {
                  <svg class="w-[22px] h-[22px] ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M7 4.8v14.4c0 .9 1 1.45 1.78.98l11.2-7.2a1.15 1.15 0 0 0 0-1.96l-11.2-7.2C8 3.35 7 3.9 7 4.8z" />
                  </svg>
                }
              </button>

              <button
                type="button"
                [disabled]="!player.currentTrack()"
                (click)="player.next()"
                aria-label="Next"
                class="w-7 h-7 rounded-full inline-flex items-center justify-center hover:opacity-70 transition-all cursor-pointer apple-press focus-visible:outline-none"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
              >
                <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" />
                </svg>
              </button>

              <button
                type="button"
                [disabled]="!player.currentTrack()"
                (click)="player.cycleRepeat()"
                aria-label="Repeat"
                class="hidden sm:inline-flex w-7 h-7 rounded-full items-center justify-center transition-colors cursor-pointer relative apple-press focus-visible:outline-none"
                [class.text-[#FA243C]]="player.repeat() !== 'off' && !!player.currentTrack()"
                [class.dark:text-[#FF375F]]="player.repeat() !== 'off' && !!player.currentTrack()"
                [class.text-[#3a3a3c]]="_notArtistTheme() && (player.repeat() === 'off' || !player.currentTrack())"
                [class.dark:text-[#d1d1d6]]="_notArtistTheme() && (player.repeat() === 'off' || !player.currentTrack())"
                [class.text-white/85]="artistThemeActive() && (player.repeat() === 'off' || !player.currentTrack())"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m17 2 4 4-4 4" />
                  <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                  <path d="m7 22-4-4 4-4" />
                  <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                </svg>
                @if (player.repeat() === 'one') {
                  <span class="absolute -bottom-0.5 text-[8px] font-bold">1</span>
                }
              </button>
            </div>

            <!-- Center: Clean Spacious Now Playing + Apple Scrub-Reveal Blur Effect -->
            @if (player.currentTrack(); as active) {
              <div class="relative flex-1 min-w-0 flex flex-col justify-center gap-1.5">
                <!-- Track Metadata Row (softly blurs when hovering/dragging scrubber, matching Apple Music Web) -->
                <div
                  class="relative z-[2] flex items-center gap-2.5 min-w-0 transition-all duration-200"
                  [class.blur-[5px]]="scrubberActive()"
                  [class.opacity-30]="scrubberActive()"
                  [class.scale-[0.985]]="scrubberActive()"
                >
                  <button
                    type="button"
                    (click)="player.openStage('music')"
                    aria-label="Expand Now Playing"
                    class="group/cover relative w-[38px] h-[38px] rounded-[8px] overflow-hidden shrink-0 shadow-sm ring-1 ring-black/10 dark:ring-white/20 cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    <img
                      [src]="active.thumbnail"
                      [alt]="active.title"
                      decoding="async"
                      referrerpolicy="no-referrer"
                      class="w-full h-full object-cover transition-transform duration-200 group-hover/cover:scale-105"
                      [class.scale-[1.35]]="isLetterboxedThumb(active)"
                    />
                    <span
                      class="pointer-events-none absolute inset-0 bg-black/45 flex items-center justify-center opacity-0 group-hover/cover:opacity-100 transition-opacity duration-150"
                      aria-hidden="true"
                    >
                      <svg class="w-4 h-4 text-white drop-shadow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="15 3 21 3 21 9" />
                        <polyline points="9 21 3 21 3 15" />
                        <line x1="21" x2="14" y1="3" y2="10" />
                        <line x1="3" x2="10" y1="21" y2="14" />
                      </svg>
                    </span>
                  </button>

                  <div class="flex-1 min-w-0 text-left">
                    <button
                      type="button"
                      (click)="player.openStage('music')"
                      class="flex items-center gap-1.5 max-w-full text-left cursor-pointer focus:outline-none group/title"
                    >
                      <span
                        class="text-[13.5px] font-semibold truncate leading-tight group-hover/title:underline"
                        [class.text-[#1d1d1f]]="_notArtistTheme()"
                        [class.dark:text-white]="_notArtistTheme()"
                        [class.text-white]="artistThemeActive()"
                      >
                        {{ active.title }}
                      </span>
                      @if (active.explicit) {
                        <span
                          class="inline-flex items-center justify-center w-[14px] h-[14px] rounded-[3px] text-[8.5px] font-bold shrink-0"
                          [class.bg-black/15]="_notArtistTheme()"
                          [class.text-[#515154]]="_notArtistTheme()"
                          [class.dark:bg-white/20]="_notArtistTheme()"
                          [class.dark:text-white/85]="_notArtistTheme()"
                          [class.bg-white/20]="artistThemeActive()"
                          [class.text-white/90]="artistThemeActive()"
                          title="Explicit"
                        >E</span>
                      }
                    </button>

                    <div
                      class="flex items-center gap-1 text-[12px] leading-tight mt-0.5 min-w-0 overflow-hidden"
                      [class.text-[#515154]]="_notArtistTheme()"
                      [class.dark:text-[#c7c7cc]]="_notArtistTheme()"
                      [class.text-white/75]="artistThemeActive()"
                    >
                      <button
                        type="button"
                        (click)="openArtist(active.artist, active.channelId)"
                        class="truncate hover:underline cursor-pointer focus:outline-none"
                        [class.hover:text-[#1d1d1f]]="_notArtistTheme()"
                        [class.dark:hover:text-white]="_notArtistTheme()"
                        [class.hover:text-white]="artistThemeActive()"
                      >
                        {{ active.artist }}
                      </button>
                      @if (hasNavigableAlbum(active.album, active.releaseKind)) {
                        <span class="shrink-0 opacity-65" aria-hidden="true">&mdash;</span>
                        <button
                          type="button"
                          (click)="openAlbum(active.album!, active.artist, active.albumId)"
                          class="truncate hover:underline cursor-pointer focus:outline-none"
                          [class.hover:text-[#1d1d1f]]="_notArtistTheme()"
                          [class.dark:hover:text-white]="_notArtistTheme()"
                          [class.hover:text-white]="artistThemeActive()"
                        >
                          {{ active.album }}
                        </button>
                      } @else if (isSingleTrack(active)) {
                        <span class="shrink-0 opacity-65" aria-hidden="true">&middot;</span>
                        @if (active.albumId && active.album) {
                          <button
                            type="button"
                            (click)="openAlbum(active.album!, active.artist, active.albumId)"
                            class="shrink-0 hover:underline cursor-pointer focus:outline-none"
                          >
                            Single
                          </button>
                        } @else {
                          <span class="shrink-0 opacity-75">Single</span>
                        }
                      }
                    </div>
                  </div>

                  <div class="hidden sm:flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      (click)="player.openStage('video')"
                      aria-label="Switch to synced Video"
                      class="px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase transition-all cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50 hover:!bg-[#FA243C] hover:!text-white hover:!border-transparent"
                      [class.bg-black/[0.12]]="_notArtistTheme()"
                      [class.text-[#1d1d1f]]="_notArtistTheme()"
                      [class.dark:bg-white/[0.16]]="_notArtistTheme()"
                      [class.dark:text-white]="_notArtistTheme()"
                      [class.bg-white/[0.18]]="artistThemeActive()"
                      [class.text-white]="artistThemeActive()"
                    >
                      Video
                    </button>
                    <button
                      type="button"
                      (click)="openTrackPicker(active)"
                      aria-label="Track options"
                      class="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer focus:outline-none"
                      [class.text-[#1d1d1f]]="_notArtistTheme()"
                      [class.dark:text-white]="_notArtistTheme()"
                      [class.text-white]="artistThemeActive()"
                    >
                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <circle cx="5" cy="12" r="1.7" />
                        <circle cx="12" cy="12" r="1.7" />
                        <circle cx="19" cy="12" r="1.7" />
                      </svg>
                    </button>
                  </div>
                </div>

                <!-- Elapsed / Remaining Time Overlay revealed during Scrub Hover / Drag -->
                <div
                  class="pointer-events-none absolute inset-x-0 bottom-3.5 z-[3] flex items-center justify-between text-[13px] font-semibold tabular-nums transition-all duration-200"
                  [class.text-[#1d1d1f]]="_notArtistTheme()"
                  [class.dark:text-white]="_notArtistTheme()"
                  [class.text-white]="artistThemeActive()"
                  [class.opacity-100]="scrubberActive()"
                  [class.translate-y-0]="scrubberActive()"
                  [class.opacity-0]="!scrubberActive()"
                  [class.translate-y-1]="!scrubberActive()"
                >
                  <span>{{ player.formattedCurrentTime() }}</span>
                  <span>{{ player.formattedRemainingTime() }}</span>
                </div>

                <!-- Interactive Progress Bar (Razor-thin idle -> glossy thick pill on hover/scrub; never overlaps cover click) -->
                <div
                  class="relative z-[1] w-full rounded-full transition-[height] duration-200 flex items-center"
                  [class.bg-black/15]="_notArtistTheme()"
                  [class.dark:bg-white/25]="_notArtistTheme()"
                  [class.bg-white/25]="artistThemeActive()"
                  [class.h-[6px]]="scrubberActive()"
                  [class.h-[3px]]="!scrubberActive()"
                  (mouseenter)="scrubberHover.set(true)"
                  (mouseleave)="scrubberHover.set(false)"
                >
                  <div
                    class="h-full rounded-full pointer-events-none transition-[width] duration-75"
                    [class.bg-[#1d1d1f]]="_notArtistTheme()"
                    [class.dark:bg-white]="_notArtistTheme()"
                    [class.bg-white]="artistThemeActive()"
                    [style.width.%]="player.progressPercent()"
                  ></div>
                  <input
                    type="range"
                    min="0"
                    [max]="player.duration()"
                    [value]="player.currentTime()"
                    (input)="onSeekInput($event)"
                    (pointerdown)="scrubbing.set(true)"
                    (pointerup)="scrubbing.set(false)"
                    (pointercancel)="scrubbing.set(false)"
                    (blur)="scrubbing.set(false)"
                    aria-label="Seek track position"
                    class="absolute -top-1 -bottom-2.5 inset-x-0 w-full opacity-0 cursor-pointer"
                  />
                </div>
              </div>
            } @else {
              <!-- Apple Music Web Idle State: Clean Empty Liquid Glass Center with Centered A7 Music Mark -->
              <div
                class="flex-1 min-w-0 flex items-center justify-center select-none pointer-events-none"
                aria-label="A7 Music — Nothing playing"
              >
                <span
                  class="a7-brand-mark w-[24px] h-[24px] sm:w-[26px] sm:h-[26px] opacity-75 transition-colors select-none"
                  [class.text-[#1d1d1f]]="_notArtistTheme()"
                  [class.dark:text-white/85]="_notArtistTheme()"
                  [class.text-white/90]="artistThemeActive()"
                  aria-hidden="true"
                ></span>
              </div>
            }

            <!-- Right: Lyrics Toggle, Up Next Toggle & Inline Expanding Apple Liquid Glass Volume Capsule -->
            <div class="relative flex items-center gap-1 sm:gap-1.5 shrink-0">
              <!-- Synced Lyrics Quick Toggle Button -->
              @if (player.currentTrack()) {
                <button
                  type="button"
                  (click)="player.toggleLyrics()"
                  [attr.aria-pressed]="player.stageOpen() && player.lyricsOpen()"
                  aria-label="Toggle synced lyrics"
                  title="Lyrics"
                  class="w-8 h-8 rounded-[9px] inline-flex items-center justify-center transition-all duration-200 cursor-pointer"
                  [class.text-[#0071E3]]="player.stageOpen() && player.lyricsOpen() && _notArtistTheme()"
                  [class.dark:text-[#2997FF]]="player.stageOpen() && player.lyricsOpen()"
                  [class.text-[#60a5fa]]="player.stageOpen() && player.lyricsOpen() && artistThemeActive()"
                  [class.bg-[#0071E3]/10]="player.stageOpen() && player.lyricsOpen()"
                  [class.text-[#1d1d1f]]="!(player.stageOpen() && player.lyricsOpen()) && _notArtistTheme()"
                  [class.dark:text-white]="!(player.stageOpen() && player.lyricsOpen()) && _notArtistTheme()"
                  [class.text-white]="!(player.stageOpen() && player.lyricsOpen()) && artistThemeActive()"
                  [class.hover:bg-black/5]="!(player.stageOpen() && player.lyricsOpen()) && _notArtistTheme()"
                  [class.dark:hover:bg-white/10]="!(player.stageOpen() && player.lyricsOpen())"
                >
                  <svg class="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    <path d="M8 9h8" />
                    <path d="M8 13h5" />
                  </svg>
                </button>
              }

              <!-- Queue / Up Next Toggle Button -->
              <button
                type="button"
                (click)="player.toggleQueue()"
                [attr.aria-pressed]="player.queueOpen()"
                aria-label="Toggle Up Next"
                class="w-8 h-8 rounded-[9px] inline-flex items-center justify-center transition-all duration-200 cursor-pointer"
                [class.text-[#0071E3]]="player.queueOpen() && _notArtistTheme()"
                [class.dark:text-[#2997FF]]="player.queueOpen()"
                [class.text-[#60a5fa]]="player.queueOpen() && artistThemeActive()"
                [class.ring-2]="player.queueOpen()"
                [class.ring-[#0071E3]/70]="player.queueOpen()"
                [class.bg-[#0071E3]/10]="player.queueOpen()"
                [class.text-[#1d1d1f]]="!player.queueOpen() && _notArtistTheme()"
                [class.dark:text-white]="!player.queueOpen() && _notArtistTheme()"
                [class.text-white]="!player.queueOpen() && artistThemeActive()"
                [class.hover:bg-black/5]="!player.queueOpen() && _notArtistTheme()"
                [class.dark:hover:bg-white/10]="!player.queueOpen()"
              >
                <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="8" x2="21" y1="6" y2="6" />
                  <line x1="8" x2="21" y1="12" y2="12" />
                  <line x1="8" x2="21" y1="18" y2="18" />
                  <line x1="3" x2="3.01" y1="6" y2="6" />
                  <line x1="3" x2="3.01" y1="12" y2="12" />
                  <line x1="3" x2="3.01" y1="18" y2="18" />
                </svg>
              </button>

              <!-- Volume Icon Trigger (Idle state) -->
              <button
                type="button"
                (click)="toggleVolumeCapsule()"
                [attr.aria-expanded]="volumeOpen()"
                aria-label="Volume controls"
                class="w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                [class.text-[#1d1d1f]]="_notArtistTheme()"
                [class.dark:text-white]="_notArtistTheme()"
                [class.text-white]="artistThemeActive()"
              >
                @if (player.muted() || player.volume() === 0) {
                  <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z" />
                  </svg>
                } @else {
                  <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                }
              </button>

              <!-- INLINE EXPANDING APPLE LIQUID GLASS VOLUME CAPSULE (Matches Image 1!) -->
              <!-- Click icon -> slides open inside the bar; mouseleave or re-click icon -> smoothly closes -->
              <div
                (mouseleave)="onVolumeMouseLeave()"
                class="apple-volume-capsule absolute right-[-4px] top-1/2 -translate-y-1/2 h-[46px] rounded-full flex items-center gap-3 pl-4 pr-1.5 z-20 origin-right transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
                [class.a7-vol-open]="volumeOpen()"
                [class.opacity-100]="volumeOpen()"
                [class.scale-100]="volumeOpen()"
                [class.pointer-events-auto]="volumeOpen()"
                [class.opacity-0]="!volumeOpen()"
                [class.scale-x-75]="!volumeOpen()"
                [class.pointer-events-none]="!volumeOpen()"
                [style.opacity]="volumeOpen() ? '1' : '0'"
                [style.pointer-events]="volumeOpen() ? 'auto' : 'none'"
                [attr.aria-hidden]="!volumeOpen()"
              >
                <!-- Smooth Apple-style Volume Track -->
                <div class="relative w-[112px] sm:w-[134px] h-[6px] rounded-full bg-black/15 dark:bg-white/20 flex items-center">
                  <div
                    class="h-full rounded-full bg-[#1d1d1f] dark:bg-white pointer-events-none"
                    [style.width.%]="player.muted() ? 0 : player.volume()"
                  ></div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    [value]="player.muted() ? 0 : player.volume()"
                    (input)="onVolumeInput($event)"
                    (pointerdown)="draggingVolume.set(true)"
                    (pointerup)="draggingVolume.set(false)"
                    (pointercancel)="draggingVolume.set(false)"
                    aria-label="Adjust volume"
                    class="absolute -inset-y-3 inset-x-0 w-full opacity-0 cursor-pointer"
                  />
                </div>

                <!-- Volume Icon inside Capsule (click again to close) -->
                <button
                  type="button"
                  (click)="toggleVolumeCapsule()"
                  aria-label="Close volume controls"
                  class="w-9 h-9 rounded-full inline-flex items-center justify-center text-[#1d1d1f] dark:text-white ring-2 ring-[#0071E3]/75 bg-[#0071E3]/10 transition-transform active:scale-95 cursor-pointer shrink-0"
                >
                  @if (player.muted() || player.volume() === 0) {
                    <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z" />
                    </svg>
                  } @else {
                    <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                    </svg>
                  }
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- ─── 3. DYNAMIC DESKTOP GLOSSY LIQUID GLASS "UP NEXT" SIDEBAR (Zero Overlap!) ─── -->
      <aside
        aria-label="Up Next queue"
        class="hidden lg:flex shrink-0 h-screen overflow-hidden transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
        [style.width]="player.queueOpen() ? '310px' : '0px'"
        [style.opacity]="player.queueOpen() ? '1' : '0'"
        [class.w-[310px]]="player.queueOpen()"
        [class.opacity-100]="player.queueOpen()"
        [class.w-0]="!player.queueOpen()"
        [class.opacity-0]="!player.queueOpen()"
        [class.pointer-events-none]="!player.queueOpen()"
        [attr.aria-hidden]="!player.queueOpen()"
      >
        <div class="w-[310px] h-full apple-glass-drawer flex flex-col">
          <div class="px-5 pt-5 pb-3.5 flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08]">
            <h2 class="font-display text-[17px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white">
              Up Next
            </h2>
            <button
              type="button"
              (click)="player.clearUpNext()"
              class="text-[13.5px] font-medium text-[#FA243C] dark:text-[#FF375F] hover:opacity-75 transition-opacity cursor-pointer"
            >
              Clear
            </button>
          </div>

          <div class="flex-1 overflow-y-auto px-3 py-2 space-y-0.5 no-scrollbar">
            @for (track of player.queue(); track track.videoId; let i = $index) {
              <div
                class="apple-upnext-row group relative rounded-[10px] px-2.5 py-2 flex items-center gap-3"
                [class.bg-black/[0.06]]="i === player.currentIndex()"
                [class.dark:bg-white/[0.1]]="i === player.currentIndex()"
              >
                <!-- Cover Art + Hover Red Minus Remove Badge (Matches Apple Music Image 2!) -->
                <div class="relative shrink-0">
                  <button
                    type="button"
                    (click)="player.playCollection(player.queue(), i)"
                    class="relative w-10 h-10 rounded-[7px] overflow-hidden block cursor-pointer shadow-xs"
                  >
                    <img
                      [src]="track.thumbnail"
                      [alt]="track.title"
                      loading="lazy"
                      decoding="async"
                      referrerpolicy="no-referrer"
                      class="w-full h-full object-cover"
                      [class.scale-[1.35]]="isLetterboxedThumb(track)"
                    />
                    @if (i === player.currentIndex()) {
                      <div class="absolute inset-0 bg-black/40 flex items-center justify-center">
                        <svg class="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          @if (player.isPlaying()) {
                            <rect x="6" y="5" width="4" height="14" rx="1" />
                            <rect x="14" y="5" width="4" height="14" rx="1" />
                          } @else {
                            <polygon points="7 4 19 12 7 20 7 4" />
                          }
                        </svg>
                      </div>
                    }
                  </button>

                  @if (i !== player.currentIndex()) {
                    <button
                      type="button"
                      (click)="player.removeFromQueue(i)"
                      [attr.aria-label]="'Remove ' + track.title + ' from Up Next'"
                      class="absolute -top-1.5 -left-1.5 w-[18px] h-[18px] rounded-full bg-[#FA243C] text-white flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <svg class="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" aria-hidden="true">
                        <path d="M5 12h14" />
                      </svg>
                    </button>
                  }
                </div>

                <!-- Title & Artist -->
                <button
                  type="button"
                  (click)="player.playCollection(player.queue(), i)"
                  class="flex-1 min-w-0 text-left cursor-pointer"
                >
                  <p
                    class="text-[13.5px] font-medium truncate leading-snug"
                    [class.text-[#FA243C]]="i === player.currentIndex()"
                    [class.dark:text-[#FF375F]]="i === player.currentIndex()"
                    [class.text-[#1d1d1f]]="i !== player.currentIndex()"
                    [class.dark:text-[#f5f5f7]]="i !== player.currentIndex()"
                  >
                    {{ track.title }}
                  </p>
                  <p class="text-[12px] text-[#6e6e73] dark:text-[#98989f] truncate leading-snug">
                    {{ track.artist }}
                  </p>
                </button>

                <!-- Duration (Idle) -> ••• Menu (Hover), matching Apple Music Image 2 -->
                <div class="shrink-0 w-9 flex items-center justify-end">
                  <span class="text-[12px] tabular-nums text-[#6e6e73] dark:text-[#98989f] group-hover:hidden">
                    {{ track.durationLabel }}
                  </span>
                  <button
                    type="button"
                    (click)="openTrackPicker(track)"
                    [attr.aria-label]="'Options for ' + track.title"
                    class="hidden group-hover:inline-flex w-7 h-7 rounded-full items-center justify-center text-[#1d1d1f] dark:text-white hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer"
                  >
                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <circle cx="5" cy="12" r="1.7" />
                      <circle cx="12" cy="12" r="1.7" />
                      <circle cx="19" cy="12" r="1.7" />
                    </svg>
                  </button>
                </div>
              </div>
            } @empty {
              <div class="h-full flex flex-col items-center justify-center text-center px-6 py-12 text-[#6e6e73] dark:text-[#98989f]">
                <svg class="w-8 h-8 mb-2.5 opacity-45" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
                </svg>
                <p class="text-[13.5px] font-semibold text-[#1d1d1f] dark:text-white/85">Nothing Playing</p>
                <p class="text-[12px] mt-1">Choose a song to start your queue.</p>
              </div>
            }
          </div>
        </div>
      </aside>

      <!-- Mobile / Tablet Up Next Liquid Glass Sheet -->
      @if (player.queueOpen()) {
        <button
          type="button"
          (click)="player.toggleQueue()"
          aria-label="Close Up Next"
          class="lg:hidden fixed inset-0 z-40 bg-black/35"
        ></button>
        <aside
          aria-label="Up Next mobile queue"
          class="lg:hidden fixed inset-y-0 right-0 z-50 w-full max-w-[320px] apple-glass-drawer flex flex-col"
        >
          <div class="px-5 pt-5 pb-3.5 flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08]">
            <h2 class="font-display text-[17px] font-bold tracking-[-0.02em]">Up Next</h2>
            <div class="flex items-center gap-3">
              <button
                type="button"
                (click)="player.clearUpNext()"
                class="text-[13.5px] font-medium text-[#FA243C] dark:text-[#FF375F] cursor-pointer"
              >
                Clear
              </button>
              <button
                type="button"
                (click)="player.toggleQueue()"
                aria-label="Close Up Next"
                class="w-7 h-7 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto px-3 py-2 space-y-0.5 no-scrollbar">
            @for (track of player.queue(); track track.videoId; let i = $index) {
              <div class="apple-upnext-row rounded-[10px] px-2.5 py-2 flex items-center gap-3">
                <button
                  type="button"
                  (click)="player.playCollection(player.queue(), i)"
                  class="w-10 h-10 rounded-[7px] overflow-hidden shrink-0 cursor-pointer"
                >
                  <img [src]="track.thumbnail" [alt]="track.title" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" [class.scale-[1.35]]="isLetterboxedThumb(track)" />
                </button>
                <button
                  type="button"
                  (click)="player.playCollection(player.queue(), i)"
                  class="flex-1 min-w-0 text-left cursor-pointer"
                >
                  <p class="text-[13.5px] font-medium truncate" [class.text-[#FA243C]]="i === player.currentIndex()">
                    {{ track.title }}
                  </p>
                  <p class="text-[12px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ track.artist }}</p>
                </button>
                <span class="text-[12px] tabular-nums text-[#6e6e73] dark:text-[#98989f]">
                  {{ track.durationLabel }}
                </span>
              </div>
            } @empty {
              <div class="h-full flex flex-col items-center justify-center text-center px-6 py-12 text-[#6e6e73] dark:text-[#98989f]">
                <svg class="w-8 h-8 mb-2.5 opacity-45" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
                </svg>
                <p class="text-[13.5px] font-semibold text-[#1d1d1f] dark:text-white/85">Nothing Playing</p>
                <p class="text-[12px] mt-1">Choose a song to start your queue.</p>
              </div>
            }
          </div>
        </aside>
      }

      <!-- ─── FULL-SCREEN APPLE MUSIC NOW PLAYING & VIDEO STAGE + SINGLE-VIDEO FLOATING MINI-PLAYER ─── -->
      @if (player.currentTrack(); as active) {
        <div
          class="a7-stage-shell fixed inset-0 z-50 flex flex-col text-white transition-opacity duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
          [style.backgroundColor]="player.stageOpen() ? stagePalette().baseBg : 'transparent'"
          [style.opacity]="player.stageOpen() || floatingMiniVideoActive() || player.hasLiveStageMedia() ? '1' : '0'"
          [style.visibility]="player.stageOpen() || floatingMiniVideoActive() || player.hasLiveStageMedia() ? 'visible' : 'hidden'"
          [style.pointer-events]="player.stageOpen() ? 'auto' : 'none'"
          [class.a7-stage-open]="player.stageOpen()"
          [class.a7-stage-floating]="floatingMiniVideoActive()"
          [class.a7-stage-media-live]="player.hasLiveStageMedia()"
          [class.overflow-hidden]="player.stageOpen()"
          [class.overflow-visible]="!player.stageOpen()"
          [attr.aria-hidden]="!player.stageOpen() && !floatingMiniVideoActive()"
        >
          <!-- Apple Music–Grade Organic WebGL Liquid Color Backdrop (Auto-Paused when Lyrics is open -> 0% GPU blur!) -->
          <app-apple-fluid-backdrop
            [class.hidden]="!player.stageOpen()"
            [palette]="stagePalette()"
            [active]="player.stageOpen() && !player.lyricsOpen()"
            [playing]="player.isPlaying()"
          />

          <!-- Zero-Overheat Static Dominant-Color Gradient Layer for Synced Lyrics View (NO live blur!) -->
          @if (player.stageOpen() && player.lyricsOpen()) {
            <div
              class="pointer-events-none absolute inset-0 z-[1]"
              [style.background]="stageLyricsGradient()"
              aria-hidden="true"
            ></div>
          }

          <!-- Floated Corner Controls (Matches Apple Music Web: reclaims +60px vertical stage height at 100% zoom) -->
          <header
            class="pointer-events-none absolute top-3.5 sm:top-5 inset-x-4 sm:inset-x-6 z-20 flex items-center justify-between gap-3"
            [class.hidden]="!player.stageOpen()"
          >
            <button
              type="button"
              (click)="player.closeStage()"
              aria-label="Minimize Now Playing"
              class="pointer-events-auto w-10 h-10 rounded-full text-white/80 hover:text-white hover:bg-white/[0.14] flex items-center justify-center transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
            >
              <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>

            <div class="pointer-events-auto flex items-center gap-2">
              <div class="inline-flex p-0.5 rounded-full apple-liquid-pill">
                <button
                  type="button"
                  (click)="player.setStageMode('music')"
                  class="px-3.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer apple-press focus:outline-none"
                  [class.bg-white]="player.stageMode() === 'music'"
                  [class.text-[#111113]]="player.stageMode() === 'music'"
                  [class.text-white/85]="player.stageMode() !== 'music'"
                >
                  Music
                </button>
                <button
                  type="button"
                  (click)="onSelectStageVideoMode()"
                  class="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer apple-press focus:outline-none"
                  [class.bg-white]="player.stageMode() === 'video'"
                  [class.text-[#111113]]="player.stageMode() === 'video'"
                  [class.text-white/85]="player.stageMode() !== 'video'"
                >
                  @if (player.stageMode() === 'video' && player.stageVideoLoading()) {
                    <span
                      class="w-3 h-3 rounded-full border-[1.75px] border-current border-t-transparent animate-spin shrink-0"
                      aria-hidden="true"
                    ></span>
                  }
                  <span>Video</span>
                </button>
              </div>

              @if (pip.canShowStagePipButton()) {
                <button
                  type="button"
                  (click)="pip.togglePictureInPicture()"
                  [disabled]="player.stageVideoLoading() && !pip.documentPipSupported()"
                  [attr.aria-pressed]="pip.isPiPOpen()"
                  aria-label="Toggle Floating Picture-in-Picture"
                  title="Floating Picture-in-Picture"
                  class="w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:opacity-65"
                  [class.bg-white]="pip.isPiPOpen()"
                  [class.text-[#111113]]="pip.isPiPOpen()"
                  [class.apple-liquid-pill]="!pip.isPiPOpen()"
                  [class.text-white]="!pip.isPiPOpen()"
                >
                  @if (player.stageVideoLoading() && !pip.documentPipSupported()) {
                    <span class="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true"></span>
                  } @else {
                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3" y="4" width="18" height="14" rx="2" />
                      <rect x="11" y="10" width="8" height="6" rx="1" fill="currentColor" stroke="none" />
                    </svg>
                  }
                </button>
              }

              <button
                type="button"
                (click)="toggleStageQueueFromStage()"
                [attr.aria-pressed]="stageQueueOpen() && !player.lyricsOpen()"
                aria-label="Toggle Up Next queue"
                class="w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                [class.bg-white]="stageQueueOpen() && !player.lyricsOpen()"
                [class.text-[#111113]]="stageQueueOpen() && !player.lyricsOpen()"
                [class.apple-liquid-pill]="!(stageQueueOpen() && !player.lyricsOpen())"
                [class.text-white]="!(stageQueueOpen() && !player.lyricsOpen())"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="8" x2="21" y1="6" y2="6" />
                  <line x1="8" x2="21" y1="12" y2="12" />
                  <line x1="8" x2="21" y1="18" y2="18" />
                  <line x1="3" x2="3.01" y1="6" y2="6" />
                  <line x1="3" x2="3.01" y1="12" y2="12" />
                  <line x1="3" x2="3.01" y1="18" y2="18" />
                </svg>
              </button>
            </div>
          </header>

          <!-- Main Zoom-Responsive Apple Music Stage Layout (No transform when Floating Mini-Video is active so fixed positioning anchors to viewport) -->
          <div
            class="a7-stage-body relative z-10 flex-1 min-h-0 flex transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            [class.flex-col]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.lg:flex-row]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.items-stretch]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.lg:items-center]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.justify-start]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.lg:justify-center]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.gap-3]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.lg:gap-8]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
            [class.items-center]="!(player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split')"
            [class.justify-center]="!(player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split')"
            [class.gap-6]="!(player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split')"
            [class.lg:gap-12]="!(player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split')"
            [class.overflow-visible]="floatingMiniVideoActive() || (!player.stageOpen() && player.hasLiveStageMedia())"
            [class.overflow-y-auto]="!floatingMiniVideoActive() && !(!player.stageOpen() && player.hasLiveStageMedia()) && (!player.lyricsOpen() || stageLyricsLayoutMode() === 'video-subtitle')"
            [class.no-scrollbar]="!floatingMiniVideoActive() && !(!player.stageOpen() && player.hasLiveStageMedia()) && (!player.lyricsOpen() || stageLyricsLayoutMode() === 'video-subtitle')"
            [class.overflow-hidden]="!floatingMiniVideoActive() && !(!player.stageOpen() && player.hasLiveStageMedia()) && player.lyricsOpen() && stageLyricsLayoutMode() !== 'video-subtitle'"
            [class.scale-100]="player.stageOpen()"
            [class.scale-[0.975]]="!player.stageOpen() && !floatingMiniVideoActive() && !player.hasLiveStageMedia()"
          >
            <!-- Player Column: Centered Artwork / Single Persistent 16:9 Video + Controls (NEVER display:none while live media plays!) -->
            <div
              class="min-w-0 flex-col items-center justify-center max-w-full"
              [class.flex]="floatingMiniVideoActive() || player.hasLiveStageMedia() || !player.lyricsOpen() || player.stageMode() === 'video'"
              [class.flex-1]="!floatingMiniVideoActive() && (!player.lyricsOpen() || (player.lyricsOpen() && stageLyricsLayoutMode() === 'video-subtitle'))"
              [class.w-0]="player.stageOpen() && player.lyricsOpen() && player.stageMode() === 'music' && player.hasLiveStageMedia()"
              [class.h-0]="player.stageOpen() && player.lyricsOpen() && player.stageMode() === 'music' && player.hasLiveStageMedia()"
              [class.overflow-visible]="player.stageOpen() && player.lyricsOpen() && player.stageMode() === 'music' && player.hasLiveStageMedia()"
              [class.lg:h-auto]="player.stageOpen() && player.lyricsOpen() && player.stageMode() === 'music' && player.hasLiveStageMedia()"
              [class.w-full]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
              [class.shrink-0]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
              [class.hidden]="!floatingMiniVideoActive() && !player.hasLiveStageMedia() && player.lyricsOpen() && player.stageMode() === 'music'"
              [class.lg:flex]="player.stageOpen() && player.lyricsOpen()"
              [class.lg:w-[380px]]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'full'"
              [class.xl:w-[420px]]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'full'"
              [class.lg:w-[62%]]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
              [class.xl:w-[64%]]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-split'"
              [class.lg:shrink-0]="player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() !== 'video-subtitle'"
            >
              <!-- Isolated Persistent Media Viewport (Single <video> + #ytHost + Floating Mini-Player + Anti-Mute Geometry) -->
              <div class="relative w-full flex items-center justify-center">
                <app-stage-media-viewport
                  class="contents"
                  [track]="active"
                  [showVideoVisual]="showStageVideoVisual()"
                  [floatingMiniActive]="floatingMiniVideoActive()"
                  [lyricsLayoutMode]="stageLyricsLayoutMode()"
                  (openStage)="openStageFromFloatingVideo()"
                  (dismissFloatingVideo)="dismissFloatingMiniVideo($event)"
                />

                <!-- Zero-Black-Box Continuity: Album cover remains 100% visible until decoded video pixels are ready (showStageVideoVisual) -->
                @if (player.stageOpen() && !showStageVideoVisual()) {
                  <div
                    class="a7-stage-artwork relative rounded-[14px] sm:rounded-[16px] overflow-hidden ring-1 ring-white/[0.14] transition-[transform,box-shadow,background-color] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform select-none"
                    [class.hidden]="player.lyricsOpen() && player.stageMode() === 'music'"
                    [class.lg:block]="player.lyricsOpen() && player.stageMode() === 'music'"
                    [style.backgroundColor]="stagePalette().coverBacking"
                    [class.scale-100]="player.isPlaying()"
                    [class.scale-[0.93]]="!player.isPlaying()"
                    [class.shadow-[0_34px_92px_-16px_rgba(0,0,0,0.68)]]="player.isPlaying()"
                    [class.shadow-[0_18px_46px_-14px_rgba(0,0,0,0.46)]]="!player.isPlaying()"
                  >
                    <!-- Previous cover stays beneath incoming cover during the 260ms crossfade (auto-cleared after settle) -->
                    @if (stagePrevCoverSrc() && stagePrevCoverSrc() !== stageHdCoverUrl(active)) {
                      <img
                        [src]="stagePrevCoverSrc()"
                        alt=""
                        aria-hidden="true"
                        referrerpolicy="no-referrer"
                        class="absolute inset-0 w-full h-full object-cover pointer-events-none transition-opacity duration-250 ease-out"
                        [class.opacity-100]="stageCoverReady()"
                        [class.opacity-35]="!stageCoverReady()"
                        [class.scale-[1.35]]="stagePrevCoverLetterboxed()"
                      />
                    }

                    <div
                      class="relative z-[1] w-full h-full transition-opacity duration-250 ease-out"
                      [class.stage-cover-enter]="stageCoverReady()"
                      [class.opacity-100]="stageCoverReady()"
                      [class.opacity-0]="!stageCoverReady()"
                    >
                      <img
                        [src]="stageHdCoverUrl(active)"
                        [alt]="active.title"
                        decoding="async"
                        fetchpriority="high"
                        referrerpolicy="no-referrer"
                        (load)="onStageCoverLoad(stageHdCoverUrl(active))"
                        (error)="onStageCoverLoad(stageHdCoverUrl(active))"
                        class="w-full h-full object-cover"
                        [class.scale-[1.35]]="isLetterboxedThumb(active)"
                      />
                    </div>
                  </div>
                }
              </div>

              <!-- Cinematic Subtitle Strip (Video + Subtitle Mode — directly below full-width 16:9 video, single shared sync engine) -->
              @if (player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() === 'video-subtitle') {
                <div class="w-full max-w-[820px] mt-3">
                  <app-lyrics-overlay-view
                    [active]="player.stageOpen() && player.lyricsOpen()"
                    [track]="active"
                    [coverUrl]="stageHdCoverUrl(active)"
                    [palette]="stagePalette()"
                    layoutMode="video-subtitle"
                    (toggleSubtitleMode)="toggleStageVideoLyricsMode()"
                    (closeLyrics)="player.setLyricsOpen(false)"
                  />
                </div>
              }

              <!-- Subtle preview-iframe reminder ONLY when running inside a sandboxed preview frame (window.self !== window.top) -->
              @if (player.stageOpen() && showStageVideoVisual() && pip.isSandboxedPreview()) {
                <p class="mt-2 text-center text-[11px] font-medium text-white/60 px-2">
                  OS floating PiP requires opening <span class="text-white/85 font-semibold">music.a7guide.click</span> directly in Safari or Chrome.
                </p>
              }

              <!-- Directly Below Artwork / Video: Title, Actions, Thin Scrubber, Transport & Bottom Volume -->
              <div
                class="space-y-2.5 sm:space-y-3"
                [class.hidden]="!player.stageOpen() || (player.lyricsOpen() && (stageLyricsLayoutMode() === 'video-split' || player.stageMode() === 'music'))"
                [class.lg:block]="player.stageOpen() && player.lyricsOpen() && (stageLyricsLayoutMode() === 'video-split' || player.stageMode() === 'music')"
                [class.a7-stage-controls-music]="!showStageVideoVisual()"
                [class.a7-stage-controls-video]="showStageVideoVisual()"
              >
                <!-- Row 1: Title / Artist + Translucent Star & ••• Buttons -->
                <div class="flex items-center justify-between gap-3">
                  <div class="min-w-0 drop-shadow-[0_1px_10px_rgba(0,0,0,0.2)]">
                    <h2 class="font-display text-[17px] sm:text-[19px] font-bold tracking-[-0.02em] truncate text-white leading-snug">
                      {{ active.title }}
                    </h2>
                    <div class="flex items-center gap-1.5 min-w-0 max-w-full text-[14px] sm:text-[15px] text-white/75 leading-snug">
                      <button
                        type="button"
                        (click)="openArtistFromStage(active.artist, active.channelId)"
                        class="hover:text-white hover:underline truncate cursor-pointer focus:outline-none shrink min-w-0 text-left"
                      >
                        {{ active.artist }}
                      </button>
                      @if (hasNavigableAlbum(active.album, active.releaseKind)) {
                        <span class="shrink-0 opacity-65" aria-hidden="true">&mdash;</span>
                        <button
                          type="button"
                          (click)="openAlbumFromStage(active.album!, active.artist, active.albumId)"
                          class="hover:text-white hover:underline truncate cursor-pointer focus:outline-none shrink min-w-0 text-left"
                        >
                          {{ active.album }}
                        </button>
                      } @else if (isSingleTrack(active)) {
                        <span class="shrink-0 opacity-65" aria-hidden="true">&middot;</span>
                        @if (active.albumId && active.album) {
                          <button
                            type="button"
                            (click)="openAlbumFromStage(active.album!, active.artist, active.albumId)"
                            class="hover:text-white hover:underline shrink-0 cursor-pointer focus:outline-none"
                          >
                            Single
                          </button>
                        } @else {
                          <span class="shrink-0 opacity-80">Single</span>
                        }
                      }
                    </div>
                  </div>

                  <div class="flex items-center gap-2 shrink-0">
                    <app-download-button
                      [track]="active"
                      [defaultMode]="player.stageMode() === 'video' ? 'video' : 'audio'"
                      size="sm"
                      tone="glass"
                    />
                    <button
                      type="button"
                      (click)="player.toggleLike(active)"
                      [attr.aria-pressed]="player.isLiked(active.videoId)"
                      aria-label="Favorite song"
                      class="w-8 h-8 rounded-full bg-white/[0.14] hover:bg-white/[0.24] flex items-center justify-center transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                      [class.text-amber-300]="player.isLiked(active.videoId)"
                      [class.text-white]="!player.isLiked(active.videoId)"
                    >
                      <svg class="w-4 h-4" viewBox="0 0 24 24" [attr.fill]="player.isLiked(active.videoId) ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      (click)="openTrackPicker(active)"
                      aria-label="More track options"
                      class="w-8 h-8 rounded-full bg-white/[0.14] hover:bg-white/[0.24] text-white flex items-center justify-center transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                    >
                      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <circle cx="5" cy="12" r="1.7" />
                        <circle cx="12" cy="12" r="1.7" />
                        <circle cx="19" cy="12" r="1.7" />
                      </svg>
                    </button>
                  </div>
                </div>

                <!-- Row 2: Apple Thin Scrubber + Timestamps -->
                <div class="space-y-1.5">
                  <div
                    class="relative w-full rounded-full bg-white/25 transition-[height] duration-150 flex items-center"
                    [class.h-[6px]]="stageScrubHover()"
                    [class.h-[4px]]="!stageScrubHover()"
                    (mouseenter)="stageScrubHover.set(true)"
                    (mouseleave)="stageScrubHover.set(false)"
                  >
                    <div
                      class="h-full rounded-full bg-white pointer-events-none transition-[width] duration-75"
                      [style.width.%]="player.progressPercent()"
                    ></div>
                    <input
                      type="range"
                      min="0"
                      [max]="player.duration()"
                      [value]="player.currentTime()"
                      (input)="onSeekInput($event)"
                      (pointerdown)="stageScrubHover.set(true)"
                      (pointerup)="stageScrubHover.set(false)"
                      (pointercancel)="stageScrubHover.set(false)"
                      aria-label="Seek track"
                      class="absolute -inset-y-3 inset-x-0 w-full opacity-0 cursor-pointer"
                    />
                  </div>
                  <div class="flex justify-between text-[11.5px] font-medium tabular-nums text-white/60">
                    <span>{{ player.formattedCurrentTime() }}</span>
                    <span>{{ player.formattedRemainingTime() }}</span>
                  </div>
                </div>

                <!-- Row 3: Centered Monochrome Transport Controls -->
                <div class="flex items-center justify-between sm:justify-center sm:gap-7">
                  <button
                    type="button"
                    (click)="player.toggleShuffle()"
                    aria-label="Shuffle"
                    class="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                    [class.text-white]="player.shuffle()"
                    [class.opacity-100]="player.shuffle()"
                    [class.text-white/55]="!player.shuffle()"
                  >
                    <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                      <path d="m18 2 4 4-4 4" />
                      <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
                      <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
                      <path d="m18 14 4 4-4 4" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    (click)="player.previous()"
                    aria-label="Previous"
                    class="w-11 h-11 rounded-full hover:bg-white/10 text-white flex items-center justify-center cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                  >
                    <svg class="w-7 h-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M11 18V6l-8.5 6 8.5 6zm.5-6 8.5 6V6l-8.5 6z" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    (click)="player.togglePlay()"
                    [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
                    class="w-13 h-13 rounded-full hover:bg-white/10 text-white flex items-center justify-center transition-transform hover:scale-105 cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                  >
                    @if (player.isPlaying()) {
                      <svg class="w-8.5 h-8.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <rect x="6" y="4" width="4.4" height="16" rx="1.2" />
                        <rect x="13.6" y="4" width="4.4" height="16" rx="1.2" />
                      </svg>
                    } @else {
                      <svg class="w-8.5 h-8.5 ml-1" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M7 4.8v14.4c0 .9 1 1.45 1.78.98l11.2-7.2a1.15 1.15 0 0 0 0-1.96l-11.2-7.2C8 3.35 7 3.9 7 4.8z" />
                      </svg>
                    }
                  </button>

                  <button
                    type="button"
                    (click)="player.next()"
                    aria-label="Next"
                    class="w-11 h-11 rounded-full hover:bg-white/10 text-white flex items-center justify-center cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                  >
                    <svg class="w-7 h-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    (click)="player.cycleRepeat()"
                    aria-label="Repeat"
                    class="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer relative apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                    [class.text-white]="player.repeat() !== 'off'"
                    [class.text-white/55]="player.repeat() === 'off'"
                  >
                    <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="m17 2 4 4-4 4" />
                      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                      <path d="m7 22-4-4 4-4" />
                      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                    </svg>
                    @if (player.repeat() === 'one') {
                      <span class="absolute -bottom-0.5 text-[9px] font-bold">1</span>
                    }
                  </button>
                </div>

                <!-- Row 4: Clean Bottom Volume Slider -->
                <div
                  class="flex items-center gap-3 pt-0.5 text-white/65"
                  (mouseenter)="stageVolumeHover.set(true)"
                  (mouseleave)="stageVolumeHover.set(false)"
                >
                  <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M7 9v6h4l5 5V4l-5 5H7z" />
                  </svg>
                  <div
                    class="relative flex-1 rounded-full bg-white/25 transition-[height] duration-150 flex items-center"
                    [class.h-[6px]]="stageVolumeHover()"
                    [class.h-[4px]]="!stageVolumeHover()"
                  >
                    <div
                      class="h-full rounded-full bg-white/95 pointer-events-none"
                      [style.width.%]="player.muted() ? 0 : player.volume()"
                    ></div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      [value]="player.muted() ? 0 : player.volume()"
                      (input)="onVolumeInput($event)"
                      (pointerdown)="stageVolumeHover.set(true)"
                      (pointerup)="stageVolumeHover.set(false)"
                      (pointercancel)="stageVolumeHover.set(false)"
                      aria-label="Adjust playback volume"
                      class="absolute -inset-y-3 inset-x-0 w-full opacity-0 cursor-pointer"
                    />
                  </div>
                  <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                </div>

                <!-- Row 5: Apple Music / Spotify Bottom Utility Bar (Synced Lyrics + Up Next) -->
                <div class="flex items-center justify-around pt-1">
                  <button
                    type="button"
                    (click)="player.toggleLyrics()"
                    [attr.aria-pressed]="player.lyricsOpen()"
                    aria-label="Toggle synced lyrics"
                    title="Lyrics (L)"
                    class="min-h-[44px] min-w-[44px] px-3.5 rounded-full inline-flex items-center justify-center gap-2 transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/55"
                    [class.bg-white]="player.lyricsOpen()"
                    [class.text-[#111113]]="player.lyricsOpen()"
                    [class.text-white/75]="!player.lyricsOpen()"
                    [class.hover:text-white]="!player.lyricsOpen()"
                    [class.hover:bg-white/12]="!player.lyricsOpen()"
                  >
                    <svg class="w-[19px] h-[19px]" viewBox="0 0 24 24" [attr.fill]="player.lyricsOpen() ? 'currentColor' : 'none'" [attr.stroke]="player.lyricsOpen() ? 'none' : 'currentColor'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      @if (player.lyricsOpen()) {
                        <path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm3 4.5v2h10v-2H7zm0 4v2h7v-2H7z" />
                      } @else {
                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                        <path d="M8 9h8" />
                        <path d="M8 13h5" />
                      }
                    </svg>
                    <span class="text-[12.5px] font-semibold whitespace-nowrap">Lyrics</span>
                  </button>

                  <button
                    type="button"
                    (click)="toggleStageQueueFromStage()"
                    [attr.aria-pressed]="stageQueueOpen() && !player.lyricsOpen()"
                    aria-label="Toggle Up Next queue"
                    class="min-h-[44px] min-w-[44px] px-3.5 rounded-full inline-flex items-center justify-center gap-2 transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-white/55"
                    [class.bg-white]="stageQueueOpen() && !player.lyricsOpen()"
                    [class.text-[#111113]]="stageQueueOpen() && !player.lyricsOpen()"
                    [class.text-white/75]="!(stageQueueOpen() && !player.lyricsOpen())"
                    [class.hover:text-white]="!(stageQueueOpen() && !player.lyricsOpen())"
                    [class.hover:bg-white/12]="!(stageQueueOpen() && !player.lyricsOpen())"
                  >
                    <svg class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <line x1="8" x2="21" y1="6" y2="6" />
                      <line x1="8" x2="21" y1="12" y2="12" />
                      <line x1="8" x2="21" y1="18" y2="18" />
                      <line x1="3" x2="3.01" y1="6" y2="6" />
                      <line x1="3" x2="3.01" y1="12" y2="12" />
                      <line x1="3" x2="3.01" y1="18" y2="18" />
                    </svg>
                    <span class="text-[12.5px] font-semibold whitespace-nowrap">Up Next</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- Spotify / Apple Music Synced Lyrics View (Full-screen on Music, Split Theater on Video Split; unmounted when Subtitle Strip is active) -->
            @if (player.stageOpen() && player.lyricsOpen() && stageLyricsLayoutMode() !== 'video-subtitle') {
              <div
                class="w-full flex flex-col min-h-0"
                [class.flex-1]="stageLyricsLayoutMode() === 'video-split'"
                [class.h-full]="stageLyricsLayoutMode() === 'full'"
                [class.lg:flex-1]="stageLyricsLayoutMode() === 'full'"
                [class.lg:max-w-[700px]]="stageLyricsLayoutMode() === 'full'"
                [class.lg:w-[38%]]="stageLyricsLayoutMode() === 'video-split'"
                [class.xl:w-[36%]]="stageLyricsLayoutMode() === 'video-split'"
                [class.lg:max-w-[460px]]="stageLyricsLayoutMode() === 'video-split'"
                [class.lg:h-[calc(100dvh-100px)]]="true"
              >
                <app-lyrics-overlay-view
                  class="flex-1 min-h-0 flex flex-col"
                  [active]="player.stageOpen() && player.lyricsOpen()"
                  [track]="active"
                  [coverUrl]="stageHdCoverUrl(active)"
                  [palette]="stagePalette()"
                  [layoutMode]="stageLyricsLayoutMode()"
                  (toggleSubtitleMode)="toggleStageVideoLyricsMode()"
                  (closeLyrics)="player.setLyricsOpen(false)"
                />

                <!-- Compact Mobile Thumb-Zone Mini Transport inside Full-Screen Lyrics View -->
                <div class="lg:hidden shrink-0 px-4 pt-2 pb-2 space-y-2.5 border-t border-white/10">
                  <div class="relative w-full h-[4px] rounded-full bg-white/25 flex items-center">
                    <div
                      class="h-full rounded-full bg-white pointer-events-none transition-[width] duration-75"
                      [style.width.%]="player.progressPercent()"
                    ></div>
                    <input
                      type="range"
                      min="0"
                      [max]="player.duration()"
                      [value]="player.currentTime()"
                      (input)="onSeekInput($event)"
                      aria-label="Seek track"
                      class="absolute -inset-y-3 inset-x-0 w-full opacity-0 cursor-pointer"
                    />
                  </div>
                  <div class="flex items-center justify-between gap-3">
                    <span class="text-[11px] font-medium tabular-nums text-white/65 w-11">
                      {{ player.formattedCurrentTime() }}
                    </span>
                    <div class="flex items-center gap-2.5">
                      <button
                        type="button"
                        (click)="player.previous()"
                        aria-label="Previous"
                        class="w-10 h-10 rounded-full hover:bg-white/10 text-white flex items-center justify-center cursor-pointer apple-press"
                      >
                        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d="M11 18V6l-8.5 6 8.5 6zm.5-6 8.5 6V6l-8.5 6z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        (click)="player.togglePlay()"
                        [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
                        class="w-11 h-11 rounded-full bg-white text-[#111113] flex items-center justify-center shadow-md cursor-pointer apple-press"
                      >
                        @if (player.isPlaying()) {
                          <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <rect x="6" y="4" width="4.4" height="16" rx="1.2" />
                            <rect x="13.6" y="4" width="4.4" height="16" rx="1.2" />
                          </svg>
                        } @else {
                          <svg class="w-5 h-5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M7 4.8v14.4c0 .9 1 1.45 1.78.98l11.2-7.2a1.15 1.15 0 0 0 0-1.96l-11.2-7.2C8 3.35 7 3.9 7 4.8z" />
                          </svg>
                        }
                      </button>
                      <button
                        type="button"
                        (click)="player.next()"
                        aria-label="Next"
                        class="w-10 h-10 rounded-full hover:bg-white/10 text-white flex items-center justify-center cursor-pointer apple-press"
                      >
                        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" />
                        </svg>
                      </button>
                    </div>
                    <button
                      type="button"
                      (click)="player.setLyricsOpen(false)"
                      [attr.aria-pressed]="player.lyricsOpen()"
                      aria-label="Return to cover view"
                      class="w-10 h-10 rounded-full bg-white text-[#111113] flex items-center justify-center cursor-pointer apple-press"
                    >
                      <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm3 4.5v2h10v-2H7zm0 4v2h7v-2H7z" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            }

            <!-- Optional Right Translucent Up Next Panel inside Full-Screen Stage -->
            @if (player.stageOpen() && stageQueueOpen() && !player.lyricsOpen()) {
              <aside
                aria-label="Full-screen Up Next"
                class="hidden md:flex flex-col w-[320px] max-h-[72vh] rounded-[22px] bg-black/25 backdrop-blur-2xl border border-white/15 overflow-hidden shadow-2xl"
              >
                <div class="px-5 py-3.5 flex items-center justify-between border-b border-white/10">
                  <h3 class="font-display text-[15px] font-bold text-white">Up Next</h3>
                  <button
                    type="button"
                    (click)="player.clearUpNext()"
                    class="text-xs font-semibold text-white/70 hover:text-white cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
                <div class="flex-1 overflow-y-auto px-2.5 py-2 space-y-0.5 no-scrollbar">
                  @for (track of player.queue(); track track.videoId; let i = $index) {
                    <button
                      type="button"
                      (click)="player.playCollection(player.queue(), i)"
                      class="w-full text-left rounded-[10px] px-2.5 py-2 flex items-center gap-3 hover:bg-white/10 transition-colors cursor-pointer"
                      [class.bg-white/15]="i === player.currentIndex()"
                    >
                      <div class="w-10 h-10 rounded-[7px] overflow-hidden shrink-0">
                        <img
                          [src]="track.thumbnail"
                          [alt]="track.title"
                          loading="lazy"
                          decoding="async"
                          referrerpolicy="no-referrer"
                          class="w-full h-full object-cover"
                          [class.scale-[1.35]]="isLetterboxedThumb(track)"
                        />
                      </div>
                      <div class="flex-1 min-w-0">
                        <p class="text-[13px] font-medium truncate text-white">{{ track.title }}</p>
                        <p class="text-[11.5px] text-white/60 truncate">{{ track.artist }}</p>
                      </div>
                      <span class="text-[11.5px] tabular-nums text-white/55">{{ track.durationLabel }}</span>
                    </button>
                  }
                </div>
              </aside>
            }
          </div>
        </div>
      }

      <!-- ─── TRACK ACTION MODAL (••• Menu: Like, Video, Queue, Playlist) ─── -->
      @if (pickerTrack(); as target) {
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            (click)="pickerTrack.set(null)"
            aria-label="Close track menu"
            class="absolute inset-0 bg-black/45 backdrop-blur-xs"
          ></button>

          <div class="relative z-10 w-full max-w-sm liquid-glass rounded-[24px] p-5 space-y-4">
            <div class="flex items-center gap-3 pb-3 border-b border-black/[0.07] dark:border-white/[0.08]">
              <div class="w-11 h-11 rounded-[8px] overflow-hidden shrink-0">
                <img [src]="target.thumbnail" [alt]="target.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" [class.scale-[1.35]]="isLetterboxedThumb(target)" />
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-[14px] font-semibold truncate">{{ target.title }}</p>
                <p class="text-xs text-[#6e6e73] dark:text-[#98989f] truncate">{{ target.artist }}</p>
              </div>
              <button
                type="button"
                (click)="pickerTrack.set(null)"
                aria-label="Close"
                class="w-7 h-7 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>

            <div class="space-y-1">
              <button
                type="button"
                (click)="goToArtistAndClose(target.artist, target.channelId)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span class="truncate">Go to Artist</span>
                <svg class="w-4 h-4 text-[#FA243C] dark:text-[#FF375F] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
              </button>

              @if (hasNavigableAlbum(target.album, target.releaseKind)) {
                <button
                  type="button"
                  (click)="goToAlbumAndClose(target.album!, target.artist, target.albumId)"
                  class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div class="min-w-0 flex-1">
                    <span class="block leading-tight">Go to Album</span>
                    <span class="block text-[11.5px] text-[#6e6e73] dark:text-[#98989f] truncate mt-0.5">{{ target.album }}</span>
                  </div>
                  <svg class="w-4 h-4 text-[#FA243C] dark:text-[#FF375F] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <circle cx="12" cy="12" r="2.5" />
                  </svg>
                </button>
              } @else if (isSingleTrack(target) && target.albumId && target.album) {
                <button
                  type="button"
                  (click)="goToAlbumAndClose(target.album!, target.artist, target.albumId)"
                  class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div class="min-w-0 flex-1">
                    <span class="block leading-tight">Go to Single</span>
                    <span class="block text-[11.5px] text-[#6e6e73] dark:text-[#98989f] truncate mt-0.5">{{ target.album }}</span>
                  </div>
                  <svg class="w-4 h-4 text-[#FA243C] dark:text-[#FF375F] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <circle cx="12" cy="12" r="2.5" />
                  </svg>
                </button>
              }

              <button
                type="button"
                (click)="toggleLikeAndClose(target)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>{{ player.isLiked(target.videoId) ? 'Remove from Liked Songs' : 'Add to Liked Songs' }}</span>
                <svg
                  class="w-4 h-4"
                  [class.text-[#FA243C]]="player.isLiked(target.videoId)"
                  viewBox="0 0 24 24"
                  [attr.fill]="player.isLiked(target.videoId) ? 'currentColor' : 'none'"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
              </button>

              <button
                type="button"
                (click)="openDownloadOptionsAndClose(target)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between gap-2 cursor-pointer"
              >
                @if (downloads.getJobForTrack(target); as activeDl) {
                  <span class="text-[#FA243C] dark:text-[#FF375F] truncate">
                    Cancel {{ activeDl.mediaKind === 'video' ? 'Video' : 'Music' }} Download ({{ formatDownloadPercent(activeDl.progress) }}%)
                  </span>
                } @else {
                  <span class="truncate">
                    Download (Music / Video)
                  </span>
                }
                <span class="inline-flex items-center gap-1.5 shrink-0">
                  @if (downloads.hasDownloadedAudio(target)) {
                    <span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      Audio
                    </span>
                  }
                  @if (downloads.hasDownloadedVideo(target)) {
                    <span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-[#0071E3]/15 text-[#0071E3] dark:text-[#2997FF]">
                      Video
                    </span>
                  }
                  <svg
                    class="w-4 h-4"
                    [class.text-emerald-500]="downloads.isDownloaded(target)"
                    [class.text-[#FA243C]]="!downloads.isDownloaded(target)"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" x2="12" y1="15" y2="3" />
                  </svg>
                </span>
              </button>

              <button
                type="button"
                (click)="playVideoAndClose(target)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Watch Synced Music Video</span>
                <svg class="w-4 h-4 text-[#0071E3] dark:text-[#2997FF]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polygon points="6 4 20 12 6 20 6 4" />
                </svg>
              </button>

              <button
                type="button"
                (click)="addToQueueAndClose(target)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Add to Up Next</span>
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="8" x2="21" y1="6" y2="6" />
                  <line x1="8" x2="21" y1="12" y2="12" />
                  <line x1="8" x2="21" y1="18" y2="18" />
                </svg>
              </button>

              @for (pl of player.playlists(); track pl.id) {
                <button
                  type="button"
                  (click)="addTrackToExistingPlaylist(pl.id, target)"
                  class="w-full px-3 py-2 rounded-xl text-left text-[13px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
                >
                  <span class="truncate">Add to {{ pl.name }}</span>
                  <span class="text-xs text-[#86868b]">{{ pl.tracks.length }}</span>
                </button>
              }
            </div>

            <form (submit)="createPlaylistWithTrack($event, target)" class="pt-3 border-t border-black/[0.07] dark:border-white/[0.08] flex gap-2">
              <input
                type="text"
                [value]="quickPlaylistName()"
                (input)="onQuickPlaylistInput($event)"
                placeholder="New playlist..."
                class="flex-1 h-9 px-3 rounded-xl text-xs bg-black/[0.05] dark:bg-white/[0.08] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/50"
              />
              <button
                type="submit"
                class="h-9 px-3.5 rounded-xl text-xs font-semibold bg-[#FA243C] text-white cursor-pointer"
              >
                Save
              </button>
            </form>
          </div>
        </div>
      }

      <!-- ─── ALBUM / SINGLE QUICK ACTION MODAL (Apple Liquid Glass) ─── -->
      @if (pickerAlbum(); as alb) {
        <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            (click)="pickerAlbum.set(null)"
            aria-label="Close album menu"
            class="absolute inset-0 bg-black/45 backdrop-blur-xs"
          ></button>

          <div class="relative z-10 w-full max-w-sm liquid-glass rounded-[24px] p-5 space-y-4">
            <div class="flex items-center gap-3 pb-3 border-b border-black/[0.07] dark:border-white/[0.08]">
              <div class="w-11 h-11 rounded-[8px] overflow-hidden shrink-0 bg-black/5 dark:bg-white/10">
                <app-artwork-img
                  [src]="alb.cover"
                  [alt]="alb.title"
                  [fallbackColor]="alb.palette.primary"
                  class="block w-full h-full"
                />
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-[14px] font-semibold truncate">{{ alb.title }}</p>
                <p class="text-xs text-[#6e6e73] dark:text-[#98989f] truncate">
                  {{ alb.artist }}@if (alb.year) { &middot; {{ alb.year }} }
                </p>
              </div>
              <button
                type="button"
                (click)="pickerAlbum.set(null)"
                aria-label="Close"
                class="w-7 h-7 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>

            <div class="space-y-1">
              <button
                type="button"
                (click)="openAlbumFromMenu(alb)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>View Album</span>
                <svg class="w-4 h-4 text-[#FA243C] dark:text-[#FF375F]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>

              <button
                type="button"
                (click)="playAlbumFromMenu(alb)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Play Release</span>
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="6 4 20 12 6 20 6 4" />
                </svg>
              </button>

              <button
                type="button"
                (click)="shuffleAlbumFromMenu(alb)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Shuffle Release</span>
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
                  <path d="m18 2 4 4-4 4" />
                </svg>
              </button>

              <button
                type="button"
                (click)="queueAlbumFromMenu(alb)"
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Add to Up Next</span>
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="8" x2="21" y1="6" y2="6" />
                  <line x1="8" x2="21" y1="12" y2="12" />
                  <line x1="8" x2="21" y1="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      }

      <!-- ─── APPLE LIQUID GLASS DOWNLOAD OPTIONS SHEET (Only Music / Video + Custom Quality / Both) ─── -->
      <app-download-options-modal />

      <!-- ─── OFFLINE LOCAL PC VIDEO CINEMA PLAYER MODAL ─── -->
      @if (activeLocalVideo(); as locVid) {
        <div
          tabindex="-1"
          class="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6 bg-black/80 backdrop-blur-2xl animate-[fadeIn_160ms_ease-out]"
          (click)="closeLocalVideo()"
          (keydown.escape)="closeLocalVideo()"
        >
          <div
            role="dialog"
            aria-modal="true"
            tabindex="-1"
            [attr.aria-label]="'Offline video player for ' + locVid.item.title"
            (click)="$event.stopPropagation()"
            (keydown)="$event.stopPropagation()"
            class="w-full max-w-5xl rounded-[24px] bg-[#111114]/92 ring-1 ring-white/15 shadow-[0_32px_90px_-14px_rgba(0,0,0,0.85)] overflow-hidden text-white"
          >
            <div class="px-5 py-3.5 flex items-center justify-between gap-3 border-b border-white/10">
              <div class="min-w-0">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-[#0071E3]/25 text-[#64B5FF] shrink-0">
                    Offline PC Video
                  </span>
                  <h2 class="font-display text-[15.5px] font-bold truncate">
                    {{ locVid.item.title }}
                  </h2>
                </div>
                <p class="text-[12px] text-white/65 truncate mt-0.5">
                  {{ locVid.item.artist }} &middot; {{ locVid.item.bitrateLabel }} &middot; {{ locVid.item.fileSizeLabel }}
                </p>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                @if (pip.isSupported()) {
                  <button
                    type="button"
                    (click)="pip.togglePictureInPicture(localVideoEl)"
                    [attr.aria-pressed]="pip.isPiPOpen()"
                    aria-label="Float video in Picture-in-Picture"
                    title="Picture-in-Picture"
                    class="h-9 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-semibold transition-colors cursor-pointer"
                    [class.bg-white]="pip.isPiPOpen()"
                    [class.text-[#111114]]="pip.isPiPOpen()"
                    [class.bg-white/10]="!pip.isPiPOpen()"
                    [class.hover:bg-white/20]="!pip.isPiPOpen()"
                    [class.text-white]="!pip.isPiPOpen()"
                  >
                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3" y="4" width="18" height="14" rx="2" />
                      <rect x="11" y="10" width="8" height="6" rx="1" fill="currentColor" stroke="none" />
                    </svg>
                    <span>PiP</span>
                  </button>
                }
                <button
                  type="button"
                  (click)="closeLocalVideo()"
                  aria-label="Close offline video player"
                  class="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                >
                  <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <div class="bg-black flex items-center justify-center">
              <video
                #localVideoEl
                [src]="locVid.url"
                controls
                autoplay
                playsinline
                webkit-playsinline="true"
                class="w-full max-h-[76vh] bg-black focus:outline-none"
              ></video>
            </div>
          </div>
        </div>
      }

      <!-- Non-Intrusive Offline Connectivity Indicator (PWA) -->
      @if (!pwa.isOnline()) {
        <div
          role="status"
          aria-live="polite"
          class="fixed bottom-24 left-4 z-[55] flex items-center gap-2 rounded-full bg-[#16161b]/95 border border-white/15 px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-lg"
        >
          <span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse" aria-hidden="true"></span>
          <span>Offline Mode &middot; Local library ready</span>
        </div>
      }
    </div>
  `,
})
export class ListenPage implements OnInit, OnDestroy {
  private readonly platformId = inject(PLATFORM_ID);
  readonly music = inject(MusicEngine);
  readonly player = inject(PlayerEngine);
  readonly theme = inject(ThemeState);
  readonly cloud = inject(CloudAccountService);
  readonly downloads = inject(LocalDownloadEngine);
  readonly pip = inject(PipController);
  readonly pwa = inject(PwaInstall);

  readonly downloadFilterQuery = signal('');
  readonly downloadMediaFilter = signal<'app_music' | 'imported' | 'video'>('app_music');
  readonly activeLocalVideo = signal<{item: LocalDownloadedTrack; url: string} | null>(null);

  readonly downloadModeOptions: {id: DownloadMediaMode; label: string}[] = [
    {id: 'audio', label: 'Only Music'},
    {id: 'video', label: 'Video & Music'},
  ];

  readonly downloadVideoQualityOptions: {id: DownloadVideoQuality; label: string}[] = [
    {id: 'auto', label: 'Best (Auto)'},
    {id: '2160p', label: '4K'},
    {id: '1440p', label: '2K'},
    {id: '1080p', label: '1080p'},
    {id: '720p', label: '720p'},
    {id: '480p', label: '480p'},
    {id: '360p', label: '360p'},
  ];

  readonly filteredDownloads = computed(() => {
    const q = this.downloadFilterQuery().trim().toLowerCase();
    const kind = this.downloadMediaFilter();
    const list =
      kind === 'video'
        ? this.downloads.downloadedVideos()
        : kind === 'imported'
          ? this.downloads.importedDownloads()
          : this.downloads.appMusicDownloads();
    return list.filter((t) => {
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album ?? '').toLowerCase().includes(q) ||
        (t.bitrateLabel ?? '').toLowerCase().includes(q) ||
        (t.source ?? '').toLowerCase().includes(q)
      );
    });
  });

  private readonly localVideoRef = viewChild<ElementRef<HTMLVideoElement>>('localVideoEl');
  private readonly mainScrollRef = viewChild<ElementRef<HTMLElement>>('mainScroll');

  readonly stageLyricsLayoutMode = computed<'full' | 'video-split' | 'video-subtitle'>(() => {
    if (this.player.stageMode() !== 'video') {
      return 'full';
    }
    return this.player.videoLyricsMode() === 'subtitle' ? 'video-subtitle' : 'video-split';
  });

  readonly showStageVideoVisual = computed(
    () => this.player.stageMode() === 'video' && this.player.stageVideoReady(),
  );

  readonly floatingMiniVideoActive = computed(
    () =>
      !this.player.stageOpen() &&
      this.player.stageMode() === 'video' &&
      this.player.stageVideoReady() &&
      Boolean(this.player.currentTrack()) &&
      !this.pip.isPiPOpen(),
  );

  readonly activeTab = signal<PlayerTab>('new');
  readonly tabHistory = signal<PlayerTab[]>(['new']);
  readonly activePlaylistId = signal<string | null>(null);
  readonly sidebarOpen = signal(false);
  readonly creatingPlaylist = signal(false);
  readonly volumeOpen = signal(false);
  readonly draggingVolume = signal(false);
  readonly scrubberHover = signal(false);
  readonly scrubbing = signal(false);
  readonly pickerTrack = signal<Track | null>(null);
  readonly pickerAlbum = signal<AlbumResult | null>(null);

  readonly searchQuery = signal('');
  readonly searchFilter = signal<SearchFilter>('all');
  readonly searchFocused = signal(false);
  readonly recentSearches = signal<RecentSearchEntry[]>([]);
  readonly newPlaylistName = signal('');
  readonly quickPlaylistName = signal('');

  readonly browseCategories: BrowseCategoryCard[] = [
    {id: 'rai', title: 'Raï & Maghreb', query: 'Algerian Rai hits', gradient: 'linear-gradient(135deg, #FA243C 0%, #C81D4E 100%)'},
    {id: 'hiphop', title: 'Hip-Hop', query: 'Hip-Hop top hits', gradient: 'linear-gradient(135deg, #4B7BF5 0%, #2448B8 100%)'},
    {id: 'pop', title: 'Pop', query: 'Global Pop hits', gradient: 'linear-gradient(135deg, #FF3B8D 0%, #C91E63 100%)'},
    {id: 'electronic', title: 'Electronic', query: 'Electronic Dance hits', gradient: 'linear-gradient(135deg, #12B886 0%, #097A64 100%)'},
    {id: 'rnb', title: 'R&B', query: 'R&B Soul essentials', gradient: 'linear-gradient(135deg, #9B51E0 0%, #5B2896 100%)'},
    {id: 'chill', title: 'Chill', query: 'Chill Lo-Fi evening vibes', gradient: 'linear-gradient(135deg, #00A6FB 0%, #006494 100%)'},
    {id: 'arabic', title: 'Arabic', query: 'Arabic top songs', gradient: 'linear-gradient(135deg, #F59E0B 0%, #C25E00 100%)'},
    {id: 'workout', title: 'Workout', query: 'Workout high energy music', gradient: 'linear-gradient(135deg, #FF5E3A 0%, #D92D20 100%)'},
    {id: 'rock', title: 'Rock', query: 'Alternative Rock classics', gradient: 'linear-gradient(135deg, #475569 0%, #1E293B 100%)'},
    {id: 'afrobeats', title: 'Afrobeats', query: 'Afrobeats top hits', gradient: 'linear-gradient(135deg, #EA580C 0%, #9A3412 100%)'},
  ];

  /** Real-time pixel-extracted atmosphere from the active artist avatar, album cover, or playlist cover */
  readonly artistAtmosphere = signal<ArtistAtmosphere | null>(null);
  readonly albumAtmosphere = signal<ArtistAtmosphere | null>(null);
  readonly playlistAtmosphere = signal<ArtistAtmosphere | null>(null);
  readonly stagePalette = signal<CoverFluidPalette>(createDefaultCoverFluidPalette());
  readonly stageLyricsGradient = computed(() => {
    const p = this.stagePalette();
    return `linear-gradient(155deg, ${p.c1} 0%, ${p.c2} 44%, ${p.c3} 78%, ${p.baseBg} 100%)`;
  });
  readonly stageCoverSrc = signal<string>('');
  readonly stagePrevCoverSrc = signal<string>('');
  readonly stagePrevCoverLetterboxed = signal<boolean>(false);
  readonly stageCoverLetterboxed = signal<boolean>(false);
  readonly stageCoverReady = signal<boolean>(true);
  readonly stageVolumeHover = signal<boolean>(false);
  private stagePrevCoverTimer: ReturnType<typeof setTimeout> | null = null;
  readonly artistInfoOpen = signal(false);
  readonly albumNoteExpanded = signal(false);
  readonly collectionMenuOpen = signal(false);
  readonly copiedArtistLink = signal(false);
  readonly copiedCollectionLink = signal(false);
  readonly favoriteArtists = signal<string[]>([]);
  readonly stageQueueOpen = signal(false);
  readonly stageScrubHover = signal(false);

  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private suggestDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private blurCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedResetTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedCollectionTimer: ReturnType<typeof setTimeout> | null = null;
  private activeArtistRequestSeq = 0;
  private activeAlbumRequestSeq = 0;
  private activePlaylistRequestSeq = 0;

  readonly scrubberActive = computed(() => this.scrubberHover() || this.scrubbing());
  readonly artistThemeActive = computed(
    () =>
      this.activeTab() === 'artist' ||
      this.activeTab() === 'album' ||
      this.activeTab() === 'yt-playlist',
  );
  readonly _notArtistTheme = computed(() => !this.artistThemeActive());
  readonly activeAtmosphere = computed<ArtistAtmosphere>(() => {
    const tab = this.activeTab();
    if (tab === 'album') {
      return this.albumAtmosphere() ?? createDefaultArtistAtmosphere();
    }
    if (tab === 'yt-playlist') {
      return this.playlistAtmosphere() ?? createDefaultArtistAtmosphere();
    }
    return this.artistAtmosphere() ?? createDefaultArtistAtmosphere();
  });

  /**
   * Seamless full-bleed Apple Music frosted atmospheric backdrop spanning the entire top canvas
   * with zero hard side crop, zero horizontal bottom cut-off line, and zero blur-pass lag.
   */
  readonly artistHeroBackdrop = computed(() => {
    const a = this.activeAtmosphere();
    const layers = [
      'radial-gradient(ellipse 98% 50% at 56% -6%, rgba(255, 255, 255, 0.11) 0%, rgba(255, 255, 255, 0.025) 45%, transparent 76%)',
      `radial-gradient(ellipse 84% 60% at 56% 24%, ${a.avatarGlow} 0%, transparent 76%)`,
    ];
    if (a.secondaryGlow) {
      layers.push(`radial-gradient(ellipse 72% 54% at 80% 34%, ${a.secondaryGlow} 0%, transparent 78%)`);
    }
    layers.push(
      `linear-gradient(180deg, ${a.heroTop} 0%, ${a.heroMid} 36%, ${a.canvasBg} 84%, transparent 100%)`,
    );
    return layers.join(', ');
  });

  constructor() {
    // Attach active HTML5 <video> element (Offline PC Video OR Primary Stage H.264 Video) to PipController & PlayerEngine clock
    effect(() => {
      const locVid = this.activeLocalVideo();
      const localEl = this.localVideoRef()?.nativeElement ?? null;
      const directUrl = this.player.stageVideoUrl();
      const directReady = this.player.stageVideoReady();
      const directEl = this.player.stageDirectVideoElement();
      const track = this.player.currentTrack();
      if (!isPlatformBrowser(this.platformId)) return;

      if (locVid && localEl) {
        this.pip.attachVideoElement(localEl, {
          title: locVid.item.title,
          artist: locVid.item.artist,
          coverUrl: locVid.item.thumbnail,
        });
      } else if (directUrl && directReady && directEl && track) {
        this.pip.attachVideoElement(directEl, {
          title: track.title,
          artist: track.artist,
          coverUrl: track.thumbnail,
        });
      } else if (!locVid && (!directUrl || !directReady)) {
        this.pip.attachVideoElement(null);
      }
    });

    effect(() => {
      const track = this.player.currentTrack();
      const rawThumb = track?.thumbnail?.trim() ?? '';
      const hdThumb = track ? this.stageHdCoverUrl(track) : '';
      if (!isPlatformBrowser(this.platformId)) return;

      // 1) Zero-flash HD cover crossfade state
      const prevThumb = untracked(() => this.stageCoverSrc());
      const prevLetterboxed = untracked(() => this.stageCoverLetterboxed());
      const nextLetterboxed = track ? this.isLetterboxedThumb(track) : false;
      if (hdThumb && hdThumb !== prevThumb) {
        if (this.stagePrevCoverTimer !== null) {
          clearTimeout(this.stagePrevCoverTimer);
          this.stagePrevCoverTimer = null;
        }
        if (prevThumb) {
          this.stagePrevCoverSrc.set(prevThumb);
          this.stagePrevCoverLetterboxed.set(prevLetterboxed);
        }
        this.stageCoverSrc.set(hdThumb);
        this.stageCoverLetterboxed.set(nextLetterboxed);
        const probe = new Image();
        probe.referrerPolicy = 'no-referrer';
        probe.src = hdThumb;
        const alreadyReady = probe.complete && probe.naturalWidth > 0;
        this.stageCoverReady.set(alreadyReady);
        if (alreadyReady) {
          this.schedulePrevCoverCleanup();
        }
      }

      if (!track || !rawThumb) return;

      // 2) Instant 0ms liquid color morphing (sync cache HIT -> else immediate seed -> pixel refine)
      const cached = getCachedCoverFluidPalette(rawThumb);
      if (cached) {
        this.stagePalette.set(cached);
      } else {
        this.stagePalette.set(buildInstantCoverFluidPalette(track.palette));
        void extractCoverFluidPalette(rawThumb).then((palette) => {
          if (palette && this.player.currentTrack()?.thumbnail?.trim() === rawThumb) {
            this.stagePalette.set(palette);
          }
        });
      }

      // 3) Pre-warm adjacent tracks' palettes AND 1200px HD display covers so skipping is 0ms
      const q = this.player.queue();
      const idx = this.player.currentIndex();
      if (q.length > 1) {
        const next1 = q[(idx + 1) % q.length];
        const next2 = q[(idx + 2) % q.length];
        const prev1 = q[(idx - 1 + q.length) % q.length];
        if (next1?.thumbnail) prefetchCoverFluidPalette(next1.thumbnail, this.stageHdCoverUrl(next1));
        if (next2?.thumbnail) prefetchCoverFluidPalette(next2.thumbnail, false);
        if (prev1?.thumbnail) prefetchCoverFluidPalette(prev1.thumbnail, this.stageHdCoverUrl(prev1));
      }
    });
  }

  stageHdCoverUrl(track: Track): string {
    return upgradeArtworkToHd(track.thumbnail, 1200);
  }

  upgradeHdUrl(url?: string | null): string {
    return upgradeArtworkToHd(url, 1200);
  }

  private scrollMainToTop(): void {
    const el = this.mainScrollRef()?.nativeElement;
    if (el) {
      el.scrollTo({top: 0, behavior: 'auto'});
    }
  }

  openArtistTopSongs(): void {
    const curr = this.activeTab();
    if (curr !== 'artist-top-songs') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('artist-top-songs');
    this.sidebarOpen.set(false);
    this.scrollMainToTop();
  }

  openArtistAlbums(): void {
    const curr = this.activeTab();
    if (curr !== 'artist-albums') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('artist-albums');
    this.sidebarOpen.set(false);
    this.scrollMainToTop();
  }

  openArtistSingles(): void {
    const curr = this.activeTab();
    if (curr !== 'artist-singles') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('artist-singles');
    this.sidebarOpen.set(false);
    this.scrollMainToTop();
  }

  onStageCoverLoad(url: string): void {
    if (this.stageCoverSrc() === url.trim()) {
      this.stageCoverReady.set(true);
      this.schedulePrevCoverCleanup();
    }
  }

  onSelectStageVideoMode(): void {
    this.player.setStageMode('video');
  }

  openStageFromFloatingVideo(): void {
    this.player.openStage();
  }

  dismissFloatingMiniVideo(event: Event): void {
    event.stopPropagation();
    this.player.setStageMode('music');
  }

  toggleStageVideoLyricsMode(): void {
    const next = this.player.videoLyricsMode() === 'subtitle' ? 'split' : 'subtitle';
    this.player.setVideoLyricsMode(next);
  }

  toggleStageQueueFromStage(): void {
    if (this.player.lyricsOpen()) {
      this.player.setLyricsOpen(false);
      this.stageQueueOpen.set(true);
      return;
    }
    this.stageQueueOpen.set(!this.stageQueueOpen());
  }

  onStageKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      if (this.activeLocalVideo()) {
        event.preventDefault();
        this.closeLocalVideo();
        return;
      }
      if (this.downloads.pickerRequest()) {
        event.preventDefault();
        this.downloads.closePicker();
        return;
      }
    }
    if (!this.player.stageOpen()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (this.player.lyricsOpen()) {
        this.player.setLyricsOpen(false);
      } else {
        this.player.closeStage();
      }
      return;
    }
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return;
    }
    if (event.code === 'Space') {
      event.preventDefault();
      this.player.togglePlay();
    } else if ((event.key === 'l' || event.key === 'L') && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      this.player.toggleLyrics();
    } else if (event.key === 'ArrowRight' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      this.player.next();
    } else if (event.key === 'ArrowLeft' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      this.player.previous();
    }
  }

  private schedulePrevCoverCleanup(): void {
    if (this.stagePrevCoverTimer !== null) {
      clearTimeout(this.stagePrevCoverTimer);
    }
    this.stagePrevCoverTimer = setTimeout(() => {
      this.stagePrevCoverTimer = null;
      this.stagePrevCoverSrc.set('');
    }, 320);
  }

  readonly searchFilters: {id: SearchFilter; label: string}[] = [
    {id: 'all', label: 'Top Results'},
    {id: 'artists', label: 'Artists'},
    {id: 'albums', label: 'Albums'},
    {id: 'songs', label: 'Songs'},
    {id: 'playlists', label: 'Playlists'},
    {id: 'shorts', label: 'Shorts'},
  ];

  readonly activePlaylist = computed<UserPlaylist | null>(() => {
    const id = this.activePlaylistId();
    if (!id) return null;
    return this.player.playlists().find((p) => p.id === id) ?? null;
  });

  private readonly onWindowOnline = (): void => {
    if (this.music.homeStatus() === 'offline') {
      this.retryHomeFeed();
    }
  };

  ngOnInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      window.addEventListener('online', this.onWindowOnline);
      void this.cloud.ensureInitialized();
      try {
        const raw = localStorage.getItem('a7_favorite_artists');
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            this.favoriteArtists.set(parsed.filter((v): v is string => typeof v === 'string'));
          }
        }
        const rawRecent = localStorage.getItem('a7music_recent_searches_v1');
        if (rawRecent) {
          const parsedRecent = JSON.parse(rawRecent) as unknown;
          if (Array.isArray(parsedRecent)) {
            const valid = parsedRecent.filter(
              (r): r is RecentSearchEntry =>
                Boolean(r && typeof r === 'object' && typeof (r as RecentSearchEntry).query === 'string'),
            );
            this.recentSearches.set(valid.slice(0, 8));
          }
        }

        // Hydrate shared deep-link query params directly on root domain (`/?artist=...` or `/?q=...`)
        const sp = new URLSearchParams(window.location.search);
        const sharedArtist = sp.get('artist')?.trim();
        const sharedChannel = sp.get('channelId')?.trim() || undefined;
        const sharedQuery = sp.get('q')?.trim();
        if (sharedArtist) {
          this.openArtist(sharedArtist, sharedChannel);
        } else if (sharedQuery) {
          this.runQuickSearch(sharedQuery);
        }
      } catch {
        // Ignore storage / query read error
      }
    }

    this.retryHomeFeed(false);
  }

  retryHomeFeed(force = true): void {
    void this.music.loadHome(force).then((feed) => {
      if (feed?.quickPicks?.length) {
        this.player.syncQueueCovers(feed.quickPicks);
      }
    });
  }

  ngOnDestroy(): void {
    if (isPlatformBrowser(this.platformId)) {
      window.removeEventListener('online', this.onWindowOnline);
    }
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this.suggestDebounceTimer !== null) {
      clearTimeout(this.suggestDebounceTimer);
      this.suggestDebounceTimer = null;
    }
    if (this.blurCloseTimer !== null) {
      clearTimeout(this.blurCloseTimer);
      this.blurCloseTimer = null;
    }
    if (this.copiedResetTimer !== null) {
      clearTimeout(this.copiedResetTimer);
      this.copiedResetTimer = null;
    }
    if (this.copiedCollectionTimer !== null) {
      clearTimeout(this.copiedCollectionTimer);
      this.copiedCollectionTimer = null;
    }
    if (this.stagePrevCoverTimer !== null) {
      clearTimeout(this.stagePrevCoverTimer);
      this.stagePrevCoverTimer = null;
    }
  }

  /**
   * Crops out YouTube 4:3 black letterbox bars when falling back to hqdefault/sddefault,
   * while rendering verified 600x600 studio album covers and 16:9 HD frames cleanly at 1:1.
   */
  isLetterboxedThumb(track: Track): boolean {
    if (track.isSquareArt) return false;
    return this.isLetterboxedUrl(track.thumbnail, track.isSquareArt);
  }

  isLetterboxedUrl(url: string, isSquareArt?: boolean): boolean {
    if (isSquareArt || !url) return false;
    return url.includes('/hqdefault.jpg') || url.includes('/sddefault.jpg');
  }

  toggleVolumeCapsule(): void {
    this.volumeOpen.update((v) => !v);
  }

  onVolumeMouseLeave(): void {
    if (!this.draggingVolume()) {
      this.volumeOpen.set(false);
    }
  }

  selectTab(tab: PlayerTab): void {
    this.tabHistory.set([tab]);
    this.activeTab.set(tab);
    this.sidebarOpen.set(false);
    if (tab !== 'artist') {
      this.artistInfoOpen.set(false);
    }
  }

  openPlaylist(id: string): void {
    this.activePlaylistId.set(id);
    this.tabHistory.set(['playlist']);
    this.activeTab.set('playlist');
    this.sidebarOpen.set(false);
    this.artistInfoOpen.set(false);
  }

  openArtist(name: string, channelId?: string): void {
    const clean = name.trim();
    if (!clean) return;
    const curr = this.activeTab();
    if (curr !== 'artist') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('artist');
    this.sidebarOpen.set(false);
    this.artistInfoOpen.set(false);
    this.artistAtmosphere.set(null);
    this.scrollMainToTop();

    const requestSeq = ++this.activeArtistRequestSeq;
    void this.music.loadArtistProfile(clean, channelId).then((profile) => {
      if (requestSeq !== this.activeArtistRequestSeq || !profile) return;
      const avatarUrl = profile.artist.avatar || profile.bannerCover;
      if (!avatarUrl) return;
      void extractAvatarAtmosphere(avatarUrl).then((atmosphere) => {
        if (requestSeq === this.activeArtistRequestSeq && atmosphere) {
          this.artistAtmosphere.set(atmosphere);
        }
      });
    });
  }

  openArtistFromStage(name: string, channelId?: string): void {
    this.player.closeStage();
    this.openArtist(name, channelId);
  }

  openAlbumFromStage(title: string, artist: string, collectionId?: string): void {
    this.player.closeStage();
    this.openAlbum(title, artist, collectionId);
  }

  playArtistTop(songs: Track[]): void {
    if (songs.length > 0) {
      this.player.playCollection(songs, 0);
    }
  }

  signInWithGoogle(): void {
    void this.cloud.signInWithGoogle();
  }

  removeSyncedFavoriteArtist(artist: {name: string; avatar?: string; channelId?: string}): void {
    void this.cloud.toggleFavoriteArtist(artist);
  }

  isFavoriteArtist(artist: ArtistResult): boolean {
    if (this.cloud.isSignedIn()) {
      const keys = this.cloud.favoriteArtistKeys();
      return (
        keys.has(normalizeArtistKey(artist.name)) ||
        keys.has(artist.name.toLowerCase()) ||
        (artist.channelId ? keys.has(artist.channelId.toLowerCase()) : false)
      );
    }
    const key = (artist.channelId || artist.name).toLowerCase();
    return this.favoriteArtists().includes(key);
  }

  toggleFavoriteArtist(artist: ArtistResult): void {
    if (this.cloud.isSignedIn()) {
      void this.cloud.toggleFavoriteArtist({
        name: artist.name,
        avatar: artist.avatar,
        channelId: artist.channelId,
      });
      return;
    }
    const key = (artist.channelId || artist.name).toLowerCase();
    this.favoriteArtists.update((list) => {
      const next = list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
      if (isPlatformBrowser(this.platformId)) {
        try {
          localStorage.setItem('a7_favorite_artists', JSON.stringify(next));
        } catch {
          // Ignore quota errors
        }
      }
      return next;
    });
  }

  shareArtist(artist: ArtistResult): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const shareText = artist.channelId
      ? `${window.location.origin}/?artist=${encodeURIComponent(artist.name)}&channelId=${encodeURIComponent(artist.channelId)}`
      : `${window.location.origin}/?artist=${encodeURIComponent(artist.name)}`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareText);
    }
    this.copiedArtistLink.set(true);
    if (this.copiedResetTimer !== null) {
      clearTimeout(this.copiedResetTimer);
    }
    this.copiedResetTimer = setTimeout(() => {
      this.copiedArtistLink.set(false);
      this.copiedResetTimer = null;
    }, 1800);
  }

  isOfficialArtistTier(artist?: ArtistResult): boolean {
    if (!artist) return false;
    return (
      artist.verificationTier === 'official_artist' ||
      artist.channelKind === 'verified_artist' ||
      artist.verificationTier === 'topic_artist' ||
      artist.channelKind === 'topic_artist'
    );
  }

  formatChannelTierBadge(artist: ArtistResult): string {
    if (artist.channelTypeLabel) return artist.channelTypeLabel;
    if (this.isOfficialArtistTier(artist)) return 'Official Artist Channel';
    if (artist.verified) {
      return artist.isStudioOrLabel ? 'Verified Studio / Label' : 'Verified Channel';
    }
    return 'Unofficial / Community Channel';
  }

  formatArtistCardMeta(artist: ArtistResult): string {
    const parts: string[] = [];
    if (artist.channelHandle) parts.push(artist.channelHandle);
    if (artist.subscriberLabel) parts.push(artist.subscriberLabel);
    if (parts.length > 0) return parts.join(' · ');
    return artist.subtitle || this.formatChannelTierBadge(artist);
  }

  formatArtistHeroMeta(artist: ArtistResult): string {
    const parts: string[] = [];
    if (artist.channelHandle) parts.push(artist.channelHandle);
    if (artist.subscriberLabel) parts.push(artist.subscriberLabel);
    parts.push(this.formatChannelTierBadge(artist));
    return parts.join(' · ') || 'Channel';
  }

  formatReleaseDate(releaseDate?: string, fallbackYear?: string): string {
    if (releaseDate) {
      const d = new Date(releaseDate);
      if (!Number.isNaN(d.getTime())) {
        return d
          .toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'})
          .toUpperCase();
      }
    }
    return (fallbackYear || 'NEW RELEASE').toUpperCase();
  }

  formatTrackSubline(track: Track, fallbackArtist: string): string {
    const label = this.hasNavigableAlbum(track.album, track.releaseKind)
      ? track.album!
      : this.isSingleTrack(track)
        ? 'Single'
        : fallbackArtist;
    if (track.releaseYear) {
      return `${label} · ${track.releaseYear}`;
    }
    return label;
  }

  openAlbum(
    title: string,
    artist: string,
    collectionId?: string,
    previewAlbum?: AlbumResult,
  ): void {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    const curr = this.activeTab();
    if (curr !== 'album') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('album');
    this.sidebarOpen.set(false);
    this.albumNoteExpanded.set(false);
    this.collectionMenuOpen.set(false);
    this.albumAtmosphere.set(null);
    this.scrollMainToTop();

    const requestSeq = ++this.activeAlbumRequestSeq;
    if (previewAlbum?.cover) {
      void extractAvatarAtmosphere(previewAlbum.cover).then((atmosphere) => {
        if (requestSeq === this.activeAlbumRequestSeq && atmosphere) {
          this.albumAtmosphere.set(atmosphere);
        }
      });
    }

    void this.music.loadAlbumDetail(cleanTitle, artist, collectionId, previewAlbum).then((detail) => {
      if (requestSeq !== this.activeAlbumRequestSeq || !detail?.album.cover) return;
      void extractAvatarAtmosphere(detail.album.cover).then((atmosphere) => {
        if (requestSeq === this.activeAlbumRequestSeq && atmosphere) {
          this.albumAtmosphere.set(atmosphere);
        }
      });
    });
  }

  openExternalPlaylist(pl: PlaylistResult): void {
    if (!pl?.id && !pl?.title) return;
    const curr = this.activeTab();
    if (curr !== 'yt-playlist') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('yt-playlist');
    this.sidebarOpen.set(false);
    this.albumNoteExpanded.set(false);
    this.collectionMenuOpen.set(false);
    this.playlistAtmosphere.set(null);
    this.scrollMainToTop();

    const requestSeq = ++this.activePlaylistRequestSeq;
    if (pl.cover) {
      void extractAvatarAtmosphere(pl.cover).then((atmosphere) => {
        if (requestSeq === this.activePlaylistRequestSeq && atmosphere) {
          this.playlistAtmosphere.set(atmosphere);
        }
      });
    }

    void this.music.loadPlaylistDetail(pl.id, pl.title, pl.curator, pl).then((detail) => {
      if (requestSeq !== this.activePlaylistRequestSeq || !detail?.playlist.cover) return;
      void extractAvatarAtmosphere(detail.playlist.cover).then((atmosphere) => {
        if (requestSeq === this.activePlaylistRequestSeq && atmosphere) {
          this.playlistAtmosphere.set(atmosphere);
        }
      });
    });
  }

  goBackFromDetail(): void {
    this.collectionMenuOpen.set(false);
    const hist = this.tabHistory();
    if (hist.length > 0) {
      const prev = hist[hist.length - 1];
      this.tabHistory.set(hist.slice(0, -1));
      this.activeTab.set(prev);
    } else {
      this.activeTab.set('search');
    }
  }

  openTopResult(top: TopResultItem): void {
    if (top.kind === 'artist' && top.artist) {
      this.openArtist(top.artist.name, top.artist.channelId);
    } else if (top.kind === 'album' && top.album) {
      this.openAlbum(top.album.title, top.album.artist, top.album.collectionId, top.album);
    } else if (top.kind === 'song' && top.track) {
      this.player.playTrack(top.track, this.music.searchResults());
    }
  }

  playTopResult(top: TopResultItem, songs: Track[]): void {
    if (top.kind === 'song' && top.track) {
      this.player.playTrack(top.track, songs);
    } else if (top.kind === 'artist' && top.artist) {
      if (songs.length > 0) {
        this.player.playCollection(songs, 0);
      } else {
        this.openArtist(top.artist.name, top.artist.channelId);
      }
    } else if (top.kind === 'album' && top.album) {
      void this.music
        .loadAlbumDetail(top.album.title, top.album.artist, top.album.collectionId, top.album)
        .then((detail) => {
          if (detail?.tracks.length) {
            this.player.playCollection(detail.tracks, 0);
          }
        });
    }
  }

  playSearchPlaylist(pl: PlaylistResult): void {
    this.openExternalPlaylist(pl);
  }

  playExternalPlaylist(pl: PlaylistResult): void {
    void this.music.loadPlaylistDetail(pl.id, pl.title, pl.curator, pl).then((detail) => {
      if (detail?.tracks.length) {
        this.player.playCollection(detail.tracks, 0);
      }
    });
  }

  playAlbumCollection(album: AlbumResult): void {
    void this.music
      .loadAlbumDetail(album.title, album.artist, album.collectionId, album)
      .then((detail) => {
        if (detail?.tracks.length) {
          this.player.playCollection(detail.tracks, 0);
        }
      });
  }

  openAlbumMenu(album: AlbumResult): void {
    this.pickerAlbum.set(album);
  }

  openAlbumFromMenu(album: AlbumResult): void {
    this.pickerAlbum.set(null);
    this.openAlbum(album.title, album.artist, album.collectionId, album);
  }

  playAlbumFromMenu(album: AlbumResult): void {
    this.pickerAlbum.set(null);
    this.playAlbumCollection(album);
  }

  shuffleAlbumFromMenu(album: AlbumResult): void {
    this.pickerAlbum.set(null);
    void this.music
      .loadAlbumDetail(album.title, album.artist, album.collectionId, album)
      .then((detail) => {
        if (detail?.tracks.length) {
          this.player.playShuffled(detail.tracks);
        }
      });
  }

  queueAlbumFromMenu(album: AlbumResult): void {
    this.pickerAlbum.set(null);
    void this.music
      .loadAlbumDetail(album.title, album.artist, album.collectionId, album)
      .then((detail) => {
        if (detail?.tracks.length) {
          this.queueCollectionTracks(detail.tracks);
        }
      });
  }

  scrollCarousel(el: HTMLElement | null, dir: number): void {
    if (!el) return;
    const step = Math.max(260, Math.round(el.clientWidth * 0.72));
    el.scrollBy({left: dir * step, behavior: 'smooth'});
  }

  hasDistinctTrackArtist(trackArtist: string, albumArtist: string): boolean {
    const cleanTrack = trackArtist.trim().toLowerCase();
    const cleanAlbum = albumArtist.trim().toLowerCase();
    return Boolean(cleanTrack && cleanAlbum && cleanTrack !== cleanAlbum);
  }

  queueCollectionTracks(tracks: Track[]): void {
    for (const track of tracks) {
      this.player.addToQueue(track);
    }
  }

  shareCollection(title: string, extra?: string): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const query = extra ? `${title} ${extra}` : title;
    const shareText = `${window.location.origin}/?q=${encodeURIComponent(query.trim())}`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareText);
    }
    this.copiedCollectionLink.set(true);
    if (this.copiedCollectionTimer !== null) {
      clearTimeout(this.copiedCollectionTimer);
    }
    this.copiedCollectionTimer = setTimeout(() => {
      this.copiedCollectionLink.set(false);
      this.copiedCollectionTimer = null;
    }, 1800);
  }

  playVideoTrack(track: Track, list: Track[]): void {
    this.player.playTrack(track, list);
    this.player.openStage('video');
  }

  isActiveTrack(idOrVideoId: string): boolean {
    const cur = this.player.currentTrack();
    if (!cur) return false;
    return cur.videoId === idOrVideoId || cur.id === idOrVideoId;
  }

  isTrackActive(track: Track): boolean {
    const cur = this.player.currentTrack();
    if (!cur) return false;
    return cur.id === track.id || cur.videoId === track.videoId;
  }

  hasNavigableAlbum(album?: string, releaseKind?: ReleaseKind): boolean {
    if (releaseKind === 'single' || releaseKind === 'standalone' || releaseKind === 'playlist') {
      return false;
    }
    const clean = (album ?? '').trim();
    if (!clean) return false;
    return !/^(youtube music|a7 music|single|unknown album)$/i.test(clean);
  }

  isSingleTrack(track: Track): boolean {
    if (track.releaseKind === 'single') return true;
    return /^single$/i.test((track.album ?? '').trim());
  }

  openBestNewSongs(): void {
    const curr = this.activeTab();
    if (curr !== 'new-songs-all') {
      this.tabHistory.update((hist) => [...hist.slice(-5), curr]);
    }
    this.activeTab.set('new-songs-all');
    this.sidebarOpen.set(false);
    this.scrollMainToTop();
  }

  playAlbumQuick(alb: AlbumResult): void {
    void this.music
      .loadAlbumDetail(alb.title, alb.artist, alb.collectionId, alb)
      .then((detail) => {
        if (detail?.tracks?.length) {
          this.player.playCollection(detail.tracks, 0);
        } else {
          this.openAlbum(alb.title, alb.artist, alb.collectionId, alb);
        }
      });
  }

  findMoodMixById(id?: string): MoodMixCard | null {
    if (!id) return null;
    return this.music.homeFeed().moodMixes?.find((m) => m.id === id) ?? null;
  }

  openMoodMix(mix: MoodMixCard): void {
    this.openExternalPlaylist({
      id: mix.id,
      title: mix.title,
      curator: 'A7 Music Editorial',
      cover: '',
      trackCount: 18,
      query: mix.query,
      palette: {
        primary: mix.colors[0],
        secondary: mix.colors[1],
        glow: mix.colors[2],
        accent: mix.colors[0],
      },
    });
  }

  playMoodMix(mix: MoodMixCard): void {
    void this.music.fetchRadio(mix.query, 'hits').then((tracks) => {
      if (tracks.length > 0) {
        this.player.playCollection(tracks, 0);
      }
    });
  }

  topResultCards(res: StructuredSearchResponse): TopResultItem[] {
    if (res.topResults && res.topResults.length > 0) {
      return res.topResults.slice(0, 6);
    }
    return res.topResult ? [res.topResult] : [];
  }

  splitQueryHighlight(
    suggestion: string,
    rawInput: string,
  ): {before: string; match: string; after: string} {
    const q = rawInput.trim().toLowerCase();
    if (!q) return {before: '', match: suggestion, after: ''};
    const idx = suggestion.toLowerCase().indexOf(q);
    if (idx < 0) return {before: '', match: suggestion, after: ''};
    return {
      before: suggestion.slice(0, idx),
      match: suggestion.slice(idx, idx + q.length),
      after: suggestion.slice(idx + q.length),
    };
  }

  onSearchFocus(): void {
    if (this.blurCloseTimer !== null) {
      clearTimeout(this.blurCloseTimer);
      this.blurCloseTimer = null;
    }
    this.searchFocused.set(true);
    const q = this.searchQuery().trim();
    if (q.length >= 1) {
      void this.music.suggestSearch(q);
    }
  }

  onSearchBlur(): void {
    if (this.blurCloseTimer !== null) {
      clearTimeout(this.blurCloseTimer);
    }
    this.blurCloseTimer = setTimeout(() => {
      this.blurCloseTimer = null;
      this.searchFocused.set(false);
    }, 140);
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    const val = target.value;
    this.searchQuery.set(val);
    this.searchFocused.set(true);

    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this.suggestDebounceTimer !== null) {
      clearTimeout(this.suggestDebounceTimer);
      this.suggestDebounceTimer = null;
    }

    const trimmed = val.trim();
    if (!trimmed) {
      void this.music.suggestSearch('');
      void this.music.searchStructured('');
      return;
    }

    // Ultra-fast Liquid Glass autocomplete (110ms)
    this.suggestDebounceTimer = setTimeout(() => {
      this.suggestDebounceTimer = null;
      void this.music.suggestSearch(trimmed);
    }, 110);

    // Full structured grid updates automatically after a brief pause (420ms)
    if (trimmed.length >= 2) {
      this.searchDebounceTimer = setTimeout(() => {
        this.searchDebounceTimer = null;
        this.searchFilter.set('all');
        void this.music.searchStructured(trimmed);
      }, 420);
    }
  }

  clearSearch(): void {
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this.suggestDebounceTimer !== null) {
      clearTimeout(this.suggestDebounceTimer);
      this.suggestDebounceTimer = null;
    }
    this.searchQuery.set('');
    this.searchFilter.set('all');
    void this.music.suggestSearch('');
    void this.music.searchStructured('');
  }

  selectSuggestionQuery(query: string): void {
    const clean = query.trim();
    if (!clean) return;
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.searchQuery.set(clean);
    this.searchFocused.set(false);
    this.searchFilter.set('all');
    this.recordRecentSearch({query: clean, kind: 'query'});
    void this.music.searchStructured(clean);
  }

  selectSuggestionEntity(item: SearchSuggestEntity): void {
    this.searchFocused.set(false);
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }

    if (item.kind === 'artist') {
      this.recordRecentSearch({query: item.title, kind: 'artist', image: item.image});
      this.openArtist(item.title);
      return;
    }

    if (item.kind === 'album') {
      this.recordRecentSearch({query: item.title, kind: 'query', image: item.image});
      this.openAlbum(item.title, item.artist, item.collectionId);
      return;
    }

    // Song entity: play immediately if track ready, otherwise resolve top match & play seamlessly
    this.recordRecentSearch({query: item.title, kind: 'query', image: item.image});
    if (item.track) {
      this.player.playTrack(item.track);
      return;
    }
    const q = `${item.title} ${item.artist}`.trim();
    this.searchQuery.set(item.title);
    this.searchFilter.set('all');
    void this.music.searchStructured(q).then((res) => {
      if (res && res.songs.length > 0) {
        this.player.playTrack(res.songs[0], res.songs);
      }
    });
  }

  openSearchArtist(artist: ArtistResult): void {
    this.recordRecentSearch({
      query: artist.name,
      kind: 'artist',
      image: artist.avatar || undefined,
      channelId: artist.channelId,
    });
    this.openArtist(artist.name, artist.channelId);
  }

  openRecentSearch(entry: RecentSearchEntry): void {
    if (entry.kind === 'artist') {
      this.openArtist(entry.query, entry.channelId);
    } else {
      this.runQuickSearch(entry.query);
    }
  }

  removeRecentSearch(query: string, event: Event): void {
    event.stopPropagation();
    this.recentSearches.update((list) => {
      const next = list.filter((r) => r.query.toLowerCase() !== query.toLowerCase());
      this.persistRecentSearches(next);
      return next;
    });
  }

  clearRecentSearches(): void {
    this.recentSearches.set([]);
    this.persistRecentSearches([]);
  }

  private recordRecentSearch(entry: RecentSearchEntry): void {
    const clean = entry.query.trim();
    if (!clean) return;
    this.recentSearches.update((list) => {
      const filtered = list.filter((r) => r.query.toLowerCase() !== clean.toLowerCase());
      const next = [{...entry, query: clean}, ...filtered].slice(0, 8);
      this.persistRecentSearches(next);
      return next;
    });
  }

  private persistRecentSearches(entries: RecentSearchEntry[]): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem('a7music_recent_searches_v1', JSON.stringify(entries));
    } catch {
      // Ignore storage quota errors
    }
  }

  onNewPlaylistInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.newPlaylistName.set(target.value);
  }

  onQuickPlaylistInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.quickPlaylistName.set(target.value);
  }

  submitSearch(event: Event): void {
    event.preventDefault();
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this.suggestDebounceTimer !== null) {
      clearTimeout(this.suggestDebounceTimer);
      this.suggestDebounceTimer = null;
    }
    const q = this.searchQuery().trim();
    if (!q) return;
    this.searchFocused.set(false);
    this.activeTab.set('search');
    this.searchFilter.set('all');
    this.sidebarOpen.set(false);
    this.recordRecentSearch({query: q, kind: 'query'});
    void this.music.searchStructured(q);
  }

  runQuickSearch(query: string): void {
    const clean = query.trim();
    if (!clean) return;
    this.searchQuery.set(clean);
    this.searchFocused.set(false);
    this.searchFilter.set('all');
    this.activeTab.set('search');
    this.recordRecentSearch({query: clean, kind: 'query'});
    void this.music.searchStructured(clean);
  }

  startStation(station: RadioStation): void {
    void this.music.fetchRadio(station.query, station.mood).then((tracks) => {
      if (tracks.length) {
        this.player.playCollection(tracks, 0);
      }
    });
  }

  onSeekInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.player.seekTo(Number(input.value));
  }

  onVolumeInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.player.setVolume(Number(input.value));
  }

  createNewPlaylist(event: Event): void {
    event.preventDefault();
    const name = this.newPlaylistName().trim();
    if (!name) return;
    this.newPlaylistName.set('');
    this.creatingPlaylist.set(false);
    void this.player.createPlaylist(name).then((pl) => {
      if (pl) {
        this.openPlaylist(pl.id);
      }
    });
  }

  removePlaylist(playlistId: string): void {
    this.player.deletePlaylist(playlistId);
    this.activeTab.set('new');
  }

  openTrackPicker(track: Track): void {
    this.pickerTrack.set(track);
    // Lazily resolve studio album metadata if this track hasn't been enriched yet
    if (!track.albumId && !track.releaseKind && !this.hasNavigableAlbum(track.album)) {
      const vid = track.videoId;
      void this.music.resolveCover(track).then((cov) => {
        if (!cov) return;
        const upgraded: Track = {
          ...track,
          thumbnail: cov.artworkUrl ? upgradeArtworkToHd(cov.artworkUrl, 1200) : track.thumbnail,
          artworkSource: cov.artworkSource ?? track.artworkSource,
          isSquareArt: cov.isSquareArt ?? track.isSquareArt,
          album: cov.album ?? track.album,
          albumId: cov.albumId ?? track.albumId,
          releaseKind: cov.releaseKind ?? track.releaseKind,
        };
        if (this.pickerTrack()?.videoId === vid) {
          this.pickerTrack.set(upgraded);
        }
        this.player.syncQueueCovers([upgraded]);
      });
    }
  }

  goToArtistAndClose(artistName: string, channelId?: string): void {
    this.pickerTrack.set(null);
    this.player.closeStage();
    this.openArtist(artistName, channelId);
  }

  goToAlbumAndClose(albumTitle: string, artistName: string, collectionId?: string): void {
    this.pickerTrack.set(null);
    this.player.closeStage();
    this.openAlbum(albumTitle, artistName, collectionId);
  }

  toggleLikeAndClose(track: Track): void {
    this.player.toggleLike(track);
    this.pickerTrack.set(null);
  }

  openDownloadOptionsAndClose(track: Track): void {
    this.pickerTrack.set(null);
    const activeJob = this.downloads.getJobForTrack(track);
    if (activeJob) {
      this.downloads.cancelDownload(track, activeJob.jobId);
      return;
    }
    this.downloads.requestDownload(track, {forceOptions: true});
  }

  openCompanionDownloadOptions(item: LocalDownloadedTrack): void {
    const playable = this.downloads.toPlayableTrack(item);
    const nextMode: DownloadMediaMode = item.mediaKind === 'video' ? 'audio' : 'video';
    this.downloads.requestDownload(playable, {defaultMode: nextMode, forceOptions: true});
  }

  closeLocalVideo(): void {
    const prev = this.activeLocalVideo();
    this.pip.attachVideoElement(null);
    this.activeLocalVideo.set(null);
    if (prev?.url) {
      this.downloads.revokePlaybackObjectUrl(prev.url);
    }
  }

  onDownloadFilterInput(event: Event): void {
    this.downloadFilterQuery.set((event.target as HTMLInputElement).value);
  }

  formatDownloadPercent(progress: number): number {
    return Math.min(100, Math.max(0, Math.round((progress || 0) * 100)));
  }

  playDownloadedItem(item: LocalDownloadedTrack): void {
    if (item.mediaKind === 'video') {
      void this.downloads.getLocalMediaUrlForRecord(item).then((source) => {
        const url = source?.objectUrl;
        if (url) {
          if (this.player.isPlaying()) {
            this.player.togglePlay();
          }
          this.activeLocalVideo.set({item, url});
        } else {
          // Browser fallback mode without File System Access: open video stage
          const playable = this.downloads.toPlayableTrack(item);
          this.player.playTrack(playable);
          this.player.openStage('video');
        }
      });
      return;
    }
    const audioItems = this.filteredDownloads().filter((d) => (d.mediaKind ?? 'audio') === 'audio');
    const playableList = audioItems.map((d) => this.downloads.toPlayableTrack(d));
    const target = playableList.find((t) => t.id === item.id) ?? this.downloads.toPlayableTrack(item);
    this.player.playTrack(target, playableList);
  }

  playAllDownloads(shuffled: boolean): void {
    const playableList = this.downloads
      .downloadedAudio()
      .map((d) => this.downloads.toPlayableTrack(d));
    if (playableList.length === 0) return;
    if (shuffled) {
      this.player.playShuffled(playableList);
    } else {
      this.player.playCollection(playableList, 0);
    }
  }

  onSmartDownloadCompleted(kind: 'audio' | 'video'): void {
    this.downloadMediaFilter.set(kind === 'video' ? 'video' : 'imported');
  }

  playVideoAndClose(track: Track): void {
    this.player.playTrack(track);
    this.player.openStage('video');
    this.pickerTrack.set(null);
  }

  addToQueueAndClose(track: Track): void {
    this.player.addToQueue(track);
    this.pickerTrack.set(null);
  }

  addTrackToExistingPlaylist(playlistId: string, track: Track): void {
    this.player.addTrackToPlaylist(playlistId, track);
    this.pickerTrack.set(null);
  }

  createPlaylistWithTrack(event: Event, track: Track): void {
    event.preventDefault();
    const name = this.quickPlaylistName().trim();
    if (!name) return;
    this.quickPlaylistName.set('');
    this.pickerTrack.set(null);
    void this.player.createPlaylist(name, track);
  }
}

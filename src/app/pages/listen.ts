import {isPlatformBrowser} from '@angular/common';
import {
  AfterViewInit,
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
  viewChild,
} from '@angular/core';
import {RouterLink} from '@angular/router';

import {
  ArtistAtmosphere,
  CoverFluidPalette,
  createDefaultArtistAtmosphere,
  createDefaultCoverFluidPalette,
  extractAvatarAtmosphere,
  extractCoverFluidPalette,
} from '../core/color-extractor';
import {MusicEngine} from '../core/music-engine';
import {
  AlbumResult,
  ArtistResult,
  PlaylistResult,
  RadioStation,
  TopResultItem,
  Track,
  UserPlaylist,
} from '../core/music-models';
import {PlayerEngine} from '../core/player-engine';
import {ThemeState} from '../core/theme';
import {AppIcon} from '../shared/app-icon';
import {ArtworkImg} from '../shared/artwork-img';

type PlayerTab =
  | 'new'
  | 'home'
  | 'radio'
  | 'search'
  | 'artist'
  | 'album'
  | 'yt-playlist'
  | 'recent'
  | 'liked'
  | 'playlist';

type SearchFilter = 'all' | 'artists' | 'albums' | 'songs' | 'playlists';

@Component({
  selector: 'app-listen-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, AppIcon, ArtworkImg],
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
          class="fixed inset-0 z-40 bg-black/35 lg:hidden"
        ></button>
      }

      <!-- ─── 1. CLEAN APPLE MUSIC LEFT SIDEBAR (Adapts smoothly to Artist Avatar Atmosphere!) ─── -->
      <aside
        class="fixed lg:relative top-0 left-0 z-50 lg:z-20 h-screen w-[240px] shrink-0 border-r flex flex-col transition-[transform,background-color,border-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] lg:translate-x-0"
        [class.bg-[var(--player-sidebar-bg)]]="_notArtistTheme()"
        [class.border-black/[0.06]]="_notArtistTheme()"
        [class.dark:border-white/[0.08]]="_notArtistTheme()"
        [class.border-white/[0.1]]="artistThemeActive()"
        [class.text-white]="artistThemeActive()"
        [style.backgroundColor]="artistThemeActive() ? activeAtmosphere().sidebarBg : null"
        [class.translate-x-0]="sidebarOpen()"
        [class.-translate-x-full]="!sidebarOpen()"
      >
        <!-- Brand Header -->
        <div class="px-5 pt-5 pb-4 flex items-center justify-between gap-2">
          <button
            type="button"
            (click)="selectTab('new')"
            class="flex items-center gap-2.5 cursor-pointer focus-visible:outline-none"
          >
            <app-icon size="sm" />
            <span
              class="font-display text-[17px] font-bold tracking-[-0.02em] transition-colors"
              [class.text-[#1d1d1f]]="_notArtistTheme()"
              [class.dark:text-white]="_notArtistTheme()"
              [class.text-white]="artistThemeActive()"
            >
              A7 Music
            </span>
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

        <!-- Primary Navigation -->
        <div class="flex-1 overflow-y-auto px-3 pb-6 space-y-6 no-scrollbar">
          <nav aria-label="Discover" class="space-y-0.5">
            <button
              type="button"
              (click)="selectTab('search')"
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14.5px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/55"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'search'"
              [class.dark:bg-white/[0.09]]="_notArtistTheme() && activeTab() === 'search'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'search'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'search'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.dark:text-[#d1d1d6]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.dark:hover:bg-white/[0.05]]="_notArtistTheme() && activeTab() !== 'search'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#0071E3]]="_notArtistTheme()"
                [class.dark:text-[#2997FF]]="_notArtistTheme()"
                [class.text-[#60a5fa]]="artistThemeActive()"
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
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14.5px] font-medium transition-colors cursor-pointer"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'home'"
              [class.dark:bg-white/[0.09]]="_notArtistTheme() && activeTab() === 'home'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'home'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'home'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.dark:text-[#d1d1d6]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.dark:hover:bg-white/[0.05]]="_notArtistTheme() && activeTab() !== 'home'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#0071E3]]="_notArtistTheme()"
                [class.dark:text-[#2997FF]]="_notArtistTheme()"
                [class.text-[#60a5fa]]="artistThemeActive()"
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
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14.5px] font-medium transition-colors cursor-pointer"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'new'"
              [class.dark:bg-white/[0.09]]="_notArtistTheme() && activeTab() === 'new'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'new'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'new'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.dark:text-[#d1d1d6]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.dark:hover:bg-white/[0.05]]="_notArtistTheme() && activeTab() !== 'new'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#0071E3]]="_notArtistTheme()"
                [class.dark:text-[#2997FF]]="_notArtistTheme()"
                [class.text-[#60a5fa]]="artistThemeActive()"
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
              class="w-full flex items-center gap-3 px-3 py-2 rounded-[10px] text-[14.5px] font-medium transition-colors cursor-pointer"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'radio'"
              [class.dark:bg-white/[0.09]]="_notArtistTheme() && activeTab() === 'radio'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'radio'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'radio'"
              [class.text-[#3a3a3c]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.dark:text-[#d1d1d6]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.dark:hover:bg-white/[0.05]]="_notArtistTheme() && activeTab() !== 'radio'"
              [class.text-white/85]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <svg
                class="w-[18px] h-[18px] shrink-0"
                [class.text-[#0071E3]]="_notArtistTheme()"
                [class.dark:text-[#2997FF]]="_notArtistTheme()"
                [class.text-[#60a5fa]]="artistThemeActive()"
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

          <!-- Guest Library -->
          <div class="space-y-0.5">
            <p
              class="px-3 pb-1 text-[11px] font-semibold tracking-tight"
              [class.text-[#86868b]]="_notArtistTheme()"
              [class.text-white/50]="artistThemeActive()"
            >
              Library
            </p>

            <button
              type="button"
              (click)="selectTab('recent')"
              class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'recent'"
              [class.dark:bg-white/[0.09]]="_notArtistTheme() && activeTab() === 'recent'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'recent'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'recent'"
              [class.text-[#515154]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.dark:text-[#b4b4bd]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.dark:hover:bg-white/[0.05]]="_notArtistTheme() && activeTab() !== 'recent'"
              [class.text-white/80]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <span class="flex items-center gap-2.5 truncate">
                <svg class="w-4 h-4 shrink-0 text-[#FA243C] dark:text-[#FF375F]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
              class="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-[10px] text-[13.5px] font-medium transition-colors cursor-pointer"
              [class.bg-black/[0.06]]="_notArtistTheme() && activeTab() === 'liked'"
              [class.dark:bg-white/[0.09]]="_notArtistTheme() && activeTab() === 'liked'"
              [class.text-[#1d1d1f]]="_notArtistTheme() && activeTab() === 'liked'"
              [class.dark:text-white]="_notArtistTheme() && activeTab() === 'liked'"
              [class.text-[#515154]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.dark:text-[#b4b4bd]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.hover:bg-black/[0.04]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.dark:hover:bg-white/[0.05]]="_notArtistTheme() && activeTab() !== 'liked'"
              [class.text-white/80]="artistThemeActive()"
              [class.hover:bg-white/[0.09]]="artistThemeActive()"
            >
              <span class="flex items-center gap-2.5 truncate">
                <svg class="w-4 h-4 shrink-0 text-[#FA243C] dark:text-[#FF375F]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
          </div>

          <!-- Playlists -->
          <div class="space-y-1">
            <div class="px-3 flex items-center justify-between">
              <p
                class="text-[11px] font-semibold tracking-tight"
                [class.text-[#86868b]]="_notArtistTheme()"
                [class.text-white/50]="artistThemeActive()"
              >
                Playlists
              </p>
              <button
                type="button"
                (click)="creatingPlaylist.set(!creatingPlaylist())"
                aria-label="Create new playlist"
                class="w-6 h-6 rounded-md flex items-center justify-center text-[#FA243C] dark:text-[#FF375F] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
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

        <!-- Sidebar Bottom Controls & Portal Links -->
        <div
          class="px-4 py-3.5 border-t space-y-3 transition-colors"
          [class.border-black/[0.06]]="_notArtistTheme()"
          [class.dark:border-white/[0.08]]="_notArtistTheme()"
          [class.border-white/[0.1]]="artistThemeActive()"
        >
          <button
            type="button"
            (click)="theme.toggleTheme()"
            class="w-full flex items-center justify-between px-3 py-2 rounded-[10px] text-[13px] font-medium transition-colors cursor-pointer apple-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            [class.text-[#515154]]="_notArtistTheme()"
            [class.dark:text-[#b4b4bd]]="_notArtistTheme()"
            [class.hover:bg-black/[0.04]]="_notArtistTheme()"
            [class.dark:hover:bg-white/[0.06]]="_notArtistTheme()"
            [class.text-white/85]="artistThemeActive()"
            [class.hover:bg-white/[0.09]]="artistThemeActive()"
          >
            <span>{{ theme.isDark() ? 'Light Appearance' : 'Dark Appearance' }}</span>
            @if (theme.isDark()) {
              <svg class="w-4 h-4 text-amber-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
              <svg class="w-4 h-4 text-[#0071E3]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            }
          </button>

          <div
            class="px-1 flex items-center justify-between text-[12px]"
            [class.text-[#86868b]]="_notArtistTheme()"
            [class.text-white/55]="artistThemeActive()"
          >
            <a routerLink="/" class="hover:opacity-100 transition-colors">Overview</a>
            <a routerLink="/privacy" class="hover:opacity-100 transition-colors">Privacy</a>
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
            <span class="font-display text-[17px] font-bold tracking-tight">A7 Music</span>
          </div>

          <div class="flex items-center gap-1">
            <button
              type="button"
              (click)="selectTab('search')"
              aria-label="Search"
              class="w-9 h-9 rounded-full flex items-center justify-center text-[#0071E3] dark:text-[#2997FF] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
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
                <svg class="w-4 h-4 text-amber-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
                <svg class="w-4 h-4 text-[#0071E3]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                </svg>
              }
            </button>
          </div>
        </header>

        <!-- Scrollable Content Canvas (Album art glides smoothly behind the floating Liquid Glass capsule) -->
        <main class="flex-1 overflow-y-auto px-5 sm:px-8 lg:px-10 pt-6 lg:pt-9 pb-36">
          <div class="max-w-[1280px] mx-auto space-y-11">
            @switch (activeTab()) {
              <!-- ═══ NEW VIEW ═══ -->
              @case ('new') {
                <div class="space-y-11 page-enter">
                  <!-- Best New Songs (3-Column Borderless Hairline Grid) -->
                  <section aria-labelledby="best-new-songs-heading" class="space-y-3.5">
                    <button
                      type="button"
                      (click)="player.playCollection(music.homeFeed().quickPicks)"
                      class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-white cursor-pointer"
                    >
                      <span id="best-new-songs-heading">Best New Songs</span>
                      <svg class="w-5 h-5 text-[#86868b] group-hover:translate-x-0.5 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </button>

                    <div
                      class="grid grid-cols-1 md:grid-cols-2 gap-x-8"
                      [class.xl:grid-cols-3]="!player.queueOpen()"
                      [class.2xl:grid-cols-3]="player.queueOpen()"
                    >
                      @for (track of music.homeFeed().quickPicks.slice(0, 12); track track.videoId) {
                        <div
                          class="group flex items-center gap-3 py-2 border-b border-black/[0.07] dark:border-white/[0.08]"
                        >
                          <button
                            type="button"
                            (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                            class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 bg-black/5 dark:bg-white/10 cursor-pointer"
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

                          <div class="flex-1 min-w-0">
                            <button
                              type="button"
                              (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                              class="block w-full text-left cursor-pointer"
                            >
                              <p
                                class="text-[14px] font-medium truncate leading-snug"
                                [class.text-[#FA243C]]="isActiveTrack(track.videoId)"
                                [class.dark:text-[#FF375F]]="isActiveTrack(track.videoId)"
                                [class.text-[#1d1d1f]]="!isActiveTrack(track.videoId)"
                                [class.dark:text-[#f5f5f7]]="!isActiveTrack(track.videoId)"
                              >
                                {{ track.title }}
                              </p>
                            </button>
                            <button
                              type="button"
                              (click)="openArtist(track.artist, track.channelId)"
                              class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate leading-snug cursor-pointer"
                            >
                              {{ track.artist }}
                            </button>
                          </div>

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

                  <!-- Clean Borderless Album / Music Grids -->
                  @for (shelf of music.homeFeed().shelves; track shelf.id) {
                    <section class="space-y-4">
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
                        @for (track of shelf.tracks; track track.videoId) {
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

                              <div class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"></div>

                              <button
                                type="button"
                                (click)="player.playTrack(track, shelf.tracks)"
                                [attr.aria-label]="'Play ' + track.title"
                                class="absolute bottom-2.5 left-2.5 w-8 h-8 rounded-full bg-white/85 dark:bg-black/75 backdrop-blur-md text-[#1d1d1f] dark:text-white flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 transition-all hover:scale-105 cursor-pointer"
                                [class.opacity-100]="isActiveTrack(track.videoId)"
                              >
                                <svg class="w-3.5 h-3.5 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  @if (isActiveTrack(track.videoId) && player.isPlaying()) {
                                    <rect x="6" y="4" width="4" height="16" rx="1" />
                                    <rect x="14" y="4" width="4" height="16" rx="1" />
                                  } @else {
                                    <polygon points="6 4 20 12 6 20 6 4" />
                                  }
                                </svg>
                              </button>

                              <button
                                type="button"
                                (click)="openTrackPicker(track)"
                                [attr.aria-label]="'More options for ' + track.title"
                                class="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/75 cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <circle cx="5" cy="12" r="1.7" />
                                  <circle cx="12" cy="12" r="1.7" />
                                  <circle cx="19" cy="12" r="1.7" />
                                </svg>
                              </button>
                            </div>

                            <div class="min-w-0 px-0.5">
                              <p
                                class="text-[13.5px] font-medium truncate leading-snug"
                                [class.text-[#FA243C]]="isActiveTrack(track.videoId)"
                                [class.dark:text-[#FF375F]]="isActiveTrack(track.videoId)"
                                [class.text-[#1d1d1f]]="!isActiveTrack(track.videoId)"
                                [class.dark:text-[#f5f5f7]]="!isActiveTrack(track.videoId)"
                              >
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

                  <!-- Clean Radio Row -->
                  <section aria-labelledby="radio-strip-heading" class="space-y-4">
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

              <!-- ═══ HOME VIEW ═══ -->
              @case ('home') {
                <div class="space-y-11 page-enter">
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3">
                    <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Home</h1>
                  </div>

                  <section aria-label="Top Picks" class="space-y-4">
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
                      <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Recently Played</h2>
                      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-6">
                        @for (track of player.recentlyPlayed().slice(0, 5); track track.videoId) {
                          <article class="group flex flex-col gap-2">
                            <button
                              type="button"
                              (click)="player.playTrack(track, player.recentlyPlayed())"
                              class="relative aspect-square rounded-[12px] overflow-hidden shadow-sm cursor-pointer"
                            >
                              <img
                                [src]="track.thumbnail"
                                [alt]="track.title"
                                loading="lazy"
                                decoding="async"
                                referrerpolicy="no-referrer"
                                class="w-full h-full object-cover transition-transform duration-300"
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
                    </section>
                  }

                  <section class="space-y-4">
                    <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Recommended Essentials</h2>
                    <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-x-5 gap-y-6">
                      @for (track of music.homeFeed().quickPicks; track track.videoId) {
                        <article class="group flex flex-col gap-2">
                          <button
                            type="button"
                            (click)="player.playTrack(track, music.homeFeed().quickPicks)"
                            class="relative aspect-square rounded-[12px] overflow-hidden shadow-sm cursor-pointer"
                          >
                            <img
                              [src]="track.thumbnail"
                              [alt]="track.title"
                              loading="lazy"
                              decoding="async"
                              referrerpolicy="no-referrer"
                              class="w-full h-full object-cover transition-transform duration-300"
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
                  </section>
                </div>
              }

              <!-- ═══ RADIO VIEW ═══ -->
              @case ('radio') {
                <div class="space-y-8 page-enter">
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

              <!-- ═══ STRUCTURED APPLE MUSIC SEARCH VIEW ═══ -->
              @case ('search') {
                <div class="space-y-8 page-enter">
                  <div class="border-b border-black/[0.07] dark:border-white/[0.08] pb-3">
                    <h1 class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em]">Search</h1>
                  </div>

                  <!-- Instant Debounced Search Input -->
                  <form (submit)="submitSearch($event)" class="max-w-2xl flex gap-2.5">
                    <div class="relative flex-1">
                      <svg
                        class="w-4.5 h-4.5 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#86868b] pointer-events-none"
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
                      <input
                        type="search"
                        [value]="searchQuery()"
                        (input)="onSearchInput($event)"
                        placeholder="Artists, songs, albums, or playlists"
                        class="w-full h-11 pl-10 pr-10 rounded-[12px] text-[15px] bg-black/[0.05] dark:bg-white/[0.08] border border-transparent focus:border-[#0071E3] focus:bg-transparent focus:outline-none transition-colors"
                      />
                      @if (searchQuery().length > 0) {
                        <button
                          type="button"
                          (click)="clearSearch()"
                          aria-label="Clear search"
                          class="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-[#86868b] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                        >
                          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
                            <path d="M18 6 6 18" />
                            <path d="m6 6 12 12" />
                          </svg>
                        </button>
                      }
                    </div>
                    <button
                      type="submit"
                      class="px-5 h-11 rounded-[12px] text-[14px] font-semibold bg-[#FA243C] hover:bg-[#e51f36] text-white transition-colors cursor-pointer shrink-0"
                    >
                      Search
                    </button>
                  </form>

                  <!-- Clean Empty Search State (Zero Hardcoded / Fake Artists) -->
                  @if (!music.structuredSearch() && !music.searching()) {
                    <div class="py-12 max-w-md space-y-2">
                      <p class="font-display text-[19px] font-semibold tracking-[-0.02em] text-[#1d1d1f] dark:text-white">
                        Search YouTube Music &amp; Official Artists
                      </p>
                      <p class="text-[14px] text-[#6e6e73] dark:text-[#98989f] leading-relaxed">
                        Type any artist name, YouTube channel, song, or album to browse verified channels, real avatars, and complete discographies.
                      </p>
                    </div>
                  }

                  <!-- Loading Skeleton -->
                  @if (music.searching()) {
                    <div class="space-y-8 animate-pulse">
                      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6">
                        <div class="lg:col-span-5 h-44 rounded-[20px] bg-black/[0.06] dark:bg-white/[0.07]"></div>
                        <div class="lg:col-span-7 space-y-3">
                          @for (n of [1, 2, 3, 4]; track n) {
                            <div class="flex items-center gap-3 py-1.5">
                              <div class="w-11 h-11 rounded-[7px] bg-black/[0.08] dark:bg-white/[0.08]"></div>
                              <div class="flex-1 space-y-2">
                                <div class="h-3.5 w-44 rounded bg-black/[0.08] dark:bg-white/[0.08]"></div>
                                <div class="h-3 w-28 rounded bg-black/[0.05] dark:bg-white/[0.05]"></div>
                              </div>
                            </div>
                          }
                        </div>
                      </div>
                      <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-5">
                        @for (n of [1, 2, 3, 4, 5, 6]; track n) {
                          <div class="space-y-2.5 flex flex-col items-center">
                            <div class="w-full aspect-square rounded-full bg-black/[0.07] dark:bg-white/[0.08]"></div>
                            <div class="h-3 w-20 rounded bg-black/[0.07] dark:bg-white/[0.08]"></div>
                          </div>
                        }
                      </div>
                    </div>
                  } @else if (music.structuredSearch(); as res) {
                    @if (res.songs.length === 0 && res.artists.length === 0 && res.albums.length === 0) {
                      <p class="text-sm text-[#6e6e73] dark:text-[#98989f] py-8">
                        No results found for &ldquo;{{ res.query }}&rdquo;.
                      </p>
                    } @else {
                      <!-- Category Filter Pills -->
                      <div class="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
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

                      <!-- TOP RESULT + TOP SONGS SPOTLIGHT (All view) -->
                      @if (searchFilter() === 'all' && (res.topResult || res.songs.length > 0)) {
                        <section class="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
                          @if (res.topResult; as top) {
                            <div class="lg:col-span-5 space-y-3">
                              <h2 class="font-display text-[19px] font-bold tracking-[-0.02em]">Top Result</h2>
                              <div
                                class="group relative rounded-[20px] p-5 bg-black/[0.035] dark:bg-white/[0.05] hover:bg-black/[0.055] dark:hover:bg-white/[0.08] border border-black/[0.06] dark:border-white/[0.08] transition-all flex items-center gap-4"
                              >
                                <button
                                  type="button"
                                  (click)="openTopResult(top)"
                                  class="relative w-24 h-24 sm:w-28 sm:h-28 overflow-hidden shrink-0 shadow-md bg-black/10 dark:bg-white/10 cursor-pointer"
                                  [class.rounded-full]="top.kind === 'artist'"
                                  [class.rounded-[14px]]="top.kind !== 'artist'"
                                >
                                  @if (top.image) {
                                    <img
                                      [src]="top.image"
                                      [alt]="top.title"
                                      decoding="async"
                                      referrerpolicy="no-referrer"
                                      class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                                      [class.scale-[1.35]]="isLetterboxedUrl(top.image, top.isSquareArt)"
                                    />
                                  }
                                </button>

                                <div class="flex-1 min-w-0 space-y-1.5">
                                  <button
                                    type="button"
                                    (click)="openTopResult(top)"
                                    class="block max-w-full text-left cursor-pointer"
                                  >
                                    <div class="flex items-center gap-1.5 min-w-0">
                                      <h3 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] truncate">
                                        {{ top.title }}
                                      </h3>
                                      @if (top.verified) {
                                        @if (isOfficialArtistTier(top.artist) || top.verificationTier === 'official_artist') {
                                          <svg class="w-4.5 h-4.5 text-[#0071E3] dark:text-[#2997FF] shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-label="Official Artist Channel">
                                            <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
                                          </svg>
                                        } @else {
                                          <svg class="w-4.5 h-4.5 text-[#0071E3] dark:text-[#2997FF] shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-label="Verified Channel">
                                            <path d="M12 2 14.9 4.2l3.6-.3 1.1 3.4 3 2-1.1 3.4 1.1 3.4-3 2-1.1 3.4-3.6-.3L12 22l-2.9-2.2-3.6.3-1.1-3.4-3-2 1.1-3.4-1.1-3.4 3-2 1.1-3.4 3.6.3L12 2zm-1.2 13.4 5.7-5.7-1.4-1.4-4.3 4.3-2-2-1.4 1.4 3.4 3.4z" />
                                          </svg>
                                        }
                                      }
                                    </div>
                                    <p class="text-[13.5px] text-[#6e6e73] dark:text-[#98989f] truncate">
                                      {{ top.subtitle }}
                                    </p>
                                    @if (top.channelTypeLabel) {
                                      <p class="text-[11.5px] font-medium text-[#6e6e73] dark:text-[#98989f]/90 truncate">
                                        {{ top.channelTypeLabel }}
                                      </p>
                                    }
                                  </button>

                                  <div class="pt-1 flex items-center gap-2">
                                    <button
                                      type="button"
                                      (click)="playTopResult(top, res.songs)"
                                      class="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#FA243C] hover:bg-[#e51f36] text-white text-[12.5px] font-semibold shadow-sm transition-colors cursor-pointer"
                                    >
                                      <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <polygon points="6 4 20 12 6 20 6 4" />
                                      </svg>
                                      <span>Play</span>
                                    </button>
                                    @if (top.kind === 'artist' || top.kind === 'album') {
                                      <button
                                        type="button"
                                        (click)="openTopResult(top)"
                                        class="px-3.5 py-1.5 rounded-full text-[12.5px] font-semibold bg-black/[0.06] dark:bg-white/[0.1] hover:bg-black/[0.1] dark:hover:bg-white/[0.16] transition-colors cursor-pointer"
                                      >
                                        {{ top.kind === 'artist' ? 'View Artist' : 'View Album' }}
                                      </button>
                                    }
                                  </div>
                                </div>
                              </div>
                            </div>
                          }

                          @if (res.songs.length > 0) {
                            <div class="lg:col-span-7 space-y-3">
                              <div class="flex items-center justify-between">
                                <h2 class="font-display text-[19px] font-bold tracking-[-0.02em]">Songs</h2>
                                @if (res.songs.length > 4) {
                                  <button
                                    type="button"
                                    (click)="searchFilter.set('songs')"
                                    class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                                  >
                                    See All
                                  </button>
                                }
                              </div>
                              <div class="divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                                @for (track of res.songs.slice(0, 4); track track.videoId) {
                                  <div class="group flex items-center gap-3 py-2">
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
                                        class="block w-full text-left cursor-pointer"
                                      >
                                        <p
                                          class="text-[14px] font-medium truncate"
                                          [class.text-[#FA243C]]="isActiveTrack(track.videoId)"
                                          [class.dark:text-[#FF375F]]="isActiveTrack(track.videoId)"
                                        >
                                          {{ track.title }}
                                        </p>
                                      </button>
                                      <button
                                        type="button"
                                        (click)="openArtist(track.artist, track.channelId)"
                                        class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] dark:hover:text-[#FF375F] hover:underline truncate cursor-pointer"
                                      >
                                        {{ track.artist }}
                                      </button>
                                    </div>
                                    <span class="text-xs tabular-nums text-[#86868b] hidden sm:inline">{{ track.durationLabel }}</span>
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
                            </div>
                          }
                        </section>
                      }

                      <!-- ARTISTS SECTION (Apple Circular Portraits + Verified Disambiguation) -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'artists') && res.artists.length > 0) {
                        <section class="space-y-4">
                          <div class="flex items-center justify-between">
                            <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Artists</h2>
                            @if (searchFilter() === 'all' && res.artists.length > 6) {
                              <button
                                type="button"
                                (click)="searchFilter.set('artists')"
                                class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                              >
                                See All
                              </button>
                            }
                          </div>

                          <div
                            class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-5 gap-y-6"
                            [class.xl:grid-cols-6]="!player.queueOpen()"
                            [class.2xl:grid-cols-6]="player.queueOpen()"
                          >
                            @for (artist of searchFilter() === 'all' ? res.artists.slice(0, 6) : res.artists; track artist.id) {
                              <button
                                type="button"
                                (click)="openArtist(artist.name, artist.channelId)"
                                class="group flex flex-col items-center text-center gap-2.5 cursor-pointer"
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
                                      <p class="text-[14px] font-semibold truncate text-[#1d1d1f] dark:text-white group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">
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
                                    <p class="text-[12px] text-[#6e6e73] dark:text-[#98989f] truncate">
                                      {{ formatArtistCardMeta(artist) }}
                                    </p>
                                    <p class="text-[11px] text-[#86868b] dark:text-[#8e8e93] truncate">
                                      {{ formatChannelTierBadge(artist) }}
                                    </p>
                                  </div>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- ALBUMS SECTION (Square Studio Covers -> Album Detail Screen) -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'albums') && res.albums.length > 0) {
                        <section class="space-y-4">
                          <div class="flex items-center justify-between">
                            <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Albums</h2>
                            @if (searchFilter() === 'all' && res.albums.length > 5) {
                              <button
                                type="button"
                                (click)="searchFilter.set('albums')"
                                class="text-[13px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:underline cursor-pointer"
                              >
                                See All
                              </button>
                            }
                          </div>

                          <div
                            class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-5 gap-y-6"
                            [class.xl:grid-cols-5]="!player.queueOpen()"
                            [class.2xl:grid-cols-5]="player.queueOpen()"
                          >
                            @for (album of searchFilter() === 'all' ? res.albums.slice(0, 5) : res.albums; track album.id) {
                              <article class="group flex flex-col gap-2">
                                <button
                                  type="button"
                                  (click)="openAlbum(album.title, album.artist, album.collectionId, album)"
                                  class="relative aspect-square rounded-[12px] overflow-hidden bg-black/5 dark:bg-white/10 shadow-[0_2px_10px_rgba(0,0,0,0.08)] dark:shadow-[0_6px_18px_rgba(0,0,0,0.45)] cursor-pointer"
                                >
                                  <app-artwork-img
                                    [src]="album.cover"
                                    [alt]="album.title"
                                    [fallbackColor]="album.palette.primary"
                                    class="block w-full h-full transition-transform duration-300 group-hover:scale-[1.03]"
                                  />
                                </button>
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
                        </section>
                      }

                      <!-- PLAYLISTS SECTION -->
                      @if ((searchFilter() === 'all' || searchFilter() === 'playlists') && res.playlists.length > 0) {
                        <section class="space-y-4">
                          <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Playlists</h2>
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

                      <!-- FULL SONGS GRID (Songs filter or expanded) -->
                      @if (searchFilter() === 'songs' && res.songs.length > 0) {
                        <section class="space-y-3">
                          <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Songs</h2>
                          <div
                            class="grid grid-cols-1 md:grid-cols-2 gap-x-8"
                            [class.xl:grid-cols-3]="!player.queueOpen()"
                            [class.2xl:grid-cols-3]="player.queueOpen()"
                          >
                            @for (track of res.songs; track track.videoId) {
                              <div class="group flex items-center gap-3 py-2 border-b border-black/[0.07] dark:border-white/[0.08]">
                                <button
                                  type="button"
                                  (click)="player.playTrack(track, res.songs)"
                                  class="relative w-11 h-11 rounded-[7px] overflow-hidden shrink-0 cursor-pointer"
                                >
                                  <app-artwork-img
                                    [src]="track.thumbnail"
                                    [alt]="track.title"
                                    [fallbackColor]="track.palette.primary"
                                    [letterboxed]="isLetterboxedThumb(track)"
                                    class="block w-full h-full"
                                  />
                                </button>
                                <div class="flex-1 min-w-0">
                                  <button
                                    type="button"
                                    (click)="player.playTrack(track, res.songs)"
                                    class="block w-full text-left cursor-pointer"
                                  >
                                    <p
                                      class="text-[14px] font-medium truncate"
                                      [class.text-[#FA243C]]="isActiveTrack(track.videoId)"
                                    >
                                      {{ track.title }}
                                    </p>
                                  </button>
                                  <button
                                    type="button"
                                    (click)="openArtist(track.artist, track.channelId)"
                                    class="block max-w-full text-left text-[12.5px] text-[#6e6e73] dark:text-[#98989f] hover:text-[#FA243C] hover:underline truncate cursor-pointer"
                                  >
                                    {{ track.artist }}
                                  </button>
                                </div>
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

                      <!-- MUSIC VIDEOS SECTION (All view) -->
                      @if (searchFilter() === 'all' && res.videos.length > 0) {
                        <section class="space-y-4">
                          <h2 class="font-display text-[20px] font-bold tracking-[-0.02em]">Music Videos</h2>
                          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                            @for (video of res.videos.slice(0, 4); track video.videoId) {
                              <button
                                type="button"
                                (click)="playVideoTrack(video, res.videos)"
                                class="group text-left flex flex-col gap-2 cursor-pointer"
                              >
                                <div class="relative aspect-video rounded-[12px] overflow-hidden bg-black/10 dark:bg-white/10 shadow-sm">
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
                                </div>
                                <div class="min-w-0 px-0.5">
                                  <p class="text-[13.5px] font-medium truncate">{{ video.title }}</p>
                                  <p class="text-[12.5px] text-[#6e6e73] dark:text-[#98989f] truncate">{{ video.artist }}</p>
                                </div>
                              </button>
                            }
                          </div>
                        </section>
                      }
                    }
                  }
                </div>
              }

              <!-- ═══ APPLE MUSIC AVATAR-REACTIVE ARTIST PROFILE SCREEN ═══ -->
              @case ('artist') {
                <div class="-mx-5 sm:-mx-8 lg:-mx-10 -mt-6 lg:-mt-9 page-enter text-white">
                  @if (music.loadingArtist()) {
                    <!-- Seamless Atmospheric Skeleton -->
                    <div
                      class="px-5 sm:px-8 lg:px-12 pt-8 pb-16 min-h-[540px] flex flex-col justify-between"
                      [style.background]="artistHeroGradient()"
                    >
                      <div class="flex items-center justify-between">
                        <button
                          type="button"
                          (click)="goBackFromDetail()"
                          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md border border-white/15 text-[13.5px] font-semibold text-white cursor-pointer"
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
                    <!-- 1. FULL-BLEED AVATAR-REACTIVE APPLE MUSIC HERO -->
                    <section
                      class="relative overflow-hidden px-5 sm:px-8 lg:px-12 pt-6 sm:pt-8 pb-12 sm:pb-14 transition-[background] duration-500"
                      [style.background]="artistHeroGradient()"
                    >
                      <!-- Subtle Ambient Organic Depth Aura from Real Avatar -->
                      @if (profile.artist.avatar) {
                        <img
                          [src]="profile.artist.avatar"
                          alt=""
                          aria-hidden="true"
                          referrerpolicy="no-referrer"
                          class="pointer-events-none select-none absolute inset-x-0 -top-24 mx-auto w-[540px] h-[540px] object-cover rounded-full blur-[110px] opacity-30 saturate-150"
                        />
                      }
                      <div
                        class="pointer-events-none absolute inset-0"
                        [style.background]="artistHeroGlowOverlay()"
                      ></div>

                      <div class="relative z-10 max-w-[1220px] mx-auto">
                        <!-- Top Floating Utility Controls (Left Back Pill + Right Share & ••• Capsule) -->
                        <div class="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            (click)="goBackFromDetail()"
                            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] backdrop-blur-md border border-white/[0.18] text-[13.5px] font-semibold text-white transition-colors cursor-pointer"
                          >
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m15 18-6-6 6-6" />
                            </svg>
                            <span>Back</span>
                          </button>

                          <div class="inline-flex items-center rounded-full bg-white/[0.12] backdrop-blur-md border border-white/[0.18] p-1 gap-0.5">
                            <button
                              type="button"
                              (click)="shareArtist(profile.artist)"
                              [attr.aria-label]="'Share ' + profile.artist.name"
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer"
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
                              class="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/[0.15] transition-colors cursor-pointer"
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
                        <div class="pt-7 sm:pt-9 flex flex-col items-center text-center">
                          <div class="relative mb-6">
                            <div
                              class="w-44 h-44 sm:w-52 sm:h-52 rounded-full overflow-hidden ring-1 ring-white/25 shadow-[0_28px_72px_-12px_rgba(0,0,0,0.65)] bg-white/10"
                            >
                              @if (profile.artist.avatar) {
                                <img
                                  [src]="profile.artist.avatar"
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
                    <div class="px-5 sm:px-8 lg:px-12 pt-4 pb-20 max-w-[1300px] mx-auto space-y-12">
                      <!-- LATEST RELEASE + TOP SONGS (Side-by-Side Apple Music Layout) -->
                      @if (profile.latestRelease || profile.topSongs.length > 0) {
                        <section class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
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
                                  (click)="player.playCollection(profile.topSongs, 0)"
                                  class="group inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white cursor-pointer"
                                >
                                  <span>Top Songs</span>
                                  <svg class="w-5 h-5 text-white/50 group-hover:translate-x-0.5 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m9 18 6-6-6-6" />
                                  </svg>
                                </button>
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

                              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-8">
                                @for (track of profile.topSongs; track track.videoId) {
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

                                    <button
                                      type="button"
                                      (click)="player.playTrack(track, profile.topSongs)"
                                      class="flex-1 min-w-0 text-left cursor-pointer"
                                    >
                                      <div class="flex items-center gap-1.5 min-w-0">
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
                                      </div>
                                      <p class="text-[12.5px] text-white/60 truncate leading-snug">
                                        {{ formatTrackSubline(track, profile.artist.name) }}
                                      </p>
                                    </button>

                                    <span class="text-xs tabular-nums text-white/50 hidden sm:inline">
                                      {{ track.durationLabel }}
                                    </span>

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
                        <section class="space-y-4">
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

                      <!-- ALBUMS (Apple Music Horizontal Carousel + Floating Edge Chevrons) -->
                      @if (profile.albums.length > 0) {
                        <section class="space-y-4">
                          <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            Albums
                          </h2>
                          <div class="relative group/rail">
                            <div
                              #artistAlbumsRail
                              class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                                class="hidden sm:flex absolute left-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistAlbumsRail, 1)"
                                aria-label="Scroll albums right"
                                class="hidden sm:flex absolute right-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- SINGLES & EPs (Apple Music Horizontal Carousel + Floating Edge Chevrons) -->
                      @if (profile.singles.length > 0) {
                        <section class="space-y-4">
                          <div class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            <h2>Singles &amp; EPs</h2>
                            <svg class="w-5 h-5 text-white/55" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #artistSinglesRail
                              class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                                class="hidden sm:flex absolute left-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistSinglesRail, 1)"
                                aria-label="Scroll singles right"
                                class="hidden sm:flex absolute right-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- APPEARS ON (Verified Features & Collaborations Carousel) -->
                      @if (profile.appearsOn.length > 0) {
                        <section class="space-y-4">
                          <div class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            <h2>Appears On</h2>
                            <svg class="w-5 h-5 text-white/55" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #artistAppearsRail
                              class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                                class="hidden sm:flex absolute left-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistAppearsRail, 1)"
                                aria-label="Scroll collaborations right"
                                class="hidden sm:flex absolute right-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- MUSIC VIDEOS (Widescreen 16:9 Horizontal Carousel with Floating Edge Chevrons + Hover Play & •••) -->
                      @if (profile.musicVideos.length > 0) {
                        <section class="space-y-4">
                          <div class="inline-flex items-center gap-1 font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            <h2>Music Videos</h2>
                            <svg class="w-5 h-5 text-white/55" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </div>

                          <div class="relative group/rail">
                            <div
                              #artistMvRail
                              class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                                class="hidden sm:flex absolute left-1.5 top-[34%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistMvRail, 1)"
                                aria-label="Scroll music videos right"
                                class="hidden sm:flex absolute right-1.5 top-[34%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                            }
                          </div>
                        </section>
                      }

                      <!-- ARTIST PLAYLISTS (Horizontal Carousel + Floating Edge Chevrons) -->
                      @if (profile.playlists.length > 0) {
                        <section class="space-y-4">
                          <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                            Artist Playlists
                          </h2>
                          <div class="relative group/rail">
                            <div
                              #artistPlaylistsRail
                              class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                                class="hidden sm:flex absolute left-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <path d="m15 18-6-6 6-6" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                (click)="scrollCarousel(artistPlaylistsRail, 1)"
                                aria-label="Scroll playlists right"
                                class="hidden sm:flex absolute right-1.5 top-[38%] -translate-y-1/2 z-10 w-8 h-12 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-white items-center justify-center shadow-lg opacity-0 group-hover/rail:opacity-100 transition-opacity cursor-pointer"
                              >
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
                    <div class="px-5 sm:px-8 lg:px-12 pt-10 pb-20 space-y-6">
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
                        Could not load this artist&rsquo;s YouTube channel right now. Please try searching again.
                      </p>
                    </div>
                  }
                </div>
              }

              <!-- ═══ APPLE MUSIC COVER-REACTIVE ALBUM DETAIL SCREEN ═══ -->
              @case ('album') {
                <div class="-mx-5 sm:-mx-8 lg:-mx-10 -mt-6 lg:-mt-9 page-enter text-white">
                  @if (music.loadingAlbum() && !music.albumDetail()) {
                    <div
                      class="px-5 sm:px-8 lg:px-12 pt-8 pb-16 space-y-8 animate-pulse"
                      [style.background]="artistHeroGradient()"
                    >
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md border border-white/15 text-[13.5px] font-semibold text-white cursor-pointer apple-press"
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
                    <!-- Cover-Reactive Full-Bleed Apple Music Album Hero -->
                    <section
                      class="relative overflow-hidden px-5 sm:px-8 lg:px-12 pt-6 sm:pt-8 pb-8 sm:pb-10 transition-[background] duration-500"
                      [style.background]="artistHeroGradient()"
                    >
                      @if (detail.album.cover) {
                        <img
                          [src]="detail.album.cover"
                          alt=""
                          aria-hidden="true"
                          referrerpolicy="no-referrer"
                          class="pointer-events-none select-none absolute -top-24 left-12 w-[520px] h-[520px] object-cover rounded-full blur-[120px] opacity-35 saturate-150"
                        />
                      }

                      <div class="relative z-10 max-w-[1220px] mx-auto space-y-7">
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
                    <div class="px-5 sm:px-8 lg:px-12 pt-2 pb-20 max-w-[1220px] mx-auto space-y-11">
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
                                class="group grid grid-cols-[36px_1fr_56px_36px] items-center gap-3 px-2.5 py-2.5 rounded-[10px] hover:bg-white/[0.07] transition-colors"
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

                      <!-- Album-Bound Music Videos Horizontal Carousel -->
                      @if (detail.musicVideos.length > 0) {
                        <section class="space-y-4">
                          <div class="flex items-center justify-between">
                            <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              Music Videos
                            </h2>
                            @if (detail.musicVideos.length > 3) {
                              <div class="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  (click)="scrollCarousel(albumMvRail, -1)"
                                  aria-label="Scroll music videos left"
                                  class="w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white/85 cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m15 18-6-6 6-6" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  (click)="scrollCarousel(albumMvRail, 1)"
                                  aria-label="Scroll music videos right"
                                  class="w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white/85 cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m9 18 6-6-6-6" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>

                          <div
                            #albumMvRail
                            class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                        </section>
                      }

                      <!-- More by [Artist] Horizontal Carousel -->
                      @if (detail.moreByArtist.length > 0) {
                        <section class="space-y-4">
                          <div class="flex items-center justify-between">
                            <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              More by {{ detail.album.artist }}
                            </h2>
                            @if (detail.moreByArtist.length > 4) {
                              <div class="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  (click)="scrollCarousel(moreArtistRail, -1)"
                                  aria-label="Scroll more releases left"
                                  class="w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white/85 cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m15 18-6-6 6-6" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  (click)="scrollCarousel(moreArtistRail, 1)"
                                  aria-label="Scroll more releases right"
                                  class="w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white/85 cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m9 18 6-6-6-6" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>

                          <div
                            #moreArtistRail
                            class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                        </section>
                      }
                    </div>
                  } @else {
                    <div class="px-5 sm:px-8 lg:px-12 pt-10 pb-20 space-y-6">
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

              <!-- ═══ APPLE MUSIC COVER-REACTIVE EXTERNAL YOUTUBE PLAYLIST SCREEN ═══ -->
              @case ('yt-playlist') {
                <div class="-mx-5 sm:-mx-8 lg:-mx-10 -mt-6 lg:-mt-9 page-enter text-white">
                  @if (music.loadingPlaylist() && !music.playlistDetail()) {
                    <div
                      class="px-5 sm:px-8 lg:px-12 pt-8 pb-16 space-y-8 animate-pulse"
                      [style.background]="artistHeroGradient()"
                    >
                      <button
                        type="button"
                        (click)="goBackFromDetail()"
                        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md border border-white/15 text-[13.5px] font-semibold text-white cursor-pointer apple-press"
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
                    <section
                      class="relative overflow-hidden px-5 sm:px-8 lg:px-12 pt-6 sm:pt-8 pb-8 sm:pb-10 transition-[background] duration-500"
                      [style.background]="artistHeroGradient()"
                    >
                      @if (pDetail.playlist.cover) {
                        <img
                          [src]="pDetail.playlist.cover"
                          alt=""
                          aria-hidden="true"
                          referrerpolicy="no-referrer"
                          class="pointer-events-none select-none absolute -top-24 left-12 w-[520px] h-[520px] object-cover rounded-full blur-[120px] opacity-35 saturate-150"
                        />
                      }

                      <div class="relative z-10 max-w-[1220px] mx-auto space-y-7">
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
                            <app-artwork-img
                              [src]="pDetail.playlist.cover"
                              [alt]="pDetail.playlist.title"
                              [fallbackColor]="pDetail.playlist.palette.primary"
                              [letterboxed]="isLetterboxedUrl(pDetail.playlist.cover, false)"
                              fallbackIcon="queue_music"
                              [eager]="true"
                              class="block w-full h-full"
                            />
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

                    <div class="px-5 sm:px-8 lg:px-12 pt-2 pb-20 max-w-[1220px] mx-auto space-y-11">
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
                                class="group grid grid-cols-[32px_40px_1fr_56px_36px] items-center gap-3 px-2.5 py-2.5 rounded-[10px] hover:bg-white/[0.07] transition-colors"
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

                      @if (pDetail.musicVideos.length > 0) {
                        <section class="space-y-4">
                          <div class="flex items-center justify-between">
                            <h2 class="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-white">
                              Music Videos
                            </h2>
                            @if (pDetail.musicVideos.length > 3) {
                              <div class="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  (click)="scrollCarousel(playlistMvRail, -1)"
                                  aria-label="Scroll music videos left"
                                  class="w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white/85 cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m15 18-6-6 6-6" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  (click)="scrollCarousel(playlistMvRail, 1)"
                                  aria-label="Scroll music videos right"
                                  class="w-8 h-8 rounded-full bg-white/[0.1] hover:bg-white/[0.2] flex items-center justify-center text-white/85 cursor-pointer"
                                >
                                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="m9 18 6-6-6-6" />
                                  </svg>
                                </button>
                              </div>
                            }
                          </div>

                          <div
                            #playlistMvRail
                            class="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth pb-1"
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
                        </section>
                      }
                    </div>
                  } @else {
                    <div class="px-5 sm:px-8 lg:px-12 pt-10 pb-20 space-y-6">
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
                <div class="space-y-6 page-enter">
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
                <div class="space-y-6 page-enter">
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

              <!-- ═══ USER PLAYLIST VIEW ═══ -->
              @case ('playlist') {
                @if (activePlaylist(); as pl) {
                  <div class="space-y-6 page-enter">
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

        <!-- Subtle Playback Recovery Notice Pill -->
        @if (player.playbackNotice(); as notice) {
          <div class="pointer-events-none absolute bottom-[92px] inset-x-0 z-30 px-4 flex justify-center">
            <div class="px-4 py-1.5 rounded-full text-[12.5px] font-medium bg-[#1d1d1f]/85 dark:bg-white/90 text-white dark:text-[#1d1d1f] backdrop-blur-md shadow-md">
              {{ notice }}
            </div>
          </div>
        }

        <!-- ─── FLOATING APPLE iOS 26 LIQUID GLASS BOTTOM MINI-PLAYER BAR ─── -->
        <!-- Anchored INSIDE the dynamic center stage so it NEVER intersects the Up Next panel! -->
        <div
          class="pointer-events-none absolute bottom-4 sm:bottom-5 inset-x-0 z-30 px-3 sm:px-6 flex justify-center"
        >
          <div
            class="pointer-events-auto relative w-full max-w-[700px] apple-liquid-bar rounded-full h-[64px] px-3.5 sm:px-5 flex items-center gap-2.5 sm:gap-4"
            [class.apple-liquid-bar-atmospheric]="artistThemeActive()"
          >
            <!-- Left: Pure Monochrome Apple Transport Controls -->
            <div class="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
              <button
                type="button"
                (click)="player.toggleShuffle()"
                [attr.aria-pressed]="player.shuffle()"
                aria-label="Shuffle"
                class="hidden sm:inline-flex w-7 h-7 rounded-full items-center justify-center transition-colors cursor-pointer apple-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                [class.text-[#FA243C]]="player.shuffle()"
                [class.dark:text-[#FF375F]]="player.shuffle()"
                [class.text-[#3a3a3c]]="_notArtistTheme() && !player.shuffle()"
                [class.dark:text-[#d1d1d6]]="_notArtistTheme() && !player.shuffle()"
                [class.text-white/85]="artistThemeActive() && !player.shuffle()"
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
                (click)="player.cycleRepeat()"
                aria-label="Repeat"
                class="hidden sm:inline-flex w-7 h-7 rounded-full items-center justify-center transition-colors cursor-pointer relative apple-press focus-visible:outline-none"
                [class.text-[#FA243C]]="player.repeat() !== 'off'"
                [class.dark:text-[#FF375F]]="player.repeat() !== 'off'"
                [class.text-[#3a3a3c]]="_notArtistTheme() && player.repeat() === 'off'"
                [class.dark:text-[#d1d1d6]]="_notArtistTheme() && player.repeat() === 'off'"
                [class.text-white/85]="artistThemeActive() && player.repeat() === 'off'"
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
                  class="flex items-center gap-2.5 min-w-0 transition-all duration-200"
                  [class.blur-[5px]]="scrubberActive()"
                  [class.opacity-30]="scrubberActive()"
                  [class.scale-[0.985]]="scrubberActive()"
                >
                  <button
                    type="button"
                    (click)="player.openStage('music')"
                    aria-label="Expand Now Playing"
                    class="group/cover relative w-[38px] h-[38px] rounded-[7px] overflow-hidden shrink-0 shadow-sm ring-1 ring-black/10 dark:ring-white/15 cursor-pointer apple-press focus-visible:outline-none"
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

                  <button
                    type="button"
                    (click)="player.openStage('music')"
                    class="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <p
                      class="text-[13.5px] font-semibold truncate leading-tight"
                      [class.text-[#1d1d1f]]="_notArtistTheme()"
                      [class.dark:text-white]="_notArtistTheme()"
                      [class.text-white]="artistThemeActive()"
                    >
                      {{ active.title }}
                    </p>
                    <p
                      class="text-[12px] truncate leading-tight mt-0.5"
                      [class.text-[#3a3a3c]/80]="_notArtistTheme()"
                      [class.dark:text-[#d1d1d6]/85]="_notArtistTheme()"
                      [class.text-white/75]="artistThemeActive()"
                    >
                      {{ active.artist }}@if (active.album) { &mdash; {{ active.album }} }
                    </p>
                  </button>

                  <div class="hidden sm:flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      (click)="player.openStage('video')"
                      aria-label="Switch to synced Video"
                      class="px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold tracking-wide uppercase bg-black/55 dark:bg-white/20 text-white hover:bg-[#FA243C] transition-colors cursor-pointer"
                    >
                      Video
                    </button>
                    <button
                      type="button"
                      (click)="openTrackPicker(active)"
                      aria-label="Track options"
                      class="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer"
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
                  class="pointer-events-none absolute inset-x-0 bottom-3.5 flex items-center justify-between text-[13px] font-semibold tabular-nums transition-all duration-200"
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

                <!-- Interactive Progress Bar (Razor-thin idle -> glossy thick pill on hover/scrub) -->
                <div
                  class="relative w-full rounded-full transition-[height] duration-200 flex items-center"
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
                    class="absolute -inset-y-2.5 inset-x-0 w-full opacity-0 cursor-pointer"
                  />
                </div>
              </div>
            }

            <!-- Right: Up Next Toggle & Inline Expanding Apple Liquid Glass Volume Capsule -->
            <div class="relative flex items-center gap-1 sm:gap-1.5 shrink-0">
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
                [class.opacity-100]="volumeOpen()"
                [class.scale-100]="volumeOpen()"
                [class.pointer-events-auto]="volumeOpen()"
                [class.opacity-0]="!volumeOpen()"
                [class.scale-x-75]="!volumeOpen()"
                [class.pointer-events-none]="!volumeOpen()"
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
            }
          </div>
        </aside>
      }

      <!-- ─── FULL-SCREEN APPLE MUSIC NOW PLAYING & VIDEO STAGE (Single Persistent #ytHost) ─── -->
      <div
        class="fixed inset-0 z-50 flex flex-col text-white overflow-hidden transition-opacity duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
        [style.backgroundColor]="stagePalette().baseBg"
        [class.opacity-100]="player.stageOpen()"
        [class.pointer-events-auto]="player.stageOpen()"
        [class.opacity-0]="!player.stageOpen()"
        [class.pointer-events-none]="!player.stageOpen()"
        [attr.aria-hidden]="!player.stageOpen()"
      >
        @if (player.currentTrack(); as active) {
          <!-- Organic Cover-Reactive Living Mesh Backdrop (60fps GPU Compositor) -->
          <div class="pointer-events-none absolute inset-0 overflow-hidden select-none" aria-hidden="true">
            <img
              [src]="active.thumbnail"
              alt=""
              referrerpolicy="no-referrer"
              class="absolute inset-0 w-full h-full object-cover scale-125 blur-[96px] opacity-40 saturate-150 transition-opacity duration-700"
            />
            <div
              class="fluid-mesh-a absolute -top-[22%] -left-[18%] w-[78vw] h-[78vw] max-w-[920px] max-h-[920px] rounded-full blur-[90px] transition-[background] duration-700"
              [style.background]="'radial-gradient(circle, ' + stagePalette().blob1 + ' 0%, transparent 70%)'"
            ></div>
            <div
              class="fluid-mesh-b absolute -bottom-[26%] -right-[16%] w-[80vw] h-[80vw] max-w-[960px] max-h-[960px] rounded-full blur-[100px] transition-[background] duration-700"
              [style.background]="'radial-gradient(circle, ' + stagePalette().blob2 + ' 0%, transparent 72%)'"
            ></div>
            <div
              class="fluid-mesh-c absolute top-[18%] left-[22%] w-[64vw] h-[64vw] max-w-[760px] max-h-[760px] rounded-full blur-[95px] transition-[background] duration-700"
              [style.background]="'radial-gradient(circle, ' + stagePalette().blob3 + ' 0%, transparent 70%)'"
            ></div>
            <div class="absolute inset-0 bg-gradient-to-b from-black/25 via-black/15 to-black/50"></div>
          </div>

          <!-- Top Minimal Floating Controls -->
          <header class="relative z-10 shrink-0 px-5 sm:px-8 pt-4 sm:pt-5 flex items-center justify-between gap-3">
            <button
              type="button"
              (click)="player.closeStage()"
              aria-label="Close Now Playing"
              class="w-9 h-9 rounded-full bg-white/[0.12] hover:bg-white/[0.22] backdrop-blur-md border border-white/[0.14] flex items-center justify-center transition-colors cursor-pointer apple-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>

            <div class="flex items-center gap-2">
              <div class="inline-flex p-0.5 rounded-full bg-white/[0.12] backdrop-blur-md border border-white/[0.16]">
                <button
                  type="button"
                  (click)="player.setStageMode('music')"
                  class="px-3.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer apple-press"
                  [class.bg-white]="player.stageMode() === 'music'"
                  [class.text-[#111113]]="player.stageMode() === 'music'"
                  [class.text-white/80]="player.stageMode() !== 'music'"
                >
                  Music
                </button>
                <button
                  type="button"
                  (click)="player.setStageMode('video')"
                  class="px-3.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer apple-press"
                  [class.bg-white]="player.stageMode() === 'video'"
                  [class.text-[#111113]]="player.stageMode() === 'video'"
                  [class.text-white/80]="player.stageMode() !== 'video'"
                >
                  Video
                </button>
              </div>

              <button
                type="button"
                (click)="stageQueueOpen.set(!stageQueueOpen())"
                [attr.aria-pressed]="stageQueueOpen()"
                aria-label="Toggle Up Next queue"
                class="w-9 h-9 rounded-full backdrop-blur-md border border-white/[0.16] flex items-center justify-center transition-colors cursor-pointer apple-press"
                [class.bg-white]="stageQueueOpen()"
                [class.text-[#111113]]="stageQueueOpen()"
                [class.bg-white/[0.12]]="!stageQueueOpen()"
                [class.text-white]="!stageQueueOpen()"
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

          <!-- Main Responsive Apple Music Stage Layout -->
          <div class="relative z-10 flex-1 min-h-0 flex items-center justify-center px-5 sm:px-10 pb-6 sm:pb-8 gap-8 lg:gap-12">
            <!-- Player Column (Smoothly centered; scales artwork cleanly on short or tall viewports) -->
            <div class="flex-1 min-w-0 h-full flex flex-col items-center justify-center">
              <!-- Visual Frame: Persistent #ytHost Video (opacity toggled) or Responsive Square Cover -->
              <div
                class="relative flex items-center justify-center"
                [class.w-full]="player.stageMode() === 'video'"
                [class.max-w-3xl]="player.stageMode() === 'video'"
              >
                <div
                  class="rounded-[18px] overflow-hidden bg-black shadow-[0_28px_72px_-12px_rgba(0,0,0,0.8)] ring-1 ring-white/20 transition-opacity duration-200"
                  [class.w-full]="player.stageMode() === 'video'"
                  [class.aspect-video]="player.stageMode() === 'video'"
                  [class.w-1]="player.stageMode() !== 'video'"
                  [class.h-1]="player.stageMode() !== 'video'"
                  [class.opacity-100]="player.stageOpen() && player.stageMode() === 'video'"
                  [class.opacity-0]="!(player.stageOpen() && player.stageMode() === 'video')"
                  [class.pointer-events-none]="!(player.stageOpen() && player.stageMode() === 'video')"
                >
                  <div #ytHost class="w-full h-full"></div>
                </div>

                @if (player.stageMode() === 'music') {
                  <div
                    class="relative w-[min(41vh,76vw,390px)] h-[min(41vh,76vw,390px)] rounded-[14px] sm:rounded-[18px] overflow-hidden shadow-[0_32px_80px_-14px_rgba(0,0,0,0.78)] ring-1 ring-white/15 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    [class.scale-100]="player.isPlaying()"
                    [class.scale-[0.94]]="!player.isPlaying()"
                  >
                    <img
                      [src]="active.thumbnail"
                      [alt]="active.title"
                      referrerpolicy="no-referrer"
                      class="w-full h-full object-cover"
                      [class.scale-[1.35]]="isLetterboxedThumb(active)"
                    />
                  </div>
                }
              </div>

              <!-- Directly Below Artwork: Title, Actions, Thin Scrubber, Transport & Bottom Volume -->
              <div
                class="w-full space-y-3 sm:space-y-3.5 mt-4 sm:mt-5"
                [class.max-w-[min(44vh,86vw,410px)]]="player.stageMode() === 'music'"
                [class.max-w-xl]="player.stageMode() === 'video'"
              >
                <!-- Row 1: Title / Artist + Translucent Star & ••• Buttons -->
                <div class="flex items-center justify-between gap-3">
                  <div class="min-w-0">
                    <h2 class="font-display text-[18px] sm:text-[20px] font-bold tracking-[-0.02em] truncate text-white leading-snug">
                      {{ active.title }}
                    </h2>
                    <button
                      type="button"
                      (click)="openArtistFromStage(active.artist, active.channelId)"
                      class="text-[14.5px] sm:text-[15.5px] text-white/75 hover:text-white hover:underline truncate block max-w-full text-left cursor-pointer"
                    >
                      {{ active.artist }}@if (active.album) { &mdash; {{ active.album }} }
                    </button>
                  </div>

                  <div class="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      (click)="player.toggleLike(active)"
                      [attr.aria-pressed]="player.isLiked(active.videoId)"
                      aria-label="Favorite song"
                      class="w-8 h-8 rounded-full bg-white/[0.14] hover:bg-white/[0.24] flex items-center justify-center transition-colors cursor-pointer apple-press"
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
                      class="w-8 h-8 rounded-full bg-white/[0.14] hover:bg-white/[0.24] text-white flex items-center justify-center transition-colors cursor-pointer apple-press"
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
                <div class="flex items-center justify-between sm:justify-center sm:gap-7 pt-0.5">
                  <button
                    type="button"
                    (click)="player.toggleShuffle()"
                    aria-label="Shuffle"
                    class="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer apple-press"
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
                    class="w-11 h-11 rounded-full hover:bg-white/10 text-white flex items-center justify-center cursor-pointer apple-press"
                  >
                    <svg class="w-7 h-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M11 18V6l-8.5 6 8.5 6zm.5-6 8.5 6V6l-8.5 6z" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    (click)="player.togglePlay()"
                    [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
                    class="w-14 h-14 rounded-full hover:bg-white/10 text-white flex items-center justify-center transition-transform hover:scale-105 cursor-pointer apple-press"
                  >
                    @if (player.isPlaying()) {
                      <svg class="w-9 h-9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <rect x="6" y="4" width="4.4" height="16" rx="1.2" />
                        <rect x="13.6" y="4" width="4.4" height="16" rx="1.2" />
                      </svg>
                    } @else {
                      <svg class="w-9 h-9 ml-1" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M7 4.8v14.4c0 .9 1 1.45 1.78.98l11.2-7.2a1.15 1.15 0 0 0 0-1.96l-11.2-7.2C8 3.35 7 3.9 7 4.8z" />
                      </svg>
                    }
                  </button>

                  <button
                    type="button"
                    (click)="player.next()"
                    aria-label="Next"
                    class="w-11 h-11 rounded-full hover:bg-white/10 text-white flex items-center justify-center cursor-pointer apple-press"
                  >
                    <svg class="w-7 h-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    (click)="player.cycleRepeat()"
                    aria-label="Repeat"
                    class="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer relative apple-press"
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
                <div class="flex items-center gap-3 pt-1 text-white/60">
                  <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M7 9v6h4l5 5V4l-5 5H7z" />
                  </svg>
                  <div class="relative flex-1 h-[4px] rounded-full bg-white/25 flex items-center">
                    <div
                      class="h-full rounded-full bg-white/90 pointer-events-none"
                      [style.width.%]="player.muted() ? 0 : player.volume()"
                    ></div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      [value]="player.muted() ? 0 : player.volume()"
                      (input)="onVolumeInput($event)"
                      aria-label="Adjust playback volume"
                      class="absolute -inset-y-3 inset-x-0 w-full opacity-0 cursor-pointer"
                    />
                  </div>
                  <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                </div>
              </div>
            </div>

            <!-- Optional Right Translucent Up Next Panel inside Full-Screen Stage -->
            @if (stageQueueOpen()) {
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
        }
      </div>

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
                class="w-full px-3 py-2.5 rounded-xl text-left text-[13.5px] font-medium hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Go to Artist</span>
                <svg class="w-4 h-4 text-[#FA243C] dark:text-[#FF375F]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
              </button>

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
    </div>
  `,
})
export class ListenPage implements OnInit, AfterViewInit, OnDestroy {
  private readonly platformId = inject(PLATFORM_ID);
  readonly music = inject(MusicEngine);
  readonly player = inject(PlayerEngine);
  readonly theme = inject(ThemeState);

  readonly ytHostRef = viewChild<ElementRef<HTMLElement>>('ytHost');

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
  readonly newPlaylistName = signal('');
  readonly quickPlaylistName = signal('');

  /** Real-time pixel-extracted atmosphere from the active artist avatar, album cover, or playlist cover */
  readonly artistAtmosphere = signal<ArtistAtmosphere | null>(null);
  readonly albumAtmosphere = signal<ArtistAtmosphere | null>(null);
  readonly playlistAtmosphere = signal<ArtistAtmosphere | null>(null);
  readonly stagePalette = signal<CoverFluidPalette>(createDefaultCoverFluidPalette());
  readonly artistInfoOpen = signal(false);
  readonly albumNoteExpanded = signal(false);
  readonly collectionMenuOpen = signal(false);
  readonly copiedArtistLink = signal(false);
  readonly copiedCollectionLink = signal(false);
  readonly favoriteArtists = signal<string[]>([]);
  readonly stageQueueOpen = signal(false);
  readonly stageScrubHover = signal(false);

  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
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

  readonly artistHeroGradient = computed(() => {
    const a = this.activeAtmosphere();
    return `linear-gradient(180deg, ${a.heroTop} 0%, ${a.heroMid} 54%, ${a.canvasBg} 100%)`;
  });

  readonly artistHeroGlowOverlay = computed(() => {
    const a = this.activeAtmosphere();
    if (a.secondaryGlow) {
      return `radial-gradient(circle at 46% 30%, ${a.avatarGlow} 0%, transparent 56%), radial-gradient(circle at 78% 64%, ${a.secondaryGlow} 0%, transparent 58%)`;
    }
    return `radial-gradient(circle at 50% 34%, ${a.avatarGlow} 0%, transparent 62%)`;
  });

  constructor() {
    effect(() => {
      const thumb = this.player.currentTrack()?.thumbnail?.trim();
      if (!thumb || !isPlatformBrowser(this.platformId)) return;
      void extractCoverFluidPalette(thumb).then((palette) => {
        if (palette && this.player.currentTrack()?.thumbnail?.trim() === thumb) {
          this.stagePalette.set(palette);
        }
      });
    });
  }

  readonly searchFilters: {id: SearchFilter; label: string}[] = [
    {id: 'all', label: 'Top Results'},
    {id: 'artists', label: 'Artists'},
    {id: 'albums', label: 'Albums'},
    {id: 'songs', label: 'Songs'},
    {id: 'playlists', label: 'Playlists'},
  ];

  readonly activePlaylist = computed<UserPlaylist | null>(() => {
    const id = this.activePlaylistId();
    if (!id) return null;
    return this.player.playlists().find((p) => p.id === id) ?? null;
  });

  ngOnInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      try {
        const raw = localStorage.getItem('a7_favorite_artists');
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            this.favoriteArtists.set(parsed.filter((v): v is string => typeof v === 'string'));
          }
        }
      } catch {
        // Ignore storage read error
      }
    }

    void this.music.loadHome().then((feed) => {
      if (feed?.quickPicks?.length) {
        this.player.syncQueueCovers(feed.quickPicks);
      }
    });
  }

  ngAfterViewInit(): void {
    const el = this.ytHostRef()?.nativeElement;
    if (el) {
      this.player.registerYoutubeHost(el);
    }
  }

  ngOnDestroy(): void {
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this.copiedResetTimer !== null) {
      clearTimeout(this.copiedResetTimer);
      this.copiedResetTimer = null;
    }
    if (this.copiedCollectionTimer !== null) {
      clearTimeout(this.copiedCollectionTimer);
      this.copiedCollectionTimer = null;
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

  playArtistTop(songs: Track[]): void {
    if (songs.length > 0) {
      this.player.playCollection(songs, 0);
    }
  }

  isFavoriteArtist(artist: ArtistResult): boolean {
    const key = (artist.channelId || artist.name).toLowerCase();
    return this.favoriteArtists().includes(key);
  }

  toggleFavoriteArtist(artist: ArtistResult): void {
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
      ? `${window.location.origin}/listen?artist=${encodeURIComponent(artist.name)}&channelId=${encodeURIComponent(artist.channelId)}`
      : `${window.location.origin}/listen?artist=${encodeURIComponent(artist.name)}`;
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
    const label = track.album || fallbackArtist;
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
    const shareText = `${window.location.origin}/listen?q=${encodeURIComponent(query.trim())}`;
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

  isActiveTrack(videoId: string): boolean {
    return this.player.currentTrack()?.videoId === videoId;
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    const val = target.value;
    this.searchQuery.set(val);

    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }

    const trimmed = val.trim();
    if (!trimmed) {
      void this.music.searchStructured('');
      return;
    }

    if (trimmed.length >= 2) {
      this.searchDebounceTimer = setTimeout(() => {
        this.searchDebounceTimer = null;
        this.searchFilter.set('all');
        void this.music.searchStructured(trimmed);
      }, 250);
    }
  }

  clearSearch(): void {
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.searchQuery.set('');
    this.searchFilter.set('all');
    void this.music.searchStructured('');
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
    const q = this.searchQuery().trim();
    if (!q) return;
    this.activeTab.set('search');
    this.searchFilter.set('all');
    this.sidebarOpen.set(false);
    void this.music.searchStructured(q);
  }

  runQuickSearch(query: string): void {
    this.searchQuery.set(query);
    this.searchFilter.set('all');
    this.activeTab.set('search');
    void this.music.searchStructured(query);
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
    const pl = this.player.createPlaylist(name);
    this.newPlaylistName.set('');
    this.creatingPlaylist.set(false);
    if (pl) {
      this.openPlaylist(pl.id);
    }
  }

  removePlaylist(playlistId: string): void {
    this.player.deletePlaylist(playlistId);
    this.activeTab.set('new');
  }

  openTrackPicker(track: Track): void {
    this.pickerTrack.set(track);
  }

  goToArtistAndClose(artistName: string, channelId?: string): void {
    this.pickerTrack.set(null);
    this.openArtist(artistName, channelId);
  }

  toggleLikeAndClose(track: Track): void {
    this.player.toggleLike(track);
    this.pickerTrack.set(null);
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
    this.player.createPlaylist(name, track);
    this.quickPlaylistName.set('');
    this.pickerTrack.set(null);
  }
}

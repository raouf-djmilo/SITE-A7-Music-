import {ChangeDetectionStrategy, Component, inject} from '@angular/core';
import {RouterLink} from '@angular/router';

import {PlayerEngine} from '../core/player-engine';

@Component({
  selector: 'app-global-mini-player',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    @if (player.currentTrack(); as track) {
      <div
        class="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(94vw,640px)] px-1"
        role="region"
        aria-label="Persistent music playback controls"
      >
        <div class="apple-liquid-bar rounded-[24px] px-3 py-2.5 overflow-hidden">
          <!-- Hairline Live Progress Bar -->
          <div class="absolute top-0 left-4 right-4 h-[2px] bg-black/[0.08] dark:bg-white/[0.12] rounded-full overflow-hidden">
            <div
              class="h-full bg-[#FA243C] dark:bg-[#FF375F] transition-[width] duration-200 ease-linear"
              [style.width.%]="player.progressPercent()"
            ></div>
          </div>

          <div class="flex items-center justify-between gap-3 pt-0.5">
            <!-- Track Artwork & Title (Tap to return to Web Player) -->
            <a
              routerLink="/"
              class="flex items-center gap-3 min-w-0 flex-1 group focus-visible:outline-none"
            >
              <img
                [src]="track.thumbnail"
                [alt]="track.title"
                referrerpolicy="no-referrer"
                class="w-10 h-10 rounded-xl object-cover shrink-0 shadow-sm ring-1 ring-black/10 dark:ring-white/15"
              />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <p class="text-[13.5px] font-semibold truncate text-[#1d1d1f] dark:text-[#f5f5f7] group-hover:text-[#FA243C] dark:group-hover:text-[#FF375F] transition-colors">
                    {{ track.title }}
                  </p>
                  @if (player.backgroundReady()) {
                    <span
                      title="Background audio active"
                      class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"
                    ></span>
                  }
                </div>
                <p class="text-[11.5px] truncate text-[#6e6e73] dark:text-[#a1a1aa]">
                  {{ track.artist }}
                  @if (player.qualityLabel(); as qLabel) {
                    <span> &middot; {{ qLabel }}</span>
                  }
                </p>
              </div>
            </a>

            <!-- Transport Controls -->
            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                (click)="player.previous()"
                aria-label="Previous track"
                class="w-8 h-8 rounded-full flex items-center justify-center text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer apple-press"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" />
                </svg>
              </button>

              <button
                type="button"
                (click)="player.togglePlay()"
                [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
                class="w-9 h-9 rounded-full bg-[#FA243C] text-white flex items-center justify-center shadow-sm hover:brightness-105 cursor-pointer apple-press"
              >
                @if (player.isBuffering()) {
                  <span class="w-4 h-4 rounded-full border-2 border-white/35 border-t-white animate-spin"></span>
                } @else if (player.isPlaying()) {
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="5" width="4" height="14" rx="1" />
                    <rect x="14" y="5" width="4" height="14" rx="1" />
                  </svg>
                } @else {
                  <svg class="w-4 h-4 translate-x-[1px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <polygon points="6 4 20 12 6 20 6 4" />
                  </svg>
                }
              </button>

              <button
                type="button"
                (click)="player.next()"
                aria-label="Next track"
                class="w-8 h-8 rounded-full flex items-center justify-center text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer apple-press"
              >
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
                </svg>
              </button>

              <a
                routerLink="/"
                class="hidden sm:inline-flex items-center px-3 h-8 ml-1 rounded-full text-[11.5px] font-semibold bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white hover:bg-black/[0.1] dark:hover:bg-white/[0.18] transition-colors whitespace-nowrap"
              >
                Open Player
              </a>
            </div>
          </div>
        </div>
      </div>
    }
  `,
})
export class GlobalMiniPlayer {
  readonly player = inject(PlayerEngine);
}

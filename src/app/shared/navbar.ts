import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {ChangeDetectionStrategy, Component, inject, PLATFORM_ID, signal} from '@angular/core';
import {RouterLink, RouterLinkActive} from '@angular/router';

import {ThemeState} from '../core/theme';
import {AppIcon} from './app-icon';

@Component({
  selector: 'app-navbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, AppIcon],
  template: `
    <header class="sticky top-3 z-50 px-4 sm:px-6">
      <div class="mx-auto max-w-5xl">
        <nav
          aria-label="Primary"
          class="liquid-glass-pill flex items-center justify-between gap-4 sm:gap-8 rounded-full px-3 py-2 sm:px-4 sm:py-2"
        >
          <!-- Zone 1: Brand lockup -->
          <a
            routerLink="/"
            (click)="closeMobileMenu()"
            class="flex items-center gap-2.5 pl-0.5 pr-1 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3] dark:focus-visible:ring-[#2997FF] whitespace-nowrap shrink-0 group"
          >
            <app-icon size="sm" />
            <span
              class="font-display text-[15px] font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7] transition-opacity group-hover:opacity-80 whitespace-nowrap"
            >
              A7 Music
            </span>
          </a>

          <!-- Zone 2: Desktop single-line nav links -->
          <div class="hidden md:flex items-center gap-1 text-[14px] font-medium">
            <a
              routerLink="/"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white"
              [routerLinkActiveOptions]="{exact: true}"
              class="px-3.5 py-1.5 rounded-full text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
            >
              Overview
            </a>
            <a
              routerLink="/listen"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#FA243C] dark:text-[#FF375F]"
              class="px-3.5 py-1.5 rounded-full font-semibold text-[#FA243C] dark:text-[#FF375F] hover:bg-[#FA243C]/10 dark:hover:bg-[#FF375F]/15 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FA243C]"
            >
              Web Player
            </a>
            <a
              routerLink="/privacy"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white"
              class="px-3.5 py-1.5 rounded-full text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
            >
              Privacy
            </a>
            <a
              routerLink="/terms"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white"
              class="px-3.5 py-1.5 rounded-full text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
            >
              Terms
            </a>
            <button
              type="button"
              (click)="scrollToSupport()"
              class="px-3.5 py-1.5 rounded-full text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
            >
              Support
            </button>
          </div>

          <!-- Zone 3: Glossy Light/Dark Switcher + Mobile Menu Toggle -->
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              (click)="theme.toggleTheme()"
              [attr.aria-label]="theme.isDark() ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
              [attr.aria-pressed]="theme.isDark()"
              class="btn-glass-secondary inline-flex items-center gap-1.5 h-9 px-3 sm:px-3.5 rounded-full text-xs font-medium text-[#1d1d1f] dark:text-[#f5f5f7] cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3] dark:focus-visible:ring-[#2997FF]"
            >
              @if (theme.isDark()) {
                <svg
                  class="w-4 h-4 text-amber-300 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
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
                <span class="hidden sm:inline">Light</span>
              } @else {
                <svg
                  class="w-4 h-4 text-[#0071E3] shrink-0"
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
                <span class="hidden sm:inline">Dark</span>
              }
            </button>

            <button
              type="button"
              (click)="toggleMobileMenu()"
              [attr.aria-expanded]="mobileOpen()"
              aria-label="Toggle navigation menu"
              class="md:hidden inline-flex items-center justify-center w-9 h-9 rounded-full btn-glass-secondary text-[#1d1d1f] dark:text-[#f5f5f7] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
            >
              @if (mobileOpen()) {
                <svg
                  class="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              } @else {
                <svg
                  class="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <line x1="4" x2="20" y1="8" y2="8" />
                  <line x1="4" x2="20" y1="16" y2="16" />
                </svg>
              }
            </button>
          </div>
        </nav>

        <!-- Mobile Liquid Glass Drawer -->
        @if (mobileOpen()) {
          <div
            class="md:hidden mt-2 liquid-glass rounded-3xl p-2 flex flex-col gap-1 page-enter"
            role="menu"
          >
            <a
              routerLink="/"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white"
              [routerLinkActiveOptions]="{exact: true}"
              (click)="closeMobileMenu()"
              class="px-4 py-3 rounded-2xl text-[15px] font-medium text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors"
            >
              Overview
            </a>
            <a
              routerLink="/listen"
              routerLinkActive="bg-[#FA243C]/12 dark:bg-[#FF375F]/20 text-[#FA243C] dark:text-[#FF375F]"
              (click)="closeMobileMenu()"
              class="px-4 py-3 rounded-2xl text-[15px] font-semibold text-[#FA243C] dark:text-[#FF375F] hover:bg-[#FA243C]/10 transition-colors"
            >
              Web Player
            </a>
            <a
              routerLink="/privacy"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white"
              (click)="closeMobileMenu()"
              class="px-4 py-3 rounded-2xl text-[15px] font-medium text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors"
            >
              Privacy Policy
            </a>
            <a
              routerLink="/terms"
              routerLinkActive="bg-black/[0.06] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-white"
              (click)="closeMobileMenu()"
              class="px-4 py-3 rounded-2xl text-[15px] font-medium text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors"
            >
              Terms of Service
            </a>
            <button
              type="button"
              (click)="scrollToSupport()"
              class="text-left px-4 py-3 rounded-2xl text-[15px] font-medium text-[#515154] dark:text-[#b4b4bd] hover:text-[#1d1d1f] dark:hover:text-white transition-colors cursor-pointer"
            >
              Support
            </button>
          </div>
        }
      </div>
    </header>
  `,
})
export class Navbar {
  readonly theme = inject(ThemeState);
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  readonly mobileOpen = signal(false);

  toggleMobileMenu(): void {
    this.mobileOpen.update((open) => !open);
  }

  closeMobileMenu(): void {
    this.mobileOpen.set(false);
  }

  scrollToSupport(): void {
    this.mobileOpen.set(false);
    if (isPlatformBrowser(this.platformId)) {
      const target = this.document.getElementById('support');
      if (target) {
        target.scrollIntoView({behavior: 'smooth', block: 'start'});
      }
    }
  }
}

import {isPlatformBrowser} from '@angular/common';
import {ChangeDetectionStrategy, Component, inject, PLATFORM_ID, signal} from '@angular/core';
import {RouterLink} from '@angular/router';

import {AppIcon} from './app-icon';

@Component({
  selector: 'app-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, AppIcon],
  template: `
    <footer id="support" class="mt-20 sm:mt-28 pb-12 px-4 sm:px-6">
      <div class="mx-auto max-w-5xl liquid-glass rounded-[28px] p-7 sm:p-10">
        <div class="flex flex-col md:flex-row md:items-start md:justify-between gap-8">
          <!-- Brand & Portal Info -->
          <div class="space-y-3 max-w-md">
            <div class="flex items-center gap-3">
              <app-icon size="sm" />
              <div>
                <p class="font-display text-[15px] font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
                  A7 Music
                </p>
                <a
                  href="https://music.a7guide.click/"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-xs text-[#6e6e73] dark:text-[#98989f] hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  music.a7guide.click
                </a>
              </div>
            </div>

            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Official website and legal transparency portal for A7 Music for iPhone.
            </p>
          </div>

          <!-- Navigation & Support Contact -->
          <div class="flex flex-col sm:flex-row gap-8 sm:gap-12">
            <div>
              <h2 class="text-xs font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7] mb-3">
                Portal
              </h2>
              <ul class="space-y-2 text-[13px] text-[#515154] dark:text-[#a1a1aa]">
                <li>
                  <a
                    routerLink="/"
                    class="hover:text-[#1d1d1f] dark:hover:text-white transition-colors"
                  >
                    Overview
                  </a>
                </li>
                <li>
                  <a
                    routerLink="/privacy"
                    class="hover:text-[#1d1d1f] dark:hover:text-white transition-colors"
                  >
                    Privacy Policy
                  </a>
                </li>
                <li>
                  <a
                    routerLink="/terms"
                    class="hover:text-[#1d1d1f] dark:hover:text-white transition-colors"
                  >
                    Terms of Service
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h2 class="text-xs font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7] mb-3">
                Support &amp; Data Requests
              </h2>
              <div class="space-y-2.5 text-[13px]">
                <a
                  href="mailto:a7jmilo@gmail.com"
                  class="inline-flex items-center gap-1.5 font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  <svg
                    class="w-3.5 h-3.5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <rect width="20" height="16" x="2" y="4" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                  a7jmilo&#64;gmail.com
                </a>
                <div>
                  <button
                    type="button"
                    (click)="copyEmail()"
                    class="btn-glass-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-[#1d1d1f] dark:text-[#f5f5f7] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
                  >
                    @if (copied()) {
                      <svg
                        class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2.2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                      <span>Email Copied</span>
                    } @else {
                      <svg
                        class="w-3.5 h-3.5 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                        <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                      </svg>
                      <span>Copy Support Email</span>
                    }
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Subtle Hairline Divider & Non-Affiliation Notice -->
        <div
          class="mt-8 pt-6 border-t border-black/[0.08] dark:border-white/[0.1] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 text-xs text-[#6e6e73] dark:text-[#86868b]"
        >
          <p class="whitespace-nowrap">&copy; 2026 A7 Music. All rights reserved.</p>
          <p class="leading-relaxed sm:text-right max-w-2xl">
            A7 Music is an independent iOS application and is not affiliated with, endorsed by,
            sponsored by, or officially connected with Apple Inc., Apple Music, Google LLC, or
            YouTube. All product names and trademarks remain the property of their respective
            owners.
          </p>
        </div>
      </div>
    </footer>
  `,
})
export class SiteFooter {
  private readonly platformId = inject(PLATFORM_ID);
  readonly copied = signal(false);

  async copyEmail(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }
    try {
      await navigator.clipboard.writeText('a7jmilo@gmail.com');
      this.copied.set(true);
      window.setTimeout(() => this.copied.set(false), 2400);
    } catch {
      // Fallback if clipboard API is restricted
      this.copied.set(false);
    }
  }
}

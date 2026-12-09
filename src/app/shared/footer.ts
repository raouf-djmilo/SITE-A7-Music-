import {isPlatformBrowser} from '@angular/common';
import {ChangeDetectionStrategy, Component, inject, PLATFORM_ID, signal} from '@angular/core';
import {RouterLink} from '@angular/router';

import {AppIcon} from './app-icon';

@Component({
  selector: 'app-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, AppIcon],
  template: `
    <footer id="support" class="mt-20 sm:mt-24 pb-12 px-4 sm:px-6">
      <div class="mx-auto max-w-5xl liquid-glass rounded-[32px] p-7 sm:p-10 space-y-8">
        <!-- Support Header & Quick-Action Channels -->
        <div class="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
          <div class="space-y-2 max-w-2xl">
            <p class="text-xs font-semibold tracking-tight text-[#0071E3] dark:text-[#2997FF]">
              Support &amp; Trust Center
            </p>
            <h2 class="font-display text-2xl sm:text-3xl font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-[#f5f5f7]">
              Direct assistance across iPhone, Android &amp; Web.
            </h2>
            <p class="text-[14px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Need help with playback, Google Account cloud sync, data deletion, or legal
              compliance? Reach our team directly or review authoritative third-party policies below.
            </p>
          </div>

          <button
            type="button"
            (click)="copyEmail()"
            class="btn-glass-secondary inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-full text-xs font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] cursor-pointer whitespace-nowrap shrink-0 self-start md:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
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
              <span>Copied: a7jmilo&#64;gmail.com</span>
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
              <span>Copy a7jmilo&#64;gmail.com</span>
            }
          </button>
        </div>

        <!-- 3 Direct Support Action Cards -->
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <a
            href="mailto:a7jmilo@gmail.com?subject=A7%20Music%20Technical%20Support"
            class="liquid-glass-subtle group rounded-2xl p-4 sm:p-5 space-y-1.5 hover:border-[#0071E3]/40 transition-colors"
          >
            <p class="text-[11px] font-semibold text-[#0071E3] dark:text-[#2997FF]">Technical Support</p>
            <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              App &amp; Web Player Help
            </h3>
            <p class="text-[12.5px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Playback, library sync, iOS/Android updates, or browser Web Player troubleshooting.
            </p>
          </a>

          <a
            href="mailto:a7jmilo@gmail.com?subject=A7%20Music%20Data%20Deletion%20Request"
            class="liquid-glass-subtle group rounded-2xl p-4 sm:p-5 space-y-1.5 hover:border-[#FA243C]/40 transition-colors"
          >
            <p class="text-[11px] font-semibold text-[#FA243C] dark:text-[#FF375F]">Privacy &amp; Data Rights</p>
            <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Cloud Data Deletion (30 Days)
            </h3>
            <p class="text-[12.5px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Request permanent erasure of synced Firestore records or access/export your metadata.
            </p>
          </a>

          <a
            href="mailto:a7jmilo@gmail.com?subject=A7%20Music%20Copyright%20%2F%20DMCA%20Notice"
            class="liquid-glass-subtle group rounded-2xl p-4 sm:p-5 space-y-1.5 hover:border-emerald-500/40 transition-colors"
          >
            <p class="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">Rights &amp; Legal</p>
            <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Copyright &amp; DMCA Notices
            </h3>
            <p class="text-[12.5px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Submit copyright or intellectual property inquiries concerning music.a7guide.click.
            </p>
          </a>
        </div>

        <!-- Portal Navigation, Verified Sources & Brand -->
        <div
          class="pt-7 border-t border-black/[0.07] dark:border-white/[0.09] grid grid-cols-1 md:grid-cols-12 gap-8"
        >
          <div class="md:col-span-4 space-y-3">
            <div class="flex items-center gap-3">
              <app-icon size="sm" />
              <div>
                <p class="font-display text-[15px] font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
                  A7 Music
                </p>
                <a
                  href="https://music.a7guide.click/"
                  class="text-xs text-[#6e6e73] dark:text-[#98989f] hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  music.a7guide.click
                </a>
              </div>
            </div>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Official website, browser Web Player, and legal transparency portal for A7 Music
              (iPhone, Android &amp; Web).
            </p>
          </div>

          <div class="md:col-span-3">
            <h3 class="text-xs font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7] mb-3">
              A7 Music Portal
            </h3>
            <ul class="space-y-2 text-[13px] text-[#515154] dark:text-[#a1a1aa]">
              <li>
                <a routerLink="/" class="font-medium text-[#FA243C] dark:text-[#FF375F] hover:underline">
                  Web Player
                </a>
              </li>
              <li>
                <a routerLink="/privacy" class="hover:text-[#1d1d1f] dark:hover:text-white transition-colors">
                  Privacy Policy
                </a>
              </li>
              <li>
                <a routerLink="/terms" class="hover:text-[#1d1d1f] dark:hover:text-white transition-colors">
                  Terms of Service
                </a>
              </li>
            </ul>
          </div>

          <div class="md:col-span-5">
            <h3 class="text-xs font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7] mb-3">
              Verified External Sources &amp; Controls
            </h3>
            <ul class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-[13px] text-[#515154] dark:text-[#a1a1aa]">
              <li>
                <a
                  href="https://developers.google.com/terms/api-data-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  Google API Limited Use Policy
                </a>
              </li>
              <li>
                <a
                  href="https://www.youtube.com/t/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  YouTube Terms of Service
                </a>
              </li>
              <li>
                <a
                  href="https://policies.google.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  Google Privacy Policy
                </a>
              </li>
              <li>
                <a
                  href="https://myaccount.google.com/permissions"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  Revoke Google Access
                </a>
              </li>
              <li>
                <a
                  href="https://firebase.google.com/support/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  Firebase Security &amp; Privacy
                </a>
              </li>
              <li>
                <a
                  href="https://www.cloudflare.com/privacypolicy/"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[#0071E3] dark:hover:text-[#2997FF] transition-colors"
                >
                  Cloudflare Privacy Policy
                </a>
              </li>
            </ul>
          </div>
        </div>

        <!-- Subtle Hairline Divider & Non-Affiliation Notice -->
        <div
          class="pt-6 border-t border-black/[0.08] dark:border-white/[0.1] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 text-xs text-[#6e6e73] dark:text-[#86868b]"
        >
          <p class="whitespace-nowrap">&copy; 2026 A7 Music. All rights reserved.</p>
          <p class="leading-relaxed sm:text-right max-w-2xl">
            A7 Music is an independent music platform (iOS, Android &amp; Web) and is not
            affiliated with, endorsed by, sponsored by, or officially connected with Apple Inc.,
            Apple Music, Google LLC, Android, or YouTube. All product names and trademarks remain
            the property of their respective owners.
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
      this.copied.set(false);
    }
  }
}

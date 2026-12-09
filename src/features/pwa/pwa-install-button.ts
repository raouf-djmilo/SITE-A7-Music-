import {ChangeDetectionStrategy, Component, inject, input, signal} from '@angular/core';

import {PwaInstall} from './pwa-install';

/**
 * In-App PWA Install Button & iOS Safari Guided Install Sheet.
 * - Automatically hides when already running in standalone installed mode.
 * - Triggers native 1-tap Chromium/Android/Desktop install when `beforeinstallprompt` fires.
 * - Displays an Apple-style Share -> Add to Home Screen guide for iOS Safari users.
 */
@Component({
  selector: 'app-pwa-install-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!pwa.isInstalled()) {
      @if (pwa.isInstallable()) {
        <button
          type="button"
          (click)="pwa.promptInstall()"
          aria-label="Install A7 Music app"
          class="inline-flex items-center justify-center gap-2 font-semibold transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FA243C]/60"
          [class.w-full]="variant() === 'sidebar'"
          [class.px-3]="variant() === 'sidebar'"
          [class.py-2]="variant() === 'sidebar'"
          [class.rounded-xl]="variant() === 'sidebar'"
          [class.text-[13px]]="variant() === 'sidebar'"
          [class.bg-[#FA243C]/12]="variant() === 'sidebar'"
          [class.hover:bg-[#FA243C]/20]="variant() === 'sidebar'"
          [class.text-[#FA243C]]="variant() === 'sidebar'"
          [class.h-9]="variant() === 'compact'"
          [class.px-3]="variant() === 'compact'"
          [class.rounded-full]="variant() === 'compact'"
          [class.text-[12px]]="variant() === 'compact'"
          [class.bg-[#111114]]="variant() === 'compact'"
          [class.dark:bg-white]="variant() === 'compact'"
          [class.text-white]="variant() === 'compact'"
          [class.dark:text-[#111114]]="variant() === 'compact'"
        >
          <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" x2="12" y1="15" y2="3" />
          </svg>
          <span>Install App</span>
        </button>
      } @else if (pwa.isIOS()) {
        <button
          type="button"
          (click)="iosGuideOpen.set(true)"
          aria-label="Add A7 Music to Home Screen on iPhone or iPad"
          class="inline-flex items-center justify-center gap-2 font-semibold transition-colors cursor-pointer apple-press focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FA243C]/60"
          [class.w-full]="variant() === 'sidebar'"
          [class.px-3]="variant() === 'sidebar'"
          [class.py-2]="variant() === 'sidebar'"
          [class.rounded-xl]="variant() === 'sidebar'"
          [class.text-[13px]]="variant() === 'sidebar'"
          [class.bg-black/[0.06]]="variant() === 'sidebar'"
          [class.dark:bg-white/[0.08]]="variant() === 'sidebar'"
          [class.text-[#1d1d1f]]="variant() === 'sidebar'"
          [class.dark:text-white]="variant() === 'sidebar'"
          [class.h-9]="variant() === 'compact'"
          [class.px-3]="variant() === 'compact'"
          [class.rounded-full]="variant() === 'compact'"
          [class.text-[12px]]="variant() === 'compact'"
          [class.bg-black/10]="variant() === 'compact'"
          [class.dark:bg-white/12]="variant() === 'compact'"
          [class.text-[#1d1d1f]]="variant() === 'compact'"
          [class.dark:text-white]="variant() === 'compact'"
        >
          <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
            <polyline points="16 6 12 2 8 6" />
            <line x1="12" x2="12" y1="2" y2="15" />
          </svg>
          <span>Add to Home Screen</span>
        </button>

        @if (iosGuideOpen()) {
          <div
            tabindex="-1"
            (click)="iosGuideOpen.set(false)"
            (keydown.escape)="iosGuideOpen.set(false)"
            class="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-4 bg-black/65 backdrop-blur-md"
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Install A7 Music on iPhone or iPad"
              tabindex="-1"
              (click)="$event.stopPropagation()"
              (keydown)="$event.stopPropagation()"
              class="w-full max-w-sm rounded-3xl bg-[#16161b] text-white border border-white/15 p-6 shadow-2xl space-y-4"
            >
              <div class="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="A7 Music"
                  class="w-12 h-12 rounded-2xl ring-1 ring-white/15 shrink-0"
                />
                <div class="min-w-0">
                  <h3 class="font-display text-[17px] font-bold leading-tight">Install A7 Music</h3>
                  <p class="text-[12.5px] text-white/65">Full-screen app + Lock Screen controls</p>
                </div>
              </div>

              <ol class="space-y-2.5 text-[13.5px] text-white/85 leading-relaxed">
                <li class="flex items-start gap-2.5">
                  <span class="w-5 h-5 rounded-full bg-white/15 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">1</span>
                  <span>Tap the <strong class="text-white">Share</strong> button in Safari&rsquo;s toolbar.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <span class="w-5 h-5 rounded-full bg-white/15 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">2</span>
                  <span>Scroll down and tap <strong class="text-white">Add to Home Screen</strong>.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <span class="w-5 h-5 rounded-full bg-white/15 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">3</span>
                  <span>Launch <strong class="text-white">A7 Music</strong> from your Home Screen for full-screen listening.</span>
                </li>
              </ol>

              <button
                type="button"
                (click)="iosGuideOpen.set(false)"
                class="w-full h-11 rounded-2xl bg-white text-[#111114] text-[13.5px] font-semibold hover:bg-white/90 transition-colors cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        }
      }
    }
  `,
})
export class PwaInstallButton {
  readonly variant = input<'sidebar' | 'compact'>('sidebar');
  readonly pwa = inject(PwaInstall);
  readonly iosGuideOpen = signal(false);
}

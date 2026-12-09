import {ChangeDetectionStrategy, Component, inject} from '@angular/core';
import {RouterLink} from '@angular/router';

import {AURORA_OPTIONS, AuroraPreset, ThemeState} from '../core/theme';
import {AppIcon} from '../shared/app-icon';

@Component({
  selector: 'app-overview-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, AppIcon],
  template: `
    <main class="page-enter px-4 sm:px-6 pt-12 sm:pt-20 pb-8">
      <div class="mx-auto max-w-5xl space-y-20 sm:space-y-28">
        <!-- 1. Editorial Apple Hero -->
        <section class="flex flex-col items-center text-center max-w-3xl mx-auto">
          <div class="mb-7 transition-transform duration-300 hover:scale-[1.03]">
            <app-icon size="hero" />
          </div>

          <div
            class="liquid-glass-pill inline-flex items-center px-4 py-1.5 rounded-full text-xs sm:text-[13px] font-medium tracking-tight text-[#515154] dark:text-[#d1d1d6] mb-6"
          >
            A7 Music &bull; iPhone App &bull; Liquid Glass
          </div>

          <h1
            class="font-display text-5xl sm:text-6xl lg:text-[68px] font-bold tracking-[-0.035em] leading-[1.03] text-[#1d1d1f] dark:text-[#f5f5f7] [text-wrap:balance]"
          >
            A7 Music
          </h1>

          <p
            class="mt-3 font-display text-2xl sm:text-3xl lg:text-[36px] font-semibold tracking-[-0.025em] leading-[1.16] text-apple-gradient [text-wrap:balance]"
          >
            Your music. Pure liquid glass.
          </p>

          <p
            class="mt-6 max-w-2xl text-[16px] sm:text-[18px] leading-[1.6] text-[#515154] dark:text-[#b4b4bd] [text-wrap:pretty]"
          >
            Designed natively for iPhone with a cover-reactive glossy interface, effortless
            personal library organization, dependable offline listening, and optional read-only
            Google &amp; YouTube sync that puts your privacy first.
          </p>

          <div class="mt-9 flex flex-wrap items-center justify-center gap-3.5">
            <a
              routerLink="/listen"
              class="btn-glass-primary inline-flex items-center gap-2 px-6 py-3 rounded-full text-[15px] font-semibold tracking-tight whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#FA243C]"
            >
              <svg
                class="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
              <span>Open Web Player</span>
            </a>

            <a
              routerLink="/privacy"
              class="btn-glass-secondary inline-flex items-center gap-2 px-6 py-3 rounded-full text-[15px] font-semibold tracking-tight whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#FA243C]"
            >
              <svg
                class="w-4 h-4 shrink-0 text-[#FA243C] dark:text-[#FF375F]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
              <span>Privacy Policy</span>
            </a>

            <a
              routerLink="/terms"
              class="btn-glass-secondary inline-flex items-center gap-2 px-6 py-3 rounded-full text-[15px] font-semibold tracking-tight whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0071E3]"
            >
              <svg
                class="w-4 h-4 shrink-0 text-[#0071E3] dark:text-[#2997FF]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
              </svg>
              <span>Terms of Service</span>
            </a>
          </div>
        </section>

        <!-- 2. Apple Bento Feature Grid -->
        <section aria-labelledby="features-heading" class="space-y-8">
          <div class="max-w-2xl">
            <h2
              id="features-heading"
              class="font-display text-3xl sm:text-4xl font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-[#f5f5f7] [text-wrap:balance]"
            >
              Crafted for listening without friction.
            </h2>
            <p class="mt-3 text-[16px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Every surface reflects the album art currently playing while keeping your playlists,
              downloads, and playback controls one tap away.
            </p>
          </div>

          <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <!-- Card 1: Personal Library (7 cols) -->
            <article
              class="liquid-glass liquid-glass-interactive lg:col-span-7 rounded-[30px] p-7 sm:p-8 flex flex-col justify-between gap-7"
            >
              <div class="space-y-4">
                <div
                  class="w-12 h-12 rounded-2xl flex items-center justify-center bg-gradient-to-br from-[#FA243C] to-[#FF375F] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_22px_-6px_rgba(250,36,60,0.45)]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-6 h-6"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M9 18V5l12-2v13" />
                    <circle cx="6" cy="18" r="3" />
                    <circle cx="18" cy="16" r="3" />
                  </svg>
                </div>

                <div>
                  <h3
                    class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]"
                  >
                    Personal Library
                  </h3>
                  <p
                    class="mt-2.5 text-[15px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]"
                  >
                    Keep Playlists, Artists, Albums, Liked Songs, and Downloaded audio neatly
                    organized in a fast, distraction-free iPhone collection built for daily
                    listening.
                  </p>
                </div>
              </div>

              <!-- Subtle iOS Library Surface Preview -->
              <div
                class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]"
              >
                @for (item of libraryCollections; track item.label) {
                  <div
                    class="liquid-glass-subtle rounded-2xl px-3.5 py-2.5 flex items-center gap-2.5"
                  >
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      [style.background]="item.tint"
                      aria-hidden="true"
                    ></span>
                    <span
                      class="text-[13px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7] truncate"
                    >
                      {{ item.label }}
                    </span>
                  </div>
                }
              </div>
            </article>

            <!-- Card 2: YouTube Account Sync (5 cols) -->
            <article
              class="liquid-glass liquid-glass-interactive lg:col-span-5 rounded-[30px] p-7 sm:p-8 flex flex-col justify-between gap-7"
            >
              <div class="space-y-4">
                <div
                  class="w-12 h-12 rounded-2xl flex items-center justify-center bg-gradient-to-br from-[#0071E3] to-[#2997FF] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_22px_-6px_rgba(0,113,227,0.45)]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-6 h-6"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                    <path d="M16 16h5v5" />
                  </svg>
                </div>

                <div>
                  <h3
                    class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]"
                  >
                    YouTube Account Sync
                  </h3>
                  <p
                    class="mt-2.5 text-[15px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]"
                  >
                    Optional read-only Google Sign-In imports your Liked Music, playlists, and
                    subscribed artists automatically — without ever modifying your YouTube
                    account.
                  </p>
                </div>
              </div>

              <div
                class="liquid-glass-subtle rounded-2xl px-4 py-3 flex items-center justify-between gap-3"
              >
                <div class="min-w-0">
                  <p class="text-[11px] font-medium text-[#6e6e73] dark:text-[#98989f]">
                    Authorized OAuth Scope
                  </p>
                  <code
                    class="block text-[12px] font-medium text-[#0071E3] dark:text-[#2997FF] truncate mt-0.5"
                  >
                    youtube.readonly
                  </code>
                </div>
                <span
                  class="text-[12px] font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0"
                >
                  Read-Only
                </span>
              </div>
            </article>

            <!-- Card 3: Adaptive Music Radio (5 cols) -->
            <article
              class="liquid-glass liquid-glass-interactive lg:col-span-5 rounded-[30px] p-7 sm:p-8 flex flex-col justify-between gap-7"
            >
              <div class="space-y-4">
                <div
                  class="w-12 h-12 rounded-2xl flex items-center justify-center bg-gradient-to-br from-[#FF375F] to-[#FF6B4A] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_22px_-6px_rgba(255,55,95,0.45)]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-6 h-6"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
                    <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
                    <circle cx="12" cy="12" r="2" />
                    <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
                    <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
                  </svg>
                </div>

                <div>
                  <h3
                    class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]"
                  >
                    Adaptive Music Radio
                  </h3>
                  <p
                    class="mt-2.5 text-[15px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]"
                  >
                    Tailored mixes, Quick Picks, and continuous recommendations adapt naturally to
                    what you play so every session flows seamlessly into the next track.
                  </p>
                </div>
              </div>

              <!-- Crisp Minimal Acoustic Wave Graphic -->
              <div
                class="liquid-glass-subtle rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3"
                aria-hidden="true"
              >
                <div class="flex items-end gap-1.5 h-7">
                  <span class="w-1.5 h-3 rounded-full bg-[#FA243C]/65 dark:bg-[#FF375F]/75"></span>
                  <span class="w-1.5 h-6 rounded-full bg-[#FA243C] dark:bg-[#FF375F]"></span>
                  <span class="w-1.5 h-4 rounded-full bg-[#FA243C]/80 dark:bg-[#FF375F]/85"></span>
                  <span class="w-1.5 h-7 rounded-full bg-[#0071E3] dark:bg-[#2997FF]"></span>
                  <span class="w-1.5 h-5 rounded-full bg-[#0071E3]/75 dark:bg-[#2997FF]/80"></span>
                  <span class="w-1.5 h-3.5 rounded-full bg-[#FA243C]/70 dark:bg-[#FF375F]/75"></span>
                  <span class="w-1.5 h-5 rounded-full bg-[#FA243C]/90 dark:bg-[#FF375F]"></span>
                </div>
                <span class="text-xs font-medium text-[#6e6e73] dark:text-[#98989f]">
                  Quick Picks &middot; Continuous Mix
                </span>
              </div>
            </article>

            <!-- Card 4: Cover-Reactive & Offline Ready (7 cols) with live Aurora Preview Switcher -->
            <article
              class="liquid-glass liquid-glass-interactive lg:col-span-7 rounded-[30px] p-7 sm:p-8 flex flex-col justify-between gap-7"
            >
              <div class="space-y-4">
                <div
                  class="w-12 h-12 rounded-2xl flex items-center justify-center bg-gradient-to-br from-[#1d1d1f] to-[#3a3a42] dark:from-[#f5f5f7] dark:to-[#d4d4dc] text-white dark:text-[#111114] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_10px_22px_-6px_rgba(0,0,0,0.3)]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-6 h-6"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M12 3v12" />
                    <path d="m8 11 4 4 4-4" />
                    <path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4" />
                  </svg>
                </div>

                <div>
                  <h3
                    class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]"
                  >
                    Cover-Reactive &amp; Offline Ready
                  </h3>
                  <p
                    class="mt-2.5 text-[15px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]"
                  >
                    Artwork-matched Light and Dark Liquid Glass canvases, synced music video
                    playback, dependable local offline listening, and native iOS Lock Screen
                    controls.
                  </p>
                </div>
              </div>

              <!-- Interactive Cover-Reactive Aurora Swatch Bar -->
              <div class="pt-3 border-t border-black/[0.06] dark:border-white/[0.08] space-y-3">
                <div class="flex items-center justify-between gap-2 text-xs">
                  <span class="font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                    Preview Cover-Reactive Aurora
                  </span>
                  <span class="text-[#6e6e73] dark:text-[#98989f]">
                    Click an album palette to tint this page
                  </span>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  @for (opt of auroraOptions; track opt.id) {
                    <button
                      type="button"
                      (click)="selectAurora(opt.id)"
                      [attr.aria-pressed]="theme.aurora() === opt.id"
                      class="liquid-glass-subtle flex items-center gap-2.5 px-3 py-2 rounded-2xl text-left cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
                      [class.ring-2]="theme.aurora() === opt.id"
                      [class.ring-[#FA243C]]="theme.aurora() === opt.id"
                      [class.dark:ring-[#FF375F]]="theme.aurora() === opt.id"
                    >
                      <span
                        class="w-5 h-5 rounded-lg shrink-0 shadow-sm ring-1 ring-black/10 dark:ring-white/20"
                        [style.background]="opt.swatch"
                        aria-hidden="true"
                      ></span>
                      <span
                        class="text-xs font-medium text-[#1d1d1f] dark:text-[#f5f5f7] truncate"
                      >
                        {{ opt.label }}
                      </span>
                    </button>
                  }
                </div>
              </div>
            </article>
          </div>
        </section>

        <!-- 3. Google & YouTube Data Transparency Highlight Card -->
        <section aria-labelledby="transparency-heading" class="cv-auto">
          <div class="liquid-glass rounded-[34px] p-7 sm:p-11 space-y-8">
            <div class="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6">
              <div class="space-y-3 max-w-3xl">
                <p
                  class="text-xs sm:text-[13px] font-semibold tracking-tight text-[#0071E3] dark:text-[#2997FF]"
                >
                  Google &amp; YouTube Data Transparency
                </p>
                <h2
                  id="transparency-heading"
                  class="font-display text-3xl sm:text-[34px] font-bold tracking-[-0.03em] leading-tight text-[#1d1d1f] dark:text-[#f5f5f7] [text-wrap:balance]"
                >
                  Guest Mode by default. Strict read-only when you choose to sync.
                </h2>
                <p class="text-[15px] sm:text-[16px] leading-[1.65] text-[#515154] dark:text-[#b4b4bd]">
                  Use A7 Music immediately in <strong class="font-semibold text-[#1d1d1f] dark:text-white">Guest Mode</strong>
                  with zero sign-in required and local-only storage on your iPhone. If you choose
                  optional <strong class="font-semibold text-[#1d1d1f] dark:text-white">&ldquo;Continue with Google&rdquo;</strong>,
                  A7 Music requests only your basic profile
                  (<code class="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[13px] text-[#1d1d1f] dark:text-[#f5f5f7]">userinfo.profile</code>,
                  <code class="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[13px] text-[#1d1d1f] dark:text-[#f5f5f7]">userinfo.email</code>)
                  and the strict read-only YouTube scope
                  (<code class="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[13px] text-[#0071E3] dark:text-[#2997FF] break-all">https://www.googleapis.com/auth/youtube.readonly</code>).
                </p>
                <p class="text-[15px] leading-[1.65] text-[#515154] dark:text-[#b4b4bd]">
                  A7 Music <strong class="font-semibold text-[#1d1d1f] dark:text-white">never posts, edits, uploads, or deletes</strong>
                  any YouTube content, <strong class="font-semibold text-[#1d1d1f] dark:text-white">never sells personal data</strong>,
                  contains <strong class="font-semibold text-[#1d1d1f] dark:text-white">zero ad trackers</strong>, and strictly complies with the
                  <a
                    href="https://developers.google.com/terms/api-data-policy"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                  >
                    Google API Services User Data Policy (Limited Use)
                  </a>.
                </p>
              </div>
            </div>

            <!-- 4 Mini Glass Trust Cards -->
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2.5">
                <div
                  class="w-9 h-9 rounded-xl flex items-center justify-center bg-[#0071E3]/12 dark:bg-[#2997FF]/18 text-[#0071E3] dark:text-[#2997FF]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-4.5 h-4.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </div>
                <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Strict Read-Only Scope
                </h3>
                <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
                  Uses <code class="text-[12px]">youtube.readonly</code> exclusively to import
                  likes, playlists, and subscriptions. Zero write permissions.
                </p>
              </div>

              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2.5">
                <div
                  class="w-9 h-9 rounded-xl flex items-center justify-center bg-[#FA243C]/12 dark:bg-[#FF375F]/18 text-[#FA243C] dark:text-[#FF375F]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-4.5 h-4.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>
                <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Owner-Scoped Cloud Rules
                </h3>
                <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
                  Synced metadata is isolated in Cloud Firestore behind strict
                  <code class="text-[12px]">request.auth.uid == userId</code> security rules.
                </p>
              </div>

              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2.5">
                <div
                  class="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-500/12 dark:bg-emerald-400/16 text-emerald-700 dark:text-emerald-400"
                  aria-hidden="true"
                >
                  <svg
                    class="w-4.5 h-4.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <path d="m4.9 4.9 14.2 14.2" />
                  </svg>
                </div>
                <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Zero Ads or AI Training
                </h3>
                <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
                  No ad SDKs, no IDFA tracking, no data brokerage, and never used to train
                  generalized AI or ML models.
                </p>
              </div>

              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2.5">
                <div
                  class="w-9 h-9 rounded-xl flex items-center justify-center bg-amber-500/12 dark:bg-amber-400/16 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                >
                  <svg
                    class="w-4.5 h-4.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" x2="9" y1="12" y2="12" />
                  </svg>
                </div>
                <h3 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Revoke Anytime
                </h3>
                <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
                  Sign out inside A7 Music, revoke access in Google Account permissions, or request
                  full cloud deletion within 30 days.
                </p>
              </div>
            </div>
          </div>
        </section>

        <!-- 4. Legal Quick-Access Cards -->
        <section aria-labelledby="legal-heading" class="cv-auto space-y-6">
          <div class="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
            <div>
              <h2
                id="legal-heading"
                class="font-display text-2xl sm:text-3xl font-bold tracking-[-0.03em] text-[#1d1d1f] dark:text-[#f5f5f7]"
              >
                Legal &amp; Compliance Documentation
              </h2>
              <p class="mt-1.5 text-[15px] text-[#515154] dark:text-[#a1a1aa]">
                Complete, plain-language disclosures for listeners, Apple App Review, and Google
                OAuth verification.
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
            <a
              routerLink="/privacy"
              class="liquid-glass liquid-glass-interactive group rounded-[28px] p-7 sm:p-8 flex flex-col justify-between gap-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FA243C]"
            >
              <div class="space-y-3">
                <div
                  class="w-11 h-11 rounded-2xl flex items-center justify-center bg-[#FA243C]/12 dark:bg-[#FF375F]/18 text-[#FA243C] dark:text-[#FF375F]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                </div>
                <h3
                  class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]"
                >
                  Privacy Policy
                </h3>
                <p class="text-[15px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]">
                  Detailed breakdown of Guest Mode, Google &amp; YouTube read-only scopes, Limited
                  Use compliance, owner-scoped Firestore security, and data deletion steps.
                </p>
              </div>

              <div
                class="inline-flex items-center gap-1.5 text-sm font-semibold text-[#FA243C] dark:text-[#FF375F]"
              >
                <span>Read Privacy Policy</span>
                <svg
                  class="w-4 h-4 transition-transform duration-200 group-hover:translate-x-1"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </div>
            </a>

            <a
              routerLink="/terms"
              class="liquid-glass liquid-glass-interactive group rounded-[28px] p-7 sm:p-8 flex flex-col justify-between gap-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
            >
              <div class="space-y-3">
                <div
                  class="w-11 h-11 rounded-2xl flex items-center justify-center bg-[#0071E3]/12 dark:bg-[#2997FF]/18 text-[#0071E3] dark:text-[#2997FF]"
                  aria-hidden="true"
                >
                  <svg
                    class="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                  </svg>
                </div>
                <h3
                  class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]"
                >
                  Terms of Service
                </h3>
                <p class="text-[15px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]">
                  Personal license scope, independent non-affiliation notice, mandatory YouTube
                  API Services disclosures, DMCA copyright protections, and liability terms.
                </p>
              </div>

              <div
                class="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0071E3] dark:text-[#2997FF]"
              >
                <span>Read Terms of Service</span>
                <svg
                  class="w-4 h-4 transition-transform duration-200 group-hover:translate-x-1"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </div>
            </a>
          </div>
        </section>
      </div>
    </main>
  `,
})
export class OverviewPage {
  readonly theme = inject(ThemeState);
  readonly auroraOptions = AURORA_OPTIONS;

  readonly libraryCollections = [
    {label: 'Playlists', tint: '#FA243C'},
    {label: 'Liked Songs', tint: '#FF375F'},
    {label: 'Artists', tint: '#0071E3'},
    {label: 'Albums', tint: '#8B5CF6'},
    {label: 'Downloads', tint: '#10B981'},
    {label: 'Recently Played', tint: '#F59E0B'},
  ];

  selectAurora(preset: AuroraPreset): void {
    this.theme.setAurora(preset);
  }
}

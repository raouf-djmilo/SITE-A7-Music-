import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import {RouterLink} from '@angular/router';

interface TocItem {
  id: string;
  num: string;
  label: string;
}

@Component({
  selector: 'app-terms-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <main class="page-enter px-4 sm:px-6 pt-10 sm:pt-16 pb-8">
      <div class="mx-auto max-w-5xl space-y-10 sm:space-y-12">
        <!-- Glossy Hero Header -->
        <header class="liquid-glass rounded-[34px] p-7 sm:p-11">
          <div class="space-y-4 max-w-3xl">
            <p class="text-xs sm:text-[13px] font-semibold tracking-tight text-[#0071E3] dark:text-[#2997FF]">
              User Agreement &amp; Platform Notices
            </p>
            <h1
              class="font-display text-4xl sm:text-5xl font-bold tracking-[-0.035em] leading-[1.06] text-[#1d1d1f] dark:text-[#f5f5f7] [text-wrap:balance]"
            >
              Terms of Service
            </h1>
            <p class="text-[16px] leading-[1.6] text-[#515154] dark:text-[#b4b4bd]">
              The terms governing your personal use of the A7 Music mobile applications (iPhone
              &amp; Android), our official Web Player and portal at music.a7guide.click, optional
              YouTube API integration, and intellectual property protections.
            </p>
          </div>

          <div
            class="mt-7 pt-5 border-t border-black/[0.07] dark:border-white/[0.09] flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-[#515154] dark:text-[#a1a1aa]"
          >
            <div>
              <span class="text-[#6e6e73] dark:text-[#86868b]">Effective Date:</span>
              <span class="ml-1.5 font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">March 1, 2026</span>
            </div>
            <span aria-hidden="true" class="hidden sm:inline text-black/20 dark:text-white/20">&middot;</span>
            <div>
              <span class="text-[#6e6e73] dark:text-[#86868b]">Last Updated:</span>
              <span class="ml-1.5 font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">December 4, 2026</span>
            </div>
            <span aria-hidden="true" class="hidden sm:inline text-black/20 dark:text-white/20">&middot;</span>
            <div>
              <span class="text-[#6e6e73] dark:text-[#86868b]">Official Portal:</span>
              <a
                href="https://music.a7guide.click/terms"
                class="ml-1.5 font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                music.a7guide.click
              </a>
            </div>
          </div>
        </header>

        <!-- 4-Card "Key Terms at a Glance" Strip -->
        <section aria-label="Key Terms at a Glance" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-[#0071E3]/12 dark:bg-[#2997FF]/18 text-[#0071E3] dark:text-[#2997FF]"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Personal Use License
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Limited, revocable license strictly for private, non-commercial listening on your
              personal iOS, Android, and web-enabled devices.
            </p>
          </div>

          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-[#FA243C]/12 dark:bg-[#FF375F]/18 text-[#FA243C] dark:text-[#FF375F]"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4" />
                <path d="M12 8h.01" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Independent Client
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              A7 Music is independent and not affiliated with Apple Inc., Apple Music, Google LLC,
              Android, or YouTube.
            </p>
          </div>

          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-500/12 dark:bg-emerald-400/16 text-emerald-700 dark:text-emerald-400"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <path d="m9 15 2 2 4-4" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              YouTube Terms Apply
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Optional YouTube API sync features are governed by YouTube&rsquo;s Terms of Service
              and Google&rsquo;s Privacy Policy.
            </p>
          </div>

          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-amber-500/12 dark:bg-amber-400/16 text-amber-700 dark:text-amber-300"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              No Hosted Media
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              A7 Music is a client interface and hosts zero third-party audio or video. Rights
              belong to their owners.
            </p>
          </div>
        </section>

        <!-- Pill Table of Contents -->
        <nav aria-label="Terms of Service sections" class="liquid-glass rounded-[26px] p-4 sm:p-5">
          <p class="text-xs font-semibold text-[#6e6e73] dark:text-[#98989f] px-1 mb-3">
            Table of Contents
          </p>
          <div class="flex flex-wrap gap-2">
            @for (item of toc; track item.id) {
              <button
                type="button"
                (click)="scrollTo(item.id)"
                class="px-3.5 py-1.5 rounded-full text-xs sm:text-[13px] font-medium transition-all cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
                [class.bg-[#0071E3]]="activeSection() === item.id"
                [class.dark:bg-[#2997FF]]="activeSection() === item.id"
                [class.text-white]="activeSection() === item.id"
                [class.shadow-sm]="activeSection() === item.id"
                [class.liquid-glass-subtle]="activeSection() !== item.id"
                [class.text-[#515154]]="activeSection() !== item.id"
                [class.dark:text-[#d1d1d6]]="activeSection() !== item.id"
                [class.hover:text-[#1d1d1f]]="activeSection() !== item.id"
                [class.dark:hover:text-white]="activeSection() !== item.id"
              >
                {{ item.num }}. {{ item.label }}
              </button>
            }
          </div>
        </nav>

        <!-- 13 Legal Sections -->
        <div class="space-y-6">
          <!-- 1. Acceptance of Terms & Eligibility -->
          <section id="acceptance" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              1. Acceptance of Terms &amp; Eligibility
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              By downloading, installing, accessing, or using the <strong class="font-semibold text-[#1d1d1f] dark:text-white">A7 Music</strong>
              mobile applications (iOS/iPhone and Android) or our official website and Web Player at
              <a
                href="https://music.a7guide.click/"
                class="text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                https://music.a7guide.click/
              </a>
              (collectively, the &ldquo;Service&rdquo;), you agree to be legally bound by these
              Terms of Service (&ldquo;Terms&rdquo;) and our
              <a
                routerLink="/privacy"
                class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                Privacy Policy
              </a>. If you do not agree to these Terms, you must immediately cease using the Service
              and uninstall the application.
            </p>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              You represent that you are at least 13 years of age (or the applicable minimum age of
              digital consent in your country of residence) and possess the legal capacity to enter
              into these Terms, or that you are using the Service with the explicit consent and
              supervision of a parent or legal guardian.
            </p>
          </section>

          <!-- 2. Service Description & Explicit Non-Affiliation Disclaimer -->
          <section id="service-description" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              2. Service Description &amp; Explicit Non-Affiliation Disclaimer
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              A7 Music is a personal cross-platform music player and library management interface
              for iPhone (iOS), Android, and the Web (<code class="text-[13px]">music.a7guide.click</code>)
              offering cover-reactive Liquid Glass visuals, playlist and artist organization,
              adaptive radio recommendations, local offline playback management on mobile devices,
              and optional read-only Google &amp; YouTube library synchronization.
            </p>
            <div class="liquid-glass-subtle rounded-2xl p-5 text-[14.5px] leading-relaxed text-[#515154] dark:text-[#c7c7cf]">
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">Explicit Non-Affiliation Notice:</strong>
              A7 Music is an independent software project. It is
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">not affiliated with, endorsed by, sponsored by, or officially connected with</strong>
              Apple Inc., Apple Music, Google LLC, Alphabet Inc., Android, or YouTube. &ldquo;Apple,&rdquo;
              &ldquo;iPhone,&rdquo; &ldquo;iOS,&rdquo; and &ldquo;Apple Music&rdquo; are trademarks
              of Apple Inc. &ldquo;Google,&rdquo; &ldquo;Android,&rdquo; &ldquo;Google Play,&rdquo;
              &ldquo;YouTube,&rdquo; and &ldquo;Firebase&rdquo; are trademarks of Google LLC. All
              trademarks remain the exclusive property of their respective owners.
            </div>
          </section>

          <!-- 3. Limited Personal Non-Commercial License & Acceptable Use / Prohibitions -->
          <section id="license-acceptable-use" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              3. Limited Personal Non-Commercial License &amp; Acceptable Use
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              Subject to your full compliance with these Terms, we grant you a limited,
              non-exclusive, non-transferable, non-sublicensable, revocable license to install and
              use A7 Music on personal iOS, Android, or web-browser devices you own or control
              solely for your personal, non-commercial entertainment.
            </p>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              You agree that you will <strong class="font-semibold text-[#1d1d1f] dark:text-white">not</strong>:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                Use the Service for any commercial purpose, public performance, broadcast, resale,
                or paid redistribution without prior written permission.
              </li>
              <li>
                Reverse engineer, decompile, disassemble, tamper with, or attempt to extract the
                source code, OAuth credentials, or security mechanisms of A7 Music, except where
                expressly permitted by non-waivable applicable law.
              </li>
              <li>
                Deploy automated scripts, bots, scrapers, or excessive requests that overload our
                infrastructure or third-party APIs.
              </li>
              <li>
                Circumvent technical protection measures, access controls, or rate limits, or use
                A7 Music in any manner that violates copyright, privacy, or local laws.
              </li>
            </ul>
          </section>

          <!-- 4. Accounts, Google Sign-In & Mandatory YouTube API Services Notice -->
          <section id="accounts-youtube-notice" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-5">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              4. Accounts, Google Sign-In &amp; Mandatory YouTube API Services Notice
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              You may use A7 Music in Guest Mode on iPhone, Android, or the Web Player without
              creating an account. If you optionally choose &ldquo;Sign In with Google,&rdquo; A7
              Music authenticates your unified account across all three platforms via official
              Google OAuth 2.0 flows to synchronize your Liked Songs, Playlists, and Favorite
              Artists in Cloud Firestore. On mobile apps, you may additionally authorize optional
              read-only YouTube access (<code class="text-[13px]">youtube.readonly</code>) to import
              your YouTube library. You remain responsible for maintaining the security of your
              Google account and device.
            </p>

            <div
              class="rounded-2xl p-5 sm:p-6 bg-[#0071E3]/[0.07] dark:bg-[#2997FF]/[0.12] border border-[#0071E3]/20 dark:border-[#2997FF]/25 space-y-3"
            >
              <p class="text-xs font-semibold tracking-tight text-[#0071E3] dark:text-[#2997FF]">
                Mandatory YouTube API Services Binding Notice
              </p>
              <p class="text-[15px] leading-[1.65] text-[#1d1d1f] dark:text-[#f5f5f7]">
                By using A7 Music&rsquo;s optional YouTube integration and API-connected features,
                you expressly agree to be bound by the
                <a
                  href="https://www.youtube.com/t/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-semibold text-[#0071E3] dark:text-[#2997FF] underline decoration-[#0071E3]/40 hover:decoration-[#0071E3]"
                >
                  YouTube Terms of Service (https://www.youtube.com/t/terms)
                </a>
                and acknowledge that Google&rsquo;s data practices are governed by the
                <a
                  href="https://policies.google.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-semibold text-[#0071E3] dark:text-[#2997FF] underline decoration-[#0071E3]/40 hover:decoration-[#0071E3]"
                >
                  Google Privacy Policy (https://policies.google.com/privacy)
                </a>. You may revoke A7 Music&rsquo;s access at any time via
                <a
                  href="https://myaccount.google.com/permissions"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-semibold text-[#0071E3] dark:text-[#2997FF] underline decoration-[#0071E3]/40 hover:decoration-[#0071E3]"
                >
                  Google Account Security Settings
                </a>.
              </p>
            </div>
          </section>

          <!-- 5. Third-Party Content, Intellectual Property & DMCA / Copyright Protection -->
          <section id="ip-dmca" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              5. Third-Party Content, Intellectual Property &amp; DMCA Protection
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">Client-Only Architecture:</strong>
              A7 Music operates strictly as a client-side media interface and personal library
              organizer. A7 Music does <strong class="font-semibold text-[#1d1d1f] dark:text-white">not</strong>
              host, upload, store, or distribute any third-party copyrighted audio recordings,
              music videos, lyrics, or album artwork on its servers.
            </p>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              All third-party music, video streams, metadata, trademarks, artist names, and cover
              artwork remain the exclusive intellectual property of their respective copyright
              holders, record labels, publishers, or licensing platforms. All original A7 Music
              application code, Liquid Glass interface assets, branding, and website content are
              owned by A7 Music and protected by applicable intellectual property laws.
            </p>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">DMCA &amp; Copyright Notices:</strong>
              We respect the intellectual property rights of creators and rights holders. Because
              third-party media is served directly by external platforms, primary removal requests
              should be directed to the hosting platform. For any copyright or DMCA inquiry
              concerning A7 Music or <code class="text-[13px]">music.a7guide.click</code>, please
              contact us at
              <a
                href="mailto:a7jmilo@gmail.com?subject=A7%20Music%20Copyright%20%2F%20DMCA%20Notice"
                class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                a7jmilo&#64;gmail.com
              </a>
              with sufficient detail to identify the copyrighted work and requested action.
            </p>
          </section>

          <!-- 6. Offline Playback & User Responsibility -->
          <section id="offline-playback" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              6. Offline Playback &amp; User Responsibility
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              A7 Music provides local library management and offline playback features on mobile
              devices (iPhone &amp; Android), alongside browser-based streaming in our official Web
              Player. You are solely responsible for ensuring that any audio files, playlists, or
              cached media you store or play locally on your device comply with applicable copyright
              laws, platform terms, and personal use rights in your jurisdiction, and for managing
              available storage space on your device.
            </p>
          </section>

          <!-- 7. Software / OTA Updates, Third-Party APIs & Service Availability -->
          <section id="updates-availability" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              7. Software / OTA Updates, Third-Party APIs &amp; Service Availability
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We may release software patches, iOS and Android compatibility updates, Web Player
              improvements, or over-the-air (OTA) configuration enhancements to improve security,
              reliability, or Liquid Glass performance. Certain features depend on third-party
              infrastructure and APIs — including Apple iOS and Google Android frameworks,
              Cloudflare Edge infrastructure, Firebase/Google Cloud, Google Sign-In, and YouTube
              Data APIs. We cannot guarantee uninterrupted availability, and features may be
              modified, rate-limited, or discontinued if third-party APIs change, impose quotas, or
              cease operation.
            </p>
          </section>

          <!-- 8. Disclaimer of Warranties -->
          <section id="disclaimer" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              8. Disclaimer of Warranties
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE SERVICE IS PROVIDED ON AN
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">&ldquo;AS IS&rdquo;</strong>
              AND
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">&ldquo;AS AVAILABLE&rdquo;</strong>
              BASIS WITHOUT WARRANTIES OF ANY KIND, WHETHER EXPRESS, IMPLIED, STATUTORY, OR
              OTHERWISE. WE EXPRESSLY DISCLAIM ALL IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS
              FOR A PARTICULAR PURPOSE, TITLE, QUIET ENJOYMENT, ACCURACY, AND NON-INFRINGEMENT. WE
              DO NOT WARRANT THAT THE SERVICE WILL BE UNINTERRUPTED, ERROR-FREE, SECURE AT ALL
              TIMES, OR COMPATIBLE WITH EVERY FUTURE OS OR THIRD-PARTY API CHANGE.
            </p>
          </section>

          <!-- 9. Limitation of Liability -->
          <section id="limitation-liability" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              9. Limitation of Liability
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              TO THE FULLEST EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL A7 MUSIC OR ITS
              DEVELOPER BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY,
              OR PUNITIVE DAMAGES — INCLUDING LOSS OF DATA, LOSS OF PLAYLISTS OR LOCAL CACHE,
              DEVICE ISSUES, OR BUSINESS INTERRUPTION — ARISING OUT OF OR RELATING TO YOUR USE OR
              INABILITY TO USE THE SERVICE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.
            </p>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              WHERE LIABILITY CANNOT BE FULLY EXCLUDED BY LAW, OUR TOTAL AGGREGATE LIABILITY FOR
              ALL CLAIMS RELATING TO THE SERVICE SHALL NOT EXCEED THE GREATER OF FIFTY U.S. DOLLARS
              (USD $50.00) OR THE AMOUNT YOU ACTUALLY PAID DIRECTLY TO A7 MUSIC DURING THE TWELVE
              (12) MONTHS PRECEDING THE EVENT GIVING RISE TO THE CLAIM.
            </p>
          </section>

          <!-- 10. Indemnification -->
          <section id="indemnification" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              10. Indemnification
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              You agree to defend, indemnify, and hold harmless A7 Music and its developer from and
              against any third-party claims, liabilities, damages, losses, and reasonable legal
              fees arising out of or relating to: (a) your misuse of the Service; (b) your
              violation of these Terms or any third-party terms (including the YouTube Terms of
              Service); or (c) your infringement of any intellectual property, privacy, or other
              rights of any third party.
            </p>
          </section>

          <!-- 11. Termination & Suspension -->
          <section id="termination" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              11. Termination &amp; Suspension
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              You may terminate your use of A7 Music at any time by signing out, revoking Google
              permissions, uninstalling the application, and requesting cloud data deletion under
              our Privacy Policy. We reserve the right to suspend or terminate access to optional
              cloud-synced features or discontinue the Service at any time if we reasonably believe
              you have violated these Terms, abused third-party APIs, or if required for technical
              or legal reasons. Sections relating to intellectual property, disclaimers, limitation
              of liability, and indemnification survive termination.
            </p>
          </section>

          <!-- 12. Severability, No Waiver, Entire Agreement & Modifications -->
          <section id="general-provisions" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              12. Severability, No Waiver, Entire Agreement &amp; Modifications
            </h2>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Severability:</strong>
                If any provision of these Terms is held unenforceable or invalid, that provision
                will be enforced to the maximum extent permissible and the remaining provisions will
                remain in full force and effect.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">No Waiver:</strong>
                Failure to enforce any right or provision of these Terms does not constitute a
                waiver of future enforcement of that or any other provision.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Entire Agreement:</strong>
                These Terms, together with our Privacy Policy, constitute the entire agreement
                between you and A7 Music regarding the Service and supersede prior understandings.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Modifications:</strong>
                We may revise these Terms from time to time by posting the updated version with a
                revised &ldquo;Last Updated&rdquo; date at
                <a
                  href="https://music.a7guide.click/terms"
                  class="text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  https://music.a7guide.click/terms
                </a>. Continued use of the Service after changes take effect constitutes your
                acceptance of the updated Terms.
              </li>
            </ul>
          </section>

          <!-- 13. Contact Information -->
          <section id="contact" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              13. Contact Information
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              Questions regarding these Terms of Service, copyright notices, or app support can be
              directed to our official contact channels:
            </p>
            <div class="liquid-glass-subtle rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div class="space-y-1 text-[14px]">
                <p class="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">A7 Music Legal &amp; Support</p>
                <p class="text-[#515154] dark:text-[#b4b4bd]">
                  Email:
                  <a
                    href="mailto:a7jmilo@gmail.com"
                    class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                  >
                    a7jmilo&#64;gmail.com
                  </a>
                </p>
                <p class="text-[#515154] dark:text-[#b4b4bd]">
                  Official Website:
                  <a
                    href="https://music.a7guide.click/"
                    class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                  >
                    https://music.a7guide.click/
                  </a>
                </p>
              </div>
              <a
                routerLink="/privacy"
                class="btn-glass-primary inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-full text-sm font-semibold whitespace-nowrap shrink-0"
              >
                <span>View Privacy Policy</span>
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </a>
            </div>
          </section>
        </div>
      </div>
    </main>
  `,
})
export class TermsPage implements AfterViewInit {
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);

  readonly activeSection = signal<string>('acceptance');

  readonly toc: readonly TocItem[] = [
    {id: 'acceptance', num: '1', label: 'Acceptance'},
    {id: 'service-description', num: '2', label: 'Non-Affiliation'},
    {id: 'license-acceptable-use', num: '3', label: 'License & Use'},
    {id: 'accounts-youtube-notice', num: '4', label: 'YouTube Notice'},
    {id: 'ip-dmca', num: '5', label: 'IP & DMCA'},
    {id: 'offline-playback', num: '6', label: 'Offline Playback'},
    {id: 'updates-availability', num: '7', label: 'Updates & APIs'},
    {id: 'disclaimer', num: '8', label: 'Warranties'},
    {id: 'limitation-liability', num: '9', label: 'Liability'},
    {id: 'indemnification', num: '10', label: 'Indemnification'},
    {id: 'termination', num: '11', label: 'Termination'},
    {id: 'general-provisions', num: '12', label: 'General Terms'},
    {id: 'contact', num: '13', label: 'Contact'},
  ];

  ngAfterViewInit(): void {
    if (!isPlatformBrowser(this.platformId) || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            this.activeSection.set(entry.target.id);
            break;
          }
        }
      },
      {rootMargin: '-18% 0px -65% 0px', threshold: 0.01},
    );

    for (const item of this.toc) {
      const el = this.document.getElementById(item.id);
      if (el) {
        observer.observe(el);
      }
    }

    this.destroyRef.onDestroy(() => observer.disconnect());
  }

  scrollTo(id: string): void {
    this.activeSection.set(id);
    if (isPlatformBrowser(this.platformId)) {
      const el = this.document.getElementById(id);
      if (el) {
        el.scrollIntoView({behavior: 'smooth', block: 'start'});
      }
    }
  }
}

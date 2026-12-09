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
  selector: 'app-privacy-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <main class="page-enter px-4 sm:px-6 pt-10 sm:pt-16 pb-8">
      <div class="mx-auto max-w-5xl space-y-10 sm:space-y-12">
        <!-- Glossy Hero Header -->
        <header class="liquid-glass rounded-[34px] p-7 sm:p-11">
          <div class="space-y-4 max-w-3xl">
            <p class="text-xs sm:text-[13px] font-semibold tracking-tight text-[#FA243C] dark:text-[#FF375F]">
              Legal Transparency &amp; Data Protection
            </p>
            <h1
              class="font-display text-4xl sm:text-5xl font-bold tracking-[-0.035em] leading-[1.06] text-[#1d1d1f] dark:text-[#f5f5f7] [text-wrap:balance]"
            >
              Privacy Policy
            </h1>
            <p class="text-[16px] leading-[1.6] text-[#515154] dark:text-[#b4b4bd]">
              How A7 Music handles your personal library across iPhone (iOS), Android, and the Web
              Player, optional Google &amp; YouTube read-only sync, security architecture, and your
              rights to revoke or permanently delete data.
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
                href="https://music.a7guide.click/privacy"
                class="ml-1.5 font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                music.a7guide.click
              </a>
            </div>
          </div>
        </header>

        <!-- 4-Card "Privacy at a Glance" Summary Strip -->
        <section aria-label="Privacy at a Glance" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-[#FA243C]/12 dark:bg-[#FF375F]/18 text-[#FA243C] dark:text-[#FF375F]"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
                <path d="M12 18h.01" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Local Guest Mode
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Sign-in is completely optional. Use A7 Music locally on iPhone, Android, or the Web
              Player with zero cloud collection.
            </p>
          </div>

          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-[#0071E3]/12 dark:bg-[#2997FF]/18 text-[#0071E3] dark:text-[#2997FF]"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Strict Read-Only Sync
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              YouTube access is limited strictly to <code class="text-[12px]">youtube.readonly</code>.
              Never writes or deletes.
            </p>
          </div>

          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-500/12 dark:bg-emerald-400/16 text-emerald-700 dark:text-emerald-400"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Zero Trackers or Sales
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              No ad networks, no IDFA or AAID, no GPS location, no selling user data, and no AI
              model training.
            </p>
          </div>

          <div class="liquid-glass rounded-[24px] p-5 space-y-2">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center bg-amber-500/12 dark:bg-amber-400/16 text-amber-700 dark:text-amber-300"
              aria-hidden="true"
            >
              <svg class="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18" />
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              </svg>
            </div>
            <h2 class="font-display text-[15px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              Revoke &amp; Delete Anytime
            </h2>
            <p class="text-[13px] leading-relaxed text-[#515154] dark:text-[#a1a1aa]">
              Revoke via Google Account permissions anytime and request full cloud deletion within
              30 days.
            </p>
          </div>
        </section>

        <!-- Pill Table of Contents -->
        <nav aria-label="Privacy Policy sections" class="liquid-glass rounded-[26px] p-4 sm:p-5">
          <p class="text-xs font-semibold text-[#6e6e73] dark:text-[#98989f] px-1 mb-3">
            Table of Contents
          </p>
          <div class="flex flex-wrap gap-2">
            @for (item of toc; track item.id) {
              <button
                type="button"
                (click)="scrollTo(item.id)"
                class="px-3.5 py-1.5 rounded-full text-xs sm:text-[13px] font-medium transition-all cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
                [class.bg-[#FA243C]]="activeSection() === item.id"
                [class.dark:bg-[#FF375F]]="activeSection() === item.id"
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

        <!-- Legal Sections -->
        <div class="space-y-6">
          <!-- 1. Scope & Applicability -->
          <section id="scope" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              1. Scope &amp; Applicability
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              This Privacy Policy describes how <strong class="font-semibold text-[#1d1d1f] dark:text-white">A7 Music</strong>
              (&ldquo;A7 Music,&rdquo; &ldquo;we,&rdquo; &ldquo;us,&rdquo; or &ldquo;our&rdquo;)
              collects, accesses, stores, uses, and protects information when you use: (a) the A7
              Music mobile applications for iOS (iPhone) and Android; (b) our official browser Web
              Player and legal portal hosted at
              <a
                href="https://music.a7guide.click/"
                class="text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                https://music.a7guide.click/
              </a>; and (c) the secure HTTPS OAuth authentication redirect bridge hosted on our
              domain to facilitate optional Google Sign-In.
            </p>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">Independent App Disclaimer:</strong>
              A7 Music is an independent software product developed and maintained independently.
              A7 Music is not affiliated with, endorsed by, sponsored by, or officially connected
              with Apple Inc., Apple Music, Google LLC, Android, or YouTube.
            </p>
          </section>

          <!-- 2. Information We Access & Collect -->
          <section id="information-collected" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-5">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              2. Information We Access &amp; Collect
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We follow strict data minimization principles and only access or store the minimum
              information necessary to deliver features you explicitly choose to enable.
            </p>

            <!-- Structured Glass Table -->
            <div class="overflow-x-auto rounded-2xl border border-black/[0.08] dark:border-white/[0.1]">
              <table class="w-full text-left border-collapse min-w-[640px]">
                <thead>
                  <tr class="bg-black/[0.03] dark:bg-white/[0.05] text-xs font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                    <th class="py-3.5 px-4 border-b border-black/[0.07] dark:border-white/[0.09]">Category</th>
                    <th class="py-3.5 px-4 border-b border-black/[0.07] dark:border-white/[0.09]">Data / Scope</th>
                    <th class="py-3.5 px-4 border-b border-black/[0.07] dark:border-white/[0.09]">Storage &amp; Purpose</th>
                    <th class="py-3.5 px-4 border-b border-black/[0.07] dark:border-white/[0.09]">Required?</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-black/[0.06] dark:divide-white/[0.08] text-[13.5px] leading-relaxed text-[#515154] dark:text-[#c7c7cf]">
                  <tr>
                    <td class="py-4 px-4 font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] align-top">
                      Guest Mode Library
                    </td>
                    <td class="py-4 px-4 align-top">
                      Local playlists, favorites, listening preferences, theme settings, and cached
                      offline media references.
                    </td>
                    <td class="py-4 px-4 align-top">
                      Stored exclusively on your device (iPhone, Android, or browser local storage).
                      Never transmitted to our cloud servers.
                    </td>
                    <td class="py-4 px-4 align-top whitespace-nowrap font-medium text-emerald-700 dark:text-emerald-400">
                      Local Only
                    </td>
                  </tr>
                  <tr>
                    <td class="py-4 px-4 font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] align-top">
                      Google Basic Profile
                    </td>
                    <td class="py-4 px-4 align-top">
                      <code class="text-xs text-[#0071E3] dark:text-[#2997FF]">openid</code>,
                      <code class="text-xs text-[#0071E3] dark:text-[#2997FF]">userinfo.profile</code>,
                      <code class="text-xs text-[#0071E3] dark:text-[#2997FF]">userinfo.email</code>
                      (Account ID, display name, email address, avatar URL).
                    </td>
                    <td class="py-4 px-4 align-top">
                      Authenticates your optional account session and displays your signed-in
                      profile inside A7 Music.
                    </td>
                    <td class="py-4 px-4 align-top whitespace-nowrap">
                      Optional
                    </td>
                  </tr>
                  <tr>
                    <td class="py-4 px-4 font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] align-top">
                      YouTube Read-Only Data
                    </td>
                    <td class="py-4 px-4 align-top">
                      <code class="text-xs text-[#0071E3] dark:text-[#2997FF] break-all">https://www.googleapis.com/auth/youtube.readonly</code>
                      (Liked Music items, playlists, and subscribed artist channels).
                    </td>
                    <td class="py-4 px-4 align-top">
                      Optional read-only mobile import to populate your A7 Music library (Web Player
                      uses basic Google Sign-In + Cloud Firestore sync only). We cannot upload,
                      edit, comment, or delete anything on YouTube.
                    </td>
                    <td class="py-4 px-4 align-top whitespace-nowrap">
                      Optional (Mobile)
                    </td>
                  </tr>
                  <tr>
                    <td class="py-4 px-4 font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] align-top">
                      Synced Library Metadata
                    </td>
                    <td class="py-4 px-4 align-top">
                      Track IDs, playlist titles, artwork metadata, liked states, and subscribed
                      artist metadata linked to your Firebase UID.
                    </td>
                    <td class="py-4 px-4 align-top">
                      Stored in user-scoped Cloud Firestore (<code class="text-xs">users/&#123;userId&#125;</code>)
                      to synchronize your library across your signed-in sessions.
                    </td>
                    <td class="py-4 px-4 align-top whitespace-nowrap">
                      Optional (Signed-In)
                    </td>
                  </tr>
                  <tr>
                    <td class="py-4 px-4 font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] align-top">
                      Temporary OAuth State
                    </td>
                    <td class="py-4 px-4 align-top">
                      Ephemeral cryptographic CSRF <code class="text-xs">state</code>, PKCE code
                      verifier, and authorization code during sign-in redirect.
                    </td>
                    <td class="py-4 px-4 align-top">
                      Transiently processed to prevent CSRF/interception attacks; discarded
                      immediately after token exchange.
                    </td>
                    <td class="py-4 px-4 align-top whitespace-nowrap">
                      During Sign-In Only
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="liquid-glass-subtle rounded-2xl p-4 sm:p-5 text-[14px] leading-relaxed text-[#515154] dark:text-[#c7c7cf]">
              <strong class="font-semibold text-[#1d1d1f] dark:text-white">Information We Never Collect:</strong>
              A7 Music does <strong class="font-semibold text-[#1d1d1f] dark:text-white">not</strong>
              collect or request precise GPS location, Contacts, Photos, Camera, Microphone audio,
              HealthKit data, SMS/call logs, browser history, or Apple&rsquo;s Identifier for
              Advertisers (IDFA), Google Advertising ID (AAID), or cross-app tracking telemetry.
            </div>
          </section>

          <!-- 3. How We Use Your Information -->
          <section id="how-we-use" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              3. How We Use Your Information
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We use the information described above exclusively to provide, maintain, and protect
              the core user-facing functionality of A7 Music:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Library Organization &amp; Playback:</strong>
                Display and organize your personal playlists, albums, artists, liked songs, and
                locally cached offline audio.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Optional Read-Only Sync:</strong>
                Import your YouTube Liked Music, playlists, and artist subscriptions into A7 Music
                when you explicitly authenticate with Google.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Personalized In-App Radio &amp; Quick Picks:</strong>
                Generate tailored mixes and continuous music recommendations inside your session
                based solely on your active library and listening selections.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Security &amp; Account Integrity:</strong>
                Verify authenticated sessions, enforce strict owner-only cloud database isolation,
                and respond to user support or data deletion inquiries.
              </li>
            </ul>
          </section>

          <!-- 4. Google API Services User Data Policy & YouTube API Compliance -->
          <section id="google-api-compliance" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-5">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              4. Google API Services User Data Policy &amp; YouTube API Compliance
            </h2>

            <!-- Highlighted Glass Callout -->
            <div
              class="rounded-2xl p-5 sm:p-6 bg-[#0071E3]/[0.07] dark:bg-[#2997FF]/[0.12] border border-[#0071E3]/20 dark:border-[#2997FF]/25 space-y-3"
            >
              <p class="text-xs font-semibold tracking-tight text-[#0071E3] dark:text-[#2997FF]">
                Google API Limited Use Disclosure
              </p>
              <p class="text-[15px] sm:text-[16px] font-medium leading-[1.65] text-[#1d1d1f] dark:text-[#f5f5f7]">
                A7 Music&rsquo;s use and transfer to any other app of information received from
                Google APIs will adhere to the
                <a
                  href="https://developers.google.com/terms/api-data-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-[#0071E3] dark:text-[#2997FF] underline decoration-[#0071E3]/40 hover:decoration-[#0071E3]"
                >
                  Google API Services User Data Policy
                </a>, including the Limited Use requirements.
              </p>
            </div>

            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              In strict accordance with Google&rsquo;s Limited Use requirements and the YouTube API
              Services policies, A7 Music explicitly commits to all of the following prohibitions:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">No Sale or Data Brokerage:</strong>
                We never sell, rent, lease, or transfer Google or YouTube user data to third-party
                data brokers, marketing platforms, or information resellers.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">No Advertising or Profiling:</strong>
                We never use Google or YouTube data to serve targeted, personalized, or
                retargeted advertisements, nor to determine creditworthiness or lending eligibility.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">No Unauthorized Human Inspection:</strong>
                We prohibit human reading of Google user data unless we obtain your affirmative
                agreement for specific support requests, it is necessary for security purposes (such
                as investigating abuse), or it is required to comply with applicable law.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">No Generalized AI/ML Model Training:</strong>
                We do not use data obtained through Google Workspace or YouTube APIs to develop,
                improve, or train generalized artificial intelligence (AI) or machine learning (ML)
                models.
              </li>
            </ul>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              Because A7 Music uses YouTube API Services when you opt into YouTube Account Sync,
              your use of those synced features is also subject to the
              <a
                href="https://www.youtube.com/t/terms"
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                YouTube Terms of Service
              </a>
              and the
              <a
                href="https://policies.google.com/privacy"
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                Google Privacy Policy
              </a>.
            </p>
          </section>

          <!-- 5. Data Storage, Security & Architecture -->
          <section id="security-architecture" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              5. Data Storage, Security &amp; Architecture
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We engineer A7 Music with layered administrative, technical, and cryptographic
              safeguards to protect your library and credentials:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Encryption in Transit &amp; at Rest:</strong>
                All communications between A7 Music (iPhone, Android, and Web Player), our HTTPS
                OAuth bridge, Cloudflare Edge CDN/Workers, Google APIs, and Firebase Cloud Firestore
                are encrypted using modern HTTPS/TLS. Cloud Firestore data is encrypted at rest by
                Google Cloud infrastructure.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Local Token Protection &amp; Revocation:</strong>
                OAuth access credentials are stored securely on your device using platform-protected
                storage mechanisms (iOS Keychain, Android secure storage, or browser session
                controls) and are cleared and revoked when you sign out of A7 Music.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Zero-Trust Owner-Only Cloud Rules:</strong>
                Firebase Cloud Firestore enforces strict server-side security rules verifying
                <code class="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08] text-[13px] text-[#1d1d1f] dark:text-[#f5f5f7]">request.auth != null &amp;&amp; request.auth.uid == userId</code>,
                ensuring no other user can read, list, or modify your synced metadata.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Strict OAuth Redirect URI Allowlist:</strong>
                Google OAuth flows are restricted exclusively to verified redirect endpoints hosted
                under <code class="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08] text-[13px]">music.a7guide.click</code>
                and our verified iOS and Android application redirect schemes.
              </li>
            </ul>
          </section>

          <!-- 6. Data Retention, Revocation & Deletion -->
          <section id="retention-deletion" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-5">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              6. Data Retention, Revocation &amp; Deletion
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We retain synced metadata only for as long as you maintain an active optional signed-in
              session. Guest Mode data remains strictly on your device until you clear it or
              uninstall the app. You can revoke access and erase your data at any time in three
              straightforward steps:
            </p>

            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2">
                <span class="text-xs font-semibold text-[#FA243C] dark:text-[#FF375F]">Step 1</span>
                <h3 class="font-display text-[16px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Sign Out or Uninstall
                </h3>
                <p class="text-[13.5px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]">
                  Sign out inside A7 Music settings to immediately clear local tokens and disconnect
                  sync. Uninstalling A7 Music (or clearing site storage in your browser for the Web
                  Player) removes all locally stored library files and caches from your device.
                </p>
              </div>

              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2">
                <span class="text-xs font-semibold text-[#0071E3] dark:text-[#2997FF]">Step 2</span>
                <h3 class="font-display text-[16px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Revoke Google Permissions
                </h3>
                <p class="text-[13.5px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]">
                  Visit the
                  <a
                    href="https://myaccount.google.com/permissions"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline break-words"
                  >
                    Google Security Permissions page
                  </a>
                  and remove A7 Music to immediately invalidate all OAuth grants from Google&rsquo;s
                  servers.
                </p>
              </div>

              <div class="liquid-glass-subtle rounded-2xl p-5 space-y-2">
                <span class="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Step 3</span>
                <h3 class="font-display text-[16px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Permanent Cloud Deletion
                </h3>
                <p class="text-[13.5px] leading-relaxed text-[#515154] dark:text-[#b4b4bd]">
                  Email
                  <a
                    href="mailto:a7jmilo@gmail.com?subject=A7%20Music%20Data%20Deletion%20Request"
                    class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                  >
                    a7jmilo&#64;gmail.com
                  </a>
                  from your account email address to request permanent deletion of all cloud-synced
                  Firestore records. We verify and complete deletion within
                  <strong class="font-semibold text-[#1d1d1f] dark:text-white">30 days</strong>.
                </p>
              </div>
            </div>
          </section>

          <!-- 7. Data Sharing & Third-Party Service Providers -->
          <section id="data-sharing" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              7. Data Sharing &amp; Third-Party Service Providers
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We <strong class="font-semibold text-[#1d1d1f] dark:text-white">never sell</strong>
              your personal information to anyone. We share limited infrastructure data strictly
              with trusted cloud sub-processors required to operate the service:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Google Cloud / Firebase Infrastructure:</strong>
                Used strictly for Firebase Authentication and owner-scoped Cloud Firestore metadata
                storage (if signed in) shared across your iOS, Android, and Web Player sessions.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Cloudflare Edge Network (Pages &amp; Workers):</strong>
                Used to host and serve our official website (<code class="text-[13px]">music.a7guide.click</code>),
                Web Player interface, and stateless music-metadata API routing with global TLS
                encryption and DDoS protection.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Legal Obligations:</strong>
                We may disclose limited information only if strictly required by valid subpoena,
                court order, or applicable law, or to protect the safety and integrity of our users
                and systems.
              </li>
            </ul>
            <div class="liquid-glass-subtle rounded-2xl p-4 sm:p-5 space-y-2.5 text-[13.5px] text-[#515154] dark:text-[#c7c7cf]">
              <p class="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                Authoritative External Policy &amp; Security References
              </p>
              <div class="flex flex-wrap gap-x-5 gap-y-2">
                <a
                  href="https://developers.google.com/terms/api-data-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  Google API User Data Policy
                </a>
                <a
                  href="https://www.youtube.com/t/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  YouTube Terms of Service
                </a>
                <a
                  href="https://policies.google.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  Google Privacy Policy
                </a>
                <a
                  href="https://firebase.google.com/support/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  Firebase Privacy &amp; Security
                </a>
                <a
                  href="https://www.cloudflare.com/privacypolicy/"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
                >
                  Cloudflare Privacy Policy
                </a>
              </div>
            </div>
          </section>

          <!-- 8. Your Privacy Rights -->
          <section id="privacy-rights" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              8. Your Privacy Rights (GDPR, CCPA &amp; Global)
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              Regardless of where you reside — including under the European Economic Area / UK
              General Data Protection Regulation (GDPR), the California Consumer Privacy Act and
              California Privacy Rights Act (CCPA/CPRA), and comparable global laws — we honor the
              following rights:
            </p>
            <ul class="list-disc pl-5 space-y-2 text-[15px] leading-[1.65] text-[#515154] dark:text-[#c7c7cf]">
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Right of Access &amp; Portability:</strong>
                Request confirmation of whether we process your personal data and receive a
                structured copy of your synced metadata.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Right to Rectification:</strong>
                Request correction of inaccurate profile or metadata records.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Right to Erasure (&ldquo;Right to be Forgotten&rdquo;):</strong>
                Request permanent deletion of your account and all cloud-synced records.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Right to Withdraw Consent:</strong>
                Revoke Google/YouTube OAuth permissions at any time without affecting your ability
                to continue using A7 Music in Guest Mode.
              </li>
              <li>
                <strong class="font-semibold text-[#1d1d1f] dark:text-white">Right to Non-Discrimination:</strong>
                We will never deny core Guest Mode access or degrade service quality for exercising
                your privacy rights. We do not &ldquo;sell&rdquo; or &ldquo;share&rdquo; personal
                information for cross-context behavioral advertising as defined under CCPA/CPRA.
              </li>
            </ul>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              To exercise any of these rights, contact us at
              <a
                href="mailto:a7jmilo@gmail.com"
                class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                a7jmilo&#64;gmail.com
              </a>. We respond promptly and fulfill verified requests within 30 calendar days.
            </p>
          </section>

          <!-- 9. Children's Privacy -->
          <section id="childrens-privacy" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              9. Children&rsquo;s Privacy
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              A7 Music is not directed to children under the age of 13 (or the higher minimum
              digital consent age in your jurisdiction, such as 16 in certain EEA member states).
              We do not knowingly collect personal information from children under the applicable
              minimum age. If you are a parent or guardian and believe your child has provided
              personal data through optional account sign-in without verifiable parental consent,
              please contact
              <a
                href="mailto:a7jmilo@gmail.com"
                class="font-medium text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                a7jmilo&#64;gmail.com
              </a>
              so we can promptly delete the associated account and records.
            </p>
          </section>

          <!-- 10. International Data Transfers -->
          <section id="international-transfers" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              10. International Data Transfers
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              If you opt into cloud account sync, your synced metadata may be processed and stored
              on Google Cloud / Firebase servers located in the United States or other jurisdictions
              where Google Cloud maintains data centers. Such transfers rely on recognized legal
              safeguards, including Standard Contractual Clauses (SCCs) and Google Cloud&rsquo;s
              international data protection frameworks, to maintain equivalent protection of your
              personal information.
            </p>
          </section>

          <!-- 11. Changes to This Privacy Policy -->
          <section id="changes" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              11. Changes to This Privacy Policy
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              We may update this Privacy Policy periodically to reflect technical improvements,
              Apple App Store, Google Play, or Google API policy updates, or legal requirements. When we make
              material changes, we will update the &ldquo;Last Updated&rdquo; date at the top of
              this page and publish the revised policy at
              <a
                href="https://music.a7guide.click/privacy"
                class="text-[#0071E3] dark:text-[#2997FF] hover:underline"
              >
                https://music.a7guide.click/privacy
              </a>. Continued use of A7 Music after updated terms take effect signifies your
              acknowledgment of the revised policy.
            </p>
          </section>

          <!-- 12. Contact Information -->
          <section id="contact" class="cv-auto liquid-glass rounded-[28px] p-7 sm:p-9 space-y-4">
            <h2 class="font-display text-2xl font-bold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
              12. Contact Information
            </h2>
            <p class="text-[15px] leading-[1.7] text-[#515154] dark:text-[#c7c7cf]">
              If you have any questions regarding this Privacy Policy, Google/YouTube API data
              handling, or wish to exercise your privacy and deletion rights, please reach out
              directly:
            </p>
            <div class="liquid-glass-subtle rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div class="space-y-1 text-[14px]">
                <p class="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">A7 Music Privacy &amp; Support</p>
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
                routerLink="/terms"
                class="btn-glass-secondary inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-full text-sm font-semibold whitespace-nowrap shrink-0"
              >
                <span>View Terms of Service</span>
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
export class PrivacyPage implements AfterViewInit {
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);

  readonly activeSection = signal<string>('scope');

  readonly toc: readonly TocItem[] = [
    {id: 'scope', num: '1', label: 'Scope'},
    {id: 'information-collected', num: '2', label: 'Data Collected'},
    {id: 'how-we-use', num: '3', label: 'How We Use Data'},
    {id: 'google-api-compliance', num: '4', label: 'Google & YouTube API'},
    {id: 'security-architecture', num: '5', label: 'Security'},
    {id: 'retention-deletion', num: '6', label: 'Deletion & Revocation'},
    {id: 'data-sharing', num: '7', label: 'Third Parties'},
    {id: 'privacy-rights', num: '8', label: 'Your Rights'},
    {id: 'childrens-privacy', num: '9', label: "Children's Privacy"},
    {id: 'international-transfers', num: '10', label: 'Global Transfers'},
    {id: 'changes', num: '11', label: 'Policy Changes'},
    {id: 'contact', num: '12', label: 'Contact'},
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

import {isPlatformBrowser} from '@angular/common';
import {DestroyRef, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

/**
 * Lightweight PWA Install, Service Worker Registration & Online Connectivity Manager.
 * - Registers `/sw.js` cleanly in browser mode for standalone launch & offline app shell.
 * - Captures `beforeinstallprompt` for 1-tap Chromium/Android/Desktop install.
 * - Detects standalone mode (auto-hides install prompts when installed) and iOS Safari.
 * - Tracks `isOnline` for non-intrusive offline mode indication.
 */
@Injectable({providedIn: 'root'})
export class PwaInstall {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  readonly isInstallable = signal(false);
  readonly isInstalled = signal(false);
  readonly isIOS = signal(false);
  readonly isOnline = signal(true);

  private deferredPrompt: BeforeInstallPromptEvent | null = null;

  constructor() {
    if (!this.isBrowser || typeof window === 'undefined') return;

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as {standalone?: boolean}).standalone === true;
    this.isInstalled.set(standalone);

    const ua = (window.navigator.userAgent || '').toLowerCase();
    const ios =
      /iphone|ipad|ipod/.test(ua) ||
      (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
    this.isIOS.set(ios);
    this.isOnline.set(window.navigator.onLine !== false);

    // Register lightweight Service Worker for standalone PWA installability & offline shell
    if ('serviceWorker' in navigator) {
      const registerSw = () => {
        navigator.serviceWorker.register('/sw.js', {scope: '/'}).catch(() => {
          // Ignore registration errors inside restricted preview sandboxes
        });
      };
      if (document.readyState === 'complete') {
        registerSw();
      } else {
        window.addEventListener('load', registerSw, {once: true});
      }
    }

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      this.deferredPrompt = event as BeforeInstallPromptEvent;
      this.isInstallable.set(true);
    };

    const onAppInstalled = () => {
      this.isInstalled.set(true);
      this.isInstallable.set(false);
      this.deferredPrompt = null;
    };

    const onOnline = () => this.isOnline.set(true);
    const onOffline = () => this.isOnline.set(false);

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    this.destroyRef.onDestroy(() => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });
  }

  async promptInstall(): Promise<boolean> {
    if (!this.deferredPrompt) return false;
    try {
      await this.deferredPrompt.prompt();
      const {outcome} = await this.deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        this.isInstalled.set(true);
        this.isInstallable.set(false);
        this.deferredPrompt = null;
        return true;
      }
    } catch {
      // Ignore prompt dismissal
    }
    return false;
  }
}

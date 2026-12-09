import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {computed, inject, Injectable, PLATFORM_ID, signal} from '@angular/core';

export type ThemeMode = 'light' | 'dark';
export type AuroraPreset = 'rose' | 'ocean' | 'amber' | 'emerald';

export interface AuroraOption {
  id: AuroraPreset;
  label: string;
  track: string;
  swatch: string;
}

export const AURORA_OPTIONS: readonly AuroraOption[] = [
  {
    id: 'rose',
    label: 'Apple Rose',
    track: 'Crimson Vinyl',
    swatch: 'linear-gradient(135deg, #FA243C 0%, #FF375F 55%, #0071E3 100%)',
  },
  {
    id: 'ocean',
    label: 'Pacific Glass',
    track: 'Midnight Blue',
    swatch: 'linear-gradient(135deg, #0071E3 0%, #38BDF8 55%, #6366F1 100%)',
  },
  {
    id: 'amber',
    label: 'Warm Studio',
    track: 'Amber Dusk',
    swatch: 'linear-gradient(135deg, #F97316 0%, #FA243C 55%, #F59E0B 100%)',
  },
  {
    id: 'emerald',
    label: 'Acoustic Mint',
    track: 'Emerald Synth',
    swatch: 'linear-gradient(135deg, #10B981 0%, #0EA5E9 55%, #14B8A6 100%)',
  },
];

@Injectable({providedIn: 'root'})
export class ThemeState {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly document = inject(DOCUMENT);
  private readonly storageKey = 'a7music-theme';

  readonly mode = signal<ThemeMode>('light');
  readonly isDark = computed(() => this.mode() === 'dark');
  readonly aurora = signal<AuroraPreset>('rose');

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.initBrowserTheme();
    }
  }

  private initBrowserTheme(): void {
    let initial: ThemeMode = 'light';
    try {
      const saved = localStorage.getItem(this.storageKey);
      if (saved === 'dark' || saved === 'light') {
        initial = saved;
      } else {
        initial = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
    } catch {
      initial = this.document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    }

    this.applyTheme(initial, false);

    try {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      media.addEventListener('change', (event) => {
        const hasManualOverride = localStorage.getItem(this.storageKey);
        if (!hasManualOverride) {
          this.applyTheme(event.matches ? 'dark' : 'light', false);
        }
      });
    } catch {
      // Ignore matchMedia listener errors in restricted environments
    }
  }

  toggleTheme(): void {
    const next: ThemeMode = this.mode() === 'dark' ? 'light' : 'dark';
    this.applyTheme(next, true);
  }

  setAurora(preset: AuroraPreset): void {
    this.aurora.set(preset);
    if (isPlatformBrowser(this.platformId)) {
      if (preset === 'rose') {
        this.document.documentElement.removeAttribute('data-aurora');
      } else {
        this.document.documentElement.setAttribute('data-aurora', preset);
      }
    }
  }

  private applyTheme(mode: ThemeMode, persist: boolean): void {
    this.mode.set(mode);
    if (isPlatformBrowser(this.platformId)) {
      this.document.documentElement.classList.toggle('dark', mode === 'dark');
      if (persist) {
        try {
          localStorage.setItem(this.storageKey, mode);
        } catch {
          // Storage unavailable
        }
      }
    }
  }
}

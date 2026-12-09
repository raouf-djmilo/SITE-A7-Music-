import {DOCUMENT, isPlatformBrowser} from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  PLATFORM_ID,
  signal,
  viewChild,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {NavigationEnd, NavigationStart, Router, RouterOutlet} from '@angular/router';
import {filter} from 'rxjs';

import {PlayerEngine} from './core/player-engine';
import {ThemeState} from './core/theme';
import {AmbientAurora} from './shared/ambient-aurora';
import {SiteFooter} from './shared/footer';
import {GlobalMiniPlayer} from './shared/global-mini-player';
import {Navbar} from './shared/navbar';

const LEGAL_ROUTE_RE = /^\/(privacy|terms)(\/|$|\?|#)/i;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-root',
  imports: [RouterOutlet, AmbientAurora, Navbar, SiteFooter, GlobalMiniPlayer],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements AfterViewInit {
  protected readonly theme = inject(ThemeState);
  protected readonly player = inject(PlayerEngine);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);

  private readonly rootAudioRef = viewChild<ElementRef<HTMLAudioElement>>('rootAudio');
  private readonly rootYtDockRef = viewChild<ElementRef<HTMLElement>>('rootYtDock');

  /**
   * Synchronously resolved from the real browser/SSR URL on frame 0 so the Web Player root (`/`)
   * NEVER flashes the legal navbar/footer chrome during hydration or route transitions.
   */
  protected readonly isLegalRoute = signal<boolean>(this.detectInitialLegalRoute());

  constructor() {
    this.router.events
      .pipe(
        filter((e): e is NavigationStart | NavigationEnd => e instanceof NavigationStart || e instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        const url = event instanceof NavigationEnd ? event.urlAfterRedirects : event.url;
        this.isLegalRoute.set(LEGAL_ROUTE_RE.test(url));
      });
  }

  private detectInitialLegalRoute(): boolean {
    if (isPlatformBrowser(this.platformId)) {
      const path = this.document?.location?.pathname || '/';
      return LEGAL_ROUTE_RE.test(path);
    }
    return LEGAL_ROUTE_RE.test(this.router.url || '/');
  }

  ngAfterViewInit(): void {
    const audioEl = this.rootAudioRef()?.nativeElement;
    const ytDockEl = this.rootYtDockRef()?.nativeElement;
    if (audioEl && ytDockEl) {
      this.player.registerRootMediaHost(audioEl, ytDockEl);
    }
  }
}

import {ChangeDetectionStrategy, Component, input} from '@angular/core';

/**
 * High-Resolution Supersampled Brand Wordmark Image (`A7 Music` — text-only, no icon).
 * Uses 4x Retina Lanczos-filtered transparent PNG assets (`472x96` displayed at ~21-22px tall)
 * so Chromium/Windows renders silky, uniform Apple-grade typography immune to 1x ClearType
 * hinting glitches and completely unselectable.
 */
@Component({
  selector: 'app-brand-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'inline-flex items-center select-none pointer-events-none shrink-0',
  },
  template: `
    @if (forceLight()) {
      <img
        src="/a7-music-logo-light.png"
        alt="A7 Music"
        width="472"
        height="96"
        [style.height.px]="height()"
        draggable="false"
        decoding="async"
        class="block w-auto select-none pointer-events-none object-contain"
      />
    } @else {
      <img
        src="/a7-music-logo-dark.png"
        alt="A7 Music"
        width="472"
        height="96"
        [style.height.px]="height()"
        draggable="false"
        decoding="async"
        class="block dark:hidden w-auto select-none pointer-events-none object-contain"
      />
      <img
        src="/a7-music-logo-light.png"
        alt="A7 Music"
        width="472"
        height="96"
        [style.height.px]="height()"
        draggable="false"
        decoding="async"
        class="hidden dark:block w-auto select-none pointer-events-none object-contain"
      />
    }
  `,
})
export class BrandLogo {
  readonly height = input<number>(22);
  readonly forceLight = input<boolean>(false);
}

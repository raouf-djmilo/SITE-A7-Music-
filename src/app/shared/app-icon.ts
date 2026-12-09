import {ChangeDetectionStrategy, Component, computed, input, signal} from '@angular/core';

@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="relative inline-flex items-center justify-center overflow-hidden bg-gradient-to-b from-white via-[#fcfcfd] to-[#eceef2] select-none shrink-0"
      [class]="containerClasses()"
      aria-hidden="true"
    >
      @if (!imgFailed()) {
        <img
          src="/app-icon.png"
          alt="A7 Music App Icon"
          referrerpolicy="no-referrer"
          (error)="imgFailed.set(true)"
          class="relative z-0 w-full h-full object-cover"
        />
      } @else {
        <!-- Fallback crisp minimalist black beamed music note -->
        <svg
          viewBox="0 0 64 64"
          fill="none"
          [class]="svgClasses()"
          class="relative z-10"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M25.5 45.2C25.5 49.066 21.918 52.2 17.5 52.2C13.082 52.2 9.5 49.066 9.5 45.2C9.5 41.334 13.082 38.2 17.5 38.2C19.25 38.2 20.868 38.693 22.185 39.53V19.65C22.185 18.14 23.222 16.826 24.696 16.49L49.42 10.85C51.494 10.377 53.5 11.954 53.5 14.08V39.2C53.5 43.066 49.918 46.2 45.5 46.2C41.082 46.2 37.5 43.066 37.5 39.2C37.5 35.334 41.082 32.2 45.5 32.2C47.25 32.2 48.868 32.693 50.185 33.53V20.92L25.5 26.55V45.2Z"
            fill="#111114"
          />
        </svg>
      }
      <!-- Top glossy glass reflection -->
      <div
        class="pointer-events-none absolute inset-x-0 top-0 h-[48%] bg-gradient-to-b from-white/55 via-white/12 to-transparent z-10"
      ></div>
      <!-- Subtle diagonal liquid sheen -->
      <div
        class="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/25 via-transparent to-black/[0.04] z-10"
      ></div>
    </div>
  `,
})
export class AppIcon {
  readonly size = input<'sm' | 'md' | 'hero'>('md');
  readonly imgFailed = signal(false);

  readonly containerClasses = computed(() => {
    switch (this.size()) {
      case 'sm':
        return 'w-8 h-8 rounded-[9px] ring-1 ring-black/10 dark:ring-white/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_4px_12px_-2px_rgba(0,0,0,0.2)]';
      case 'hero':
        return 'w-24 h-24 sm:w-28 sm:h-28 rounded-[26px] sm:rounded-[30px] ring-1 ring-black/10 dark:ring-white/30 shadow-[inset_0_1.5px_0_rgba(255,255,255,1),inset_0_-2px_4px_rgba(0,0,0,0.06),0_24px_48px_-12px_rgba(15,23,42,0.28)] dark:shadow-[inset_0_1.5px_0_rgba(255,255,255,0.95),0_28px_60px_-10px_rgba(0,0,0,0.8)]';
      default:
        return 'w-12 h-12 rounded-[14px] ring-1 ring-black/10 dark:ring-white/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_8px_20px_-4px_rgba(0,0,0,0.22)]';
    }
  });

  readonly svgClasses = computed(() => {
    switch (this.size()) {
      case 'sm':
        return 'w-5 h-5';
      case 'hero':
        return 'w-14 h-14 sm:w-16 sm:h-16';
      default:
        return 'w-7 h-7';
    }
  });
}

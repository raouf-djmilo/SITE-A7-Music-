import {ChangeDetectionStrategy, Component, computed, input} from '@angular/core';

let nextCoverInstanceId = 0;

/**
 * Dynamic Procedural Editorial Cover Art Generator (`<app-procedural-mix-cover>`).
 * Generates Apple Music–inspired scalable vector cover artwork on the fly from
 * title, mood palette, seed, and acoustic motif — zero static image files needed.
 */
@Component({
  selector: 'app-procedural-mix-cover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block w-full h-full select-none overflow-hidden',
  },
  template: `
    <svg
      viewBox="0 0 400 400"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      [attr.aria-label]="title()"
      class="block w-full h-full select-none"
      shape-rendering="geometricPrecision"
      text-rendering="geometricPrecision"
    >
      <defs>
        <linearGradient [attr.id]="baseGradId" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" [attr.stop-color]="c0()" />
          <stop offset="52%" [attr.stop-color]="c1()" />
          <stop offset="100%" [attr.stop-color]="c2()" />
        </linearGradient>

        <radialGradient [attr.id]="orb1Id" [attr.cx]="geom().o1x" [attr.cy]="geom().o1y" r="65%">
          <stop offset="0%" [attr.stop-color]="c2()" stop-opacity="0.92" />
          <stop offset="55%" [attr.stop-color]="c1()" stop-opacity="0.35" />
          <stop offset="100%" [attr.stop-color]="c0()" stop-opacity="0" />
        </radialGradient>

        <radialGradient [attr.id]="orb2Id" [attr.cx]="geom().o2x" [attr.cy]="geom().o2y" r="58%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.48" />
          <stop offset="45%" [attr.stop-color]="c0()" stop-opacity="0.22" />
          <stop offset="100%" [attr.stop-color]="c2()" stop-opacity="0" />
        </radialGradient>

        <linearGradient [attr.id]="vignetteId" x1="0%" y1="35%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#000000" stop-opacity="0" />
          <stop offset="68%" stop-color="#000000" stop-opacity="0.22" />
          <stop offset="100%" stop-color="#000000" stop-opacity="0.58" />
        </linearGradient>
      </defs>

      <!-- Fluid Chromatic Mesh Base -->
      <rect width="400" height="400" [attr.fill]="'url(#' + baseGradId + ')'" />
      <rect width="400" height="400" [attr.fill]="'url(#' + orb1Id + ')'" />
      <rect width="400" height="400" [attr.fill]="'url(#' + orb2Id + ')'" />

      <!-- Procedural Acoustic Vector Motif -->
      @switch (motif()) {
        @case ('waves') {
          <g [attr.transform]="'rotate(' + geom().angle + ' 200 200)'" opacity="0.28">
            <path
              d="M -60 175 C 40 95, 160 255, 260 165 C 330 100, 400 185, 460 155"
              fill="none"
              stroke="#ffffff"
              stroke-width="26"
              stroke-linecap="round"
            />
            <path
              d="M -60 230 C 55 145, 165 305, 280 215 C 345 160, 405 235, 460 210"
              fill="none"
              stroke="#ffffff"
              stroke-width="14"
              stroke-linecap="round"
              opacity="0.72"
            />
            <path
              d="M -40 120 C 80 55, 195 195, 315 110 C 370 70, 420 125, 460 105"
              fill="none"
              stroke="#ffffff"
              stroke-width="7"
              stroke-linecap="round"
              opacity="0.55"
            />
          </g>
        }
        @case ('rings') {
          <g [attr.transform]="'translate(' + geom().shiftX + ' ' + geom().shiftY + ')'" opacity="0.26">
            <circle cx="240" cy="170" r="158" fill="none" stroke="#ffffff" stroke-width="2.5" />
            <circle cx="240" cy="170" r="118" fill="none" stroke="#ffffff" stroke-width="10" opacity="0.65" />
            <circle cx="240" cy="170" r="74" fill="none" stroke="#ffffff" stroke-width="22" opacity="0.45" />
            <circle cx="240" cy="170" r="34" fill="#ffffff" opacity="0.42" />
          </g>
        }
        @case ('prism') {
          <g [attr.transform]="'rotate(' + geom().angle + ' 200 185)'" opacity="0.24">
            <polygon points="200,32 348,288 52,288" fill="#ffffff" opacity="0.26" />
            <polygon points="225,74 352,294 98,294" fill="none" stroke="#ffffff" stroke-width="5" />
            <line x1="200" y1="32" x2="200" y2="335" stroke="#ffffff" stroke-width="2" opacity="0.55" />
          </g>
        }
        @default {
          <g opacity="0.26">
            <circle [attr.cx]="geom().cx1" [attr.cy]="geom().cy1" r="118" fill="#ffffff" opacity="0.34" />
            <circle [attr.cx]="geom().cx2" [attr.cy]="geom().cy2" r="82" fill="#ffffff" opacity="0.28" />
            <circle [attr.cx]="geom().cx3" [attr.cy]="geom().cy3" r="46" fill="#ffffff" opacity="0.45" />
          </g>
        }
      }

      <!-- Subtle Specular Top Rim + Bottom Legibility Vignette -->
      <rect width="400" height="400" [attr.fill]="'url(#' + vignetteId + ')'" />
      <rect x="0.75" y="0.75" width="398.5" height="398.5" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="1.5" />

      <!-- Top-Left A7 Music Vector Brand Stamp -->
      <g transform="translate(26, 26)" opacity="0.94">
        <g transform="scale(0.32)">
          <path
            d="M25.5 45.2C25.5 49.066 21.918 52.2 17.5 52.2C13.082 52.2 9.5 49.066 9.5 45.2C9.5 41.334 13.082 38.2 17.5 38.2C19.25 38.2 20.868 38.693 22.185 39.53V19.65C22.185 18.14 23.222 16.826 24.696 16.49L49.42 10.85C51.494 10.377 53.5 11.954 53.5 14.08V39.2C53.5 43.066 49.918 46.2 45.5 46.2C41.082 46.2 37.5 43.066 37.5 39.2C37.5 35.334 41.082 32.2 45.5 32.2C47.25 32.2 48.868 32.693 50.185 33.53V20.92L25.5 26.55V45.2Z"
            fill="#ffffff"
          />
        </g>
        <text
          x="22"
          y="15.5"
          fill="#ffffff"
          font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', system-ui, sans-serif"
          font-size="14"
          font-weight="700"
          letter-spacing="-0.3"
        >Music</text>
      </g>

      <!-- Editorial Kicker + Bold Title Lockup -->
      <text
        x="28"
        [attr.y]="titleLines().length > 1 ? 284 : 318"
        fill="#ffffff"
        fill-opacity="0.82"
        font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif"
        font-size="13"
        font-weight="700"
        letter-spacing="1.6"
      >{{ kicker().toUpperCase() }}</text>

      @for (line of titleLines(); track $index) {
        <text
          x="28"
          [attr.y]="(titleLines().length > 1 ? 326 : 362) + $index * 42"
          fill="#ffffff"
          font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', system-ui, sans-serif"
          font-size="38"
          font-weight="800"
          letter-spacing="-1.1"
        >{{ line }}</text>
      }
    </svg>
  `,
})
export class ProceduralMixCover {
  readonly title = input.required<string>();
  readonly kicker = input<string>('A7 Mix');
  readonly colors = input<[string, string, string]>(['#FA243C', '#FF375F', '#6D28D9']);
  readonly seed = input<string>('a7-mix');
  readonly motif = input<'waves' | 'orbs' | 'rings' | 'prism'>('waves');

  private readonly uid = `pmc-${++nextCoverInstanceId}`;
  readonly baseGradId = `${this.uid}-base`;
  readonly orb1Id = `${this.uid}-o1`;
  readonly orb2Id = `${this.uid}-o2`;
  readonly vignetteId = `${this.uid}-vig`;

  readonly c0 = computed(() => this.colors()[0] || '#FA243C');
  readonly c1 = computed(() => this.colors()[1] || '#FF375F');
  readonly c2 = computed(() => this.colors()[2] || '#6D28D9');

  readonly titleLines = computed<string[]>(() => {
    const raw = this.title().trim();
    if (raw.length <= 13) return [raw];
    const words = raw.split(/\s+/);
    if (words.length <= 1) return [raw.slice(0, 14)];
    const mid = Math.ceil(words.length / 2);
    const l1 = words.slice(0, mid).join(' ');
    const l2 = words.slice(mid).join(' ');
    return [l1.slice(0, 16), l2.slice(0, 16)];
  });

  readonly geom = computed(() => {
    const h = this.hashString(`${this.seed()}::${this.title()}`);
    const pct = (shift: number, min: number, span: number) => `${min + ((h >>> shift) % span)}%`;
    return {
      o1x: pct(0, 15, 70),
      o1y: pct(4, 15, 65),
      o2x: pct(8, 20, 65),
      o2y: pct(12, 10, 55),
      angle: ((h >>> 6) % 34) - 17,
      shiftX: ((h >>> 10) % 44) - 22,
      shiftY: ((h >>> 14) % 36) - 18,
      cx1: 120 + ((h >>> 2) % 150),
      cy1: 110 + ((h >>> 7) % 110),
      cx2: 170 + ((h >>> 11) % 140),
      cy2: 145 + ((h >>> 15) % 120),
      cx3: 95 + ((h >>> 19) % 190),
      cy3: 105 + ((h >>> 23) % 115),
    };
  });

  private hashString(str: string): number {
    let hash = 2166136261;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
}

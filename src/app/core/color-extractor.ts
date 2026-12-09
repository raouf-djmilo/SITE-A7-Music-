/**
 * Real-time HTML5 Canvas dominant color extractor for Artist YouTube Avatars.
 * Fetches the avatar through our allowlisted `/api/music/img` CORS proxy,
 * samples its real pixels on a 36x36 canvas, and synthesizes a harmonious
 * Apple Music–grade dark atmospheric palette (Hero, Full Page Canvas, Sidebar,
 * and Liquid Glass floating player tint).
 */

export interface ArtistAtmosphere {
  /** Deepest page background below the hero (e.g. #070f2b) */
  canvasBg: string;
  /** Rich mid-tone at top of artist hero (e.g. #193a82) */
  heroTop: string;
  /** Smooth bridge color between hero & content (e.g. #0d1f4e) */
  heroMid: string;
  /** Harmonized darker sidebar background matching Apple Music */
  sidebarBg: string;
  /** Subtle radial spotlight glow behind circular artist avatar */
  avatarGlow: string;
  /** Optional secondary chromatic ambient glow for multi-tone cover harmony */
  secondaryGlow?: string;
  /** Vivid accent tint for active elements */
  accent: string;
  /** Translucent glass pill tint */
  pillBg: string;
  /** Floating player bar atmospheric tint when viewing an artist */
  barBg: string;
}

const atmosphereCache = new Map<string, ArtistAtmosphere>();

interface HslColor {
  h: number;
  s: number;
  l: number;
}

function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) {
    return {h: 0, s: 0, l};
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;

  if (max === rn) {
    h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  } else if (max === gn) {
    h = ((bn - rn) / d + 2) * 60;
  } else {
    h = ((rn - gn) / d + 4) * 60;
  }

  return {h, s, l};
}

function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(1, s));
  const ll = Math.max(0, Math.min(1, l));

  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;

  if (hh < 60) {
    r = c;
    g = x;
  } else if (hh < 120) {
    r = x;
    g = c;
  } else if (hh < 180) {
    g = c;
    b = x;
  } else if (hh < 240) {
    g = x;
    b = c;
  } else if (hh < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toByte = (v: number) =>
    Math.round(Math.max(0, Math.min(255, (v + m) * 255)))
      .toString(16)
      .padStart(2, '0');

  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function hslToRgba(h: number, s: number, l: number, alpha: number): string {
  const hex = hslToHex(h, s, l);
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Converts swampy olive/khaki hue zones (46°..104°) into rich burnished amber
 * or deep botanical emerald so dark gradients always look cinematic like Apple Music.
 */
function sculptPerceptualHue(rawHue: number): number {
  const h = ((rawHue % 360) + 360) % 360;
  if (h >= 46 && h < 72) {
    // Warm amber / bronze instead of muddy yellow-olive
    return 28 + ((h - 46) / 26) * 14;
  }
  if (h >= 72 && h <= 104) {
    // Deep forest emerald instead of drab army olive
    return 118 + ((h - 72) / 32) * 30;
  }
  return h;
}

/**
 * Synthesizes an Apple Music–grade dark atmospheric ramp from a real hue/saturation.
 * Guarantees crisp white typography contrast and smooth sidebar + canvas unity.
 */
function buildAtmosphereFromHsl(
  rawHue: number,
  rawSat: number,
  isMonochrome: boolean,
  secondaryHue?: number,
): ArtistAtmosphere {
  if (isMonochrome) {
    // Sleek Apple Music cool silver-slate atmosphere for B&W / monochrome artist portraits
    const slateHue = 216;
    return {
      canvasBg: hslToHex(slateHue, 0.1, 0.125),
      heroTop: hslToHex(slateHue, 0.14, 0.34),
      heroMid: hslToHex(slateHue, 0.12, 0.22),
      sidebarBg: hslToHex(slateHue, 0.11, 0.16),
      avatarGlow: hslToRgba(slateHue, 0.18, 0.62, 0.34),
      secondaryGlow: hslToRgba(202, 0.16, 0.48, 0.22),
      accent: hslToHex(slateHue, 0.38, 0.72),
      pillBg: 'rgba(255, 255, 255, 0.13)',
      barBg: hslToRgba(slateHue, 0.16, 0.19, 0.64),
    };
  }

  const hue = sculptPerceptualHue(rawHue);
  const hue2 = sculptPerceptualHue(secondaryHue ?? (hue + 38) % 360);

  // Silky frosted Apple Music atmospheric sweet spot (refined, glassy, never harsh or neon)
  const isWarmAmber = hue >= 18 && hue <= 45;
  const sat = Math.max(0.22, Math.min(isWarmAmber ? 0.46 : 0.56, rawSat * 0.78 + 0.07));
  const deepSat = Math.min(isWarmAmber ? 0.38 : 0.46, sat * 0.82);

  return {
    canvasBg: hslToHex(hue, deepSat * 0.58, 0.115),
    heroTop: hslToHex(hue, sat * 0.92, 0.31),
    heroMid: hslToHex(hue, deepSat * 0.8, 0.205),
    sidebarBg: hslToHex(hue, deepSat * 0.62, 0.148),
    avatarGlow: hslToRgba(hue, Math.min(0.72, sat * 1.12), 0.54, 0.38),
    secondaryGlow: hslToRgba(hue2, Math.min(0.64, sat * 0.96), 0.48, 0.24),
    accent: hslToHex(hue, Math.min(0.84, sat * 1.12), 0.66),
    pillBg: 'rgba(255, 255, 255, 0.14)',
    barBg: hslToRgba(hue, deepSat * 0.58, 0.17, 0.64),
  };
}

/**
 * Fallback neutral dark atmosphere used briefly while an artist avatar loads,
 * or if an image fails to decode.
 */
export function createDefaultArtistAtmosphere(): ArtistAtmosphere {
  return buildAtmosphereFromHsl(216, 0.14, true);
}

/**
 * Extracts real pixel colors from the artist's YouTube avatar via `/api/music/img`.
 */
export async function extractAvatarAtmosphere(imageUrl: string): Promise<ArtistAtmosphere | null> {
  const trimmed = imageUrl.trim();
  if (!trimmed || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  const cached = atmosphereCache.get(trimmed);
  if (cached) {
    return cached;
  }

  const proxiedUrl = trimmed.startsWith('/api/music/img')
    ? trimmed
    : `/api/music/img?mode=color&url=${encodeURIComponent(trimmed)}`;

  return new Promise<ArtistAtmosphere | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const finish = (result: ArtistAtmosphere | null) => {
      if (result) {
        if (atmosphereCache.size >= 80) {
          const oldest = atmosphereCache.keys().next().value;
          if (oldest !== undefined) atmosphereCache.delete(oldest);
        }
        atmosphereCache.set(trimmed, result);
      }
      resolve(result);
    };

    img.onload = () => {
      try {
        const size = 36;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        if (!ctx) {
          finish(createDefaultArtistAtmosphere());
          return;
        }

        ctx.drawImage(img, 0, 0, size, size);
        const {data} = ctx.getImageData(0, 0, size, size);

        // 24 hue buckets (15 degrees each) weighted by saturation & visual prominence
        const bucketCount = 24;
        const bucketWeight = new Float64Array(bucketCount);
        const bucketHueSum = new Float64Array(bucketCount);
        const bucketSatSum = new Float64Array(bucketCount);

        let chromaticWeightTotal = 0;
        let totalPixelsUsed = 0;

        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const idx = (y * size + x) * 4;
            const alpha = data[idx + 3];
            if (alpha < 140) continue;

            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const {h, s, l} = rgbToHsl(r, g, b);

            // Ignore crushed pure black and blown-out pure white
            if (l < 0.07 || l > 0.93) continue;
            totalPixelsUsed++;

            // Slightly prioritize perimeter backdrop pixels (portrait background color!)
            const dx = (x - size / 2) / (size / 2);
            const dy = (y - size / 2) / (size / 2);
            const distFromCenter = Math.hypot(dx, dy);
            const backdropWeight = distFromCenter > 0.55 ? 1.35 : 0.9;

            if (s < 0.11) continue;

            const lScore = 1 - Math.abs(l - 0.46) * 1.15;
            const weight = (s * 2.1 + 0.18) * Math.max(0.25, lScore) * backdropWeight;
            const bucket = Math.floor(((h + 7.5) % 360) / 15) % bucketCount;

            bucketWeight[bucket] += weight;
            bucketHueSum[bucket] += h * weight;
            bucketSatSum[bucket] += s * weight;
            chromaticWeightTotal += weight;
          }
        }

        // If the avatar is essentially monochrome / B&W portrait, return cool slate
        if (totalPixelsUsed === 0 || chromaticWeightTotal < totalPixelsUsed * 0.14) {
          finish(buildAtmosphereFromHsl(216, 0.14, true));
          return;
        }

        // Pick dominant hue bucket + blend with adjacent buckets for smooth accuracy
        let bestBucket = 0;
        let bestScore = -1;
        for (let i = 0; i < bucketCount; i++) {
          const prev = (i - 1 + bucketCount) % bucketCount;
          const next = (i + 1) % bucketCount;
          const neighborhood = bucketWeight[i] + bucketWeight[prev] * 0.35 + bucketWeight[next] * 0.35;
          if (neighborhood > bestScore) {
            bestScore = neighborhood;
            bestBucket = i;
          }
        }

        const dominantWeight = bucketWeight[bestBucket] || 1;
        const dominantHue = bucketHueSum[bestBucket] / dominantWeight;
        const dominantSat = bucketSatSum[bestBucket] / dominantWeight;

        // Also find a distinct secondary hue bucket (>= 40 deg apart) for dual-radial ambient harmony
        let secondaryHue: number | undefined;
        let secondBestWeight = 0;
        for (let i = 0; i < bucketCount; i++) {
          if (bucketWeight[i] <= dominantWeight * 0.14) continue;
          const candHue = bucketHueSum[i] / bucketWeight[i];
          const diff = Math.abs(candHue - dominantHue);
          const angularDist = Math.min(diff, 360 - diff);
          if (angularDist >= 40 && bucketWeight[i] > secondBestWeight) {
            secondBestWeight = bucketWeight[i];
            secondaryHue = candHue;
          }
        }

        finish(buildAtmosphereFromHsl(dominantHue, dominantSat, false, secondaryHue));
      } catch {
        finish(createDefaultArtistAtmosphere());
      }
    };

    img.onerror = () => {
      finish(createDefaultArtistAtmosphere());
    };

    img.src = proxiedUrl;
  });
}

export type RgbTuple = [number, number, number];

export interface CoverFluidPalette {
  baseBg: string;
  /** 4 spatial & harmonic swirling fluid currents (hex) */
  c1: string;
  c2: string;
  c3: string;
  c4: string;
  /** Pre-normalized [0..1] RGB tuples for zero-allocation WebGL uniform updates */
  rgbBase: RgbTuple;
  rgb1: RgbTuple;
  rgb2: RgbTuple;
  rgb3: RgbTuple;
  rgb4: RgbTuple;
  /** Legacy RGBA fields kept for CSS fallbacks */
  blob1: string;
  blob2: string;
  blob3: string;
  accent: string;
  /** Smooth tinted cover backing shown while artwork swaps */
  coverBacking: string;
  isMonochrome: boolean;
  /** Perceived luminance factor (0..1) so shader balances contrast for white typography */
  brightness: number;
}

const fluidPaletteCache = new Map<string, CoverFluidPalette>();
const fluidPaletteInFlight = new Map<string, Promise<CoverFluidPalette | null>>();
const preloadedDisplayCovers = new Set<string>();
let sharedSamplingCanvas: HTMLCanvasElement | null = null;
let sharedSamplingCtx: CanvasRenderingContext2D | null = null;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function angularHueDistance(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

function hslToRgbTuple(h: number, s: number, l: number): RgbTuple {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp01(s);
  const ll = clamp01(l);

  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;

  if (hh < 60) {
    r = c;
    g = x;
  } else if (hh < 120) {
    r = x;
    g = c;
  } else if (hh < 180) {
    g = c;
    b = x;
  } else if (hh < 240) {
    g = x;
    b = c;
  } else if (hh < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  return [clamp01(r + m), clamp01(g + m), clamp01(b + m)];
}

function rgbTupleToHex(rgb: RgbTuple): string {
  const toByte = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}`;
}

function rgbTupleToRgba(rgb: RgbTuple, alpha: number): string {
  return `rgba(${Math.round(clamp01(rgb[0]) * 255)}, ${Math.round(clamp01(rgb[1]) * 255)}, ${Math.round(clamp01(rgb[2]) * 255)}, ${alpha})`;
}

function hexToRgbTuple(hex: string | undefined | null): RgbTuple | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r / 255, g / 255, b / 255];
  }
  if (clean.length >= 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r / 255, g / 255, b / 255];
  }
  return null;
}

/**
 * Preserves authentic album cover hues (including golden creams and botanical greens)
 * while gently steering low-saturation muddy olive zones toward richer bronze/emerald.
 */
function refineCoverHue(rawHue: number, sat: number): number {
  const h = ((rawHue % 360) + 360) % 360;
  if (h >= 64 && h <= 94 && sat < 0.36) {
    return h < 79 ? 44 + ((h - 64) / 15) * 10 : 108 + ((h - 79) / 15) * 24;
  }
  return h;
}

function composeFluidPalette(
  rgbBase: RgbTuple,
  rgb1: RgbTuple,
  rgb2: RgbTuple,
  rgb3: RgbTuple,
  rgb4: RgbTuple,
  accent: string,
  coverBacking: string,
  isMonochrome: boolean,
): CoverFluidPalette {
  const lum = (rgb: RgbTuple) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const avgBrightness = clamp01((lum(rgb1) + lum(rgb2) + lum(rgb3) + lum(rgb4)) / 4);

  return {
    baseBg: rgbTupleToHex(rgbBase),
    c1: rgbTupleToHex(rgb1),
    c2: rgbTupleToHex(rgb2),
    c3: rgbTupleToHex(rgb3),
    c4: rgbTupleToHex(rgb4),
    rgbBase,
    rgb1,
    rgb2,
    rgb3,
    rgb4,
    blob1: rgbTupleToRgba(rgb1, 0.78),
    blob2: rgbTupleToRgba(rgb2, 0.72),
    blob3: rgbTupleToRgba(rgb4, 0.54),
    accent,
    coverBacking,
    isMonochrome,
    brightness: avgBrightness,
  };
}

function getSamplingContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!sharedSamplingCanvas) {
    sharedSamplingCanvas = document.createElement('canvas');
    sharedSamplingCanvas.width = 36;
    sharedSamplingCanvas.height = 36;
    sharedSamplingCtx = sharedSamplingCanvas.getContext('2d', {willReadFrequently: true});
  }
  return sharedSamplingCtx;
}

export function createDefaultCoverFluidPalette(): CoverFluidPalette {
  const base = hslToRgbTuple(222, 0.14, 0.09);
  const c1 = hslToRgbTuple(220, 0.2, 0.28);
  const c2 = hslToRgbTuple(216, 0.16, 0.2);
  const c3 = hslToRgbTuple(226, 0.18, 0.14);
  const c4 = hslToRgbTuple(212, 0.18, 0.38);
  return composeFluidPalette(base, c1, c2, c3, c4, '#FF375F', '#1a1d24', true);
}

/**
 * Synchronous O(1) cache lookup for instant 0ms track switching.
 */
export function getCachedCoverFluidPalette(imageUrl: string | undefined | null): CoverFluidPalette | null {
  const trimmed = imageUrl?.trim();
  if (!trimmed) return null;
  return fluidPaletteCache.get(trimmed) ?? null;
}

/**
 * Synchronously synthesizes an immediate 5-color fluid seed palette from a track's
 * metadata palette (`primary`, `secondary`, `glow`, `accent`) so the Now Playing
 * backdrop begins morphing on frame 0 without waiting for cover pixels.
 */
export function buildInstantCoverFluidPalette(
  trackPalette?: {primary?: string; secondary?: string; glow?: string; accent?: string} | null,
): CoverFluidPalette {
  const pRgb = hexToRgbTuple(trackPalette?.primary);
  if (!pRgb) {
    return createDefaultCoverFluidPalette();
  }
  const sRgb = hexToRgbTuple(trackPalette?.secondary) ?? pRgb;
  const gRgb = hexToRgbTuple(trackPalette?.glow) ?? pRgb;
  const aRgb = hexToRgbTuple(trackPalette?.accent) ?? gRgb;

  const pHsl = rgbToHsl(pRgb[0] * 255, pRgb[1] * 255, pRgb[2] * 255);
  const sHsl = rgbToHsl(sRgb[0] * 255, sRgb[1] * 255, sRgb[2] * 255);
  const gHsl = rgbToHsl(gRgb[0] * 255, gRgb[1] * 255, gRgb[2] * 255);
  const aHsl = rgbToHsl(aRgb[0] * 255, aRgb[1] * 255, aRgb[2] * 255);

  const isMono = pHsl.s < 0.09 && sHsl.s < 0.09;
  if (isMono) {
    const slate = 220;
    return composeFluidPalette(
      hslToRgbTuple(slate, 0.06, 0.085),
      hslToRgbTuple(slate, 0.06, 0.34),
      hslToRgbTuple(215, 0.05, 0.24),
      hslToRgbTuple(224, 0.07, 0.14),
      hslToRgbTuple(212, 0.05, 0.48),
      '#FF375F',
      hslToHex(slate, 0.06, 0.2),
      true,
    );
  }

  const h1 = refineCoverHue(pHsl.h, pHsl.s);
  const h2 =
    angularHueDistance(h1, sHsl.h) >= 16 ? refineCoverHue(sHsl.h, sHsl.s) : (h1 + 28) % 360;
  const h3 =
    angularHueDistance(h1, gHsl.h) >= 18 ? refineCoverHue(gHsl.h, gHsl.s) : (h1 + 340) % 360;
  const h4 =
    angularHueDistance(h1, aHsl.h) >= 22 ? refineCoverHue(aHsl.h, aHsl.s) : (h1 + 16) % 360;

  const s1 = clamp(pHsl.s * 1.05, 0.32, 0.78);
  const s2 = clamp(sHsl.s * 1.02, 0.28, 0.74);

  const base = hslToRgbTuple(h1, clamp(s1 * 0.62, 0.18, 0.56), 0.1);
  const c1 = hslToRgbTuple(h1, s1, clamp(pHsl.l, 0.3, 0.48));
  const c2 = hslToRgbTuple(h2, s2, clamp(sHsl.l, 0.26, 0.44));
  const c3 = hslToRgbTuple(h3, clamp(s1 * 0.85, 0.24, 0.68), 0.19);
  const c4 = hslToRgbTuple(h4, clamp(Math.max(s1, aHsl.s) * 0.92, 0.3, 0.76), 0.48);

  return composeFluidPalette(
    base,
    c1,
    c2,
    c3,
    c4,
    hslToHex(h1, clamp(s1 * 1.1, 0.45, 0.88), 0.64),
    hslToHex(h1, clamp(s1 * 0.68, 0.22, 0.58), 0.22),
    false,
  );
}

/**
 * Silently pre-extracts a track's real pixel fluid palette AND warms the browser cache
 * for its display cover so clicking Next transitions instantaneously at 0ms.
 */
export function prefetchCoverFluidPalette(
  imageUrl: string | undefined | null,
  preloadDisplayImage: boolean | string = true,
): void {
  const trimmed = imageUrl?.trim();
  if (!trimmed || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  if (!fluidPaletteCache.has(trimmed)) {
    void extractCoverFluidPalette(trimmed);
  }

  const displayUrl =
    typeof preloadDisplayImage === 'string'
      ? preloadDisplayImage.trim()
      : preloadDisplayImage
        ? trimmed
        : '';

  if (displayUrl && !preloadedDisplayCovers.has(displayUrl)) {
    if (preloadedDisplayCovers.size >= 60) {
      const oldest = preloadedDisplayCovers.values().next().value;
      if (oldest !== undefined) preloadedDisplayCovers.delete(oldest);
    }
    preloadedDisplayCovers.add(displayUrl);
    const preload = new Image();
    preload.referrerPolicy = 'no-referrer';
    preload.decoding = 'async';
    preload.src = displayUrl;
  }
}

interface QuadrantSample {
  sinH: number;
  cosH: number;
  satSum: number;
  lumSum: number;
  weight: number;
  rawLumSum: number;
  rawCount: number;
}

/**
 * Extracts a 5-channel spatial + chromatic Apple Music liquid palette from the real
 * cover art via `/api/music/img?mode=color` (4 spatial quadrants + 24 circular-mean
 * hue buckets + monochrome/pastel awareness).
 */
export async function extractCoverFluidPalette(imageUrl: string): Promise<CoverFluidPalette | null> {
  const trimmed = imageUrl.trim();
  if (!trimmed || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  const cached = fluidPaletteCache.get(trimmed);
  if (cached) {
    return cached;
  }

  const pending = fluidPaletteInFlight.get(trimmed);
  if (pending) {
    return pending;
  }

  const proxiedUrl = trimmed.startsWith('/api/music/img')
    ? trimmed
    : `/api/music/img?mode=color&url=${encodeURIComponent(trimmed)}`;

  const promise = new Promise<CoverFluidPalette | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const finish = (result: CoverFluidPalette | null, shouldCache = true) => {
      fluidPaletteInFlight.delete(trimmed);
      if (result && shouldCache) {
        if (fluidPaletteCache.size >= 120) {
          const oldest = fluidPaletteCache.keys().next().value;
          if (oldest !== undefined) fluidPaletteCache.delete(oldest);
        }
        fluidPaletteCache.set(trimmed, result);
      }
      resolve(result);
    };

    img.onload = () => {
      try {
        const size = 36;
        const half = size >> 1;
        const ctx = getSamplingContext();
        if (!ctx) {
          finish(createDefaultCoverFluidPalette(), false);
          return;
        }

        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const {data} = ctx.getImageData(0, 0, size, size);

        const bucketCount = 24;
        const bucketWeight = new Float64Array(bucketCount);
        const bucketSinH = new Float64Array(bucketCount);
        const bucketCosH = new Float64Array(bucketCount);
        const bucketSatSum = new Float64Array(bucketCount);
        const bucketLumSum = new Float64Array(bucketCount);

        const quads: QuadrantSample[] = [
          {sinH: 0, cosH: 0, satSum: 0, lumSum: 0, weight: 0, rawLumSum: 0, rawCount: 0},
          {sinH: 0, cosH: 0, satSum: 0, lumSum: 0, weight: 0, rawLumSum: 0, rawCount: 0},
          {sinH: 0, cosH: 0, satSum: 0, lumSum: 0, weight: 0, rawLumSum: 0, rawCount: 0},
          {sinH: 0, cosH: 0, satSum: 0, lumSum: 0, weight: 0, rawLumSum: 0, rawCount: 0},
        ];

        let chromaticPixels = 0;
        let totalPixelsUsed = 0;
        let lumSum = 0;

        for (let y = 0; y < size; y++) {
          const qRow = y < half ? 0 : 2;
          for (let x = 0; x < size; x++) {
            const idx = (y * size + x) * 4;
            const alpha = data[idx + 3];
            if (alpha < 140) continue;

            const {h, s, l} = rgbToHsl(data[idx], data[idx + 1], data[idx + 2]);
            const quad = quads[qRow + (x < half ? 0 : 1)];
            quad.rawLumSum += l;
            quad.rawCount++;

            if (l < 0.04 || l > 0.96) continue;
            totalPixelsUsed++;
            lumSum += l;

            // Keep warm creams & subtle pastels (s >= 0.08) instead of collapsing them to grey
            if (s < 0.08) continue;
            chromaticPixels++;

            const lScore = 1 - Math.abs(l - 0.5) * 0.85;
            const weight = (s * 2.3 + 0.14) * Math.max(0.24, lScore);
            const hRad = (h * Math.PI) / 180;
            const sinH = Math.sin(hRad);
            const cosH = Math.cos(hRad);

            const bucket = Math.floor(((h + 7.5) % 360) / 15) % bucketCount;
            bucketWeight[bucket] += weight;
            bucketSinH[bucket] += sinH * weight;
            bucketCosH[bucket] += cosH * weight;
            bucketSatSum[bucket] += s * weight;
            bucketLumSum[bucket] += l * weight;

            quad.sinH += sinH * weight;
            quad.cosH += cosH * weight;
            quad.satSum += s * weight;
            quad.lumSum += l * weight;
            quad.weight += weight;
          }
        }

        const avgLum = totalPixelsUsed > 0 ? lumSum / totalPixelsUsed : 0.35;

        // ── Case 1: True Monochrome / B&W Album Art (e.g. sleek liquid silver & smoke) ──
        if (totalPixelsUsed === 0 || chromaticPixels < totalPixelsUsed * 0.11) {
          const lumCenter = clamp(avgLum * 0.72 + 0.12, 0.24, 0.5);
          const slateHue = 220;
          const base = hslToRgbTuple(slateHue, 0.06, 0.078);
          const c1 = hslToRgbTuple(slateHue, 0.055, clamp(lumCenter + 0.07, 0.32, 0.56));
          const c2 = hslToRgbTuple(216, 0.045, clamp(lumCenter - 0.04, 0.22, 0.44));
          const c3 = hslToRgbTuple(224, 0.07, clamp(lumCenter - 0.14, 0.13, 0.28));
          const c4 = hslToRgbTuple(212, 0.045, clamp(lumCenter + 0.16, 0.44, 0.64));
          finish(
            composeFluidPalette(
              base,
              c1,
              c2,
              c3,
              c4,
              '#FF375F',
              hslToHex(slateHue, 0.06, clamp(lumCenter * 0.58, 0.16, 0.32)),
              true,
            ),
          );
          return;
        }

        // Rank global chromatic clusters using circular mean for accurate red/rose wraparound
        const clusters = Array.from({length: bucketCount}, (_, idx) => {
          const w = bucketWeight[idx];
          if (w <= 0) return null;
          const rawH = ((Math.atan2(bucketSinH[idx], bucketCosH[idx]) * 180) / Math.PI + 360) % 360;
          const s = bucketSatSum[idx] / w;
          const l = bucketLumSum[idx] / w;
          return {
            idx,
            weight: w,
            h: refineCoverHue(rawH, s),
            s,
            l,
          };
        })
          .filter((c): c is NonNullable<typeof c> => c !== null)
          .sort((a, b) => b.weight - a.weight);

        const primary = clusters[0];
        if (!primary) {
          finish(createDefaultCoverFluidPalette());
          return;
        }

        // Find distinct contrasting global hues (>= 32° apart) so cover highlights never get lost
        const distinctGlobals: typeof clusters = [primary];
        for (const cand of clusters) {
          if (distinctGlobals.length >= 4) break;
          if (cand.weight < primary.weight * 0.09) continue;
          const farEnough = distinctGlobals.every((g) => angularHueDistance(g.h, cand.h) >= 32);
          if (farEnough) {
            distinctGlobals.push(cand);
          }
        }

        // Extract spatial quadrant colors, falling back cleanly when a quadrant is dark/neutral
        const quadHsls: HslColor[] = quads.map((q, qi) => {
          if (q.weight > 1.2) {
            const rawH = ((Math.atan2(q.sinH, q.cosH) * 180) / Math.PI + 360) % 360;
            const s = q.satSum / q.weight;
            const l = q.lumSum / q.weight;
            return {h: refineCoverHue(rawH, s), s, l};
          }
          const fallback = distinctGlobals[qi % distinctGlobals.length];
          const qAvgLum = q.rawCount > 0 ? q.rawLumSum / q.rawCount : fallback.l;
          return {h: fallback.h, s: fallback.s * 0.85, l: clamp(qAvgLum, 0.18, 0.56)};
        });

        // Guarantee prominent contrasting cover accents are represented in the 4 fluid currents
        if (distinctGlobals.length >= 2) {
          const sec = distinctGlobals[1];
          const hasSec = quadHsls.some((q) => angularHueDistance(q.h, sec.h) < 28);
          if (!hasSec) {
            quadHsls[1] = {h: sec.h, s: sec.s, l: sec.l};
          }
        }
        if (distinctGlobals.length >= 3) {
          const ter = distinctGlobals[2];
          const hasTer = quadHsls.some((q) => angularHueDistance(q.h, ter.h) < 28);
          if (!hasTer) {
            quadHsls[3] = {h: ter.h, s: ter.s, l: ter.l};
          }
        }

        // Detect monochrome-color covers (e.g., all-blue or all-crimson) and add subtle analogous
        // hue & luminance spread so the liquid currents remain rich, deep, and visibly swirling
        const maxHueSpread = Math.max(
          angularHueDistance(quadHsls[0].h, quadHsls[1].h),
          angularHueDistance(quadHsls[0].h, quadHsls[2].h),
          angularHueDistance(quadHsls[0].h, quadHsls[3].h),
          angularHueDistance(quadHsls[1].h, quadHsls[2].h),
        );
        if (maxHueSpread < 18) {
          quadHsls[0] = {h: (primary.h + 348) % 360, s: primary.s, l: Math.min(0.54, primary.l + 0.06)};
          quadHsls[1] = {h: primary.h, s: primary.s * 0.94, l: clamp(primary.l - 0.02, 0.28, 0.46)};
          quadHsls[2] = {h: (primary.h + 18) % 360, s: primary.s * 0.88, l: clamp(primary.l - 0.14, 0.17, 0.34)};
          quadHsls[3] = {h: (primary.h + 354) % 360, s: Math.min(0.84, primary.s * 1.06), l: clamp(primary.l + 0.14, 0.38, 0.58)};
        }

        // Detect luminous warm pastel / cream covers (like Lana Del Rey) so warmth stays true
        const isWarmCream = avgLum > 0.56 && primary.h >= 18 && primary.h <= 58 && primary.s < 0.46;

        const conditionCurrent = (
          hsl: HslColor,
          minL: number,
          maxL: number,
          satBoost: number,
        ): RgbTuple => {
          const sMin = isWarmCream ? 0.18 : 0.28;
          const sMax = isWarmCream ? 0.54 : 0.84;
          const sat = clamp(hsl.s * satBoost + (isWarmCream ? 0.04 : 0.07), sMin, sMax);
          const lum = clamp(hsl.l, minL, maxL);
          return hslToRgbTuple(hsl.h, sat, lum);
        };

        const baseSat = clamp(primary.s * 0.64, isWarmCream ? 0.16 : 0.22, 0.58);
        const baseLum = isWarmCream ? 0.16 : clamp(avgLum * 0.2, 0.075, 0.13);
        const rgbBase = hslToRgbTuple(primary.h, baseSat, baseLum);

        const rgb1 = conditionCurrent(quadHsls[0], isWarmCream ? 0.38 : 0.31, isWarmCream ? 0.56 : 0.5, 1.04);
        const rgb2 = conditionCurrent(quadHsls[1], isWarmCream ? 0.3 : 0.26, isWarmCream ? 0.5 : 0.46, 1.0);
        const rgb3 = conditionCurrent(quadHsls[2], isWarmCream ? 0.22 : 0.17, isWarmCream ? 0.38 : 0.35, 0.94);
        const rgb4 = conditionCurrent(quadHsls[3], isWarmCream ? 0.44 : 0.36, isWarmCream ? 0.62 : 0.56, 1.08);

        const accent = hslToHex(primary.h, clamp(primary.s * 1.12, 0.42, 0.9), 0.64);
        const coverBacking = hslToHex(primary.h, clamp(primary.s * 0.66, 0.18, 0.56), isWarmCream ? 0.32 : 0.2);

        finish(composeFluidPalette(rgbBase, rgb1, rgb2, rgb3, rgb4, accent, coverBacking, false));
      } catch {
        finish(createDefaultCoverFluidPalette(), false);
      }
    };

    img.onerror = () => {
      finish(createDefaultCoverFluidPalette(), false);
    };

    img.src = proxiedUrl;
  });

  fluidPaletteInFlight.set(trimmed, promise);
  return promise;
}

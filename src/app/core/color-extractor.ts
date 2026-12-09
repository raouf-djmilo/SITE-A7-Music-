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
    // Sleek cool silver-slate atmosphere for B&W / monochrome artist portraits
    const slateHue = 216;
    return {
      canvasBg: hslToHex(slateHue, 0.14, 0.095),
      heroTop: hslToHex(slateHue, 0.18, 0.3),
      heroMid: hslToHex(slateHue, 0.16, 0.18),
      sidebarBg: hslToHex(slateHue, 0.16, 0.13),
      avatarGlow: hslToRgba(slateHue, 0.25, 0.56, 0.42),
      secondaryGlow: hslToRgba(198, 0.22, 0.44, 0.28),
      accent: hslToHex(slateHue, 0.45, 0.68),
      pillBg: 'rgba(255, 255, 255, 0.13)',
      barBg: hslToRgba(slateHue, 0.18, 0.18, 0.64),
    };
  }

  const hue = sculptPerceptualHue(rawHue);
  const hue2 = sculptPerceptualHue(secondaryHue ?? (hue + 44) % 360);

  // Clamp saturation to Apple Music's rich cinematic sweet spot (no harsh neon glare or swampy mud)
  const isWarmAmber = hue >= 18 && hue <= 45;
  const sat = Math.max(0.28, Math.min(isWarmAmber ? 0.56 : 0.72, rawSat * 0.9 + 0.09));
  const deepSat = Math.min(isWarmAmber ? 0.52 : 0.74, sat * 0.96);

  return {
    canvasBg: hslToHex(hue, deepSat * 0.68, 0.088),
    heroTop: hslToHex(hue, sat, 0.28),
    heroMid: hslToHex(hue, deepSat * 0.84, 0.165),
    sidebarBg: hslToHex(hue, deepSat * 0.66, 0.125),
    avatarGlow: hslToRgba(hue, Math.min(0.85, sat * 1.18), 0.5, 0.48),
    secondaryGlow: hslToRgba(hue2, Math.min(0.76, sat * 1.05), 0.44, 0.34),
    accent: hslToHex(hue, Math.min(0.88, sat * 1.15), 0.64),
    pillBg: 'rgba(255, 255, 255, 0.14)',
    barBg: hslToRgba(hue, deepSat * 0.64, 0.16, 0.66),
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
    : `/api/music/img?url=${encodeURIComponent(trimmed)}`;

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

export interface CoverFluidPalette {
  baseBg: string;
  blob1: string;
  blob2: string;
  blob3: string;
  accent: string;
  isMonochrome: boolean;
}

const fluidPaletteCache = new Map<string, CoverFluidPalette>();

export function createDefaultCoverFluidPalette(): CoverFluidPalette {
  return {
    baseBg: '#0c0d12',
    blob1: 'rgba(84, 96, 130, 0.56)',
    blob2: 'rgba(42, 48, 68, 0.54)',
    blob3: 'rgba(130, 140, 168, 0.34)',
    accent: '#FF375F',
    isMonochrome: true,
  };
}

/**
 * Extracts a 3-point cover-reactive ambient palette for the full-screen Apple Music
 * Now Playing living gradient backdrop (multi-hue vibrant or sleek monochrome silver).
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

  const proxiedUrl = trimmed.startsWith('/api/music/img')
    ? trimmed
    : `/api/music/img?url=${encodeURIComponent(trimmed)}`;

  return new Promise<CoverFluidPalette | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const finish = (result: CoverFluidPalette | null) => {
      if (result) {
        if (fluidPaletteCache.size >= 80) {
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
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        if (!ctx) {
          finish(createDefaultCoverFluidPalette());
          return;
        }

        ctx.drawImage(img, 0, 0, size, size);
        const {data} = ctx.getImageData(0, 0, size, size);

        const bucketCount = 24;
        const bucketWeight = new Float64Array(bucketCount);
        const bucketHueSum = new Float64Array(bucketCount);
        const bucketSatSum = new Float64Array(bucketCount);
        const bucketLumSum = new Float64Array(bucketCount);

        let chromaticWeightTotal = 0;
        let totalPixelsUsed = 0;
        let lumSum = 0;

        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3];
          if (alpha < 140) continue;

          const {h, s, l} = rgbToHsl(data[i], data[i + 1], data[i + 2]);
          if (l < 0.05 || l > 0.95) continue;

          totalPixelsUsed++;
          lumSum += l;
          if (s < 0.12) continue;

          const lScore = 1 - Math.abs(l - 0.5) * 0.95;
          const weight = (s * 2.4 + 0.16) * Math.max(0.25, lScore);
          const bucket = Math.floor(((h + 7.5) % 360) / 15) % bucketCount;

          bucketWeight[bucket] += weight;
          bucketHueSum[bucket] += h * weight;
          bucketSatSum[bucket] += s * weight;
          bucketLumSum[bucket] += l * weight;
          chromaticWeightTotal += weight;
        }

        if (totalPixelsUsed === 0 || chromaticWeightTotal < totalPixelsUsed * 0.14) {
          const avgLum = totalPixelsUsed > 0 ? lumSum / totalPixelsUsed : 0.35;
          const brightBoost = Math.min(0.62, Math.max(0.26, avgLum * 0.85));
          finish({
            baseBg: hslToHex(220, 0.08, 0.09),
            blob1: hslToRgba(220, 0.08, brightBoost, 0.56),
            blob2: hslToRgba(215, 0.06, Math.max(0.18, brightBoost - 0.14), 0.62),
            blob3: hslToRgba(210, 0.05, Math.min(0.76, brightBoost + 0.16), 0.38),
            accent: '#FF375F',
            isMonochrome: true,
          });
          return;
        }

        const ranked = Array.from({length: bucketCount}, (_, idx) => ({
          idx,
          weight: bucketWeight[idx],
        }))
          .filter((b) => b.weight > 0)
          .sort((a, b) => b.weight - a.weight);

        const primaryBucket = ranked[0]?.idx ?? 0;
        const primaryWeight = bucketWeight[primaryBucket] || 1;
        const h1 = sculptPerceptualHue(bucketHueSum[primaryBucket] / primaryWeight);
        const s1 = Math.max(0.4, Math.min(0.84, bucketSatSum[primaryBucket] / primaryWeight));
        const l1 = Math.max(0.32, Math.min(0.54, bucketLumSum[primaryBucket] / primaryWeight));

        // Pick a secondary hue at least ~42deg away when present in the artwork
        const secondaryCandidate = ranked.find((b) => {
          const w = bucketWeight[b.idx] || 1;
          const hCandidate = sculptPerceptualHue(bucketHueSum[b.idx] / w);
          const diff = Math.abs(hCandidate - h1);
          const angularDist = Math.min(diff, 360 - diff);
          return angularDist >= 42 && b.weight > primaryWeight * 0.15;
        });

        let h2 = sculptPerceptualHue((h1 + 42) % 360);
        let s2 = Math.max(0.34, s1 * 0.88);
        let l2 = Math.max(0.28, l1 - 0.05);

        if (secondaryCandidate) {
          const w2 = bucketWeight[secondaryCandidate.idx] || 1;
          h2 = sculptPerceptualHue(bucketHueSum[secondaryCandidate.idx] / w2);
          s2 = Math.max(0.38, Math.min(0.82, bucketSatSum[secondaryCandidate.idx] / w2));
          l2 = Math.max(0.3, Math.min(0.52, bucketLumSum[secondaryCandidate.idx] / w2));
        }

        const h3 = sculptPerceptualHue((h1 + 318) % 360);

        finish({
          baseBg: hslToHex(h1, Math.min(0.6, s1 * 0.72), 0.085),
          blob1: hslToRgba(h1, s1, l1, 0.74),
          blob2: hslToRgba(h2, s2, l2, 0.7),
          blob3: hslToRgba(h3, Math.max(0.3, s1 * 0.78), Math.min(0.62, l1 + 0.1), 0.48),
          accent: hslToHex(h1, Math.min(0.9, s1 * 1.1), 0.64),
          isMonochrome: false,
        });
      } catch {
        finish(createDefaultCoverFluidPalette());
      }
    };

    img.onerror = () => {
      finish(createDefaultCoverFluidPalette());
    };

    img.src = proxiedUrl;
  });
}

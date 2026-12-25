export interface HSL {
  h: number;
  s: number;
  l: number;
}

interface RGB {
  /** Normalized red channel [0..1] */
  r: number;
  /** Normalized green channel [0..1] */
  g: number;
  /** Normalized blue channel [0..1] */
  b: number;
}

/** Parses any valid CSS color string into normalized sRGB [0..1] via a 1x1 canvas */
function cssColorToRgb(color: string): RGB {
  // 1x1 pixel canvas is the minimum needed to let the browser parse any CSS color syntax
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  // Safe mid-tone gray fallback if canvas 2D context is unavailable (e.g. headless/SSR)
  if (!ctx) return { r: 0.5, g: 0.5, b: 0.5 };

  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r255, g255, b255] = ctx.getImageData(0, 0, 1, 1).data;

  // Normalize 8-bit RGB channels [0..255] to [0..1]
  return { r: r255 / 255, g: g255 / 255, b: b255 / 255 };
}

/** Converts normalized sRGB [0..1] to HSL (h in [0..360), s & l in [0..100]) */
function rgbToHsl({ r, g, b }: RGB): HSL {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // Standard RGB-to-HSL conversion: lightness is the midpoint of min and max channels
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    // Saturation scales differently above and below 50% lightness (0.5)
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    // Determine which 60-degree sector of the color wheel the hue falls into
    // (offsets 0/6 for red, 2 for green, 4 for blue)
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    // Convert sector [0..6) into degrees [0..360)
    h *= 60;
  }

  // Convert saturation and lightness from [0..1] to CSS percentage [0..100]
  return { h, s: s * 100, l: l * 100 };
}

/** Converts HSL (h in [0..360), s & l in [0..100]) to normalized sRGB [0..1] */
function hslToRgb({ h, s, l }: HSL): RGB {
  const hNorm = ((h % 360) + 360) % 360;
  const sNorm = Math.min(100, Math.max(0, s)) / 100;
  const lNorm = Math.min(100, Math.max(0, l)) / 100;

  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
  const x = c * (1 - Math.abs(((hNorm / 60) % 2) - 1));
  const m = lNorm - c / 2;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hNorm < 60) {
    [r1, g1, b1] = [c, x, 0];
  } else if (hNorm < 120) {
    [r1, g1, b1] = [x, c, 0];
  } else if (hNorm < 180) {
    [r1, g1, b1] = [0, c, x];
  } else if (hNorm < 240) {
    [r1, g1, b1] = [0, x, c];
  } else if (hNorm < 300) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }

  return { r: r1 + m, g: g1 + m, b: b1 + m };
}

/** Converts a single gamma-encoded sRGB channel [0..1] to linear light [0..1] */
function srgbToLinear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

/** Computes WCAG / ITU-R BT.709 relative luminance Y in [0..1] from normalized sRGB */
function rgbToRelativeLuminance({ r, g, b }: RGB): number {
  return (
    0.2126 * srgbToLinear(r) +
    0.7152 * srgbToLinear(g) +
    0.0722 * srgbToLinear(b)
  );
}

// CIE Lab constants for converting between linear luminance Y and perceptual lightness L*
const CIE_EPSILON = 216 / 24389;
const CIE_KAPPA = 24389 / 27;

/** Maps linear relative luminance Y [0..1] to perceptual CIE lightness L* [0..100] */
function luminanceToPerceptualLightness(y: number): number {
  return y <= CIE_EPSILON ? y * CIE_KAPPA : 116 * Math.cbrt(y) - 16;
}

/** Maps perceptual CIE lightness L* [0..100] back to linear relative luminance Y [0..1] */
function perceptualLightnessToLuminance(lStar: number): number {
  if (lStar <= 8) return lStar / CIE_KAPPA;
  const f = (lStar + 16) / 116;
  return f * f * f;
}

/**
 * Adjusts an HSL color's lightness `l` via binary search until its sRGB relative
 * luminance matches `targetLuminance`, preserving hue and saturation.
 */
function adjustHslToLuminance(base: HSL, targetLuminance: number): HSL {
  const clampedTarget = Math.min(1, Math.max(0, targetLuminance));
  let low = 0;
  let high = 100;

  // Relative luminance is strictly monotonic in HSL `l` for any fixed (h, s);
  // 24 iterations narrows `l` to ~0.000006%, well beyond 8-bit sRGB precision.
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    const lum = rgbToRelativeLuminance(hslToRgb({ ...base, l: mid }));
    if (lum < clampedTarget) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return { h: base.h, s: base.s, l: (low + high) / 2 };
}

/** Formats an HSL object as a CSS hsl() color string */
function formatHsl({ h, s, l }: HSL): string {
  return `hsl(${h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%)`;
}

/** Converts any valid CSS color string to HSL via a 1x1 canvas */
export function cssColorToHsl(color: string): HSL {
  return rgbToHsl(cssColorToRgb(color));
}

/**
 * Adjusts two CSS colors so they share the same perceptual luminosity
 * (sRGB relative luminance), preserving each color's hue and saturation.
 */
export function matchLuminosity(
  colorA: string,
  colorB: string,
): [string, string] {
  const rgbA = cssColorToRgb(colorA);
  const rgbB = cssColorToRgb(colorB);

  const lStarA = luminanceToPerceptualLightness(rgbToRelativeLuminance(rgbA));
  const lStarB = luminanceToPerceptualLightness(rgbToRelativeLuminance(rgbB));
  const targetLuminance = perceptualLightnessToLuminance(
    (lStarA + lStarB) / 2,
  );

  const adjustedA = adjustHslToLuminance(rgbToHsl(rgbA), targetLuminance);
  const adjustedB = adjustHslToLuminance(rgbToHsl(rgbB), targetLuminance);

  return [formatHsl(adjustedA), formatHsl(adjustedB)];
}

/** Adds subtle Ishihara-style shade variation to a base HSL color */
export function jitterColor(base: HSL, rng: () => number): string {
  const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, v));

  // ±6° hue jitter (range 12): enough organic variation without shifting into a different color family.
  // Adding 360 before `% 360` prevents negative angles when wrapping past 0°.
  const h = (base.h + (rng() - 0.5) * 12 + 360) % 360;

  // If saturation < 3%, treat the input as neutral gray/black/white so we don't inject random tint.
  // Otherwise jitter saturation by ±8% (range 16) within [0, 100].
  const s = base.s < 3 ? 0 : clamp(base.s + (rng() - 0.5) * 16, 0, 100);

  // ±10% lightness jitter (range 20): real Ishihara plates intentionally vary dot brightness
  // so viewers can't read the number by luminance contrast alone.
  // Clamped to [12%, 88%] so dots never clip to harsh pure black or disappear into a white background.
  const l = clamp(base.l + (rng() - 0.5) * 20, 12, 88);

  // 1 decimal place keeps the generated SVG string compact with no perceptible color banding
  return formatHsl({ h, s, l });
}

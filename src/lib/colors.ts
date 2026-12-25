export interface HSL {
  h: number;
  s: number;
  l: number;
}

/** Converts any valid CSS color string to HSL via a 1x1 canvas */
export function cssColorToHsl(color: string): HSL {
  // 1x1 pixel canvas is the minimum needed to let the browser parse any CSS color syntax
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  // Safe mid-tone fallback if canvas 2D context is unavailable (e.g. headless/SSR)
  if (!ctx) return { h: 0, s: 50, l: 50 };

  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r255, g255, b255] = ctx.getImageData(0, 0, 1, 1).data;

  // Normalize 8-bit RGB channels [0..255] to [0..1]
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;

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
  return `hsl(${h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%)`;
}

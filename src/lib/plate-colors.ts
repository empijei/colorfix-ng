/**
 * Cone-isolating Ishihara plate color generator with luminance camouflage.
 *
 * Instead of jittering hue in HSL (which leaks chromatic cues off the confusion line
 * and leaves luminance cues exposed to protan viewers), foreground and background dots
 * share a wide random luminance distribution while their chromaticity differs strictly
 * along a single cone-isolating axis (L, M, or S) in linear RGB / LMS space.
 */

import {
  clamp,
  compressToLinearGamut,
  isInLinearGamut,
  linearRgbToCss,
  lmsToLinearRgb,
  type MutableVec3,
  type Vec3,
} from "./color-space.js";
import type { ConeAxis } from "./machado.js";

export type PlateAxis = ConeAxis | "control";

export interface PlateColorConfig {
  axis: PlateAxis;
  /**
   * Normalized chromatic contrast in [0, 1].
   * 0 = identical to background, 1 = maximum in-gamut cone-isolating contrast
   * achievable across the full luminance-jitter range.
   */
  contrast: number;
  /** Sign of the chromatic excursion (+1 or -1); default +1 */
  polarity?: 1 | -1;
}

/**
 * Neutral mid-gray linear luminance anchor and luminance-noise half-span.
 * In linear light, 0.22 ≈ sRGB 50% gray. Jittering linearly across [0.11, 0.36]
 * produces strong perceptual brightness variation (~sRGB 36%..63%) that masks
 * any residual display luminance error and the protan luminosity shift.
 */
const BASE_LINEAR_Y = 0.22;
const LUM_JITTER_MIN = 0.11;
const LUM_JITTER_MAX = 0.36;

/**
 * Precomputed maximum cone-contrast amplitude (ΔL/L, ΔM/M, or ΔS/S) that stays
 * inside the sRGB gamut across the luminance-jitter band, leaving headroom for
 * clean chromaticity preservation.
 */
function computeMaxConeDelta(axis: ConeAxis, polarity: 1 | -1): number {
  const idx = axis === "protan" ? 0 : axis === "deutan" ? 1 : 2;
  let lo = 0;
  let hi = 2.0;

  for (let iter = 0; iter < 24; iter++) {
    const mid = (lo + hi) * 0.5;
    // Check both extremes of luminance jitter so dots rarely hit the gamut boundary.
    const testLum = [LUM_JITTER_MIN, BASE_LINEAR_Y, LUM_JITTER_MAX];
    let ok = true;
    for (const y of testLum) {
      // Shift foreground by +0.5*mid and background by -0.5*mid symmetrically
      // around neutral D65 so mean plate chromaticity remains neutral gray!
      for (const sign of [0.5 * polarity, -0.5 * polarity]) {
        const lms: MutableVec3 = [y, y, y];
        lms[idx] = y * (1 + sign * mid);
        const rgb = lmsToLinearRgb(lms);
        if (!isInLinearGamut(rgb, 0.005)) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
    }
    if (ok) lo = mid;
    else hi = mid;
  }

  return lo;
}

const MAX_CONE_DELTA: Record<ConeAxis, { pos: number; neg: number }> = {
  protan: {
    pos: computeMaxConeDelta("protan", 1),
    neg: computeMaxConeDelta("protan", -1),
  },
  deutan: {
    pos: computeMaxConeDelta("deutan", 1),
    neg: computeMaxConeDelta("deutan", -1),
  },
  tritan: {
    pos: computeMaxConeDelta("tritan", 1),
    neg: computeMaxConeDelta("tritan", -1),
  },
};

/** Returns the maximum fractional cone contrast (ΔC / C) achievable on sRGB for this axis */
export function getMaxConeContrast(axis: ConeAxis, polarity: 1 | -1 = 1): number {
  return polarity === 1 ? MAX_CONE_DELTA[axis].pos : MAX_CONE_DELTA[axis].neg;
}

/**
 * Creates a dot-color sampler `(isNumber, rng) => cssColor` for an Ishihara plate.
 *
 * Notice how symmetric excitation works:
 * - Background dots have cone modulation `-0.5 * delta`
 * - Foreground dots have cone modulation `+0.5 * delta`
 * Keeping the modulation symmetric around D65 neutral gray doubles the usable
 * sRGB gamut compared to anchoring background at exact gray, while keeping the
 * overall plate white-balanced.
 */
export function createPlateDotSampler(
  config: PlateColorConfig,
): (isNumber: boolean, rng: () => number) => string {
  const contrast = clamp(config.contrast, 0, 1);

  if (config.axis === "control") {
    // Control plate: unmistakable luminance contrast (warm bright vs cool dark)
    return (isNumber: boolean, rng: () => number) => {
      const jitter = (rng() - 0.5) * 0.06;
      const baseRgb: Vec3 = isNumber
        ? [0.68 + jitter, 0.34 + jitter * 0.5, 0.14 + jitter * 0.3]
        : [0.06 + jitter * 0.25, 0.11 + jitter * 0.25, 0.15 + jitter * 0.25];
      return linearRgbToCss(compressToLinearGamut(baseRgb));
    };
  }

  const axis = config.axis;
  const polarity = config.polarity ?? 1;
  const idx = axis === "protan" ? 0 : axis === "deutan" ? 1 : 2;
  const maxDelta = getMaxConeContrast(axis, polarity);
  // Use a mildly nonlinear perceptual curve (gamma ~1.6) so low contrast values
  // give fine resolution near threshold while contrast = 1.0 reaches full gamut.
  const delta = maxDelta * Math.pow(contrast, 1.5);

  return (isNumber: boolean, rng: () => number) => {
    // Independent random luminance per dot across [LUM_JITTER_MIN, LUM_JITTER_MAX]
    // masks brightness cues (including protan red-darkening).
    const y = LUM_JITTER_MIN + rng() * (LUM_JITTER_MAX - LUM_JITTER_MIN);
    const sign = (isNumber ? 0.5 : -0.5) * polarity;

    const lms: MutableVec3 = [y, y, y];
    lms[idx] = y * (1 + sign * delta);

    const rgb = compressToLinearGamut(lmsToLinearRgb(lms));
    return linearRgbToCss(rgb);
  };
}

/**
 * Returns representative mid-luminance foreground and background CSS colors
 * for a given plate config (useful for legend chips and swatches).
 */
export function getRepresentativePlateColors(
  config: PlateColorConfig,
): { foreground: string; background: string } {
  const sampler = createPlateDotSampler(config);
  // Deterministic mid-point rng = 0.5
  const midRng = () => 0.5;
  return {
    foreground: sampler(true, midRng),
    background: sampler(false, midRng),
  };
}

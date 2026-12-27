/**
 * Builds GPU-accelerated SVG <filter> markup from colorfix-ng parameters
 * (8-bit-safe Delta OKLab Stage A + Machado Stage B pipeline) or from
 * GPU-sampled custom GLSL shader outputs.
 *
 * Key precision & alpha invariants:
 *   1. Exact 8-bit neutral bias (BIAS = 128/255): Chromium/Skia executes SVG
 *      filter intermediates in 8-bit buffers. Using 128/255 instead of 0.5
 *      (127.5/255) eliminates rounding drift so neutral grays produce strictly
 *      zero delta (R == G == B with 0/255 tint).
 *   2. Delta-only composition: The original pixel is never round-tripped
 *      through OKLab->cube->RGB. Only the nonlinear OKLab delta (via the exact
 *      analytical Jacobian 3*L^2 * J0) and Stage B Daltonization delta are
 *      computed and added directly onto the original linear pixel.
 *   3. Alpha safety: All intermediate primitives operate at A = 1 (preventing
 *      premultiplied-alpha distortion), and SourceGraphic alpha is restored at
 *      the end via <feComposite operator="in" in2="SourceGraphic" />.
 */

export const FILTER_ID = "colorfix-ng-page-filter";

/** Exact 8-bit integer midpoint (128 / 255) — never rounds in 8-bit buffers */
const BIAS = 128 / 255;

/**
 * Analytical Jacobian J0 = M_lms_to_lin * M_oklab_to_lmsc.
 * Maps OKLab delta (dL, da, db) to linear RGB delta via: dLin = 3 * L^2 * J0 * dLab.
 */
const OKLAB_JACOBIAN = [
  [1.0, 1.9442995432, 0.7927203966],
  [1.0, -0.7477045403, 0.0003998889],
  [1.0, -0.0802003715, -2.1613063386],
];

/** Scale factor for packing OKLab a, b into [0, 1] around BIAS for higher 8-bit resolution */
const AB_SCALE = 1.5;

function clamp(x, lo = 0, hi = 1) {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function fmt(n, digits = 6) {
  const clean = Math.abs(n) < 1e-7 ? 0 : n;
  return clean.toFixed(digits);
}

function makeTableString(fn, count = 129) {
  const vals = new Array(count);
  for (let i = 0; i < count; i++) {
    vals[i] = fmt(clamp(fn(i / (count - 1))), 5);
  }
  return vals.join(" ");
}

function mat4x5(rows) {
  return rows.map((row) => row.map((v) => fmt(v, 6)).join(" ")).join("  ");
}

/**
 * Computes the 3x3 row-major Stage B Machado Daltonization shift matrix D
 * such that: daltonShift * stageBWeight = D * linRgb
 */
export function computeStageBMatrix(severities, tuning, cvdMat) {
  const rgSev = Math.max(severities.protan, severities.deutan);
  const trSev = severities.tritan;
  const stageBWeight = tuning.strength * tuning.daltonizeMix;
  const protanShare =
    severities.protan / Math.max(severities.protan + severities.deutan, 1e-4);

  const IminusM = [
    1 - cvdMat[0], -cvdMat[1], -cvdMat[2],
    -cvdMat[3], 1 - cvdMat[4], -cvdMat[5],
    -cvdMat[6], -cvdMat[7], 1 - cvdMat[8],
  ];

  const P = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  if (rgSev > 0.001) {
    P[0] += rgSev * (0.22 + 0.14 * protanShare);
    P[1] += rgSev * (-0.14 * protanShare);
    P[3] += rgSev * 0.48;
    P[4] += rgSev * -0.12;
    P[6] += rgSev * 1.1;
    P[7] += rgSev * -0.85;
  }
  if (trSev > 0.001) {
    P[2] += trSev * 0.78;
    P[5] += trSev * -0.52;
    P[8] += trSev * 0.12;
  }

  const D = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      D[r * 3 + c] =
        stageBWeight *
        (P[r * 3 + 0] * IminusM[0 * 3 + c] +
          P[r * 3 + 1] * IminusM[1 * 3 + c] +
          P[r * 3 + 2] * IminusM[2 * 3 + c]);
    }
  }
  return D;
}

/**
 * Builds the 8-bit-exact GPU-accelerated SVG <filter> implementing colorfix-ng's
 * two-stage linear-light OKLab + Machado algorithm.
 *
 * @param {object} params
 * @param {{ protan: number, deutan: number, tritan: number }} params.severities
 * @param {{ strength: number, daltonizeMix: number, gamutSoftness: number }} params.tuning
 * @param {number[]} params.cvdMat - 9-element row-major Machado simulation matrix
 * @param {number} [params.intensityScale=1] - Optional live multiplier on tuning.strength
 * @param {string} [params.filterId=FILTER_ID]
 */
export function buildExactColorfixSvgFilter({
  severities,
  tuning,
  cvdMat,
  intensityScale = 1,
  filterId = FILTER_ID,
}) {
  const effectiveStrength = clamp(tuning.strength * intensityScale, 0, 2.0);
  const effTuning = {
    strength: effectiveStrength,
    daltonizeMix: clamp(tuning.daltonizeMix, 0, 1),
    gamutSoftness: clamp(tuning.gamutSoftness, 0, 1),
  };

  const rgSev = Math.max(severities.protan, severities.deutan);
  const trSev = severities.tritan;
  const maxSev = Math.max(rgSev, trSev);

  if (maxSev * effectiveStrength <= 1e-4) {
    return `<filter id="${filterId}" x="0%" y="0%" width="100%" height="100%"><feColorMatrix type="identity" /></filter>`;
  }

  const stageAWeight = effectiveStrength * (1 - 0.55 * effTuning.daltonizeMix);
  const rgGain = rgSev * stageAWeight;
  const trGain = trSev * stageAWeight;
  const protanShare =
    severities.protan / Math.max(severities.protan + severities.deutan, 1e-4);

  const D = computeStageBMatrix(severities, effTuning, cvdMat);

  // Lookup tables centered on exact 8-bit BIAS (128/255)
  const sqTable = makeTableString((u) => {
    const v = (u - BIAS) / AB_SCALE;
    return 4 * v * v;
  }, 129);

  const scaleMul = Math.max(Math.ceil(Math.max(rgGain, trGain) * 3), 2);

  const protanLTable = makeTableString((c2) => {
    if (protanShare * rgGain <= 1e-5) return 0;
    const ch = Math.sqrt(c2) * 0.5;
    return (smoothstep(0.006, 0.038, ch) * protanShare * rgGain * 0.055) / scaleMul;
  }, 129);

  const rgScaleTable = makeTableString((c2) => {
    if (rgGain <= 1e-5) return 0;
    const ch = Math.sqrt(c2) * 0.5;
    const nm = smoothstep(0.006, 0.038, ch);
    const mw = 1 / (1 + (ch / 0.135) * (ch / 0.135));
    return (rgGain * (0.42 + 0.95 * mw) * nm) / scaleMul;
  }, 129);

  const trScaleTable = makeTableString((c2) => {
    if (trGain <= 1e-5) return 0;
    const ch = Math.sqrt(c2) * 0.5;
    const nm = smoothstep(0.006, 0.038, ch);
    const mw = 1 / (1 + (ch / 0.135) * (ch / 0.135));
    return (trGain * (0.42 + 0.9 * mw) * nm) / scaleMul;
  }, 129);

  const wMuddyTable = makeTableString((c2) => {
    const ch = Math.sqrt(c2) * 0.5;
    const nm = smoothstep(0.006, 0.038, ch);
    return nm / (1 + (ch / 0.135) * (ch / 0.135));
  }, 129);

  const posATable = makeTableString((u) => BIAS + Math.max(u - BIAS, 0), 129);
  const warmBTable = makeTableString(
    (u) => smoothstep(-0.01, 0.075, (u - BIAS) / AB_SCALE),
    129,
  );
  const aSignTable = makeTableString((u) => {
    const a = (u - BIAS) / AB_SCALE;
    return BIAS + 0.45 * Math.sign(a) * smoothstep(0.003, 0.032, Math.abs(a));
  }, 129);
  const aNegTable = makeTableString((u) => {
    const a = (u - BIAS) / AB_SCALE;
    return BIAS - 0.45 * smoothstep(0.003, 0.032, Math.abs(a));
  }, 129);
  const bSignTable = makeTableString((u) => {
    const b = (u - BIAS) / AB_SCALE;
    return BIAS + 0.45 * Math.sign(b) * smoothstep(0.003, 0.032, Math.abs(b));
  }, 129);
  const lSqTable = makeTableString((u) => u * u, 129);

  const prims = [];

  // 0. Opaque working input in linearRGB (A = 1 strictly)
  prims.push(
    `<feComponentTransfer in="SourceGraphic" result="src">` +
      `<feFuncA type="linear" slope="0" intercept="1" />` +
      `</feComponentTransfer>`,
  );

  // 1. linearRGB -> LMS
  prims.push(
    `<feColorMatrix in="src" type="matrix" result="lms" values="${mat4x5([
      [0.4122214708, 0.5363325363, 0.0514459929, 0, 0],
      [0.2119034982, 0.6806995451, 0.1073969566, 0, 0],
      [0.0883024619, 0.2817188376, 0.6299787005, 0, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );

  // 2. LMS -> cbrt(LMS)
  prims.push(
    `<feComponentTransfer in="lms" result="lms_c">` +
      `<feFuncR type="gamma" amplitude="1" exponent="0.33333333" offset="0" />` +
      `<feFuncG type="gamma" amplitude="1" exponent="0.33333333" offset="0" />` +
      `<feFuncB type="gamma" amplitude="1" exponent="0.33333333" offset="0" />` +
      `<feFuncA type="identity" />` +
      `</feComponentTransfer>`,
  );

  // 3. lms_c -> OKLab packed as (L, BIAS + AB_SCALE*a, BIAS + AB_SCALE*b)
  //    For neutral grays, a == 0 and b == 0 -> EXACTLY BIAS (128/255)!
  prims.push(
    `<feColorMatrix in="lms_c" type="matrix" result="oklab" values="${mat4x5([
      [0.2104542553, 0.793617785, -0.0040720468, 0, 0],
      [AB_SCALE * 1.9779984951, AB_SCALE * -2.428592205, AB_SCALE * 0.4505937099, BIAS, 0],
      [AB_SCALE * 0.0259040371, AB_SCALE * 0.7827717662, AB_SCALE * -0.808675766, BIAS, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );

  // 4. Compute 4*a^2 in G and 4*b^2 in B
  prims.push(
    `<feComponentTransfer in="oklab" result="ab_sq">` +
      `<feFuncR type="linear" slope="0" intercept="0" />` +
      `<feFuncG type="table" tableValues="${sqTable}" />` +
      `<feFuncB type="table" tableValues="${sqTable}" />` +
      `<feFuncA type="identity" />` +
      `</feComponentTransfer>`,
  );

  // 5. Broadcast c2 = 4*(a^2 + b^2) into R, G, B
  prims.push(
    `<feColorMatrix in="ab_sq" type="matrix" result="c2" values="${mat4x5([
      [0, 1, 1, 0, 0],
      [0, 1, 1, 0, 0],
      [0, 1, 1, 0, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );

  // 6. Scale weights: R = protanLWeight, G = rgScale/scaleMul, B = trScale/scaleMul
  prims.push(
    `<feComponentTransfer in="c2" result="scale_w">` +
      `<feFuncR type="table" tableValues="${protanLTable}" />` +
      `<feFuncG type="table" tableValues="${rgScaleTable}" />` +
      `<feFuncB type="table" tableValues="${trScaleTable}" />` +
      `<feFuncA type="identity" />` +
      `</feComponentTransfer>`,
  );

  // 7. Build X_scale = (BIAS + AB_SCALE*max(a,0), BIAS + AB_SCALE*a, BIAS + AB_SCALE*b)
  prims.push(
    `<feColorMatrix in="oklab" type="matrix" result="oklab_a_in_r" values="${mat4x5([
      [0, 1, 0, 0, 0],
      [0, 1, 0, 0, 0],
      [0, 0, 1, 0, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );
  prims.push(
    `<feComponentTransfer in="oklab_a_in_r" result="x_scale">` +
      `<feFuncR type="table" tableValues="${posATable}" />` +
      `<feFuncG type="identity" />` +
      `<feFuncB type="identity" />` +
      `<feFuncA type="identity" />` +
      `</feComponentTransfer>`,
  );

  // 8. d_scale = BIAS + scaleMul * (x_scale - BIAS) * scale_w
  //    Represents BIAS + AB_SCALE * (dL_protan, da_scale, db_scale)
  //    A_out = scaleMul*(1 - BIAS) + BIAS >= 1.5 -> 1
  let dLabResult = "d_scale";
  prims.push(
    `<feComposite in="x_scale" in2="scale_w" operator="arithmetic" ` +
      `k1="${fmt(scaleMul, 5)}" k2="0" k3="${fmt(-scaleMul * BIAS, 6)}" k4="${fmt(BIAS, 6)}" result="d_scale" />`,
  );

  // 9. Warm-zone & opponent repulsion deltas in OKLab
  if (rgGain > 1e-4 || trGain > 1e-4) {
    prims.push(
      `<feComponentTransfer in="c2" result="w_muddy">` +
        `<feFuncR type="linear" slope="0" intercept="0" />` +
        `<feFuncG type="table" tableValues="${wMuddyTable}" />` +
        `<feFuncB type="table" tableValues="${wMuddyTable}" />` +
        `<feFuncA type="identity" />` +
        `</feComponentTransfer>`,
    );

    if (rgGain > 1e-4) {
      prims.push(
        `<feComponentTransfer in="oklab" result="warm_b_ch">` +
          `<feFuncR type="linear" slope="0" intercept="0" />` +
          `<feFuncG type="linear" slope="0" intercept="0" />` +
          `<feFuncB type="table" tableValues="${warmBTable}" />` +
          `<feFuncA type="identity" />` +
          `</feComponentTransfer>`,
      );
      prims.push(
        `<feColorMatrix in="warm_b_ch" type="matrix" result="warm_b_gb" values="${mat4x5([
          [0, 0, 0, 0, 0],
          [0, 0, clamp(rgGain * 0.034 * (AB_SCALE / 0.45), 0, 1), 0, 0],
          [0, 0, clamp(rgGain * 0.036 * (AB_SCALE / 0.45), 0, 1), 0, 0],
          [0, 0, 0, 1, 0],
        ])}" />`,
      );
      prims.push(
        `<feComposite in="warm_b_gb" in2="w_muddy" operator="arithmetic" ` +
          `k1="1" k2="0" k3="0" k4="0" result="warm_zone_scaled" />`,
      );
      prims.push(
        `<feColorMatrix in="oklab" type="matrix" result="oklab_a_gb" values="${mat4x5([
          [0, 0, 0, BIAS, 0],
          [0, 1, 0, 0, 0],
          [0, 1, 0, 0, 0],
          [0, 0, 0, 1, 0],
        ])}" />`,
      );
      prims.push(
        `<feComponentTransfer in="oklab_a_gb" result="a_masks">` +
          `<feFuncR type="identity" />` +
          `<feFuncG type="table" tableValues="${aSignTable}" />` +
          `<feFuncB type="table" tableValues="${aNegTable}" />` +
          `<feFuncA type="identity" />` +
          `</feComponentTransfer>`,
      );
      // d_warm = BIAS + (a_masks - BIAS) * warm_zone_scaled  (A_out = 1 - BIAS + BIAS = 1)
      prims.push(
        `<feComposite in="a_masks" in2="warm_zone_scaled" operator="arithmetic" ` +
          `k1="1" k2="0" k3="${fmt(-BIAS, 6)}" k4="${fmt(BIAS, 6)}" result="d_warm" />`,
      );
      prims.push(
        `<feComposite in="${dLabResult}" in2="d_warm" operator="arithmetic" ` +
          `k1="0" k2="1" k3="1" k4="${fmt(-BIAS, 6)}" result="d_lab_rg" />`,
      );
      dLabResult = "d_lab_rg";
    }

    if (trGain > 1e-4) {
      prims.push(
        `<feColorMatrix in="oklab" type="matrix" result="oklab_b_in_g" values="${mat4x5([
          [0, 0, 0, BIAS, 0],
          [0, 0, 1, 0, 0],
          [0, 0, 0, BIAS, 0],
          [0, 0, 0, 1, 0],
        ])}" />`,
      );
      prims.push(
        `<feComponentTransfer in="oklab_b_in_g" result="b_mask_g">` +
          `<feFuncR type="identity" />` +
          `<feFuncG type="table" tableValues="${bSignTable}" />` +
          `<feFuncB type="identity" />` +
          `<feFuncA type="identity" />` +
          `</feComponentTransfer>`,
      );
      prims.push(
        `<feColorMatrix in="w_muddy" type="matrix" result="tr_muddy_g" values="${mat4x5([
          [0, 0, 0, 0, 0],
          [0, clamp(trGain * 0.028 * (AB_SCALE / 0.45), 0, 1), 0, 0, 0],
          [0, 0, 0, 0, 0],
          [0, 0, 0, 1, 0],
        ])}" />`,
      );
      prims.push(
        `<feComposite in="b_mask_g" in2="tr_muddy_g" operator="arithmetic" ` +
          `k1="1" k2="0" k3="${fmt(-BIAS, 6)}" k4="${fmt(BIAS, 6)}" result="d_tr_cross" />`,
      );
      prims.push(
        `<feComposite in="${dLabResult}" in2="d_tr_cross" operator="arithmetic" ` +
          `k1="0" k2="1" k3="1" k4="${fmt(-BIAS, 6)}" result="d_lab_all" />`,
      );
      dLabResult = "d_lab_all";
    }
  }

  // 10. Map dLab -> dLin_noL2 = BIAS + 0.5 * (3 / AB_SCALE) * J0 * (dLab - BIAS)
  //     Note: when dLab == (BIAS, BIAS, BIAS), output is strictly BIAS (zero delta!)
  const f = 1.5 / AB_SCALE;
  const jRows = OKLAB_JACOBIAN.map((row) => {
    const r0 = f * row[0];
    const r1 = f * row[1];
    const r2 = f * row[2];
    const offset = BIAS * (1 - (r0 + r1 + r2));
    return [r0, r1, r2, offset, 0];
  });
  prims.push(
    `<feColorMatrix in="${dLabResult}" type="matrix" result="dlin_nol2" values="${mat4x5([
      ...jRows,
      [0, 0, 0, 1, 0],
    ])}" />`,
  );

  // 11. Broadcast L^2 from oklab.R into R, G, B and multiply:
  //     dStageA = BIAS + 2 * (dlin_nol2 - BIAS) * L^2  -> BIAS + ΔStageA_lin
  prims.push(
    `<feColorMatrix in="oklab" type="matrix" result="oklab_l_rgb" values="${mat4x5([
      [1, 0, 0, 0, 0],
      [1, 0, 0, 0, 0],
      [1, 0, 0, 0, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );
  prims.push(
    `<feComponentTransfer in="oklab_l_rgb" result="l_sq">` +
      `<feFuncR type="table" tableValues="${lSqTable}" />` +
      `<feFuncG type="table" tableValues="${lSqTable}" />` +
      `<feFuncB type="table" tableValues="${lSqTable}" />` +
      `<feFuncA type="identity" />` +
      `</feComponentTransfer>`,
  );
  prims.push(
    `<feComposite in="dlin_nol2" in2="l_sq" operator="arithmetic" ` +
      `k1="2" k2="0" k3="${fmt(-2 * BIAS, 6)}" k4="${fmt(BIAS, 6)}" result="d_stage_a" />`,
  );

  // 12. Stage B Machado Daltonization delta: BIAS + D * src
  //     Note: row sums of D are strictly 0, so neutral grays map to BIAS (128/255)!
  prims.push(
    `<feColorMatrix in="src" type="matrix" result="d_stage_b" values="${mat4x5([
      [D[0], D[1], D[2], BIAS, 0],
      [D[3], D[4], D[5], BIAS, 0],
      [D[6], D[7], D[8], BIAS, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );

  // 13. Combine half-deltas before adding onto src (prevents premature clipping if Stage A & B oppose)
  //     d_total_half = 0.5 * d_stage_a + 0.5 * d_stage_b = BIAS + 0.5 * (ΔA + ΔB)
  prims.push(
    `<feComposite in="d_stage_a" in2="d_stage_b" operator="arithmetic" ` +
      `k1="0" k2="0.5" k3="0.5" k4="0" result="d_total_half" />`,
  );

  // 14. Add 2*(d_total_half - BIAS) directly onto original src pixel!
  //     out = src + ΔA + ΔB   (A_out = 1 + 2 - 2*BIAS ≈ 2.0 -> 1)
  prims.push(
    `<feComposite in="src" in2="d_total_half" operator="arithmetic" ` +
      `k1="0" k2="1" k3="2" k4="${fmt(-2 * BIAS, 6)}" result="final_opaque" />`,
  );

  // 15. Restore original SourceGraphic alpha channel
  prims.push(
    `<feComposite in="final_opaque" in2="SourceGraphic" operator="in" />`,
  );

  return (
    `<filter id="${filterId}" color-interpolation-filters="linearRGB" ` +
    `x="0%" y="0%" width="100%" height="100%">` +
    prims.join("") +
    `</filter>`
  );
}

/**
 * Builds a single-primitive linearRGB feColorMatrix filter (Fast mode or
 * fitted matrix for custom GLSL shaders).
 *
 * @param {number[]} matrix3x3 - 9-element row-major 3x3 matrix in linearRGB
 * @param {number} [intensityScale=1] - Blends linearly from identity (0) to matrix (1)
 * @param {string} [filterId=FILTER_ID]
 */
export function buildLinearMatrixSvgFilter(
  matrix3x3,
  intensityScale = 1,
  filterId = FILTER_ID,
) {
  const s = clamp(intensityScale, 0, 2);
  const id = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const m = id.map((v, i) => v + (matrix3x3[i] - v) * s);
  return (
    `<filter id="${filterId}" color-interpolation-filters="linearRGB" ` +
    `x="0%" y="0%" width="100%" height="100%">` +
    `<feColorMatrix type="matrix" values="${mat4x5([
      [m[0], m[1], m[2], 0, 0],
      [m[3], m[4], m[5], 0, 0],
      [m[6], m[7], m[8], 0, 0],
      [0, 0, 0, 1, 0],
    ])}" />` +
    `</filter>`
  );
}

/**
 * Builds an SVG <filter> from a fitted custom-GLSL model (base 3x3 matrix +
 * 6 opponent 1D nonlinear residual curves in sRGB, strictly neutral-preserving).
 *
 * @param {object} model
 * @param {number[]} model.baseMatrix3x3 - 9-element row-major sRGB 3x3 matrix
 * @param {Array<{ dir: number[], tables: number[][] }>} model.curves - 6 opponent curves
 * @param {number} [intensityScale=1]
 * @param {string} [filterId=FILTER_ID]
 */
export function buildCustomGlslSvgFilter(
  model,
  intensityScale = 1,
  filterId = FILTER_ID,
) {
  const s = clamp(intensityScale, 0, 2);
  if (s <= 1e-4) {
    return `<filter id="${filterId}" x="0%" y="0%" width="100%" height="100%"><feColorMatrix type="identity" /></filter>`;
  }

  const id = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const m = id.map((v, i) => v + (model.baseMatrix3x3[i] - v) * s);
  const prims = [];

  prims.push(
    `<feComponentTransfer in="SourceGraphic" result="src">` +
      `<feFuncA type="linear" slope="0" intercept="1" />` +
      `</feComponentTransfer>`,
  );

  prims.push(
    `<feColorMatrix in="src" type="matrix" result="accum0" values="${mat4x5([
      [m[0], m[1], m[2], 0, 0],
      [m[3], m[4], m[5], 0, 0],
      [m[6], m[7], m[8], 0, 0],
      [0, 0, 0, 1, 0],
    ])}" />`,
  );

  let cur = "accum0";
  const curves = model.curves || [];
  for (let i = 0; i < curves.length; i++) {
    const { dir, tables } = curves[i];
    const projId = `proj_${i}`;
    const resId = `res_${i}`;
    const nextId = `accum_${i + 1}`;

    prims.push(
      `<feColorMatrix in="src" type="matrix" result="${projId}" values="${mat4x5([
        [dir[0], dir[1], dir[2], BIAS, 0],
        [dir[0], dir[1], dir[2], BIAS, 0],
        [dir[0], dir[1], dir[2], BIAS, 0],
        [0, 0, 0, 1, 0],
      ])}" />`,
    );

    const tR = tables[0].map((d) => fmt(clamp(BIAS + d * s), 5)).join(" ");
    const tG = tables[1].map((d) => fmt(clamp(BIAS + d * s), 5)).join(" ");
    const tB = tables[2].map((d) => fmt(clamp(BIAS + d * s), 5)).join(" ");
    prims.push(
      `<feComponentTransfer in="${projId}" result="${resId}">` +
        `<feFuncR type="table" tableValues="${tR}" />` +
        `<feFuncG type="table" tableValues="${tG}" />` +
        `<feFuncB type="table" tableValues="${tB}" />` +
        `<feFuncA type="identity" />` +
        `</feComponentTransfer>`,
    );

    prims.push(
      `<feComposite in="${cur}" in2="${resId}" operator="arithmetic" ` +
        `k1="0" k2="1" k3="1" k4="${fmt(-BIAS, 6)}" result="${nextId}" />`,
    );
    cur = nextId;
  }

  prims.push(
    `<feComposite in="${cur}" in2="SourceGraphic" operator="in" />`,
  );

  return (
    `<filter id="${filterId}" color-interpolation-filters="sRGB" ` +
    `x="0%" y="0%" width="100%" height="100%">` +
    prims.join("") +
    `</filter>`
  );
}

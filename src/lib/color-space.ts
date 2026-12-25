/**
 * Color space conversions and linear-algebra helpers.
 * All color math is performed in linear light (IEC 61966-2-1 sRGB).
 */

export type Vec3 = readonly [number, number, number];
export type MutableVec3 = [number, number, number];

/** Row-major 3x3 matrix */
export type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export const IDENTITY_MAT3: Mat3 = [
  1, 0, 0,
  0, 1, 0,
  0, 0, 1,
];

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function mulMat3Vec3(m: Mat3, v: Vec3): MutableVec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0] * b[0 * 3 + c] +
        a[r * 3 + 1] * b[1 * 3 + c] +
        a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  return out as unknown as Mat3;
}

export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) {
    throw new Error("Singular 3x3 matrix");
  }
  const invDet = 1 / det;
  return [
    A * invDet, D * invDet, G * invDet,
    B * invDet, E * invDet, H * invDet,
    C * invDet, F * invDet, I * invDet,
  ];
}

/** Normalizes each row of a 3x3 matrix to sum to 1.0 so neutral grays map identically */
export function normalizeMat3Rows(m: Mat3): Mat3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    const sum = m[r * 3] + m[r * 3 + 1] + m[r * 3 + 2];
    const scale = Math.abs(sum) > 1e-12 ? 1 / sum : 1;
    out[r * 3] = m[r * 3] * scale;
    out[r * 3 + 1] = m[r * 3 + 1] * scale;
    out[r * 3 + 2] = m[r * 3 + 2] * scale;
  }
  return out as unknown as Mat3;
}

/** IEC 61966-2-1 sRGB -> linear light */
export function srgbToLinearChannel(c: number): number {
  const v = clamp(c, 0, 1);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** IEC 61966-2-1 linear light -> sRGB */
export function linearToSrgbChannel(c: number): number {
  const v = clamp(c, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function srgbToLinear(rgb: Vec3): MutableVec3 {
  return [
    srgbToLinearChannel(rgb[0]),
    srgbToLinearChannel(rgb[1]),
    srgbToLinearChannel(rgb[2]),
  ];
}

export function linearToSrgb(rgb: Vec3): MutableVec3 {
  return [
    linearToSrgbChannel(rgb[0]),
    linearToSrgbChannel(rgb[1]),
    linearToSrgbChannel(rgb[2]),
  ];
}

export function linearRgbToCss(rgb: Vec3): string {
  const [r, g, b] = linearToSrgb(rgb);
  const r8 = Math.round(clamp(r, 0, 1) * 255);
  const g8 = Math.round(clamp(g, 0, 1) * 255);
  const b8 = Math.round(clamp(b, 0, 1) * 255);
  return `rgb(${r8}, ${g8}, ${b8})`;
}

export function srgbToHex(rgb: Vec3): string {
  const toHex = (c: number) =>
    Math.round(clamp(c, 0, 1) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

export function linearRgbToHex(rgb: Vec3): string {
  return srgbToHex(linearToSrgb(rgb));
}

/** Linear sRGB -> CIE XYZ (D65) */
export const LINEAR_RGB_TO_XYZ: Mat3 = [
  0.4124564, 0.3575761, 0.1804375,
  0.2126729, 0.7151522, 0.0721750,
  0.0193339, 0.1191920, 0.9503041,
];

/** CIE XYZ (D65) -> Linear sRGB */
export const XYZ_TO_LINEAR_RGB: Mat3 = invertMat3(LINEAR_RGB_TO_XYZ);

/**
 * Hunt-Pointer-Estevez XYZ -> LMS cone fundamentals, normalized so D65 white
 * (linear RGB [1, 1, 1]) maps strictly to LMS [1, 1, 1].
 */
const HPE_XYZ_TO_LMS: Mat3 = [
   0.38971, 0.68898, -0.07868,
  -0.22981, 1.18340,  0.04641,
   0.00000, 0.00000,  1.00000,
];

export const LINEAR_RGB_TO_LMS: Mat3 = normalizeMat3Rows(
  mulMat3(HPE_XYZ_TO_LMS, LINEAR_RGB_TO_XYZ),
);

export const LMS_TO_LINEAR_RGB: Mat3 = invertMat3(LINEAR_RGB_TO_LMS);

export function linearRgbToXyz(rgb: Vec3): MutableVec3 {
  return mulMat3Vec3(LINEAR_RGB_TO_XYZ, rgb);
}

export function xyzToLinearRgb(xyz: Vec3): MutableVec3 {
  return mulMat3Vec3(XYZ_TO_LINEAR_RGB, xyz);
}

export function linearRgbToLms(rgb: Vec3): MutableVec3 {
  return mulMat3Vec3(LINEAR_RGB_TO_LMS, rgb);
}

export function lmsToLinearRgb(lms: Vec3): MutableVec3 {
  return mulMat3Vec3(LMS_TO_LINEAR_RGB, lms);
}

/** Rec. 709 / sRGB relative luminance Y in linear light */
export function linearLuminance(rgb: Vec3): number {
  return 0.2126729 * rgb[0] + 0.7151522 * rgb[1] + 0.0721750 * rgb[2];
}

/** Linear sRGB -> OKLab (Björn Ottosson, 2020) */
export function linearRgbToOklab(rgb: Vec3): MutableVec3 {
  const [r, g, b] = rgb;
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}

/** OKLab -> Linear sRGB */
export function oklabToLinearRgb(lab: Vec3): MutableVec3 {
  const [L, a, b] = lab;
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

/** Returns true if linear RGB lies strictly within [margin, 1 - margin]^3 */
export function isInLinearGamut(rgb: Vec3, margin = 0): boolean {
  return (
    rgb[0] >= margin && rgb[0] <= 1 - margin &&
    rgb[1] >= margin && rgb[1] <= 1 - margin &&
    rgb[2] >= margin && rgb[2] <= 1 - margin
  );
}

/**
 * Compresses out-of-gamut linear RGB smoothly toward its neutral luminance
 * rather than clipping individual channels (which preserves hue).
 */
export function compressToLinearGamut(rgb: Vec3): MutableVec3 {
  if (isInLinearGamut(rgb)) return [rgb[0], rgb[1], rgb[2]];

  const y = clamp(linearLuminance(rgb), 0, 1);
  let t = 1;
  for (let i = 0; i < 3; i++) {
    const diff = rgb[i] - y;
    if (diff < 0 && rgb[i] < 0) {
      t = Math.min(t, -y / diff);
    } else if (diff > 0 && rgb[i] > 1) {
      t = Math.min(t, (1 - y) / diff);
    }
  }
  t = clamp(t, 0, 1);
  return [
    clamp(y + (rgb[0] - y) * t, 0, 1),
    clamp(y + (rgb[1] - y) * t, 0, 1),
    clamp(y + (rgb[2] - y) * t, 0, 1),
  ];
}

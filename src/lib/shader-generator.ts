/**
 * Parameterized hybrid GLSL color-correction shader generator.
 *
 * Combines two complementary linear-light stages:
 *   Stage A — OKLab selective hue & chroma separation targeting muddy low/mid-chroma
 *             confusion zones (ideal for mild–moderate anomalous trichromacy).
 *   Stage B — Machado (2009) error-redistribution Daltonization projecting lost cone
 *             contrast into intact opponent/luminance channels (scales smoothly for
 *             moderate–severe CVD and dichromacy).
 *
 * Invariants:
 *   - Neutral grays (R == G == B) map identically to themselves in both stages.
 *   - Smooth C1 nonlinear weights prevent banding or posterization.
 *   - Out-of-gamut colors compress smoothly toward pixel luminance (no hard hue clip).
 */

import { clamp, type Mat3 } from "./color-space.js";
import { getCombinedMachadoMatrix, type CvdSeverities } from "./machado.js";

export type ShaderTarget = "generic" | "webgl2" | "hyprland" | "mpv" | "picom";

export interface ShaderTuning {
  /** Overall correction strength in [0, 1.5] (1.0 = calibrated default) */
  strength: number;
  /** Blend toward Stage B Daltonization in [0, 1] */
  daltonizeMix: number;
  /** Gamut softness / naturalness protection in [0, 1] */
  gamutSoftness: number;
}

export interface ShaderConfig {
  severities: CvdSeverities;
  tuning: ShaderTuning;
  target: ShaderTarget;
  /** Optional human-readable label embedded in header comments */
  classificationLabel?: string;
}

export interface TargetMetadata {
  id: ShaderTarget;
  label: string;
  filename: string;
  summary: string;
  usageHint: string;
}

export const SHADER_TARGETS: readonly TargetMetadata[] = [
  {
    id: "generic",
    label: "Generic GLSL",
    filename: "colorfix.glsl",
    summary: "Standalone vec3 colorfix(vec3 srgb) helper function.",
    usageHint:
      "Paste into any GLSL fragment shader and call colorfix(color.rgb) on sRGB pixels.",
  },
  {
    id: "webgl2",
    label: "WebGL2",
    filename: "colorfix.webgl2.frag.glsl",
    summary: "#version 300 es fragment shader sampling u_texture at v_uv.",
    usageHint:
      "Bind your input image to uniform sampler2D u_texture with fullscreen quad UV in v_uv.",
  },
  {
    id: "hyprland",
    label: "Hyprland",
    filename: "colorfix-hyprland.glsl",
    summary: "GLSL ES 3.00 screen_shader for Hyprland Wayland compositor.",
    usageHint:
      "Save to ~/.config/hypr/shaders/colorfix.glsl and set decoration:screen_shader in hyprland.conf.",
  },
  {
    id: "mpv",
    label: "mpv",
    filename: "colorfix-mpv.glsl",
    summary: "mpv user shader (//!HOOK MAIN) for real-time video playback.",
    usageHint:
      "Run mpv --glsl-shader=colorfix-mpv.glsl video.mp4 or add glsl-shaders-append to mpv.conf.",
  },
  {
    id: "picom",
    label: "Picom",
    filename: "colorfix-picom.glsl",
    summary: "OpenGL #version 330 window-shader-fg for Picom X11 compositor.",
    usageHint:
      "Pass --window-shader-fg=/path/to/colorfix-picom.glsl or configure window-shader-fg in picom.conf.",
  },
];

/** Computes recommended default tuning from measured severities */
export function getRecommendedTuning(severities: CvdSeverities): ShaderTuning {
  const maxSev = Math.max(
    severities.protan,
    severities.deutan,
    severities.tritan,
  );
  // Mild anomalies lean on Stage A hue/chroma separation; severe anomalies blend in Stage B Daltonization
  const daltonizeMix = clamp((maxSev - 0.2) / 0.8, 0.15, 0.9);
  const strength = maxSev < 0.1 ? 0.5 : 1.0;
  return {
    strength: Math.round(strength * 100) / 100,
    daltonizeMix: Math.round(daltonizeMix * 100) / 100,
    gamutSoftness: 0.65,
  };
}

function fmt(n: number): string {
  const clean = Math.abs(n) < 1e-7 ? 0 : n;
  return clean.toFixed(6);
}

/** Converts row-major JS Mat3 to GLSL column-major mat3(...) constructor literal */
function mat3ToGlsl(m: Mat3): string {
  return [
    "mat3(",
    `        ${fmt(m[0])}, ${fmt(m[3])}, ${fmt(m[6])},`,
    `        ${fmt(m[1])}, ${fmt(m[4])}, ${fmt(m[7])},`,
    `        ${fmt(m[2])}, ${fmt(m[5])}, ${fmt(m[8])}`,
    "    )",
  ].join("\n");
}

/** Converts row-major JS Mat3 to Float32Array in column-major order for gl.uniformMatrix3fv */
export function mat3ToColumnMajorFloat32(m: Mat3): Float32Array {
  return new Float32Array([
    m[0], m[3], m[6],
    m[1], m[4], m[7],
    m[2], m[5], m[8],
  ]);
}

/** Shared GLSL color-space & correction functions used by both baked exports and live preview */
const GLSL_COLOR_HELPERS = `
vec3 cf_srgbToLinear(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    vec3 lo = c / 12.92;
    vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
    return mix(hi, lo, step(c, vec3(0.04045)));
}

vec3 cf_linearToSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    vec3 lo = 12.92 * c;
    vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
    return mix(hi, lo, step(c, vec3(0.0031308)));
}

float cf_cbrt(float x) {
    return sign(x) * pow(max(abs(x), 1e-8), 1.0 / 3.0);
}

vec3 cf_linearToOklab(vec3 c) {
    float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
    float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
    float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;

    float l_ = cf_cbrt(l);
    float m_ = cf_cbrt(m);
    float s_ = cf_cbrt(s);

    return vec3(
        0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
        1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
        0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    );
}

vec3 cf_oklabToLinear(vec3 lab) {
    float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
    float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
    float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;

    float l = l_ * l_ * l_;
    float m = m_ * m_ * m_;
    float s = s_ * s_ * s_;

    return vec3(
        +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    );
}

// Smoothly compresses out-of-gamut linear RGB toward its luminance to preserve hue
vec3 cf_compressGamut(vec3 c, float softness) {
    float y = clamp(dot(c, vec3(0.2126729, 0.7151522, 0.0721750)), 0.0, 1.0);
    vec3 d = c - vec3(y);

    float t = 1.0;
    if (c.r < 0.0) t = min(t, -y / min(d.r, -1e-6));
    if (c.g < 0.0) t = min(t, -y / min(d.g, -1e-6));
    if (c.b < 0.0) t = min(t, -y / min(d.b, -1e-6));
    if (c.r > 1.0) t = min(t, (1.0 - y) / max(d.r, 1e-6));
    if (c.g > 1.0) t = min(t, (1.0 - y) / max(d.g, 1e-6));
    if (c.b > 1.0) t = min(t, (1.0 - y) / max(d.b, 1e-6));

    // Optional soft knee near gamut boundary to keep transitions C1 smooth
    float knee = mix(1.0, t / (t + 0.08 * (1.0 - t) + 1e-5), softness);
    return clamp(vec3(y) + d * clamp(min(t, knee), 0.0, 1.0), 0.0, 1.0);
}

vec3 cf_applyCorrection(
    vec3 srgb,
    vec3 sev,
    float strength,
    float daltonizeMix,
    float gamutSoftness,
    mat3 cvdMat
) {
    vec3 lin = cf_srgbToLinear(srgb);
    float rgSev = max(sev.x, sev.y);
    float trSev = sev.z;
    float maxSev = max(rgSev, trSev);

    if (maxSev * strength <= 1e-4) {
        return clamp(srgb, 0.0, 1.0);
    }

    // ------------------------------------------------------------------
    // Stage A: OKLab selective hue & chroma separation in muddy zones
    // ------------------------------------------------------------------
    vec3 lab = cf_linearToOklab(lin);
    float chroma = length(lab.yz);

    // Strict neutral anchor: grays (chroma == 0) receive zero shift
    float neutralMask = smoothstep(0.006, 0.038, chroma);
    // Peak boost in low-to-mid chroma ("muddy") zone; soft roll-off for vivid primaries
    float muddyWeight = 1.0 / (1.0 + (chroma / 0.135) * (chroma / 0.135));
    float stageAWeight = strength * (1.0 - 0.55 * daltonizeMix);

    if (rgSev > 0.001) {
        float rgGain = rgSev * stageAWeight;
        float absA = abs(lab.y);
        float aMask = smoothstep(0.003, 0.032, absA);
        // Warm yellow-brown / olive half-plane (b > 0) where red-brown & olive-green collide
        float warmZone = smoothstep(-0.01, 0.075, lab.z) * muddyWeight * neutralMask;

        // Expand red-green opponent separation
        lab.y *= 1.0 + rgGain * (0.42 + 0.95 * muddyWeight) * neutralMask;
        // Push ambiguous warm red-brown vs olive-green further apart cleanly
        lab.y += sign(lab.y) * rgGain * 0.034 * warmZone * aMask;
        // Slightly reduce muddy yellow component so red-brown reads redder and olive reads greener
        lab.z -= rgGain * 0.036 * warmZone * aMask;

        // Protan-specific subtle luminance lift on reddish tones to counter L-cone darkening
        float protanShare = sev.x / max(sev.x + sev.y, 1e-4);
        lab.x += protanShare * rgGain * 0.055 * max(lab.y, 0.0) * neutralMask;
    }

    if (trSev > 0.001) {
        float trGain = trSev * stageAWeight;
        float absB = abs(lab.z);
        float bMask = smoothstep(0.003, 0.032, absB);
        lab.z *= 1.0 + trGain * (0.42 + 0.90 * muddyWeight) * neutralMask;
        // Gently separate blue-teal vs yellow-pink along red-green opponent axis
        lab.y += sign(lab.z) * trGain * 0.028 * muddyWeight * neutralMask * bMask;
    }

    vec3 stageALin = cf_oklabToLinear(lab);

    // ------------------------------------------------------------------
    // Stage B: Machado (2009) error-redistribution Daltonization
    // ------------------------------------------------------------------
    vec3 sim = cvdMat * lin;
    vec3 err = lin - sim; // Strictly 0 for neutral grays

    vec3 daltonShift = vec3(0.0);
    if (rgSev > 0.001) {
        // Project lost red-green signal into blue (S-cone) and subtle luminance separation
        float rgErr = err.r - err.g;
        float protanBias = sev.x / max(sev.x + sev.y, 1e-4);
        daltonShift += rgSev * vec3(
            0.22 * err.r + 0.14 * protanBias * rgErr,
            0.48 * err.r - 0.12 * err.g,
            0.85 * rgErr + 0.25 * err.r
        );
    }
    if (trSev > 0.001) {
        // Project lost blue-yellow signal into red-green separation
        daltonShift += trSev * vec3(
            0.78 * err.b,
            -0.52 * err.b,
            0.12 * err.b
        );
    }

    float stageBWeight = strength * daltonizeMix;
    vec3 combined = stageALin + daltonShift * stageBWeight;
    vec3 gamutSafe = cf_compressGamut(combined, gamutSoftness);

    return cf_linearToSrgb(gamutSafe);
}
`.trim();

/** Generates the standalone calibrated `colorfix(vec3 srgb)` core with baked constants */
function generateBakedCore(config: ShaderConfig): string {
  const { severities, tuning } = config;
  const cvdMat = getCombinedMachadoMatrix(severities);
  const label = config.classificationLabel ?? "custom";

  return [
    `// colorfix-ng personalized color-vision correction shader`,
    `// Profile: ${label} | protan=${fmt(severities.protan)}, deutan=${fmt(severities.deutan)}, tritan=${fmt(severities.tritan)}`,
    `// Tuning:  strength=${fmt(tuning.strength)}, daltonizeMix=${fmt(tuning.daltonizeMix)}, gamutSoftness=${fmt(tuning.gamutSoftness)}`,
    ``,
    GLSL_COLOR_HELPERS,
    ``,
    `vec3 colorfix(vec3 srgb) {`,
    `    const vec3 CF_SEVERITY = vec3(${fmt(severities.protan)}, ${fmt(severities.deutan)}, ${fmt(severities.tritan)});`,
    `    const float CF_STRENGTH = ${fmt(tuning.strength)};`,
    `    const float CF_DALTONIZE_MIX = ${fmt(tuning.daltonizeMix)};`,
    `    const float CF_GAMUT_SOFTNESS = ${fmt(tuning.gamutSoftness)};`,
    `    const mat3 CF_CVD_MAT = ${mat3ToGlsl(cvdMat)};`,
    ``,
    `    return cf_applyCorrection(`,
    `        srgb,`,
    `        CF_SEVERITY,`,
    `        CF_STRENGTH,`,
    `        CF_DALTONIZE_MIX,`,
    `        CF_GAMUT_SOFTNESS,`,
    `        CF_CVD_MAT`,
    `    );`,
    `}`,
  ].join("\n");
}

/** Generates the complete GLSL shader code formatted for the chosen export target */
export function generateGlslShader(config: ShaderConfig): string {
  const core = generateBakedCore(config);

  switch (config.target) {
    case "generic":
      return core + "\n";

    case "webgl2":
      return [
        `#version 300 es`,
        `precision highp float;`,
        ``,
        `in vec2 v_uv;`,
        `uniform sampler2D u_texture;`,
        `out vec4 fragColor;`,
        ``,
        core,
        ``,
        `void main() {`,
        `    vec4 texColor = texture(u_texture, v_uv);`,
        `    fragColor = vec4(colorfix(texColor.rgb), texColor.a);`,
        `}`,
        ``,
      ].join("\n");

    case "hyprland":
      return [
        `#version 300 es`,
        `precision highp float;`,
        ``,
        `in vec2 v_texcoord;`,
        `uniform sampler2D tex;`,
        `out vec4 fragColor;`,
        ``,
        core,
        ``,
        `void main() {`,
        `    vec4 pixColor = texture(tex, v_texcoord);`,
        `    fragColor = vec4(colorfix(pixColor.rgb), pixColor.a);`,
        `}`,
        ``,
      ].join("\n");

    case "mpv":
      return [
        `//!HOOK MAIN`,
        `//!BIND HOOKED`,
        `//!DESC colorfix-ng color-vision correction (${config.classificationLabel ?? "custom"})`,
        ``,
        core,
        ``,
        `vec4 hook() {`,
        `    vec4 c = HOOKED_tex(HOOKED_pos);`,
        `    return vec4(colorfix(c.rgb), c.a);`,
        `}`,
        ``,
      ].join("\n");

    case "picom":
      return [
        `#version 330`,
        ``,
        `in vec2 texcoord;`,
        `uniform sampler2D tex;`,
        `uniform float opacity;`,
        ``,
        `vec4 default_post_processing(vec4 c);`,
        ``,
        core,
        ``,
        `vec4 window_shader() {`,
        `    vec4 c = texelFetch(tex, ivec2(texcoord), 0);`,
        `    vec3 fixedRgb = colorfix(c.rgb);`,
        `    return default_post_processing(vec4(fixedRgb, c.a) * opacity);`,
        `}`,
        ``,
      ].join("\n");
  }
}

/**
 * Generates the interactive WebGL2 fragment shader used by the in-app Live Preview.
 * Uses the exact same `cf_applyCorrection` GLSL implementation as exported shaders,
 * parameterized via uniforms for zero-latency slider tuning & split-screen comparison.
 */
export function generateLivePreviewFragmentShader(): string {
  return [
    `#version 300 es`,
    `precision highp float;`,
    ``,
    `in vec2 v_uv;`,
    `uniform sampler2D u_texture;`,
    `uniform vec3 u_severity;`,
    `uniform float u_strength;`,
    `uniform float u_daltonizeMix;`,
    `uniform float u_gamutSoftness;`,
    `uniform mat3 u_cvdMat;`,
    `uniform float u_split;`,
    `uniform int u_bypass;`,
    `uniform int u_simulateCvd;`,
    `out vec4 fragColor;`,
    ``,
    GLSL_COLOR_HELPERS,
    ``,
    `void main() {`,
    `    vec4 texel = texture(u_texture, v_uv);`,
    `    vec3 rgb = texel.rgb;`,
    ``,
    `    if (u_bypass == 0 && v_uv.x >= u_split) {`,
    `        rgb = cf_applyCorrection(`,
    `            rgb,`,
    `            u_severity,`,
    `            u_strength,`,
    `            u_daltonizeMix,`,
    `            u_gamutSoftness,`,
    `            u_cvdMat`,
    `        );`,
    `    }`,
    ``,
    `    // Optional CVD simulation mode (lets trichromats verify the corrected contrast)`,
    `    if (u_simulateCvd == 1) {`,
    `        vec3 simLin = clamp(u_cvdMat * cf_srgbToLinear(rgb), 0.0, 1.0);`,
    `        rgb = cf_linearToSrgb(simLin);`,
    `    }`,
    ``,
    `    // Subtle 1px divider line when split-screen is active`,
    `    if (u_bypass == 0 && u_split > 0.002 && u_split < 0.998) {`,
    `        float dx = abs(v_uv.x - u_split);`,
    `        if (dx < 0.0022) {`,
    `            rgb = mix(rgb, vec3(0.95), 0.85);`,
    `        }`,
    `    }`,
    ``,
    `    fragColor = vec4(rgb, texel.a);`,
    `}`,
    ``,
  ].join("\n");
}

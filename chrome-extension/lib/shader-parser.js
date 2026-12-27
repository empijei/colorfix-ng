/**
 * Parses GLSL shaders exported from colorfix-ng (Generic, WebGL2, Hyprland,
 * mpv, Picom), custom GLSL shaders defining `vec3 colorfix(vec3 srgb)`,
 * or colorfix-ng Profile JSON / persisted app state.
 */

import { getCombinedMachadoMatrix, getRecommendedTuning } from "./machado.js";

const FLOAT_RE = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?";

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Strips a balanced `{ ... }` function block starting at a regex match.
 */
function stripFunctionBlock(source, signatureRegex) {
  let out = source;
  let match;
  while ((match = signatureRegex.exec(out)) !== null) {
    const start = match.index;
    const braceStart = out.indexOf("{", start);
    if (braceStart === -1) break;
    let depth = 0;
    let end = braceStart;
    for (let i = braceStart; i < out.length; i++) {
      if (out[i] === "{") depth++;
      else if (out[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}

/**
 * Extracts clean GLSL helper code containing `vec3 colorfix(vec3 srgb)` from
 * any target wrapper (Generic, WebGL2, Hyprland, mpv, Picom) so it compiles
 * directly in a WebGL2 `#version 300 es` fragment shader.
 */
export function extractColorfixCoreGlsl(rawGlsl) {
  let src = rawGlsl.replace(/\r\n/g, "\n");

  // Strip target-specific directives and top-level interface declarations
  src = src
    .replace(/^\s*#version\b[^\n]*$/gm, "")
    .replace(/^\s*precision\s+\w+\s+float\s*;$/gm, "")
    .replace(/^\s*\/\/!.*$/gm, "")
    .replace(/^\s*(?:in|out|uniform)\s+[^;\n]+;$/gm, "")
    .replace(/^\s*vec4\s+default_post_processing\s*\([^)]*\)\s*;$/gm, "");

  // Strip target entrypoints
  src = stripFunctionBlock(src, /\bvoid\s+main\s*\(\s*(?:void)?\s*\)\s*\{/);
  src = stripFunctionBlock(src, /\bvec4\s+hook\s*\(\s*(?:void)?\s*\)\s*\{/);
  src = stripFunctionBlock(
    src,
    /\bvec4\s+window_shader\s*\(\s*(?:void)?\s*\)\s*\{/,
  );

  return src.trim();
}

/**
 * Wraps extracted `vec3 colorfix(vec3 srgb)` core into a WebGL2 `#version 300 es`
 * fragment shader with optional split-screen divider for live preview.
 */
export function buildPreviewFragmentShader(coreGlsl) {
  return [
    "#version 300 es",
    "precision highp float;",
    "",
    "in vec2 v_uv;",
    "uniform sampler2D u_texture;",
    "uniform float u_split;",
    "uniform float u_intensity;",
    "out vec4 fragColor;",
    "",
    coreGlsl,
    "",
    "void main() {",
    "    vec4 texel = texture(u_texture, v_uv);",
    "    vec3 rgb = texel.rgb;",
    "    if (v_uv.x >= u_split) {",
    "        vec3 corrected = clamp(colorfix(rgb), 0.0, 1.0);",
    "        rgb = clamp(mix(rgb, corrected, u_intensity), 0.0, 1.0);",
    "    }",
    "    if (u_split > 0.002 && u_split < 0.998 && abs(v_uv.x - u_split) < 0.003) {",
    "        rgb = mix(rgb, vec3(0.95), 0.85);",
    "    }",
    "    fragColor = vec4(rgb, texel.a);",
    "}",
    "",
  ].join("\n");
}

/**
 * Wraps extracted `vec3 colorfix(vec3 srgb)` core into a WebGL2 fragment shader
 * for exact 1:1 GPU sampling of a 3D color grid texture.
 */
export function buildSamplingFragmentShader(coreGlsl) {
  return [
    "#version 300 es",
    "precision highp float;",
    "",
    "in vec2 v_uv;",
    "uniform sampler2D u_texture;",
    "out vec4 fragColor;",
    "",
    coreGlsl,
    "",
    "void main() {",
    "    vec4 texel = texelFetch(u_texture, ivec2(gl_FragCoord.xy), 0);",
    "    vec3 corrected = clamp(colorfix(texel.rgb), 0.0, 1.0);",
    "    fragColor = vec4(corrected, 1.0);",
    "}",
    "",
  ].join("\n");
}

/**
 * Detects target format label for display purposes.
 */
export function detectShaderTarget(rawGlsl) {
  if (/\/\/!HOOK\s+MAIN/.test(rawGlsl)) return "mpv";
  if (/window_shader\s*\(/.test(rawGlsl)) return "Picom";
  if (/v_texcoord/.test(rawGlsl) && /uniform\s+sampler2D\s+tex\b/.test(rawGlsl))
    return "Hyprland";
  if (/uniform\s+sampler2D\s+u_texture\b/.test(rawGlsl)) return "WebGL2";
  if (/\bvec3\s+colorfix\s*\(/.test(rawGlsl)) return "Generic GLSL";
  return "Custom GLSL";
}

/**
 * Parses a pasted GLSL shader or JSON profile string.
 *
 * Returns a normalized descriptor:
 * {
 *   kind: "exact-colorfix" | "custom-glsl",
 *   sourceFormat: string,
 *   classification: string,
 *   severities?: { protan, deutan, tritan },
 *   tuning?: { strength, daltonizeMix, gamutSoftness },
 *   cvdMat?: number[9],
 *   coreGlsl: string,
 *   rawGlsl: string
 * }
 */
export function parseShaderOrProfileInput(rawText) {
  const trimmed = (rawText || "").trim();
  if (!trimmed) {
    throw new Error("Paste a generated GLSL shader or colorfix-ng profile JSON.");
  }

  // 1. Check if input is JSON (exported profile JSON or localStorage state)
  if (trimmed.startsWith("{")) {
    return parseProfileJson(trimmed);
  }

  // 2. Otherwise parse as GLSL
  if (!/\bvec3\s+colorfix\s*\(\s*vec3\b/.test(trimmed)) {
    throw new Error(
      "Could not find `vec3 colorfix(vec3 srgb)` in the GLSL code. Export any target from colorfix-ng and paste it here.",
    );
  }

  const coreGlsl = extractColorfixCoreGlsl(trimmed);
  const sourceFormat = detectShaderTarget(trimmed);

  // Extract baked colorfix-ng constants if present
  const sevMatch = trimmed.match(
    new RegExp(
      `CF_SEVERITY\\s*=\\s*vec3\\(\\s*(${FLOAT_RE})\\s*,\\s*(${FLOAT_RE})\\s*,\\s*(${FLOAT_RE})\\s*\\)`,
    ),
  );
  const strMatch = trimmed.match(
    new RegExp(`CF_STRENGTH\\s*=\\s*(${FLOAT_RE})`),
  );
  const mixMatch = trimmed.match(
    new RegExp(`CF_DALTONIZE_MIX\\s*=\\s*(${FLOAT_RE})`),
  );
  const gamMatch = trimmed.match(
    new RegExp(`CF_GAMUT_SOFTNESS\\s*=\\s*(${FLOAT_RE})`),
  );
  const matMatch = trimmed.match(/CF_CVD_MAT\s*=\s*mat3\s*\(([\s\S]*?)\)/);
  const labelMatch = trimmed.match(/\/\/\s*Profile:\s*([^|\n]+)/);

  const hasStandardCore =
    Boolean(sevMatch && strMatch && mixMatch && gamMatch && matMatch) &&
    /cf_applyCorrection\s*\(/.test(coreGlsl) &&
    /cf_linearToOklab\s*\(/.test(coreGlsl);

  if (hasStandardCore) {
    const severities = {
      protan: clamp(parseFloat(sevMatch[1]), 0, 1),
      deutan: clamp(parseFloat(sevMatch[2]), 0, 1),
      tritan: clamp(parseFloat(sevMatch[3]), 0, 1),
    };
    const tuning = {
      strength: clamp(parseFloat(strMatch[1]), 0, 2),
      daltonizeMix: clamp(parseFloat(mixMatch[1]), 0, 1),
      gamutSoftness: clamp(parseFloat(gamMatch[1]), 0, 1),
    };

    const nums = matMatch[1].match(new RegExp(FLOAT_RE, "g"))?.map(Number);
    if (!nums || nums.length !== 9 || nums.some((n) => !Number.isFinite(n))) {
      throw new Error("Invalid CF_CVD_MAT matrix in GLSL shader.");
    }
    // Convert GLSL column-major mat3(...) literal back to row-major 3x3 array
    const cvdMat = [
      nums[0], nums[3], nums[6],
      nums[1], nums[4], nums[7],
      nums[2], nums[5], nums[8],
    ];

    const classification = labelMatch
      ? labelMatch[1].trim()
      : classifySeverities(severities);

    return {
      kind: "exact-colorfix",
      sourceFormat,
      classification,
      severities,
      tuning,
      cvdMat,
      coreGlsl,
      rawGlsl: trimmed,
    };
  }

  return {
    kind: "custom-glsl",
    sourceFormat: "Custom GLSL",
    classification: "custom-glsl",
    coreGlsl,
    rawGlsl: trimmed,
  };
}

/**
 * Parses either a colorfix-ng exported Profile JSON or localStorage state JSON
 * and synthesizes the canonical Generic GLSL core so WebGL2 preview works too.
 */
export function parseProfileJson(jsonText) {
  let obj;
  try {
    obj = JSON.parse(jsonText);
  } catch {
    throw new Error("Invalid JSON syntax.");
  }
  if (!obj || typeof obj !== "object") {
    throw new Error("Profile JSON must be an object.");
  }

  const profile = obj.profile && typeof obj.profile === "object" ? obj.profile : obj;
  const sev = profile.severities;
  if (
    !sev ||
    typeof sev.protan !== "number" ||
    typeof sev.deutan !== "number" ||
    typeof sev.tritan !== "number"
  ) {
    throw new Error("JSON does not contain valid colorfix-ng severities.");
  }

  const severities = {
    protan: clamp(sev.protan, 0, 1),
    deutan: clamp(sev.deutan, 0, 1),
    tritan: clamp(sev.tritan, 0, 1),
  };

  const rawTuning = obj.tuning || profile.tuning;
  const rec = getRecommendedTuning(severities);
  const tuning =
    rawTuning &&
    typeof rawTuning.strength === "number" &&
    typeof rawTuning.daltonizeMix === "number" &&
    typeof rawTuning.gamutSoftness === "number"
      ? {
          strength: clamp(rawTuning.strength, 0, 2),
          daltonizeMix: clamp(rawTuning.daltonizeMix, 0, 1),
          gamutSoftness: clamp(rawTuning.gamutSoftness, 0, 1),
        }
      : rec;

  const cvdMat = getCombinedMachadoMatrix(severities);
  const classification =
    typeof profile.classification === "string" && profile.classification.trim()
      ? profile.classification.trim()
      : classifySeverities(severities);

  const coreGlsl = synthesizeGenericCoreGlsl({
    severities,
    tuning,
    cvdMat,
    classification,
  });

  return {
    kind: "exact-colorfix",
    sourceFormat: "Profile JSON",
    classification,
    severities,
    tuning,
    cvdMat,
    coreGlsl,
    rawGlsl: coreGlsl,
  };
}

function classifySeverities({ protan, deutan, tritan }) {
  const max = Math.max(protan, deutan, tritan);
  if (max < 0.08) return "normal";
  if (protan >= deutan && protan >= tritan) {
    return protan >= 0.8 ? "protanopia" : "protanomaly";
  }
  if (deutan >= protan && deutan >= tritan) {
    return deutan >= 0.8 ? "deuteranopia" : "deuteranomaly";
  }
  return tritan >= 0.8 ? "tritanopia" : "tritanomaly";
}

function fmt(n) {
  return (Math.abs(n) < 1e-7 ? 0 : n).toFixed(6);
}

/**
 * Generates canonical `vec3 colorfix(vec3 srgb)` GLSL from profile parameters
 * (used when importing directly from a colorfix-ng tab or Profile JSON).
 */
export function synthesizeGenericCoreGlsl({
  severities,
  tuning,
  cvdMat,
  classification = "custom",
}) {
  const matLiteral = [
    "mat3(",
    `        ${fmt(cvdMat[0])}, ${fmt(cvdMat[3])}, ${fmt(cvdMat[6])},`,
    `        ${fmt(cvdMat[1])}, ${fmt(cvdMat[4])}, ${fmt(cvdMat[7])},`,
    `        ${fmt(cvdMat[2])}, ${fmt(cvdMat[5])}, ${fmt(cvdMat[8])}`,
    "    )",
  ].join("\n");

  return `// colorfix-ng personalized color-vision correction shader
// Profile: ${classification} | protan=${fmt(severities.protan)}, deutan=${fmt(severities.deutan)}, tritan=${fmt(severities.tritan)}
// Tuning:  strength=${fmt(tuning.strength)}, daltonizeMix=${fmt(tuning.daltonizeMix)}, gamutSoftness=${fmt(tuning.gamutSoftness)}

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
    float knee = mix(1.0, t / (t + 0.08 * (1.0 - t) + 1e-5), softness);
    return clamp(vec3(y) + d * clamp(min(t, knee), 0.0, 1.0), 0.0, 1.0);
}

vec3 cf_applyCorrection(vec3 srgb, vec3 sev, float strength, float daltonizeMix, float gamutSoftness, mat3 cvdMat) {
    vec3 lin = cf_srgbToLinear(srgb);
    float rgSev = max(sev.x, sev.y);
    float trSev = sev.z;
    if (max(rgSev, trSev) * strength <= 1e-4) return clamp(srgb, 0.0, 1.0);

    vec3 lab = cf_linearToOklab(lin);
    float chroma = length(lab.yz);
    float neutralMask = smoothstep(0.006, 0.038, chroma);
    float muddyWeight = 1.0 / (1.0 + (chroma / 0.135) * (chroma / 0.135));
    float stageAWeight = strength * (1.0 - 0.55 * daltonizeMix);

    if (rgSev > 0.001) {
        float rgGain = rgSev * stageAWeight;
        float absA = abs(lab.y);
        float aMask = smoothstep(0.003, 0.032, absA);
        float warmZone = smoothstep(-0.01, 0.075, lab.z) * muddyWeight * neutralMask;
        lab.y *= 1.0 + rgGain * (0.42 + 0.95 * muddyWeight) * neutralMask;
        lab.y += sign(lab.y) * rgGain * 0.034 * warmZone * aMask;
        lab.z -= rgGain * 0.036 * warmZone * aMask;
        float protanShare = sev.x / max(sev.x + sev.y, 1e-4);
        lab.x += protanShare * rgGain * 0.055 * max(lab.y, 0.0) * neutralMask;
    }
    if (trSev > 0.001) {
        float trGain = trSev * stageAWeight;
        float absB = abs(lab.z);
        float bMask = smoothstep(0.003, 0.032, absB);
        lab.z *= 1.0 + trGain * (0.42 + 0.90 * muddyWeight) * neutralMask;
        lab.y += sign(lab.z) * trGain * 0.028 * muddyWeight * neutralMask * bMask;
    }

    vec3 stageALin = cf_oklabToLinear(lab);
    vec3 sim = cvdMat * lin;
    vec3 err = lin - sim;
    vec3 daltonShift = vec3(0.0);
    if (rgSev > 0.001) {
        float rgErr = err.r - err.g;
        float protanBias = sev.x / max(sev.x + sev.y, 1e-4);
        daltonShift += rgSev * vec3(
            0.22 * err.r + 0.14 * protanBias * rgErr,
            0.48 * err.r - 0.12 * err.g,
            0.85 * rgErr + 0.25 * err.r
        );
    }
    if (trSev > 0.001) {
        daltonShift += trSev * vec3(0.78 * err.b, -0.52 * err.b, 0.12 * err.b);
    }
    vec3 combined = stageALin + daltonShift * (strength * daltonizeMix);
    return cf_linearToSrgb(cf_compressGamut(combined, gamutSoftness));
}

vec3 colorfix(vec3 srgb) {
    const vec3 CF_SEVERITY = vec3(${fmt(severities.protan)}, ${fmt(severities.deutan)}, ${fmt(severities.tritan)});
    const float CF_STRENGTH = ${fmt(tuning.strength)};
    const float CF_DALTONIZE_MIX = ${fmt(tuning.daltonizeMix)};
    const float CF_GAMUT_SOFTNESS = ${fmt(tuning.gamutSoftness)};
    const mat3 CF_CVD_MAT = ${matLiteral};
    return cf_applyCorrection(srgb, CF_SEVERITY, CF_STRENGTH, CF_DALTONIZE_MIX, CF_GAMUT_SOFTNESS, CF_CVD_MAT);
}`;
}

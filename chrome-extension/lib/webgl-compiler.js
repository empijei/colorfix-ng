/**
 * WebGL2 GLSL compiler, live popup preview renderer, and GPU-sampled
 * SVG filter fitter (for Fast Matrix mode and arbitrary custom GLSL shaders).
 */

import {
  buildPreviewFragmentShader,
  buildSamplingFragmentShader,
} from "./shader-parser.js";

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 v_uv;
void main() {
    vec2 p = POS[gl_VertexID];
    gl_Position = vec4(p, 0.0, 1.0);
    vec2 uv = 0.5 * (p + 1.0);
    v_uv = vec2(uv.x, 1.0 - uv.y);
}
`;

const SAMPLE_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 v_uv;
void main() {
    vec2 p = POS[gl_VertexID];
    gl_Position = vec4(p, 0.0, 1.0);
    v_uv = 0.5 * (p + 1.0);
}
`;

const BIAS = 128 / 255;

const OPPONENT_DIRS = [
  [0.5, -0.5, 0.0],
  [0.25, 0.25, -0.5],
  [0.5, 0.0, -0.5],
  [0.0, 0.5, -0.5],
  [0.5, -0.25, -0.25],
  [-0.25, 0.5, -0.25],
];

function srgbToLinearScalar(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function compileProgram(gl, vertSrc, fragSrc) {
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s) || "GLSL compilation failed";
      gl.deleteShader(s);
      throw new Error(log.trim());
    }
    return s;
  };
  const vert = compile(gl.VERTEX_SHADER, vertSrc);
  let frag;
  try {
    frag = compile(gl.FRAGMENT_SHADER, fragSrc);
  } catch (err) {
    gl.deleteShader(vert);
    throw err;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "GLSL link failed";
    gl.deleteProgram(prog);
    throw new Error(log.trim());
  }
  return prog;
}

/**
 * Compiles `coreGlsl` on the GPU via WebGL2 and evaluates `colorfix(rgb)` on
 * an N×N×N sRGB color cube (default N=11 -> 1331 colors).
 * Throws a detailed GLSL error if the shader fails to compile.
 */
export function sampleGlslColorCube(coreGlsl, gridSize = 11) {
  const total = gridSize * gridSize * gridSize;
  const width = gridSize * gridSize;
  const height = gridSize;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) {
    throw new Error("WebGL2 is unavailable in this browser.");
  }

  const prog = compileProgram(gl, SAMPLE_VERT, buildSamplingFragmentShader(coreGlsl));
  const vao = gl.createVertexArray();
  const tex = gl.createTexture();

  const inputBytes = new Uint8Array(total * 4);
  const inputsSrgb = new Array(total);
  let idx = 0;
  for (let b = 0; b < gridSize; b++) {
    for (let g = 0; g < gridSize; g++) {
      for (let r = 0; r < gridSize; r++) {
        const rf = r / (gridSize - 1);
        const gf = g / (gridSize - 1);
        const bf = b / (gridSize - 1);
        inputsSrgb[idx] = [rf, gf, bf];
        inputBytes[idx * 4 + 0] = Math.round(rf * 255);
        inputBytes[idx * 4 + 1] = Math.round(gf * 255);
        inputBytes[idx * 4 + 2] = Math.round(bf * 255);
        inputBytes[idx * 4 + 3] = 255;
        idx++;
      }
    }
  }

  gl.viewport(0, 0, width, height);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    width,
    height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    inputBytes,
  );

  gl.useProgram(prog);
  gl.bindVertexArray(vao);
  gl.uniform1i(gl.getUniformLocation(prog, "u_texture"), 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const outBytes = new Uint8Array(total * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, outBytes);

  gl.deleteTexture(tex);
  gl.deleteVertexArray(vao);
  gl.deleteProgram(prog);

  const outputsSrgb = new Array(total);
  for (let i = 0; i < total; i++) {
    outputsSrgb[i] = [
      outBytes[i * 4 + 0] / 255,
      outBytes[i * 4 + 1] / 255,
      outBytes[i * 4 + 2] / 255,
    ];
  }

  return { inputsSrgb, outputsSrgb };
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const piv = M[col][col];
    if (Math.abs(piv) < 1e-12) continue;
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / piv;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
    x[r] = Math.abs(M[r][r]) < 1e-12 ? 0 : sum / M[r][r];
  }
  return x;
}

function fitRidge(X, Y, lambda = 1e-3) {
  const N = X.length;
  const P = X[0].length;
  const XtX = Array.from({ length: P }, () => new Float64Array(P));
  const XtY = [new Float64Array(P), new Float64Array(P), new Float64Array(P)];
  for (let i = 0; i < N; i++) {
    const xi = X[i];
    const yi = Y[i];
    for (let a = 0; a < P; a++) {
      const xa = xi[a];
      if (xa === 0) continue;
      XtY[0][a] += xa * yi[0];
      XtY[1][a] += xa * yi[1];
      XtY[2][a] += xa * yi[2];
      for (let b = a; b < P; b++) {
        XtX[a][b] += xa * xi[b];
      }
    }
  }
  for (let a = 0; a < P; a++) {
    XtX[a][a] += lambda;
    for (let b = 0; b < a; b++) XtX[a][b] = XtX[b][a];
  }
  return [
    solveLinear(XtX, XtY[0]),
    solveLinear(XtX, XtY[1]),
    solveLinear(XtX, XtY[2]),
  ];
}

/**
 * Fits a neutral-preserving 3x3 linearRGB matrix (row sums == 1) to sampled
 * GLSL input/output pairs (used for Fast Matrix mode).
 */
export function fitLinearRgbMatrix(inputsSrgb, outputsSrgb) {
  const X = inputsSrgb.map(([r, g, b]) => {
    const rl = srgbToLinearScalar(r);
    const gl = srgbToLinearScalar(g);
    const bl = srgbToLinearScalar(b);
    return [rl - bl, gl - bl];
  });
  const Y = outputsSrgb.map((out, i) => {
    const inLin = inputsSrgb[i].map(srgbToLinearScalar);
    const outLin = out.map(srgbToLinearScalar);
    return [outLin[0] - inLin[0], outLin[1] - inLin[1], outLin[2] - inLin[2]];
  });

  const W = fitRidge(X, Y, 1e-5);
  // out_ch = in_ch + w0*(r - b) + w1*(g - b)
  const M = [
    1 + W[0][0], W[0][1], -(W[0][0] + W[0][1]),
    W[1][0], 1 + W[1][1], -(W[1][0] + W[1][1]),
    W[2][0], W[2][1], 1 - (W[2][0] + W[2][1]),
  ];
  return M;
}

/**
 * Fits a neutral-preserving nonlinear SVG filter model (base sRGB 3x3 matrix +
 * 6 opponent 1D tent-spline residual curves) to arbitrary WebGL2-sampled GLSL outputs.
 */
export function fitCustomGlslSvgModel(inputsSrgb, outputsSrgb) {
  // 1. Fit neutral-preserving base sRGB 3x3 matrix
  const Xlin = inputsSrgb.map(([r, g, b]) => [r - b, g - b]);
  const Ylin = outputsSrgb.map((out, i) => [
    out[0] - inputsSrgb[i][0],
    out[1] - inputsSrgb[i][1],
    out[2] - inputsSrgb[i][2],
  ]);
  const Wlin = fitRidge(Xlin, Ylin, 1e-5);
  const baseMatrix3x3 = [
    1 + Wlin[0][0], Wlin[0][1], -(Wlin[0][0] + Wlin[0][1]),
    Wlin[1][0], 1 + Wlin[1][1], -(Wlin[1][0] + Wlin[1][1]),
    Wlin[2][0], Wlin[2][1], 1 - (Wlin[2][0] + Wlin[2][1]),
  ];

  // 2. Fit residual after base matrix onto 6 opponent 1D tent-spline curves
  //    Exclude the center knot (BIAS) so all curves are strictly 0 for neutral grays!
  const K = 11;
  const knotCenters = [];
  for (let k = 0; k < K; k++) {
    const c = k / (K - 1);
    if (Math.abs(c - 0.5) < 1e-6) continue;
    knotCenters.push(c);
  }
  const h = 1 / (K - 1);
  const tentEval = (val) =>
    knotCenters.map((c) => Math.max(0, 1 - Math.abs(val - c) / h));

  const X = inputsSrgb.map((c) => {
    const feats = [];
    for (const d of OPPONENT_DIRS) {
      const proj = BIAS + d[0] * c[0] + d[1] * c[1] + d[2] * c[2];
      feats.push(...tentEval(proj));
    }
    return feats;
  });

  const Yres = outputsSrgb.map((out, i) => {
    const c = inputsSrgb[i];
    const base = [
      baseMatrix3x3[0] * c[0] + baseMatrix3x3[1] * c[1] + baseMatrix3x3[2] * c[2],
      baseMatrix3x3[3] * c[0] + baseMatrix3x3[4] * c[1] + baseMatrix3x3[5] * c[2],
      baseMatrix3x3[6] * c[0] + baseMatrix3x3[7] * c[1] + baseMatrix3x3[8] * c[2],
    ];
    return [out[0] - base[0], out[1] - base[1], out[2] - base[2]];
  });

  const Wres = fitRidge(X, Yres, 2e-3);
  const tableLen = 33;
  const featsPerDir = knotCenters.length;

  const curves = OPPONENT_DIRS.map((dir, dIdx) => {
    const offset = dIdx * featsPerDir;
    const tables = [0, 1, 2].map((ch) => {
      const vals = new Array(tableLen);
      for (let t = 0; t < tableLen; t++) {
        const u = t / (tableLen - 1);
        // Pin exact neutral midpoint to 0
        if (Math.abs(u - BIAS) < 1 / tableLen) {
          vals[t] = 0;
          continue;
        }
        const basis = tentEval(u);
        let sum = 0;
        for (let j = 0; j < featsPerDir; j++) {
          sum += Wres[ch][offset + j] * basis[j];
        }
        vals[t] = sum;
      }
      return vals;
    });
    return { dir, tables };
  });

  return { baseMatrix3x3, curves };
}

/**
 * Generates a compact confusion-swatch + grayscale invariance canvas
 * for the live WebGL2 Before/After preview inside the extension popup.
 */
export function createMiniPreviewSource(width = 340, height = 132) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#191919";
  ctx.fillRect(0, 0, width, height);

  const pairs = [
    { left: "#8c4a32", right: "#696e36", label: "Red-Brown / Olive" },
    { left: "#a34742", right: "#557d4d", label: "Crimson / Moss" },
    { left: "#5e6da8", right: "#91944c", label: "Indigo / Gold" },
  ];

  const pad = 8;
  const gap = 8;
  const colW = (width - pad * 2 - gap * 2) / 3;
  const boxH = 58;

  pairs.forEach((p, idx) => {
    const x = pad + idx * (colW + gap);
    const y = pad;
    const half = colW / 2;
    ctx.fillStyle = p.left;
    ctx.fillRect(x, y, half, boxH);
    ctx.fillStyle = p.right;
    ctx.fillRect(x + half, y, half, boxH);

    // Embedded opposite squares for instant contrast check
    ctx.fillStyle = p.right;
    ctx.fillRect(x + half * 0.3, y + boxH * 0.28, half * 0.4, boxH * 0.44);
    ctx.fillStyle = p.left;
    ctx.fillRect(x + half + half * 0.3, y + boxH * 0.28, half * 0.4, boxH * 0.44);

    ctx.fillStyle = "#b5b5b5";
    ctx.font = "500 9.5px system-ui, sans-serif";
    ctx.fillText(p.label, x + 2, y + boxH + 12);
  });

  // Hue continuity gradient strip
  const gradY = pad + boxH + 20;
  const grad = ctx.createLinearGradient(pad, 0, width - pad, 0);
  grad.addColorStop(0.0, "#b84339");
  grad.addColorStop(0.2, "#b06e35");
  grad.addColorStop(0.4, "#8c8c38");
  grad.addColorStop(0.6, "#4b8a57");
  grad.addColorStop(0.8, "#3f7e9e");
  grad.addColorStop(1.0, "#7c5ba3");
  ctx.fillStyle = grad;
  ctx.fillRect(pad, gradY, width - pad * 2, 16);

  // Neutral grayscale strip (must stay strictly untinted across split)
  const grayY = gradY + 21;
  const steps = 10;
  const sw = (width - pad * 2) / steps;
  for (let i = 0; i < steps; i++) {
    const v = Math.round((i / (steps - 1)) * 235);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(pad + i * sw, grayY, sw + 0.5, 16);
  }

  return canvas;
}

/**
 * Lightweight WebGL2 live preview controller for the extension popup.
 */
export class PopupGlPreview {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.program = null;
    this.currentGlsl = "";
    this.vao = gl.createVertexArray();
    this.texture = gl.createTexture();

    const src = createMiniPreviewSource(canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  setShader(coreGlsl) {
    if (this.currentGlsl === coreGlsl && this.program) return;
    const { gl } = this;
    const nextProg = compileProgram(
      gl,
      FULLSCREEN_VERT,
      buildPreviewFragmentShader(coreGlsl),
    );
    if (this.program) gl.deleteProgram(this.program);
    this.program = nextProg;
    this.currentGlsl = coreGlsl;
    this.uTexture = gl.getUniformLocation(nextProg, "u_texture");
    this.uSplit = gl.getUniformLocation(nextProg, "u_split");
    this.uIntensity = gl.getUniformLocation(nextProg, "u_intensity");
  }

  render(split = 0.5, intensity = 1.0) {
    if (!this.program) return;
    const { gl } = this;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.uTexture, 0);
    gl.uniform1f(this.uSplit, split);
    gl.uniform1f(this.uIntensity, intensity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

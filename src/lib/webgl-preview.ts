/**
 * Lightweight WebGL2 renderer for live previewing the generated GLSL shader
 * with instant uniform updates, split-screen Before/After comparison, and
 * procedural test images (confusion swatches & natural color chart).
 */

import { getCombinedMachadoMatrix, type CvdSeverities } from "./machado.js";
import {
  generateLivePreviewFragmentShader,
  mat3ToColumnMajorFloat32,
  type ShaderTuning,
} from "./shader-generator.js";

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

const vec2 POS[3] = vec2[3](
    vec2(-1.0, -1.0),
    vec2( 3.0, -1.0),
    vec2(-1.0,  3.0)
);

out vec2 v_uv;

void main() {
    vec2 p = POS[gl_VertexID];
    gl_Position = vec4(p, 0.0, 1.0);
    // Flip Y so canvas/image top maps to UV y=0
    vec2 uv = 0.5 * (p + 1.0);
    v_uv = vec2(uv.x, 1.0 - uv.y);
}
`;

export interface PreviewRenderState {
  severities: CvdSeverities;
  tuning: ShaderTuning;
  /** Split position in [0, 1]: left = Original, right = Corrected */
  split: number;
  bypass: boolean;
  /** Optional CVD simulation preview for verifying separation */
  simulateCvd: boolean;
}

export class WebGlPreviewRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private vao: WebGLVertexArrayObject;
  private uniforms: {
    u_texture: WebGLUniformLocation | null;
    u_severity: WebGLUniformLocation | null;
    u_strength: WebGLUniformLocation | null;
    u_daltonizeMix: WebGLUniformLocation | null;
    u_gamutSoftness: WebGLUniformLocation | null;
    u_cvdMat: WebGLUniformLocation | null;
    u_split: WebGLUniformLocation | null;
    u_bypass: WebGLUniformLocation | null;
    u_simulateCvd: WebGLUniformLocation | null;
  };
  private hasSource = false;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error("WebGL2 is not available in this browser.");
    }
    this.gl = gl;

    const vert = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const frag = this.compileShader(
      gl.FRAGMENT_SHADER,
      generateLivePreviewFragmentShader(),
    );

    const program = gl.createProgram();
    if (!program) throw new Error("Failed to create WebGL2 program.");
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);

    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "Unknown link error";
      gl.deleteProgram(program);
      throw new Error(`WebGL2 program link error: ${log}`);
    }

    this.program = program;

    const vao = gl.createVertexArray();
    if (!vao) throw new Error("Failed to create VAO.");
    this.vao = vao;

    const texture = gl.createTexture();
    if (!texture) throw new Error("Failed to create texture.");
    this.texture = texture;

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.uniforms = {
      u_texture: gl.getUniformLocation(program, "u_texture"),
      u_severity: gl.getUniformLocation(program, "u_severity"),
      u_strength: gl.getUniformLocation(program, "u_strength"),
      u_daltonizeMix: gl.getUniformLocation(program, "u_daltonizeMix"),
      u_gamutSoftness: gl.getUniformLocation(program, "u_gamutSoftness"),
      u_cvdMat: gl.getUniformLocation(program, "u_cvdMat"),
      u_split: gl.getUniformLocation(program, "u_split"),
      u_bypass: gl.getUniformLocation(program, "u_bypass"),
      u_simulateCvd: gl.getUniformLocation(program, "u_simulateCvd"),
    };
  }

  private compileShader(type: number, source: string): WebGLShader {
    const { gl } = this;
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to create shader.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? "Unknown compile error";
      gl.deleteShader(shader);
      throw new Error(`GLSL compile error: ${log}`);
    }
    return shader;
  }

  /** Uploads a canvas, image, or bitmap as the preview source texture */
  public setSource(source: TexImageSource, width: number, height: number): void {
    const { gl } = this;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      source,
    );
    this.hasSource = true;
  }

  public render(state: PreviewRenderState): void {
    if (!this.hasSource) return;
    const { gl } = this;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    const cvdMat = getCombinedMachadoMatrix(state.severities);
    gl.uniform1i(this.uniforms.u_texture, 0);
    gl.uniform3f(
      this.uniforms.u_severity,
      state.severities.protan,
      state.severities.deutan,
      state.severities.tritan,
    );
    gl.uniform1f(this.uniforms.u_strength, state.tuning.strength);
    gl.uniform1f(this.uniforms.u_daltonizeMix, state.tuning.daltonizeMix);
    gl.uniform1f(this.uniforms.u_gamutSoftness, state.tuning.gamutSoftness);
    gl.uniformMatrix3fv(
      this.uniforms.u_cvdMat,
      false,
      mat3ToColumnMajorFloat32(cvdMat),
    );
    gl.uniform1f(this.uniforms.u_split, state.split);
    gl.uniform1i(this.uniforms.u_bypass, state.bypass ? 1 : 0);
    gl.uniform1i(this.uniforms.u_simulateCvd, state.simulateCvd ? 1 : 0);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  public dispose(): void {
    const { gl } = this;
    gl.deleteTexture(this.texture);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

/**
 * Generates a curated confusion-swatch test board on an offscreen canvas:
 * - Muddy reddish-brown vs. olive-green pairs (the classic anomalous R-G trap)
 * - Status indicator badges & chart series
 * - Tritan blue-green / violet-yellow pairs
 * - Strict neutral grayscale ramp (to verify zero tinting on grays)
 */
export function createConfusionSwatchCanvas(
  width = 760,
  height = 480,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.fillStyle = "#1c1c1c";
  ctx.fillRect(0, 0, width, height);

  const pairs: Array<{
    title: string;
    left: string;
    right: string;
    leftLabel: string;
    rightLabel: string;
  }> = [
    {
      title: "Muddy Red-Brown vs. Olive-Green",
      left: "#8c4a32",
      right: "#696e36",
      leftLabel: "Red-Brown",
      rightLabel: "Olive-Green",
    },
    {
      title: "Muted Crimson vs. Forest Moss",
      left: "#a34742",
      right: "#557d4d",
      leftLabel: "Crimson",
      rightLabel: "Moss",
    },
    {
      title: "Protan Rose vs. Slate Teal",
      left: "#b56c78",
      right: "#4e8a84",
      leftLabel: "Rose",
      rightLabel: "Teal",
    },
    {
      title: "Deutan Plum vs. Sage Green",
      left: "#9e5e87",
      right: "#4e926f",
      leftLabel: "Plum",
      rightLabel: "Sage",
    },
    {
      title: "Tritan Indigo vs. Olive-Gold",
      left: "#5e6da8",
      right: "#91944c",
      leftLabel: "Indigo",
      rightLabel: "Olive-Gold",
    },
    {
      title: "UI Status: Error / Warn / OK",
      left: "#b84b3e",
      right: "#4d8a52",
      leftLabel: "Error",
      rightLabel: "Healthy",
    },
  ];

  const pad = 24;
  const cols = 3;
  const gap = 16;
  const cardW = (width - pad * 2 - gap * (cols - 1)) / cols;
  const cardH = 132;

  ctx.font = "600 12px system-ui, sans-serif";
  pairs.forEach((p, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * (cardW + gap);
    const y = pad + row * (cardH + gap);

    ctx.fillStyle = "#262626";
    ctx.fillRect(x, y, cardW, cardH);

    ctx.fillStyle = "#d4d4d4";
    ctx.fillText(p.title, x + 10, y + 20);

    const swY = y + 32;
    const swH = 68;
    const swW = (cardW - 20) / 2;

    // Interlocking check pattern in center makes subtle boundary separation immediately visible
    ctx.fillStyle = p.left;
    ctx.fillRect(x + 10, swY, swW, swH);
    ctx.fillStyle = p.right;
    ctx.fillRect(x + 10 + swW, swY, swW, swH);

    // Small embedded square of opposite color inside each swatch
    ctx.fillStyle = p.right;
    ctx.fillRect(x + 10 + swW * 0.34, swY + swH * 0.28, swW * 0.32, swH * 0.44);
    ctx.fillStyle = p.left;
    ctx.fillRect(
      x + 10 + swW + swW * 0.34,
      swY + swH * 0.28,
      swW * 0.32,
      swH * 0.44,
    );

    ctx.fillStyle = "#a8a8a8";
    ctx.font = "500 11px system-ui, sans-serif";
    ctx.fillText(p.leftLabel, x + 10, swY + swH + 18);
    ctx.fillText(p.rightLabel, x + 10 + swW + 4, swY + swH + 18);
    ctx.font = "600 12px system-ui, sans-serif";
  });

  // Bottom strip: Hue gradient + Neutral grayscale invariance ramp
  const stripY = pad + 2 * (cardH + gap) + 8;
  const grad = ctx.createLinearGradient(pad, 0, width - pad, 0);
  grad.addColorStop(0.0, "#b84339");
  grad.addColorStop(0.18, "#b06e35");
  grad.addColorStop(0.36, "#8c8c38");
  grad.addColorStop(0.54, "#4b8a57");
  grad.addColorStop(0.72, "#3f7e9e");
  grad.addColorStop(0.88, "#7c5ba3");
  grad.addColorStop(1.0, "#b84339");
  ctx.fillStyle = grad;
  ctx.fillRect(pad, stripY, width - pad * 2, 46);

  ctx.fillStyle = "#f0f0f0";
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.fillText("Mid-Chroma Hue Continuity Strip (check for smooth gradients)", pad + 10, stripY + 18);

  // Neutral grayscale ramp
  const grayY = stripY + 60;
  const steps = 12;
  const stepW = (width - pad * 2) / steps;
  for (let i = 0; i < steps; i++) {
    const v = Math.round((i / (steps - 1)) * 240);
    ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
    ctx.fillRect(pad + i * stepW, grayY, stepW + 0.5, 44);
  }
  ctx.fillStyle = "#a3a3a3";
  ctx.fillText(
    "Neutral Grayscale Ramp — must remain strictly untinted across the split line",
    pad,
    grayY + 62,
  );

  return canvas;
}

/**
 * Generates a realistic synthetic chart + autumn/foliage scene canvas
 * (zero external image fetches needed; tests real-world UI + organic colors).
 */
export function createSampleSceneCanvas(
  width = 760,
  height = 480,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // Sky gradient
  const sky = ctx.createLinearGradient(0, 0, 0, height * 0.56);
  sky.addColorStop(0, "#4c72a3");
  sky.addColorStop(1, "#a6bdd4");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height * 0.56);

  // Rolling hills with overlapping olive, moss, and russet foliage tones
  ctx.fillStyle = "#5c6d45";
  ctx.beginPath();
  ctx.moveTo(0, height * 0.52);
  ctx.quadraticCurveTo(width * 0.3, height * 0.36, width * 0.62, height * 0.5);
  ctx.quadraticCurveTo(width * 0.85, height * 0.58, width, height * 0.44);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#4d5e3b";
  ctx.beginPath();
  ctx.moveTo(0, height * 0.62);
  ctx.quadraticCurveTo(width * 0.4, height * 0.48, width, height * 0.64);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  // Autumn trees: berries/red-brown leaves vs olive-green canopies
  const trees = [
    { x: 95, y: 245, r: 58, canopy: "#6c733a", accent: "#9c4832" },
    { x: 205, y: 260, r: 50, canopy: "#934e37", accent: "#c45e3e" },
    { x: 315, y: 255, r: 62, canopy: "#587544", accent: "#8c4a35" },
  ];
  for (const t of trees) {
    ctx.fillStyle = "#5a4636";
    ctx.fillRect(t.x - 8, t.y, 16, 86);
    ctx.fillStyle = t.canopy;
    ctx.beginPath();
    ctx.arc(t.x, t.y - 12, t.r, 0, Math.PI * 2);
    ctx.fill();
    // Fruit / leaf clusters inside canopy (classic red-on-green camouflage test)
    ctx.fillStyle = t.accent;
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const d = t.r * 0.48;
      ctx.beginPath();
      ctx.arc(
        t.x + Math.cos(a) * d,
        t.y - 12 + Math.sin(a) * d,
        8.5,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }

  // Right half: simulated dashboard card with color-coded telemetry & bar chart
  const cardX = 418;
  const cardY = 34;
  const cardW = 314;
  const cardH = 412;
  ctx.fillStyle = "#1f1f1f";
  ctx.fillRect(cardX, cardY, cardW, cardH);
  ctx.strokeStyle = "#3a3a3a";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(cardX, cardY, cardW, cardH);

  ctx.fillStyle = "#e5e5e5";
  ctx.font = "600 15px system-ui, sans-serif";
  ctx.fillText("Telemetry & Status Demo", cardX + 18, cardY + 32);

  // Status pills
  const pills = [
    { label: "CRITICAL", bg: "#9e3d35" },
    { label: "DEGRADED", bg: "#9c7c32" },
    { label: "NOMINAL", bg: "#4a7d48" },
  ];
  pills.forEach((pill, i) => {
    const px = cardX + 18 + i * 94;
    const py = cardY + 50;
    ctx.fillStyle = pill.bg;
    ctx.fillRect(px, py, 86, 28);
    ctx.fillStyle = "#f5f5f5";
    ctx.font = "700 10px system-ui, sans-serif";
    ctx.fillText(pill.label, px + 14, py + 18);
  });

  // Grouped bars (muddy red vs olive vs teal vs violet)
  const series = [
    { name: "Errors", color: "#a8493c", vals: [62, 85, 44, 72] },
    { name: "Success", color: "#5c8549", vals: [78, 52, 92, 64] },
    { name: "Latency", color: "#8c7a3b", vals: [48, 66, 58, 82] },
    { name: "Queued", color: "#527a9e", vals: [36, 48, 70, 54] },
  ];
  const chartTop = cardY + 116;
  const chartH = 190;
  ctx.strokeStyle = "#333333";
  for (let g = 0; g <= 4; g++) {
    const gy = chartTop + (chartH / 4) * g;
    ctx.beginPath();
    ctx.moveTo(cardX + 18, gy);
    ctx.lineTo(cardX + cardW - 18, gy);
    ctx.stroke();
  }

  for (let grp = 0; grp < 4; grp++) {
    const gx = cardX + 26 + grp * 68;
    series.forEach((s, si) => {
      const h = (s.vals[grp] / 100) * chartH;
      ctx.fillStyle = s.color;
      ctx.fillRect(gx + si * 14, chartTop + chartH - h, 11, h);
    });
  }

  // Legend
  series.forEach((s, i) => {
    const lx = cardX + 18 + (i % 2) * 142;
    const ly = cardY + 336 + Math.floor(i / 2) * 28;
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, ly, 14, 14);
    ctx.fillStyle = "#d4d4d4";
    ctx.font = "500 12px system-ui, sans-serif";
    ctx.fillText(s.name, lx + 22, ly + 11);
  });

  return canvas;
}

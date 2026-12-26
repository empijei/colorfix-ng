import { LitElement, html, svg, css, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { cssColorToHsl, jitterColor } from "../lib/colors.js";
import {
  createPlateDotSampler,
  type PlateAxis,
} from "../lib/plate-colors.js";

export interface IshiharaCircle {
  x: number;
  y: number;
  r: number;
  fill: string;
  isNumber: boolean;
}

export interface IshiharaOptions {
  /** Number (or short string) to embed in the plate */
  value: number | string;
  /** Cone-isolating or control axis (preferred for calibrated testing) */
  axis?: PlateAxis;
  /** Normalized contrast in [0, 1] when `axis` is set */
  contrast?: number;
  /** Polarity (+1 or -1) along the cone axis */
  polarity?: 1 | -1;
  /** Custom CSS color for number dots (used when `axis` is omitted) */
  foregroundColor?: string;
  /** Custom CSS color for background dots (used when `axis` is omitted) */
  backgroundColor?: string;
  /** Coordinate space width & height (default: 400) */
  size?: number;
  /** Optional seed for deterministic patterns */
  seed?: number;
}

/** Simple deterministic PRNG (Mulberry32) */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rasterizes the number onto an offscreen canvas and returns a pixel hit-test function */
function createNumberMask(
  text: string,
  size: number,
): (x: number, y: number) => boolean {
  const dim = Math.max(1, Math.round(size));
  const canvas = document.createElement("canvas");
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return () => false;

  let fontSize = dim * (text.length === 1 ? 0.64 : 0.5);
  const setFont = (px: number) => {
    ctx.font = `900 ${px}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  };
  setFont(fontSize);

  const maxWidth = dim * 0.66;
  const measured = ctx.measureText(text);
  if (measured.width > maxWidth) {
    fontSize *= maxWidth / measured.width;
    setFont(fontSize);
  }

  const metrics = ctx.measureText(text);
  const ascent = metrics.actualBoundingBoxAscent ?? fontSize * 0.36;
  const descent = metrics.actualBoundingBoxDescent ?? fontSize * 0.36;
  const yOffset = (ascent - descent) / 2;

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#000";
  ctx.fillText(text, dim / 2, dim / 2 + yOffset);

  const { data, width, height } = ctx.getImageData(0, 0, dim, dim);

  return (x: number, y: number): boolean => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= width || py >= height) return false;
    return data[(py * width + px) * 4 + 3] > 128;
  };
}

/** Generates packed circles for an Ishihara plate */
export function generateIshiharaCircles({
  value,
  axis,
  contrast = 1,
  polarity = 1,
  foregroundColor = "#e05a47",
  backgroundColor = "#6fa86f",
  size = 400,
  seed,
}: IshiharaOptions): IshiharaCircle[] {
  const plateDim = Math.max(1, Math.round(size));
  const text = String(value);
  const resolvedSeed =
    seed ??
    Array.from(text).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 1337);
  const rng = createRng(resolvedSeed);

  const sampleColor: (isNumber: boolean, r: () => number) => string = axis
    ? createPlateDotSampler({ axis, contrast, polarity })
    : (() => {
        const fgHsl = cssColorToHsl(foregroundColor);
        const bgHsl = cssColorToHsl(backgroundColor);
        return (isNumber: boolean, r: () => number) =>
          jitterColor(isNumber ? fgHsl : bgHsl, r);
      })();

  const isInsideNumber = createNumberMask(text, plateDim);

  const center = plateDim / 2;
  const plateRadius = plateDim * 0.485;
  const padding = Math.max(1.2, plateDim * 0.004);
  const maxRadius = plateDim * 0.036;
  const minRadius = plateDim * 0.008;

  const cellSize = maxRadius * 2 + padding;
  const gridCols = Math.ceil(plateDim / cellSize);
  const grid: IshiharaCircle[][] = Array.from(
    { length: gridCols * gridCols },
    () => [],
  );

  const circles: IshiharaCircle[] = [];

  const getCellIndex = (x: number, y: number) => {
    const col = Math.min(gridCols - 1, Math.max(0, Math.floor(x / cellSize)));
    const row = Math.min(gridCols - 1, Math.max(0, Math.floor(y / cellSize)));
    return row * gridCols + col;
  };

  const overlapsExisting = (x: number, y: number, r: number): boolean => {
    const col = Math.floor(x / cellSize);
    const row = Math.floor(y / cellSize);

    for (let dy = -1; dy <= 1; dy++) {
      const ny = row + dy;
      if (ny < 0 || ny >= gridCols) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = col + dx;
        if (nx < 0 || nx >= gridCols) continue;

        for (const other of grid[ny * gridCols + nx]) {
          const distSq = (x - other.x) ** 2 + (y - other.y) ** 2;
          const minDist = r + other.r + padding;
          if (distSq < minDist * minDist) return true;
        }
      }
    }
    return false;
  };

  const straddlesBoundary = (
    x: number,
    y: number,
    r: number,
    centerHit: boolean,
  ): boolean => {
    const sampleR = r * 0.85;
    for (let i = 0; i < 6; i++) {
      const angle = (i * Math.PI) / 3;
      const sx = x + Math.cos(angle) * sampleR;
      const sy = y + Math.sin(angle) * sampleR;
      if (isInsideNumber(sx, sy) !== centerHit) return true;
    }
    return false;
  };

  const passes = [
    { minR: plateDim * 0.022, maxR: maxRadius, attempts: 2400 },
    { minR: plateDim * 0.013, maxR: plateDim * 0.022, attempts: 4800 },
    { minR: minRadius, maxR: plateDim * 0.013, attempts: 9000 },
  ];

  for (const pass of passes) {
    for (let i = 0; i < pass.attempts; i++) {
      const r = pass.minR + rng() * (pass.maxR - pass.minR);
      const angle = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * (plateRadius - r);
      const x = center + Math.cos(angle) * dist;
      const y = center + Math.sin(angle) * dist;

      if (overlapsExisting(x, y, r)) continue;

      const isNumber = isInsideNumber(x, y);
      if (r > minRadius * 1.4 && straddlesBoundary(x, y, r, isNumber)) {
        continue;
      }

      const circle: IshiharaCircle = {
        x,
        y,
        r,
        isNumber,
        fill: sampleColor(isNumber, rng),
      };

      circles.push(circle);
      grid[getCellIndex(x, y)].push(circle);
    }
  }

  return circles;
}

/**
 * Renders an Ishihara plate onto an offscreen canvas so it can be uploaded
 * directly as a WebGL2 texture in the live shader preview.
 */
export function renderIshiharaToCanvas(
  options: IshiharaOptions,
  canvasWidth = 640,
  canvasHeight = 440,
  bgColor = "#1f1f1f",
): HTMLCanvasElement {
  const plateSize = Math.round(Math.min(canvasWidth, canvasHeight) * 0.92);
  const circles = generateIshiharaCircles({ ...options, size: plateSize });

  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const offsetX = (canvasWidth - plateSize) / 2;
  const offsetY = (canvasHeight - plateSize) / 2;

  for (const c of circles) {
    ctx.beginPath();
    ctx.arc(offsetX + c.x, offsetY + c.y, c.r, 0, Math.PI * 2);
    ctx.fillStyle = c.fill;
    ctx.fill();
  }

  return canvas;
}

@customElement("ishihara-plate")
export class IshiharaPlate extends LitElement {
  static styles = css`
    :host {
      display: inline-block;
      line-height: 0;
    }

    svg {
      display: block;
      max-width: 100%;
      height: auto;
    }
  `;

  /** The number to render inside the plate */
  @property({ type: Number })
  number = 42;

  /** Calibrated cone-isolating axis ("protan" | "deutan" | "tritan" | "control") */
  @property({ type: String })
  axis?: PlateAxis;

  /** Contrast level in [0, 1] when `axis` is specified */
  @property({ type: Number })
  contrast = 1;

  /** Sign (+1 or -1) along the cone axis */
  @property({ type: Number })
  polarity: 1 | -1 = 1;

  /** Fallback color for the number dots when `axis` is omitted */
  @property({ type: String, attribute: "foreground-color" })
  foregroundColor = "#e05a47";

  /** Fallback color for the background dots when `axis` is omitted */
  @property({ type: String, attribute: "background-color" })
  backgroundColor = "#6fa86f";

  /** ViewBox and default rendered size in pixels */
  @property({ type: Number })
  size = 400;

  /** Optional seed to change the dot layout without changing the number */
  @property({ type: Number })
  seed?: number;

  private circles: IshiharaCircle[] = [];

  protected willUpdate(changedProps: PropertyValues<this>): void {
    if (
      changedProps.has("number") ||
      changedProps.has("axis") ||
      changedProps.has("contrast") ||
      changedProps.has("polarity") ||
      changedProps.has("foregroundColor") ||
      changedProps.has("backgroundColor") ||
      changedProps.has("size") ||
      changedProps.has("seed")
    ) {
      this.circles = generateIshiharaCircles({
        value: this.number,
        axis: this.axis,
        contrast: this.contrast,
        polarity: this.polarity,
        foregroundColor: this.foregroundColor,
        backgroundColor: this.backgroundColor,
        size: this.size,
        seed: this.seed,
      });
    }
  }

  protected render() {
    return html`
      <svg
        viewBox="0 0 ${this.size} ${this.size}"
        width="${this.size}"
        height="${this.size}"
        role="img"
        aria-label="Ishihara color vision test plate"
      >
        ${this.circles.map(
          (c) => svg`
            <circle
              cx="${c.x.toFixed(2)}"
              cy="${c.y.toFixed(2)}"
              r="${c.r.toFixed(2)}"
              fill="${c.fill}"
            />
          `,
        )}
      </svg>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ishihara-plate": IshiharaPlate;
  }
}

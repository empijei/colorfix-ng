import { LitElement, html, svg, css, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { cssColorToHsl, jitterColor } from "../lib/colors.js";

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
  /** Base CSS color for the number dots (e.g. "#e05a47") */
  foregroundColor: string;
  /** Base CSS color for the background dots (e.g. "#6fa86f") */
  backgroundColor: string;
  /** SVG viewBox width & height (default: 400) */
  size?: number;
  /** Optional seed for deterministic patterns */
  seed?: number;
}

/** Simple deterministic PRNG (Mulberry32) */
function createRng(seed: number): () => number {
  // Coerce seed to an unsigned 32-bit integer
  let a = seed >>> 0;
  return () => {
    // Coerce to signed 32-bit int and advance by Mulberry32's Weyl constant
    // (a large odd 32-bit prime-like increment that cycles through all 2^32 states)
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;

    // Bit-avalanche mixing: XOR-shift and multiply by odd numbers (`1 | a`, `61 | t`)
    // to ensure small seed changes produce completely different outputs
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    // Final shift, convert to unsigned 32-bit int, and divide by 2^32 (4294967296)
    // to normalize the result into the half-open interval [0, 1)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rasterizes the number onto an offscreen canvas and returns a pixel hit-test function */
function createNumberMask(
  text: string,
  size: number,
): (x: number, y: number) => boolean {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    // TODO: handle this error and surface it to the user.
    throw new Error(
      "Failed to acquire 2D canvas context to render Ishihara mask.",
    );
  }

  // Single digits can be taller (64% of plate diameter) without their corners touching the circular rim;
  // multi-digit numbers start smaller (52%) to leave horizontal breathing room.
  let fontSize = size * (text.length === 1 ? 0.64 : 0.52);
  const setFont = (px: number) => {
    // Weight 900 (Black) ensures strokes are thick enough to fit multiple dots across their width
    ctx.font = `900 ${px}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  };
  setFont(fontSize);

  // Constrain text width to 68% of the diameter (~inscribed square width of 70.7% minus margin)
  // so wide strings like "88" or "123" stay safely inside the circular plate
  const maxWidth = size * 0.68;
  const measured = ctx.measureText(text);
  if (measured.width > maxWidth) {
    fontSize *= maxWidth / measured.width;
    setFont(fontSize);
  }

  // Optical vertical centering using font bounding metrics.
  // 0.36 is a rough cap-height half-span fallback if the browser omits actualBoundingBox metrics.
  const metrics = ctx.measureText(text);
  const ascent = metrics.actualBoundingBoxAscent ?? fontSize * 0.36;
  const descent = metrics.actualBoundingBoxDescent ?? fontSize * 0.36;
  const yOffset = (ascent - descent) / 2;

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#000";
  ctx.fillText(text, size / 2, size / 2 + yOffset);

  const { data } = ctx.getImageData(0, 0, size, size);

  return (x: number, y: number): boolean => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= size || py >= size) return false;
    // ImageData stores 4 bytes per pixel (R, G, B, A); offset +3 reads the alpha channel.
    // Threshold > 128 (50% of 255) cleanly binarizes anti-aliased glyph edges.
    return data[(py * size + px) * 4 + 3] > 128;
  };
}

/** Generates packed circles for an Ishihara plate */
export function generateIshiharaCircles({
  value,
  foregroundColor,
  backgroundColor,
  size = 400, // Arbitrary default coordinate space; large enough for clean mask rasterization
  seed,
}: IshiharaOptions): IshiharaCircle[] {
  const text = String(value);
  // Deterministic fallback seed from the input string using a standard polynomial rolling hash
  // (prime multiplier 31 avoids hash collisions; non-zero initial value 1337 avoids hashing "" to 0)
  const resolvedSeed =
    seed ??
    Array.from(text).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 1337);
  const rng = createRng(resolvedSeed);

  const fgHsl = cssColorToHsl(foregroundColor);
  const bgHsl = cssColorToHsl(backgroundColor);
  const isInsideNumber = createNumberMask(text, size);

  const center = size / 2;
  // 48.5% of size leaves a 1.5% margin around the plate so outer circles never clip the SVG viewBox
  const plateRadius = size * 0.485;
  // Minimum gap between dots: 0.4% of plate size, floored at 1.2px so tiny plates don't merge dots together
  const padding = Math.max(1.2, size * 0.004);
  // Largest dot radius (3.6% of size): big enough for authentic Ishihara variety,
  // small enough that individual dots don't obscure digit strokes
  const maxRadius = size * 0.036;
  // Smallest dot radius (0.8% of size): fills tight gaps and defines fine edges of the number
  const minRadius = size * 0.008;

  // Spatial hash grid for O(1) collision lookups.
  // Setting cell size to the max possible diameter (`maxRadius * 2`) + padding guarantees
  // that any potentially overlapping circle must reside in the same cell or its 8 immediate neighbors.
  const cellSize = maxRadius * 2 + padding;
  const gridCols = Math.ceil(size / cellSize);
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

    // Check the 3x3 neighborhood of grid cells (offsets -1, 0, +1 on both axes)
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

  // Prevent medium/large circles from straddling the number boundary, which makes digits look blurry
  const straddlesBoundary = (
    x: number,
    y: number,
    r: number,
    centerHit: boolean,
  ): boolean => {
    // Sample at 85% of the radius (just inside the rim) to allow a tiny bit of edge tolerance
    const sampleR = r * 0.85;
    // Check 6 evenly spaced points around the circle (every 60°, i.e., PI / 3 radians)
    // as a cheap approximation of the full perimeter
    for (let i = 0; i < 6; i++) {
      const angle = (i * Math.PI) / 3;
      const sx = x + Math.cos(angle) * sampleR;
      const sy = y + Math.sin(angle) * sampleR;
      if (isInsideNumber(sx, sy) !== centerHit) return true;
    }
    return false;
  };

  // Pack in three passes from large to small for natural Ishihara density.
  // Radii split the [0.008..0.036] range into three tiers; attempt counts ramp up
  // (2500 -> 5000 -> 9500) because finding empty space gets exponentially harder as the plate fills.
  const passes = [
    { minR: size * 0.022, maxR: maxRadius, attempts: 2500 },
    { minR: size * 0.013, maxR: size * 0.022, attempts: 5000 },
    { minR: minRadius, maxR: size * 0.013, attempts: 9500 },
  ];

  for (const pass of passes) {
    for (let i = 0; i < pass.attempts; i++) {
      const r = pass.minR + rng() * (pass.maxR - pass.minR);
      // Random angle in [0, 2π)
      const angle = rng() * Math.PI * 2;
      // sqrt(rng()) compensates for polar area scaling so dots distribute uniformly
      // across the disk instead of clumping toward the center
      const dist = Math.sqrt(rng()) * (plateRadius - r);
      const x = center + Math.cos(angle) * dist;
      const y = center + Math.sin(angle) * dist;

      if (overlapsExisting(x, y, r)) continue;

      const isNumber = isInsideNumber(x, y);
      // Only let the smallest dots (<= 1.4x minRadius) straddle the glyph edge;
      // rejecting larger straddling dots keeps the number silhouette crisp
      if (r > minRadius * 1.4 && straddlesBoundary(x, y, r, isNumber)) {
        continue;
      }

      const circle: IshiharaCircle = {
        x,
        y,
        r,
        isNumber,
        fill: jitterColor(isNumber ? fgHsl : bgHsl, rng),
      };

      circles.push(circle);
      grid[getCellIndex(x, y)].push(circle);
    }
  }

  return circles;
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

  /** Color for the number dots */
  @property({ type: String, attribute: "foreground-color" })
  foregroundColor = "#e05a47";

  /** Color for the background dots */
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
      changedProps.has("foregroundColor") ||
      changedProps.has("backgroundColor") ||
      changedProps.has("size") ||
      changedProps.has("seed")
    ) {
      this.circles = generateIshiharaCircles({
        value: this.number,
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

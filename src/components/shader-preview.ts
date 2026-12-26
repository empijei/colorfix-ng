import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { renderIshiharaToCanvas } from "./ishihara-plate.js";
import {
  getRecommendedTuning,
  type ShaderTuning,
} from "../lib/shader-generator.js";
import type { PlateSpec, VisionProfile } from "../lib/test-engine.js";
import {
  WebGlPreviewRenderer,
  createConfusionSwatchCanvas,
  createSampleSceneCanvas,
} from "../lib/webgl-preview.js";

type PreviewSourceKind = "plate" | "swatches" | "scene" | "upload";

@customElement("shader-preview")
export class ShaderPreview extends LitElement {
  static styles = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    :host {
      display: block;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.5rem;
    }

    .top-bar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 1rem;
    }

    h2 {
      margin: 0;
      font-size: 1.35rem;
    }

    .tab-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
    }

    button,
    .upload-pill {
      font: inherit;
      font-size: 0.88rem;
      cursor: pointer;
      border-radius: var(--radius-sm);
      padding: 0.48rem 0.85rem;
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      color: var(--text);
      font-weight: 500;
    }

    button:hover,
    .upload-pill:hover {
      background: var(--border);
    }

    button.active,
    button.primary {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
      font-weight: 600;
    }

    button.primary:hover,
    button.active:hover {
      opacity: 0.9;
      background: var(--accent);
    }

    .upload-pill {
      position: relative;
      display: inline-flex;
      align-items: center;
      overflow: hidden;
    }

    .upload-pill input {
      position: absolute;
      inset: 0;
      opacity: 0;
      cursor: pointer;
    }

    .layout {
      display: grid;
      grid-template-columns: minmax(0, 1.55fr) minmax(250px, 0.9fr);
      gap: 1.5rem;
      align-items: start;
    }

    @media (max-width: 840px) {
      .layout {
        grid-template-columns: 1fr;
      }
    }

    .viewport-wrap {
      position: relative;
      background: #141414;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      user-select: none;
      touch-action: none;
      cursor: ew-resize;
    }

    canvas {
      display: block;
      width: 100%;
      height: auto;
    }

    .viewport-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.4rem 0.65rem;
      background: var(--surface-elevated);
      border-bottom: 1px solid var(--border);
    }

    .pill-label {
      font-size: 0.72rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }

    .viewport-toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      align-items: center;
      justify-content: space-between;
      margin-top: 0.75rem;
    }

    .sub-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      margin-top: 0.65rem;
      align-items: center;
    }

    .sub-pills button {
      font-size: 0.8rem;
      padding: 0.34rem 0.65rem;
    }

    .plate-meta {
      font-size: 0.82rem;
      color: var(--text-muted);
      margin-left: auto;
    }

    .controls-panel {
      background: var(--surface-elevated);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1.1rem;
      display: flex;
      flex-direction: column;
      gap: 1.05rem;
    }

    .slider-group {
      display: flex;
      flex-direction: column;
      gap: 0.32rem;
    }

    .slider-head {
      display: flex;
      justify-content: space-between;
      font-size: 0.88rem;
      font-weight: 600;
    }

    .slider-desc {
      font-size: 0.78rem;
      color: var(--text-muted);
      margin: 0;
    }

    input[type="range"] {
      width: 100%;
      accent-color: var(--accent);
      cursor: pointer;
    }

    .checkbox-row {
      display: flex;
      gap: 0.55rem;
      align-items: flex-start;
      font-size: 0.84rem;
      color: var(--text-muted);
      cursor: pointer;
    }

    .checkbox-row input {
      margin-top: 0.2rem;
      accent-color: var(--accent);
    }

    .panel-footer {
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
      padding-top: 0.5rem;
      border-top: 1px solid var(--border);
    }

    .error-box {
      padding: 1.25rem;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      color: var(--text);
    }
  `;

  @property({ attribute: false })
  profile?: VisionProfile;

  @property({ attribute: false })
  tuning: ShaderTuning = { strength: 1, daltonizeMix: 0.4, gamutSoftness: 0.65 };

  @query("canvas") private canvasEl?: HTMLCanvasElement;

  @state() private sourceKind: PreviewSourceKind = "swatches";
  @state() private selectedPlateIdx = 0;
  @state() private revealNumber = false;
  @state() private split = 0.5;
  @state() private bypass = false;
  @state() private simulateCvd = false;
  @state() private webglError = "";
  @state() private uploadedImage: HTMLImageElement | null = null;

  private renderer: WebGlPreviewRenderer | null = null;
  private initializedSourceKind = false;
  private dragging = false;
  private swatchesCanvas: HTMLCanvasElement | null = null;
  private sceneCanvas: HTMLCanvasElement | null = null;

  protected willUpdate(changed: PropertyValues): void {
    if (!this.initializedSourceKind && this.profile) {
      this.initializedSourceKind = true;
      if (this.profile.failedPlates.length > 0) {
        this.sourceKind = "plate";
      }
    }
    if (changed.has("profile")) {
      this.selectedPlateIdx = 0;
      this.revealNumber = false;
    }
  }

  protected firstUpdated(): void {
    this.initRenderer();
    this.uploadCurrentSource();
    this.drawFrame();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.renderer?.dispose();
    this.renderer = null;
  }

  protected updated(changed: PropertyValues): void {
    if (
      changed.has("profile") ||
      changed.has("sourceKind") ||
      changed.has("selectedPlateIdx") ||
      changed.has("uploadedImage")
    ) {
      this.uploadCurrentSource();
    }
    this.drawFrame();
  }

  private initRenderer(): void {
    if (!this.canvasEl || this.renderer) return;
    try {
      this.renderer = new WebGlPreviewRenderer(this.canvasEl);
    } catch (err) {
      this.webglError =
        err instanceof Error ? err.message : "Failed to initialize WebGL2.";
    }
  }

  private getPreviewPlates(): PlateSpec[] {
    if (this.profile && this.profile.failedPlates.length > 0) {
      return this.profile.failedPlates;
    }
    // Fallback sample plates when user passed all plates (normal vision)
    return [
      {
        id: "demo-deutan",
        index: 1,
        axis: "deutan",
        contrast: 0.52,
        polarity: 1,
        number: 74,
        seed: 7411,
        phase: "staircase",
      },
      {
        id: "demo-protan",
        index: 2,
        axis: "protan",
        contrast: 0.52,
        polarity: 1,
        number: 29,
        seed: 2911,
        phase: "staircase",
      },
    ];
  }

  private uploadCurrentSource(): void {
    if (!this.renderer) return;

    if (this.sourceKind === "plate") {
      const plates = this.getPreviewPlates();
      const plate = plates[Math.min(this.selectedPlateIdx, plates.length - 1)];
      const canvas = renderIshiharaToCanvas(
        {
          value: plate.number,
          axis: plate.axis,
          contrast: plate.contrast,
          polarity: plate.polarity,
          seed: plate.seed,
        },
        760,
        480,
      );
      this.renderer.setSource(canvas, canvas.width, canvas.height);
    } else if (this.sourceKind === "swatches") {
      if (!this.swatchesCanvas) {
        this.swatchesCanvas = createConfusionSwatchCanvas(760, 480);
      }
      this.renderer.setSource(
        this.swatchesCanvas,
        this.swatchesCanvas.width,
        this.swatchesCanvas.height,
      );
    } else if (this.sourceKind === "scene") {
      if (!this.sceneCanvas) {
        this.sceneCanvas = createSampleSceneCanvas(760, 480);
      }
      this.renderer.setSource(
        this.sceneCanvas,
        this.sceneCanvas.width,
        this.sceneCanvas.height,
      );
    } else if (this.sourceKind === "upload" && this.uploadedImage) {
      const img = this.uploadedImage;
      const maxW = 960;
      const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      this.renderer.setSource(img, w, h);
    }
  }

  private drawFrame(): void {
    if (!this.renderer || !this.profile) return;
    this.renderer.render({
      severities: this.profile.severities,
      tuning: this.tuning,
      split: this.split,
      bypass: this.bypass,
      simulateCvd: this.simulateCvd,
    });
  }

  private updateSplitFromPointer(e: PointerEvent): void {
    const target = e.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    this.split = frac;
  }

  private onPointerDown(e: PointerEvent): void {
    this.dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.updateSplitFromPointer(e);
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.dragging) return;
    this.updateSplitFromPointer(e);
  }

  private onPointerUp(): void {
    this.dragging = false;
  }

  private emitTuning(next: ShaderTuning): void {
    this.dispatchEvent(
      new CustomEvent("tuning-change", {
        detail: { tuning: next },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private onSlider(key: keyof ShaderTuning, value: number): void {
    this.emitTuning({ ...this.tuning, [key]: value });
  }

  private resetTuning(): void {
    if (!this.profile) return;
    this.emitTuning(getRecommendedTuning(this.profile.severities));
  }

  private onUploadImage(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      this.uploadedImage = img;
      this.sourceKind = "upload";
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  private goToExport(): void {
    this.dispatchEvent(
      new CustomEvent("navigate", {
        detail: { step: "export" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected render() {
    if (!this.profile) return nothing;
    const plates = this.getPreviewPlates();
    const activePlate =
      plates[Math.min(this.selectedPlateIdx, plates.length - 1)];

    return html`
      <section class="card">
        <div class="top-bar">
          <h2>Live WebGL2 Shader Preview &amp; Fine-Tuning</h2>
          <div class="tab-row">
            <button
              type="button"
              class=${this.sourceKind === "plate" ? "active" : ""}
              @click=${() => {
                this.sourceKind = "plate";
                this.revealNumber = false;
              }}
            >
              ${this.profile.failedPlates.length > 0
                ? "Missed Plates"
                : "Test Plates"}
            </button>
            <button
              type="button"
              class=${this.sourceKind === "swatches" ? "active" : ""}
              @click=${() => (this.sourceKind = "swatches")}
            >
              Confusion Swatches
            </button>
            <button
              type="button"
              class=${this.sourceKind === "scene" ? "active" : ""}
              @click=${() => (this.sourceKind = "scene")}
            >
              Scene &amp; UI
            </button>
            <label class="upload-pill">
              Upload Image
              <input
                type="file"
                accept="image/*"
                @change=${this.onUploadImage}
              />
            </label>
          </div>
        </div>

        <div class="layout">
          <div>
            ${this.webglError
              ? html`<div class="error-box">${this.webglError}</div>`
              : html`
                  <div
                    class="viewport-wrap"
                    @pointerdown=${this.onPointerDown}
                    @pointermove=${this.onPointerMove}
                    @pointerup=${this.onPointerUp}
                    @pointercancel=${this.onPointerUp}
                  >
                    <div class="viewport-header">
                      <span class="pill-label">
                        ${this.bypass || this.split >= 0.98
                          ? "Original (Bypassed)"
                          : this.split <= 0.02
                            ? "Corrected (100%)"
                            : "← Original"}
                      </span>
                      ${!this.bypass && this.split > 0.02 && this.split < 0.98
                        ? html`<span class="pill-label">Corrected →</span>`
                        : nothing}
                    </div>
                    <canvas width="760" height="480"></canvas>
                  </div>
                `}

            <div class="viewport-toolbar">
              <div class="tab-row">
                <button
                  type="button"
                  @click=${() => {
                    this.bypass = false;
                    this.split = 0.5;
                  }}
                >
                  Split 50/50
                </button>
                <button
                  type="button"
                  @click=${() => {
                    this.bypass = false;
                    this.split = 0;
                  }}
                >
                  Full Corrected
                </button>
                <button
                  type="button"
                  @pointerdown=${() => (this.bypass = true)}
                  @pointerup=${() => (this.bypass = false)}
                  @pointerleave=${() => (this.bypass = false)}
                >
                  Hold for Original
                </button>
              </div>
              <span style="font-size: 0.8rem; color: var(--text-muted)">
                Drag across image to slide split
              </span>
            </div>

            ${this.sourceKind === "plate"
              ? html`
                  <div class="sub-pills">
                    ${plates.map(
                      (pl, i) => html`
                        <button
                          type="button"
                          class=${i === this.selectedPlateIdx ? "active" : ""}
                          @click=${() => {
                            this.selectedPlateIdx = i;
                            this.revealNumber = false;
                          }}
                        >
                          ${pl.axis} (${Math.round(pl.contrast * 100)}%)
                        </button>
                      `,
                    )}
                    <button
                      type="button"
                      @click=${() => (this.revealNumber = !this.revealNumber)}
                    >
                      ${this.revealNumber
                        ? `Number: ${activePlate.number}`
                        : "Reveal number"}
                    </button>
                  </div>
                `
              : nothing}
          </div>

          <aside class="controls-panel">
            <div class="slider-group">
              <div class="slider-head">
                <label for="s-strength">Correction Strength</label>
                <span>${Math.round(this.tuning.strength * 100)}%</span>
              </div>
              <input
                id="s-strength"
                type="range"
                min="0"
                max="1.5"
                step="0.02"
                .value=${String(this.tuning.strength)}
                @input=${(e: Event) =>
                  this.onSlider(
                    "strength",
                    Number((e.target as HTMLInputElement).value),
                  )}
              />
              <p class="slider-desc">
                Overall amplitude of the calibrated color shift.
              </p>
            </div>

            <div class="slider-group">
              <div class="slider-head">
                <label for="s-dalton">Daltonization Mix</label>
                <span>${Math.round(this.tuning.daltonizeMix * 100)}%</span>
              </div>
              <input
                id="s-dalton"
                type="range"
                min="0"
                max="1"
                step="0.02"
                .value=${String(this.tuning.daltonizeMix)}
                @input=${(e: Event) =>
                  this.onSlider(
                    "daltonizeMix",
                    Number((e.target as HTMLInputElement).value),
                  )}
              />
              <p class="slider-desc">
                0% = Pure OKLab hue/chroma separation (most natural). 100% =
                Strong Machado cross-axis Daltonization (best for severe CVD).
              </p>
            </div>

            <div class="slider-group">
              <div class="slider-head">
                <label for="s-gamut">Gamut Softness</label>
                <span>${Math.round(this.tuning.gamutSoftness * 100)}%</span>
              </div>
              <input
                id="s-gamut"
                type="range"
                min="0"
                max="1"
                step="0.05"
                .value=${String(this.tuning.gamutSoftness)}
                @input=${(e: Event) =>
                  this.onSlider(
                    "gamutSoftness",
                    Number((e.target as HTMLInputElement).value),
                  )}
              />
              <p class="slider-desc">
                Smoothly compresses bright saturated colors back into sRGB
                without clipping.
              </p>
            </div>

            <label class="checkbox-row">
              <input
                type="checkbox"
                .checked=${this.simulateCvd}
                @change=${(e: Event) =>
                  (this.simulateCvd = (e.target as HTMLInputElement).checked)}
              />
              <span>
                Simulate measured CVD view on top (helps normal-vision testers
                verify that hidden digits emerge on the right side)
              </span>
            </label>

            <div class="panel-footer">
              <button type="button" @click=${() => this.resetTuning()}>
                Reset to Calibrated Defaults
              </button>
              <button
                type="button"
                class="primary"
                @click=${() => this.goToExport()}
              >
                Continue to GLSL Export →
              </button>
            </div>
          </aside>
        </div>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "shader-preview": ShaderPreview;
  }
}

import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./ishihara-plate.js";
import {
  AdaptiveTestEngine,
  createPresetProfile,
  parseVisionProfileJson,
  type PlateSpec,
  type VisionProfile,
} from "../lib/test-engine.js";

@customElement("test-runner")
export class TestRunner extends LitElement {
  static styles = css`
    :host {
      display: block;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.75rem;
    }

    h2 {
      margin: 0 0 0.5rem;
      font-size: 1.4rem;
      font-weight: 650;
      letter-spacing: -0.01em;
    }

    .lead {
      margin: 0 0 1.25rem;
      color: var(--text-muted);
      max-width: 64ch;
    }

    .checklist {
      margin: 0 0 1.5rem;
      padding: 1rem 1.25rem;
      background: var(--surface-elevated);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      list-style: none;
      display: grid;
      gap: 0.55rem;
      font-size: 0.94rem;
    }

    .checklist li {
      display: flex;
      gap: 0.6rem;
      align-items: baseline;
    }

    .checklist li::before {
      content: "•";
      color: var(--text-muted);
      font-weight: 700;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      align-items: center;
    }

    button,
    .file-btn {
      font: inherit;
      cursor: pointer;
      border-radius: var(--radius-sm);
      padding: 0.65rem 1.15rem;
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      color: var(--text);
      font-weight: 500;
      transition: background 0.12s ease, border-color 0.12s ease;
    }

    button:hover:not(:disabled),
    .file-btn:hover {
      background: var(--border);
    }

    button:focus-visible,
    input:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    button.primary {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
      font-weight: 600;
    }

    button.primary:hover:not(:disabled) {
      opacity: 0.9;
      background: var(--accent);
    }

    button:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .file-btn {
      display: inline-flex;
      align-items: center;
      position: relative;
      overflow: hidden;
    }

    .file-btn input {
      position: absolute;
      inset: 0;
      opacity: 0;
      cursor: pointer;
    }

    .presets {
      margin-top: 1.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--border);
    }

    .presets-label {
      font-size: 0.85rem;
      color: var(--text-muted);
      margin: 0 0 0.65rem;
    }

    .preset-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .preset-row button {
      font-size: 0.84rem;
      padding: 0.42rem 0.78rem;
    }

    .error {
      margin-top: 0.85rem;
      padding: 0.65rem 0.9rem;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      font-size: 0.9rem;
    }

    /* Active test layout */
    .progress-bar-wrap {
      margin-bottom: 1.25rem;
    }

    .progress-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.86rem;
      color: var(--text-muted);
      margin-bottom: 0.45rem;
    }

    .progress-track {
      height: 6px;
      border-radius: 999px;
      background: var(--surface-elevated);
      overflow: hidden;
    }

    .progress-fill {
      height: 100%;
      background: var(--accent);
      transition: width 0.2s ease;
    }

    .test-grid {
      display: grid;
      grid-template-columns: minmax(260px, 380px) minmax(240px, 1fr);
      gap: 2rem;
      align-items: center;
    }

    @media (max-width: 720px) {
      .test-grid {
        grid-template-columns: 1fr;
        justify-items: center;
      }
    }

    .plate-frame {
      background: #1f1f1f;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1rem;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      max-width: 380px;
    }

    .controls-col {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      width: 100%;
      max-width: 320px;
    }

    .prompt {
      margin: 0;
      font-size: 1.05rem;
      font-weight: 600;
    }

    .sub-hint {
      margin: -0.55rem 0 0;
      font-size: 0.84rem;
      color: var(--text-muted);
    }

    .answer-row {
      display: flex;
      gap: 0.5rem;
    }

    .answer-input {
      flex: 1;
      min-width: 0;
      font: inherit;
      font-size: 1.45rem;
      font-weight: 700;
      letter-spacing: 0.14em;
      text-align: center;
      padding: 0.55rem 0.75rem;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      color: var(--text);
    }

    .keypad {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 0.45rem;
    }

    .keypad button {
      padding: 0.7rem 0.5rem;
      font-size: 1.05rem;
      font-weight: 600;
    }

    .cant-see-btn {
      width: 100%;
      padding: 0.72rem 1rem;
    }

    .kbd-hint {
      font-size: 0.78rem;
      color: var(--text-muted);
      text-align: center;
      margin: 0;
    }
  `;

  @state() private started = false;
  @state() private currentPlate: PlateSpec | null = null;
  @state() private inputText = "";
  @state() private errorMessage = "";

  private engine: AdaptiveTestEngine | null = null;
  private plateShownAt = 0;

  private boundKeyHandler = (e: KeyboardEvent) => this.handleKeyDown(e);

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.boundKeyHandler);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.boundKeyHandler);
  }

  public startNewTest(): void {
    this.engine = new AdaptiveTestEngine(Date.now());
    this.currentPlate = this.engine.getCurrentPlate();
    this.inputText = "";
    this.errorMessage = "";
    this.started = true;
    this.plateShownAt = performance.now();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.started || !this.currentPlate) return;
    // Let native input handle typing when focused directly inside it
    const active = this.shadowRoot?.activeElement;
    const isInputFocused = active instanceof HTMLInputElement;

    if (e.key >= "0" && e.key <= "9") {
      if (!isInputFocused) {
        e.preventDefault();
        this.appendDigit(e.key);
      }
    } else if (e.key === "Backspace") {
      if (!isInputFocused) {
        e.preventDefault();
        this.backspace();
      }
    } else if (e.key === "Enter") {
      if (this.inputText.trim().length > 0) {
        e.preventDefault();
        this.submitNumeric();
      }
    } else if (e.key === "?" || (e.key === " " && !isInputFocused)) {
      e.preventDefault();
      this.submitCantSee();
    }
  }

  private appendDigit(d: string): void {
    if (this.inputText.length >= 2) return;
    this.inputText += d;
  }

  private backspace(): void {
    this.inputText = this.inputText.slice(0, -1);
  }

  private onInputChange(e: Event): void {
    const val = (e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 2);
    this.inputText = val;
  }

  private submitNumeric(): void {
    const parsed = Number.parseInt(this.inputText, 10);
    if (Number.isNaN(parsed)) return;
    this.recordAnswer(parsed);
  }

  private submitCantSee(): void {
    this.recordAnswer(null);
  }

  private recordAnswer(answer: number | null): void {
    if (!this.engine) return;
    const reactionMs = Math.round(performance.now() - this.plateShownAt);
    this.engine.submitAnswer(answer, reactionMs);
    this.inputText = "";

    if (this.engine.isComplete()) {
      const profile = this.engine.buildProfile();
      this.currentPlate = null;
      this.started = false;
      this.emitProfile(profile);
    } else {
      this.currentPlate = this.engine.getCurrentPlate();
      this.plateShownAt = performance.now();
    }
  }

  private emitProfile(profile: VisionProfile): void {
    this.dispatchEvent(
      new CustomEvent("test-complete", {
        detail: { profile },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private loadPreset(
    preset: "protanomaly" | "deuteranomaly" | "tritanomaly" | "severe-deutan",
  ): void {
    this.errorMessage = "";
    this.emitProfile(createPresetProfile(preset));
  }

  private async onImportJson(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const profile = parseVisionProfileJson(text);
      this.errorMessage = "";
      this.emitProfile(profile);
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "Could not parse profile JSON.";
    }
  }

  protected render() {
    if (!this.started || !this.currentPlate || !this.engine) {
      return this.renderIntro();
    }
    return this.renderActivePlate(this.currentPlate, this.engine);
  }

  private renderIntro() {
    return html`
      <section class="card">
        <h2>Screen-Calibrated Color Vision Test</h2>
        <p class="lead">
          You will view a short adaptive sequence of Ishihara-style dot plates
          (typically 7–16 plates, ~1 minute). Each plate isolates a single cone
          axis (Protan L, Deutan M, or Tritan S) with randomized dot luminance
          to pinpoint your discrimination thresholds on <strong>this display</strong>.
        </p>

        <ul class="checklist">
          <li>
            <span>
              Keep your screen at the brightness and color mode (e.g. Night
              Shift / color profile) you normally use.
            </span>
          </li>
          <li>
            <span>
              Type the 2-digit number you see, or click
              <strong>Can't see a number</strong> — do not guess if nothing
              stands out.
            </span>
          </li>
          <li>
            <span>
              Not a medical diagnostic tool; designed purely to calibrate an
              accessibility GLSL shader for your screen.
            </span>
          </li>
        </ul>

        <div class="actions">
          <button
            type="button"
            class="primary"
            @click=${() => this.startNewTest()}
          >
            Start Calibration Test
          </button>

          <label class="file-btn">
            Load Saved Profile (.json)
            <input
              type="file"
              accept=".json,application/json"
              @change=${this.onImportJson}
            />
          </label>
        </div>

        ${this.errorMessage
          ? html`<div class="error" role="alert">${this.errorMessage}</div>`
          : nothing}

        <div class="presets">
          <p class="presets-label">
            Or skip straight to Live Preview &amp; Export with a sample profile:
          </p>
          <div class="preset-row">
            <button type="button" @click=${() => this.loadPreset("protanomaly")}>
              Demo: Protanomaly (58%)
            </button>
            <button type="button" @click=${() => this.loadPreset("deuteranomaly")}>
              Demo: Deuteranomaly (62%)
            </button>
            <button type="button" @click=${() => this.loadPreset("tritanomaly")}>
              Demo: Tritanomaly (60%)
            </button>
            <button type="button" @click=${() => this.loadPreset("severe-deutan")}>
              Demo: Severe Deutan (92%)
            </button>
          </div>
        </div>
      </section>
    `;
  }

  private renderActivePlate(plate: PlateSpec, engine: AdaptiveTestEngine) {
    const progress = engine.getProgress();
    const phaseLabel =
      plate.phase === "control"
        ? "Control plate (baseline check)"
        : "Adaptive cone calibration";

    return html`
      <section class="card">
        <div class="progress-bar-wrap">
          <div class="progress-meta">
            <span>Plate ${plate.index} of ~${progress.estimatedTotal}</span>
            <span>${phaseLabel}</span>
          </div>
          <div class="progress-track" role="progressbar" aria-valuenow=${Math.round(progress.fraction * 100)} aria-valuemin="0" aria-valuemax="100">
            <div
              class="progress-fill"
              style="width: ${Math.max(4, Math.round(progress.fraction * 100))}%"
            ></div>
          </div>
        </div>

        <div class="test-grid">
          <div class="plate-frame">
            <ishihara-plate
              .number=${plate.number}
              .axis=${plate.axis}
              .contrast=${plate.contrast}
              .polarity=${plate.polarity}
              .seed=${plate.seed}
              .size=${340}
            ></ishihara-plate>
          </div>

          <div class="controls-col">
            <p class="prompt">What number do you see?</p>
            <p class="sub-hint">
              Enter the 2-digit number, or press "Can't see a number" if no
              shape stands out.
            </p>

            <div class="answer-row">
              <input
                class="answer-input"
                type="text"
                inputmode="numeric"
                maxlength="2"
                placeholder="--"
                aria-label="Number seen in plate"
                .value=${this.inputText}
                @input=${this.onInputChange}
              />
              <button
                type="button"
                class="primary"
                ?disabled=${this.inputText.length === 0}
                @click=${() => this.submitNumeric()}
              >
                Submit
              </button>
            </div>

            <div class="keypad" aria-label="Numeric keypad">
              ${["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(
                (d) => html`
                  <button type="button" @click=${() => this.appendDigit(d)}>
                    ${d}
                  </button>
                `,
              )}
              <button type="button" @click=${() => this.backspace()}>⌫</button>
              <button type="button" @click=${() => this.appendDigit("0")}>0</button>
              <button
                type="button"
                class="primary"
                ?disabled=${this.inputText.length === 0}
                @click=${() => this.submitNumeric()}
              >
                OK
              </button>
            </div>

            <button
              type="button"
              class="cant-see-btn"
              @click=${() => this.submitCantSee()}
            >
              Can't see a number
            </button>

            <p class="kbd-hint">
              Keyboard: <code>0–9</code> to enter · <code>Enter</code> to submit ·
              <code>Space</code> / <code>?</code> for Can't see
            </p>
          </div>
        </div>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "test-runner": TestRunner;
  }
}

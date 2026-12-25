import { LitElement, css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./components/test-runner.js";
import "./components/profile-summary.js";
import "./components/shader-preview.js";
import "./components/shader-export.js";
import {
  getRecommendedTuning,
  type ShaderTarget,
  type ShaderTuning,
} from "./lib/shader-generator.js";
import {
  parseVisionProfileJson,
  type VisionProfile,
} from "./lib/test-engine.js";

type AppStep = "test" | "profile" | "preview" | "export";

const STORAGE_KEY = "colorfix-ng:state:v1";

interface PersistedState {
  profile: VisionProfile;
  tuning: ShaderTuning;
  target: ShaderTarget;
}

const STEPS: ReadonlyArray<{ id: AppStep; label: string }> = [
  { id: "test", label: "1. Calibrate" },
  { id: "profile", label: "2. Profile" },
  { id: "preview", label: "3. Preview & Tune" },
  { id: "export", label: "4. Export GLSL" },
];

@customElement("app-root")
export class AppRoot extends LitElement {
  static styles = css`
    :host {
      display: block;
      max-width: 1080px;
      margin: 0 auto;
      padding: 1.75rem 1.25rem 3rem;
    }

    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 1rem;
      margin-bottom: 1.5rem;
    }

    .brand h1 {
      margin: 0 0 0.15rem;
      font-size: 1.65rem;
      letter-spacing: -0.02em;
    }

    .brand p {
      margin: 0;
      font-size: 0.92rem;
      color: var(--text-muted);
    }

    .stepper {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
      margin-bottom: 1.5rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--border);
    }

    .step-btn {
      font: inherit;
      font-size: 0.88rem;
      padding: 0.48rem 0.9rem;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text-muted);
      cursor: pointer;
      font-weight: 500;
    }

    .step-btn:hover:not(:disabled) {
      border-color: var(--border-strong);
      color: var(--text);
    }

    .step-btn.active {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
      font-weight: 600;
    }

    .step-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .reset-btn {
      font: inherit;
      font-size: 0.82rem;
      padding: 0.4rem 0.75rem;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
    }

    .reset-btn:hover {
      color: var(--text);
      border-color: var(--border-strong);
    }
  `;

  @state() private step: AppStep = "test";
  @state() private profile: VisionProfile | null = null;
  @state() private tuning: ShaderTuning = {
    strength: 1,
    daltonizeMix: 0.4,
    gamutSoftness: 0.65,
  };
  @state() private target: ShaderTarget = "generic";

  connectedCallback(): void {
    super.connectedCallback();
    this.restoreState();
  }

  private restoreState(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (!parsed.profile) return;
      const validProfile = parseVisionProfileJson(
        JSON.stringify(parsed.profile),
      );
      this.profile = validProfile;
      this.tuning =
        parsed.tuning ?? getRecommendedTuning(validProfile.severities);
      this.target = parsed.target ?? "generic";
    } catch {
      // Ignore corrupt persisted state
    }
  }

  private persistState(): void {
    if (!this.profile) return;
    try {
      const payload: PersistedState = {
        profile: this.profile,
        tuning: this.tuning,
        target: this.target,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  private handleProfileReady(profile: VisionProfile): void {
    this.profile = profile;
    this.tuning = getRecommendedTuning(profile.severities);
    this.step = "profile";
    this.persistState();
  }

  private handleTestComplete(e: CustomEvent<{ profile: VisionProfile }>): void {
    this.handleProfileReady(e.detail.profile);
  }

  private handleNavigate(e: CustomEvent<{ step: AppStep }>): void {
    const next = e.detail.step;
    if (next !== "test" && !this.profile) return;
    this.step = next;
  }

  private handleTuningChange(e: CustomEvent<{ tuning: ShaderTuning }>): void {
    this.tuning = e.detail.tuning;
    this.persistState();
  }

  private handleTargetChange(e: CustomEvent<{ target: ShaderTarget }>): void {
    this.target = e.detail.target;
    this.persistState();
  }

  private clearSaved(): void {
    localStorage.removeItem(STORAGE_KEY);
    this.profile = null;
    this.step = "test";
  }

  protected render() {
    return html`
      <header>
        <div class="brand">
          <h1>colorfix-ng</h1>
          <p>
            Screen-calibrated color-vision testing &amp; GLSL accessibility
            shader generator
          </p>
        </div>
        ${this.profile
          ? html`
              <button
                type="button"
                class="reset-btn"
                @click=${() => this.clearSaved()}
              >
                Clear Saved Profile
              </button>
            `
          : ""}
      </header>

      <nav class="stepper" aria-label="Calibration steps">
        ${STEPS.map((s) => {
          const disabled = s.id !== "test" && !this.profile;
          return html`
            <button
              type="button"
              class="step-btn ${this.step === s.id ? "active" : ""}"
              ?disabled=${disabled}
              @click=${() => (this.step = s.id)}
            >
              ${s.label}
            </button>
          `;
        })}
      </nav>

      <main
        @test-complete=${this.handleTestComplete}
        @profile-import=${this.handleTestComplete}
        @navigate=${this.handleNavigate}
        @tuning-change=${this.handleTuningChange}
        @target-change=${this.handleTargetChange}
      >
        ${this.renderCurrentStep()}
      </main>
    `;
  }

  private renderCurrentStep() {
    if (this.step === "profile" && this.profile) {
      return html`
        <profile-summary .profile=${this.profile}></profile-summary>
      `;
    }
    if (this.step === "preview" && this.profile) {
      return html`
        <shader-preview
          .profile=${this.profile}
          .tuning=${this.tuning}
        ></shader-preview>
      `;
    }
    if (this.step === "export" && this.profile) {
      return html`
        <shader-export
          .profile=${this.profile}
          .tuning=${this.tuning}
          .target=${this.target}
        ></shader-export>
      `;
    }
    return html`<test-runner></test-runner>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "app-root": AppRoot;
  }
}

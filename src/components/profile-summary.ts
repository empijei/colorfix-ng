import { LitElement, css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ConeAxis } from "../lib/machado.js";
import type {
  AxisEstimate,
  CvdClassification,
  VisionProfile,
} from "../lib/test-engine.js";

const CLASSIFICATION_COPY: Record<
  CvdClassification,
  { title: string; summary: string }
> = {
  normal: {
    title: "Normal Trichromatic Vision",
    summary:
      "You discriminated all three cone axes down to low chromatic contrast on this screen. You can still experiment with the live shader preview or test a preset.",
  },
  protanomaly: {
    title: "Protanomaly (L-Cone / Red-Weak)",
    summary:
      "Your L-cone (red–cyan) discrimination threshold is elevated on this display. The shader will separate reddish-browns from olive-greens, lift red contrast slightly, and blend in blue-channel cues if severity is high.",
  },
  deuteranomaly: {
    title: "Deuteranomaly (M-Cone / Green-Weak)",
    summary:
      "Your M-cone (green–magenta) discrimination threshold is elevated on this display. The shader will expand muddy red-brown vs. olive-green separation in OKLab and blend in cross-axis blue cues as needed.",
  },
  tritanomaly: {
    title: "Tritanomaly (S-Cone / Blue–Yellow-Weak)",
    summary:
      "Your S-cone (blue–yellow) discrimination threshold is elevated on this display. The shader will amplify blue–yellow separation and project lost contrast into red–green channels.",
  },
  mixed: {
    title: "Multi-Axis Color Vision Deficiency",
    summary:
      "Elevated thresholds were measured on more than one cone axis. The shader combines a composed Machado simulation matrix with balanced multi-axis separation.",
  },
};

const AXIS_LABELS: Record<ConeAxis, { name: string; cone: string }> = {
  protan: { name: "Protan", cone: "L-cone (long / red)" },
  deutan: { name: "Deutan", cone: "M-cone (medium / green)" },
  tritan: { name: "Tritan", cone: "S-cone (short / blue)" },
};

@customElement("profile-summary")
export class ProfileSummary extends LitElement {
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

    .header-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 1rem;
      margin-bottom: 1.25rem;
    }

    .badge {
      display: inline-block;
      font-size: 0.78rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      padding: 0.25rem 0.6rem;
      border-radius: 999px;
      background: var(--surface-elevated);
      border: 1px solid var(--border-strong);
      color: var(--text-muted);
      margin-bottom: 0.5rem;
    }

    h2 {
      margin: 0 0 0.45rem;
      font-size: 1.45rem;
    }

    .summary {
      margin: 0;
      color: var(--text-muted);
      max-width: 68ch;
    }

    .warning {
      margin: 0 0 1.25rem;
      padding: 0.8rem 1rem;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      font-size: 0.9rem;
    }

    .axis-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 1rem;
      margin: 1.5rem 0;
    }

    @media (max-width: 720px) {
      .axis-grid {
        grid-template-columns: 1fr;
      }
    }

    .axis-card {
      background: var(--surface-elevated);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1rem 1.1rem;
    }

    .axis-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin-bottom: 0.15rem;
    }

    .axis-name {
      font-weight: 650;
      font-size: 1.02rem;
    }

    .axis-band {
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }

    .axis-cone {
      font-size: 0.82rem;
      color: var(--text-muted);
      margin: 0 0 0.75rem;
    }

    .bar-track {
      height: 8px;
      border-radius: 999px;
      background: var(--bg);
      border: 1px solid var(--border);
      overflow: hidden;
      margin-bottom: 0.65rem;
    }

    .bar-fill {
      height: 100%;
      background: var(--accent);
    }

    .metrics {
      display: flex;
      justify-content: space-between;
      font-size: 0.82rem;
      color: var(--text-muted);
    }

    .metrics strong {
      color: var(--text);
    }

    .meta-note {
      font-size: 0.86rem;
      color: var(--text-muted);
      margin: 0 0 1.5rem;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
    }

    button {
      font: inherit;
      cursor: pointer;
      border-radius: var(--radius-sm);
      padding: 0.65rem 1.15rem;
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      color: var(--text);
      font-weight: 500;
    }

    button:hover {
      background: var(--border);
    }

    button.primary {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
      font-weight: 600;
    }

    button.primary:hover {
      opacity: 0.9;
      background: var(--accent);
    }
  `;

  @property({ attribute: false })
  profile?: VisionProfile;

  private dispatchNav(step: "test" | "preview" | "export"): void {
    this.dispatchEvent(
      new CustomEvent("navigate", {
        detail: { step },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderAxisCard(axis: ConeAxis, est: AxisEstimate, calibratedSev: number) {
    const info = AXIS_LABELS[axis];
    const pct = Math.round(calibratedSev * 100);
    const threshPct = Math.min(100, Math.round(est.threshold * 100));

    return html`
      <div class="axis-card">
        <div class="axis-top">
          <span class="axis-name">${info.name}</span>
          <span class="axis-band">${est.band}</span>
        </div>
        <p class="axis-cone">${info.cone}</p>
        <div class="bar-track">
          <div class="bar-fill" style="width: ${pct}%"></div>
        </div>
        <div class="metrics">
          <span>Shader weight: <strong>${pct}%</strong></span>
          <span>JND: <strong>${est.threshold > 1 ? ">100%" : `${threshPct}%`}</strong></span>
        </div>
      </div>
    `;
  }

  protected render() {
    const p = this.profile;
    if (!p) return nothing;
    const copy = CLASSIFICATION_COPY[p.classification];

    return html`
      <section class="card">
        <div class="header-row">
          <div>
            <span class="badge">Measured Screen Profile</span>
            <h2>${copy.title}</h2>
            <p class="summary">${copy.summary}</p>
          </div>
        </div>

        ${!p.controlPassed
          ? html`
              <div class="warning">
                Note: The initial high-contrast control plate was missed. If
                that was a typo you can continue, otherwise consider retaking
                the test after checking display contrast.
              </div>
            `
          : nothing}

        <div class="axis-grid">
          ${this.renderAxisCard("protan", p.axes.protan, p.severities.protan)}
          ${this.renderAxisCard("deutan", p.axes.deutan, p.severities.deutan)}
          ${this.renderAxisCard("tritan", p.axes.tritan, p.severities.tritan)}
        </div>

        <p class="meta-note">
          ${p.totalTrials > 0
            ? `Completed in ${p.totalTrials} adaptive plates.`
            : "Loaded from preset / imported calibration profile."}
          ${p.failedPlates.length > 0
            ? ` Saved ${p.failedPlates.length} missed plate${p.failedPlates.length === 1 ? "" : "s"} so you can verify readability live in the next step.`
            : ""}
        </p>

        <div class="actions">
          <button
            type="button"
            class="primary"
            @click=${() => this.dispatchNav("preview")}
          >
            Preview &amp; Tune Shader →
          </button>
          <button type="button" @click=${() => this.dispatchNav("export")}>
            Jump to GLSL Export
          </button>
          <button type="button" @click=${() => this.dispatchNav("test")}>
            Retake Test
          </button>
        </div>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "profile-summary": ProfileSummary;
  }
}

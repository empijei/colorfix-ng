import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  SHADER_TARGETS,
  generateGlslShader,
  type ShaderTarget,
  type ShaderTuning,
} from "../lib/shader-generator.js";
import {
  parseVisionProfileJson,
  type VisionProfile,
} from "../lib/test-engine.js";

@customElement("shader-export")
export class ShaderExport extends LitElement {
  static styles = css`
    :host {
      display: block;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.5rem;
    }

    h2 {
      margin: 0 0 0.35rem;
      font-size: 1.35rem;
    }

    .lead {
      margin: 0 0 1.25rem;
      color: var(--text-muted);
      font-size: 0.94rem;
    }

    .target-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-bottom: 1rem;
    }

    button,
    .file-btn,
    .btn-link {
      font: inherit;
      font-size: 0.88rem;
      cursor: pointer;
      border-radius: var(--radius-sm);
      padding: 0.5rem 0.9rem;
      border: 1px solid var(--border-strong);
      background: var(--surface-elevated);
      color: var(--text);
      font-weight: 500;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
    }

    button:hover,
    .file-btn:hover,
    .btn-link:hover {
      background: var(--border);
    }

    button.active,
    button.primary {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
      font-weight: 600;
    }

    button.active:hover,
    button.primary:hover {
      opacity: 0.9;
      background: var(--accent);
    }

    .file-btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      overflow: hidden;
    }

    .file-btn input {
      position: absolute;
      inset: 0;
      opacity: 0;
      cursor: pointer;
    }

    .hint-box {
      padding: 0.85rem 1rem;
      border-radius: var(--radius-sm);
      background: var(--surface-elevated);
      border: 1px solid var(--border);
      margin-bottom: 1rem;
      font-size: 0.88rem;
    }

    .hint-box strong {
      display: block;
      margin-bottom: 0.2rem;
    }

    .hint-box span {
      color: var(--text-muted);
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 0.65rem;
    }

    .filename {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
        monospace;
      font-size: 0.84rem;
      color: var(--text-muted);
    }

    .btn-group {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    pre {
      margin: 0;
      padding: 1rem 1.15rem;
      border-radius: var(--radius-sm);
      background: var(--bg);
      border: 1px solid var(--border);
      overflow: auto;
      max-height: 440px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
        monospace;
      font-size: 0.8rem;
      line-height: 1.5;
      tab-size: 4;
    }

    .profile-section {
      margin-top: 1.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
    }

    .profile-section p {
      margin: 0;
      font-size: 0.88rem;
      color: var(--text-muted);
    }

    .extension-section {
      margin-top: 1.5rem;
      padding: 1.15rem 1.25rem;
      border-radius: var(--radius-sm);
      background: var(--surface-elevated);
      border: 1px solid var(--border);
    }

    .extension-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
    }

    .extension-header h3 {
      margin: 0 0 0.2rem;
      font-size: 1rem;
    }

    .extension-header p {
      margin: 0;
      font-size: 0.86rem;
      color: var(--text-muted);
    }

    .extension-steps {
      margin: 0.75rem 0 0;
      font-size: 0.84rem;
      color: var(--text-muted);
    }

    .extension-steps summary {
      cursor: pointer;
      color: var(--text);
      font-weight: 500;
    }

    .extension-steps ol {
      margin: 0.5rem 0 0;
      padding-left: 1.25rem;
    }

    .extension-steps li {
      margin: 0.2rem 0;
    }

    .extension-steps code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
        monospace;
      font-size: 0.82rem;
      color: var(--text);
    }

    .status-msg {
      margin-top: 0.75rem;
      font-size: 0.86rem;
      color: var(--text-muted);
    }
  `;

  @property({ attribute: false })
  profile?: VisionProfile;

  @property({ attribute: false })
  tuning: ShaderTuning = { strength: 1, daltonizeMix: 0.4, gamutSoftness: 0.65 };

  @property({ type: String })
  target: ShaderTarget = "generic";

  @state() private copied = false;
  @state() private importStatus = "";

  private selectTarget(target: ShaderTarget): void {
    this.copied = false;
    this.dispatchEvent(
      new CustomEvent("target-change", {
        detail: { target },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private getCurrentShader(): string {
    if (!this.profile) return "";
    return generateGlslShader({
      severities: this.profile.severities,
      tuning: this.tuning,
      target: this.target,
      classificationLabel: this.profile.classification,
    });
  }

  private getTargetMeta() {
    return (
      SHADER_TARGETS.find((t) => t.id === this.target) ?? SHADER_TARGETS[0]
    );
  }

  private async copyShader(): Promise<void> {
    const code = this.getCurrentShader();
    try {
      await navigator.clipboard.writeText(code);
      this.copied = true;
      setTimeout(() => {
        this.copied = false;
      }, 2000);
    } catch {
      this.importStatus = "Clipboard access unavailable; use Download .glsl instead.";
    }
  }

  private downloadText(filename: string, content: string, mime = "text/plain"): void {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  private downloadShader(): void {
    const meta = this.getTargetMeta();
    this.downloadText(meta.filename, this.getCurrentShader(), "text/plain");
  }

  private downloadProfileJson(): void {
    if (!this.profile) return;
    const payload = JSON.stringify(
      { ...this.profile, tuning: this.tuning },
      null,
      2,
    );
    this.downloadText(
      `colorfix-profile-${this.profile.classification}.json`,
      payload,
      "application/json",
    );
  }

  private async importProfileJson(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const profile = parseVisionProfileJson(text);
      this.importStatus = `Loaded ${profile.classification} profile.`;
      this.dispatchEvent(
        new CustomEvent("profile-import", {
          detail: { profile },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (err) {
      this.importStatus =
        err instanceof Error ? err.message : "Failed to parse profile JSON.";
    }
  }

  protected render() {
    if (!this.profile) return nothing;
    const meta = this.getTargetMeta();
    const code = this.getCurrentShader();

    return html`
      <section class="card">
        <h2>Export Personalized GLSL Shader</h2>
        <p class="lead">
          Your calibrated constants and Machado simulation matrix are baked
          directly into a self-contained linear-light shader. Choose a target
          runtime below.
        </p>

        <div class="target-row" role="tablist" aria-label="Shader export targets">
          ${SHADER_TARGETS.map(
            (t) => html`
              <button
                type="button"
                role="tab"
                aria-selected=${t.id === this.target ? "true" : "false"}
                class=${t.id === this.target ? "active" : ""}
                @click=${() => this.selectTarget(t.id)}
              >
                ${t.label}
              </button>
            `,
          )}
        </div>

        <div class="hint-box">
          <strong>${meta.summary}</strong>
          <span>${meta.usageHint}</span>
        </div>

        <div class="toolbar">
          <span class="filename">${meta.filename}</span>
          <div class="btn-group">
            <button type="button" @click=${() => this.copyShader()}>
              ${this.copied ? "Copied!" : "Copy GLSL"}
            </button>
            <button
              type="button"
              class="primary"
              @click=${() => this.downloadShader()}
            >
              Download .glsl
            </button>
          </div>
        </div>

        <pre><code>${code}</code></pre>

        <div class="extension-section">
          <div class="extension-header">
            <div>
              <h3>Apply to All Websites (Chrome Extension)</h3>
              <p>
                Install the companion Chromium extension to run your calibrated
                shader across every page in real time.
              </p>
            </div>
            <a
              class="btn-link"
              href="./colorfix-ng-extension.zip"
              download="colorfix-ng-extension.zip"
            >
              Download Extension (.zip)
            </a>
          </div>
          <details class="extension-steps">
            <summary>How to install</summary>
            <ol>
              <li>Unzip <code>colorfix-ng-extension.zip</code>.</li>
              <li>
                Open <code>chrome://extensions</code>, turn on
                <strong>Developer mode</strong> (top right), and click
                <strong>Load unpacked</strong>.
              </li>
              <li>
                Select the unzipped folder, then open the extension popup and
                click <strong>Sync from colorfix-ng Tab</strong>.
              </li>
            </ol>
          </details>
        </div>

        <div class="profile-section">
          <p>
            Save your calibration profile to re-tune or export for another
            target later without retaking the test.
          </p>
          <div class="btn-group">
            <button type="button" @click=${() => this.downloadProfileJson()}>
              Export Profile JSON
            </button>
            <label class="file-btn">
              Import Profile JSON
              <input
                type="file"
                accept=".json,application/json"
                @change=${this.importProfileJson}
              />
            </label>
          </div>
        </div>

        ${this.importStatus
          ? html`<div class="status-msg">${this.importStatus}</div>`
          : nothing}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "shader-export": ShaderExport;
  }
}

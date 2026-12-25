import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';

@customElement('dummy-component')
export class DummyComponent extends LitElement {
  @property({ type: String })
  heading = 'Dummy Component';

  @state()
  private count = 0;

  static styles = css`
    :host {
      display: block;
    }

    .card {
      padding: 1.5rem;
      border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
      border-radius: 12px;
    }

    h2 {
      margin: 0 0 0.5rem;
      font-size: 1.25rem;
    }

    p {
      margin: 0 0 1rem;
    }

    button {
      padding: 0.5rem 1rem;
      font: inherit;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, currentColor 30%, transparent);
      background: transparent;
      color: inherit;
      cursor: pointer;
    }

    button:hover {
      background: color-mix(in srgb, currentColor 10%, transparent);
    }
  `;

  private _increment() {
    this.count += 1;
  }

  render() {
    return html`
      <section class="card">
        <h2>${this.heading}</h2>
        <p>Edit <code>src/components/dummy-component.ts</code> to get started.</p>
        <button type="button" @click=${this._increment}>
          Clicked ${this.count} ${this.count === 1 ? 'time' : 'times'}
        </button>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'dummy-component': DummyComponent;
  }
}

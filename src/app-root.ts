import { LitElement, css, html } from "lit";
import { customElement } from "lit/decorators.js";
import "./components/dummy-component.js";
import "./components/ishihara-plate.js";

@customElement("app-root")
export class AppRoot extends LitElement {
  static styles = css`
    :host {
      display: block;
      max-width: 960px;
      margin: 0 auto;
      padding: 2rem 1.5rem;
    }

    header {
      margin-bottom: 2rem;
    }

    h1 {
      margin: 0 0 0.25rem;
      font-size: 2rem;
    }

    p {
      margin: 0;
      opacity: 0.75;
    }
  `;

  render() {
    return html`
      <header>
        <h1>colorfix-ng</h1>
        <p>Color-vision booster for partially colorblind people.</p>
      </header>
      <main>
        <dummy-component heading="Dummy Component"></dummy-component>
        <ishihara-plate
          number="74"
          foreground-color="#d95b43"
          background-color="#76a868"
        ></ishihara-plate>
      </main>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "app-root": AppRoot;
  }
}

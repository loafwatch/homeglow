/* Homeglow dashboard card: the Homeglow app inside a Lovelace dashboard.
 *
 * Homeglow loads this file on every dashboard, so there's no resource to add.
 * Best used as the only card of a "panel" view, e.g. a phone dashboard page:
 *
 *   type: custom:homeglow-card
 *
 * It reuses the panel itself (homeglow-panel.js) in its "embedded" look, with
 * no header of its own, and room left at the bottom for a fixed bottom bar.
 */

// Load the panel module from the same folder and with the same ?v= as this file,
// so a new release always brings a matching panel.
const here = new URL(import.meta.url);
const panelReady = import(new URL(`homeglow-panel.js${here.search}`, here).href);

class HomeglowCard extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
  }

  set hass(hass) {
    this._hass = hass;
    if (this._panel) this._panel.hass = hass;
    else if (!this._loading) this._load();
  }

  async _load() {
    this._loading = true;
    try {
      await panelReady;
    } catch (err) {
      this.textContent = `Homeglow couldn't load: ${err.message || err}`;
      return;
    }
    const panel = document.createElement("homeglow-panel");
    panel.setAttribute("embedded", "");
    panel.setAttribute("card", "");
    panel.narrow = window.matchMedia("(max-width: 870px)").matches;
    this.appendChild(panel);
    panel.hass = this._hass;
    this._panel = panel;
  }

  connectedCallback() {
    this.style.display = "block";
  }

  getCardSize() {
    return 12;
  }

  getGridOptions() {
    return { columns: "full", rows: "auto" };
  }

  static getStubConfig() {
    return {};
  }
}

if (!customElements.get("homeglow-card")) customElements.define("homeglow-card", HomeglowCard);

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "homeglow-card")) {
  window.customCards.push({
    type: "homeglow-card",
    name: "Homeglow",
    description: "The Homeglow chores app on a dashboard. Best on its own in a panel view.",
    preview: false,
    documentationURL: "https://github.com/loafwatch/homeglow",
  });
}

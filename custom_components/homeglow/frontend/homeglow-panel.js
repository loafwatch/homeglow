/* Homeglow panel for Home Assistant. Plain web component, no build step. */

// Keep in step with const.py VERSION (a test checks this).
const VERSION = "0.18.0";
const EFFORT = ["Breeze", "Easy", "Steady", "Graft", "Beast"];
const MINUTES = [5, 10, 15, 20, 30, 45, 60];
const REPEATS = [
  [7, "1 week"], [14, "2 weeks"], [30, "1 month"], [90, "3 months"], [180, "6 months"], [365, "12 months"],
];
const PERIODS = [["week", "This week"], ["month", "This month"], ["all", "All time"]];
const ICON_HINTS = [
  [/hoover|vacuum/i, "mdi:vacuum"], [/mop/i, "mdi:broom"], [/sweep/i, "mdi:broom"],
  [/dust/i, "mdi:feather"], [/toilet|loo/i, "mdi:toilet"], [/shower/i, "mdi:shower-head"],
  [/bath/i, "mdi:bathtub"], [/sink|tap/i, "mdi:faucet"], [/bed|sheet/i, "mdi:bed"],
  [/bin|rubbish|trash|recycl/i, "mdi:trash-can"], [/hob|oven|cooker/i, "mdi:stove"],
  [/fridge|freezer/i, "mdi:fridge"], [/dish|wash.?up/i, "mdi:silverware-clean"],
  [/laundry|washing|clothes/i, "mdi:washing-machine"], [/iron/i, "mdi:iron"],
  [/window|glass|mirror/i, "mdi:window-closed-variant"], [/plant|water/i, "mdi:flower"],
  [/toy/i, "mdi:teddy-bear"], [/desk/i, "mdi:desk"], [/skirting|wipe|spray/i, "mdi:spray-bottle"],
  [/tidy|declutter/i, "mdi:basket"], [/car/i, "mdi:car-wash"], [/garden|lawn|mow/i, "mdi:mower"],
];
const STATUS_TEXT = { new: "Never done", fresh: "Fresh", due: "Due", overdue: "Overdue" };
const CHEERS = ["Nice one", "Sparkling", "Legend", "Glowing", "Smashed it", "Top work"];
const PARTY_LINES = [
  "The whole house is glowing", "Sparkly clean, every last one", "Absolute legends",
  "The house says thank you", "Shining like a star", "Glow up complete",
];
const PARTY_MS = 5200;
const WIPE_CARD_MS = 520; // sponge time per chore card
const WIPE_HOP_MS = 160; // sponge hop to the next card

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const ago = (days) => {
  if (days == null) return "Never done";
  if (days < 1 / 24) return "Just now";
  if (days < 1) return `${Math.round(days * 24)}h ago`;
  if (days < 2) return "Yesterday";
  if (days < 14) return `${Math.round(days)} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
};
const agoTs = (iso) => ago((Date.now() - new Date(iso).getTime()) / 86400000);
const repeatLabel = (d) => (REPEATS.find(([n]) => n === d) || [0, `Every ${d} days`])[1];
const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + "m" : ""}`.trim() : `${m} min`);
const pointsFor = (m, e) => Math.max(1, Math.round((m * (e + 1)) / 10));
const guessIcon = (name) => (ICON_HINTS.find(([re]) => re.test(name)) || [0, "mdi:shimmer"])[1];
const initials = (n) => n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

class HomeglowPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._tab = "today";
    this._period = "week";
    this._data = null;
    this._stats = null;
    this._insights = null;
    this._sheet = null; // {kind: "done"|"edit"|"rooms", ...}
    this._toast = null;
    this._arrived = new Set();
    this._confirm = null;
    this._select = new Set(); // chores ticked on Today or the Chores tab, waiting for "Mark done"
    this._query = ""; // Chores tab search text
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (this._menu) this._menu.hass = hass;
    if (first) this._init();
  }
  get hass() { return this._hass; }

  set narrow(v) {
    this._narrow = v;
    if (this._menu) this._menu.narrow = v;
  }

  disconnectedCallback() {
    this._endParty?.();
    this._endWipe?.();
    if (this._unsub) { this._unsub.then((u) => u()).catch(() => {}); this._unsub = null; }
    if (this._onReady) { this._hass?.connection?.removeEventListener("ready", this._onReady); this._onReady = null; }
  }

  connectedCallback() {
    // Coming back to the page (e.g. another tab on a wall tablet): catch up on
    // anything that changed while we weren't listening.
    if (this._hass && !this._unsub && this._shell) { this._subscribe(); this._refresh(); }
  }

  async _init() {
    this._buildShell();
    this._subscribe();
    await this._refresh();
  }

  _subscribe() {
    this._unsub = this._hass.connection.subscribeMessage(() => this._refresh(), { type: "homeglow/subscribe" });
    // After Home Assistant restarts (e.g. to install an update) the connection
    // comes back by itself; fetch again so the board and version are current.
    if (!this._onReady && this._hass.connection.addEventListener) {
      this._onReady = () => this._refresh();
      this._hass.connection.addEventListener("ready", this._onReady);
    }
  }

  _checkVersion(server) {
    // A long-running screen keeps the old panel code after an update. Reload
    // once so it picks up the new version (the module URL carries ?v=).
    if (!server || server === VERSION) return;
    const key = "homeglow-reloaded-for";
    try {
      if (sessionStorage.getItem(key) === server) return;
      sessionStorage.setItem(key, server);
    } catch (e) { return; }
    location.reload();
  }

  async _refresh() {
    let pending = null;
    try {
      const before = new Set((this._data?.board || []).map((c) => c.id));
      const wasDone = this._data ? !!this._data.round_done : null;
      const wasGlow = this._data ? this._data.glow?.overall ?? 0 : null;
      this._data = await this._hass.callWS({ type: "homeglow/board" });
      // React the moment something changes (on every open screen), not when a
      // page simply loads onto a finished round or a house that's already 100%.
      const roundJustDone = wasDone === false && this._data.round_done;
      const glowJustFull = wasGlow !== null && wasGlow < 100 && (this._data.glow?.overall ?? 0) >= 100;
      if (roundJustDone && this._tab === "today" && this._shell && !this._wiping) {
        // Draw the finished cards first (all ticked), then the sponge wipes them away.
        this._showDone = true;
        this._preWipe = true;
        pending = () => this._wipe(glowJustFull ? () => this._celebrate() : null);
      } else if (roundJustDone) this._showDone = false;
      if (glowJustFull && !pending) this._celebrate();
      this._checkVersion(this._data.version);
      if (before.size) {
        for (const c of this._data.board) if (!before.has(c.id)) this._arrived.add(c.id);
      }
      if (this._tab === "stats") this._stats = await this._hass.callWS({ type: "homeglow/stats", period: this._period });
      if (this._tab === "insights") this._insights = await this._hass.callWS({ type: "homeglow/insights" });
      this._error = null;
    } catch (err) {
      this._error = err.message || String(err);
    }
    this._render();
    if (pending) pending();
    setTimeout(() => this._arrived.clear(), 1200);
  }

  async _ws(msg) {
    try {
      return await this._hass.callWS(msg);
    } catch (err) {
      this._showToast(`Couldn't save: ${err.message || err}`);
      throw err;
    }
  }

  // ------------------------------------------------------------ people

  get _people() {
    const hidden = new Set(this._data?.settings?.hidden_people || []);
    return this._allPeople.filter((p) => !hidden.has(p.id));
  }

  /** Every HA person, including ones hidden from Homeglow (for the settings sheet). */
  get _allPeople() {
    const people = Object.values(this._hass.states)
      .filter((s) => s.entity_id.startsWith("person."))
      .map((s) => ({
        id: s.entity_id,
        name: s.attributes.friendly_name || s.entity_id.slice(7),
        picture: s.attributes.entity_picture,
        user_id: s.attributes.user_id,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!people.length && this._hass.user) {
      people.push({ id: `user.${this._hass.user.id}`, name: this._hass.user.name, user_id: this._hass.user.id });
    }
    return people;
  }

  get _me() {
    return this._people.find((p) => p.user_id && p.user_id === this._hass.user?.id);
  }

  _avatar(p, size = 44) {
    const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px`;
    return p.picture
      ? `<img class="avatar" style="${style}" src="${esc(p.picture)}" alt="">`
      : `<span class="avatar" style="${style}">${esc(initials(p.name || "?"))}</span>`;
  }

  _personById(id, fallbackName) {
    return this._people.find((p) => p.id === id) || { id, name: fallbackName || id };
  }

  // ------------------------------------------------------------ shell

  _buildShell() {
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <div class="toolbar">
        <div id="menu"></div>
        <div class="title"><ha-icon icon="mdi:shimmer"></ha-icon> Homeglow</div>
        <div id="pill"></div>
      </div>
      <nav class="tabs">
        <button data-tab="today">Today</button>
        <button data-tab="stats">Leaderboard</button>
        <button data-tab="insights">Insights</button>
        <button data-tab="chores">Chores</button>
      </nav>
      <main id="main"></main>
      <div id="sheet"></div>
      <div id="toast"></div>
      <div id="party"></div>`;
    const menu = document.createElement("ha-menu-button");
    menu.hass = this._hass;
    menu.narrow = this._narrow;
    this.shadowRoot.getElementById("menu").appendChild(menu);
    this._menu = menu;
    this._shell = true;
    this.shadowRoot.addEventListener("click", (e) => this._onClick(e));
    this.shadowRoot.addEventListener("input", (e) => this._onInput(e));
    // Enter in the search box just tucks the phone keyboard away; the list is already filtered.
    this.shadowRoot.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.dataset?.search !== undefined) { e.target.blur(); return; }
      // Cards, rows and ticks are divs/spans so a tick can sit inside a card: give them button keys.
      const role = e.target.getAttribute?.("role");
      if ((e.key === "Enter" || e.key === " ") && (role === "button" || role === "checkbox") && e.target.dataset?.action) {
        e.preventDefault();
        e.target.click();
      }
    });
  }

  _render() {
    if (!this._shell) return;
    const root = this.shadowRoot;
    root.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === this._tab));
    const glow = this._data?.glow?.overall ?? 0;
    root.getElementById("pill").innerHTML = this._data
      ? `<div class="pill" title="House glow"><ha-icon icon="mdi:white-balance-sunny"></ha-icon>${glow}%</div>` : "";
    const main = root.getElementById("main");
    const typing = root.activeElement?.dataset?.search !== undefined ? root.activeElement.selectionStart : null;
    if (this._error) main.innerHTML = `<div class="empty">Homeglow couldn't load: ${esc(this._error)}</div>`;
    else if (!this._data) main.innerHTML = `<div class="empty">Loading…</div>`;
    else if (this._tab === "today" && this._wiping) { /* the sponge is mid-wipe: leave the cards be */ }
    else if (this._tab === "today") main.innerHTML = this._renderToday();
    else if (this._tab === "stats") main.innerHTML = this._renderStats();
    else if (this._tab === "insights") main.innerHTML = this._renderInsights();
    else main.innerHTML = this._renderChores();
    if (typing !== null) {
      // A background refresh redrew the list while someone was typing a search: keep the keyboard up.
      const box = root.querySelector("[data-search]");
      if (box) { box.focus(); box.setSelectionRange(typing, typing); }
    }
    this._renderSheet();
    this._renderToast();
  }

  // ------------------------------------------------------------ today

  _glowCard() {
    const g = this._data.glow;
    const word = g.overall >= 80 ? "Glowing" : g.overall >= 50 ? "Warming up" : g.overall >= 20 ? "Flickering" : "Needs some love";
    return `
      <div class="card glow">
        <div class="glow-head"><span>House glow</span><b>${g.overall}%</b></div>
        <div class="bar"><span style="width:${g.overall}%"></span></div>
        <div class="muted">${word} · ${this._data.chores.filter((c) => !c.archived && !c.adhoc).length} chores across ${g.rooms.length} rooms</div>
      </div>`;
  }

  _clearedCard(c) {
    const done = c.cleared.how === "done";
    const who = done ? (c.cleared.people || []).map((p) => this._personById(p.id, p.name).name.split(" ")[0]).join(" & ") : "";
    return `
      <div role="button" tabindex="0" class="card chore cleared" data-action="opencleared" data-id="${c.id}">
        <span class="ico tick"><ha-icon icon="${done ? "mdi:check-bold" : "mdi:thumb-up-outline"}"></ha-icon></span>
        <span class="body">
          <span class="name">${esc(c.name)}</span>
          <span class="room">${esc(c.room)}</span>
        </span>
        <span class="status">${done ? `Done${who ? ` by ${esc(who)}` : ""}` : "Not required"}</span>
      </div>`;
  }

  _choreCard(c) {
    if (c.cleared) return this._clearedCard(c);
    const dots = [1, 2, 3, 4, 5].map((i) => `<i class="${i <= c.effort ? "on" : ""}"></i>`).join("");
    const on = this._select.has(c.id);
    const last = c.last_done ? `${c.status === "fresh" ? "" : `${STATUS_TEXT[c.status]} · `}${this._lastDone(c)}` : STATUS_TEXT.new;
    return `
      <div role="button" tabindex="0" class="card chore ${c.status} ${on ? "picked" : ""} ${this._arrived.has(c.id) ? "arrive" : ""}" data-action="open" data-id="${c.id}">
        <button class="edit-btn" data-action="edit" data-id="${c.id}" title="Edit chore"><ha-icon icon="mdi:pencil-outline"></ha-icon></button>
        ${this._tick(c, "tick-btn")}
        <span class="ico ${c.status}"><ha-icon icon="${esc(c.icon || guessIcon(c.name))}"></ha-icon></span>
        <span class="body">
          <span class="name">${esc(c.name)}</span>
          <span class="room">${esc(c.room)}</span>
          <span class="meta">
            <span><ha-icon icon="mdi:timer-outline"></ha-icon>${mins(c.minutes)}</span>
            <span class="dots" title="${EFFORT[c.effort - 1]}">${dots}</span>
            <span class="pts">+${c.points}</span>
          </span>
        </span>
        <span class="status ${c.status}">${last}</span>
      </div>`;
  }

  // "Last done 3 days ago by Sam", or without the name when nobody was logged against it.
  _lastDone(c) {
    if (!c.last_done) return "Never done";
    const when = ago(c.days_since);
    const who = (c.last_by || []).map((p) => this._personById(p.id, p.name).name.split(" ")[0]).join(" & ");
    return `Last done ${when.charAt(0).toLowerCase()}${when.slice(1)}${who ? ` by ${esc(who)}` : ""}`;
  }

  // The always-on tick: tap to add a chore to the "Mark done" pile, tap the card itself to log it on its own.
  _tick(c, cls = "") {
    const on = this._select.has(c.id);
    return `<span class="check ${cls} ${on ? "on" : ""}" role="checkbox" tabindex="0" aria-checked="${on}" aria-label="Tick ${esc(c.name)}"
      data-action="pick" data-id="${c.id}"><ha-icon icon="mdi:check-bold"></ha-icon></span>`;
  }

  // Shown on Today and Chores once anything is ticked.
  _selectBar() {
    const picked = this._picked();
    if (!picked.length) return "";
    const pts = picked.reduce((n, c) => n + this._ptsFor(c), 0);
    return `
      <div class="select-bar">
        <button class="btn" data-action="selectcancel">Clear</button>
        <span class="select-count"><b>${picked.length} ticked</b><span class="muted">+${pts} pts</span></span>
        <button class="btn primary" data-action="bulkopen"><ha-icon icon="mdi:check-bold"></ha-icon> Mark done</button>
      </div>`;
  }

  _renderToday() {
    const board = this._data.board;
    if (!board.length && !(this._data.anytime || []).length) {
      return `${this._glowCard()}<div class="empty">No chores yet.<br><button class="btn primary" data-action="add">Add your first chore</button></div>`;
    }
    const left = board.filter((c) => !c.cleared).length;
    const cleared = board.length - left;
    const title = this._data.round_done && !this._preWipe
      ? `All done <span class="muted">· ${board.length} of ${board.length} cleared</span>`
      : `Pick one, any one <span class="muted">· ${cleared ? `${cleared} of ${board.length} done · ` : ""}next lot once all are cleared</span>`;
    // While the sponge is about to wipe, keep the cards where they were (no finish card above them).
    const finish = this._data.round_done && !this._preWipe ? `
      <div class="card round-done">
        <div class="sheet-title">Squeaky clean ✨</div>
        <div class="muted">Every chore on the list is cleared. Ready for the next lot?</div>
        <button class="btn primary big" data-action="refreshlist"><ha-icon icon="mdi:refresh"></ha-icon> Refresh list</button>
        <button class="linkish" data-action="showdone">${this._showDone ? "Hide what got done" : `See what got done · ${board.length}`}</button>
      </div>` : "";
    // Once a round is finished the sponge has wiped the cards away; they can be peeked at.
    const cards = !this._data.round_done || this._showDone
      ? `<div class="grid">${board.map((c) => this._choreCard(c)).join("")}</div>` : "";
    return `${this._glowCard()}
      <div class="section-title">${title}</div>
      ${finish}
      ${cards}
      ${this._anytime()}
      ${this._selectBar()}`;
  }

  _anytime() {
    const list = this._data.anytime || [];
    if (!list.length) return "";
    return `
      <div class="section-title">Anytime chores <span class="muted">· everyday jobs, log them for points</span></div>
      <div class="anytime-grid">${list.map((c) => `
        <div role="button" tabindex="0" class="card mini ${this._select.has(c.id) ? "picked" : ""}" data-action="open" data-id="${c.id}">
          <span class="ico small anytime"><ha-icon icon="${esc(c.icon || guessIcon(c.name))}"></ha-icon></span>
          <span class="body"><span class="name">${esc(c.name)}</span><span class="muted">${this._lastDone(c)} · +${c.points}</span></span>
          ${this._tick(c)}
        </div>`).join("")}</div>`;
  }

  // ------------------------------------------------------------ stats

  _renderStats() {
    const s = this._stats;
    const seg = `<div class="seg">${PERIODS.map(([k, l]) => `<button data-action="period" data-period="${k}" class="${k === this._period ? "active" : ""}">${l}</button>`).join("")}</div>`;
    if (!s) return `${seg}<div class="empty">Loading…</div>`;
    const medals = ["🥇", "🥈", "🥉"];
    const rows = s.leaderboard.length
      ? s.leaderboard.map((r, i) => {
          const p = this._personById(r.id, r.name);
          return `<div class="card lb ${i === 0 ? "lead" : ""}">
            <span class="rank">${medals[i] || i + 1}</span>
            ${this._avatar(p, 48)}
            <span class="body">
              <span class="name">${esc(p.name)}</span>
              <span class="muted">${r.chores} chore${r.chores === 1 ? "" : "s"} · ${mins(r.minutes)}${r.streak > 1 ? ` · ${r.streak} day streak 🔥` : ""}${r.top_room ? ` · loves the ${esc(r.top_room)}` : ""}</span>
            </span>
            <span class="score">${r.points}<small>pts</small></span>
          </div>`;
        }).join("")
      : `<div class="empty small">Nobody's on the board yet. First chore wins bragging rights.</div>`;
    const rooms = s.glow.rooms.map((r) => `
      <div class="roomrow"><span>${esc(r.room)}</span><div class="bar small"><span style="width:${r.percent}%"></span></div><b>${r.percent}%</b></div>`).join("");
    const recent = s.recent.length
      ? s.recent.slice(0, 8).map((e) => `
        <div class="recent">
          <span class="body"><b>${esc(e.people.map((p) => this._personById(p.id, p.name).name).join(" & "))}</b> ${esc(e.chore_name)} <span class="muted">· ${esc(e.room)} · ${agoTs(e.ts)}</span></span>
          <span class="pts">+${e.points}</span>
          <button class="icon-btn ${this._confirm === "undo:" + e.id ? "danger" : ""}" data-action="undo" data-id="${e.id}" title="Undo">
            ${this._confirm === "undo:" + e.id ? "Sure?" : `<ha-icon icon="mdi:undo"></ha-icon>`}</button>
        </div>`).join("")
      : `<div class="muted">Nothing yet.</div>`;
    return `${seg}
      <div class="totals">
        <div class="card stat"><b>${s.totals.chores}</b><span>chores done</span></div>
        <div class="card stat"><b>${s.totals.points}</b><span>points</span></div>
        <div class="card stat"><b>${mins(s.totals.minutes)}</b><span>of cleaning</span></div>
      </div>
      <div class="section-title">Leaderboard</div>${rows}
      <div class="two">
        <div class="card"><div class="section-title flat">Room glow</div>${rooms || '<div class="muted">No chores yet.</div>'}</div>
        <div class="card"><div class="section-title flat">Recently done</div>${recent}</div>
      </div>`;
  }


  // ------------------------------------------------------------ insights

  _renderInsights() {
    const s = this._insights;
    if (!s) return `<div class="empty">Loading…</div>`;
    if (!s.need.board_chores) return `<div class="empty">Add some chores and this page works out how much the house needs each day.</div>`;
    const n1 = (v) => (v == null ? "–" : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
    const minsD = (m) => mins(Math.round(m));
    const need = s.need.chores, target = s.target, pace = s.pace.chores;
    const tierNoun = (d) => ({ 7: "weekly", 14: "fortnightly", 30: "monthly", 90: "3-monthly", 180: "6-monthly", 365: "yearly" }[d] || `every-${n1(d)}-day`);
    const everyLabel = (d) => ({ 7: "Weekly", 14: "Every 2 weeks", 30: "Monthly", 90: "Every 3 months", 180: "Every 6 months", 365: "Yearly" }[d] || `Every ${n1(d)} days`);
    const span = (d) => (d < 14 ? `${Math.round(d)} days` : d < 60 ? `${Math.round(d / 7)} weeks` : `${Math.round(d / 30)} months`);
    const late = (d) => (d < 1.5 ? "a day" : d < 14 ? `${Math.round(d)} days` : d < 60 ? `${Math.round(d / 7)} weeks` : `${Math.round(d / 30)} months`);

    // Verdict: does the target (and the actual pace) cover what the list needs?
    const fits = target >= need - 0.05;
    let verdict;
    if (fits) {
      verdict = `${target} a day covers it${target - need >= 0.1 ? ` with ${n1(target - need)} to spare` : ""}.`;
      if (s.backlog.chores) verdict += s.backlog.days_at_target
        ? ` The ${s.backlog.chores} chores already due would be caught up in about ${span(s.backlog.days_at_target)}.`
        : "";
    } else {
      verdict = `${target} a day is ${Math.round((target / need) * 100)}% of what the list needs, so a weekly chore really comes round every ${Math.round(7 * s.stretch_at_target)} days.`;
    }
    const paceLine = pace == null ? "Tick a few chores off and your pace shows here."
      : `Lately (${s.pace.days} day${s.pace.days === 1 ? "" : "s"}) the house has done ${n1(pace)} a day${pace >= need - 0.05 ? ", enough to keep on top 🎉" : s.stretch_at_pace ? `: everything slips to about ${n1(s.stretch_at_pace)}× its repeat time` : ""}.`;

    // Needed vs target vs pace, one scale.
    const top = Math.max(need, target, pace || 0) * 1.1 || 1;
    const meter = (label, v, cls, sub) => `
      <div class="meter"><span class="ml">${label}</span>
        <div class="bar small"><span class="${cls}" style="width:${v == null ? 0 : (100 * v) / top}%"></span></div>
        <b>${n1(v)}</b><span class="muted ms">${sub}</span></div>`;

    // Last 14 days, chores per day, with the "needed" line.
    const daily = s.pace.daily;
    const dTop = Math.max(need, target, ...daily.map((d) => d.chores)) * 1.15 || 1;
    const wd = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
    const cols = daily.map((d) => {
      const date = new Date(d.date + "T12:00:00");
      const tip = `${date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}: ${d.chores} chore${d.chores === 1 ? "" : "s"}, ${mins(d.minutes)}${d.anytime ? ` (+${d.anytime} anytime)` : ""}`;
      return `<div class="col" title="${esc(tip)}"><div class="colbar ${d.chores >= need ? "ok" : ""}" style="height:${(100 * d.chores) / dTop}%">${d.chores ? `<i>${d.chores}</i>` : ""}</div><span>${wd[date.getDay()]}</span></div>`;
    }).join("");
    const chart = `
      <div class="daychart" role="img" aria-label="Chores done each day for the last ${daily.length} days">
        <div class="ref need" style="bottom:${(100 * need) / dTop}%"><span>needed ${n1(need)}</span></div>
        ${fits && Math.abs(target - need) < 0.3 ? "" : `<div class="ref target" style="bottom:${(100 * target) / dTop}%"><span>target ${target}</span></div>`}
        ${cols}
      </div>`;

    const totalPer = s.tiers.reduce((a, t) => a + t.per_day, 0) || 1;
    const tiers = s.tiers.map((t) => `
      <div class="lrow"><span><b>${everyLabel(t.days)}</b><span class="muted">${t.chores} chore${t.chores === 1 ? "" : "s"}</span></span>
        <div class="bar small"><span style="width:${(100 * t.per_day) / totalPer}%"></span></div>
        <span class="lv"><span><b>${n1(t.per_day)}</b>/day</span><span class="muted">${minsD(t.minutes_per_day)} · ${Math.round((100 * t.per_day) / totalPer)}%</span></span></div>`).join("");

    const plan = fits
      ? `<div class="muted">Your list fits in ${target} a day. Stretch less, or add chores, if you like.</div>`
      : s.plan.length ? `<ol class="plan">${s.plan.map((p) => `
          <li><b>${p.chores} ${tierNoun(p.from_days)} chore${p.chores === 1 ? "" : "s"}</b> → ${repeatLabel(p.to_days).replace(/^(\d)/, "every $1")}
            <span class="muted">saves ${n1(p.saves_per_day)} a day, leaving ${n1(p.per_day_after)}${p.per_day_after <= target + 0.05 ? " ✓" : ""}</span></li>`).join("")}</ol>
          <div class="muted small-note">Keep the ones that matter most (floors, the loo) as they are and stretch the time takers below instead. Tap a chore to change how often it repeats.</div>`
      : `<div class="muted">Everything already repeats as slowly as it can. Try fewer chores or a bigger daily target.</div>`;

    const contributors = s.contributors.map((c) => `
      <button class="row" data-action="edit" data-id="${c.id}">
        <span class="body"><span class="name">${esc(c.name)}</span>
          <span class="muted">${esc(c.room)} · ${repeatLabel(c.longevity_days)} · ${mins(c.minutes)}${c.next_days ? ` · ${repeatLabel(c.next_days).replace(/^(\d)/, "every $1")} saves ${minsD(c.minutes_per_day - c.minutes / c.next_days)} a day` : ""}</span></span>
        <span class="lv"><span><b>${minsD(c.minutes_per_day)}</b>/day</span></span>
      </button>`).join("");

    const roomTop = Math.max(...s.rooms.map((r) => r.per_day)) || 1;
    const rooms = s.rooms.map((r) => `
      <div class="lrow"><span><b>${esc(r.room)}</b><span class="muted">${r.chores} chores${r.behind ? ` · <span class="due-t">${r.behind} due</span>` : ""}</span></span>
        <div class="bar small"><span style="width:${(100 * r.per_day) / roomTop}%"></span></div>
        <span class="lv"><span><b>${n1(r.per_day)}</b>/day</span><span class="muted">${minsD(r.minutes_per_day)}</span></span></div>`).join("");

    const behind = s.behind.length ? s.behind.map((b) => `
      <button class="row" data-action="open" data-id="${b.id}">
        <span class="ico small overdue"><ha-icon icon="mdi:clock-alert-outline"></ha-icon></span>
        <span class="body"><span class="name">${esc(b.name)}</span>
          <span class="muted">${esc(b.room)} · ${repeatLabel(b.longevity_days)} · done ${ago(b.days_since).toLowerCase()}${b.snoozed ? " · marked not required" : ""}</span></span>
        <span class="status overdue">${late(b.days_late)} late</span>
      </button>`).join("") + (s.behind_total > s.behind.length ? `<div class="muted small-note">and ${s.behind_total - s.behind.length} more</div>` : "")
      : `<div class="muted">Nothing is badly overdue. Lovely.</div>`;

    return `
      <div class="card insight-hero ${fits ? "ok" : "short"}">
        <div class="hero-head">
          <div><div class="muted">To keep on top of ${s.need.board_chores} chores</div>
            <div class="big"><b>${n1(need)}</b> a day <span class="muted">· ${minsD(s.need.minutes)}</span></div></div>
          <div class="stepper" title="Daily target">
            <span class="muted">Daily target</span>
            <div><button class="icon-btn" data-action="target" data-step="-1" aria-label="Lower target"><ha-icon icon="mdi:minus"></ha-icon></button>
            <b>${target}</b>
            <button class="icon-btn" data-action="target" data-step="1" aria-label="Raise target"><ha-icon icon="mdi:plus"></ha-icon></button></div>
          </div>
        </div>
        ${meter("Needed", need, "need", minsD(s.need.minutes))}
        ${meter("Target", target, "target", "")}
        ${meter("Your pace", pace, pace != null && pace >= need - 0.05 ? "good" : "pace", pace == null ? "" : minsD(s.pace.minutes))}
        <div class="verdict"><ha-icon icon="${fits ? "mdi:check-circle" : "mdi:alert-circle"}"></ha-icon><span>${verdict} ${paceLine}</span></div>
        ${s.anytime.count ? `<div class="muted small-note">Plus about ${minsD(s.anytime.minutes)} a day of Anytime jobs (${s.anytime.count}), which never go on the list.</div>` : ""}
      </div>
      <div class="totals">
        <div class="card stat"><b>${s.backlog.chores}</b><span>due now${s.backlog.new ? ` (${s.backlog.new} never done)` : ""}</span></div>
        <div class="card stat"><b>${minsD(s.backlog.minutes)}</b><span>to catch up</span></div>
        <div class="card stat"><b>${s.behind_total}</b><span>badly overdue</span></div>
      </div>
      <div class="card"><div class="section-title flat">Last ${daily.length} days</div>${chart}</div>
      <div class="two">
        <div class="card"><div class="section-title flat">Where the load comes from</div>${tiers}</div>
        <div class="card"><div class="section-title flat">${fits ? "Daily target" : `Ways to get to ${target} a day`}</div>${plan}</div>
      </div>
      <div class="two">
        <div class="card"><div class="section-title flat">Biggest time takers <span class="muted">· tap to tune</span></div><div class="list">${contributors}</div></div>
        <div class="card"><div class="section-title flat">Falling behind <span class="muted">· tap to mark done</span></div><div class="list">${behind}</div></div>
      </div>
      <div class="card" style="margin-top:20px"><div class="section-title flat">By room</div>${rooms}</div>`;
  }

  // ------------------------------------------------------------ chores list

  _choreRow(c) {
    const on = !c.archived && this._select.has(c.id);
    return `
      <div role="button" tabindex="0" class="row ${c.archived ? "archived" : ""} ${on ? "picked" : ""}" data-action="edit" data-id="${c.id}">
        <span class="ico small ${c.adhoc ? "anytime" : c.status}"><ha-icon icon="${esc(c.icon || guessIcon(c.name))}"></ha-icon></span>
        <span class="body"><span class="name">${esc(c.name)}${c.review ? ' <span class="badge">Check me</span>' : ""}</span>
          <span class="muted">${c.adhoc ? "Anytime" : repeatLabel(c.longevity_days)} · ${mins(c.minutes)} · ${EFFORT[c.effort - 1]} · ${c.archived ? "Archived" : this._lastDone(c)}</span></span>
        <span class="dot ${c.archived || c.adhoc ? "" : c.status}"></span>
        ${c.archived ? "" : this._tick(c)}
      </div>`;
  }

  // Every word typed must appear in the chore's name, room or notes ("hoover living" finds the living room hoovering).
  _matches(c) {
    const words = this._query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = `${c.name} ${c.room} ${c.notes || ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }

  _searchBox() {
    return `
      <div class="search">
        <ha-icon icon="mdi:magnify"></ha-icon>
        <input class="input" type="search" data-search value="${esc(this._query)}" placeholder="Search chores or rooms"
          aria-label="Search chores" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search">
        <button class="icon-btn clear" data-action="clearsearch" aria-label="Clear search" ${this._query ? "" : "hidden"}><ha-icon icon="mdi:close-circle"></ha-icon></button>
      </div>`;
  }

  // The part of the Chores tab that changes as you type, so it can be redrawn without the search box.
  _choreList() {
    const all = this._data.chores;
    const searching = !!this._query.trim();
    const active = all.filter((c) => !c.archived && (!this._reviewOnly || c.review) && this._matches(c));
    const archived = all.filter((c) => c.archived && this._matches(c));
    const byRoom = {};
    for (const c of active) (byRoom[c.room] ||= []).push(c);
    const sel = this._select.size ? this._select : null;
    const groups = this._data.rooms
      .filter((r) => byRoom[r])
      .map((r) => {
        const all = sel && byRoom[r].every((c) => sel.has(c.id));
        const roomBtn = sel ? `<button class="chip small ${all ? "on" : ""}" data-action="pickroom" data-room="${esc(r)}">${all ? "Clear" : searching ? "Tick these" : "Tick all"}</button>` : "";
        return `
        <div class="section-title ${sel ? "with-btn" : ""}"><span>${esc(r)} <span class="muted">· ${byRoom[r].length}</span></span>${roomBtn}</div>
        <div class="card list">${byRoom[r].map((c) => this._choreRow(c)).join("")}</div>`;
      }).join("");
    if (searching) {
      const n = active.length + archived.length;
      if (!n) return `<div class="empty">No chores match "${esc(this._query.trim())}".<br><button class="btn" data-action="clearsearch">Clear search</button></div>`;
      const found = `<div class="muted search-count">${n} match${n === 1 ? "" : "es"}</div>`;
      const arch = archived.length ? `
        <div class="section-title">Archived <span class="muted">· ${archived.length}</span></div>
        <div class="card list">${archived.map((c) => this._choreRow(c)).join("")}</div>` : "";
      return found + groups + arch;
    }
    const archivedHtml = archived.length ? `
      <details class="archived-box" ${this._showArchived ? "open" : ""}>
        <summary class="section-title" data-action="togglearchived">Archived <span class="muted">· ${archived.length} · kept out of the board and stats</span></summary>
        <div class="card list">${archived.map((c) => this._choreRow(c)).join("")}</div>
      </details>` : "";
    return (groups || '<div class="empty">No chores yet. Add one above.</div>') + archivedHtml;
  }

  _renderChores() {
    const all = this._data.chores;
    const toCheck = all.filter((c) => c.review && !c.archived);
    if (this._reviewOnly && !toCheck.length) this._reviewOnly = false;
    const list = `<div id="chorelist">${this._choreList()}</div>`;
    const banner = toCheck.length ? `
      <div class="card banner">
        <ha-icon icon="mdi:lightbulb-on-outline"></ha-icon>
        <span class="body"><b>${toCheck.length} chore${toCheck.length === 1 ? " has" : "s have"} guessed details.</b>
          <span class="muted">Tap one to check its time, effort and how often, then save. The badge goes once it's saved.</span></span>
        <button class="btn" data-action="reviewonly">${this._reviewOnly ? "Show all" : "Show these"}</button>
      </div>` : "";
    return `
      <div class="actions">
        <button class="btn primary big" data-action="add"><ha-icon icon="mdi:plus"></ha-icon> Add chore</button>
        <button class="btn" data-action="rooms"><ha-icon icon="mdi:cog-outline"></ha-icon> Settings</button>
      </div>
      ${banner}
      ${this._searchBox()}
      ${list}
      ${this._selectBar()}`;
  }

  _ptsFor(c) {
    return c.status === "overdue" ? c.points + Math.round(c.points * 0.5) : c.points;
  }

  _picked() {
    // Keep the order of the list (room, then name) so the summary reads naturally.
    // Chores already cleared on the board this round can't be ticked again.
    const cleared = new Set(this._data.board.filter((b) => b.cleared).map((b) => b.id));
    return this._data.chores.filter((c) => this._select.has(c.id) && !c.archived && !cleared.has(c.id));
  }

  _defaultWho() {
    if (this._me) return [this._me.id];
    return this._people.length === 1 ? [this._people[0].id] : [];
  }

  // ------------------------------------------------------------ sheets

  _renderSheet() {
    const el = this.shadowRoot.getElementById("sheet");
    const s = this._sheet;
    if (!s) { el.innerHTML = ""; el.dataset.key = ""; return; }
    let body = "";
    if (s.kind === "done") body = this._doneSheet(s);
    else if (s.kind === "cleared") body = this._clearedSheet(s);
    else if (s.kind === "bulkdone") body = this._bulkSheet(s);
    else if (s.kind === "edit") body = this._editSheet(s);
    else if (s.kind === "rooms") body = this._roomsSheet(s);
    const key = `${s.kind}:${s.id || ""}`;
    const existing = el.querySelector(".sheet");
    if (existing && el.dataset.key === key) {
      // Same sheet: swap the contents only, so it doesn't re-animate or lose scroll.
      const top = existing.scrollTop;
      existing.innerHTML = body;
      existing.scrollTop = top;
      return;
    }
    el.dataset.key = key;
    el.innerHTML = `<div class="scrim" data-action="close"></div><div class="sheet" role="dialog">${body}</div>`;
  }

  _doneSheet(s) {
    const c = this._data.chores.find((x) => x.id === s.id);
    if (!c) { this._sheet = null; return ""; }
    const people = this._people.map((p) => `
      <button class="person ${s.who.includes(p.id) ? "on" : ""}" data-action="who" data-id="${esc(p.id)}">
        ${this._avatar(p, 64)}<span>${esc(p.name)}</span>
      </button>`).join("");
    const pts = c.status === "overdue" ? c.points + Math.round(c.points * 0.5) : c.points;
    const share = s.who.length > 1 ? ` (${Math.round((pts / s.who.length) * 10) / 10} each)` : "";
    return `
      <div class="sheet-head">
        <span class="ico ${c.adhoc ? "anytime" : c.status}"><ha-icon icon="${esc(c.icon || guessIcon(c.name))}"></ha-icon></span>
        <div><div class="sheet-title">${esc(c.name)}</div><div class="muted">${esc(c.room)} · ${mins(c.minutes)} · ${EFFORT[c.effort - 1]} · ${ago(c.days_since)}</div></div>
      </div>
      ${c.notes ? `<div class="notes">${esc(c.notes)}</div>` : ""}
      <div class="label">Who did it? <span class="muted">Tap more than one to share it</span></div>
      <div class="people">${people}</div>
      <button class="btn primary big wide" data-action="complete" ${s.who.length ? "" : "disabled"}>
        <ha-icon icon="mdi:check-bold"></ha-icon> Done · +${pts} pts${share}</button>
      ${pts > c.points ? `<div class="muted center">Includes a 50% bonus for rescuing an overdue chore 🔥</div>` : ""}
      <div class="row-btns">
        ${c.adhoc ? "" : `<button class="btn" data-action="notreq"><ha-icon icon="mdi:thumb-up-outline"></ha-icon> Not required</button>`}
        <button class="btn" data-action="edit" data-id="${c.id}"><ha-icon icon="mdi:pencil"></ha-icon> Edit</button>
      </div>`;
  }

  _bulkSheet(s) {
    const picked = this._picked();
    if (!picked.length) { this._sheet = null; return ""; }
    const people = this._people.map((p) => `
      <button class="person ${s.who.includes(p.id) ? "on" : ""}" data-action="who" data-id="${esc(p.id)}">
        ${this._avatar(p, 64)}<span>${esc(p.name)}</span>
      </button>`).join("");
    const pts = picked.reduce((n, c) => n + this._ptsFor(c), 0);
    const time = picked.reduce((n, c) => n + (c.minutes || 0), 0);
    const rooms = [...new Set(picked.map((c) => c.room))];
    const share = s.who.length > 1 ? ` (${Math.round((pts / s.who.length) * 10) / 10} each)` : "";
    const onBoard = picked.filter((c) => this._data.board.some((b) => b.id === c.id && !b.cleared)).length;
    return `
      <div class="sheet-head">
        <span class="ico tick"><ha-icon icon="mdi:checkbox-multiple-marked-outline"></ha-icon></span>
        <div><div class="sheet-title">${picked.length} chore${picked.length === 1 ? "" : "s"} done</div>
          <div class="muted">${rooms.length === 1 ? esc(rooms[0]) : `${rooms.length} rooms`} · about ${mins(time)}</div></div>
      </div>
      <details class="bulk-list" ${s.showList ? "open" : ""}><summary class="muted" data-action="togglebulklist">Show the list</summary>
        <ul>${picked.map((c) => `<li>${esc(c.name)} <span class="muted">· ${esc(c.room)}</span></li>`).join("")}</ul>
      </details>
      <div class="label">Who did them? <span class="muted">Tap more than one to share the points</span></div>
      <div class="people">${people}</div>
      <button class="btn primary big wide" data-action="bulkcomplete" ${s.who.length ? "" : "disabled"}>
        <ha-icon icon="mdi:check-bold"></ha-icon> Mark all done · +${pts} pts${share}</button>
      ${onBoard ? `<div class="muted center">${onBoard === 1 ? "1 of these is" : `${onBoard} of these are`} on today's list, so ${onBoard === 1 ? "it'll be" : "they'll be"} ticked off there too.</div>` : ""}`;
  }

  _clearedSheet(s) {
    const c = this._data.board.find((x) => x.id === s.id);
    if (!c || !c.cleared) { this._sheet = null; return ""; }
    const done = c.cleared.how === "done";
    const who = done ? (c.cleared.people || []).map((p) => this._personById(p.id, p.name).name).join(" & ") : "";
    return `
      <div class="sheet-head">
        <span class="ico tick"><ha-icon icon="${done ? "mdi:check-bold" : "mdi:thumb-up-outline"}"></ha-icon></span>
        <div><div class="sheet-title">${esc(c.name)}</div><div class="muted">${esc(c.room)} · ${done ? `done by ${esc(who)} ${agoTs(c.cleared.ts)}` : "marked not required"}</div></div>
      </div>
      <div class="muted">This one's cleared for this round. ${done ? "Undo it if it was ticked by mistake." : "Put it back if it does need doing after all."}</div>
      <button class="btn wide" data-action="${done ? "clearedundo" : "unclear"}" data-id="${esc(done ? c.cleared.entry_id : c.id)}">
        <ha-icon icon="mdi:undo"></ha-icon> ${done ? "Undo" : "Put it back"}</button>`;
  }

  _editSheet(s) {
    const f = s.form;
    const rooms = [...new Set([...this._data.rooms, ...f.rooms])];
    const roomChips = rooms.map((r) => `<button class="chip ${f.rooms.includes(r) ? "on" : ""}" data-action="room" data-room="${esc(r)}">${esc(r)}</button>`).join("");
    const minuteChips = MINUTES.map((m) => `<button class="chip ${f.minutes === m ? "on" : ""}" data-action="set" data-field="minutes" data-value="${m}">${mins(m)}</button>`).join("");
    const effortChips = EFFORT.map((l, i) => `<button class="chip ${f.effort === i + 1 ? "on" : ""}" data-action="set" data-field="effort" data-value="${i + 1}">${"●".repeat(i + 1)} ${l}</button>`).join("");
    const repeatChips = REPEATS.map(([d, l]) => `<button class="chip ${f.longevity_days === d ? "on" : ""}" data-action="set" data-field="longevity_days" data-value="${d}">${l}</button>`).join("");
    const icon = f.icon || guessIcon(f.name);
    const deleting = this._confirm === "delete";
    return `
      <div class="sheet-title">${s.id ? "Edit chore" : "New chore"}</div>
      <label class="label">What needs doing?</label>
      <input class="input" data-field="name" value="${esc(f.name)}" placeholder="e.g. Hoover carpet" maxlength="80" autocomplete="off">
      <label class="label">Type</label>
      <div class="seg wide">
        <button data-action="type" data-value="0" class="${f.adhoc ? "" : "active"}">✨ Surfaces automatically</button>
        <button data-action="type" data-value="1" class="${f.adhoc ? "active" : ""}">🧺 Anytime</button>
      </div>
      <div class="muted">${f.adhoc ? "Everyday jobs like the dishwasher. Always available to log, never put on the board." : "The jobs that get forgotten. Homeglow brings them up when they're due."}</div>
      <label class="label">${s.id ? "Room" : "Room(s)"} ${s.id ? "" : '<span class="muted">Pick several to make one chore per room</span>'}</label>
      <div class="chips">${roomChips}</div>
      <div class="inline"><input class="input" data-field="newRoom" value="${esc(f.newRoom || "")}" placeholder="Another room…" maxlength="40"><button class="btn" data-action="newroom">Add</button></div>
      <label class="label">How long does it take?</label>
      <div class="chips">${minuteChips}<input class="input tiny" type="number" min="1" max="600" data-field="minutes" value="${f.minutes}"> min</div>
      <label class="label">Effort</label>
      <div class="chips">${effortChips}</div>
      ${f.adhoc ? "" : `<label class="label">How often? <span class="muted">How long it stays clean</span></label>
      <div class="chips">${repeatChips}<span class="muted">or every</span><input class="input tiny" type="number" min="1" max="730" data-field="longevity_days" value="${f.longevity_days}"> days</div>`}
      <details ${f.icon || f.notes ? "open" : ""}><summary class="label">Icon & notes</summary>
        <div class="inline"><span class="ico small fresh"><ha-icon icon="${esc(icon)}"></ha-icon></span>
        <input class="input" data-field="icon" value="${esc(f.icon)}" placeholder="${esc(guessIcon(f.name))} (auto)"></div>
        <textarea class="input" data-field="notes" rows="2" placeholder="Tips, products to use…">${esc(f.notes)}</textarea>
      </details>
      <div class="preview muted">Worth <b>+${pointsFor(f.minutes, f.effort)} pts</b>${!s.id && f.rooms.length > 1 ? ` · makes ${f.rooms.length} chores` : ""}</div>
      <button class="btn primary big wide" data-action="save" ${f.name.trim() && f.rooms.length ? "" : "disabled"}>${s.id ? (f.review ? "Looks right, save" : "Save") : "Add chore"}</button>
      <div class="row-btns">
        <button class="btn" data-action="close">Cancel</button>
        ${s.id ? `<button class="btn" data-action="archive"><ha-icon icon="${f.archived ? "mdi:archive-arrow-up-outline" : "mdi:archive-outline"}"></ha-icon> ${f.archived ? "Restore" : "Archive"}</button>` : ""}
        ${s.id ? `<button class="btn ${deleting ? "danger" : ""}" data-action="delete">${deleting ? "Tap again to delete" : "Delete"}</button>` : ""}
      </div>`;
  }

  _roomsSheet(s) {
    const sizes = [3, 4, 5, 6, 7, 8].map((n) => `<button class="chip ${s.size === n ? "on" : ""}" data-action="size" data-value="${n}">${n}</button>`).join("");
    return `
      <div class="sheet-title">Settings</div>
      <label class="label">Chores on the board at once</label>
      <div class="chips">${sizes}</div>
      <label class="label">Rooms <span class="muted">One per line, in the order you like</span></label>
      <textarea class="input" rows="10" data-field="roomsText">${esc(s.roomsText)}</textarea>
      <label class="label">People <span class="muted">Tap to hide someone, e.g. a shared tablet account. People come from Home Assistant.</span></label>
      <div class="people">${this._allPeople.map((p) => `
        <button class="person ${s.hidden.includes(p.id) ? "" : "on"}" data-action="hideperson" data-id="${esc(p.id)}">
          ${this._avatar(p, 56)}<span>${esc(p.name)}</span><span class="muted">${s.hidden.includes(p.id) ? "Hidden" : "Taking part"}</span>
        </button>`).join("")}</div>
      <label class="label">Celebrations <span class="muted">Have a look without ticking anything off</span></label>
      <div class="chips">
        <button class="btn" data-action="wipedemo"><ha-icon icon="mdi:spray-bottle"></ha-icon> Sponge wipe <span class="muted">· list cleared</span></button>
        <button class="btn" data-action="partydemo"><ha-icon icon="mdi:party-popper"></ha-icon> Glow party <span class="muted">· house at 100%</span></button>
      </div>
      <button class="btn primary big wide" data-action="saverooms">Save</button>
      <div class="row-btns"><button class="btn" data-action="close">Cancel</button></div>`;
  }

  // ------------------------------------------------------------ sponge wipe

  /** A soapy sponge scrubs across each card of a finished round and wipes it away. */
  _wipe(then = null, demo = false) {
    this._endWipe();
    const root = this.shadowRoot;
    const grid = root.querySelector("#main .grid");
    const cards = grid ? [...grid.querySelectorAll(".chore")] : [];
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const finish = () => {
      this._endWipe();
      this._showDone = false;
      this._render();
      if (demo) this._showToast("That's the sponge wipe. Nothing was recorded.");
      if (then) setTimeout(then, 250);
    };
    if (!cards.length || !grid.animate) { this._showDone = false; this._preWipe = false; this._render(); if (then) then(); return; }
    this._wiping = true;
    if (calm) {
      // No scrubbing about: the cards simply fade away.
      grid.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 600, fill: "forwards" });
      this._wipeTimer = setTimeout(finish, 650);
      return;
    }
    const host = grid.parentElement;
    const base = host.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.className = "wipe-layer";
    layer.innerHTML = `<div class="sponge"><i class="suds a"></i><i class="suds b"></i><i class="suds c"></i></div>`;
    host.style.position = "relative";
    host.appendChild(layer);
    this._wipeLayer = layer;
    const sponge = layer.firstElementChild;
    const sw = 92, sh = 62;
    const keys = [];
    const step = WIPE_CARD_MS + WIPE_HOP_MS;
    const total = cards.length * step;
    cards.forEach((card, i) => {
      const r = card.getBoundingClientRect();
      const x0 = r.left - base.left - sw * 0.6, x1 = r.right - base.left - sw * 0.4;
      const y = r.top - base.top + r.height / 2 - sh / 2;
      const t0 = (i * step + WIPE_HOP_MS) / total, t1 = ((i + 1) * step) / total;
      // Scrub: a little up-and-down wiggle as it crosses the card.
      for (let k = 0; k <= 6; k++) {
        const f = k / 6;
        keys.push({ offset: t0 + (t1 - t0) * f,
          transform: `translate(${x0 + (x1 - x0) * f}px, ${y + (k % 2 ? -10 : 8) * (k && k < 6 ? 1 : 0)}px) rotate(${k % 2 ? -9 : 7}deg)` });
      }
      card.animate([
        { clipPath: "inset(0 0 0 0 round var(--hg-radius))", opacity: 1 },
        { clipPath: "inset(0 0 0 100% round var(--hg-radius))", opacity: 0.7 },
      ], { duration: WIPE_CARD_MS, delay: i * step + WIPE_HOP_MS, easing: "linear", fill: "forwards" });
    });
    const first = keys[0].transform.replace(/rotate\([^)]*\)/, "rotate(0deg)");
    sponge.animate([
      { offset: 0, transform: `${first} scale(.2)`, opacity: 0 },
      { ...keys[0], offset: Math.max(0.001, keys[0].offset * 0.9), opacity: 1 },
      ...keys.slice(1),
      { offset: 1, transform: keys[keys.length - 1].transform + " scale(.4)", opacity: 0 },
    ], { duration: total + 300, easing: "linear", fill: "forwards" });
    // Suds trail: bubbles pop out from wherever the sponge is.
    const start = performance.now();
    this._wipeBubbles = setInterval(() => {
      if (performance.now() - start > total) return;
      const r = sponge.getBoundingClientRect();
      for (let n = 0; n < 2; n++) {
        const b = document.createElement("i");
        const size = 8 + Math.random() * 22;
        b.className = "bubble";
        b.style.cssText = `width:${size}px;height:${size}px;left:${r.left - base.left + Math.random() * r.width * 0.8}px;top:${r.top - base.top + r.height * (0.2 + Math.random() * 0.7)}px;--dx:${(Math.random() - 0.5) * 50}px;--dy:${-20 - Math.random() * 50}px;animation-duration:${900 + Math.random() * 900}ms`;
        layer.appendChild(b);
        setTimeout(() => b.remove(), 2000);
      }
    }, 55);
    // A clean glint where each card was.
    cards.forEach((card, i) => setTimeout(() => {
      if (!this._wipeLayer) return;
      const r = card.getBoundingClientRect();
      const g = document.createElement("i");
      g.className = "glint";
      g.style.cssText = `left:${r.left - base.left + r.width * (0.3 + Math.random() * 0.5)}px;top:${r.top - base.top + r.height * (0.25 + Math.random() * 0.5)}px`;
      layer.appendChild(g);
    }, (i + 1) * step - 60));
    this._wipeTimer = setTimeout(finish, total + 700);
  }

  _endWipe() {
    clearTimeout(this._wipeTimer);
    clearInterval(this._wipeBubbles);
    this._wipeLayer?.remove();
    this._wipeLayer = null;
    this._wiping = false;
    this._preWipe = false;
  }

  // ------------------------------------------------------------ celebration

  _celebrate(demo = false) {
    const el = this.shadowRoot.getElementById("party");
    if (!el) return;
    this._endParty();
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const line = PARTY_LINES[Math.floor(Math.random() * PARTY_LINES.length)];
    el.innerHTML = `
      <div class="party ${calm ? "calm" : ""}" data-action="partyclose" role="status" aria-live="polite">
        <div class="party-bloom"></div>
        ${calm ? "" : '<canvas class="party-sparks"></canvas>'}
        <div class="party-card">
          <div class="party-sun"><ha-icon icon="mdi:white-balance-sunny"></ha-icon></div>
          <div class="party-big">100%</div>
          <div class="party-line">${esc(line)}</div>
          <div class="party-sub">${demo ? "This is what you'll see when the house glow reaches 100%" : "House glow is at 100%. Every chore is fresh"}</div>
          <div class="party-tap">Tap anywhere to carry on</div>
        </div>
      </div>`;
    const canvas = el.querySelector("canvas");
    if (canvas) this._sparkle(canvas);
    this._partyTimer = setTimeout(() => this._endParty(), calm ? 4000 : PARTY_MS);
  }

  _endParty() {
    clearTimeout(this._partyTimer);
    if (this._partyRaf) cancelAnimationFrame(this._partyRaf);
    this._partyRaf = null;
    const el = this.shadowRoot.getElementById("party");
    const party = el?.querySelector(".party");
    if (!party || party.classList.contains("leaving")) return;
    party.classList.add("leaving");
    setTimeout(() => { if (el.contains(party)) el.innerHTML = ""; }, 450);
  }

  /** Twinkling star bursts drawn on a canvas, coloured from the theme. */
  _sparkle(canvas) {
    const css = getComputedStyle(this);
    const pick = (v, d) => css.getPropertyValue(v).trim() || d;
    const colours = [pick("--hg-glow", "#ffb648"), pick("--hg-glow2", "#ff7a59"), pick("--primary-color", "#03a9f4"), "#fff8e1", "#ffffff"];
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ctx = canvas.getContext("2d");
    let w = 0, h = 0;
    const size = () => {
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const big = Math.min(w, h);
    const parts = [];
    const burst = (x, y, n, speed) => {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = speed * (0.35 + Math.random() * 0.65);
        parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * 0.15, r: 3 + Math.random() * 6,
          c: colours[Math.floor(Math.random() * colours.length)], life: 0, max: 1.4 + Math.random() * 1.4,
          spin: Math.random() * Math.PI, tw: 6 + Math.random() * 10, drag: 0.985, g: 0.04 });
      }
    };
    const drift = () => parts.push({ x: Math.random() * w, y: h + 10, vx: (Math.random() - 0.5) * 0.4, vy: -(0.6 + Math.random() * 1.4),
      r: 2 + Math.random() * 4, c: colours[Math.floor(Math.random() * colours.length)], life: 0, max: 2.5 + Math.random() * 2,
      spin: Math.random() * Math.PI, tw: 4 + Math.random() * 6, drag: 1, g: 0 });
    const speed = Math.max(5, big / 70);
    burst(w / 2, h / 2, 110, speed);
    const later = [[650, 0.25, 0.32], [1100, 0.75, 0.3], [1600, 0.5, 0.22], [2200, 0.2, 0.62], [2600, 0.8, 0.6]];
    // Pre-render one glowing star per colour, then just stamp them: cheap
    // enough for a wall tablet (shadowBlur per frame is not).
    const sprites = Object.fromEntries(colours.map((c) => {
      const S = 64, sp = document.createElement("canvas");
      sp.width = sp.height = S;
      const g = sp.getContext("2d");
      const halo = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
      halo.addColorStop(0, c); halo.addColorStop(0.25, c); halo.addColorStop(1, "transparent");
      g.globalAlpha = 0.35; g.fillStyle = halo; g.fillRect(0, 0, S, S);
      g.globalAlpha = 1; g.fillStyle = c; g.translate(S / 2, S / 2); g.beginPath();
      for (let i = 0; i < 8; i++) {
        const rr = i % 2 ? S * 0.06 : S * 0.42, a = (i * Math.PI) / 4;
        g[i ? "lineTo" : "moveTo"](Math.cos(a) * rr, Math.sin(a) * rr);
      }
      g.closePath(); g.fill();
      g.fillStyle = "#fff"; g.beginPath(); g.arc(0, 0, S * 0.07, 0, Math.PI * 2); g.fill();
      return [c, sp];
    }));
    const star = (p, alpha) => {
      const s = p.r * 3.2 * (0.6 + 0.4 * Math.sin(p.life * p.tw));
      ctx.globalAlpha = alpha;
      ctx.setTransform(dpr, 0, 0, dpr, p.x * dpr, p.y * dpr);
      ctx.rotate(p.spin + p.life);
      ctx.drawImage(sprites[p.c], -s / 2, -s / 2, s, s);
    };
    const start = performance.now();
    let last = start;
    const frame = (now) => {
      const t = now - start;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (canvas.clientWidth !== w || canvas.clientHeight !== h) size();
      while (later.length && t >= later[0][0]) { const [, fx, fy] = later.shift(); burst(w * fx, h * fy, 45, speed * 0.7); }
      if (t < PARTY_MS - 1200 && Math.random() < 0.5) drift();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = "lighter";
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.life += dt;
        if (p.life >= p.max) { parts.splice(i, 1); continue; }
        p.vx *= p.drag; p.vy = p.vy * p.drag + p.g;
        p.x += p.vx; p.y += p.vy;
        const k = p.life / p.max;
        star(p, k < 0.1 ? k * 10 : 1 - Math.pow(k, 2));
      }
      if (t < PARTY_MS || parts.length) this._partyRaf = requestAnimationFrame(frame);
    };
    this._partyRaf = requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------ toast

  _showToast(text, entryId = null) {
    // entryId may be one history id or a list of them (a bulk "Mark done").
    clearTimeout(this._toastTimer);
    this._toast = { text, entryId };
    this._renderToast();
    this._toastTimer = setTimeout(() => { this._toast = null; this._renderToast(); }, 6000);
  }

  _renderToast() {
    const el = this.shadowRoot.getElementById("toast");
    if (!el) return;
    const t = this._toast;
    el.innerHTML = t ? `<div class="toast"><span>${esc(t.text)}</span>${t.entryId ? `<button data-action="toastundo">Undo</button>` : ""}</div>` : "";
  }

  // ------------------------------------------------------------ events

  _onInput(e) {
    if (e.target.dataset.search !== undefined) {
      this._query = e.target.value;
      this._redrawList();
      return;
    }
    const field = e.target.dataset.field;
    if (!field || !this._sheet) return;
    const s = this._sheet;
    if (s.kind === "rooms") { s[field] = e.target.value; return; }
    if (s.kind !== "edit") return;
    let v = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    if (field === "minutes" || field === "effort") v = parseInt(v, 10) || 1;
    if (field === "longevity_days") v = parseFloat(v) || 1;
    s.form[field] = v;
    // Refresh only the bits that depend on typed values, so the keyboard stays put.
    const root = this.shadowRoot;
    const save = root.querySelector('[data-action="save"]');
    if (save) save.disabled = !(s.form.name.trim() && s.form.rooms.length);
    const prev = root.querySelector(".preview b");
    if (prev) prev.textContent = `+${pointsFor(s.form.minutes, s.form.effort)} pts`;
    if (field === "minutes" || field === "longevity_days") {
      root.querySelectorAll(`.chip[data-field="${field}"]`).forEach((c) => c.classList.toggle("on", Number(c.dataset.value) === v));
    }
  }

  _openEdit(id) {
    const c = id ? this._data.chores.find((x) => x.id === id) : null;
    this._confirm = null;
    this._sheet = {
      kind: "edit",
      id: c?.id,
      form: c
        ? { name: c.name, rooms: [c.room], minutes: c.minutes, effort: c.effort, longevity_days: c.longevity_days, icon: c.icon || "", notes: c.notes || "", archived: !!c.archived, adhoc: !!c.adhoc, review: !!c.review }
        : { name: "", rooms: [], minutes: 10, effort: 2, longevity_days: 7, icon: "", notes: "", archived: false, adhoc: false },
    };
  }

  // Redraw only the chore list, so the search box keeps focus and the phone keyboard stays up.
  _redrawList() {
    const root = this.shadowRoot;
    const list = root.getElementById("chorelist");
    if (!list) return;
    list.innerHTML = this._choreList();
    const clear = root.querySelector('.search [data-action="clearsearch"]');
    if (clear) clear.hidden = !this._query;
  }

  async _onClick(e) {
    const tabBtn = e.target.closest("[data-tab]");
    if (tabBtn) {
      this._tab = tabBtn.dataset.tab;
      this._confirm = null;
      this._render();
      if (this._tab === "stats" || this._tab === "insights") this._refresh();
      return;
    }
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    const s = this._sheet;
    if (a !== "undo" && a !== "delete") this._confirm = null;

    switch (a) {
      case "open":
        this._sheet = { kind: "done", id: el.dataset.id, who: this._defaultWho() };
        break;
      case "selectcancel": this._select.clear(); break;
      case "pick": {
        const id = el.dataset.id;
        if (this._select.has(id)) this._select.delete(id); else this._select.add(id);
        break;
      }
      case "clearsearch": {
        this._query = "";
        this._render();
        const box = this.shadowRoot.querySelector("[data-search]");
        if (box && !el.closest(".empty")) box.focus();
        return;
      }
      case "pickroom": {
        // While searching, "Tick these" only takes the chores that are showing.
        const ids = this._data.chores.filter((c) => c.room === el.dataset.room && !c.archived && this._matches(c)).map((c) => c.id);
        const all = ids.every((id) => this._select.has(id));
        for (const id of ids) { if (all) this._select.delete(id); else this._select.add(id); }
        break;
      }
      case "bulkopen":
        if (this._picked().length) this._sheet = { kind: "bulkdone", who: this._defaultWho() };
        break;
      case "bulkcomplete": {
        const ids = this._picked().map((c) => c.id);
        const people = s.who.map((id) => { const p = this._personById(id); return { id: p.id, name: p.name }; });
        this._sheet = null;
        this._render();
        const entries = await this._ws({ type: "homeglow/complete_many", chore_ids: ids, people });
        this._select.clear();
        this._render();
        const pts = entries.reduce((n, e) => n + e.points, 0);
        const cheer = CHEERS[Math.floor(Math.random() * CHEERS.length)];
        this._showToast(`${cheer}, ${people.map((p) => p.name.split(" ")[0]).join(" & ")}! ${entries.length} chore${entries.length === 1 ? "" : "s"} · +${pts} pts ✨`, entries.map((e) => e.id));
        return;
      }
      case "opencleared":
        this._sheet = { kind: "cleared", id: el.dataset.id };
        break;
      case "clearedundo":
        this._sheet = null;
        this._render();
        await this._ws({ type: "homeglow/undo", entry_id: el.dataset.id });
        this._showToast("Undone. It's back on the list.");
        return;
      case "unclear":
        this._sheet = null;
        this._render();
        await this._ws({ type: "homeglow/unclear", chore_id: el.dataset.id });
        this._showToast("Back on the list.");
        return;
      case "refreshlist":
        await this._ws({ type: "homeglow/refresh" });
        return;
      case "who": {
        const id = el.dataset.id;
        s.who = s.who.includes(id) ? s.who.filter((x) => x !== id) : [...s.who, id];
        break;
      }
      case "complete": {
        const people = s.who.map((id) => { const p = this._personById(id); return { id: p.id, name: p.name }; });
        this._sheet = null;
        this._render();
        const entry = await this._ws({ type: "homeglow/complete", chore_id: s.id, people });
        const cheer = CHEERS[Math.floor(Math.random() * CHEERS.length)];
        this._showToast(`${cheer}, ${people.map((p) => p.name.split(" ")[0]).join(" & ")}! +${entry.points} pts ✨`, entry.id);
        return;
      }
      case "notreq":
        this._sheet = null;
        this._render();
        await this._ws({ type: "homeglow/not_required", chore_id: s.id });
        this._showToast("Still looking good. Swapped for another one.");
        return;
      case "toastundo": {
        const id = this._toast?.entryId;
        this._toast = null;
        this._renderToast();
        if (Array.isArray(id)) { await this._ws({ type: "homeglow/undo_many", entry_ids: id }); this._showToast("Undone."); }
        else if (id) { await this._ws({ type: "homeglow/undo", entry_id: id }); this._showToast("Undone."); }
        return;
      }
      case "undo":
        if (this._confirm !== "undo:" + el.dataset.id) { this._confirm = "undo:" + el.dataset.id; break; }
        this._confirm = null;
        await this._ws({ type: "homeglow/undo", entry_id: el.dataset.id });
        return;
      case "period":
        this._period = el.dataset.period;
        this._stats = null;
        this._render();
        this._refresh();
        return;
      case "target": {
        const t = Math.min(50, Math.max(1, (this._insights?.target || 5) + Number(el.dataset.step)));
        if (this._insights) this._insights.target = t;
        await this._ws({ type: "homeglow/settings", daily_target: t });
        return;
      }
      case "add": this._openEdit(null); break;
      case "edit": this._openEdit(el.dataset.id); break;
      case "close": this._sheet = null; break;
      case "archive": {
        const archived = !s.form.archived;
        await this._ws({ type: "homeglow/chore/update", chore_id: s.id, archived, review: !!s.form.review });
        this._sheet = null;
        this._showToast(archived ? "Archived. Find it at the bottom of Chores." : "Restored.");
        break;
      }
      case "reviewonly": this._reviewOnly = !this._reviewOnly; break;
      case "togglebulklist": e.preventDefault(); s.showList = !s.showList; break;
      case "togglearchived": e.preventDefault(); this._showArchived = !this._showArchived; break;
      case "type": s.form.adhoc = el.dataset.value === "1"; break;
      case "set": s.form[el.dataset.field] = Number(el.dataset.value); break;
      case "room": {
        const r = el.dataset.room;
        if (s.id) s.form.rooms = [r];
        else s.form.rooms = s.form.rooms.includes(r) ? s.form.rooms.filter((x) => x !== r) : [...s.form.rooms, r];
        break;
      }
      case "newroom": {
        const r = (s.form.newRoom || "").trim();
        if (r) { s.form.rooms = s.id ? [r] : [...new Set([...s.form.rooms, r])]; s.form.newRoom = ""; }
        break;
      }
      case "save": {
        const f = s.form;
        const fields = { name: f.name.trim(), minutes: f.minutes, effort: f.effort, longevity_days: f.longevity_days, icon: f.icon.trim(), notes: f.notes.trim(), adhoc: f.adhoc };
        if (s.id) await this._ws({ type: "homeglow/chore/update", chore_id: s.id, room: f.rooms[0], ...fields });
        else await this._ws({ type: "homeglow/chore/add", rooms: f.rooms, ...fields });
        this._sheet = null;
        this._showToast(s.id ? "Saved." : f.rooms.length > 1 ? `Added ${f.rooms.length} chores.` : "Chore added.");
        break;
      }
      case "delete":
        if (this._confirm !== "delete") { this._confirm = "delete"; break; }
        this._confirm = null;
        await this._ws({ type: "homeglow/chore/delete", chore_id: s.id });
        this._sheet = null;
        this._showToast("Deleted.");
        break;
      case "rooms":
        this._sheet = { kind: "rooms", size: this._data.settings.board_size, roomsText: this._data.rooms.join("\n"), hidden: [...(this._data.settings.hidden_people || [])] };
        break;
      case "hideperson": {
        const id = el.dataset.id;
        s.hidden = s.hidden.includes(id) ? s.hidden.filter((x) => x !== id) : [...s.hidden, id];
        break;
      }
      case "size": s.size = Number(el.dataset.value); break;
      case "partydemo":
        // Just a show: nothing is recorded. Settings stay open underneath.
        this._celebrate(true);
        return;
      case "wipedemo":
        // Just a show over today's cards: nothing is recorded, and they come back after.
        this._sheet = null;
        this._tab = "today";
        this._showDone = true;
        this._preWipe = true;
        this._render();
        this._wipe(null, true);
        return;
      case "showdone": this._showDone = !this._showDone; break;
      case "partyclose": this._endParty(); return;
      case "saverooms": {
        const rooms = s.roomsText.split("\n").map((r) => r.trim()).filter(Boolean);
        await this._ws({ type: "homeglow/settings", board_size: s.size, rooms, hidden_people: s.hidden });
        this._sheet = null;
        this._showToast("Saved.");
        break;
      }
    }
    this._render();
  }
}

const STYLE = `
  :host([embedded]) { min-height:100%; } :host([embedded]) .toolbar { display:none; }
  /* Embedded in another panel (e.g. a wall-tablet app): pill tabs and label-style headings,
     so it sits naturally among that app's pages. The host app can set --hg-primary-bg. */
  :host([embedded]) .tabs { top:0; justify-content:center; gap:8px; padding:12px; border-bottom:0; background:var(--primary-background-color); }
  :host([embedded]) .tabs button { flex:none; max-width:none; padding:8px 18px; border-radius:999px; border:0;
    background:var(--secondary-background-color); color:var(--secondary-text-color); font-size:14px; }
  :host([embedded]) .tabs button.active { background:var(--hg-primary-bg, var(--primary-color)); color:var(--text-primary-color, #fff); }
  :host([embedded]) main { padding:8px 28px 124px; }
  :host([embedded]) .section-title { font-size:12px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; color:var(--primary-color); }
  :host([embedded]) .section-title .muted { text-transform:none; letter-spacing:0; font-weight:400; }
  /* On a dashboard (homeglow-card): the dashboard scrolls, not us, so the tabs scroll with the page,
     and there's room at the bottom for a fixed bottom bar such as a navbar card. */
  :host([card]) { min-height:0; background:none; }
  :host([card]) .tabs { position:static; background:none; }
  :host([card]) main { padding:4px 16px calc(112px + env(safe-area-inset-bottom)); }
  :host([card]) .toast { bottom:calc(96px + env(safe-area-inset-bottom)); }
  :host { display:block; min-height:100vh; background:var(--primary-background-color); color:var(--primary-text-color);
    font-family:var(--paper-font-body1_-_font-family, var(--ha-font-family-body, Roboto, sans-serif));
    --hg-glow: #ffb648; --hg-glow2: #ff7a59; --hg-fresh: var(--success-color, #43a047);
    --hg-due: var(--warning-color, #ffa600); --hg-overdue: var(--error-color, #db4437); --hg-new: var(--info-color, #039be5);
    --hg-radius: var(--ha-card-border-radius, 12px); -webkit-tap-highlight-color: transparent; }
  * { box-sizing:border-box; }
  button { font:inherit; color:inherit; cursor:pointer; }
  .toolbar { display:flex; align-items:center; gap:8px; height:var(--header-height, 56px); padding:0 12px 0 4px;
    background:var(--app-header-background-color, var(--primary-color)); color:var(--app-header-text-color, white);
    position:sticky; top:0; z-index:3; }
  .title { flex:1; font-size:20px; display:flex; align-items:center; gap:8px; }
  .pill { display:flex; align-items:center; gap:4px; padding:4px 10px; border-radius:999px; background:rgba(255,255,255,.18); font-weight:500; }
  .pill ha-icon { --mdc-icon-size:18px; color:var(--hg-glow); }
  .tabs { display:flex; gap:4px; padding:8px 12px 0; position:sticky; top:var(--header-height, 56px); z-index:2;
    background:var(--primary-background-color); border-bottom:1px solid var(--divider-color); }
  .tabs button { flex:1; max-width:200px; background:none; border:0; padding:12px 8px; font-size:15px; font-weight:500;
    color:var(--secondary-text-color); border-bottom:3px solid transparent; }
  .tabs button.active { color:var(--primary-color); border-color:var(--primary-color); }
  main { padding:16px; max-width:1200px; margin:0 auto; padding-bottom:96px; }
  .card { background:var(--ha-card-background, var(--card-background-color, #fff)); border-radius:var(--hg-radius);
    box-shadow:var(--ha-card-box-shadow, none); border:1px solid var(--ha-card-border-color, var(--divider-color, #e0e0e0)); padding:16px; }
  .muted { color:var(--secondary-text-color); font-size:13px; font-weight:400; }
  .section-title { font-size:16px; font-weight:500; margin:20px 4px 10px; }
  .section-title.flat { margin:0 0 12px; }
  .empty { text-align:center; padding:48px 16px; color:var(--secondary-text-color); line-height:2; }
  .empty.small { padding:16px; }

  .glow { background:linear-gradient(135deg, color-mix(in srgb, var(--hg-glow) 22%, var(--card-background-color, #fff)), var(--card-background-color, #fff)); }
  .glow-head { display:flex; justify-content:space-between; align-items:baseline; font-weight:500; }
  .glow-head b { font-size:28px; }
  .bar { height:12px; border-radius:6px; background:var(--divider-color, #e0e0e0); overflow:hidden; margin:8px 0; }
  .bar.small { height:8px; margin:0; flex:1; }
  .bar span { display:block; height:100%; border-radius:inherit; background:linear-gradient(90deg, var(--hg-glow2), var(--hg-glow)); transition:width .6s ease; }

  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:12px; }
  .chore { display:grid; grid-template-columns:56px 1fr; grid-template-rows:auto auto; gap:4px 14px; text-align:left;
    min-height:112px; align-items:center; transition:transform .12s ease; position:relative; overflow:hidden; }
  .chore:active { transform:scale(.97); }
  .chore.arrive { animation:arrive .9s ease; }
  @keyframes arrive { 0% { opacity:0; transform:translateY(12px) scale(.96); box-shadow:0 0 0 0 var(--hg-glow); }
    60% { opacity:1; box-shadow:0 0 0 6px color-mix(in srgb, var(--hg-glow) 40%, transparent); } 100% { transform:none; box-shadow:var(--ha-card-box-shadow, none); } }
  .chore .ico { grid-row:1 / span 2; }
  .chore .body { display:flex; flex-direction:column; gap:3px; min-width:0; }
  .chore .status { grid-column:2; font-size:12px; font-weight:500; }
  .chore.cleared { opacity:.6; box-shadow:none; min-height:0; }
  .chore.cleared .name { text-decoration:line-through; text-decoration-color:var(--secondary-text-color); }
  .chore.cleared .status { color:var(--hg-fresh); }
  .ico.tick { --c:var(--hg-fresh); }
  .round-done { display:flex; flex-direction:column; align-items:center; gap:10px; text-align:center; padding:24px 16px; margin-bottom:12px; }
  .name { font-size:17px; font-weight:500; line-height:1.25; }
  .room { font-size:13px; color:var(--secondary-text-color); }
  .meta { display:flex; align-items:center; gap:12px; font-size:13px; color:var(--secondary-text-color); margin-top:2px; }
  .meta ha-icon { --mdc-icon-size:16px; margin-right:2px; }
  .meta span { display:inline-flex; align-items:center; }
  .dots { gap:3px; } .dots i { width:7px; height:7px; border-radius:50%; background:var(--divider-color, #ddd); }
  .dots i.on { background:var(--hg-glow2); }
  .pts { font-weight:600; color:var(--hg-glow2); }
  .ico { width:56px; height:56px; border-radius:50%; display:flex; align-items:center; justify-content:center;
    background:color-mix(in srgb, var(--c) 16%, transparent); color:var(--c); --c:var(--hg-fresh); flex-shrink:0; }
  .ico.small { width:40px; height:40px; } .ico.small ha-icon { --mdc-icon-size:20px; }
  .ico.anytime { --c:var(--primary-color); } .ico.new { --c:var(--hg-new); } .ico.due { --c:var(--hg-due); } .ico.overdue { --c:var(--hg-overdue); }
  .status.new { color:var(--hg-new); } .status.due { color:var(--hg-due); } .status.overdue { color:var(--hg-overdue); } .status.fresh { color:var(--hg-fresh); }

  .seg { display:inline-flex; border:1px solid var(--divider-color); border-radius:999px; overflow:hidden; margin-bottom:12px; }
  .seg button { border:0; background:none; padding:10px 18px; font-size:14px; min-height:44px; }
  .seg button.active { background:var(--hg-primary-bg, var(--primary-color)); color:var(--text-primary-color, #fff); }
  .seg.wide { display:flex; margin-bottom:6px; } .seg.wide button { flex:1; }
  .anytime-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:10px; }
  .mini { display:flex; align-items:center; gap:12px; text-align:left; padding:12px; min-height:68px; }
  .mini:active { transform:scale(.97); } .mini .body { display:flex; flex-direction:column; gap:2px; min-width:0; } .mini .name { font-size:15px; }
  .totals { display:grid; grid-template-columns:repeat(3, 1fr); gap:12px; }
  .stat { display:flex; flex-direction:column; align-items:center; gap:2px; text-align:center; }
  .stat b { font-size:24px; } .stat span { font-size:13px; color:var(--secondary-text-color); }
  .lb { display:flex; align-items:center; gap:14px; margin-bottom:10px; }
  .lb.lead { border-color:var(--hg-glow); box-shadow:0 0 0 2px color-mix(in srgb, var(--hg-glow) 35%, transparent); }
  .lb .body { flex:1; display:flex; flex-direction:column; gap:2px; min-width:0; }
  .rank { font-size:24px; width:32px; text-align:center; font-weight:600; }
  .score { font-size:26px; font-weight:600; color:var(--hg-glow2); text-align:right; }
  .score small { font-size:12px; margin-left:3px; color:var(--secondary-text-color); font-weight:400; }
  .avatar { border-radius:50%; object-fit:cover; display:inline-flex; align-items:center; justify-content:center;
    background:var(--primary-color); color:var(--text-primary-color, #fff); font-weight:600; flex-shrink:0; }
  .two { display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:12px; margin-top:20px; }
  .roomrow { display:grid; grid-template-columns:minmax(90px, 40%) 1fr 44px; gap:10px; align-items:center; margin:10px 0; font-size:14px; }
  .roomrow b { text-align:right; font-weight:500; }
  .recent { display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--divider-color); font-size:14px; }
  .recent:last-child { border-bottom:0; } .recent .body { flex:1; }
  .icon-btn { background:none; border:0; min-width:44px; min-height:44px; border-radius:22px; color:var(--secondary-text-color); font-size:13px; }
  .icon-btn.danger { color:var(--hg-overdue); font-weight:600; }

  .actions { display:flex; gap:10px; flex-wrap:wrap; }
  .list { padding:4px 0; }
  .row { display:flex; align-items:center; gap:12px; width:100%; background:none; border:0; text-align:left; padding:10px 16px; min-height:60px; }
  .row + .row { border-top:1px solid var(--divider-color); }
  .row .body { flex:1; display:flex; flex-direction:column; gap:2px; } .row .name { font-size:15px; }
  .row.archived { opacity:.55; }
  .row.picked { background:color-mix(in srgb, var(--primary-color) 10%, transparent); }
  .check { width:28px; height:28px; border-radius:50%; border:2px solid var(--divider-color); flex-shrink:0;
    display:flex; align-items:center; justify-content:center; color:transparent; transition:all .12s; }
  .check ha-icon { --mdc-icon-size:18px; }
  .check.on { background:var(--hg-primary-bg, var(--primary-color)); border-color:transparent; color:var(--text-primary-color, #fff); }
  .section-title.with-btn { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .chip.small { min-height:36px; padding:0 12px; font-size:13px; font-weight:500; }
  .search { position:relative; margin:14px 0 0; }
  .search > ha-icon { position:absolute; left:14px; top:50%; transform:translateY(-50%); color:var(--secondary-text-color); pointer-events:none; }
  .search .input { padding-left:46px; padding-right:48px; font-size:16px; background:var(--card-background-color); -webkit-appearance:none; appearance:none; }
  .search .input::-webkit-search-cancel-button { display:none; }
  .search .clear { position:absolute; right:2px; top:50%; transform:translateY(-50%); }
  .search .clear[hidden] { display:none; }
  .search-count { margin:12px 4px 0; font-size:13px; }
  .select-intro { margin-top:0; border-color:var(--primary-color); } .select-intro > ha-icon { color:var(--primary-color); }
  .select-bar { position:sticky; bottom:calc(12px + env(safe-area-inset-bottom)); z-index:4; margin-top:16px;
    display:flex; align-items:center; gap:10px; padding:10px; border-radius:30px;
    background:var(--card-background-color, #fff); border:1px solid var(--divider-color); box-shadow:0 4px 16px rgba(0,0,0,.22); }
  .select-count { flex:1; display:flex; flex-direction:column; align-items:center; font-size:14px; line-height:1.3; white-space:nowrap; }
  .select-bar .btn.primary:disabled { opacity:.4; cursor:default; }
  .bulk-list { margin:6px 0 0; } .bulk-list summary { cursor:pointer; min-height:32px; display:flex; align-items:center; }
  .bulk-list ul { margin:6px 0 0; padding-left:20px; max-height:180px; overflow:auto; font-size:14px; line-height:1.7; }
  .badge { display:inline-block; font-size:11px; font-weight:600; padding:2px 8px; border-radius:10px; margin-left:6px; vertical-align:middle;
    background:color-mix(in srgb, var(--hg-glow) 25%, transparent); color:var(--primary-text-color); }
  .banner { display:flex; align-items:center; gap:12px; margin-top:14px; border-color:var(--hg-glow); }
  .banner > ha-icon { color:var(--hg-glow); flex-shrink:0; } .banner .body { flex:1; display:flex; flex-direction:column; gap:2px; }
  .archived-box summary { cursor:pointer; list-style:none; } .archived-box summary::before { content:"▸ "; } .archived-box[open] summary::before { content:"▾ "; }
  .chore { cursor:pointer; } .chore .body { padding-right:28px; }
  .edit-btn { position:absolute; top:6px; right:6px; width:40px; height:40px; border-radius:20px; border:0; background:none;
    color:var(--secondary-text-color); display:flex; align-items:center; justify-content:center; opacity:.7; }
  .edit-btn ha-icon { --mdc-icon-size:18px; } .edit-btn:hover { opacity:1; background:var(--secondary-background-color); }
  .check { position:relative; cursor:pointer; background:var(--card-background-color, #fff); }
  .check::after { content:""; position:absolute; inset:-10px; } /* 48px finger target around the 28px circle */
  .chore .tick-btn { position:absolute; bottom:12px; right:12px; width:32px; height:32px; }
  .chore .status { padding-right:40px; }
  .chore.picked, .mini.picked { box-shadow:0 0 0 2px var(--primary-color); }
  .mini { cursor:pointer; } .mini .body { flex:1; }
  .dot { width:10px; height:10px; border-radius:50%; background:var(--divider-color); }
  .dot.fresh { background:var(--hg-fresh); } .dot.due { background:var(--hg-due); } .dot.overdue { background:var(--hg-overdue); } .dot.new { background:var(--hg-new); }

  .btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:44px; padding:0 16px;
    border-radius:22px; border:1px solid var(--divider-color); background:var(--card-background-color, #fff); font-size:14px; font-weight:500; }
  .btn.primary { background:var(--hg-primary-bg, var(--primary-color)); color:var(--text-primary-color, #fff); border-color:transparent; }
  .btn.primary:disabled { opacity:.4; cursor:default; }
  .btn.big { min-height:52px; font-size:16px; padding:0 22px; border-radius:26px; }
  .btn.wide { width:100%; margin-top:18px; }
  .btn.danger { color:#fff; background:var(--hg-overdue); border-color:transparent; }
  .row-btns { display:flex; gap:10px; margin-top:10px; } .row-btns .btn { flex:1; }

  .scrim { position:fixed; inset:0; background:rgba(0,0,0,.45); z-index:10; animation:fade .2s; }
  .sheet { position:fixed; z-index:11; left:50%; bottom:0; transform:translateX(-50%); width:min(640px, 100%); max-height:92vh; overflow:auto;
    background:var(--card-background-color, #fff); border-radius:20px 20px 0 0; padding:20px 20px calc(20px + env(safe-area-inset-bottom));
    animation:up .22s ease; box-shadow:0 -4px 24px rgba(0,0,0,.25); }
  @media (min-width:800px) and (min-height:600px) { .sheet { bottom:auto; top:50%; transform:translate(-50%,-50%); border-radius:20px; animation:fade .2s; } }
  @keyframes up { from { transform:translate(-50%, 100%); } } @keyframes fade { from { opacity:0; } }
  .sheet-head { display:flex; gap:14px; align-items:center; margin-bottom:8px; }
  .sheet-title { font-size:20px; font-weight:500; margin-bottom:4px; }
  .notes { background:var(--secondary-background-color, #f5f5f5); padding:10px 12px; border-radius:10px; font-size:14px; margin:8px 0; white-space:pre-wrap; }
  .label { display:block; font-size:14px; font-weight:500; margin:18px 0 8px; }
  summary.label { cursor:pointer; }
  .people { display:flex; flex-wrap:wrap; gap:12px; }
  .person { display:flex; flex-direction:column; align-items:center; gap:6px; background:none; border:2px solid transparent;
    border-radius:16px; padding:10px; min-width:96px; font-size:14px; transition:all .12s; }
  .person .avatar { opacity:.55; transition:opacity .12s; }
  .person.on { border-color:var(--primary-color); background:color-mix(in srgb, var(--primary-color) 10%, transparent); font-weight:600; }
  .person.on .avatar { opacity:1; }
  .chips { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .chip { min-height:40px; padding:0 14px; border-radius:20px; border:1px solid var(--divider-color); background:none; font-size:14px; }
  .chip.on { background:var(--hg-primary-bg, var(--primary-color)); color:var(--text-primary-color, #fff); border-color:transparent; }
  .input { width:100%; min-height:48px; padding:10px 14px; border-radius:10px; border:1px solid var(--divider-color);
    background:var(--secondary-background-color, transparent); color:var(--primary-text-color); font:inherit; font-size:16px; }
  textarea.input { resize:vertical; margin-top:8px; }
  .input.tiny { width:76px; min-height:40px; padding:6px 10px; }
  .inline { display:flex; gap:8px; align-items:center; margin-top:8px; }
  .toggle { display:flex; gap:10px; align-items:center; margin-top:18px; font-size:14px; min-height:44px; }
  .toggle input { width:22px; height:22px; }
  .preview { margin-top:14px; } .center { text-align:center; margin-top:8px; }

  .toast { position:fixed; left:50%; bottom:calc(24px + env(safe-area-inset-bottom)); transform:translateX(-50%); z-index:20;
    display:flex; align-items:center; gap:16px; padding:12px 12px 12px 20px; border-radius:28px; background:#323232; color:#fff;
    box-shadow:0 4px 16px rgba(0,0,0,.3); animation:fade .2s; max-width:calc(100% - 32px); font-size:15px; }
  .toast button { background:none; border:0; color:var(--hg-glow); font-weight:600; min-height:40px; padding:0 12px; }

  /* Round cleared: a sponge with suds wipes the cards away. */
  .wipe-layer { position:absolute; inset:0; pointer-events:none; z-index:4; overflow:visible; }
  .sponge { position:absolute; left:0; top:0; width:92px; height:62px; border-radius:14px; opacity:0;
    background:radial-gradient(circle at 20% 70%, rgba(0,0,0,.08) 0 3px, transparent 4px) 0 0/16px 14px,
      radial-gradient(circle at 70% 40%, rgba(0,0,0,.07) 0 2px, transparent 3px) 0 0/12px 12px,
      linear-gradient(#3fae5a 0 30%, #2e8f47 30% 34%, #ffd54f 34%, #ffc531);
    box-shadow:0 6px 14px rgba(0,0,0,.25), inset 0 -4px 0 rgba(0,0,0,.08); will-change:transform; }
  .suds { position:absolute; border-radius:50%; background:radial-gradient(circle at 35% 30%, #fff, #f1f6ff 60%, #d8e6f5); box-shadow:0 1px 2px rgba(0,0,0,.12); }
  .suds.a { width:26px; height:26px; left:-8px; top:-10px; } .suds.b { width:18px; height:18px; left:12px; top:-14px; }
  .suds.c { width:22px; height:22px; right:-8px; bottom:-8px; }
  .bubble { position:absolute; border-radius:50%; pointer-events:none;
    background:radial-gradient(circle at 32% 28%, rgba(255,255,255,.95) 0 18%, rgba(255,255,255,.25) 32%, color-mix(in srgb, var(--primary-color) 22%, transparent) 70%, rgba(255,255,255,.6) 100%);
    border:1px solid rgba(255,255,255,.7); animation:bubble 1.2s ease-out forwards; }
  @keyframes bubble { 0% { transform:scale(.3); opacity:0; } 15% { opacity:1; transform:scale(1); }
    85% { opacity:.9; transform:translate(var(--dx), var(--dy)) scale(1.05); } 100% { opacity:0; transform:translate(var(--dx), var(--dy)) scale(1.6); } }
  .glint { position:absolute; width:34px; height:34px; margin:-17px 0 0 -17px; pointer-events:none;
    background:conic-gradient(from 45deg, transparent 0 10%, #fff 12.5%, transparent 15% 35%, #fff 37.5%, transparent 40% 60%, #fff 62.5%, transparent 65% 85%, #fff 87.5%, transparent 90%);
    -webkit-mask:radial-gradient(circle, #000 0 30%, transparent 70%); mask:radial-gradient(circle, #000 0 30%, transparent 70%);
    filter:drop-shadow(0 0 6px var(--hg-glow)); animation:glint .8s ease-out forwards; }
  @keyframes glint { 0% { transform:scale(0) rotate(0); opacity:0; } 40% { transform:scale(1.2) rotate(30deg); opacity:1; } 100% { transform:scale(.2) rotate(70deg); opacity:0; } }
  .linkish { background:none; border:0; color:var(--primary-color); font-size:14px; min-height:40px; padding:0 12px; }

  /* 100% celebration: a warm bloom, twinkling stars and a glowing card. */
  .party { position:fixed; inset:0; z-index:30; display:flex; align-items:center; justify-content:center; cursor:pointer;
    background:radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--hg-glow) 28%, var(--primary-background-color)), color-mix(in srgb, var(--primary-background-color) 88%, transparent) 75%);
    animation:fade .35s ease; transition:opacity .45s ease; }
  .party.leaving { opacity:0; }
  .party-sparks { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
  .party-bloom { position:absolute; left:50%; top:50%; width:min(140vw, 1400px); aspect-ratio:1; border-radius:50%; pointer-events:none;
    transform:translate(-50%,-50%) scale(.2);
    background:radial-gradient(circle, color-mix(in srgb, var(--hg-glow) 70%, transparent) 0%, color-mix(in srgb, var(--hg-glow2) 30%, transparent) 30%, transparent 62%);
    animation:bloom 1.6s cubic-bezier(.2,.8,.2,1) forwards, breathe 2.4s ease-in-out 1.6s infinite alternate; }
  @keyframes bloom { 0% { opacity:0; transform:translate(-50%,-50%) scale(.2); } 40% { opacity:1; } 100% { opacity:.85; transform:translate(-50%,-50%) scale(1); } }
  @keyframes breathe { to { opacity:.55; transform:translate(-50%,-50%) scale(1.08); } }
  .party-card { position:relative; display:flex; flex-direction:column; align-items:center; gap:6px; text-align:center;
    padding:28px 36px; max-width:calc(100% - 32px); border-radius:28px;
    background:var(--card-background-color, #fff);
    border:1px solid color-mix(in srgb, var(--hg-glow) 60%, transparent);
    box-shadow:0 0 0 6px color-mix(in srgb, var(--hg-glow) 18%, transparent), 0 0 60px 10px color-mix(in srgb, var(--hg-glow) 45%, transparent);
    animation:pop .7s cubic-bezier(.2,1.4,.4,1) both .1s; }
  @keyframes pop { from { opacity:0; transform:scale(.6); } }
  .party-sun { width:84px; height:84px; border-radius:50%; display:flex; align-items:center; justify-content:center;
    color:#fff; background:radial-gradient(circle at 35% 30%, #fff3d6, var(--hg-glow) 45%, var(--hg-glow2));
    box-shadow:0 0 24px 6px color-mix(in srgb, var(--hg-glow) 70%, transparent); animation:spin 9s linear infinite; }
  .party-sun ha-icon { --mdc-icon-size:52px; }
  @keyframes spin { to { transform:rotate(360deg); } }
  .party-big { font-size:clamp(56px, 14vw, 96px); font-weight:800; line-height:1; letter-spacing:-.02em; margin-top:8px;
    background:linear-gradient(90deg, var(--hg-glow2), var(--hg-glow), #fff6d8, var(--hg-glow), var(--hg-glow2)); background-size:200% 100%;
    -webkit-background-clip:text; background-clip:text; color:transparent;
    filter:drop-shadow(0 0 14px color-mix(in srgb, var(--hg-glow) 70%, transparent)); animation:shimmer 2.2s linear infinite; }
  @keyframes shimmer { to { background-position:-200% 0; } }
  .party-line { font-size:clamp(20px, 5vw, 26px); font-weight:600; }
  .party-sub { font-size:15px; color:var(--secondary-text-color); }
  .party-tap { font-size:12px; color:var(--secondary-text-color); margin-top:10px; opacity:.8; }
  .party.calm .party-bloom { animation:none; opacity:.8; transform:translate(-50%,-50%) scale(1); }
  .party.calm .party-card, .party.calm .party-sun, .party.calm .party-big { animation:none; }
  .insight-hero { margin-bottom:12px; }
  .hero-head { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:8px; flex-wrap:wrap; }
  .big { font-size:18px; margin-top:2px; } .big b { font-size:34px; }
  .stepper { display:flex; flex-direction:column; align-items:center; gap:2px; font-size:13px; }
  .stepper > div { display:flex; align-items:center; gap:6px; } .stepper b { font-size:22px; min-width:28px; text-align:center; }
  .meter { display:grid; grid-template-columns:84px 1fr 40px 56px; gap:10px; align-items:center; margin:8px 0; font-size:14px; }
  .meter b { text-align:right; } .ms { font-size:12px; }
  .bar span.need { background:var(--primary-color); } .bar span.target { background:var(--hg-glow); }
  .bar span.good { background:var(--hg-fresh); } .bar span.pace { background:var(--hg-due); }
  .verdict { display:flex; gap:10px; align-items:flex-start; margin-top:12px; font-size:15px; line-height:1.4; }
  .verdict ha-icon { flex-shrink:0; --mdc-icon-size:22px; }
  .insight-hero.ok .verdict ha-icon { color:var(--hg-fresh); } .insight-hero.short .verdict ha-icon { color:var(--hg-due); }
  .small-note { font-size:13px; margin-top:8px; }
  .totals + .card { margin-top:12px; }
  .daychart { position:relative; display:flex; align-items:flex-end; gap:4px; height:150px; padding-top:8px; margin-top:8px; }
  .daychart .col { flex:1; height:100%; display:flex; flex-direction:column; justify-content:flex-end; align-items:center; gap:4px; position:relative; z-index:1; }
  .daychart .col span { font-size:11px; color:var(--secondary-text-color); height:14px; }
  .colbar { width:100%; max-width:28px; border-radius:4px 4px 0 0; background:var(--hg-due); min-height:2px; position:relative; }
  .colbar.ok { background:var(--hg-fresh); }
  .colbar i { position:absolute; top:-16px; left:0; right:0; text-align:center; font-style:normal; font-size:11px; color:var(--secondary-text-color); }
  .daychart .ref { position:absolute; left:0; right:0; border-top:2px dashed var(--primary-color); margin-bottom:18px; z-index:2; pointer-events:none; }
  .daychart .ref.target { border-top-color:var(--hg-glow); }
  .daychart .ref span { position:absolute; right:0; top:-18px; font-size:11px; background:var(--card-background-color, #fff); padding:0 4px; border-radius:4px; color:var(--secondary-text-color); }
  .lrow { display:grid; grid-template-columns:minmax(110px, 38%) 1fr 92px; gap:10px; align-items:center; margin:10px 0; font-size:14px; }
  .lrow > span:first-child { display:flex; flex-direction:column; } .lrow .muted { font-size:12px; }
  .lv { text-align:right; white-space:nowrap; display:flex; flex-direction:column; align-items:flex-end; font-size:13px; } .lv b { font-size:15px; }
  .due-t { color:var(--hg-due); }
  .plan { margin:6px 0 0; padding-left:20px; } .plan li { margin:8px 0; line-height:1.4; } .plan .muted { display:block; font-size:13px; }
  .list .row { width:100%; padding:10px 0; }
  @media (prefers-reduced-motion: reduce) {
    .party, .party * { animation-duration:.01ms !important; animation-iteration-count:1 !important; }
    .party-bloom { opacity:.8; transform:translate(-50%,-50%) scale(1); }
  }

  @media (max-width:600px) {
    main { padding:12px; } .grid { grid-template-columns:1fr; gap:10px; } .chore { min-height:96px; }
    .totals { gap:8px; } .stat b { font-size:20px; } .two { grid-template-columns:1fr; }
    :host([card]) main { padding:4px 12px calc(112px + env(safe-area-inset-bottom)); }
    :host([card]) .tabs { padding:8px 4px; gap:6px; } :host([card]) .tabs button { padding:8px 14px; }
  }
  @media (min-width:1000px) { .name { font-size:18px; } }
`;

if (!customElements.get("homeglow-panel")) customElements.define("homeglow-panel", HomeglowPanel);

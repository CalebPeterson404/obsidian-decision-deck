/* Decision Deck — swipe through choice cards in Obsidian (Tinder-style).
 *
 * A card is any note whose frontmatter has:
 *   deck: "<deck name>"        which deck it belongs to
 *   decision: pending          pending | yes | no | later  (the plugin writes this)
 *   card_title: "..."          big text on the card (falls back to the file name)
 *   card_summary: "..."        one or two lines under it
 *   card_kind: "..."           optional small label (e.g. "Update existing skill")
 *   card_order: 1              optional sort key (lower first)
 * Swipe right / ✓ = yes, swipe left / ✕ = no, ↓ / "Later" = later, ⓘ = open the note.
 * Plain JS, no build step. Works on desktop and mobile.
 */
const { Plugin, ItemView, Notice, setIcon } = require("obsidian");

const VIEW_TYPE = "decision-deck-view";
const SWIPE_PX = 90;

function cardsFor(app, deck) {
  const out = [];
  for (const f of app.vault.getMarkdownFiles()) {
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    if (!fm || fm.deck == null) continue;
    if (deck && String(fm.deck) !== deck) continue;
    out.push({ file: f, fm });
  }
  out.sort((a, b) => (Number(a.fm.card_order) || 999999) - (Number(b.fm.card_order) || 999999)
    || a.file.stat.ctime - b.file.stat.ctime);
  return out;
}

function decks(app) {
  const counts = new Map();
  for (const c of cardsFor(app, null)) {
    const d = String(c.fm.deck);
    const e = counts.get(d) || { pending: 0, total: 0 };
    e.total++;
    if (!c.fm.decision || c.fm.decision === "pending") e.pending++;
    counts.set(d, e);
  }
  return [...counts.entries()].sort((a, b) => b[1].pending - a[1].pending || a[0].localeCompare(b[0]));
}

class DeckView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.deck = null;
    this.history = [];          // [{file, prev}] for undo
    this.includeLater = false;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.deck ? `Deck: ${this.deck}` : "Decision Deck"; }
  getIcon() { return "layers"; }

  async onOpen() {
    this.registerEvent(this.app.metadataCache.on("resolved", () => this.renderSoon()));
    this.render();
  }

  renderSoon() {
    if (this.busy) return;
    clearTimeout(this.t);
    this.t = setTimeout(() => this.render(), 150);
  }

  pending() {
    return cardsFor(this.app, this.deck).filter(c => {
      const d = c.fm.decision || "pending";
      return d === "pending" || (this.includeLater && d === "later");
    });
  }

  render() {
    const root = this.contentEl;
    root.empty();
    root.addClass("dd-root");
    if (!this.deck) return this.renderPicker(root);

    const top = root.createDiv("dd-top");
    const back = top.createEl("button", { text: "‹ Decks", cls: "dd-link" });
    back.onclick = () => { this.deck = null; this.history = []; this.render(); };
    const cards = this.pending();
    const all = cardsFor(this.app, this.deck);
    top.createDiv({ cls: "dd-count", text: `${all.length - cards.length}/${all.length} decided` });

    const stage = root.createDiv("dd-stage");
    if (!cards.length) {
      const done = stage.createDiv("dd-done");
      done.createDiv({ text: "🎉 Deck finished", cls: "dd-done-title" });
      const yes = all.filter(c => c.fm.decision === "yes").length;
      const no = all.filter(c => c.fm.decision === "no").length;
      const later = all.filter(c => c.fm.decision === "later").length;
      done.createDiv({ text: `✓ ${yes}   ✕ ${no}   ↓ ${later}` });
      if (later) {
        const b = done.createEl("button", { text: `Review ${later} saved for later`, cls: "dd-btn" });
        b.onclick = () => { this.includeLater = true; this.render(); };
      }
      this.renderBar(root, null);
      return;
    }
    // next card peeking behind
    if (cards[1]) this.renderCard(stage, cards[1], true);
    const card = this.renderCard(stage, cards[0], false);
    this.attachSwipe(card, cards[0]);
    this.renderBar(root, cards[0]);
  }

  renderPicker(root) {
    root.createEl("h3", { text: "Decision Decks" });
    const list = decks(this.app);
    if (!list.length) {
      root.createDiv({ cls: "dd-muted", text: "No decks yet. A card is any note with `deck:` and `decision: pending` in its properties." });
      return;
    }
    for (const [name, c] of list) {
      const row = root.createDiv("dd-deckrow");
      row.createDiv({ cls: "dd-deckname", text: name });
      row.createDiv({ cls: c.pending ? "dd-badge" : "dd-muted", text: c.pending ? `${c.pending} to decide` : "done" });
      row.onclick = () => { this.deck = name; this.includeLater = false; this.history = []; this.render(); };
    }
  }

  renderCard(stage, c, behind) {
    const el = stage.createDiv(behind ? "dd-card dd-behind" : "dd-card");
    if (c.fm.card_kind) el.createDiv({ cls: "dd-kind", text: String(c.fm.card_kind) });
    el.createDiv({ cls: "dd-title", text: String(c.fm.card_title || c.file.basename) });
    if (c.fm.card_summary) el.createDiv({ cls: "dd-summary", text: String(c.fm.card_summary) });
    if (c.fm.decision === "later") el.createDiv({ cls: "dd-muted", text: "saved for later" });
    el.createDiv({ cls: "dd-stamp dd-yes", text: "YES" });
    el.createDiv({ cls: "dd-stamp dd-no", text: "NO" });
    return el;
  }

  renderBar(root, c) {
    const bar = root.createDiv("dd-bar");
    const mk = (icon, label, cls, fn, disabled) => {
      const b = bar.createEl("button", { cls: `dd-round ${cls}`, attr: { "aria-label": label } });
      setIcon(b, icon);
      if (disabled) b.disabled = true; else b.onclick = fn;
    };
    mk("undo-2", "Undo", "dd-undo", () => this.undo(), !this.history.length);
    mk("x", "No", "dd-x", () => this.decide(c, "no", -1), !c);
    mk("info", "More info", "dd-info", () => c && this.app.workspace.getLeaf("tab").openFile(c.file), !c);
    mk("arrow-down", "Later", "dd-later", () => this.decide(c, "later", 0), !c);
    mk("check", "Yes", "dd-check", () => this.decide(c, "yes", 1), !c);
  }

  attachSwipe(el, c) {
    let x0 = null, y0 = 0, dx = 0, id = null;
    el.addEventListener("pointerdown", e => {
      x0 = e.clientX; y0 = e.clientY; dx = 0; id = e.pointerId;
      el.setPointerCapture(id); el.addClass("dd-dragging");
    });
    el.addEventListener("pointermove", e => {
      if (x0 === null || e.pointerId !== id) return;
      dx = e.clientX - x0;
      const dy = e.clientY - y0;
      el.style.transform = `translate(${dx}px, ${dy * 0.2}px) rotate(${dx / 18}deg)`;
      el.toggleClass("dd-show-yes", dx > SWIPE_PX / 2);
      el.toggleClass("dd-show-no", dx < -SWIPE_PX / 2);
    });
    const end = e => {
      if (x0 === null || e.pointerId !== id) return;
      x0 = null; el.removeClass("dd-dragging");
      if (dx > SWIPE_PX) this.decide(c, "yes", 1, el);
      else if (dx < -SWIPE_PX) this.decide(c, "no", -1, el);
      else { el.style.transform = ""; el.removeClass("dd-show-yes"); el.removeClass("dd-show-no"); }
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("dblclick", () => this.app.workspace.getLeaf("tab").openFile(c.file));
  }

  async decide(c, value, dir, el) {
    if (!c || this.busy) return;
    this.busy = true;
    try {
      const card = el || this.contentEl.querySelector(".dd-card:not(.dd-behind)");
      if (card) {
        card.addClass("dd-fly");
        card.style.transform = dir ? `translate(${dir * 600}px, 40px) rotate(${dir * 25}deg)` : "translateY(500px)";
      }
      const prev = c.fm.decision || "pending";
      await this.app.fileManager.processFrontMatter(c.file, fm => {
        fm.decision = value;
        fm.decided = window.moment().format("YYYY-MM-DD");
      });
      this.history.push({ file: c.file, prev });
      await new Promise(r => setTimeout(r, 220));
    } catch (e) {
      new Notice("Decision Deck: couldn't save — " + e.message);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async undo() {
    const h = this.history.pop();
    if (!h) return;
    await this.app.fileManager.processFrontMatter(h.file, fm => {
      fm.decision = h.prev;
      delete fm.decided;
    });
    setTimeout(() => this.render(), 150);
  }
}

module.exports = class DecisionDeckPlugin extends Plugin {
  async onload() {
    this.registerView(VIEW_TYPE, leaf => new DeckView(leaf, this));
    this.addRibbonIcon("layers", "Decision Deck", () => this.open());
    this.addCommand({ id: "open", name: "Open decks", callback: () => this.open() });
  }
  async open() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }
};

// exported for tests
module.exports.cardsFor = cardsFor;
module.exports.decks = decks;

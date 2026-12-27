/* Decision Deck — swipe through choice cards in Obsidian (Tinder-style).
 *
 * A card is any note whose frontmatter has:
 *   deck: "<deck name>"        which deck it belongs to
 *   decision: pending          pending | yes | archived | later  (the plugin writes this; legacy "no" = archived)
 *   card_title: "..."          big text on the card (falls back to the file name)
 *   card_summary: "..."        one or two lines under it
 *   card_kind: "..."           optional small label (e.g. "Update existing skill")
 *   card_rating: 7             optional score badge (shown as 7/10)
 *   card_plain: "..."          optional "In plain words" explanation (shown right under the title)
 *   card_note: "..."           optional reviewer note shown on the card
 *   card_order: 1              optional sort key (lower first)
 * Swipe right / ✓ = yes, swipe left / ✕ = archive (kept for later ideas, never deleted),
 * ↓ = later, ⓘ = open the note, ↶ Back = undo the last swipe.
 * Plain JS, no build step. Works on desktop and mobile.
 */
const { Plugin, ItemView, Notice } = require("obsidian");

const VIEW_TYPE = "decision-deck-view";
const SWIPE_PX = 80;
const isArchived = d => d === "archived" || d === "no";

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
    const e = counts.get(d) || { pending: 0, total: 0, archived: 0 };
    e.total++;
    if (!c.fm.decision || c.fm.decision === "pending") e.pending++;
    if (isArchived(c.fm.decision)) e.archived++;
    counts.set(d, e);
  }
  return [...counts.entries()].sort((a, b) => b[1].pending - a[1].pending || a[0].localeCompare(b[0]));
}

// Obsidian mobile (1.9+) draws a floating toolbar over the bottom of the view.
// Pad the view so the button bar sits above it. Returns the padding applied (px).
const NAVBAR_SEL = ".mobile-navbar, .mobile-toolbar, .mobile-navbar-actions";
const PHONE_FALLBACK_PX = 100;   // used when the toolbar can't be measured
function liftAboveNavbar(root) {
  root.style.paddingBottom = "";
  const body = document.body.classList;
  if (!body.contains("is-mobile")) return 0;
  const r = root.getBoundingClientRect();
  let overlap = 0, found = false;
  for (const nav of document.querySelectorAll(NAVBAR_SEL)) {
    const n = nav.getBoundingClientRect();
    if (!n.height) continue;
    found = true;
    if (r.height && n.top < r.bottom && n.bottom > r.top) overlap = Math.max(overlap, r.bottom - n.top);
  }
  let pad = overlap > 0 ? Math.ceil(overlap) + 12 : 0;
  if ((!found || !r.height) && body.contains("is-phone")) pad = PHONE_FALLBACK_PX;

  if (pad) root.style.paddingBottom = `${pad}px`;
  return pad;
}

// Long cards: shrink the text a little (down to 80%), then let the body scroll with a fade hint.
function fitCard(card) {
  const body = card.querySelector(".dd-body");
  if (!body || !body.clientHeight) return 1;
  let size = 1;
  body.style.fontSize = "";
  while (body.scrollHeight > body.clientHeight + 1 && size > 0.81) {
    size = Math.round((size - 0.05) * 100) / 100;
    body.style.fontSize = `${size}em`;
  }
  const over = body.scrollHeight > body.clientHeight + 1;
  card.toggleClass("dd-overflow", over);
  const atEnd = () => card.toggleClass("dd-at-end", body.scrollTop + body.clientHeight >= body.scrollHeight - 4);
  body.addEventListener("scroll", atEnd, { passive: true }); atEnd();
  return size;
}

// Stop Obsidian mobile's sidebar / back-swipe gestures from seeing touches that start inside el.
// Vertical drags inside a card body that has more text than fits are left alone so it can scroll.
function trapTouches(el) {
  let x0 = 0, y0 = 0, scroller = null, mode = null;
  el.addEventListener("touchstart", e => {
    e.stopPropagation();
    const t = e.touches && e.touches[0];
    x0 = t ? t.clientX : 0; y0 = t ? t.clientY : 0; mode = null;
    const b = e.target.closest ? e.target.closest(".dd-body") : null;
    scroller = b && b.scrollHeight > b.clientHeight + 1 ? b : null;
  }, { passive: true });
  el.addEventListener("touchmove", e => {
    e.stopPropagation();
    const t = e.touches && e.touches[0];
    if (scroller && t && mode === null) {
      const dx = Math.abs(t.clientX - x0), dy = Math.abs(t.clientY - y0);
      if (dx + dy > 6) mode = dy > dx ? "scroll" : "swipe";
    }
    if (mode === "scroll") return;
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  el.addEventListener("touchend", e => { e.stopPropagation(); }, { passive: true });
}

class DeckView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.deck = null;
    this.mode = "swipe";        // swipe | archive | yes
    this.includeLater = false;
  }
  get history() { return this.plugin.history; }   // survives leaving the deck / reopening the view
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.deck ? `Deck: ${this.deck}` : "Decision Deck"; }
  getIcon() { return "layers"; }

  async onOpen() {
    this.registerEvent(this.app.metadataCache.on("resolved", () => this.renderSoon()));
    if (this.registerDomEvent) this.registerDomEvent(window, "resize", () => this.lift());
    this.registerEvent(this.app.workspace.on("layout-change", () => this.lift()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => setTimeout(() => this.lift(), 50)));
    this.render();
  }

  lift() { return liftAboveNavbar(this.contentEl); }
  onResize() { this.lift(); }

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
    requestAnimationFrame(() => this.lift());
    setTimeout(() => this.lift(), 300);   // again after Obsidian finishes laying out the leaf
    if (!this.deck) return this.renderPicker(root);
    const all = cardsFor(this.app, this.deck);
    const archived = all.filter(c => isArchived(c.fm.decision));
    const yes = all.filter(c => c.fm.decision === "yes");

    const top = root.createDiv("dd-top");
    const back = top.createEl("button", { text: "‹ Decks", cls: "dd-link" });
    back.onclick = () => { this.deck = null; this.mode = "swipe"; this.render(); };
    const tabs = top.createDiv("dd-tabs");
    const tab = (label, mode) => {
      const b = tabs.createEl("button", { text: label, cls: "dd-tab" + (this.mode === mode ? " dd-tab-on" : "") });
      b.onclick = () => { this.mode = mode; this.render(); };
    };
    tab("Swipe", "swipe");
    tab(`✓ ${yes.length}`, "yes");
    tab(`Archive ${archived.length}`, "archive");

    if (this.mode === "archive") return this.renderList(root, archived, "Archive",
      "Swiped left. Kept here for future ideas — nothing is deleted.");
    if (this.mode === "yes") return this.renderList(root, yes, "Approved",
      "Swiped right. Ask the Mechanic to apply these.");

    const cards = this.pending();
    root.createDiv({ cls: "dd-count", text: `${all.length - cards.length}/${all.length} decided` });
    const stage = root.createDiv("dd-stage");
    trapTouches(stage);
    if (!cards.length) {
      const done = stage.createDiv("dd-done");
      done.createDiv({ text: "🎉 Deck finished", cls: "dd-done-title" });
      const later = all.filter(c => c.fm.decision === "later").length;
      done.createDiv({ text: `✓ ${yes.length}   Archive ${archived.length}   ↓ ${later}` });
      if (later) {
        const b = done.createEl("button", { text: `Review ${later} saved for later`, cls: "dd-btn" });
        b.onclick = () => { this.includeLater = true; this.render(); };
      }
      this.renderBar(root, null);
      return;
    }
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
      row.onclick = () => { this.deck = name; this.mode = "swipe"; this.includeLater = false; this.render(); };
    }
  }

  renderList(root, cards, title, hint) {
    root.createDiv({ cls: "dd-muted dd-hint", text: hint });
    const list = root.createDiv("dd-list");
    if (!cards.length) list.createDiv({ cls: "dd-muted", text: `${title} is empty.` });
    for (const c of cards) {
      const row = list.createDiv("dd-row");
      const txt = row.createDiv("dd-rowtext");
      const head = txt.createDiv("dd-rowtitle");
      head.createSpan({ text: String(c.fm.card_title || c.file.basename) });
      if (c.fm.card_rating != null) head.createSpan({ cls: "dd-rate-sm", text: ` ${c.fm.card_rating}/10` });
      if (c.fm.card_kind) txt.createDiv({ cls: "dd-kind", text: String(c.fm.card_kind) });
      if (c.fm.card_plain) txt.createDiv({ cls: "dd-rowplain", text: String(c.fm.card_plain) });
      if (c.fm.card_note) txt.createDiv({ cls: "dd-rownote", text: String(c.fm.card_note) });
      txt.onclick = () => this.app.workspace.getLeaf("tab").openFile(c.file);
      const btn = row.createEl("button", { text: "Restore", cls: "dd-restore" });
      btn.onclick = () => this.setDecision(c, "pending");
    }
  }

  renderCard(stage, c, behind) {
    const card = stage.createDiv(behind ? "dd-card dd-behind" : "dd-card");
    const el = card.createDiv("dd-body");   // scrolls when the text is too long for the card
    const head = el.createDiv("dd-head");
    if (c.fm.card_kind) head.createDiv({ cls: "dd-kind", text: String(c.fm.card_kind) });
    if (c.fm.card_rating != null) {
      const r = Number(c.fm.card_rating);
      head.createDiv({ cls: "dd-rate " + (r >= 7 ? "dd-rate-hi" : r >= 4 ? "dd-rate-mid" : "dd-rate-lo"), text: `${c.fm.card_rating}/10` });
    }
    el.createDiv({ cls: "dd-title", text: String(c.fm.card_title || c.file.basename) });
    if (c.fm.card_plain) {
      const pl = el.createDiv("dd-plain");
      pl.createDiv({ cls: "dd-plain-label", text: "In plain words" });
      pl.createDiv({ text: String(c.fm.card_plain) });
    }
    if (c.fm.card_summary) el.createDiv({ cls: "dd-summary", text: String(c.fm.card_summary) });
    if (c.fm.card_note) {
      const n = el.createDiv("dd-note");
      n.createSpan({ cls: "dd-note-label", text: "Mechanic: " });
      n.createSpan({ text: String(c.fm.card_note) });
    }
    if (c.fm.decision === "later") el.createDiv({ cls: "dd-muted", text: "saved for later" });
    card.createDiv({ cls: "dd-stamp dd-yes", text: "YES" });
    card.createDiv({ cls: "dd-stamp dd-no", text: "ARCHIVE" });
    if (!behind) requestAnimationFrame(() => fitCard(card));
    return card;
  }

  renderBar(root, c) {
    const bar = root.createDiv("dd-bar");
    trapTouches(bar);
    const mk = (glyph, label, cls, fn, disabled) => {
      const b = bar.createEl("button", { cls: `dd-round ${cls}`, attr: { "aria-label": label } });
      b.createSpan({ cls: "dd-glyph", text: glyph });
      b.createSpan({ cls: "dd-label", text: label });
      if (disabled) b.disabled = true; else b.onclick = fn;
    };
    mk("↶", "Back", "dd-undo", () => this.undo(), !this.history.length);
    mk("✕", "Archive", "dd-x", () => this.decide(c, "archived", -1), !c);
    mk("ⓘ", "Info", "dd-info", () => c && this.app.workspace.getLeaf("tab").openFile(c.file), !c);
    mk("↓", "Later", "dd-later", () => this.decide(c, "later", 0), !c);
    mk("✓", "Yes", "dd-check", () => this.decide(c, "yes", 1), !c);
  }

  attachSwipe(el, c) {
    let x0 = null, y0 = 0, dx = 0, id = null;
    el.addEventListener("pointerdown", e => {
      x0 = e.clientX; y0 = e.clientY; dx = 0; id = e.pointerId;
      try { el.setPointerCapture(id); } catch (_) {}
      el.addClass("dd-dragging");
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
      else if (dx < -SWIPE_PX) this.decide(c, "archived", -1, el);
      else { el.style.transform = ""; el.removeClass("dd-show-yes"); el.removeClass("dd-show-no"); }
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("dblclick", () => this.app.workspace.getLeaf("tab").openFile(c.file));
  }

  async setDecision(c, value) {
    const prev = c.fm.decision || "pending";
    await this.app.fileManager.processFrontMatter(c.file, fm => {
      fm.decision = value;
      if (value === "pending") delete fm.decided; else fm.decided = window.moment().format("YYYY-MM-DD");
    });
    this.history.push({ file: c.file, prev });
    if (this.history.length > 50) this.history.shift();
    setTimeout(() => this.render(), 150);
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
      if (this.history.length > 50) this.history.shift();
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
      if (h.prev === "pending") delete fm.decided;
    });
    new Notice("Undid last swipe");
    setTimeout(() => this.render(), 150);
  }
}

module.exports = class DecisionDeckPlugin extends Plugin {
  async onload() {
    this.history = [];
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
module.exports.fitCard = fitCard;

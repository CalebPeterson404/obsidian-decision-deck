const { JSDOM } = require("jsdom");
const Module = require("module");
const assert = require("assert");
const dom = new JSDOM("<!doctype html><body></body>");
global.window = dom.window; global.document = dom.window.document;
window.moment = () => ({ format: () => "2026-12-26" });
global.requestAnimationFrame = f => setTimeout(f, 0);
const P = dom.window.HTMLElement.prototype;
P.createDiv = function (o) { return this.createEl("div", typeof o === "string" ? { cls: o } : o); };
P.createEl = function (tag, o = {}) {
  const e = document.createElement(tag);
  if (typeof o === "string") o = { cls: o };
  if (o.cls) e.className = o.cls; if (o.text) e.textContent = o.text;
  for (const [k, v] of Object.entries(o.attr || {})) e.setAttribute(k, v);
  this.appendChild(e); return e;
};
P.createSpan = function (o) { return this.createEl("span", o); };
P.empty = function () { this.innerHTML = ""; };
P.addClass = function (c) { this.classList.add(c); };
P.removeClass = function (c) { this.classList.remove(c); };
P.toggleClass = function (c, v) { this.classList.toggle(c, v); };
P.setPointerCapture = () => {};

// fake vault
const files = [
  { basename: "a", stat: { ctime: 1 }, fm: { deck: "Skill Review", decision: "pending", card_title: "hermes-agent", card_summary: "Add X", card_order: 2, card_rating: 8, card_note: "Worth it", card_plain: "Simple words" } },
  { basename: "b", stat: { ctime: 2 }, fm: { deck: "Skill Review", decision: "pending", card_title: "New: reel-digest", card_order: 1 } },
  { basename: "c", stat: { ctime: 3 }, fm: { deck: "Other", decision: "yes" } },
  { basename: "d", stat: { ctime: 4 }, fm: null },
];
const opened = [];
const app = {
  vault: { getMarkdownFiles: () => files },
  metadataCache: { getFileCache: f => ({ frontmatter: f.fm }), on: () => ({}) },
  fileManager: { processFrontMatter: async (f, fn) => fn(f.fm) },
  workspace: { on: () => ({}), getLeaf: () => ({ openFile: f => opened.push(f.basename) }) },
};
class ItemView { constructor(leaf) { this.leaf = leaf; this.app = app; this.contentEl = document.createElement("div"); document.body.appendChild(this.contentEl); } registerEvent() {} }
const origLoad = Module._load;
Module._load = function (req, ...a) {
  if (req === "obsidian") return { Plugin: class {}, ItemView, Notice: class { constructor(m) { console.log("NOTICE", m); } }, setIcon: (el, i) => el.setAttribute("data-icon", i) };
  return origLoad.call(this, req, ...a);
};
const mod = require(process.argv[2]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  assert.deepStrictEqual(mod.decks(app).map(d => [d[0], d[1].pending]), [["Skill Review", 2], ["Other", 0]]);
  // instantiate the view via the plugin's registerView callback
  let factory; const p = new mod(); p.app = app;
  p.registerView = (t, f) => (factory = f); p.addRibbonIcon = () => {}; p.addCommand = () => {};
  await p.onload();
  const v = factory({});
  await v.onOpen();
  const q = s => v.contentEl.querySelector(s);
  assert(q(".dd-deckrow"), "picker shows decks");
  q(".dd-deckrow").onclick();
  assert.strictEqual(q(".dd-card:not(.dd-behind) .dd-title").textContent, "New: reel-digest", "card_order respected");
  assert.strictEqual(q(".dd-count").textContent, "0/2 decided");
  q(".dd-info").onclick(); assert.deepStrictEqual(opened, ["b"], "info opens note");
  // swipe right on top card
  const card = q(".dd-card:not(.dd-behind)");
  const ev = (t, x) => { const e = new dom.window.MouseEvent(t, { clientX: x, clientY: 0 }); e.pointerId = 1; card.dispatchEvent(e); };
  ev("pointerdown", 100); ev("pointermove", 260); assert(card.classList.contains("dd-show-yes")); ev("pointerup", 260);
  await sleep(300);
  assert.strictEqual(files[1].fm.decision, "yes"); assert.strictEqual(files[1].fm.decided, "2026-12-26");
  assert.strictEqual(q(".dd-card:not(.dd-behind) .dd-title").textContent, "hermes-agent");
  // small drag snaps back, no decision
  const c2 = q(".dd-card:not(.dd-behind)");
  const ev2 = (t, x) => { const e = new dom.window.MouseEvent(t, { clientX: x, clientY: 0 }); e.pointerId = 2; c2.dispatchEvent(e); };
  ev2("pointerdown", 100); ev2("pointermove", 140); ev2("pointerup", 140);
  await sleep(50); assert.strictEqual(files[0].fm.decision, "pending");
  // button: later
  q(".dd-later").onclick(); await sleep(300);
  assert.strictEqual(files[0].fm.decision, "later");
  assert(q(".dd-done"), "deck finished screen");
  assert(/↓ 1/.test(q(".dd-done").textContent));
  // undo restores
  q(".dd-undo").onclick(); await sleep(250);
  assert.strictEqual(files[0].fm.decision, "pending"); assert.strictEqual(files[0].fm.decided, undefined);
  q(".dd-x").onclick(); await sleep(300);
  assert.strictEqual(files[0].fm.decision, "archived");
  // archive tab lists it, restore brings it back
  [...v.contentEl.querySelectorAll(".dd-tab")].find(b => b.textContent.startsWith("Archive")).onclick();
  assert(/hermes-agent/.test(q(".dd-list").textContent) && /8\/10/.test(q(".dd-list").textContent) && /Worth it/.test(q(".dd-list").textContent));
  q(".dd-restore").onclick(); await sleep(250);
  assert.strictEqual(files[0].fm.decision, "pending");
  // back (undo) undoes the restore; history survives leaving the deck
  q(".dd-link").onclick(); q(".dd-deckrow").onclick();
  q(".dd-undo").onclick(); await sleep(250);
  assert.strictEqual(files[0].fm.decision, "archived");
  // rating + note render on the card, touch on stage does not bubble
  files[0].fm.decision = "pending"; v.mode = "swipe"; v.render();
  assert.strictEqual(q(".dd-card:not(.dd-behind) .dd-rate").textContent, "8/10");
  assert(/Worth it/.test(q(".dd-card:not(.dd-behind) .dd-note").textContent));
  assert(/Simple words/.test(q(".dd-card:not(.dd-behind) .dd-plain").textContent));
  let bubbled = false; v.contentEl.addEventListener("touchmove", () => { bubbled = true; });
  const tm = new dom.window.Event("touchmove", { bubbles: true, cancelable: true });
  q(".dd-card:not(.dd-behind)").dispatchEvent(tm);
  assert(!bubbled && tm.defaultPrevented, "touchmove trapped");
  // long card: text shrinks to 80%, then the body scrolls; vertical drags scroll, sideways drags still swipe
  const cardEl = q(".dd-card:not(.dd-behind)"), body = cardEl.querySelector(".dd-body");
  assert(body && body.querySelector(".dd-title"), "card content lives in .dd-body");
  Object.defineProperty(body, "clientHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(body, "scrollHeight", { configurable: true, get: () => 400 * 1.6 * (parseFloat(body.style.fontSize) || 1) });
  assert.strictEqual(mod.fitCard(cardEl), 0.8); assert(cardEl.classList.contains("dd-overflow"));
  const touch = (type, x, y, target) => { const e = new dom.window.Event(type, { bubbles: true, cancelable: true });
    e.touches = [{ clientX: x, clientY: y }]; target.dispatchEvent(e); return e; };
  const title = body.querySelector(".dd-title");
  touch("touchstart", 100, 100, title);
  assert(!touch("touchmove", 102, 140, title).defaultPrevented, "vertical drag scrolls long card");
  touch("touchstart", 100, 100, title);
  assert(touch("touchmove", 140, 102, title).defaultPrevented, "sideways drag still swipes");
  Object.defineProperty(body, "scrollHeight", { configurable: true, get: () => 300 });
  assert.strictEqual(mod.fitCard(cardEl), 1); assert(!cardEl.classList.contains("dd-overflow"), "short card unchanged");
  touch("touchstart", 100, 100, title);
  assert(touch("touchmove", 102, 140, title).defaultPrevented, "short card: vertical drag trapped");
  // legacy "no" counts as archived
  files[0].fm.decision = "no"; v.render();
  assert(/Archive 1/.test([...v.contentEl.querySelectorAll(".dd-tab")].map(b => b.textContent).join()));
  // mobile floating navbar: view gets padded so the button bar sits above it
  document.body.classList.add("is-mobile");
  const nav = document.body.createDiv("mobile-navbar");
  v.contentEl.getBoundingClientRect = () => ({ top: 0, bottom: 800, height: 800 });
  nav.getBoundingClientRect = () => ({ top: 720, bottom: 780, height: 60 });
  assert.strictEqual(v.lift(), 92); assert.strictEqual(v.contentEl.style.paddingBottom, "92px");
  nav.getBoundingClientRect = () => ({ top: 820, bottom: 880, height: 60 });
  assert.strictEqual(v.lift(), 0); assert.strictEqual(v.contentEl.style.paddingBottom, "");
  // phone where the toolbar can't be found: fixed fallback padding
  nav.remove(); document.body.classList.add("is-phone");
  assert.strictEqual(v.lift(), 100); assert.strictEqual(v.contentEl.style.paddingBottom, "100px");
  document.body.classList.remove("is-phone");
  document.body.classList.remove("is-mobile");
  console.log("ALL PASS", JSON.stringify(files.map(f => f.fm && f.fm.decision)));
})().catch(e => { console.error("FAIL", e); process.exit(1); });

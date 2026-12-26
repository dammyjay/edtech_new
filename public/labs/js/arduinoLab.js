// Arduino Lab.
//
// Phase 1 (services/arduinoCompileService.js) proved a real sketch compiles
// server-side to a real .hex. Phase 2 proved that .hex can be *executed*,
// for real, in the browser (avr8js). Phase 3 (the circuit-builder section
// below) replaced the old do-nothing drag/drop with real component graphics
// (@wokwi/elements) and real click-and-drag wiring between actual pins —
// but purely as a visual/data model; nothing read the wires yet. Phase 4
// (the "Peripheral wiring" section, further down) is what closes that gap:
// it walks whatever a student actually wired, maps each connection to a
// real AVR port+bit, and drives the running sketch's live GPIO state
// straight into the component's own visual property (an LED's `value`, a
// buzzer's `hasSignal`) — and the other direction too, for a pushbutton's
// clicks driving an input pin. A Serial Monitor panel shows Serial.print
// output the same way, via avr8js's USART peripheral.

// Set when this editor was opened from a lesson's "Lab Task" tab via
// ?labId=&lessonId= — scopes the project to that specific task instead of
// the student's freeform playground project, and changes what Submit does
// on success. Same convention as webLab.js/blocklyLab.js's own
// LESSON_LAB_ID/LESSON_ID_FOR_LAB constants.
const LESSON_LAB_ID = new URLSearchParams(window.location.search).get("labId");
const LESSON_ID_FOR_LAB = new URLSearchParams(window.location.search).get("lessonId");
// Set when switching to/opening a specific one of the student's own
// (possibly several — see public/labs/js/labProjectBar.js) freeform
// projects via ?projectId=, instead of just loading whichever one was
// most recently worked on (initArduinoProject's default).
const PROJECT_ID_FROM_URL = new URLSearchParams(window.location.search).get("projectId");
// Read-only "open someone else's published project to actually run it"
// mode — set by the gallery/admin-moderation "Open in Simulator" link
// (?viewProjectId=<id>, no ownership required, see GET /labs/project/
// view/:id). currentProjectId stays null the whole time this is set, which
// is what actually disables save/submit/publish (both saveProject() and
// the submit handler already bail out when it's falsy) — hiding those
// buttons in the DOM (views/labs/arduino/editor.ejs) is the other half.
const VIEW_PROJECT_ID = new URLSearchParams(window.location.search).get("viewProjectId");

const canvas = document.getElementById("circuitCanvas");

// ---------------------------------------------------------------------
// Circuit builder — component placement
// ---------------------------------------------------------------------

// Placed components live inside #canvasViewport (which the pan/zoom
// transform below is applied to), not directly in #circuitCanvas — the
// wire overlay stays a separate, untransformed sibling covering the same
// area (see "Pan & zoom" further down for why: it lets every pin/wire
// position keep using plain screen-space getBoundingClientRect() math,
// completely unaffected by whatever the current pan/zoom is).
const canvasViewport = document.getElementById("canvasViewport");
const wireOverlay = document.getElementById("wireOverlay");
const canvasHint = document.getElementById("circuitCanvasHint");
const SVG_NS = "http://www.w3.org/2000/svg";

let componentCounter = 0;
let wireCounter = 0;
const placedComponents = new Map(); // id -> { id, tag, el }
const pinCircles = new Map(); // "componentId::pinName" -> <circle>
const wires = []; // { id, from: {componentId, pin}, to: {componentId, pin} }

// Read-mostly bridge for the 3D View (public/labs/js/arduino3d.js, an ES
// module that can't see this classic script's top-level consts by name in
// every browser reliably). The 3D scene only READS live visual state the
// bindings below already write onto each part's element (servo.angle,
// led.value, buzzer.hasSignal, stepper.angle) and WRITES sensor inputs the
// exact way the selection toolbar does (comp.sensorValue /
// comp.sensorTriggered + a "sensor-value-change" event) — so no simulation
// code needs to know the 3D view exists.
// The student's own 3D model ("My Model" builder in arduino3d.js) — plain
// JSON, saved INSIDE the circuit snapshot (serializeCircuit/restoreCircuit)
// so it autosaves, reloads, submits, exports and undoes with the project
// exactly like the circuit does, with no backend change.
let model3d = null;
window.ArduinoLabBridge = {
  getComponents: () => [...placedComponents.values()],
  refreshToolbar: () => {
    try { renderSelectionToolbar(); } catch (_) { /* toolbar not ready yet */ }
  },
  getModel: () => (model3d ? JSON.parse(JSON.stringify(model3d)) : null),
  // withHistory: snapshot for undo first (call once per discrete edit or
  // at the START of a drag, never on every pointermove).
  setModel: (model, withHistory) => {
    if (withHistory) recordHistory();
    model3d = model ? JSON.parse(JSON.stringify(model)) : null;
    scheduleAutoSave();
  },
  // The 3D model is part of the circuit snapshot, so the lab's own
  // undo/redo covers every 3D edit too.
  isRunning: () => !!simState,
  // The circuit as laid out on the canvas, in unzoomed canvas pixels, for
  // the 3D Circuit scene: each part's box/rotation/pin points, and each
  // wire's route sampled along the same path the canvas draws.
  getLayout: () => {
    const cr = canvas.getBoundingClientRect();
    const z = viewZoom || 1;
    const comps = [...placedComponents.values()].map((c) => {
      const r = c.el.getBoundingClientRect();
      const pins = {};
      for (const p of c.el.pinInfo || []) {
        const o = orientedPinOffset(c, p, r.width, r.height);
        pins[p.name] = { x: (r.left - cr.left + o.x) / z, y: (r.top - cr.top + o.y) / z, nx: p.x, ny: p.y };
      }
      return { id: c.id, tag: c.tag, comp: c, el: c.el, x: (r.left - cr.left) / z, y: (r.top - cr.top) / z, w: r.width / z, h: r.height / z, rotation: c.rotation || 0, flipped: !!c.flipped, pins };
    });
    const out = [];
    const tmp = document.createElementNS(SVG_NS, "path");
    tmp.setAttribute("visibility", "hidden");
    wireOverlay.appendChild(tmp);
    for (const w of wires) {
      const from = getPinCanvasPos(w.from.componentId, w.from.pin);
      const to = getPinCanvasPos(w.to.componentId, w.to.pin);
      if (!from || !to) continue;
      tmp.setAttribute("d", wirePath(from, to, w.waypoints));
      const len = tmp.getTotalLength();
      const n = Math.max(2, Math.min(80, Math.ceil(len / (12 * z))));
      const points = [];
      for (let i = 0; i <= n; i++) { const p = tmp.getPointAtLength((len * i) / n); points.push({ x: p.x / z, y: p.y / z }); }
      out.push({ from: w.from, to: w.to, color: w.color || DEFAULT_WIRE_COLOR, points });
    }
    tmp.remove();
    return { comps, wires: out };
  },
  // Cheap fingerprint of positions/wires: the 3D Circuit rebuilds when it changes.
  getLayoutSignature: () =>
    [...placedComponents.values()].map((c) => c.id + c.tag + c.el.style.left + c.el.style.top + (c.rotation || 0) + (c.flipped ? "f" : "")).join("|") +
    "#" + wires.map((w) => w.from.componentId + w.from.pin + w.to.componentId + w.to.pin + (w.color || "") + JSON.stringify(w.waypoints || [])).join("|") +
    "#" + wireRoutingMode,
  undo: () => undoCircuit(),
  redo: () => redoCircuit(),
};

// Dragging a part from the palette onto the canvas — deliberately built
// on Pointer Events (fires uniformly for mouse, touch, and pen) instead
// of the native HTML5 Drag and Drop API (dragstart/dragover/drop): that
// API has no touch support at all on iOS Safari and is inconsistent
// elsewhere on mobile, which is exactly why the whole lab was unusable
// by touch — this one implementation covers both input types instead of
// needing two separate code paths.
let paletteDragState = null; // { tag, ghost }

document.querySelectorAll(".component[data-type]").forEach((card) => {
  card.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return; // left mouse button only; every touch/pen contact reports button 0
    if (e.target.closest(".component-tut-btn")) return; // the 📘 Tutorial button, not a drag
    const tag = card.dataset.type;
    if (!tag) return;
    e.preventDefault();

    // A floating copy of the card follows the pointer so there's a clear
    // "carrying this part" visual on touch, where there's no native
    // drag ghost image the way desktop drag-and-drop provides for free.
    const ghost = card.cloneNode(true);
    ghost.classList.add("palette-drag-ghost");
    ghost.style.width = card.offsetWidth + "px";
    document.body.appendChild(ghost);
    positionGhost(ghost, e.clientX, e.clientY);

    paletteDragState = { tag, ghost };
    lastPaletteDragY = e.clientY;
    paletteAutoScrollInterval = setInterval(runPaletteAutoScrollTick, 16);
    document.addEventListener("pointermove", onPaletteDragMove);
    document.addEventListener("pointerup", onPaletteDragEnd);
  });
});

function positionGhost(ghost, clientX, clientY) {
  ghost.style.left = clientX - ghost.offsetWidth / 2 + "px";
  ghost.style.top = clientY - ghost.offsetHeight / 2 + "px";
}

// How close to the top/bottom viewport edge a drag needs to get before
// the page auto-scrolls — without this, on a short/mobile viewport
// where the palette and the canvas aren't both visible at once (very
// possible once scrolled: found via testing that they genuinely can't
// fit together on a real tablet-height screen), a card and its drop
// target could never both be reachable within one continuous touch
// gesture — there's no other way to scroll mid-drag.
const AUTOSCROLL_EDGE_PX = 70;
const AUTOSCROLL_SPEED = 14;
let paletteAutoScrollInterval = null;
let lastPaletteDragY = null;

function onPaletteDragMove(e) {
  if (!paletteDragState) return;
  positionGhost(paletteDragState.ghost, e.clientX, e.clientY);
  lastPaletteDragY = e.clientY;
}

// Runs on a fixed interval (not per pointermove) so holding the finger
// steady near an edge keeps scrolling — a real finger held still, or a
// simulated one at the exact same coordinate, generates no further
// pointermove events at all, so tying this to pointermove alone would
// only scroll while the finger is ALSO actively wiggling.
function runPaletteAutoScrollTick() {
  if (lastPaletteDragY === null) return;
  // document.body specifically — not window.scrollBy/scrollingElement,
  // which both resolve to documentElement (<html>) here. This page's
  // base stylesheet sets `overflow: auto` on BOTH html and body, and in
  // the stacked mobile layout BODY ends up as the element that actually
  // scrolls (confirmed via testing: html's own scrollHeight matched the
  // viewport exactly — nothing to scroll there — while body's didn't,
  // and setting body.scrollTop directly moved the page; scrollingElement
  // is supposed to name whichever one is real, but resolves to html
  // unconditionally in standards mode regardless of which one actually
  // has the overflow, so it isn't reliable for this specific page).
  const scroller = document.body;
  if (lastPaletteDragY < AUTOSCROLL_EDGE_PX) {
    scroller.scrollTop -= AUTOSCROLL_SPEED;
  } else if (lastPaletteDragY > window.innerHeight - AUTOSCROLL_EDGE_PX) {
    scroller.scrollTop += AUTOSCROLL_SPEED;
  }
}

async function onPaletteDragEnd(e) {
  document.removeEventListener("pointermove", onPaletteDragMove);
  document.removeEventListener("pointerup", onPaletteDragEnd);
  clearInterval(paletteAutoScrollInterval);
  paletteAutoScrollInterval = null;
  lastPaletteDragY = null;
  if (!paletteDragState) return;
  const { tag, ghost } = paletteDragState;
  paletteDragState = null;
  ghost.remove();

  const canvasRect = canvas.getBoundingClientRect();
  const droppedOnCanvas =
    e.clientX >= canvasRect.left && e.clientX <= canvasRect.right && e.clientY >= canvasRect.top && e.clientY <= canvasRect.bottom;
  if (!droppedOnCanvas) return; // released over the palette/topbar/etc — cancel, same as a native drag released outside a drop target
  // The breadboard is the one draggable type that isn't a real @wokwi/
  // elements custom element (see "Breadboard" below), so it's exempt
  // from the "is the CDN bundle actually loaded" check every other tag
  // needs.
  // A synthetic catalog tag (e.g. "wokwi-lcd1602-i2c") isn't itself a
  // registered custom element — SYNTHETIC_COMPONENT_VARIANTS maps it to
  // the real one placeComponent() actually creates — so this has to
  // check THAT tag's registration, not the synthetic one, or every drop
  // of a synthetic-tag part silently no-ops right here.
  const realTagForCheck = SYNTHETIC_COMPONENT_VARIANTS[tag]?.realTag || tag;
  if (tag !== "custom-breadboard" && !customElements.get(realTagForCheck)) return;

  // Convert the drop's screen position into #canvasViewport's own local
  // (pre-transform) coordinate space — undo the pan, then undo the zoom.
  const localX = (e.clientX - canvasRect.left - viewPanX) / viewZoom;
  const localY = (e.clientY - canvasRect.top - viewPanY) / viewZoom;
  recordHistory(); // before the change — undo goes back to "not placed yet"
  await placeComponent(tag, localX, localY);
  scheduleAutoSave();
}

// Filters the palette by label text as the student types — hides both
// non-matching cards and any category heading left with nothing visible
// under it (relies on each heading's matching cards being its immediate
// following siblings, which is how the palette markup is laid out).
document.getElementById("componentSearch")?.addEventListener("input", (e) => {
  const query = e.target.value.trim().toLowerCase();
  document.querySelectorAll(".component").forEach((card) => {
    const matches = !query || card.textContent.trim().toLowerCase().includes(query);
    card.hidden = !matches;
  });
  document.querySelectorAll(".component-category").forEach((heading) => {
    let sibling = heading.nextElementSibling;
    let anyVisible = false;
    while (sibling && sibling.classList.contains("component")) {
      if (!sibling.hidden) anyVisible = true;
      sibling = sibling.nextElementSibling;
    }
    heading.hidden = !anyVisible;
  });
});

// The palette is admin-curated data now (any @wokwi/elements tag can be
// added from /admin/arduino-components), not a fixed hand-authored list
// — a per-tag CSS scale rule (the old approach) would mean every newly
// added part needs a matching code change just to render at a sane size
// in its 56x44 preview box, which is exactly how the DHT22 preview
// shipped badly oversized before this existed. Measures each card's
// real part at its native (unscaled) size and sets its own inline scale
// instead — works for any tag automatically, present or future.
async function autoScalePreviews() {
  const PADDING = 6;
  for (const preview of document.querySelectorAll(".component-preview")) {
    const el = preview.firstElementChild;
    if (!el) continue;
    if (el.updateComplete) await el.updateComplete; // Lit components render asynchronously — measuring too early can catch a zero-size box
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const availableW = preview.clientWidth - PADDING;
    const availableH = preview.clientHeight - PADDING;
    // Capped at 1 — shrink an oversized part down to fit, but never
    // magnify one that's already smaller than the box (matches every
    // hand-picked scale factor this replaces, none of which exceeded 1).
    const scale = Math.min(availableW / rect.width, availableH / rect.height, 1);
    el.style.transform = `scale(${scale})`;
  }
}
autoScalePreviews();

// ---------------------------------------------------------------------
// Breadboard
// ---------------------------------------------------------------------
//
// @wokwi/elements has no breadboard at all — every other part in this
// lab is one of theirs, this is the one thing drawn and modeled from
// scratch. It's built as "just another placed component": a plain <div>
// holding a hand-built SVG, given a `.pinInfo` array exactly like a real
// wokwi element's, so the entire existing pin/wire/render machinery above
// needs zero special-casing to treat its 420 holes as clickable pins.
// The one thing that IS genuinely new: a hole's `node` — several holes
// share one electrical node (a whole power rail; 5 holes in one column),
// which is what makes this a real breadboard instead of 420 unrelated
// pins. See "Connectivity" further down for how that's resolved.
// This grid's pitch was originally picked arbitrarily (20px) rather than
// measured against anything — confirmed live against the real
// @wokwi/elements library (loaded unmodified, not a copy) that every
// part's own pin spacing is authored in real-world terms at ~10px per
// 0.1" hole, not 20: the Arduino Uno's own standardized header pins
// land ~9.5-10px apart consecutively, and the HC-SR04's 4 legs
// (VCC/TRIG/ECHO/GND) land at EXACTLY 10px increments. A 20px grid was
// twice as wide as every real part's own leads, so only every OTHER
// leg of a multi-pin part could ever land near a hole at all — this
// was the actual root cause behind "a 4-pin part only snaps 2 holes"
// (the earlier effectiveSnapPx() fix addressed a real but secondary
// zoom-scaling bug on top of this one; this is the deeper, structural
// fix). Real breadboards are also a SQUARE 0.1" grid in both
// directions — row pitch below is now 10 to match, not the old
// mismatched 16.
const BB_COLS = 30;
const BB_COL_SPACING = 10;
const BB_LEFT_MARGIN = 20;
const BB_WIDTH = BB_LEFT_MARGIN * 2 + (BB_COLS - 1) * BB_COL_SPACING;
const BB_HEIGHT = 200;
const BB_ROW_Y = {
  railTopPlus: 10, railTopMinus: 20,
  a: 40, b: 50, c: 60, d: 70, e: 80,
  f: 110, g: 120, h: 130, i: 140, j: 150,
  railBottomPlus: 170, railBottomMinus: 180,
};

function buildBreadboardPinInfo() {
  const pins = [];
  for (let n = 0; n < BB_COLS; n++) {
    const x = BB_LEFT_MARGIN + n * BB_COL_SPACING;
    pins.push({ name: `railTP-${n}`, x, y: BB_ROW_Y.railTopPlus, node: "rail-top-plus" });
    pins.push({ name: `railTM-${n}`, x, y: BB_ROW_Y.railTopMinus, node: "rail-top-minus" });
    for (const row of ["a", "b", "c", "d", "e"]) {
      pins.push({ name: `${row}${n}`, x, y: BB_ROW_Y[row], node: `col-${n}-top` });
    }
    for (const row of ["f", "g", "h", "i", "j"]) {
      pins.push({ name: `${row}${n}`, x, y: BB_ROW_Y[row], node: `col-${n}-bottom` });
    }
    pins.push({ name: `railBP-${n}`, x, y: BB_ROW_Y.railBottomPlus, node: "rail-bottom-plus" });
    pins.push({ name: `railBM-${n}`, x, y: BB_ROW_Y.railBottomMinus, node: "rail-bottom-minus" });
  }
  return pins;
}

function buildBreadboardSvg(pins) {
  const holes = pins.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="1.6" fill="#8a8370"/>`).join("");
  const railX1 = BB_LEFT_MARGIN - 8;
  const railX2 = BB_WIDTH - BB_LEFT_MARGIN + 8;
  return `<svg width="${BB_WIDTH}" height="${BB_HEIGHT}" viewBox="0 0 ${BB_WIDTH} ${BB_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${BB_WIDTH}" height="${BB_HEIGHT}" rx="8" fill="#f0ead8" stroke="#c9c0a0" stroke-width="1.5"/>
    <line x1="${railX1}" y1="${BB_ROW_Y.railTopPlus}" x2="${railX2}" y2="${BB_ROW_Y.railTopPlus}" stroke="#d9534f" stroke-width="2"/>
    <line x1="${railX1}" y1="${BB_ROW_Y.railTopMinus}" x2="${railX2}" y2="${BB_ROW_Y.railTopMinus}" stroke="#337ab7" stroke-width="2"/>
    <line x1="${railX1}" y1="${BB_ROW_Y.railBottomPlus}" x2="${railX2}" y2="${BB_ROW_Y.railBottomPlus}" stroke="#d9534f" stroke-width="2"/>
    <line x1="${railX1}" y1="${BB_ROW_Y.railBottomMinus}" x2="${railX2}" y2="${BB_ROW_Y.railBottomMinus}" stroke="#337ab7" stroke-width="2"/>
    <line x1="0" y1="${BB_HEIGHT / 2}" x2="${BB_WIDTH}" y2="${BB_HEIGHT / 2}" stroke="#c9c0a0" stroke-width="1" stroke-dasharray="4,3"/>
    ${holes}
  </svg>`;
}

// A plain div standing in for a Lit custom element — gets the same
// `.pinInfo` and `.updateComplete` shape placeComponent() already expects
// from every real @wokwi/elements part, so it slots into that function
// (and everything downstream of it) without a special code path.
function createBreadboardElement() {
  const el = document.createElement("div");
  el.innerHTML = buildBreadboardSvg(buildBreadboardPinInfo());
  el.style.width = BB_WIDTH + "px";
  el.style.height = BB_HEIGHT + "px";
  el.style.lineHeight = "0"; // an inline-block wrapping an <svg> otherwise leaves a few px of text-baseline gap
  el.pinInfo = buildBreadboardPinInfo();
  el.updateComplete = Promise.resolve();
  return el;
}

// Catalog tags that aren't real @wokwi/elements custom element names —
// each maps to a real element tag plus an attribute that switches it to
// a different pinout the element itself already supports (confirmed in
// its own source: LCD1602Element/LCD2004Element's `pins` property
// accepts 'full' (the default 16-pin parallel header) or 'i2c' (the
// 4-pin GND/VCC/SDA/SCL backpack) — same physical screen, same overall
// footprint, just a different header). Kept distinct from the real tag
// in comp.tag (not just an attribute toggled after placement) so every
// other tag-keyed thing in this file — bindComponentsToSimulation's
// dispatch, the admin catalog, save/restore, duplicateComponent — can
// treat "I2C LCD" as the clearly different thing it electrically is
// (4 wires instead of 6-10, a different library, a different protocol)
// without needing its own parallel set of special cases everywhere.
const SYNTHETIC_COMPONENT_VARIANTS = {
  "wokwi-lcd1602-i2c": { realTag: "wokwi-lcd1602", pins: "i2c" },
  "wokwi-lcd2004-i2c": { realTag: "wokwi-lcd2004", pins: "i2c" },
};

// `explicitId` is only passed when rebuilding a circuit from a saved
// snapshot (restoreCircuit, below — used by both project load and
// undo/redo) — keeping the same ids across a rebuild is what lets the
// snapshot's wires (which reference componentId) still resolve
// correctly, instead of needing an old-id -> new-id remap step.
async function placeComponent(tag, x, y, explicitId) {
  const variant = SYNTHETIC_COMPONENT_VARIANTS[tag];
  const realTag = variant ? variant.realTag : tag;
  const el = tag === "custom-breadboard" ? createBreadboardElement() : document.createElement(realTag);
  if (variant) el.pins = variant.pins;
  el.classList.add("placed-component");
  el.style.position = "absolute";
  el.style.left = x + "px";
  el.style.top = y + "px";

  let id;
  if (explicitId) {
    id = explicitId;
    const num = parseInt(String(explicitId).replace(/\D/g, ""), 10);
    if (!isNaN(num)) componentCounter = Math.max(componentCounter, num);
  } else {
    id = "comp-" + ++componentCounter;
  }
  el.dataset.componentId = id;
  canvasViewport.appendChild(el);

  // A breadboard always defaults to the very back of the stack — on a
  // fresh placement (dropping one AFTER other parts already exist is
  // easy to do while experimenting) and, just as importantly, on EVERY
  // project load too: this was originally gated to skip restoreCircuit
  // (on the reasoning that a reload should never second-guess a z-order
  // the user actually chose), but every project already saved predates
  // this feature entirely — their saved order is just whatever order
  // parts happened to be added in, not a deliberate choice, and
  // reproducing it faithfully reproduced the exact bug this exists to
  // fix (reported live: an old project reloading with the breadboard
  // back on top of its own components). There's no real case for
  // wanting a breadboard in front of anything placed on it, so this
  // now always applies, reload included — bringToFront/sendToBack
  // still work on every OTHER component exactly as before; this is
  // breadboard-specific.
  if (tag === "custom-breadboard" && canvasViewport.firstChild !== el) {
    canvasViewport.insertBefore(el, canvasViewport.firstChild);
  }

  // Lit components render asynchronously — pinInfo itself doesn't need
  // this (it's a plain getter off property defaults), but
  // getBoundingClientRect() below does: before first render a freshly
  // created custom element can report a zero-size box.
  if (el.updateComplete) await el.updateComplete;

  const comp = { id, tag, el };
  placedComponents.set(id, comp);
  attachComponentDrag(el, id);
  renderPins(id);
  trySnapToBreadboard(id);
  redrawWires();
  if (canvasHint) canvasHint.style.display = "none";
  return comp;
}

// ---------------------------------------------------------------------
// Pin geometry
// ---------------------------------------------------------------------

// Every @wokwi/elements part exposes `.pinInfo` — [{name, x, y, ...}] — with
// x/y in the same CSS-pixel space the part actually renders at (verified
// against the library's own source: e.g. the Uno's SVG is authored in mm,
// pinInfo x/y match its *browser-rendered* px size at that native scale,
// not the SVG's internal viewBox). getBoundingClientRect() already
// reflects the current pan/zoom (the browser computes it post-transform),
// so elRect.left/top need no adjustment — but pin.x/pin.y are in the
// part's own *pre-scale* native units, so they need scaling by the
// current zoom to land at the right on-screen offset within that
// (now bigger-or-smaller) rendered box.
// A flipped and/or rotated part's pins move within its own bounding
// box — flip mirrors x (in the part's own unrotated space, applied
// before rotation, matching applyComponentOrientation's transform
// order), rotation turns the whole thing in 90° steps around its
// center. Unlike the old 180°-only "turn", a 90°/270° rotation DOES
// swap the rendered box's width/height (confirmed: getBoundingClientRect()
// on a transformed element reports its post-transform axis-aligned
// box) — boxWidth/boxHeight here are already that POST-rotation size,
// so the part's PRE-rotation ("native") box has to be recovered by
// swapping them back before un-rotating pin.x/pin.y into it.
function orientedPinOffset(comp, pin, boxWidth, boxHeight) {
  const rotation = comp.rotation || 0; // 0, 90, 180, 270 — clockwise, matching CSS rotate(deg)
  const swapped = rotation === 90 || rotation === 270;
  const nativeW = swapped ? boxHeight : boxWidth;
  const nativeH = swapped ? boxWidth : boxHeight;

  let x = pin.x * viewZoom - nativeW / 2;
  let y = pin.y * viewZoom - nativeH / 2;
  if (comp.flipped) x = -x;

  let rx, ry;
  switch (rotation) {
    case 90: rx = -y; ry = x; break;
    case 180: rx = -x; ry = -y; break;
    case 270: rx = y; ry = -x; break;
    default: rx = x; ry = y;
  }
  return { x: rx + boxWidth / 2, y: ry + boxHeight / 2 };
}

function getPinCanvasPos(componentId, pinName) {
  const comp = placedComponents.get(componentId);
  if (!comp || !comp.el.pinInfo) return null;
  const pin = comp.el.pinInfo.find((p) => p.name === pinName);
  if (!pin) return null;

  const elRect = comp.el.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  const offset = orientedPinOffset(comp, pin, elRect.width, elRect.height);
  return {
    x: elRect.left - canvasRect.left + offset.x,
    y: elRect.top - canvasRect.top + offset.y,
  };
}

// Same position math as getPinCanvasPos, but reads getBoundingClientRect()
// ONCE per component instead of once per pin — the breadboard alone has
// 420 of them, and this runs on every pan/zoom tick and every drag move,
// so 420 redundant layout reads per frame was worth avoiding.
function renderPins(componentId) {
  const comp = placedComponents.get(componentId);
  if (!comp || !comp.el.pinInfo) return;

  const elRect = comp.el.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  const isHole = comp.tag === "custom-breadboard";

  for (const pin of comp.el.pinInfo) {
    const offset = orientedPinOffset(comp, pin, elRect.width, elRect.height);
    const x = elRect.left - canvasRect.left + offset.x;
    const y = elRect.top - canvasRect.top + offset.y;

    const key = componentId + "::" + pin.name;
    let circle = pinCircles.get(key);
    if (!circle) {
      circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("r", isHole ? "3" : "5");
      circle.setAttribute("class", isHole ? "wire-pin wire-pin--hole" : "wire-pin");
      circle.dataset.componentId = componentId;
      circle.dataset.pinName = pin.name;
      circle.addEventListener("pointerdown", onPinPointerDown);
      circle.addEventListener("mouseenter", onPinHoverEnter);
      circle.addEventListener("mousemove", onPinHoverMove);
      circle.addEventListener("mouseleave", onPinHoverLeave);
      wireOverlay.appendChild(circle);
      pinCircles.set(key, circle);
    }
    circle.setAttribute("cx", x);
    circle.setAttribute("cy", y);
  }
}

// A small label following the cursor while hovering any pin or breadboard
// hole — the actual pin name (fixed viewport positioning, so it doesn't
// need any canvas-space math at all). Also triggered from a touch tap
// (onPinPointerDown), which has no real "hover" to key off — see the
// auto-hide timer this variable tracks there.
let pinTooltipTouchTimer;
function onPinHoverEnter(e) {
  const tip = document.getElementById("pinTooltip");
  if (!tip) return;
  tip.textContent = e.target.dataset.pinName;
  tip.style.left = e.clientX + 14 + "px";
  tip.style.top = e.clientY + 14 + "px";
  tip.hidden = false;
}
function onPinHoverMove(e) {
  const tip = document.getElementById("pinTooltip");
  if (!tip || tip.hidden) return;
  tip.style.left = e.clientX + 14 + "px";
  tip.style.top = e.clientY + 14 + "px";
}
function onPinHoverLeave() {
  const tip = document.getElementById("pinTooltip");
  if (tip) tip.hidden = true;
}

// ---------------------------------------------------------------------
// Moving a placed component
// ---------------------------------------------------------------------

const DRAG_THRESHOLD_PX = 4; // below this, a mousedown+mouseup is a click (select), not a drag (move)

function attachComponentDrag(el, id) {
  el.addEventListener("dragstart", (e) => e.preventDefault()); // no native image/SVG ghost-drag
  el.addEventListener("pointerdown", (e) => {
    // Pin circles live in the separate SVG overlay, not inside `el` — a
    // pointerdown reaching here is always on the component's own body.
    // Stopped from bubbling so the canvas's own pan-drag (below) doesn't
    // also kick in for what's really a component drag.
    // NOT preventDefault()-ed: that suppresses the compatibility mousedown/
    // mouseup the wokwi pushbutton/keypad/switch listen for, so their keys
    // could never be pressed. Text selection and native drag are blocked by
    // CSS (user-select:none) and the dragstart handler below instead.
    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;

    // Dragging a part that's already part of a multi-selection moves the
    // whole group together, each part keeping its own position relative
    // to the others (standard editor convention). Dragging a part that
    // ISN'T currently selected replaces the selection with just it first
    // (same as a plain click would), then drags only that one.
    const dragIds = selectedComponentIds.has(id) && selectedComponentIds.size > 1
      ? [...selectedComponentIds]
      : [id];
    const startPositions = new Map(dragIds.map((dragId) => {
      const c = placedComponents.get(dragId);
      return [dragId, { left: parseFloat(c.el.style.left) || 0, top: parseFloat(c.el.style.top) || 0 }];
    }));
    let dragged = false;

    function onMove(ev) {
      if (!dragged && Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < DRAG_THRESHOLD_PX) return;
      if (!dragged) recordHistory(); // once per drag gesture, before the first real move — undo reverts the whole drag, not one pixel at a time
      dragged = true;
      // Pointer movement is in real screen pixels; el.style.left/top are
      // in #canvasViewport's local (pre-zoom) units, so the delta needs
      // dividing by the current zoom to move the part exactly as far as
      // the cursor/finger, regardless of how zoomed in/out the view is.
      const dx = (ev.clientX - startClientX) / viewZoom;
      const dy = (ev.clientY - startClientY) / viewZoom;
      clearHoleHighlights();
      for (const dragId of dragIds) {
        const c = placedComponents.get(dragId);
        if (!c) continue;
        const start = startPositions.get(dragId);
        c.el.style.left = Math.max(0, start.left + dx) + "px";
        c.el.style.top = Math.max(0, start.top + dy) + "px";
        renderPins(dragId);
        highlightNearbyHolesNoClear(dragId);
      }
      redrawWires();
      renderSelectionToolbar();
      renderWireToolbar();
    }
    function onUp(upEvent) {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      clearHoleHighlights();
      if (dragged) {
        for (const dragId of dragIds) trySnapToBreadboard(dragId);
        redrawWires();
        renderSelectionToolbar();
        scheduleAutoSave();
      } else {
        selectComponent(id, upEvent.shiftKey);
      }
    }
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  });
}

// ---------------------------------------------------------------------
// Selection & editing — flip, turn, duplicate, delete, LED color
// ---------------------------------------------------------------------

// Shift-click adds/removes a part from the selection (see attachComponent
// Drag's onUp); a plain click replaces it. Selecting a component always
// clears any selected wire and vice versa — the two toolbars are mutually
// exclusive, never shown together.
let selectedComponentIds = new Set();

function selectComponent(id, additive) {
  selectedWireId = null;
  if (!additive) selectedComponentIds.clear();
  if (additive && selectedComponentIds.has(id)) {
    selectedComponentIds.delete(id); // shift-clicking an already-selected part deselects just that one
  } else {
    selectedComponentIds.add(id);
  }
  applySelectionVisuals();
  renderSelectionToolbar();
  renderWireToolbar();
}

function deselectAll() {
  selectedComponentIds.clear();
  selectedWireId = null;
  applySelectionVisuals();
  renderSelectionToolbar();
  renderWireToolbar();
  redrawWires(); // a selected wire's thicker "selected" stroke otherwise lingers until the next unrelated redraw
}

function applySelectionVisuals() {
  document.querySelectorAll(".placed-component.selected").forEach((el) => el.classList.remove("selected"));
  for (const id of selectedComponentIds) {
    const comp = placedComponents.get(id);
    if (comp) comp.el.classList.add("selected");
  }
}

// Positions the floating toolbar centered above the union of every
// selected part's bounding box, and shows the LED color row only when
// exactly one LED (the one part type with a plain, static `color`
// property) is selected on its own.
function renderSelectionToolbar() {
  const toolbar = document.getElementById("componentToolbar");
  if (!toolbar) return;
  if (selectedComponentIds.size === 0) {
    toolbar.hidden = true;
    return;
  }

  const canvasRect = canvas.getBoundingClientRect();
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const id of selectedComponentIds) {
    const comp = placedComponents.get(id);
    if (!comp) continue;
    const r = comp.el.getBoundingClientRect();
    minLeft = Math.min(minLeft, r.left - canvasRect.left);
    minTop = Math.min(minTop, r.top - canvasRect.top);
    maxRight = Math.max(maxRight, r.right - canvasRect.left);
    maxBottom = Math.max(maxBottom, r.bottom - canvasRect.top);
  }
  if (!isFinite(minLeft)) {
    toolbar.hidden = true;
    return;
  }
  toolbar.style.left = (minLeft + maxRight) / 2 + "px";
  toolbar.hidden = false;

  const soleId = selectedComponentIds.size === 1 ? [...selectedComponentIds][0] : null;
  const soleComp = soleId ? placedComponents.get(soleId) : null;

  const colorRow = document.getElementById("componentColorRow");
  if (colorRow) {
    colorRow.hidden = !(soleComp && soleComp.tag === "wokwi-led");
  }

  const sensorRow = document.getElementById("componentSensorRow");
  if (sensorRow) {
    const isNoUiSensor = !!(soleComp && NO_UI_SENSOR_TAGS.includes(soleComp.tag));
    const isIrSend = !!(soleComp && IR_SEND_TAGS.includes(soleComp.tag));
    sensorRow.hidden = !(isNoUiSensor || isIrSend);
    const btn = sensorRow.querySelector("button");
    if (isNoUiSensor) {
      const triggered = !!soleComp.sensorTriggered;
      sensorRow.classList.toggle("sensor-row--triggered", triggered);
      if (btn) {
        const customLabel = CUSTOM_PARTS.sensors[soleComp.tag] && CUSTOM_PARTS.sensors[soleComp.tag].label;
        btn.textContent = customLabel
          ? (triggered ? `⚡ ${customLabel} — click to clear` : `◯ ${customLabel}? — click to trigger`)
          : (triggered ? "⚡ Triggered — click to reset" : "◯ Idle — click to trigger");
        btn.title = "This part has no built-in way to change its reading — toggle it here to test your code against both states.";
      }
    } else if (isIrSend) {
      sensorRow.classList.remove("sensor-row--triggered"); // momentary, never shows a "held" state
      if (btn) {
        btn.textContent = "📡 Send NEC Code";
        btn.title = "Transmits one fixed NEC infrared code your sketch can decode with the IRremote library.";
      }
    }
  }

  const sliderRow = document.getElementById("componentSliderRow");
  if (sliderRow) {
    const sliderConfig = soleComp && SLIDER_SENSOR_TAGS[soleComp.tag];
    sliderRow.hidden = !sliderConfig;
    if (sliderConfig) {
      const value = soleComp.sensorValue ?? sliderConfig.default;
      const input = document.getElementById("componentSliderInput");
      const label = document.getElementById("componentSliderLabel");
      const valueSpan = document.getElementById("componentSliderValue");
      if (label) label.textContent = sliderConfig.label;
      if (input) {
        input.min = sliderConfig.min;
        input.max = sliderConfig.max;
        input.value = value;
      }
      if (valueSpan) valueSpan.textContent = value + sliderConfig.unit;
    }
  }

  // A part near the top of the canvas (the default seeded LED included)
  // can leave too little room above it for the toolbar — worse now that
  // the LED color row can make it two rows tall. Rather than let it
  // render clipped underneath the fixed topbar (invisible AND
  // unclickable, since the topbar sits at a higher z-index), flip it to
  // sit below the selection instead whenever there isn't room above.
  const toolbarHeight = toolbar.offsetHeight;
  const fitsAbove = minTop - toolbarHeight - 10 >= 0;
  toolbar.classList.toggle("component-toolbar--below", !fitsAbove);
  toolbar.style.top = (fitsAbove ? minTop : maxBottom) + "px";
}

// Applies a component's current flip/rotation state as a CSS transform.
// Order matters and must match orientedPinOffset's math exactly: flip
// (scaleX) is written AFTER rotate() here, which — since CSS applies
// the rightmost function to the element's local coordinates first —
// means flip happens first (in the part's own unrotated space), then
// the result is rotated. rotate(deg) on a non-square element DOES
// change its rendered (post-transform) bounding box for 90°/270° — see
// orientedPinOffset's comment for how that's accounted for.
function applyComponentOrientation(comp) {
  const parts = [];
  if (comp.rotation) parts.push(`rotate(${comp.rotation}deg)`);
  if (comp.flipped) parts.push("scaleX(-1)");
  comp.el.style.transform = parts.join(" ");
}

function flipComponent(id) {
  const comp = placedComponents.get(id);
  if (!comp) return;
  comp.flipped = !comp.flipped;
  applyComponentOrientation(comp);
  renderPins(id);
  redrawWires();
}

// Steps through 0° -> 90° -> 180° -> 270° -> 0° clockwise, one click at a
// time — matches the single-button "rotate" convention most circuit
// tools (Tinkercad included) use, rather than separate CW/CCW buttons.
function rotateComponent(id) {
  const comp = placedComponents.get(id);
  if (!comp) return;
  comp.rotation = ((comp.rotation || 0) + 90) % 360;
  applyComponentOrientation(comp);
  renderPins(id);
  redrawWires();
}

async function duplicateComponent(id) {
  const source = placedComponents.get(id);
  if (!source) return;
  const x = (parseFloat(source.el.style.left) || 0) + 24;
  const y = (parseFloat(source.el.style.top) || 0) + 24;
  const clone = await placeComponent(source.tag, x, y);
  clone.flipped = !!source.flipped;
  clone.rotation = source.rotation || 0;
  if (clone.flipped || clone.rotation) {
    applyComponentOrientation(clone);
    renderPins(clone.id);
  }
  if (source.tag === "wokwi-led") clone.el.color = source.el.color; // a re-colored LED duplicates the same color, not the default red
  if (NO_UI_SENSOR_TAGS.includes(source.tag)) clone.sensorTriggered = source.sensorTriggered;
  if (SLIDER_SENSOR_TAGS[source.tag]) clone.sensorValue = source.sensorValue;
  // A duplicate is a fresh part, not a clone of what it was wired to —
  // matches how every other design tool's "duplicate" behaves.
  trySnapToBreadboard(clone.id);
  redrawWires();
  selectComponent(clone.id);
}

function deleteComponent(id) {
  const comp = placedComponents.get(id);
  if (!comp) return;

  for (let i = wires.length - 1; i >= 0; i--) {
    if (wires[i].from.componentId === id || wires[i].to.componentId === id) {
      if (wires[i].id === selectedWireId) selectedWireId = null;
      wires.splice(i, 1);
    }
  }
  // A placement can reference this id either as the plugged-in part or —
  // if this component IS the breadboard — as the hole side of the entry.
  for (const [key, holeKey] of [...breadboardPlacements.entries()]) {
    if (key.startsWith(id + "::") || holeKey.startsWith(id + "::")) breadboardPlacements.delete(key);
  }
  updateHoleOccupancyVisuals();
  if (comp.el.pinInfo) {
    for (const pin of comp.el.pinInfo) {
      const key = id + "::" + pin.name;
      pinCircles.get(key)?.remove();
      pinCircles.delete(key);
    }
  }
  comp.el.remove();
  placedComponents.delete(id);
  selectedComponentIds.delete(id);
  applySelectionVisuals();
  redrawWires();
  renderWireToolbar();
  if (canvasHint && placedComponents.size === 0) canvasHint.style.display = "";
}

document.getElementById("componentToolbar")?.addEventListener("pointerdown", (e) => {
  // Stop this reaching the canvas's own pan-drag listener — clicking/
  // tapping a toolbar button is not a click on empty canvas background.
  e.stopPropagation();
});
// Range inputs fire "input" continuously while dragging — live-update the
// sim on every tick (cheap, and lets a running sketch react as you drag)
// but only touch the undo stack/autosave once per drag: recordHistory()
// has to run BEFORE the value changes (it snapshots "before", matching
// every other control here), so it belongs on pointerdown, not on the
// eventual "change" — recording there would snapshot the already-dragged
// value and make undo a no-op. scheduleAutoSave() is debounced already,
// so calling it on every "input" tick is fine.
document.getElementById("componentSliderInput")?.addEventListener("pointerdown", () => {
  const soleId = selectedComponentIds.size === 1 ? [...selectedComponentIds][0] : null;
  const soleComp = soleId ? placedComponents.get(soleId) : null;
  if (soleComp && SLIDER_SENSOR_TAGS[soleComp.tag]) recordHistory();
});
document.getElementById("componentSliderInput")?.addEventListener("input", (e) => {
  const soleId = selectedComponentIds.size === 1 ? [...selectedComponentIds][0] : null;
  const soleComp = soleId ? placedComponents.get(soleId) : null;
  const config = soleComp && SLIDER_SENSOR_TAGS[soleComp.tag];
  if (!config) return;
  soleComp.sensorValue = Number(e.target.value);
  const valueSpan = document.getElementById("componentSliderValue");
  if (valueSpan) valueSpan.textContent = soleComp.sensorValue + config.unit;
  soleComp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
  scheduleAutoSave();
});
document.getElementById("componentToolbar")?.addEventListener("click", (e) => {
  const sensorBtn = e.target.closest("button[data-sensor-toggle]");
  if (sensorBtn) {
    const soleId = selectedComponentIds.size === 1 ? [...selectedComponentIds][0] : null;
    const soleComp = soleId ? placedComponents.get(soleId) : null;
    if (soleComp && NO_UI_SENSOR_TAGS.includes(soleComp.tag)) {
      recordHistory();
      soleComp.sensorTriggered = !soleComp.sensorTriggered;
      // Same event-driven shape every other input device binding already
      // uses (slide-switch's "input", pushbutton's "button-press") — lets
      // bindComponentsToSimulation react live without polling.
      soleComp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
      renderSelectionToolbar();
      scheduleAutoSave();
    } else if (soleComp && IR_SEND_TAGS.includes(soleComp.tag)) {
      // Momentary — no persisted state to snapshot, so no recordHistory()/
      // scheduleAutoSave() here (there's nothing for undo/save to capture).
      soleComp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
    }
    return;
  }
  const colorBtn = e.target.closest("button[data-led-color]");
  if (colorBtn) {
    // Only ever shown/actionable when exactly one LED is selected — see
    // renderSelectionToolbar's colorRow.hidden logic.
    const soleId = selectedComponentIds.size === 1 ? [...selectedComponentIds][0] : null;
    const soleComp = soleId ? placedComponents.get(soleId) : null;
    if (soleComp && soleComp.tag === "wokwi-led") {
      recordHistory();
      soleComp.el.color = colorBtn.dataset.ledColor;
      scheduleAutoSave();
    }
    return;
  }

  const btn = e.target.closest("button[data-action]");
  if (!btn || selectedComponentIds.size === 0) return;
  recordHistory(); // one undo step for the whole batch, not one per part
  const ids = [...selectedComponentIds]; // snapshot — the set mutates as each action runs
  if (btn.dataset.action === "flip") ids.forEach(flipComponent);
  else if (btn.dataset.action === "turn") ids.forEach(rotateComponent);
  else if (btn.dataset.action === "duplicate") ids.forEach(duplicateComponent);
  else if (btn.dataset.action === "delete") ids.forEach(deleteComponent);
  else if (btn.dataset.action === "front") bringToFront(ids);
  else if (btn.dataset.action === "back") sendToBack(ids);
  renderSelectionToolbar();
  scheduleAutoSave();
});

// ---------------------------------------------------------------------
// Z-order (stacking) — plain DOM reordering within #canvasViewport.
// Nothing here carries a CSS z-index: with none set, later DOM siblings
// simply paint over earlier ones, so "front"/"back" is just "last
// child"/"first child". The same trick redrawWires already uses for
// keeping drag-waypoint stubs behind the real wire path
// (wireOverlay.insertBefore(..., firstChild)).
// ---------------------------------------------------------------------

// Moves every id in `ids` to the front, preserving their CURRENT
// relative order among themselves (so selecting several parts and
// bringing them forward together doesn't shuffle which of them ends up
// on top of the others).
function bringToFront(ids) {
  const ordered = [...canvasViewport.children].filter((el) => ids.includes(el.dataset.componentId));
  ordered.forEach((el) => canvasViewport.appendChild(el));
}

// Same idea in reverse — the anchor is captured ONCE before the loop so
// each insertBefore lands relative to the same fixed point rather than
// to wherever the previous move just put things (which would otherwise
// silently reverse the selected parts' relative order).
function sendToBack(ids) {
  const ordered = [...canvasViewport.children].filter((el) => ids.includes(el.dataset.componentId));
  const anchor = canvasViewport.firstChild;
  ordered.forEach((el) => canvasViewport.insertBefore(el, anchor));
}

// ---------------------------------------------------------------------
// Breadboard snapping
// ---------------------------------------------------------------------

// A NATIVE (zoom=1) pixel radius — see effectiveSnapPx() below for why
// this is never compared against an on-screen distance directly.
const BREADBOARD_SNAP_PX = 14;

// pinPos/boardHoles are already on-screen (post-zoom) pixel positions —
// see getPinCanvasPos/breadboardHolePositions, both of which apply
// `pin.x * viewZoom` via orientedPinOffset. Comparing that against a
// FIXED pixel radius was the actual bug behind both "breadboard
// connection isn't working" and "a 4-pin part only snaps 2 of its
// holes": most real @wokwi/elements parts' native pin spacing (the
// library's own authored CSS-px geometry, not something this lab
// controls) isn't an exact multiple of this breadboard's 20px column /
// 16px row pitch — e.g. wokwi-pushbutton's two leg-pairs sit 67px apart
// at native size, 7px off the nearest 3-column multiple of 20. At
// zoom 1 that 7px error comfortably clears a 14px tolerance, but the
// error SCALES WITH ZOOM exactly like everything else on the canvas
// (confirmed live: a headless probe of the real library's pinInfo),
// while a fixed 14px radius does not — so at the editor's own allowed
// zoom range (up to 2.5x, see ZOOM_MAX below) that same leg pair drifts
// to 17.5px off, past the fixed threshold, while the OTHER leg pair
// (whichever one happens to land closer to its own hole) can still be
// well inside it: exactly "2 of 4 pins snap." Scaling the tolerance by
// viewZoom keeps the EFFECTIVE (native-space) tolerance constant
// instead, matching how a real breadboard's own physical fit doesn't
// change depending on how zoomed-in your view of it is.
function effectiveSnapPx() {
  return BREADBOARD_SNAP_PX * viewZoom;
}
// "componentId::pin" -> "breadboardId::holeName" — a pin that's currently
// close enough to a hole to count as plugged into it. Independent per
// pin (not per component): a part's legs don't need to match the
// board's own spacing exactly, each leg just finds its own closest hole.
const breadboardPlacements = new Map();

// A single global toggle — with it off, dragging a part near the board
// never auto-plugs it in, for whenever precise free placement matters
// more than the convenience.
let snappingEnabled = true;

function findBreadboardComponent() {
  for (const comp of placedComponents.values()) {
    if (comp.tag === "custom-breadboard") return comp;
  }
  return null;
}

// Every hole's on-screen position for a given breadboard, computed once
// per call (one getBoundingClientRect(), like renderPins) rather than
// once per hole — shared by trySnapToBreadboard and the live highlight
// preview below. Goes through orientedPinOffset like every other part's
// pins do, so this stays correct even though nothing in the UI actually
// offers flipping/turning the board itself today.
function breadboardHolePositions(board) {
  const boardRect = board.el.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  return board.el.pinInfo.map((hole) => {
    const offset = orientedPinOffset(board, hole, boardRect.width, boardRect.height);
    return {
      hole,
      x: boardRect.left - canvasRect.left + offset.x,
      y: boardRect.top - canvasRect.top + offset.y,
    };
  });
}

// Re-checks every pin of `componentId` against the nearest hole on
// whatever breadboard is on the canvas, snapping (or un-snapping) each
// one independently. Called once at the end of a drag/placement, not on
// every mousemove — 420 holes x several pins, every frame, would be
// wasteful for something that only matters once you let go (the live
// preview below is the cheaper, read-only version of this same search).
function trySnapToBreadboard(componentId) {
  const board = findBreadboardComponent();
  if (!board || componentId === board.id) return;
  const comp = placedComponents.get(componentId);
  if (!comp || !comp.el.pinInfo) return;

  // Snapping OFF still runs this (rather than a blanket early-return): it
  // gates forming NEW connections, but a part that gets dragged away from
  // the board while it's off must still drop its now-stale placement —
  // otherwise it stays "phantom" snapped to a hole it's no longer
  // anywhere near (a stray stub line to nowhere, and a fake electrical
  // connection the connectivity graph would still union).
  const boardHoles = snappingEnabled ? breadboardHolePositions(board) : null;

  for (const pin of comp.el.pinInfo) {
    const key = componentId + "::" + pin.name;
    if (!snappingEnabled) {
      breadboardPlacements.delete(key);
      continue;
    }

    const pinPos = getPinCanvasPos(componentId, pin.name);
    if (!pinPos) continue;

    let nearest = null;
    let nearestDist = Infinity;
    for (const h of boardHoles) {
      const dist = Math.hypot(pinPos.x - h.x, pinPos.y - h.y);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = h.hole;
      }
    }

    if (nearest && nearestDist <= effectiveSnapPx()) {
      breadboardPlacements.set(key, board.id + "::" + nearest.name);
    } else {
      breadboardPlacements.delete(key);
    }
  }
  updateHoleOccupancyVisuals();
}

// A hole's own marker circle lives in wireOverlay (renderPins, above),
// a SEPARATE, always-on-top layer from the breadboard's own div — the
// breadboard div itself now correctly sorts behind other components,
// but its 420 individual hole markers never did, so a hole with some
// OTHER component's pin now snapped into it still showed its own dot
// floating over that component, doubled up with the component's own
// (now co-located) pin marker. Hides a hole's marker while it's
// occupied instead — visually redundant with the occupying pin, and a
// real breadboard hole isn't visible either once something's plugged
// into it. Call this after anything that changes breadboardPlacements
// (trySnapToBreadboard above, deleteComponent, restoreCircuit).
function updateHoleOccupancyVisuals() {
  const board = findBreadboardComponent();
  if (!board) return;
  const occupied = new Set(breadboardPlacements.values());
  for (const hole of board.el.pinInfo) {
    const circle = pinCircles.get(board.id + "::" + hole.name);
    if (!circle) continue;
    circle.style.visibility = occupied.has(board.id + "::" + hole.name) ? "hidden" : "";
  }
}

// The live, drag-time version of the same search — highlights whichever
// holes a part's legs would snap into if released right now, without
// actually committing anything (trySnapToBreadboard, called separately
// on drag end, does the real snap). Doesn't clear previous highlights
// itself — callers dragging several parts at once (see attachComponentDrag's
// group-drag path) clear once up front, then call this per part, so an
// earlier part's highlights in the same gesture survive a later part's
// call instead of being wiped by it.
function highlightNearbyHolesNoClear(componentId) {
  if (!snappingEnabled) return;
  const board = findBreadboardComponent();
  if (!board || componentId === board.id) return;
  const comp = placedComponents.get(componentId);
  if (!comp || !comp.el.pinInfo) return;

  const boardHoles = breadboardHolePositions(board);

  for (const pin of comp.el.pinInfo) {
    const pinPos = getPinCanvasPos(componentId, pin.name);
    if (!pinPos) continue;
    let nearest = null;
    let nearestDist = Infinity;
    for (const h of boardHoles) {
      const dist = Math.hypot(pinPos.x - h.x, pinPos.y - h.y);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = h.hole;
      }
    }
    if (nearest && nearestDist <= effectiveSnapPx()) {
      pinCircles.get(board.id + "::" + nearest.name)?.classList.add("wire-pin--highlight");
    }
  }
}

function highlightNearbyHoles(componentId) {
  clearHoleHighlights();
  highlightNearbyHolesNoClear(componentId);
}

function clearHoleHighlights() {
  document.querySelectorAll(".wire-pin--highlight").forEach((el) => el.classList.remove("wire-pin--highlight"));
}

document.getElementById("snapToggleBtn")?.addEventListener("click", (e) => {
  snappingEnabled = !snappingEnabled;
  e.currentTarget.classList.toggle("vc-btn--active", snappingEnabled);
  e.currentTarget.title = snappingEnabled ? "Snap to breadboard: on (click to turn off)" : "Snap to breadboard: off (click to turn on)";
});

// ---------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------

let pendingWire = null; // { fromComponentId, fromPin, from: {x,y}, rubberPath }

function onPinPointerDown(e) {
  e.preventDefault();
  e.stopPropagation(); // don't also trigger the canvas's own pan-drag below
  // Touch has no hover state to show the pin-name tooltip the way mouse
  // hover does below — a tap briefly peeks it instead, auto-hiding so it
  // doesn't just sit there through the drag that (usually) follows.
  if (e.pointerType === "touch") {
    onPinHoverEnter(e);
    clearTimeout(pinTooltipTouchTimer);
    pinTooltipTouchTimer = setTimeout(onPinHoverLeave, 1500);
  }

  const fromComponentId = e.target.dataset.componentId;
  const fromPin = e.target.dataset.pinName;
  const from = getPinCanvasPos(fromComponentId, fromPin);
  if (!from) return;

  const rubberPath = document.createElementNS(SVG_NS, "path");
  rubberPath.setAttribute("class", "wire-rubberband");
  wireOverlay.appendChild(rubberPath);

  pendingWire = { fromComponentId, fromPin, from, rubberPath };
  document.addEventListener("pointermove", onWireDragMove);
  document.addEventListener("pointerup", onWireDragEnd);
}

function onWireDragMove(e) {
  if (!pendingWire) return;
  const canvasRect = canvas.getBoundingClientRect();
  const to = { x: e.clientX - canvasRect.left, y: e.clientY - canvasRect.top };
  pendingWire.rubberPath.setAttribute("d", wirePath(pendingWire.from, to));
}

function onWireDragEnd(e) {
  document.removeEventListener("pointermove", onWireDragMove);
  document.removeEventListener("pointerup", onWireDragEnd);
  if (!pendingWire) return;

  pendingWire.rubberPath.remove();
  const dropTarget = document.elementFromPoint(e.clientX, e.clientY);
  if (dropTarget && dropTarget.classList.contains("wire-pin")) {
    tryAddWire(
      pendingWire.fromComponentId,
      pendingWire.fromPin,
      dropTarget.dataset.componentId,
      dropTarget.dataset.pinName
    );
  }
  pendingWire = null;
}

function tryAddWire(fromComponentId, fromPin, toComponentId, toPin) {
  if (fromComponentId === toComponentId && fromPin === toPin) return; // a pin can't wire to itself

  const isDuplicate = wires.some(
    (w) =>
      (w.from.componentId === fromComponentId && w.from.pin === fromPin &&
        w.to.componentId === toComponentId && w.to.pin === toPin) ||
      (w.from.componentId === toComponentId && w.from.pin === toPin &&
        w.to.componentId === fromComponentId && w.to.pin === fromPin)
  );
  if (isDuplicate) return;

  // Only ever a real user gesture (onWireDragEnd) at this point —
  // seedDefaultCircuit's own tryAddWire calls happen inside
  // restoreCircuit's suppressHistory window, so recordHistory()
  // correctly no-ops for those instead of polluting the undo stack with
  // the starter circuit's own wiring.
  recordHistory();
  wires.push({
    id: "wire-" + ++wireCounter,
    from: { componentId: fromComponentId, pin: fromPin },
    to: { componentId: toComponentId, pin: toPin },
    color: autoWireColor(fromPin, toPin, fromComponentId, toComponentId),
    waypoints: [], // user-added bend points for manual routing — see "Wire waypoints" below
  });
  redrawWires();
  scheduleAutoSave();
}

function removeWire(wireId) {
  const idx = wires.findIndex((w) => w.id === wireId);
  if (idx !== -1) wires.splice(idx, 1);
  redrawWires();
}

// ---------------------------------------------------------------------
// Wire selection & appearance — color, routing mode
// ---------------------------------------------------------------------

const DEFAULT_WIRE_COLOR = "#e5352b";
// Wiring convention, like real kits: black = ground, red = power, and the
// other colours for signals (yellow for motor outputs / switched lines,
// green for analog and I2C, blue for digital pins). Students can still
// recolour any wire from its toolbar.
const WIRE_BLACK = "#111827", WIRE_RED = "#e5352b", WIRE_YELLOW = "#f1c40f", WIRE_GREEN = "#2ecc71", WIRE_BLUE = "#3498db";
function pinRole(pin, tag) {
  const p = String(pin || "");
  // VSS is ground on LCDs and NeoPixels but +5V logic supply on the L293D;
  // K is an LCD backlight's cathode.
  if (p === "VSS") return tag === "custom-l293d" ? "power" : "gnd";
  if (p === "K" && /lcd/.test(tag || "")) return "gnd";
  if (/^GND|^-$|\.G$|^G$/i.test(p)) return "gnd";
  if (/^(5V|3\.3V|3V3|VIN|VCC|VDD|V\+|\+|\+5V|\+12V|\+VS|VS|IOREF)$|\.V$/i.test(p)) return "power";
  if (/^(OUT\d|M\+|M-|NO|NC|COM|COIL\d?)$/i.test(p)) return "load";
  if (/^A\d$|SDA|SCL|\.S$|^AO$/i.test(p)) return "analog";
  return "signal";
}
function autoWireColor(fromPin, toPin, fromId, toId) {
  const tagOf = (id) => (id && placedComponents.get(id) ? placedComponents.get(id).tag : "");
  const roles = [pinRole(fromPin, tagOf(fromId)), pinRole(toPin, tagOf(toId))];
  if (roles.includes("gnd")) return WIRE_BLACK;
  if (roles.includes("power")) return WIRE_RED;
  if (roles.includes("load")) return WIRE_YELLOW;
  if (roles.includes("analog")) return WIRE_GREEN;
  return WIRE_BLUE;
}
let selectedWireId = null;
// "curved" (the original S-curve, still the default), "straight" (a
// direct line), or "orthogonal" (right-angle, like a schematic) — one
// setting for every wire on the canvas, not per-wire; switching it just
// re-renders all of them.
let wireRoutingMode = "curved";

function selectWire(id) {
  selectedWireId = id;
  selectedComponentIds.clear();
  applySelectionVisuals();
  renderSelectionToolbar();
  redrawWires(); // to apply the "selected" outline class
  renderWireToolbar();
}

function deselectWire() {
  selectedWireId = null;
  redrawWires();
  renderWireToolbar();
}

function renderWireToolbar() {
  const toolbar = document.getElementById("wireToolbar");
  if (!toolbar) return;
  const wire = selectedWireId ? wires.find((w) => w.id === selectedWireId) : null;
  if (!wire) {
    toolbar.hidden = true;
    return;
  }
  const from = getPinCanvasPos(wire.from.componentId, wire.from.pin);
  const to = getPinCanvasPos(wire.to.componentId, wire.to.pin);
  if (!from || !to) {
    toolbar.hidden = true;
    return;
  }
  toolbar.style.left = (from.x + to.x) / 2 + "px";
  const midY = (from.y + to.y) / 2;
  toolbar.hidden = false;
  // Same top-of-canvas flip as renderSelectionToolbar — a wire whose
  // midpoint sits close to the canvas top would otherwise render its
  // toolbar underneath (and unclickable behind) the fixed topbar.
  const toolbarHeight = toolbar.offsetHeight;
  const fitsAbove = midY - toolbarHeight - 10 >= 0;
  toolbar.classList.toggle("component-toolbar--below", !fitsAbove);
  toolbar.style.top = midY + "px";
}

document.getElementById("wireToolbar")?.addEventListener("pointerdown", (e) => e.stopPropagation());
document.getElementById("wireToolbar")?.addEventListener("click", (e) => {
  if (!selectedWireId) return;
  const wire = wires.find((w) => w.id === selectedWireId);
  if (!wire) return;

  const colorBtn = e.target.closest("button[data-wire-color]");
  if (colorBtn) {
    recordHistory();
    wire.color = colorBtn.dataset.wireColor;
    redrawWires();
    scheduleAutoSave();
    return;
  }
  if (e.target.closest('[data-action="delete-wire"]')) {
    recordHistory();
    removeWire(selectedWireId);
    deselectWire();
    scheduleAutoSave();
  }
});

function setWireRoutingMode(mode) {
  wireRoutingMode = mode;
  document.querySelectorAll("[data-wire-mode]").forEach((btn) => {
    btn.classList.toggle("vc-btn--active", btn.dataset.wireMode === mode);
  });
  redrawWires();
}
document.querySelectorAll("[data-wire-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setWireRoutingMode(btn.dataset.wireMode));
});

function redrawWires() {
  wireOverlay.querySelectorAll(".wire-path, .snap-stub, .wire-node").forEach((p) => p.remove());
  for (const wire of wires) {
    const from = getPinCanvasPos(wire.from.componentId, wire.from.pin);
    const to = getPinCanvasPos(wire.to.componentId, wire.to.pin);
    if (!from || !to) continue; // the component it referenced is gone

    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", wirePath(from, to, wire.waypoints));
    path.setAttribute("class", "wire-path" + (wire.id === selectedWireId ? " wire-path--selected" : ""));
    path.setAttribute("stroke", wire.color || DEFAULT_WIRE_COLOR);
    path.addEventListener("click", (e) => {
      e.stopPropagation();
      selectWire(wire.id);
    });
    // Double-click/double-tap anywhere along the wire adds a bend point
    // there, letting the routing be dragged around an obstacle instead
    // of being stuck with whichever global curved/straight/orthogonal
    // mode is active — see "Wire waypoints" below. Uses the ONE shared
    // detector instance (defined once, not per redraw) so its "saw one
    // tap" memory survives the redraw the first tap's own click-to-
    // select triggers, right before the second tap arrives.
    path.addEventListener("pointerup", (e) => detectWirePathDoubleTap(e, wire));
    // Insert before any existing child so wires always render under pins.
    wireOverlay.insertBefore(path, wireOverlay.firstChild);

    // Bend-point handles — only for the selected wire, so an unselected
    // circuit's overlay doesn't get cluttered with every wire's nodes.
    if (wire.id === selectedWireId && wire.waypoints) {
      for (let i = 0; i < wire.waypoints.length; i++) {
        wireOverlay.appendChild(createWireNodeHandle(wire, i));
      }
    }
  }

  // A short line from each breadboard-snapped pin to the hole it landed
  // in — the visual proof that plugging a leg in near a hole actually
  // did something, since (unlike a drawn wire) nothing else marks it.
  for (const [pointKey, holeKey] of breadboardPlacements.entries()) {
    const sep = pointKey.indexOf("::");
    const from = getPinCanvasPos(pointKey.slice(0, sep), pointKey.slice(sep + 2));
    const holeSep = holeKey.indexOf("::");
    const to = getPinCanvasPos(holeKey.slice(0, holeSep), holeKey.slice(holeSep + 2));
    if (!from || !to) continue;

    const stub = document.createElementNS(SVG_NS, "line");
    stub.setAttribute("x1", from.x);
    stub.setAttribute("y1", from.y);
    stub.setAttribute("x2", to.x);
    stub.setAttribute("y2", to.y);
    stub.setAttribute("class", "snap-stub");
    wireOverlay.insertBefore(stub, wireOverlay.firstChild);
  }
}

// The wire's visual routing — curved (a gentle S-curve, like a real
// jumper wire looping between two header pins), straight (a direct
// line), or orthogonal (right-angle, schematic-style) — set globally via
// wireRoutingMode, UNLESS the wire has user-added waypoints, in which
// case it's routed as straight segments through every point in order
// (from -> each waypoint -> to) instead — manual routing means exact
// control, not "curved except where you added a bend". Also used for
// the rubber-band preview while dragging a new wire (no waypoints yet),
// so the preview matches what will actually be drawn.
function wirePath(from, to, waypoints) {
  if (waypoints && waypoints.length) {
    const points = [from, ...waypoints.map((wp) => canvasLocalToScreen(wp.x, wp.y)), to];
    return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  }
  if (wireRoutingMode === "straight") {
    return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  }
  if (wireRoutingMode === "orthogonal") {
    const midX = (from.x + to.x) / 2;
    return `M ${from.x} ${from.y} L ${midX} ${from.y} L ${midX} ${to.y} L ${to.x} ${to.y}`;
  }
  const bulge = Math.max(Math.abs(to.y - from.y) * 0.5, 30);
  return `M ${from.x} ${from.y} C ${from.x} ${from.y + bulge}, ${to.x} ${to.y - bulge}, ${to.x} ${to.y}`;
}

// ---------------------------------------------------------------------
// Wire waypoints — user-added bend points for manual routing, dragged
// around a component instead of being stuck with the global curved/
// straight/orthogonal routing mode. Stored in the SAME "canvasViewport-
// local, pre pan/zoom" units placed components use (comp.el.style.left/
// top) — NOT the screen-pixel units wire paths themselves are drawn in —
// so a waypoint stays visually put on the circuit as you pan and zoom,
// exactly like every placed part already does. The two helpers below
// convert between the two spaces; the formulas mirror the canvas drop
// handler (screen -> local) and getPinCanvasPos (local -> screen, via
// each pin's own already-transformed elRect).
// ---------------------------------------------------------------------

// dblclick's synthetic double-click from a touch tap is unreliable —
// some browsers never fire it from touch at all. This hand-rolls double-
// tap/double-click detection directly off pointerup timing and position
// instead, working identically for mouse and touch: returns a pointerup
// listener that calls `handler(event)` only on the SECOND tap of a pair
// landing close together in time and space.
function createDoubleTapDetector(handler) {
  let lastTime = 0;
  let lastX = 0;
  let lastY = 0;
  // Extra args (e.g. which wire was tapped) are threaded through to the
  // handler so the CALLER doesn't need its own closure per element —
  // matters here specifically because redrawWires() fully recreates
  // every wire-path element (and thus any listener closure attached to
  // it) on every redraw, including the one triggered by the first tap's
  // own click-to-select — a per-element detector instance would lose
  // its "saw one tap" memory before the second tap ever arrived. Using
  // ONE shared, module-scope detector instance (below) for all wires
  // keeps that memory alive across the redraw in between.
  return (e, ...args) => {
    const now = Date.now();
    const isDouble = now - lastTime < 400 && Math.hypot(e.clientX - lastX, e.clientY - lastY) < 20;
    lastTime = isDouble ? 0 : now; // reset so a triple-tap doesn't chain into a second "double"
    lastX = e.clientX;
    lastY = e.clientY;
    if (isDouble) handler(e, ...args);
  };
}

// One shared instance (not created fresh per wire/per redraw) — see the
// comment above for why that matters here specifically.
const detectWirePathDoubleTap = createDoubleTapDetector((e, wire) => {
  e.stopPropagation();
  addWireWaypoint(wire, e);
});

// A stationary tap on a wire-node handle currently doesn't itself
// trigger a redraw (unlike tapping a wire, which also selects it), so
// this one wouldn't strictly need to be shared/module-scope to survive
// to a second tap — kept that way anyway for consistency with the one
// above, and so it stays correct if that ever changes.
const detectWireNodeDoubleTap = createDoubleTapDetector((e, wire, index) => {
  removeWireWaypoint(wire, index);
});

function canvasLocalToScreen(localX, localY) {
  return { x: viewPanX + localX * viewZoom, y: viewPanY + localY * viewZoom };
}

function screenToCanvasLocal(screenX, screenY) {
  return { x: (screenX - viewPanX) / viewZoom, y: (screenY - viewPanY) / viewZoom };
}

// Inserts a new bend point at the double-clicked position, in the
// correct order along the wire — found by checking which consecutive
// pair of existing points (from/waypoints/to) the click landed closest
// to, so adding a node partway along a long wire doesn't scramble the
// routing order.
function addWireWaypoint(wire, mouseEvent) {
  const from = getPinCanvasPos(wire.from.componentId, wire.from.pin);
  const to = getPinCanvasPos(wire.to.componentId, wire.to.pin);
  if (!from || !to) return;

  const canvasRect = canvas.getBoundingClientRect();
  const clickScreen = { x: mouseEvent.clientX - canvasRect.left, y: mouseEvent.clientY - canvasRect.top };

  const existingScreen = (wire.waypoints || []).map((wp) => canvasLocalToScreen(wp.x, wp.y));
  const orderedPoints = [from, ...existingScreen, to];

  // Distance from a point to a line SEGMENT (not the infinite line) —
  // picks the nearest segment the click could plausibly belong to.
  function distToSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    const projX = a.x + t * dx, projY = a.y + t * dy;
    return Math.hypot(p.x - projX, p.y - projY);
  }

  let bestSegment = 0;
  let bestDist = Infinity;
  for (let i = 0; i < orderedPoints.length - 1; i++) {
    const d = distToSegment(clickScreen, orderedPoints[i], orderedPoints[i + 1]);
    if (d < bestDist) {
      bestDist = d;
      bestSegment = i;
    }
  }

  recordHistory();
  if (!wire.waypoints) wire.waypoints = [];
  wire.waypoints.splice(bestSegment, 0, screenToCanvasLocal(clickScreen.x, clickScreen.y));
  redrawWires();
  scheduleAutoSave();
}

function removeWireWaypoint(wire, index) {
  recordHistory();
  wire.waypoints.splice(index, 1);
  redrawWires();
  scheduleAutoSave();
}

// Screen-space position (matching getPinCanvasPos's coordinate space) of
// whatever sits just before/after a given waypoint on its wire — either
// the wire's own from/to pin, or the neighboring waypoint. Used by the
// drag-snap below to find what a moved node could straighten against.
function wireNodeNeighborsScreen(wire, index) {
  const prev =
    index === 0
      ? getPinCanvasPos(wire.from.componentId, wire.from.pin)
      : canvasLocalToScreen(wire.waypoints[index - 1].x, wire.waypoints[index - 1].y);
  const next =
    index === wire.waypoints.length - 1
      ? getPinCanvasPos(wire.to.componentId, wire.to.pin)
      : canvasLocalToScreen(wire.waypoints[index + 1].x, wire.waypoints[index + 1].y);
  return { prev, next };
}

// Figma/Tinkercad-style axis snapping: while dragging a wire node, if
// it's within WIRE_SNAP_PX of sharing an x or y coordinate with either
// neighboring point, snap to exactly that coordinate — independently per
// axis, so e.g. x can lock to one neighbor while y stays free — so the
// resulting segment(s) land perfectly horizontal/vertical instead of a
// few pixels off. Returns which neighbor (if any) each axis snapped to,
// so the caller can draw a guide line through it.
const WIRE_SNAP_PX = 8;
function snapWireNodeScreenPos(point, neighbors) {
  const candidates = [neighbors.prev, neighbors.next].filter(Boolean);
  let x = point.x, y = point.y, snapXTo = null, snapYTo = null, bestDx = WIRE_SNAP_PX, bestDy = WIRE_SNAP_PX;
  for (const n of candidates) {
    const dx = Math.abs(point.x - n.x);
    if (dx <= bestDx) { bestDx = dx; x = n.x; snapXTo = n; }
    const dy = Math.abs(point.y - n.y);
    if (dy <= bestDy) { bestDy = dy; y = n.y; snapYTo = n; }
  }
  return { x, y, snapXTo, snapYTo };
}

// One shared pair of dashed guide lines (vertical + horizontal), created
// once per drag gesture and just repositioned/shown-or-hidden on every
// move — cheaper than creating/destroying SVG elements every frame, and
// kept out of redrawWires()'s own wire-path/node cleanup so a redraw
// mid-drag doesn't wipe them.
function createWireSnapGuides() {
  const makeLine = () => {
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("class", "wire-snap-guide");
    line.style.display = "none";
    wireOverlay.appendChild(line);
    return line;
  };
  const vLine = makeLine();
  const hLine = makeLine();
  return {
    update(point, snap) {
      if (snap.snapXTo) {
        vLine.setAttribute("x1", snap.x);
        vLine.setAttribute("y1", snap.snapXTo.y);
        vLine.setAttribute("x2", snap.x);
        vLine.setAttribute("y2", point.y);
        vLine.style.display = "";
      } else {
        vLine.style.display = "none";
      }
      if (snap.snapYTo) {
        hLine.setAttribute("x1", snap.snapYTo.x);
        hLine.setAttribute("y1", snap.y);
        hLine.setAttribute("x2", point.x);
        hLine.setAttribute("y2", snap.y);
        hLine.style.display = "";
      } else {
        hLine.style.display = "none";
      }
    },
    remove() {
      vLine.remove();
      hLine.remove();
    },
  };
}

// A small draggable handle circle at one waypoint — single-drag to
// reroute, double-click to remove. Not reusing the pin-circle machinery
// (renderPins/pinCircles) since these aren't electrical connection
// points, just routing control points.
function createWireNodeHandle(wire, index) {
  const wp = wire.waypoints[index];
  const screen = canvasLocalToScreen(wp.x, wp.y);
  const handle = document.createElementNS(SVG_NS, "circle");
  handle.setAttribute("cx", screen.x);
  handle.setAttribute("cy", screen.y);
  handle.setAttribute("r", 5);
  handle.setAttribute("class", "wire-node");

  // Drag-to-move and double-tap-to-remove share one pointerdown/up flow
  // (rather than a separate dblclick listener, which doesn't reliably
  // fire from a touch tap) — a plain tap (no drag) checks the shared
  // double-tap detector; an actual drag moves the point instead.
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    let dragged = false;
    let guides = null;
    const onMove = (moveEvent) => {
      // recordHistory() lazily on the first real move only — same
      // convention as attachComponentDrag: one undo step per whole drag
      // gesture, capturing the state as it was BEFORE this move started.
      if (!dragged) recordHistory();
      dragged = true;
      if (!guides) guides = createWireSnapGuides();
      const canvasRect = canvas.getBoundingClientRect();
      const rawScreen = { x: moveEvent.clientX - canvasRect.left, y: moveEvent.clientY - canvasRect.top };
      const neighbors = wireNodeNeighborsScreen(wire, index);
      const snap = snapWireNodeScreenPos(rawScreen, neighbors);
      guides.update(rawScreen, snap);
      wire.waypoints[index] = screenToCanvasLocal(snap.x, snap.y);
      redrawWires();
      renderWireToolbar();
    };
    const onUp = (upEvent) => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      if (guides) guides.remove();
      if (dragged) scheduleAutoSave();
      else detectWireNodeDoubleTap(upEvent, wire, index);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  });

  return handle;
}

// A default starter circuit — an LED wired to pin 13/GND — so the lab
// isn't a blank canvas on first visit, and the starter sketch actually
// has something wired to run against. Called once, after both Monaco and
// the @wokwi/elements bundle are ready.
async function seedDefaultCircuit() {
  const uno = await placeComponent("wokwi-arduino-uno", 40, 40);
  const led = await placeComponent("wokwi-led", 460, 40);
  tryAddWire(led.id, "A", uno.id, "13");
  tryAddWire(led.id, "C", uno.id, "GND.1");
}

// ---------------------------------------------------------------------
// Pan & zoom
// ---------------------------------------------------------------------
//
// #canvasViewport (the div every placed component lives in) gets
// `transform: translate(viewPanX, viewPanY) scale(viewZoom)`. Everything
// that reads a pin's on-screen position (getPinCanvasPos, used by both
// pin circles and wire paths) already goes through the real DOM —
// getBoundingClientRect() — rather than tracking layout positions by
// hand, so panning is free: the browser folds the translate into the
// rect it reports automatically. Zoom needs one explicit adjustment
// (pin.x/pin.y scaled by viewZoom in getPinCanvasPos — see there), since
// pinInfo coordinates are in the part's pre-scale native units.

let viewZoom = 1;
let viewPanX = 0;
let viewPanY = 0;
const ZOOM_STEP = 1.2;
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 2.5;
const PAN_STEP = 80;

function applyViewTransform() {
  canvasViewport.style.transform = `translate(${viewPanX}px, ${viewPanY}px) scale(${viewZoom})`;
  const zoomLevelEl = document.getElementById("zoomLevel");
  if (zoomLevelEl) zoomLevelEl.textContent = Math.round(viewZoom * 100) + "%";
  // Every pin/wire on screen depends on the transform that was just
  // changed — cheap enough to just refresh all of them at this scale
  // (a handful of parts in a teaching circuit, not hundreds).
  for (const id of placedComponents.keys()) renderPins(id);
  redrawWires();
  renderSelectionToolbar();
  renderWireToolbar();
}

function setZoom(next) {
  viewZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
  applyViewTransform();
}

function resetView() {
  viewZoom = 1;
  viewPanX = 0;
  viewPanY = 0;
  applyViewTransform();
}

document.getElementById("zoomInBtn")?.addEventListener("click", () => setZoom(viewZoom * ZOOM_STEP));
document.getElementById("zoomOutBtn")?.addEventListener("click", () => setZoom(viewZoom / ZOOM_STEP));
document.getElementById("viewResetBtn")?.addEventListener("click", resetView);
// Same convention as click-drag panning below (content follows the
// gesture) so the pad and dragging never feel like they disagree —
// pressing "right" moves the circuit right, exactly like dragging right.
document.querySelectorAll("[data-pan]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.pan === "up") viewPanY -= PAN_STEP;
    if (btn.dataset.pan === "down") viewPanY += PAN_STEP;
    if (btn.dataset.pan === "left") viewPanX -= PAN_STEP;
    if (btn.dataset.pan === "right") viewPanX += PAN_STEP;
    applyViewTransform();
  });
});

// Click-and-drag panning on empty canvas background — the standard
// gesture for a pannable canvas, alongside the explicit pad above.
// Component drags and pin drags both stopPropagation() specifically so
// starting one of those never also starts a pan underneath it.
let panState = null; // { startClientX, startClientY, startPanX, startPanY }

// Two-finger pinch-to-zoom (touch devices only — Pointer Events fire
// mouse/pen/touch through the same handlers, differentiated by
// e.pointerType, so this tracks every currently-down TOUCH pointer by
// id alongside the single-pointer pan above). When a second finger
// lands mid-pan, the single-finger drag is cancelled and this takes
// over instead; lifting back down to one finger resumes it.
const touchPointers = new Map(); // pointerId -> {x, y}
let pinchState = null; // { startDist, startZoom, startMidX, startMidY, startPanX, startPanY }

canvas.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch") {
    touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPointers.size === 2) {
      panState = null;
      canvas.classList.remove("panning");
      document.removeEventListener("pointermove", onCanvasPanMove);
      document.removeEventListener("pointerup", onCanvasPanUp);
      document.removeEventListener("pointercancel", onCanvasPanUp);

      const pts = [...touchPointers.values()];
      pinchState = {
        startDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        startZoom: viewZoom,
        startMidX: (pts[0].x + pts[1].x) / 2,
        startMidY: (pts[0].y + pts[1].y) / 2,
        startPanX: viewPanX,
        startPanY: viewPanY,
      };
      document.addEventListener("pointermove", onCanvasPinchMove);
      document.addEventListener("pointerup", onCanvasPinchEnd);
      document.addEventListener("pointercancel", onCanvasPinchEnd);
      return;
    }
    if (touchPointers.size > 2) return; // a 3rd+ finger — ignore, keep whatever gesture is already active
  }
  if (e.target !== canvas && e.target !== canvasViewport) return; // touched a component/pin, not empty space
  // Shift+drag on empty canvas box-selects instead of panning — the same
  // modifier already means "add to selection" for a shift-click on a
  // single part, so this extends that same convention to a drag.
  if (e.pointerType !== "touch" && e.shiftKey) {
    startBoxSelect(e);
    return;
  }
  panState = { startClientX: e.clientX, startClientY: e.clientY, startPanX: viewPanX, startPanY: viewPanY, moved: false };
  canvas.classList.add("panning");
  document.addEventListener("pointermove", onCanvasPanMove);
  document.addEventListener("pointerup", onCanvasPanUp);
  document.addEventListener("pointercancel", onCanvasPanUp);
});

// ---------------------------------------------------------------------
// Box (rubber-band) select
// ---------------------------------------------------------------------
let boxSelectState = null; // { startClientX, startClientY, canvasLeft, canvasTop, rectEl, additive }

function startBoxSelect(e) {
  const canvasRect = canvas.getBoundingClientRect();
  const rectEl = document.createElement("div");
  rectEl.className = "box-select-rect";
  rectEl.style.position = "absolute";
  rectEl.style.border = "1px dashed #A17807";
  rectEl.style.background = "rgba(161,120,7,0.12)";
  rectEl.style.pointerEvents = "none";
  rectEl.style.zIndex = "50";
  canvas.appendChild(rectEl);
  boxSelectState = {
    startClientX: e.clientX,
    startClientY: e.clientY,
    canvasLeft: canvasRect.left,
    canvasTop: canvasRect.top,
    rectEl,
    additive: e.shiftKey,
  };
  document.addEventListener("pointermove", onBoxSelectMove);
  document.addEventListener("pointerup", onBoxSelectUp);
}

function onBoxSelectMove(e) {
  if (!boxSelectState) return;
  const { startClientX, startClientY, canvasLeft, canvasTop, rectEl } = boxSelectState;
  const x1 = Math.min(startClientX, e.clientX) - canvasLeft;
  const y1 = Math.min(startClientY, e.clientY) - canvasTop;
  const x2 = Math.max(startClientX, e.clientX) - canvasLeft;
  const y2 = Math.max(startClientY, e.clientY) - canvasTop;
  Object.assign(rectEl.style, { left: x1 + "px", top: y1 + "px", width: (x2 - x1) + "px", height: (y2 - y1) + "px" });
}

function onBoxSelectUp(e) {
  document.removeEventListener("pointermove", onBoxSelectMove);
  document.removeEventListener("pointerup", onBoxSelectUp);
  if (!boxSelectState) return;
  const { startClientX, startClientY, rectEl, additive } = boxSelectState;
  const x1 = Math.min(startClientX, e.clientX);
  const y1 = Math.min(startClientY, e.clientY);
  const x2 = Math.max(startClientX, e.clientX);
  const y2 = Math.max(startClientY, e.clientY);
  rectEl.remove();
  boxSelectState = null;

  if (!additive) selectedComponentIds.clear();
  // The breadboard itself is deliberately never swept into a box-select
  // — it spans most of the canvas underneath everything else, so any
  // drag over a circuit would otherwise almost always grab it too, and
  // a later group-move would then drag the whole board along with the
  // parts on it. Clicking it directly still selects it on its own.
  for (const comp of placedComponents.values()) {
    if (comp.tag === "custom-breadboard") continue;
    const r = comp.el.getBoundingClientRect();
    const intersects = r.left < x2 && r.right > x1 && r.top < y2 && r.bottom > y1;
    if (intersects) selectedComponentIds.add(comp.id);
  }
  selectedWireId = null;
  applySelectionVisuals();
  renderSelectionToolbar();
  renderWireToolbar();
}

function onCanvasPanMove(e) {
  if (!panState) return;
  if (!panState.moved && Math.hypot(e.clientX - panState.startClientX, e.clientY - panState.startClientY) >= DRAG_THRESHOLD_PX) {
    panState.moved = true;
  }
  viewPanX = panState.startPanX + (e.clientX - panState.startClientX);
  viewPanY = panState.startPanY + (e.clientY - panState.startClientY);
  applyViewTransform();
}

function onCanvasPanUp(e) {
  if (e && e.pointerType === "touch") touchPointers.delete(e.pointerId);
  // A pointerdown+pointerup on empty canvas with no real movement in
  // between is a plain click/tap — deselect, same as clicking empty
  // space in any other design tool, rather than leaving a toolbar stuck
  // open.
  if (panState && !panState.moved) deselectAll();
  panState = null;
  canvas.classList.remove("panning");
  document.removeEventListener("pointermove", onCanvasPanMove);
  document.removeEventListener("pointerup", onCanvasPanUp);
  document.removeEventListener("pointercancel", onCanvasPanUp);
}

function onCanvasPinchMove(e) {
  if (!pinchState || !touchPointers.has(e.pointerId)) return;
  touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touchPointers.size !== 2) return;

  const pts = [...touchPointers.values()];
  const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const midX = (pts[0].x + pts[1].x) / 2;
  const midY = (pts[0].y + pts[1].y) / 2;
  const newZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pinchState.startZoom * (dist / pinchState.startDist)));

  // Anchor math: find the circuit-space point that was under the
  // gesture's ORIGINAL midpoint (using the pan/zoom in effect when the
  // pinch started), then solve the new pan so that same point stays
  // under the CURRENT midpoint at the new zoom — without this the
  // circuit would drift toward the canvas's corner as you zoom instead
  // of staying anchored under your fingers.
  const canvasRect = canvas.getBoundingClientRect();
  const startMidRelX = pinchState.startMidX - canvasRect.left;
  const startMidRelY = pinchState.startMidY - canvasRect.top;
  const contentX = (startMidRelX - pinchState.startPanX) / pinchState.startZoom;
  const contentY = (startMidRelY - pinchState.startPanY) / pinchState.startZoom;

  const curMidRelX = midX - canvasRect.left;
  const curMidRelY = midY - canvasRect.top;

  viewZoom = newZoom;
  viewPanX = curMidRelX - contentX * newZoom;
  viewPanY = curMidRelY - contentY * newZoom;
  applyViewTransform();
}

function onCanvasPinchEnd(e) {
  touchPointers.delete(e.pointerId);
  if (touchPointers.size >= 2) return; // still at least 2 down — keep pinching
  pinchState = null;
  document.removeEventListener("pointermove", onCanvasPinchMove);
  document.removeEventListener("pointerup", onCanvasPinchEnd);
  document.removeEventListener("pointercancel", onCanvasPinchEnd);

  // Exactly one finger still down — resume it as a normal single-finger
  // pan instead of requiring a full lift-and-retouch to keep dragging.
  if (touchPointers.size === 1) {
    const [[, pt]] = touchPointers;
    panState = { startClientX: pt.x, startClientY: pt.y, startPanX: viewPanX, startPanY: viewPanY, moved: true };
    canvas.classList.add("panning");
    document.addEventListener("pointermove", onCanvasPanMove);
    document.addEventListener("pointerup", onCanvasPanUp);
    document.addEventListener("pointercancel", onCanvasPanUp);
  }
}

// The above only covers a click/tap landing on EMPTY CANVAS background —
// clicking anywhere else on the page (the component palette, the code
// editor, the topbar, the serial monitor) never reached it at all, so
// the selection toolbar stayed stuck open no matter where else you
// clicked. This is the actual "click outside closes it" behavior,
// covering the rest of the page in one place rather than wiring a
// deselect call into every other clickable panel individually.
document.addEventListener("pointerdown", (e) => {
  if (canvas.contains(e.target)) return; // canvas has its own handling above (including toolbars, which live inside it)
  if (selectedComponentIds.size === 0 && !selectedWireId) return;
  deselectAll();
});

// Mouse-wheel gestures: plain scroll pans (this is exactly what a
// trackpad's two-finger scroll already sends as wheel deltaX/deltaY, so
// this alone covers trackpad panning too), Ctrl/Cmd+scroll zooms — the
// same split Figma/Google Maps/most modern canvas tools use, and it means
// a plain mouse wheel doesn't fight a laptop's own pinch-to-zoom-the-page
// gesture (which arrives as a Ctrl+wheel event).
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      setZoom(viewZoom * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP));
    } else {
      viewPanX -= e.deltaX;
      viewPanY -= e.deltaY;
      applyViewTransform();
    }
  },
  { passive: false }
);

// `const`/`let` at a classic script's top level don't become window
// properties (only `function` declarations do), so this is the one place
// the circuit's live state is deliberately exposed — Phase 5 (saving
// project_data: {code, components, wires}) needs to reach in from outside
// this file too, not just this file's own click handlers.
window.arduinoLab = {
  placedComponents, wires, placeComponent, getPinCanvasPos, breadboardPlacements,
  // `let`-declared state can't be exported as a live property (reassigning
  // the variable wouldn't update an already-copied value on this object),
  // so these are read on demand instead.
  getSelectedComponentIds: () => selectedComponentIds,
  getSelectedWireId: () => selectedWireId,
  getWireRoutingMode: () => wireRoutingMode,
  getSnappingEnabled: () => snappingEnabled,
  getCurrentProjectId: () => currentProjectId,
};

// ---------------------------------------------------------------------
// Peripheral wiring — binding avr8js's live GPIO state to whatever's
// actually wired on the canvas
// ---------------------------------------------------------------------

// The Uno's fixed silkscreen-pin -> physical AVR port/bit mapping — the
// one piece of hardware knowledge avr8js and @wokwi/elements don't give
// you for free (avr8js only knows ports B/C/D; @wokwi/elements' pinInfo
// only knows silkscreen names like "13" or "A0"). Standard, unchanging
// ATmega328P-on-an-Uno wiring, not something to compute.
const PIN_TO_PORT = {
  0: { port: "D", bit: 0 }, 1: { port: "D", bit: 1 }, 2: { port: "D", bit: 2 }, 3: { port: "D", bit: 3 },
  4: { port: "D", bit: 4 }, 5: { port: "D", bit: 5 }, 6: { port: "D", bit: 6 }, 7: { port: "D", bit: 7 },
  8: { port: "B", bit: 0 }, 9: { port: "B", bit: 1 }, 10: { port: "B", bit: 2 }, 11: { port: "B", bit: 3 },
  12: { port: "B", bit: 4 }, 13: { port: "B", bit: 5 },
  A0: { port: "C", bit: 0 }, A1: { port: "C", bit: 1 }, A2: { port: "C", bit: 2 },
  A3: { port: "C", bit: 3 }, A4: { port: "C", bit: 4 }, A5: { port: "C", bit: 5 },
};

// The Uno's analog pins double as ADC channels 0-5, in the same order —
// avr8js's AVRADC (below) is fed a live voltage per channel index, not
// per pin name.
const ANALOG_CHANNEL = { A0: 0, A1: 1, A2: 2, A3: 3, A4: 4, A5: 5 };

// Arduino's Servo library doesn't use the hardware PWM registers at all —
// it bit-bangs a precise HIGH pulse every ~20ms whose *width* (in
// microseconds) encodes the angle, using these exact constants
// (Servo.h's MIN_PULSE_WIDTH/MAX_PULSE_WIDTH). So a servo's angle can be
// read the same way an LED's on/off state is: watching the same GPIO pin,
// just timing it instead of just reading it.
const SERVO_MIN_PULSE_US = 544;
const SERVO_MAX_PULSE_US = 2400;

// These seven parts expose ZERO interactive control in @wokwi/elements at
// all — confirmed against each one's actual source (PIRMotionSensorElement,
// FlameSensorElement, GasSensorElement, SmallSoundSensorElement,
// BigSoundSensorElement, HeartBeatSensorElement, TiltSwitchElement): pure
// static SVG, no reactive properties, no click handlers, nothing. The
// selection toolbar's "Idle / Triggered" toggle (componentSensorRow in
// editor.ejs, wired up in renderSelectionToolbar/the toolbar click handler
// below) is a control this app adds itself for exactly these tags, so a
// student can still test their code against both states even though the
// underlying part gives them no way to change its reading.
const NO_UI_SENSOR_TAGS = [
  "wokwi-pir-motion-sensor",
  "wokwi-flame-sensor",
  "wokwi-gas-sensor",
  "wokwi-small-sound-sensor",
  "wokwi-big-sound-sensor",
  "wokwi-heart-beat-sensor",
  "wokwi-tilt-switch",
];

// These three read a fixed value with no way to change it either (same
// underlying reason as NO_UI_SENSOR_TAGS above), but the value itself is
// a continuous READING, not an on/off STATE — a slider in the selection
// toolbar (componentSliderRow), not a toggle. `unit` is cosmetic only;
// `min`/`max`/`default` feed the <input type="range"> directly. The
// bindings in bindComponentsToSimulation read comp.sensorValue live
// (falling back to `default` the first time a part is selected), so
// dragging the slider mid-run changes what a running sketch reads.
const SLIDER_SENSOR_TAGS = {
  "wokwi-hc-sr04": { label: "Distance", unit: "cm", min: 2, max: 400, default: 50 },
  "wokwi-photoresistor-sensor": { label: "Light Level", unit: "%", min: 0, max: 100, default: 50 },
  "wokwi-ntc-temperature-sensor": { label: "Temperature", unit: "°C", min: -10, max: 50, default: 25 },
};

// Reuses the exact same componentSensorRow toolbar slot as
// NO_UI_SENSOR_TAGS above, but as a momentary action (click = "send one
// NEC code now"), not a persistent on/off state — wokwi-ir-remote (the
// separate physical remote-control prop) has no pins in @wokwi/elements
// at all, so there's nothing to simulate "pressing a button" on it; this
// is the only way a student can test an IR-receiver sketch at all.
const IR_SEND_TAGS = ["wokwi-ir-receiver"];

// Sensor modules defined in arduinoCustomParts.js (IR obstacle, line
// tracker, touch, hall, soil moisture, water level, LM35) join the same
// toolbar controls: on/off ones get the trigger toggle, readings get a slider.
const CUSTOM_PARTS = window.ArduinoCustomParts || { tags: [], sensors: {}, drivers: {}, motors: [], relays: [], batteries: [], boardLinks: () => null, selfLinks: () => null };
for (const [tag, cfg] of Object.entries(CUSTOM_PARTS.sensors)) {
  if (cfg.kind === "slider") SLIDER_SENSOR_TAGS[tag] = { label: cfg.label, unit: cfg.unit, min: cfg.min, max: cfg.max, default: cfg.default };
  else NO_UI_SENSOR_TAGS.push(tag);
}

// Both boards are the same ATmega328P chip with identical Arduino
// silkscreen pin names ("0"-"13", "A0"-"A5") — confirmed directly against
// @wokwi/elements' ArduinoNanoElement pinInfo, not assumed — so every
// binding below already works for a Nano-only circuit for free once it's
// recognized here as "the board" at all.
const BOARD_TAGS = ["wokwi-arduino-uno", "wokwi-arduino-nano"];

function findArduinoComponent() {
  for (const comp of placedComponents.values()) {
    if (BOARD_TAGS.includes(comp.tag)) return comp;
  }
  return null;
}

// Resolves ALL electrical connectivity for one run: explicit wires, plus
// breadboard rows — holes sharing a node are the same electrical point
// even with no wire drawn between them, which is the entire reason a
// breadboard is useful — plus whatever's been snapped into the board by
// drag-and-drop. A union-find over every "componentId::pin" and
// "breadboardId::holeName" seen: three passes of union() (wires; holes
// sharing a node; snapped placements), then a shared find() answers
// "are these two points connected" for the rest of this run. Rebuilt
// fresh right before each Run — wires/placements can change between
// runs — and built ONCE per run, not once per component checked.
function buildConnectivity() {
  const parent = new Map();
  function find(x) {
    if (!parent.has(x)) parent.set(x, x);
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  for (const wire of wires) {
    union(wire.from.componentId + "::" + wire.from.pin, wire.to.componentId + "::" + wire.to.pin);
  }
  for (const comp of placedComponents.values()) {
    if (comp.tag !== "custom-breadboard" || !comp.el.pinInfo) continue;
    const firstHoleForNode = new Map();
    for (const hole of comp.el.pinInfo) {
      const holeKey = comp.id + "::" + hole.name;
      if (firstHoleForNode.has(hole.node)) {
        union(holeKey, firstHoleForNode.get(hole.node));
      } else {
        firstHoleForNode.set(hole.node, holeKey);
      }
    }
  }
  for (const [pointKey, holeKey] of breadboardPlacements.entries()) {
    union(pointKey, holeKey);
  }
  // A Sensor Shield's S/V/G pins ARE the Arduino's pins / 5V / GND, and a
  // chip's several GND pins are one point (arduinoCustomParts.js).
  const board = findArduinoComponent();
  for (const comp of placedComponents.values()) {
    const boardLinks = board && CUSTOM_PARTS.boardLinks(comp.tag);
    if (boardLinks) for (const [own, bp] of boardLinks) union(comp.id + "::" + own, board.id + "::" + bp);
    const selfLinks = CUSTOM_PARTS.selfLinks(comp.tag);
    if (selfLinks) for (const [a, b] of selfLinks) union(comp.id + "::" + a, comp.id + "::" + b);
  }

  return { find };
}

// Every pin of `comp` electrically connected (directly, or via wires and/
// or a breadboard's shared rows) to a pin of `uno` — {ownPin, arduinoPin}
// for each. O(component pins x Uno pins) `find()` calls, both small, so
// this is cheap even called once per placed component.
function findArduinoConnections(comp, uno, find) {
  if (!comp.el.pinInfo || !uno.el.pinInfo) return [];
  const hits = [];
  for (const ownPin of comp.el.pinInfo) {
    const ownRoot = find(comp.id + "::" + ownPin.name);
    for (const unoPin of uno.el.pinInfo) {
      if (find(uno.id + "::" + unoPin.name) === ownRoot) {
        hits.push({ ownPin: ownPin.name, arduinoPin: unoPin.name });
      }
    }
  }
  return hits;
}

// Which part pins sit on each Arduino pin: { "2": [{tag, pin}], … } — what
// Text → Blocks (textToBlocks.js) uses to pick a part's extension block.
// A part behind a resistor (LED + 220Ω) counts as on that pin too.
function circuitPinParts() {
  const board = findArduinoComponent();
  if (!board) return {};
  const { find } = buildConnectivity();
  const out = {};
  const add = (pin, tag, own) => {
    const list = (out[pin] = out[pin] || []);
    if (!list.some((x) => x.tag === tag && x.pin === own)) list.push({ tag, pin: own });
  };
  const others = [...placedComponents.values()].filter((c) => c !== board && c.tag !== "custom-breadboard");
  for (const comp of others) {
    for (const { ownPin, arduinoPin } of findArduinoConnections(comp, board, find)) {
      add(arduinoPin, comp.tag, ownPin);
      if (comp.tag !== "wokwi-resistor" || !comp.el.pinInfo) continue;
      for (const far of comp.el.pinInfo) {
        if (far.name === ownPin) continue;
        const root = find(comp.id + "::" + far.name);
        // A pull-up/down resistor's far side is 5V/GND — not a part's pin.
        if ((board.el.pinInfo || []).some((bp) => find(board.id + "::" + bp.name) === root)) continue;
        for (const o of others) {
          if (o === comp || !o.el.pinInfo) continue;
          for (const p of o.el.pinInfo) if (find(o.id + "::" + p.name) === root) add(arduinoPin, o.tag, p.name);
        }
      }
    }
  }
  return out;
}
window.ArduinoLabCircuitPins = circuitPinParts;

// Real WS2812 ("NeoPixel") one-wire bit-bang protocol decoder, shared by
// all three addressable-LED parts below. Each bit is a HIGH pulse whose
// WIDTH encodes 0 or 1 (~400ns for a 0, ~800ns for a 1, real WS2812
// datasheet timing — Adafruit_NeoPixel, curated in BUILTIN_LIBRARIES,
// bit-bangs exactly this via cycle-counted timing, which avr8js's
// instruction-level emulation reproduces accurately enough to classify
// reliably), 24 bits per pixel in GRB order (not RGB!), back-to-back with
// no gap between pixels — then a LOW gap long enough to not be a real bit
// (>10us, real hardware needs >50us but this is intentionally generous)
// signals "end of frame, latch it," matching how every NeoPixel library
// actually structures a show() call's output. `applyPixel(index, r, g, b)`
// is the one part-specific piece (a single pixel just sets r/g/b; the
// matrix/ring call their own setPixel(row,col,...)/setPixel(index,...)).
// Shared HD44780 character-grid interpreter (confirmed against the real
// LiquidCrystal.cpp AND LiquidCrystal_I2C.cpp — both libraries drive the
// exact same underlying HD44780 controller and instruction set, just
// getting bytes to it over different wires). Both LCD bindings below
// (parallel 4-bit GPIO, and I2C/PCF8574) decode their own different wire
// protocol down to the same (rs, byte) pairs and feed them here — the
// controller itself doesn't know or care how a byte arrived.
function createHD44780CharGrid(comp, numCols, numRows) {
  // Same row-start-address formula LiquidCrystal.cpp's begin() itself
  // uses (setRowOffsets(0x00, 0x40, cols, 0x40+cols)) — a real,
  // well-known HD44780 controller quirk, not something to compute
  // from scratch.
  const ROW_OFFSETS = [0x00, 0x40, numCols, 0x40 + numCols];
  const characters = comp.el.characters.slice();
  let cursorAddr = 0;
  let incrementCursor = true;

  const addrToIndex = (addr) => {
    let row = 0;
    for (let r = numRows - 1; r >= 0; r--) {
      if (addr >= ROW_OFFSETS[r]) {
        row = r;
        break;
      }
    }
    const col = addr - ROW_OFFSETS[row];
    return row < numRows && col >= 0 && col < numCols ? row * numCols + col : null;
  };

  return {
    handleByte(rs, byte) {
      if (rs) {
        const index = addrToIndex(cursorAddr);
        if (index !== null) characters[index] = byte;
        cursorAddr += incrementCursor ? 1 : -1;
        comp.el.characters = characters.slice();
      } else if (byte === 0x01) {
        characters.fill(0x20);
        cursorAddr = 0;
        comp.el.characters = characters.slice();
      } else if ((byte & 0xfe) === 0x02) {
        cursorAddr = 0;
      } else if ((byte & 0xfc) === 0x04) {
        incrementCursor = !!(byte & 0x02);
      } else if (byte & 0x80) {
        cursorAddr = byte & 0x7f;
      } // else: function set / display control / CGRAM addr / cursor
      // shift — setup/cosmetic, no character-grid state to update.
    },
  };
}

function bindWS2812Strip(cpu, ports, PinState, connections, applyPixel) {
  const dinConn = connections.find((c) => c.ownPin === "DIN");
  if (!dinConn) return;
  const loc = PIN_TO_PORT[dinConn.arduinoPin];
  if (!loc || !ports[loc.port]) return;
  const port = ports[loc.port];

  const BIT_THRESHOLD_CYCLES = (600 / 1_000_000_000) * CPU_HZ; // 600ns — midpoint between a 0-bit's ~400ns and a 1-bit's ~800ns HIGH time
  const IDLE_FLUSH_US = 20; // no further edge within this long after a bit = end of frame, apply it

  let risingAtCycle = null;
  let bitBuffer = [];
  // A sketch that calls show() once and then idles forever (setup()-only,
  // empty loop()) never produces a NEXT rising edge to detect the reset
  // gap against — there IS no "next frame." So the flush can't be
  // edge-triggered at all; it has to be a real idle-timeout, scheduled
  // fresh after every bit and invalidated (via this generation counter,
  // since scheduleAt has no cancel API) the moment another bit arrives
  // before it fires.
  let generation = 0;

  const flush = () => {
    for (let i = 0; i + 24 <= bitBuffer.length; i += 24) {
      let g = 0, r = 0, b = 0;
      for (let bit = 0; bit < 8; bit++) g = (g << 1) | bitBuffer[i + bit];
      for (let bit = 0; bit < 8; bit++) r = (r << 1) | bitBuffer[i + 8 + bit];
      for (let bit = 0; bit < 8; bit++) b = (b << 1) | bitBuffer[i + 16 + bit];
      applyPixel(i / 24, r, g, b);
    }
    bitBuffer = [];
  };

  port.addListener(() => {
    const isHigh = port.pinState(loc.bit) === PinState.High;
    if (isHigh) {
      risingAtCycle = cpu.cycles;
    } else {
      if (risingAtCycle !== null) {
        bitBuffer.push(cpu.cycles - risingAtCycle > BIT_THRESHOLD_CYCLES ? 1 : 0);
        risingAtCycle = null;
        const myGeneration = ++generation;
        scheduleAt(cpu, IDLE_FLUSH_US, () => {
          if (myGeneration === generation) flush();
        });
      }
    }
  });
}

// Wires up every non-Arduino placed component against the just-started
// simulation and returns a cleanup function. Re-run fresh on every Run
// click (see runSketch) — components/wires can change between runs.
//
// `cpu` is only needed for the servo's pulse-width timing; `adc` is only
// needed for the analog parts; `i2cDevices` is the shared registry any
// I2C part (SSD1306/DS1307/MPU6050) pushes its own {address, onConnect,
// onWrite, onRead} device object into — see the AVRTWI eventHandler set
// up in runSketch, which dispatches real Wire.h traffic to whichever
// entry here matches the address the sketch actually addressed.
// Motors, motor drivers (L298N / L293D), relay modules and batteries
// (arduinoCustomParts.js). Unlike a sensor or an LED, a motor is usually NOT
// wired to the Arduino at all: it hangs off a driver's OUT pins, or off a
// relay's NO/COM contacts, and the driver/relay is what the Arduino drives.
// So this works out the voltage on any wire ("net") by walking back to
// whatever drives it:
//   Arduino pin        -> its level; with analogWrite() the PWM duty (0..1),
//                         measured from the real pin edges avr8js produces
//   Arduino 5V/VIN     -> 1, GND -> 0, battery + -> 1, battery - -> 0
//   driver OUTx        -> INx level x enable level, if the driver has motor
//                         power on +12V/VS (unwired L298N ENA/ENB = jumper on)
//   relay NO/NC/COM    -> connected through to COM/NO/NC by the coil state
// Re-evaluated ~30 times a second while the sketch runs. A motor's speed is
// the difference between its two terminals (-1..1, sign = direction).
// An Arduino I/O pin can't really power a motor (about 20 mA), so a motor
// driven straight from one doesn't turn and says why.
const POWER_SUPPLY_PINS = { "5V": 1, VIN: 1, IOREF: 1, "3.3V": 0.66 };
function bindPoweredParts(cpu, ports, PinState, find, board) {
  const comps = [...placedComponents.values()];
  const isMotor = (c) => CUSTOM_PARTS.motors.includes(c.tag);
  const isRelay = (c) => CUSTOM_PARTS.relays.includes(c.tag);
  const isBattery = (c) => CUSTOM_PARTS.batteries.includes(c.tag);
  const driverOf = (c) => CUSTOM_PARTS.drivers[c.tag];
  if (!comps.some((c) => isMotor(c) || isRelay(c) || driverOf(c))) return () => {};

  const netOf = (comp, pin) => find(comp.id + "::" + pin);
  const members = new Map(); // net -> [{comp, pin}]
  for (const comp of comps) {
    for (const p of comp.el.pinInfo || []) {
      const n = netOf(comp, p.name);
      if (!members.has(n)) members.set(n, []);
      members.get(n).push({ comp, pin: p.name });
    }
  }

  // PWM-aware level of one Arduino pin: share of time it was HIGH since the
  // last evaluation (so analogWrite(pin, 128) reads ~0.5).
  const trackers = new Map();
  function tracker(pin) {
    let t = trackers.get(pin);
    if (t) return t;
    const loc = PIN_TO_PORT[pin];
    const port = ports[loc.port];
    const high = () => port.pinState(loc.bit) === PinState.High;
    t = { state: high(), lastEdge: cpu.cycles, highAcc: 0, winStart: cpu.cycles };
    t.value = t.state ? 1 : 0;
    port.addListener(() => {
      const st = high();
      if (st === t.state) return;
      if (t.state) t.highAcc += cpu.cycles - t.lastEdge;
      t.state = st;
      t.lastEdge = cpu.cycles;
    });
    t.sample = () => {
      const now = cpu.cycles, win = now - t.winStart;
      const highCycles = t.highAcc + (t.state ? now - t.lastEdge : 0);
      t.value = win > 4000 ? highCycles / win : t.state ? 1 : 0;
      t.highAcc = 0; t.lastEdge = now; t.winStart = now;
    };
    trackers.set(pin, t);
    return t;
  }

  // {v: 0..1, weak} or null when nothing drives the net (floating).
  let cache = new Map();
  function level(net, seen = new Set()) {
    if (cache.has(net)) return cache.get(net);
    if (seen.has(net)) return null;
    seen.add(net);
    let out = null;
    for (const { comp, pin } of members.get(net) || []) {
      if (comp === board) out = boardLevel(pin);
      else if (isBattery(comp)) out = pin === "+" ? { v: 1 } : pin === "-" ? { v: 0 } : null;
      else if (driverOf(comp)) out = driverPin(comp, pin, seen);
      else if (isRelay(comp)) out = relayPin(comp, pin, seen);
      if (out) break;
    }
    seen.delete(net);
    cache.set(net, out);
    return out;
  }
  function boardLevel(pin) {
    if (/^GND/.test(pin)) return { v: 0 };
    if (pin in POWER_SUPPLY_PINS) return { v: POWER_SUPPLY_PINS[pin] };
    const loc = PIN_TO_PORT[pin];
    if (!loc || !ports[loc.port]) return null;
    const st = ports[loc.port].pinState(loc.bit);
    if (st === PinState.Input || st === PinState.InputPullup) return null; // not an output
    return { v: tracker(pin).value, weak: true };
  }
  const on = (lv) => !!lv && lv.v > 0.5;
  function driverPowered(comp, seen) {
    const d = driverOf(comp);
    return on(level(netOf(comp, d.supply), seen));
  }
  function driverPin(comp, pin, seen) {
    const d = driverOf(comp);
    if (pin === d.regulator) return driverPowered(comp, seen) ? { v: 1 } : null; // L298N's 5V regulator output
    const o = d.outputs[pin];
    if (!o || !driverPowered(comp, seen)) return null;
    const en = level(netOf(comp, o.en), seen);
    const enV = en ? en.v : d.enDefault;
    if (enV <= 0.01) return null; // disabled: outputs off, the motor coasts
    const inp = level(netOf(comp, o.in), seen);
    return { v: Math.min(1, (inp ? inp.v : 0) * Math.min(1, enV)) };
  }
  function relayEnergized(comp, seen) {
    return on(level(netOf(comp, "VCC"), seen)) && on(level(netOf(comp, "SIG"), seen));
  }
  function relayPin(comp, pin, seen) {
    if (!["NO", "NC", "COM"].includes(pin)) return null;
    const energized = relayEnergized(comp, seen);
    if (pin === "COM") return level(netOf(comp, energized ? "NO" : "NC"), seen);
    if ((pin === "NO") === energized) {
      const lv = level(netOf(comp, "COM"), seen);
      return lv ? { v: lv.v, weak: lv.weak } : null;
    }
    return null;
  }

  function evaluate() {
    cache = new Map();
    for (const t of trackers.values()) t.sample();
    for (const comp of comps) {
      if (isRelay(comp)) comp.el.energized = relayEnergized(comp, new Set());
      else if (driverOf(comp)) {
        const powered = driverPowered(comp, new Set());
        comp.el.powered = powered;
        comp.el.warning = powered ? "" : `No motor power: connect a battery (or 5V) to ${driverOf(comp).supply} and GND`;
      } else if (isMotor(comp)) {
        const a = level(netOf(comp, "M+"));
        const b = level(netOf(comp, "M-"));
        let speed = a && b ? a.v - b.v : 0;
        let warning = "";
        if (speed && ((a && a.weak) || (b && b.weak))) {
          warning = "An Arduino pin can't power a motor — use a motor driver (L298N / L293D) or a relay";
          speed = 0;
        }
        comp.el.speed = speed;
        comp.el.warning = warning;
      }
    }
  }
  evaluate();
  const timer = setInterval(evaluate, 30);
  return function unbindPowered() {
    clearInterval(timer);
    for (const comp of comps) {
      if (isMotor(comp)) { comp.el.speed = 0; comp.el.warning = ""; }
      if (isRelay(comp)) comp.el.energized = false;
      if (driverOf(comp)) { comp.el.powered = false; comp.el.warning = ""; }
    }
  };
}

function bindComponentsToSimulation(cpu, ports, PinState, adc, i2cDevices, spiDevices) {
  const uno = findArduinoComponent();
  const boundVisuals = []; // {el, prop, resetValue} — restored on stop
  const eventListeners = []; // {el, type, handler} — removed on stop

  if (!uno) return () => {}; // nothing to bind without a board on the canvas
  const { find } = buildConnectivity();
  const unbindPowered = bindPoweredParts(cpu, ports, PinState, find, uno);

  for (const comp of placedComponents.values()) {
    if (comp.id === uno.id || comp.tag === "custom-breadboard") continue;
    const connections = findArduinoConnections(comp, uno, find);
    if (!connections.length) continue;

    const customSensor = CUSTOM_PARTS.sensors[comp.tag];
    if (customSensor) {
      // Sensor modules from arduinoCustomParts.js: each output pin is a
      // voltage. Wired to an analog pin it's an analogRead() value; wired to
      // a digital pin it reads HIGH above 2.5V.
      const apply = () => {
        const state = { triggered: !!comp.sensorTriggered, value: comp.sensorValue ?? customSensor.default };
        const volts = customSensor.outputs(state);
        for (const { ownPin, arduinoPin } of connections) {
          if (!(ownPin in volts)) continue;
          const v = volts[ownPin];
          const channel = ANALOG_CHANNEL[arduinoPin];
          if (adc && channel !== undefined) adc.channelValues[channel] = v;
          const loc = PIN_TO_PORT[arduinoPin];
          if (loc && ports[loc.port]) ports[loc.port].setPin(loc.bit, v > 2.5);
        }
        if (customSensor.detecting) comp.el.detecting = customSensor.detecting(state);
        if (customSensor.level) comp.el.level = customSensor.level(state);
      };
      apply();
      comp.el.addEventListener("sensor-value-change", apply);
      eventListeners.push({ el: comp.el, type: "sensor-value-change", handler: apply });
      boundVisuals.push({ el: comp.el, prop: "detecting", resetValue: false });
      continue;
    }

    if (comp.tag === "wokwi-led" || comp.tag === "wokwi-buzzer") {
      const prop = comp.tag === "wokwi-led" ? "value" : "hasSignal";
      for (const { arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue; // e.g. wired to GND — nothing to listen to
        const port = ports[loc.port];
        const listener = () => {
          comp.el[prop] = port.pinState(loc.bit) === PinState.High;
        };
        port.addListener(listener);
        comp.el[prop] = port.pinState(loc.bit) === PinState.High; // set the initial state — addListener only fires on change
        boundVisuals.push({ el: comp.el, prop, resetValue: false });
      }
    } else if (comp.tag === "wokwi-rgb-led") {
      // Each color channel is its own pin/leg — treated as plain digital
      // on/off for now (a real digitalWrite(HIGH/LOW) per color, the
      // common intro-level way this part gets used); true analogWrite()
      // PWM brightness per channel is a natural fast-follow.
      const PIN_TO_PROP = { R: "ledRed", G: "ledGreen", B: "ledBlue" };
      for (const { ownPin, arduinoPin } of connections) {
        const prop = PIN_TO_PROP[ownPin];
        if (!prop) continue; // COM is the shared reference leg, not driven
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        const listener = () => {
          comp.el[prop] = port.pinState(loc.bit) === PinState.High ? 1 : 0;
        };
        port.addListener(listener);
        comp.el[prop] = port.pinState(loc.bit) === PinState.High ? 1 : 0;
        boundVisuals.push({ el: comp.el, prop, resetValue: 0 });
      }
    } else if (comp.tag === "wokwi-servo") {
      for (const { arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        let risingAtCycle = null;
        const listener = () => {
          const isHigh = port.pinState(loc.bit) === PinState.High;
          if (isHigh) {
            risingAtCycle = cpu.cycles;
            return;
          }
          if (risingAtCycle === null) return;
          const pulseUs = ((cpu.cycles - risingAtCycle) / CPU_HZ) * 1_000_000;
          risingAtCycle = null;
          const span = SERVO_MAX_PULSE_US - SERVO_MIN_PULSE_US;
          const angle = ((pulseUs - SERVO_MIN_PULSE_US) / span) * 180;
          comp.el.angle = Math.max(0, Math.min(180, angle));
        };
        port.addListener(listener);
        boundVisuals.push({ el: comp.el, prop: "angle", resetValue: 0 });
      }
    } else if (comp.tag === "wokwi-pushbutton" || comp.tag === "wokwi-pushbutton-6mm") {
      // The 6mm tactile button dispatches the exact same button-press/
      // button-release events as the full-size pushbutton (confirmed
      // against @wokwi/elements' Pushbutton6mmElement source) — same
      // binding, just a second tag recognized by it.
      for (const { arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue; // the leg wired to GND, not the signal leg
        const port = ports[loc.port];
        // Idle HIGH, matching the standard pinMode(pin, INPUT_PULLUP) this
        // wiring implies — pressed pulls it LOW, exactly like a real button.
        port.setPin(loc.bit, true);
        const onPress = () => port.setPin(loc.bit, false);
        const onRelease = () => port.setPin(loc.bit, true);
        comp.el.addEventListener("button-press", onPress);
        comp.el.addEventListener("button-release", onRelease);
        eventListeners.push({ el: comp.el, type: "button-press", handler: onPress });
        eventListeners.push({ el: comp.el, type: "button-release", handler: onRelease });
      }
    } else if (comp.tag === "wokwi-slide-switch") {
      for (const { arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        const applyState = () => port.setPin(loc.bit, !!comp.el.value);
        applyState();
        comp.el.addEventListener("input", applyState);
        eventListeners.push({ el: comp.el, type: "input", handler: applyState });
      }
    } else if (comp.tag === "wokwi-potentiometer" || comp.tag === "wokwi-slide-potentiometer") {
      // The slide variant exposes the identical SIG/min/max/value contract
      // and fires the same "input" event (confirmed against
      // @wokwi/elements' SlidePotentiometerElement source) — a drop-in
      // second tag for the exact same binding.
      if (!adc) continue;
      for (const { ownPin, arduinoPin } of connections) {
        if (ownPin !== "SIG") continue; // GND/VCC legs carry no signal of their own
        const channel = ANALOG_CHANNEL[arduinoPin];
        if (channel === undefined) continue; // wired to a non-analog pin — nothing we can feed
        const applyValue = () => {
          const range = comp.el.max - comp.el.min || 1;
          adc.channelValues[channel] = ((comp.el.value - comp.el.min) / range) * 5;
        };
        applyValue();
        comp.el.addEventListener("input", applyValue);
        eventListeners.push({ el: comp.el, type: "input", handler: applyValue });
      }
    } else if (comp.tag === "wokwi-photoresistor-sensor" || comp.tag === "wokwi-ntc-temperature-sensor") {
      // Neither part has an interactive "light level"/"temperature"
      // control on the element itself (unlike the potentiometer's
      // draggable knob) — this app adds its own, the selection toolbar's
      // Light Level/Temperature slider (SLIDER_SENSOR_TAGS,
      // componentSliderRow), driving a real ADC round-trip that updates
      // live as the slider moves. Temperature is a plain linear map over
      // the slider's -10..50C range, not a real NTC thermistor curve
      // (those vary by beta coefficient/reference resistance — there's no
      // single "generic NTC" formula to be accurate to), same spirit as
      // every other honestly-simplified fixed-value sensor here.
      if (!adc) continue;
      const pinName = comp.tag === "wokwi-photoresistor-sensor" ? "AO" : "OUT";
      const config = SLIDER_SENSOR_TAGS[comp.tag];
      const toVoltage = (value) =>
        comp.tag === "wokwi-photoresistor-sensor" ? (value / 100) * 5 : ((value - config.min) / (config.max - config.min)) * 5;
      for (const { ownPin, arduinoPin } of connections) {
        if (ownPin !== pinName) continue;
        const channel = ANALOG_CHANNEL[arduinoPin];
        if (channel === undefined) continue;
        const applyValue = () => {
          adc.channelValues[channel] = toVoltage(comp.sensorValue ?? config.default);
        };
        applyValue();
        comp.el.addEventListener("sensor-value-change", applyValue);
        eventListeners.push({ el: comp.el, type: "sensor-value-change", handler: applyValue });
      }
    } else if (comp.tag === "wokwi-analog-joystick") {
      // VERT/HORZ are analog axes (xValue/yValue, -1..1, "input" event);
      // SEL is a plain digital pushbutton — identical button-press/
      // button-release contract to the standalone pushbutton above.
      // Confirmed against @wokwi/elements' AnalogJoystickElement source.
      if (adc) {
        for (const { ownPin, arduinoPin } of connections) {
          const axisProp = ownPin === "VERT" ? "yValue" : ownPin === "HORZ" ? "xValue" : null;
          if (!axisProp) continue;
          const channel = ANALOG_CHANNEL[arduinoPin];
          if (channel === undefined) continue;
          const applyValue = () => {
            adc.channelValues[channel] = ((comp.el[axisProp] + 1) / 2) * 5;
          };
          applyValue();
          comp.el.addEventListener("input", applyValue);
          eventListeners.push({ el: comp.el, type: "input", handler: applyValue });
        }
      }
      for (const { ownPin, arduinoPin } of connections) {
        if (ownPin !== "SEL") continue;
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        port.setPin(loc.bit, true);
        const onPress = () => port.setPin(loc.bit, false);
        const onRelease = () => port.setPin(loc.bit, true);
        comp.el.addEventListener("button-press", onPress);
        comp.el.addEventListener("button-release", onRelease);
        eventListeners.push({ el: comp.el, type: "button-press", handler: onPress });
        eventListeners.push({ el: comp.el, type: "button-release", handler: onRelease });
      }
    } else if (comp.tag === "wokwi-dip-switch-8") {
      // Eight independent switches, pin-named "1a".."8a" paired with
      // "1b".."8b" (confirmed against @wokwi/elements' DipSwitch8Element
      // source). Same simplified model as the single slide switch above —
      // each switch directly drives its own "Na" leg's digital level, not
      // full continuity through to whatever "Nb" is wired to (this app
      // doesn't model wire continuity *through* a component anywhere
      // else either). Re-applied to all bound legs on any single toggle,
      // since one "switch-change" event doesn't say which pin listeners
      // to skip.
      const bound = [];
      for (const { ownPin, arduinoPin } of connections) {
        const match = /^(\d)a$/.exec(ownPin);
        if (!match) continue; // the "Nb" legs carry no signal of their own
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        bound.push({ index: Number(match[1]) - 1, port: ports[loc.port], bit: loc.bit });
      }
      if (bound.length) {
        const applyAll = () => {
          for (const { index, port, bit } of bound) port.setPin(bit, !!comp.el.values[index]);
        };
        applyAll();
        comp.el.addEventListener("switch-change", applyAll);
        eventListeners.push({ el: comp.el, type: "switch-change", handler: applyAll });
      }
    } else if (comp.tag === "wokwi-led-bar-graph") {
      // Ten independent LEDs, each with its own anode pin A1-A10 (paired
      // cathode legs C1-C10 carry no signal of their own) — same
      // pin-per-property idea as the RGB LED above, just ten of them.
      // `values` is a Lit array property: mutating an index in place
      // doesn't trigger a re-render, only reassigning the array does, so
      // every listener below writes a fresh array back.
      const values = comp.el.values.slice();
      let touched = false;
      for (const { ownPin, arduinoPin } of connections) {
        const match = /^A(\d+)$/.exec(ownPin);
        if (!match) continue;
        const index = Number(match[1]) - 1;
        if (index < 0 || index >= values.length) continue;
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        touched = true;
        const listener = () => {
          values[index] = port.pinState(loc.bit) === PinState.High ? 1 : 0;
          comp.el.values = values.slice();
        };
        port.addListener(listener);
        values[index] = port.pinState(loc.bit) === PinState.High ? 1 : 0;
      }
      if (touched) {
        comp.el.values = values.slice();
        boundVisuals.push({ el: comp.el, prop: "values", resetValue: values.map(() => 0) });
      }
    } else if (comp.tag === "wokwi-7segment") {
      // Segment pins A-G plus the decimal point, in the same order as the
      // `values` array (confirmed against @wokwi/elements'
      // SevenSegmentElement source — the default single-digit pinout;
      // the multi-digit variants' per-digit multiplexing isn't modeled).
      const SEGMENT_INDEX = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, DP: 7 };
      const values = comp.el.values.slice();
      let touched = false;
      for (const { ownPin, arduinoPin } of connections) {
        const index = SEGMENT_INDEX[ownPin];
        if (index === undefined) continue; // the COM legs carry no signal of their own
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        touched = true;
        const listener = () => {
          values[index] = port.pinState(loc.bit) === PinState.High ? 1 : 0;
          comp.el.values = values.slice();
        };
        port.addListener(listener);
        values[index] = port.pinState(loc.bit) === PinState.High ? 1 : 0;
      }
      if (touched) {
        comp.el.values = values.slice();
        boundVisuals.push({ el: comp.el, prop: "values", resetValue: values.map(() => 0) });
      }
    } else if (comp.tag === "wokwi-hc-sr04") {
      // Real single-wire-per-pin ultrasonic protocol: the sketch pulses
      // TRIG high for >=10us, and the sensor replies with an ECHO pulse
      // whose WIDTH (not level) encodes distance — duration_us ≈
      // distance_cm * 58 (round trip at the speed of sound), the exact
      // formula every real HC-SR04 tutorial's code already assumes. No
      // interactive "distance" control exists on this part at all
      // (confirmed against @wokwi/elements' HCSR04Element source — pure
      // SVG, zero reactive properties), so this app adds its own — the
      // selection toolbar's Distance slider (SLIDER_SENSOR_TAGS,
      // componentSliderRow) — reading comp.sensorValue fresh on every
      // trigger, so dragging it mid-run changes the very next reading.
      const ECHO_START_DELAY_US = 150; // a real sensor takes a short beat before the echo starts
      let trigLoc = null, echoLoc = null;
      for (const { ownPin, arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        if (ownPin === "TRIG") trigLoc = loc;
        else if (ownPin === "ECHO") echoLoc = loc;
      }
      if (trigLoc && echoLoc) {
        const trigPort = ports[trigLoc.port];
        const echoPort = ports[echoLoc.port];
        let risingAtCycle = null;
        const listener = () => {
          const isHigh = trigPort.pinState(trigLoc.bit) === PinState.High;
          if (isHigh) {
            risingAtCycle = cpu.cycles;
            return;
          }
          if (risingAtCycle === null) return;
          const pulseUs = ((cpu.cycles - risingAtCycle) / CPU_HZ) * 1_000_000;
          risingAtCycle = null;
          if (pulseUs < 10) return; // too short to be a real trigger
          const distanceCm = comp.sensorValue ?? SLIDER_SENSOR_TAGS["wokwi-hc-sr04"].default;
          const echoDurationUs = distanceCm * 58;
          scheduleAt(cpu, ECHO_START_DELAY_US, () => {
            echoPort.setPin(echoLoc.bit, true);
            scheduleAt(cpu, echoDurationUs, () => echoPort.setPin(echoLoc.bit, false));
          });
        };
        trigPort.addListener(listener);
        echoPort.setPin(echoLoc.bit, false); // idle low
      }
    } else if (comp.tag === "wokwi-ky-040") {
      // Real quadrature output: rotating one detent walks CLK/DT through
      // the actual 4-phase Gray-code sequence a real encoder produces.
      // Confirmed against @wokwi/elements' KY040Element source that its
      // arrow clicks dispatch a single discrete "rotate-cw"/"rotate-ccw"
      // event per detent (not continuous motion), so stepping through the
      // sequence once per event is the correct model, not a shortcut. SW
      // is a plain digital pushbutton — identical button-press/
      // button-release contract to the standalone pushbutton above.
      const PHASE_US = 500; // per-quarter-step timing, fast but readable by any polling loop
      let clkLoc = null, dtLoc = null;
      for (const { ownPin, arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        if (ownPin === "CLK") clkLoc = loc;
        else if (ownPin === "DT") dtLoc = loc;
      }
      if (clkLoc && dtLoc) {
        const clkPort = ports[clkLoc.port];
        const dtPort = ports[dtLoc.port];
        clkPort.setPin(clkLoc.bit, true); // idle HIGH
        dtPort.setPin(dtLoc.bit, true);
        const runSequence = (phases) => {
          phases.forEach(([clk, dt], i) => {
            scheduleAt(cpu, PHASE_US * (i + 1), () => {
              clkPort.setPin(clkLoc.bit, clk);
              dtPort.setPin(dtLoc.bit, dt);
            });
          });
        };
        const onCw = () => runSequence([[false, true], [false, false], [true, false], [true, true]]);
        const onCcw = () => runSequence([[true, false], [false, false], [false, true], [true, true]]);
        comp.el.addEventListener("rotate-cw", onCw);
        comp.el.addEventListener("rotate-ccw", onCcw);
        eventListeners.push({ el: comp.el, type: "rotate-cw", handler: onCw });
        eventListeners.push({ el: comp.el, type: "rotate-ccw", handler: onCcw });
      }
      for (const { ownPin, arduinoPin } of connections) {
        if (ownPin !== "SW") continue;
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        port.setPin(loc.bit, true);
        const onPress = () => port.setPin(loc.bit, false);
        const onRelease = () => port.setPin(loc.bit, true);
        comp.el.addEventListener("button-press", onPress);
        comp.el.addEventListener("button-release", onRelease);
        eventListeners.push({ el: comp.el, type: "button-press", handler: onPress });
        eventListeners.push({ el: comp.el, type: "button-release", handler: onRelease });
      }
    } else if (comp.tag === "wokwi-membrane-keypad") {
      // Real matrix-scan protocol: the Keypad library (curated in
      // BUILTIN_LIBRARIES, arduinoCompileService.js) drives one ROW pin
      // LOW at a time while reading COLUMN pins (pulled HIGH via
      // INPUT_PULLUP) — a pressed key at that row/column briefly bridges
      // them, pulling its column LOW. Recomputed on every row-pin change
      // AND on every press/release, since either can flip what a column
      // should currently read. Adapts to either the 3- or 4-column pinout
      // automatically, since rowLocs/colLocs only ever contain whatever's
      // actually wired.
      const rowLocs = {};
      const colLocs = {};
      for (const { ownPin, arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const rowMatch = /^R(\d+)$/.exec(ownPin);
        const colMatch = /^C(\d+)$/.exec(ownPin);
        if (rowMatch) rowLocs[Number(rowMatch[1]) - 1] = loc;
        else if (colMatch) colLocs[Number(colMatch[1]) - 1] = loc;
      }
      if (Object.keys(rowLocs).length && Object.keys(colLocs).length) {
        // Works in BOTH scan directions: the standard Keypad library drives
        // each COLUMN low and reads the ROWS (pulled up), while some
        // hand-written sketches drive rows and read columns. A pin reads LOW
        // only when a pressed key connects it to a line the sketch is
        // currently driving LOW; otherwise it idles HIGH (pull-up). Before
        // this, only rows→columns was modelled, so the library read every
        // row as LOW and saw all 16 keys pressed at once.
        const isDrivenLow = (loc) => ports[loc.port].pinState(loc.bit) === PinState.Low;
        const recompute = () => {
          const pressed = [...comp.el.pressedKeys].map((key) => comp.el.keyIndex(key));
          for (const [rStr, rowLoc] of Object.entries(rowLocs)) {
            const r = Number(rStr);
            const low = pressed.some(({ row, column }) => row === r && colLocs[column] && isDrivenLow(colLocs[column]));
            ports[rowLoc.port].setPin(rowLoc.bit, !low);
          }
          for (const [cStr, colLoc] of Object.entries(colLocs)) {
            const c = Number(cStr);
            const low = pressed.some(({ row, column }) => column === c && rowLocs[row] && isDrivenLow(rowLocs[row]));
            ports[colLoc.port].setPin(colLoc.bit, !low);
          }
        };
        recompute();
        const portsToWatch = new Set([...Object.values(rowLocs), ...Object.values(colLocs)].map((loc) => ports[loc.port]));
        for (const port of portsToWatch) port.addListener(recompute);
        comp.el.addEventListener("button-press", recompute);
        comp.el.addEventListener("button-release", recompute);
        eventListeners.push({ el: comp.el, type: "button-press", handler: recompute });
        eventListeners.push({ el: comp.el, type: "button-release", handler: recompute });
      }
    } else if (comp.tag === "wokwi-stepper-motor" || comp.tag === "wokwi-biaxial-stepper") {
      // Real 4-wire bipolar full-step decoding: watches all four coil
      // pins (A-/A+/B+/B-) and matches their live combination against the
      // standard drive sequence Arduino's own built-in Stepper.h library
      // uses internally (Stepper::stepMotor's case 0-3) — moving between
      // two ADJACENT table entries, in either direction, is one real
      // physical step. wokwi-biaxial-stepper is two steppers fused into
      // one part but @wokwi/elements only exposes ONE set of coil pins on
      // it, so driving its single `angle` the same way is the most
      // correct behavior available.
      const STEPPER_SEQUENCE = [
        { Ap: true, Am: false, Bp: true, Bm: false },
        { Ap: false, Am: true, Bp: true, Bm: false },
        { Ap: false, Am: true, Bp: false, Bm: true },
        { Ap: true, Am: false, Bp: false, Bm: true },
      ];
      const DEGREES_PER_STEP = 1.8; // standard 200-steps/rev full-step motor
      const locByPin = {};
      for (const { ownPin, arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (loc && ports[loc.port] && ["A-", "A+", "B+", "B-"].includes(ownPin)) locByPin[ownPin] = loc;
      }
      if (locByPin["A-"] && locByPin["A+"] && locByPin["B+"] && locByPin["B-"]) {
        let lastIndex = null;
        const readState = () => ({
          Ap: ports[locByPin["A+"].port].pinState(locByPin["A+"].bit) === PinState.High,
          Am: ports[locByPin["A-"].port].pinState(locByPin["A-"].bit) === PinState.High,
          Bp: ports[locByPin["B+"].port].pinState(locByPin["B+"].bit) === PinState.High,
          Bm: ports[locByPin["B-"].port].pinState(locByPin["B-"].bit) === PinState.High,
        });
        const sameState = (a, b) => a.Ap === b.Ap && a.Am === b.Am && a.Bp === b.Bp && a.Bm === b.Bm;
        const listener = () => {
          const state = readState();
          const index = STEPPER_SEQUENCE.findIndex((s) => sameState(s, state));
          if (index === -1) return; // not a recognized drive combo — ignore
          if (lastIndex === null) {
            lastIndex = index;
            return;
          }
          if (index === lastIndex) return;
          const diff = (index - lastIndex + 4) % 4;
          if (diff === 1) comp.el.angle = (comp.el.angle + DEGREES_PER_STEP) % 360;
          else if (diff === 3) comp.el.angle = (comp.el.angle - DEGREES_PER_STEP + 360) % 360;
          // diff === 2 means two steps happened between checks —
          // direction is ambiguous, so just re-sync position without
          // guessing which way it went.
          lastIndex = index;
        };
        for (const loc of Object.values(locByPin)) ports[loc.port].addListener(listener);
        boundVisuals.push({ el: comp.el, prop: "angle", resetValue: 0 });
      }
    } else if (comp.tag === "wokwi-ks2e-m-dc5") {
      // No reactive "energized" property or visual difference exists on
      // this part in @wokwi/elements at all (confirmed against
      // KS2EMDC5Element's source — pure static SVG). Coil detection below
      // is real: COIL1/COIL2 driven HIGH energizes that relay (the
      // standard "digitalWrite(coilPin, HIGH) energizes the coil"
      // teaching pattern), surfaced via a CSS class this app adds itself
      // (.relay-energized-1/-2 in arduino.css) since the part can't show
      // it any other way.
      //
      // Known gap, not silently skipped: this app's wiring connectivity
      // (buildConnectivity, above) is computed ONCE at Run start. A real
      // energized relay changes which of NO/NC its common pin P is
      // actually connected to — a live topology change mid-run, which
      // isn't modeled here. A student gets correct, real coil on/off
      // feedback; a downstream part wired through P won't dynamically
      // re-route between NO and NC while a sketch is running.
      for (const relayNum of [1, 2]) {
        const conn = connections.find((c) => c.ownPin === `COIL${relayNum}`);
        if (!conn) continue;
        const loc = PIN_TO_PORT[conn.arduinoPin];
        if (!loc || !ports[loc.port]) continue;
        const port = ports[loc.port];
        const cssClass = `relay-energized-${relayNum}`;
        const originalClassName = comp.el.className;
        const listener = () => {
          comp.el.classList.toggle(cssClass, port.pinState(loc.bit) === PinState.High);
        };
        port.addListener(listener);
        listener();
        boundVisuals.push({ el: comp.el, prop: "className", resetValue: originalClassName });
      }
    } else if (NO_UI_SENSOR_TAGS.includes(comp.tag)) {
      // See NO_UI_SENSOR_TAGS's own comment: none of these parts expose
      // ANY interactive control in @wokwi/elements itself, so the
      // Idle/Triggered toggle in the selection toolbar (componentSensorRow)
      // is a control this app adds itself, dispatching "sensor-value-change"
      // on toggle so this binding reacts live — same event-driven shape as
      // every other input device above.
      const applyState = () => {
        const triggered = !!comp.sensorTriggered;
        for (const { ownPin, arduinoPin } of connections) {
          const loc = PIN_TO_PORT[arduinoPin];
          if (!loc || !ports[loc.port]) continue;
          const port = ports[loc.port];
          if (ownPin === "OUT" || ownPin === "DOUT") {
            // PIR/tilt (OUT) are wired active-HIGH; the multi-pin
            // modules' digital threshold pin (DOUT) is active-LOW — both
            // match their real hardware's most common convention.
            const activeHigh = ownPin === "OUT";
            port.setPin(loc.bit, activeHigh ? triggered : !triggered);
          } else if (ownPin === "AOUT" && adc) {
            const channel = ANALOG_CHANNEL[arduinoPin];
            if (channel !== undefined) adc.channelValues[channel] = triggered ? 4 : 0.5;
          }
        }
      };
      applyState();
      comp.el.addEventListener("sensor-value-change", applyState);
      eventListeners.push({ el: comp.el, type: "sensor-value-change", handler: applyState });
    } else if (comp.tag === "wokwi-ds1307" && i2cDevices) {
      // Wire.h talks to the ATmega328P's hardware TWI peripheral over its
      // FIXED SDA/SCL pins (A4/A5 on an Uno/Nano) — not bit-banged GPIO —
      // confirmed against avr8js's own twi.js source. So this only checks
      // that SDA/SCL are wired there (the same "did the student wire this
      // correctly" gate every other binding has) and registers a real
      // I2C device with the shared bus dispatcher set up in runSketch,
      // instead of touching `ports` directly.
      const wired =
        connections.some((c) => c.ownPin === "SDA" && c.arduinoPin === "A4") &&
        connections.some((c) => c.ownPin === "SCL" && c.arduinoPin === "A5");
      if (wired) {
        // A live simulated clock: RTClib's rtc.adjust(DateTime(...)) —
        // which writes all 7 time/date registers in one burst — re-anchors
        // this; rtc.now() reads it back, ticking forward in real
        // wall-clock time exactly like a battery-backed RTC chip would.
        let epochMs = Date.now();
        let anchorWallMs = performance.now();
        const currentDate = () => new Date(epochMs + (performance.now() - anchorWallMs));
        const toBCD = (n) => ((Math.floor(n / 10) << 4) | (n % 10)) & 0xff;
        const fromBCD = (b) => (b >> 4) * 10 + (b & 0x0f);
        let regPointer = 0;
        let firstWriteByte = true; // the first byte of a WRITE transaction is always the register pointer
        i2cDevices.push({
          address: 0x68,
          onConnect() {
            firstWriteByte = true;
          },
          onWrite(byte) {
            if (firstWriteByte) {
              regPointer = byte % 8;
              firstWriteByte = false;
              return true;
            }
            if (regPointer <= 6) {
              const d = currentDate();
              const parts = {
                seconds: d.getSeconds(), minutes: d.getMinutes(), hours: d.getHours(),
                day: d.getDay() + 1, date: d.getDate(), month: d.getMonth() + 1, year: d.getFullYear() % 100,
              };
              const field = ["seconds", "minutes", "hours", "day", "date", "month", "year"][regPointer];
              const mask = regPointer === 0 ? 0x7f : regPointer === 2 ? 0x3f : 0xff; // CH/12-24hr bits ignored
              parts[field] = fromBCD(byte & mask);
              epochMs = new Date(2000 + parts.year, parts.month - 1, parts.date, parts.hours, parts.minutes, parts.seconds).getTime();
              anchorWallMs = performance.now();
            }
            regPointer = (regPointer + 1) % 8;
            return true;
          },
          onRead() {
            const d = currentDate();
            const values = [
              toBCD(d.getSeconds()), toBCD(d.getMinutes()), toBCD(d.getHours()),
              toBCD(d.getDay() + 1), toBCD(d.getDate()), toBCD(d.getMonth() + 1), toBCD(d.getFullYear() % 100),
            ];
            const value = regPointer < 7 ? values[regPointer] : 0;
            regPointer = (regPointer + 1) % 8;
            return value;
          },
        });
      }
    } else if (comp.tag === "wokwi-mpu6050" && i2cDevices) {
      const wired =
        connections.some((c) => c.ownPin === "SDA" && c.arduinoPin === "A4") &&
        connections.some((c) => c.ownPin === "SCL" && c.arduinoPin === "A5");
      if (wired) {
        // No interactive "orientation"/"motion" control exists on this
        // part in @wokwi/elements at all (confirmed against
        // MPU6050Element's source — only a decorative `led1` property,
        // no accel/gyro state whatsoever). Fixed reading: level and
        // still — accel Z = +1g (16384 raw at the default +/-2g range),
        // everything else zero — same honest simplification as the
        // photoresistor/NTC above, just via real I2C register reads.
        const REGISTERS = {
          0x75: 0x68, // WHO_AM_I — libraries sanity-check this on begin()
          0x3b: 0x00, 0x3c: 0x00, // ACCEL_XOUT_H/L
          0x3d: 0x00, 0x3e: 0x00, // ACCEL_YOUT_H/L
          0x3f: 0x40, 0x40: 0x00, // ACCEL_ZOUT_H/L = 0x4000 = +1g
          0x41: 0x14, 0x42: 0x00, // TEMP_OUT_H/L — a plausible room-temperature raw value
          0x43: 0x00, 0x44: 0x00, 0x45: 0x00, 0x46: 0x00, 0x47: 0x00, 0x48: 0x00, // GYRO X/Y/Z
        };
        let regPointer = 0;
        i2cDevices.push({
          address: 0x68,
          onConnect() {},
          onWrite(byte) {
            // The only writes real libraries do are the register pointer
            // and PWR_MGMT_1's wake-up value — neither needs to change
            // any state here, just a real ACK back.
            regPointer = byte;
            return true;
          },
          onRead() {
            const value = REGISTERS[regPointer] ?? 0;
            regPointer = (regPointer + 1) & 0xff;
            return value;
          },
        });
      }
    } else if (comp.tag === "wokwi-ssd1306" && i2cDevices) {
      // Real SSD1306 command/GDDRAM protocol over I2C — confirmed against
      // @wokwi/elements' SSD1306Element source that it exposes a genuine
      // 128x64 `imageData` (a real reactive Lit property backing an
      // on-canvas <canvas>), not just a decorative shape — so this
      // renders ACTUAL pixels a sketch draws, not a placeholder. Pin
      // names on this part are "DATA"/"CLK", not "SDA"/"SCL" (confirmed
      // against its own pinInfo) — still the same fixed hardware I2C
      // pins underneath (A4/A5).
      const wired =
        connections.some((c) => c.ownPin === "DATA" && c.arduinoPin === "A4") &&
        connections.some((c) => c.ownPin === "CLK" && c.arduinoPin === "A5");
      if (wired) {
        const WIDTH = 128, HEIGHT = 64;
        const gddram = new Uint8Array((WIDTH * HEIGHT) / 8); // 8 pages x 128 columns, each byte = 8 vertical pixels (LSB = top)
        const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
        // 1-byte command parameter counts this app actually needs to
        // track — everything else not listed is treated as a 0-parameter
        // command (safe default: the vast majority of SSD1306 commands
        // are single-byte with no parameters).
        const CMD_PARAM_COUNT = { 0x81: 1, 0x20: 1, 0x21: 2, 0x22: 2, 0xd3: 1, 0xd5: 1, 0xd9: 1, 0xda: 1, 0xdb: 1, 0x8d: 1 };
        let mode = null; // "command" | "data", set by the first byte of each write transaction
        let pendingCmd = null;
        let pendingParams = [];
        let col = 0, page = 0, colStart = 0, colEnd = WIDTH - 1, pageStart = 0, pageEnd = (HEIGHT / 8) - 1;
        const paintColumn = (pageIdx, colIdx, byteVal) => {
          for (let bit = 0; bit < 8; bit++) {
            const y = pageIdx * 8 + bit;
            if (y >= HEIGHT) continue;
            const v = (byteVal >> bit) & 1 ? 255 : 0;
            const idx = (y * WIDTH + colIdx) * 4;
            pixels[idx] = v;
            pixels[idx + 1] = v;
            pixels[idx + 2] = v;
            pixels[idx + 3] = 255;
          }
        };
        const flush = () => {
          comp.el.imageData = new ImageData(pixels.slice(), WIDTH, HEIGHT);
        };
        const applyCommand = (cmd, params) => {
          if (cmd === 0x21) {
            colStart = params[0];
            colEnd = params[1];
            col = colStart;
          } else if (cmd === 0x22) {
            pageStart = params[0];
            pageEnd = params[1];
            page = pageStart;
          }
          // Contrast/clock-div/precharge/etc. are consumed but don't need
          // to change anything for a functional (not photometric) sim.
        };
        i2cDevices.push({
          address: 0x3c, // the standard fixed SSD1306 I2C address
          onConnect() {
            mode = null;
            pendingCmd = null;
          },
          onWrite(byte) {
            if (mode === null) {
              mode = byte === 0x40 ? "data" : "command";
              return true;
            }
            if (mode === "data") {
              const addr = page * WIDTH + col;
              gddram[addr] = byte;
              paintColumn(page, col, byte);
              col++;
              if (col > colEnd) {
                col = colStart;
                page = page >= pageEnd ? pageStart : page + 1;
              }
              flush();
              return true;
            }
            if (pendingCmd !== null) {
              pendingParams.push(byte);
              if (pendingParams.length >= CMD_PARAM_COUNT[pendingCmd]) {
                applyCommand(pendingCmd, pendingParams);
                pendingCmd = null;
              }
              return true;
            }
            if (byte >= 0xb0 && byte <= 0xb7) {
              page = byte - 0xb0; // page-addressing-mode page select
            } else if (byte <= 0x0f) {
              col = (col & 0xf0) | byte; // page-addressing-mode column low nibble
            } else if (byte >= 0x10 && byte <= 0x1f) {
              col = (col & 0x0f) | ((byte & 0x0f) << 4); // column high nibble
            } else if (CMD_PARAM_COUNT[byte]) {
              pendingCmd = byte;
              pendingParams = [];
            } // else: a recognized-as-unknown 0-parameter command — ignore
            return true;
          },
          onRead() {
            return 0; // this app's SSD1306 support is write-only (status/read-back isn't modeled)
          },
        });
        boundVisuals.push({ el: comp.el, prop: "imageData", resetValue: new ImageData(WIDTH, HEIGHT) });
      }
    } else if (comp.tag === "wokwi-neopixel") {
      // Single WS2812 — real one-wire protocol (bindWS2812Strip above);
      // r/g/b are genuine reactive properties confirmed against
      // NeoPixelElement's source.
      bindWS2812Strip(cpu, ports, PinState, connections, (index, r, g, b) => {
        if (index !== 0) return; // a lone pixel only ever has index 0
        comp.el.r = r;
        comp.el.g = g;
        comp.el.b = b;
      });
      // Deliberately no boundVisuals reset-on-stop here: a real WS2812
      // strip holds its last-shown color after the microcontroller stops
      // driving it (it has no "off" state of its own) — leaving whatever
      // was last displayed showing is the physically correct behavior,
      // not a corner cut.
    } else if (comp.tag === "wokwi-neopixel-matrix") {
      const cols = comp.el.cols || 8;
      bindWS2812Strip(cpu, ports, PinState, connections, (index, r, g, b) => {
        comp.el.setPixel(Math.floor(index / cols), index % cols, { r, g, b });
      });
    } else if (comp.tag === "wokwi-led-ring") {
      bindWS2812Strip(cpu, ports, PinState, connections, (index, r, g, b) => {
        if (index < (comp.el.pixels || 16)) comp.el.setPixel(index, { r, g, b });
      });
    } else if (comp.tag === "wokwi-lcd1602" || comp.tag === "wokwi-lcd2004") {
      // Real HD44780 parallel protocol — confirmed against the actual
      // installed "LiquidCrystal" library source (LiquidCrystal.cpp, now
      // curated in BUILTIN_LIBRARIES), not guessed. Every write is RS +
      // an 8-bit value, latched on the Enable pin's falling edge; in
      // 4-bit mode (the default wiring for this part, and what every
      // common tutorial uses — pins default to RS/E/D4-D7 only, not I2C:
      // confirmed against LCD1602Element's own pinInfo) each byte arrives
      // as TWO consecutive nibble pulses, high nibble first. The
      // library's own 4-bit init sequence sends 4 raw single-nibble
      // pulses before the first real paired byte — an even count, so
      // naively pairing nibbles two-at-a-time from the very first pulse
      // still lands back in sync afterward; the two bogus "bytes" that
      // produces along the way (0x33, 0x32) just don't match any
      // recognized command below and are harmlessly ignored.
      const numCols = comp.tag === "wokwi-lcd1602" ? 16 : 20;
      const numRows = comp.tag === "wokwi-lcd1602" ? 2 : 4;
      const grid = createHD44780CharGrid(comp, numCols, numRows);

      const pinLocs = {};
      for (const { ownPin, arduinoPin } of connections) {
        const loc = PIN_TO_PORT[arduinoPin];
        if (loc && ports[loc.port]) pinLocs[ownPin] = loc;
      }
      const is8Bit = ["D0", "D1", "D2", "D3"].every((p) => pinLocs[p]);
      const dataPins = is8Bit ? ["D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7"] : ["D4", "D5", "D6", "D7"];

      if (pinLocs.RS && pinLocs.E && dataPins.every((p) => pinLocs[p])) {
        const readBit = (loc) => ports[loc.port].pinState(loc.bit) === PinState.High;
        let pendingNibble = null; // holds the high nibble while waiting for the low nibble (4-bit mode)

        let wasEnHigh = false;
        const listener = () => {
          const isEnHigh = readBit(pinLocs.E);
          if (wasEnHigh && !isEnHigh) {
            const rs = readBit(pinLocs.RS);
            if (is8Bit) {
              let byte = 0;
              dataPins.forEach((p, i) => {
                if (readBit(pinLocs[p])) byte |= 1 << i;
              });
              grid.handleByte(rs, byte);
            } else {
              let nibble = 0;
              ["D4", "D5", "D6", "D7"].forEach((p, i) => {
                if (readBit(pinLocs[p])) nibble |= 1 << i;
              });
              if (pendingNibble === null) {
                pendingNibble = nibble;
              } else {
                grid.handleByte(rs, (pendingNibble << 4) | nibble);
                pendingNibble = null;
              }
            }
          }
          wasEnHigh = isEnHigh;
        };
        const relevantPorts = new Set([pinLocs.E.port, pinLocs.RS.port, ...dataPins.map((p) => pinLocs[p].port)]);
        for (const portKey of relevantPorts) ports[portKey].addListener(listener);
        boundVisuals.push({ el: comp.el, prop: "characters", resetValue: new Uint8Array(numCols * numRows).fill(0x20) });
      }
    } else if ((comp.tag === "wokwi-lcd1602-i2c" || comp.tag === "wokwi-lcd2004-i2c") && i2cDevices) {
      // Real PCF8574-backpack protocol — confirmed against the actual
      // installed "LiquidCrystal_I2C" library source (LiquidCrystal_I2C.cpp,
      // already in BUILTIN_LIBRARIES as "LiquidCrystal I2C"): every
      // command/data byte is split into two nibbles (high then low, same
      // as the parallel library above), but each nibble here is sent as
      // its OWN single I2C byte write — RS (bit0)/RW (bit1)/backlight
      // (bit3) packed in alongside the nibble itself (bits 4-7) — latched
      // on the Enable bit's (bit2) HIGH->LOW transition (expanderWrite
      // then pulseEnable's two more expanderWrite calls, confirmed in the
      // library's write4bits()). Same falling-edge latch the real HD44780
      // uses either way; once nibbles are paired here they feed the exact
      // same createHD44780CharGrid as the parallel binding above — the
      // controller's own instruction set doesn't change based on how a
      // byte reached it. Address is fixed at the standard 0x27 (used by
      // the overwhelming majority of these backpacks, and what this lab's
      // own lcd1602I2c/lcd2004I2c block extensions generate in the
      // constructor call) — a sketch hand-edited to use a different
      // address (0x3F is the other common one) won't be picked up by this
      // simulation, the same category of limitation as SSD1306's
      // write-only I2C support above.
      // Same "did the student wire this correctly" gate every other I2C
      // binding has (DS1307/MPU6050/SSD1306 above) — an unwired I2C part
      // shouldn't answer on the bus.
      const wired =
        connections.some((c) => c.ownPin === "SDA" && c.arduinoPin === "A4") &&
        connections.some((c) => c.ownPin === "SCL" && c.arduinoPin === "A5");
      if (wired) {
        const numCols = comp.tag === "wokwi-lcd1602-i2c" ? 16 : 20;
        const numRows = comp.tag === "wokwi-lcd1602-i2c" ? 2 : 4;
        const grid = createHD44780CharGrid(comp, numCols, numRows);
        const EN_BIT = 0x04, RS_BIT = 0x01, BACKLIGHT_BIT = 0x08;
        let wasEnHigh = false;
        let pendingNibble = null;
        i2cDevices.push({
          address: 0x27,
          onConnect() {}, // no transaction-start state to reset — each byte write is self-contained
          onWrite(byte) {
            comp.el.backlight = !!(byte & BACKLIGHT_BIT);
            const isEnHigh = !!(byte & EN_BIT);
            if (wasEnHigh && !isEnHigh) {
              const rs = !!(byte & RS_BIT);
              const nibble = (byte >> 4) & 0x0f;
              if (pendingNibble === null) {
                pendingNibble = nibble;
              } else {
                grid.handleByte(rs, (pendingNibble << 4) | nibble);
                pendingNibble = null;
              }
            }
            wasEnHigh = isEnHigh;
            return true;
          },
          onRead() {
            return 0; // write-only, same as SSD1306 above — status/busy-flag read-back isn't modeled
          },
        });
        boundVisuals.push({ el: comp.el, prop: "characters", resetValue: new Uint8Array(numCols * numRows).fill(0x20) });
        boundVisuals.push({ el: comp.el, prop: "backlight", resetValue: true });
      }
    } else if (comp.tag === "wokwi-hx711") {
      // Real bit-banged protocol, confirmed against the actual installed
      // "HX711" library source (not guessed): is_ready() reads DOUT LOW
      // as "conversion ready" — this sim's DT idles low (always ready; a
      // real device's up-to-~100ms conversion delay isn't modeled), then
      // 24 clock pulses shift out a fixed reading MSB-first, one bit per
      // pulse. Critically, the library samples DT WHILE SCK is still
      // HIGH (not after it falls) — confirmed in _shiftIn()'s exact
      // instruction order — so this sets DT synchronously the instant it
      // sees SCK's rising edge, not on a delay. A 25th (or up to 27th)
      // "extra" pulse selects gain/channel and carries no data — SCK
      // being AVR-driven the whole time (never bidirectional, unlike
      // DHT22's single-wire line) means pinState() is safe to use
      // directly here, no raw-register workaround needed. Fixed reading
      // (no interactive "weight" control exists on this part at all —
      // confirmed, pure static SVG), same honest simplification as every
      // other fixed-value sensor above.
      //
      // begin()'s own default doReset=true calls reset(), which pulses
      // SCK once (power_down: HIGH for 64us, then power_up: LOW) BEFORE
      // the real 24+1 shiftIn pulses ever start — confirmed by reading
      // reset()/power_down()/power_up() directly, not assumed. Counting
      // that lone pulse as bit 0 of a data shift throws every following
      // bit off by one AND, worse, can leave DT stuck HIGH (whatever bit
      // 23 of the fixed reading is) straight through read()'s own
      // `while (digitalRead(DOUT) == HIGH) yield();` ready-wait — since
      // yield() is a no-op on plain AVR, that hangs the sketch forever
      // (found exactly this way: an HX711 test sketch that compiled fine
      // but never printed anything). Fix: treat SCK edges as belonging to
      // the SAME shift session only while they're arriving close together
      // (real shiftIn's own pulses, with no delay between them, are
      // typically <2us apart); a gap of IDLE_RESET_US (comfortably above
      // that, comfortably below the 64us power-down gap) means whatever
      // came before wasn't a real shift and the next rising edge starts a
      // fresh session at bit 0 — same idle-timeout + generation-counter
      // shape as bindWS2812Strip's flush above (scheduleAt has no cancel
      // API, so a generation counter is how a stale timeout gets ignored
      // once a newer edge has already reset things).
      const SIMULATED_RAW_VALUE = 8_388_608; // 2^23 — a plausible mid-scale 24-bit ADC reading
      const sckConn = connections.find((c) => c.ownPin === "SCK");
      const dtConn = connections.find((c) => c.ownPin === "DT");
      if (sckConn && dtConn) {
        const sckLoc = PIN_TO_PORT[sckConn.arduinoPin];
        const dtLoc = PIN_TO_PORT[dtConn.arduinoPin];
        if (sckLoc && ports[sckLoc.port] && dtLoc && ports[dtLoc.port]) {
          const sckPort = ports[sckLoc.port];
          const dtPort = ports[dtLoc.port];
          const IDLE_RESET_US = 20;
          let bitIndex = 0; // 0-23 = data bits (MSB first); 24+ = extra gain-select pulses, ignored
          let generation = 0;
          dtPort.setPin(dtLoc.bit, false); // idle low = "ready"
          const idleReset = () => {
            bitIndex = 0;
            dtPort.setPin(dtLoc.bit, false);
          };
          sckPort.addListener(() => {
            const isHigh = sckPort.pinState(sckLoc.bit) === PinState.High;
            if (isHigh) {
              if (bitIndex < 24) {
                dtPort.setPin(dtLoc.bit, !!((SIMULATED_RAW_VALUE >> (23 - bitIndex)) & 1));
              }
              bitIndex++;
              const myGeneration = ++generation;
              scheduleAt(cpu, IDLE_RESET_US, () => {
                if (myGeneration === generation) idleReset();
              });
            }
          });
        }
      }
    } else if (comp.tag === "wokwi-dht22") {
      // WORK IN PROGRESS — not promoted to simulated:true yet (see
      // KNOWN_GOOD_COMPONENTS in adminArduinoComponentController.js).
      // Real single-wire protocol attempt, the same "classify a pulse
      // WIDTH" approach already proven for HC-SR04's echo and WS2812's
      // bit-bang above: the host pulls the line low for >=1ms to request a
      // reading, then releases it; the sensor should reply with an
      // 80us-low/80us-high "I'm here" ack, then 40 bits (5 bytes: humidity
      // hi/lo, temp hi/lo, checksum), each bit a ~50us low pulse followed
      // by a short (~27us, bit 0) or long (~70us, bit 1) high pulse — a
      // fixed 23.5C/55.2% reading, the same honest simplification as the
      // photoresistor/NTC sensor above (no interactive control exists on
      // this part in @wokwi/elements at all).
      //
      // Doesn't interoperate with the real "DHT sensor library" yet
      // (dht.readTemperature()/readHumidity() still return NaN) — root
      // cause not fully nailed down, but one real, load-bearing avr8js
      // fact was confirmed while investigating (worth keeping for
      // whoever picks this back up): port.addListener()'s callback only
      // fires from writeGpio(), which only runs when the AVR ITSELF
      // writes its DDR or PORT register — an external setPin() call
      // updates the raw PIN register (so the AVR's own direct-memory
      // busy-wait reads, like this library's expectPulse(), DO see it)
      // but never triggers addListener() on its own. Every OTHER binding
      // here only ever listens on pins the AVR drives as output, so this
      // never mattered before — DHT22 is the first single-wire part where
      // the SAME pin alternates between host-driven and sensor-driven,
      // and is the reason pinState() (output-only semantics — confirmed
      // against avr8js's gpio.js source) got swapped for a raw
      // cpu.data[...PIN] read (readRawPin, below) partway through
      // debugging this. That fix alone wasn't sufficient to get a clean
      // read; the remaining discrepancy looked like a timing/sequencing
      // issue in exactly when the host's own release is detected relative
      // to its own DDR/PORT writes, not confirmed further.
      const conn = connections.find((c) => c.ownPin === "SDA");
      if (conn) {
        const loc = PIN_TO_PORT[conn.arduinoPin];
        if (loc && ports[loc.port]) {
          const port = ports[loc.port];
          const HUMIDITY_TENTHS = 552; // 55.2%
          const TEMP_TENTHS = 235; // 23.5C (bit 15 of the temp high byte would flag negative — unused here)
          const bytes = [
            (HUMIDITY_TENTHS >> 8) & 0xff, HUMIDITY_TENTHS & 0xff,
            (TEMP_TENTHS >> 8) & 0xff, TEMP_TENTHS & 0xff,
          ];
          bytes.push(bytes.reduce((sum, b) => sum + b, 0) & 0xff);

          let fallingAtCycle = null;
          let responding = false; // true while WE'RE driving the line — ignore our own transitions below

          const startResponse = () => {
            responding = true;
            let cursor = 30; // a real sensor takes a short beat after the host releases before pulling low
            const schedule = (fn) => scheduleAt(cpu, cursor, fn);
            schedule(() => port.setPin(loc.bit, false));
            cursor += 80;
            schedule(() => port.setPin(loc.bit, true)); // 80us ack-low, 80us ack-high
            cursor += 80;
            for (const byte of bytes) {
              for (let bit = 7; bit >= 0; bit--) {
                const isOne = (byte >> bit) & 1;
                schedule(() => port.setPin(loc.bit, false));
                cursor += 50;
                schedule(() => port.setPin(loc.bit, true));
                cursor += isOne ? 70 : 27;
              }
            }
            schedule(() => port.setPin(loc.bit, false)); // final low
            cursor += 50;
            schedule(() => {
              port.setPin(loc.bit, true); // release back to idle high
              responding = false;
            });
          };

          // pinState() only reports a meaningful HIGH/LOW for a pin the AVR
          // currently has configured as OUTPUT (confirmed against avr8js's
          // own gpio.js source) — for an INPUT-configured pin (which SDA
          // alternates into every time the host releases the line to
          // listen) it returns Input/InputPullUp instead, never High/Low,
          // regardless of what setPin() was called with. The RAW pin
          // register byte avr8js actually writes (cpu.data[...PIN]) has no
          // such blind spot — it already composites "AVR's own driven
          // value when DDR=output" with "externally set value when
          // DDR=input" as one real bit, which is exactly the single-wire
          // line's true electrical state at any given moment.
          const readRawPin = () => !!(cpu.data[port.portConfig.PIN] & (1 << loc.bit));

          port.setPin(loc.bit, true); // idle high (pulled up)
          port.addListener(() => {
            if (responding) return;
            const isHigh = readRawPin();
            if (!isHigh) {
              fallingAtCycle = cpu.cycles;
            } else if (fallingAtCycle !== null) {
              const lowUs = ((cpu.cycles - fallingAtCycle) / CPU_HZ) * 1_000_000;
              fallingAtCycle = null;
              if (lowUs >= 800) {
                startResponse(); // a real start request (typically 1-18ms), not noise
              }
            }
          });
        }
      }
    } else if (comp.tag === "wokwi-ir-receiver") {
      // Real NEC infrared protocol, confirmed against the actual installed
      // "IRremote" library source (IRremote@4.7.1, not guessed): on an
      // ATmega328P the receiver does NOT use an edge/pin-change interrupt
      // at all — private/IRTimer.hpp sets TIMSK2 = _BV(OCIE2B), a periodic
      // ~50us Timer2 compare-match ISR that repeatedly samples the DAT pin
      // and reconstructs mark/space durations from that polling (confirmed
      // by reading the source, not assumed) — which is why runSketch()
      // above instantiates a Timer2 (new AVRTimer(cpu, timer2Config)) even
      // though nothing else in this file needs one. A real TSOP-style
      // receiver module demodulates the 38kHz carrier and idles HIGH,
      // pulling LOW for the duration of each IR burst ("mark") — this
      // binding drives DAT the same way, purely in scheduled simulated
      // time (no actual carrier needed, since the receiver — and the real
      // IRremote library's timing — only cares about mark/space
      // durations). No interactive "what code to send" control exists;
      // one fixed NEC address/command is sent on every press, the same
      // honest simplification as HX711's fixed reading above.
      const conn = connections.find((c) => c.ownPin === "DAT");
      if (conn) {
        const loc = PIN_TO_PORT[conn.arduinoPin];
        if (loc && ports[loc.port]) {
          const port = ports[loc.port];
          const ADDRESS = 0x00;
          const COMMAND = 0x45;
          // Classic NEC frame: address, ~address, command, ~command — each
          // byte sent LSB-first (confirmed against IRremote's ir_NEC.hpp).
          const bytes = [ADDRESS, ~ADDRESS & 0xff, COMMAND, ~COMMAND & 0xff];

          port.setPin(loc.bit, true); // idle high — no IR detected

          const sendFrame = () => {
            let cursor = 0;
            const schedule = (fn) => scheduleAt(cpu, cursor, fn);
            schedule(() => port.setPin(loc.bit, false)); // 9ms leader mark
            cursor += 9000;
            schedule(() => port.setPin(loc.bit, true)); // 4.5ms leader space
            cursor += 4500;
            for (const byte of bytes) {
              for (let bit = 0; bit < 8; bit++) {
                const isOne = (byte >> bit) & 1;
                schedule(() => port.setPin(loc.bit, false)); // 562.5us mark, every bit
                cursor += 562.5;
                schedule(() => port.setPin(loc.bit, true));
                cursor += isOne ? 1687.5 : 562.5; // long space = 1, short space = 0
              }
            }
            schedule(() => port.setPin(loc.bit, false)); // trailing 562.5us mark
            cursor += 562.5;
            schedule(() => port.setPin(loc.bit, true)); // release back to idle high
          };

          comp.el.addEventListener("sensor-value-change", sendFrame);
          eventListeners.push({ el: comp.el, type: "sensor-value-change", handler: sendFrame });
        }
      }
    } else if (comp.tag === "wokwi-rotary-dialer") {
      // A real old-style pulse-dial telephone dialer. No Arduino library
      // exists for this part (every real sketch just reads DIAL/PULSE
      // directly) so there's no library source to confirm timing against
      // — instead confirmed the exact pin convention against a real
      // Wokwi example sketch for this component: DIAL idles HIGH
      // (INPUT_PULLUP) and goes LOW for the whole dialing-in-progress
      // window; PULSE idles HIGH and pulses LOW once per unit as the
      // dial spins back to rest; digit 0 sends 10 pulses, digits 1-9
      // send that many — all standard North American rotary-phone
      // convention, not guessed.
      //
      // Unlike every other input device above, this needs no toolbar
      // control at all — @wokwi/elements' own RotaryDialerElement
      // already renders a real clickable dial (click a digit on the
      // canvas) and dispatches its own 'dial-start' -> 'dial' ->
      // 'dial-end' custom events as it animates, confirmed by reading
      // the actual element source: 'dial-start' fires the instant a
      // digit is picked (the outward pull — no pulses yet on a real
      // dial either), 'dial' fires exactly when its spring-return CSS
      // animation begins — the same moment a real dial starts
      // generating pulses — and 'dial-end' fires once it's back at
      // rest. So this binding listens for 'dial', not 'dial-start'.
      const dialConn = connections.find((c) => c.ownPin === "DIAL");
      const pulseConn = connections.find((c) => c.ownPin === "PULSE");
      if (dialConn && pulseConn) {
        const dialLoc = PIN_TO_PORT[dialConn.arduinoPin];
        const pulseLoc = PIN_TO_PORT[pulseConn.arduinoPin];
        if (dialLoc && ports[dialLoc.port] && pulseLoc && ports[pulseLoc.port]) {
          const dialPort = ports[dialLoc.port];
          const pulsePort = ports[pulseLoc.port];
          dialPort.setPin(dialLoc.bit, true); // idle high — at rest
          pulsePort.setPin(pulseLoc.bit, true); // idle high — contact closed
          const handleDial = (e) => {
            const digit = Number(e.detail?.digit);
            if (!Number.isFinite(digit)) return;
            const pulseCount = digit === 0 ? 10 : digit;
            const PULSE_PERIOD_US = 100_000; // ~10 pulses/sec — standard North American rotary rate
            const PULSE_LOW_US = 60_000; // ~60% break ratio, typical of a real dial
            let cursor = 0;
            const schedule = (fn) => scheduleAt(cpu, cursor, fn);
            schedule(() => dialPort.setPin(dialLoc.bit, false)); // dialing in progress
            for (let i = 0; i < pulseCount; i++) {
              schedule(() => pulsePort.setPin(pulseLoc.bit, false));
              cursor += PULSE_LOW_US;
              schedule(() => pulsePort.setPin(pulseLoc.bit, true));
              cursor += PULSE_PERIOD_US - PULSE_LOW_US;
            }
            schedule(() => dialPort.setPin(dialLoc.bit, true)); // back at rest
          };
          comp.el.addEventListener("dial", handleDial);
          eventListeners.push({ el: comp.el, type: "dial", handler: handleDial });
        }
      }
    } else if (comp.tag === "wokwi-ili9341" && spiDevices) {
      // Real ILI9341 command/GRAM protocol over hardware SPI, confirmed
      // against the actual installed "Adafruit ILI9341" + "Adafruit GFX
      // Library" (Adafruit_SPITFT) source: writeCommand()/sendCommand()
      // hold D/C LOW for exactly the command opcode byte, then HIGH
      // again for any data bytes that follow it — both sent over the
      // same real SPDR-register hardware SPI transfer avr8js's AVRSPI
      // models (see the spiDevices dispatcher in runSketch() above).
      // Drawing (fillScreen/drawPixel/print/etc, via Adafruit_GFX) all
      // funnels through setAddrWindow's CASET (0x2A) + PASET (0x2B) to
      // pick a rectangle, then a RAMWR (0x2C) command streams that
      // rectangle's pixels MSB-first as RGB565 — confirmed via
      // SPI_WRITE16's own big-endian byte order. Every other command
      // (SWRESET, SLPOUT, MADCTL, PIXFMT, the whole init sequence,
      // etc.) is safely ignored without needing to know its parameter
      // count: since D/C only ever drops LOW for the NEXT command's own
      // opcode byte, an unrecognized command's data bytes just get
      // silently consumed until that next LOW byte re-syncs the state
      // machine — no explicit per-command byte-count table needed.
      //
      // @wokwi/elements' ILI9341Element exposes a genuine 240x320
      // <canvas> (confirmed against its own source, not a decorative
      // shape) — this renders ACTUAL pixels a sketch draws, not a
      // placeholder. Orientation (setRotation/MADCTL) and secondary
      // features (scrolling, color-invert, sleep) aren't modeled — same
      // "functional, not exhaustive" scope as the SSD1306 binding above.
      const csConn = connections.find((c) => c.ownPin === "CS");
      const dcConn = connections.find((c) => c.ownPin === "D/C");
      if (csConn && dcConn) {
        const csLoc = PIN_TO_PORT[csConn.arduinoPin];
        const dcLoc = PIN_TO_PORT[dcConn.arduinoPin];
        if (csLoc && ports[csLoc.port] && dcLoc && ports[dcLoc.port]) {
          const csPort = ports[csLoc.port];
          const dcPort = ports[dcLoc.port];
          const WIDTH = 240, HEIGHT = 320;
          const IDLE_FLUSH_US = 50; // comfortably above one SPI byte's transfer time, so a whole burst of pixel writes coalesces into one repaint
          const CASET = 0x2a, PASET = 0x2b, RAMWR = 0x2c;
          const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
          let col = 0, row = 0, colStart = 0, colEnd = WIDTH - 1, rowStart = 0, rowEnd = HEIGHT - 1;
          let pendingCmd = null;
          let paramBuf = [];
          let pixelByteBuf = [];
          let flushGeneration = 0;

          const setPixel = (x, y, r, g, b) => {
            if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) return;
            const idx = (y * WIDTH + x) * 4;
            pixels[idx] = r;
            pixels[idx + 1] = g;
            pixels[idx + 2] = b;
            pixels[idx + 3] = 255;
          };
          const flush = () => {
            const canvas = comp.el.canvas;
            if (!canvas) return;
            canvas.getContext("2d").putImageData(new ImageData(pixels.slice(), WIDTH, HEIGHT), 0, 0);
          };
          const scheduleFlush = () => {
            const myGeneration = ++flushGeneration;
            scheduleAt(cpu, IDLE_FLUSH_US, () => {
              if (myGeneration === flushGeneration) flush();
            });
          };

          spiDevices.push({
            isSelected: () => csPort.pinState(csLoc.bit) === PinState.Low,
            onByte(value) {
              const dcHigh = dcPort.pinState(dcLoc.bit) === PinState.High;
              if (!dcHigh) {
                // Command opcode byte.
                pendingCmd = value;
                paramBuf = [];
                if (value === RAMWR) {
                  // A real ILI9341 resets its internal GRAM pointer to
                  // the address window's origin the instant RAMWR is
                  // received — confirmed against the datasheet's own
                  // RAMWR description, and matches setAddrWindow() only
                  // conditionally re-sending CASET/PASET at all (its own
                  // static old_x1/old_y1 memoization skips them when the
                  // window hasn't changed since the last draw call), so
                  // relying on CASET/PASET alone to reset the pointer
                  // would miss every repeated-window draw after the
                  // first.
                  col = colStart;
                  row = rowStart;
                }
                return 0;
              }
              // Data byte for whichever command is currently pending.
              if (pendingCmd === CASET) {
                paramBuf.push(value);
                if (paramBuf.length === 4) {
                  colStart = Math.min((paramBuf[0] << 8) | paramBuf[1], WIDTH - 1);
                  colEnd = Math.min((paramBuf[2] << 8) | paramBuf[3], WIDTH - 1);
                  paramBuf = [];
                }
              } else if (pendingCmd === PASET) {
                paramBuf.push(value);
                if (paramBuf.length === 4) {
                  rowStart = Math.min((paramBuf[0] << 8) | paramBuf[1], HEIGHT - 1);
                  rowEnd = Math.min((paramBuf[2] << 8) | paramBuf[3], HEIGHT - 1);
                  paramBuf = [];
                }
              } else if (pendingCmd === RAMWR) {
                pixelByteBuf.push(value);
                if (pixelByteBuf.length === 2) {
                  const rgb565 = (pixelByteBuf[0] << 8) | pixelByteBuf[1];
                  pixelByteBuf = [];
                  const r = ((rgb565 >> 11) & 0x1f) * 255 / 31;
                  const g = ((rgb565 >> 5) & 0x3f) * 255 / 63;
                  const b = (rgb565 & 0x1f) * 255 / 31;
                  setPixel(col, row, r, g, b);
                  col++;
                  if (col > colEnd) {
                    col = colStart;
                    row = row >= rowEnd ? rowStart : row + 1;
                  }
                  scheduleFlush();
                }
              } // else: an unrecognized command's data byte — consumed, no effect
              return 0;
            },
          });
          // Deliberately no boundVisuals reset-on-stop here — same as the
          // WS2812 binding above, a real TFT holds its last-drawn frame
          // after the microcontroller stops driving it.
        }
      }
    } else if (comp.tag === "wokwi-microsd-card" && spiDevices) {
      // Real SD-card SPI *initialization* handshake, confirmed against
      // the actual installed "SD" library (the Arduino/SparkFun one
      // wrapping SdFat) source: SD.begin(csPin) is
      // `card.init() && volume.init(card) && root.openRoot(volume)`
      // (SD.cpp) — three real steps, not one. This binding genuinely
      // implements the first two:
      //  - card.init() (Sd2Card.cpp): CMD0 (GO_IDLE_STATE) until idle,
      //    CMD8 (SEND_IF_COND, an R7 response echoing the argument, SD
      //    v2 card), CMD55+ACMD41 (the "are you ready" polling
      //    handshake — this binding reports ready on the first try) and
      //    CMD58 (READ_OCR) to declare itself SDHC. Every 6-byte command
      //    frame (opcode|0x40, 4 argument bytes, a CRC byte real cards
      //    ignore once CRC-checking is off) is played back exactly per
      //    cardCommand()'s own framing, over the same real hardware SPI
      //    peripheral (AVRSPI, via the spiDevices dispatcher above) the
      //    ILI9341 binding uses.
      //  - volume.init(card) (SdVolume.cpp): reads block 0 via a real
      //    CMD17 (READ_SINGLE_BLOCK — R1, a 0xFE start token, 512 data
      //    bytes, 2 dummy CRC bytes, all per readData()'s own protocol)
      //    and validates it as a BIOS Parameter Block. This binding
      //    serves a genuinely valid, freshly-formatted, EMPTY FAT16
      //    boot sector there — confirmed field-by-field against
      //    SdVolume::init()'s own validation (bytesPerSector,
      //    sectorsPerCluster, reservedSectorCount, fatCount,
      //    rootDirEntryCount, totalSectors16, sectorsPerFat16), tuned so
      //    the computed cluster count lands in FAT16's own range
      //    (4085-65524) — so mounting isn't faked, it's a real formatted
      //    volume the library's own math accepts. root.openRoot() then
      //    needs no further SPI at all for FAT16 (confirmed by reading
      //    it — it's pure arithmetic from fields volume.init() already
      //    parsed), so SD.begin() now genuinely returns true.
      //
      // What ISN'T modeled: actual file storage. Every block other than
      // 0 (the FAT tables, the root directory, every data cluster) reads
      // back as all zero — which SdVolume/root.openRoot() never even
      // look at for a successful mount, but means the root directory
      // looks genuinely empty (SD.open() on any existing name correctly
      // fails — a real, honest "not found", not a hang) and writing
      // (CMD24) isn't implemented at all, so creating a new file fails
      // cleanly after a real protocol timeout rather than succeeding.
      const csConn = connections.find((c) => c.ownPin === "CS");
      if (csConn) {
        const csLoc = PIN_TO_PORT[csConn.arduinoPin];
        if (csLoc && ports[csLoc.port]) {
          const csPort = ports[csLoc.port];
          const CMD0 = 0, CMD8 = 8, CMD17 = 17, CMD55 = 55, ACMD41 = 41, CMD58 = 58;
          const R1_IDLE = 0x01, R1_READY = 0x00;

          const bootSector = new Uint8Array(512);
          const writeU16 = (offset, value) => {
            bootSector[offset] = value & 0xff;
            bootSector[offset + 1] = (value >> 8) & 0xff;
          };
          // Only the fields SdVolume::init() actually reads are
          // meaningful (confirmed by reading its exact validation code
          // above) — everything else, including the MBR-partition-table
          // bytes this same block doubles as when read via the part=1
          // path SD.begin() tries first, is left zero, which correctly
          // reads as "not a valid partition" and falls through to the
          // part=0 (superfloppy) path that accepts this boot sector
          // directly.
          writeU16(11, 512); // bytesPerSector
          bootSector[13] = 8; // sectorsPerCluster (a power of 2, per spec)
          writeU16(14, 1); // reservedSectorCount
          bootSector[16] = 2; // fatCount
          writeU16(17, 512); // rootDirEntryCount
          writeU16(19, 45000); // totalSectors16 — a ~22MB volume; with the fields above this yields a cluster count of 5610, safely inside FAT16's 4085-65524 range
          bootSector[21] = 0xf8; // mediaType (fixed media)
          writeU16(22, 40); // sectorsPerFat16
          bootSector[510] = 0x55;
          bootSector[511] = 0xaa;

          let cmdBuf = [];
          let responseQueue = [];
          spiDevices.push({
            isSelected: () => csPort.pinState(csLoc.bit) === PinState.Low,
            onByte(value) {
              if (responseQueue.length > 0) return responseQueue.shift();
              // A byte in [0x40,0x7F] (opcode|0x40 for a 0-63 command
              // index) starts a new 6-byte command frame; anything else
              // while idle is a dummy 0xFF poll (e.g. waitNotBusy()) —
              // answered with 0xFF, exactly what "not busy" means to it.
              if (cmdBuf.length === 0 && (value < 0x40 || value > 0x7f)) return 0xff;
              cmdBuf.push(value);
              if (cmdBuf.length < 6) return 0xff; // still clocking in the argument + CRC bytes — their own response is discarded by the real host anyway
              const [opByte, a3, a2, a1, a0] = cmdBuf;
              cmdBuf = [];
              const cmd = opByte & 0x3f;
              const arg = ((a3 << 24) | (a2 << 16) | (a1 << 8) | a0) >>> 0;
              if (cmd === CMD0) {
                responseQueue = [R1_IDLE];
              } else if (cmd === CMD8) {
                // R7: R1 + the argument echoed back — real cards enforce
                // the check pattern (0xAA here) matches, but since this
                // is the "card" side, this binding always echoes exactly
                // what it was sent.
                responseQueue = [R1_IDLE, (arg >> 24) & 0xff, (arg >> 16) & 0xff, (arg >> 8) & 0xff, arg & 0xff];
              } else if (cmd === CMD55) {
                responseQueue = [R1_IDLE]; // still idle — ACMD41 (below) is what actually finishes init
              } else if (cmd === ACMD41) {
                responseQueue = [R1_READY]; // ready on the very first poll
              } else if (cmd === CMD58) {
                responseQueue = [R1_READY, 0xc0, 0xff, 0x80, 0x00]; // OCR with the top 2 bits set = "power-up complete, SDHC"
              } else if (cmd === CMD17) {
                const block = arg; // SDHC is block-addressed, not byte-addressed — confirmed against readData()'s own `if (type() != SDHC) block <<= 9`
                const data = block === 0 ? bootSector : new Uint8Array(512); // every other block is genuinely empty — see the note above
                responseQueue = [R1_READY, 0xfe, ...data, 0xff, 0xff]; // start-block token + 512 data bytes + 2 dummy CRC bytes
              } else {
                responseQueue = [R1_READY]; // any other command (e.g. CMD16 SET_BLOCKLEN): accept, no further effect
              }
              return 0xff; // this byte (the CRC byte) — its own response is discarded by the real host too
            },
          });
        }
      }
    }
  }

  return function unbind() {
    unbindPowered();
    for (const { el, prop, resetValue } of boundVisuals) el[prop] = resetValue;
    for (const { el, type, handler } of eventListeners) el.removeEventListener(type, handler);
  };
}

// ---------------------------------------------------------------------
// Serial Monitor
// ---------------------------------------------------------------------

const MAX_SERIAL_LINES = 500; // a runaway loop shouldn't grow this panel forever

function clearSerialOutput() {
  const output = document.getElementById("serialOutput");
  if (output) output.innerHTML = '<span class="serial-placeholder">Waiting for Serial output…</span>';
  const dot = document.querySelector(".serial-dot");
  if (dot) dot.classList.remove("connected");
}

function appendSerialLine(text) {
  const output = document.getElementById("serialOutput");
  if (!output) return;
  const placeholder = output.querySelector(".serial-placeholder");
  if (placeholder) placeholder.remove();
  const dot = document.querySelector(".serial-dot");
  if (dot) dot.classList.add("connected");

  const line = document.createElement("div");
  line.textContent = text;
  output.appendChild(line);
  while (output.children.length > MAX_SERIAL_LINES) output.removeChild(output.firstChild);
  output.scrollTop = output.scrollHeight;
}

// ---------------------------------------------------------------------
// Toast — brief feedback for actions with no other visible result
// (copy/download), so "did that actually do anything?" has an answer.
// ---------------------------------------------------------------------

let toastTimer = null;
function showToast(message, durationMs) {
  const toast = document.getElementById("labToast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), durationMs || 2200);
}

// ---------------------------------------------------------------------
// Circuit copy / download / code export
// ---------------------------------------------------------------------

// The whole canvas as plain data: every placed part (its type, position,
// and flip/turn state — but not its live simulation state, which only
// exists while Running), every wire, and every breadboard placement.
// Doesn't include the code (Export .ino covers that separately) since a
// circuit and a sketch are useful to share independently of each other.
function serializeCircuit() {
  // Walking #canvasViewport's actual children (not placedComponents'
  // insertion order) captures the CURRENT z-order/stacking — every
  // placed component's el is a direct, exclusive child of it (nothing
  // else is ever appended there), and restoreCircuit below re-places
  // them by calling placeComponent in array order, which naturally
  // reproduces the same DOM order on reload. Without this, a
  // bringToFront/sendToBack the user just did would silently revert
  // the moment the project reloads.
  const orderedComponents = [...canvasViewport.children]
    .map((el) => placedComponents.get(el.dataset.componentId))
    .filter(Boolean);
  return {
    components: orderedComponents.map((c) => ({
      id: c.id,
      tag: c.tag,
      x: parseFloat(c.el.style.left) || 0,
      y: parseFloat(c.el.style.top) || 0,
      flipped: !!c.flipped,
      rotation: c.rotation || 0,
      // Only ever meaningful for an LED, but harmless (just unused) to
      // write for anything else — keeps this one line instead of a
      // per-tag branch, and restoreCircuit already guards on tag anyway.
      color: c.el.color,
      // Only meaningful for NO_UI_SENSOR_TAGS/SLIDER_SENSOR_TAGS parts, same reasoning.
      sensorTriggered: !!c.sensorTriggered,
      sensorValue: c.sensorValue,
    })),
    // waypoints is cloned (not just referenced) since, unlike from/to
    // (set once at wire creation and never mutated in place), a wire's
    // waypoints array IS mutated in place while dragging a node —
    // sharing the reference would let a later drag silently rewrite an
    // undo-stack snapshot that's supposed to be frozen, breaking undo
    // for exactly the state this feature adds (found via testing: undo
    // after a waypoint drag was reverting to the SAME post-drag
    // position instead of the pre-drag one).
    wires: wires.map((w) => ({
      id: w.id,
      from: w.from,
      to: w.to,
      color: w.color,
      waypoints: (w.waypoints || []).map((wp) => ({ x: wp.x, y: wp.y })),
    })),
    breadboardPlacements: [...breadboardPlacements.entries()],
    model3d: model3d ? JSON.parse(JSON.stringify(model3d)) : null,
  };
}

// Rebuilds the whole canvas from a serializeCircuit()-shaped snapshot —
// the one shared path behind project load, Save's autosave round-trip,
// and undo/redo (all three just need "make the canvas match this exact
// state"). Passing `id` through to placeComponent keeps every wire's
// componentId references valid across the rebuild instead of needing an
// old-id -> new-id remap.
async function restoreCircuit(snapshot) {
  suppressHistory = true;
  try {
    for (const comp of placedComponents.values()) comp.el.remove();
    placedComponents.clear();
    pinCircles.forEach((c) => c.remove());
    pinCircles.clear();
    wires.length = 0;
    breadboardPlacements.clear();
    selectedComponentIds.clear();
    selectedWireId = null;

    if (!snapshot || !snapshot.components || snapshot.components.length === 0) {
      // Nothing saved yet (a brand-new project, or an explicit "clear
      // everything" via undo past the start) — fall back to the same
      // starter circuit a first-ever visit gets.
      await seedDefaultCircuit();
    } else {
      for (const c of snapshot.components) {
        const comp = await placeComponent(c.tag, c.x, c.y, c.id);
        comp.flipped = !!c.flipped;
        // c.rotation is the current format; c.rotated180 is read as a
        // fallback for projects saved before 90°-step rotation existed
        // (when "turn" was a single 180°-only boolean).
        comp.rotation = c.rotation || (c.rotated180 ? 180 : 0);
        if (comp.flipped || comp.rotation) {
          applyComponentOrientation(comp);
          renderPins(comp.id);
        }
        if (c.tag === "wokwi-led" && c.color) comp.el.color = c.color;
        if (NO_UI_SENSOR_TAGS.includes(c.tag)) comp.sensorTriggered = !!c.sensorTriggered;
        if (SLIDER_SENSOR_TAGS[c.tag] && c.sensorValue !== undefined) comp.sensorValue = c.sensorValue;
      }
      for (const [key, holeKey] of snapshot.breadboardPlacements || []) {
        breadboardPlacements.set(key, holeKey);
      }
      updateHoleOccupancyVisuals();
      for (const w of snapshot.wires || []) {
        wires.push({
          id: w.id || "wire-" + ++wireCounter,
          from: w.from,
          to: w.to,
          color: w.color || autoWireColor(w.from && w.from.pin, w.to && w.to.pin, w.from && w.from.componentId, w.to && w.to.componentId),
          // Cloned, not referenced — the live wire otherwise ends up
          // sharing its waypoints array with whatever snapshot this
          // restore came from (a saved project's data, or an undo/redo
          // stack entry that's supposed to stay frozen), so a later
          // drag on it would silently mutate that snapshot too.
          waypoints: (w.waypoints || []).map((wp) => ({ x: wp.x, y: wp.y })),
        });
        const num = parseInt(String(w.id || "").replace(/\D/g, ""), 10);
        if (!isNaN(num)) wireCounter = Math.max(wireCounter, num);
      }
    }

    redrawWires();
    applySelectionVisuals();
    renderSelectionToolbar();
    renderWireToolbar();
    if (canvasHint) canvasHint.style.display = placedComponents.size ? "none" : "";
    model3d = snapshot && snapshot.model3d ? JSON.parse(JSON.stringify(snapshot.model3d)) : null;
    // Project load / undo / redo: an open 3D "My Model" view reloads it.
    window.dispatchEvent(new CustomEvent("arduino3d-model-restored"));
  } finally {
    suppressHistory = false;
  }
}

// ---------------------------------------------------------------------
// Project persistence — autosave + reload. Reuses the exact same
// lab-type-agnostic endpoints (/labs/project/init, /labs/project/save)
// Web Lab and Blockly Lab already save through — no backend change
// needed. project_data holds { code, circuit: serializeCircuit() } so
// reopening the lab (or a crash/network drop mid-edit) restores both the
// sketch and the exact canvas, not just one or the other.
// ---------------------------------------------------------------------

let currentProjectId = null;
let autoSaveEnabled = false; // stays false until the very first load finishes — never autosave over a project we haven't actually loaded yet
let saveTimer = null;
let hasUnsavedChanges = false;

function setSaveStatus(text) {
  const el = document.getElementById("saveStatus");
  if (el) el.textContent = text;
}

// Debounced, like every other lab's autosave — a burst of edits (typing,
// several quick clicks) coalesces into one save a couple seconds after
// things go quiet, instead of a request per keystroke.
function scheduleAutoSave() {
  if (!autoSaveEnabled) return;
  hasUnsavedChanges = true;
  setSaveStatus("Saving…");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveProject(false), 2000);
}

// Returns { saved: boolean } — saved is only true when the project data
// actually reached the server. A queued-offline save returns
// `success: true` even though nothing was persisted server-side yet, so
// the Submit flow must check `saved`, not just whether this threw.
async function saveProject(manual) {
  if (!currentProjectId) return { saved: false };
  // Force codeEditor in sync with the live blocks workspace before
  // reading it — regenerateCodeFromBlocks() otherwise only runs 300ms
  // after the last block edit (see arduinoBlocksLab.js), so a save/submit
  // right after placing the final block could otherwise capture stale
  // (even empty-starter) code despite the workspace being complete.
  window.ArduinoBlocksLab?.syncCodeFromBlocks();
  const payload = {
    projectId: currentProjectId,
    projectData: {
      code: codeEditor ? codeEditor.getValue() : STARTER_SKETCH,
      circuit: serializeCircuit(),
      // Blocks-mode state — purely additive (older saved projects simply
      // lack these keys). window.ArduinoBlocksLab is defined by
      // arduinoBlocksLab.js, loaded after this file; arduinoLab.js stays
      // ignorant of Blockly internals beyond this one small bridge.
      mode: window.ArduinoBlocksLab ? window.ArduinoBlocksLab.getCurrentMode() : "text",
      blockExtensions: window.ArduinoBlocksLab ? window.ArduinoBlocksLab.getActiveExtensionIds() : [],
      blocksWorkspace: window.ArduinoBlocksLab ? window.ArduinoBlocksLab.getWorkspaceJson() : null,
    },
  };

  try {
    // OfflineSync (public/labs/js/offlineSync.js, the same script Web Lab
    // and Blockly Lab already load) queues this in localStorage and
    // replays it once connectivity is back, instead of just failing, if
    // the fetch can't reach the server at all — falls back to a plain
    // fetch if that script somehow didn't load.
    const data = window.OfflineSync
      ? await window.OfflineSync.saveOrQueue("/labs/project/save", payload, `arduino:${currentProjectId}`)
      : await (
          await fetch("/labs/project/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          })
        ).json();

    hasUnsavedChanges = !!data.queued; // still "unsaved" from the server's point of view until it actually syncs
    setSaveStatus(data.queued ? "Saved offline — will sync" : data.success ? "Saved" : "Save failed");
    if (manual) {
      if (data.queued) showToast("📡 Offline — saved locally, will sync when back online");
      else if (data.success) showToast("💾 Project saved!");
      else showToast("Couldn't save — try again.");
    }
    return { saved: !data.queued && !!data.success };
  } catch (err) {
    console.error("ARDUINO SAVE ERROR:", err);
    setSaveStatus("Save failed");
    if (manual) showToast("Couldn't save — try again.");
    return { saved: false };
  }
}

// Loads (or creates, on a first-ever visit) this student's freeform
// Arduino project and rebuilds both the code editor and the canvas from
// it — the reload half of "don't lose progress": whatever was last
// autosaved (at most ~2s of edits behind) is exactly what comes back.
// How many times the current project's been AI-graded (lesson-linked
// projects only — see submitProject's own cap) and its submit/publish
// state, for the Submit confirm message and the Publish button's
// visibility/label. Same convention as webLab.js's window.labSubmissionCount
// etc., just bare module-level identifiers instead of window.* properties,
// matching this file's own established style (currentProjectId above).
let labSubmissionCount = 0;
let currentProjectStatus = "draft";
let currentProjectPublished = false;

async function initArduinoProject() {
  if (VIEW_PROJECT_ID) {
    try {
      const res = await fetch(`/labs/project/view/${VIEW_PROJECT_ID}`);
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "Project not found");

      const saved = data.project.project_data || {};
      if (codeEditor) codeEditor.setValue(saved.code || STARTER_SKETCH);
      await restoreCircuit(saved.circuit || null);
      if (window.ArduinoBlocksLab) {
        await window.ArduinoBlocksLab.restoreFromProject(saved.blockExtensions || [], saved.blocksWorkspace || null, saved.mode || "blocks");
      }
      setSaveStatus("👁️ Read-only preview");
    } catch (err) {
      console.error("ARDUINO PROJECT VIEW ERROR:", err);
      showToast("Couldn't load this project.");
    }
    // currentProjectId / autoSaveEnabled deliberately stay at their
    // never-initialized defaults (null / false) — this is what actually
    // disables save/submit/publish, not just the hidden buttons.
    return;
  }

  try {
    // OfflineSync.initProject reopens the copy kept on this device when
    // there's no internet (see public/labs/js/offlineSync.js).
    const initBody = { labType: "arduino", labId: LESSON_LAB_ID || undefined, projectId: PROJECT_ID_FROM_URL || undefined };
    const data = window.OfflineSync
      ? await window.OfflineSync.initProject(initBody)
      : await (await fetch("/labs/project/init", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(initBody) })).json();
    if (!data.success) throw new Error(data.message || "init failed");
    if (data.offline) showToast("📡 Offline — opened the copy saved on this device. Your work will sync when you're back online.", 6000);

    currentProjectId = data.project.id;
    labSubmissionCount = data.submissionCount || 0;
    currentProjectStatus = data.project.status;
    currentProjectPublished = !!data.project.is_published;
    updatePublishButtonState();
    window.LabProjectBar?.setProject(data.project.id, data.project.project_name);

    const saved = data.project.project_data || {};
    if (codeEditor) codeEditor.setValue(saved.code || STARTER_SKETCH);
    await restoreCircuit(saved.circuit || null);
    if (window.ArduinoBlocksLab) {
      await window.ArduinoBlocksLab.restoreFromProject(saved.blockExtensions || [], saved.blocksWorkspace || null, saved.mode || "blocks");
    }
    setSaveStatus(saved.circuit ? "Loaded" : "Ready");
  } catch (err) {
    console.error("ARDUINO PROJECT INIT ERROR:", err);
    showToast(navigator.onLine === false
      ? "📡 You're offline and this project hasn't been opened on this device yet — starting a blank one (it won't be saved)."
      : "Couldn't load your saved project — starting fresh.", 6000);
    if (codeEditor) codeEditor.setValue(STARTER_SKETCH);
    await restoreCircuit(null);
    setSaveStatus("Ready");
  } finally {
    // Only ever flips on once, after the load above (success or fallback)
    // has actually finished settling the editor/canvas — otherwise
    // restoreCircuit's own DOM churn while loading could itself trigger
    // a premature autosave that overwrites what we just loaded with a
    // half-built canvas.
    autoSaveEnabled = true;
  }
}

// A student closing the tab mid-edit, before the ~2s autosave debounce
// has actually fired, is exactly the "network/device stops abruptly"
// case this is for — a native confirm dialog is the one thing that can
// still catch that window (nothing here can force a synchronous save on
// unload).
window.addEventListener("beforeunload", (e) => {
  if (!hasUnsavedChanges) return;
  e.preventDefault();
  e.returnValue = "";
});

// ---------------------------------------------------------------------
// Submit / Publish — same two endpoints and flow as webLab.js/
// blocklyLab.js (POST /labs/project/submit, POST /labs/gallery/publish),
// adapted to this file's bare-module-level-identifier convention
// (currentProjectId etc.) instead of window.* properties. Submit works
// for both freeform and lesson-linked projects (the server decides what
// that means from project.lab_id); Publish only ever renders for
// freeform ones (views/labs/arduino/editor.ejs omits the button entirely
// when lessonLab is set) and requires a prior submit server-side.
// ---------------------------------------------------------------------

function updatePublishButtonState() {
  const btn = document.getElementById("publishBtn");
  if (!btn) return;

  if (currentProjectPublished) {
    btn.style.display = "inline-flex";
    btn.disabled = false;
    btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="14" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5-9 9"/></svg> Gallery';
  } else if (currentProjectStatus === "submitted") {
    btn.style.display = "inline-flex";
    btn.disabled = false;
    btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="14" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5-9 9"/></svg> Publish';
  } else {
    btn.style.display = "none";
  }
}

const MAX_LAB_SUBMISSIONS = 3; // must match controllers/labController.js

document.getElementById("submitBtn")?.addEventListener("click", async () => {
  if (!currentProjectId) return;

  if (LESSON_LAB_ID && labSubmissionCount >= MAX_LAB_SUBMISSIONS) {
    (window.showAlert || alert)(`You've used all ${MAX_LAB_SUBMISSIONS} submissions for this task.`);
    return;
  }

  const confirmMessage = LESSON_LAB_ID && labSubmissionCount > 0
    ? `You've already submitted this task and it was graded. Submit again for updated feedback? (attempt ${labSubmissionCount + 1} of ${MAX_LAB_SUBMISSIONS})`
    : LESSON_LAB_ID
      ? "Submit this lab task? This will complete it and get you AI feedback."
      : "Submit this project? Your teacher/classmates may review it.";
  const confirmed = window.showConfirm
    ? await window.showConfirm(confirmMessage, { confirmText: "Submit" })
    : confirm(confirmMessage);
  if (!confirmed) return;

  const { saved } = await saveProject(false);
  if (!saved) {
    (window.showAlert || alert)(
      "Your latest changes haven't reached the server yet (connection issue). " +
      "Please check your internet connection and try submitting again once it's back — " +
      "submitting now would grade an old or empty version of your work."
    );
    return;
  }

  const submitBtnEl = document.getElementById("submitBtn");
  window.LabProjectBar?.setButtonLoading(submitBtnEl, true, "Submitting…");
  try {
    const res = await fetch("/labs/project/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: currentProjectId }),
    });
    const data = await res.json();

    if (!data.success) {
      showToast(data.message || "Couldn't submit — try again.");
      return;
    }

    if (typeof data.submissionCount === "number") labSubmissionCount = data.submissionCount;
    if (data.isFirstSubmission && data.coinsGained) {
      window.LabProjectBar?.addCoins(data.coinsGained);
    }

    if (LESSON_LAB_ID) {
      if (data.isFirstSubmission) {
        if (data.lessonComplete) {
          showToast(`🎉 Lesson complete! +${data.xpGained} XP, +${data.coinsGained} coins`, 4500);
        } else {
          showToast(`✅ Lab task submitted! +${data.xpGained} XP, +${data.coinsGained} coins`, 4500);
        }
        if (data.levelUp) setTimeout(() => showToast("🎊 Level up!"), 1300);
      } else {
        showToast("Task re-submitted!", 4500);
      }
      if (data.labFeedback && window.showActionDialog) {
        const scoreLine = data.labFeedback.score !== null ? `Score: ${data.labFeedback.score}/100\n\n` : "";
        const masteryLine = data.labFeedback.masterySignal
          ? `\n\n${data.labFeedback.masterySignal.signalType === "bonus" ? "🌟" : "📘"} ${data.labFeedback.masterySignal.message}`
          : "";
        setTimeout(async () => {
          const buttons = [{ label: "⬅ Back to Lesson", value: "lesson", className: "ui-alert-btn-secondary" }];
          if (data.lessonComplete && data.nextLessonId) {
            buttons.push({ label: "➡️ Proceed to Next Lesson", value: "next", className: "ui-alert-btn-primary" });
          }
          const dialogType = data.labFeedback.score !== null && data.labFeedback.score >= 50 ? "success" : "info";
          const choice = await window.showActionDialog(`${scoreLine}${data.labFeedback.feedback}${masteryLine}`, dialogType, buttons);
          if (choice === "lesson" && LESSON_ID_FOR_LAB) {
            window.location.href = `/student/dashboard?section=module&moduleId=${window.LESSON_MODULE_ID}&openLesson=${LESSON_ID_FOR_LAB}`;
          } else if (choice === "next" && data.nextLessonId) {
            window.location.href = `/student/dashboard?section=module&moduleId=${data.nextLessonModuleId}&openLesson=${data.nextLessonId}`;
          }
        }, 600);
      }
    } else if (data.isFirstSubmission) {
      showToast(`🎉 Project submitted! +${data.xpGained} XP, +${data.coinsGained} coins`, 4500);
      if (data.levelUp) setTimeout(() => showToast("🎊 Level up!"), 1300);
    } else {
      showToast("✅ Project re-submitted!", 4500);
    }

    currentProjectStatus = "submitted";
    updatePublishButtonState();
  } catch (err) {
    console.error("ARDUINO SUBMIT ERROR:", err);
    showToast("Couldn't submit — try again.");
  } finally {
    window.LabProjectBar?.setButtonLoading(submitBtnEl, false);
  }
});

const publishBtnEl = document.getElementById("publishBtn");
if (publishBtnEl) {
  publishBtnEl.addEventListener("click", async () => {
    if (currentProjectPublished) {
      window.location.href = "/labs/gallery";
      return;
    }

    const confirmed = window.showConfirm
      ? await window.showConfirm(
          "Publish this project to the public Project Gallery? Any student on the platform will be able to view, like, and remix it.",
          { confirmText: "Publish" }
        )
      : confirm("Publish this project to the public Project Gallery?");
    if (!confirmed) return;

    publishBtnEl.disabled = true;
    try {
      const res = await fetch("/labs/gallery/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: currentProjectId }),
      });
      const data = await res.json();
      if (data.success) {
        currentProjectPublished = true;
        updatePublishButtonState();
        showToast("🖼️ Published to the gallery!");
      } else {
        showToast(data.message || "Couldn't publish — try again.");
      }
    } catch (err) {
      console.error("ARDUINO PUBLISH ERROR:", err);
      showToast("Couldn't publish — try again.");
    } finally {
      publishBtnEl.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------
// Undo / redo — the circuit (canvas) side. The code editor has its own,
// separate undo/redo (Monaco's built-in Ctrl+Z/Ctrl+Y edit stack) — the
// two are deliberately independent, the same way most design tools keep
// "undo a shape edit" and "undo a text edit" as different stacks, so one
// never accidentally reverts the other.
//
// Snapshot-based rather than diff-based: serializeCircuit()/
// restoreCircuit() already exist for Save, and a full snapshot per step
// is cheap enough at this scale (a handful of parts in a teaching
// circuit, not hundreds — the same reasoning already used elsewhere in
// this file for redrawing every pin on every pan/zoom tick).
// ---------------------------------------------------------------------

const MAX_HISTORY = 50;
let undoStack = [];
let redoStack = [];
// Set around restoreCircuit's own body so loading a project, undoing,
// or redoing never records a *new* history entry for the rebuild it
// just performed — only real user edits should push onto the stack.
let suppressHistory = false;

function recordHistory() {
  if (suppressHistory) return;
  undoStack.push(serializeCircuit());
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack = []; // any new edit invalidates whatever redo history existed
  updateUndoRedoButtons();
}

// A history step that only changed the 3D model (the 3D View's builder
// records its edits here too) must NOT rebuild the circuit: restoreCircuit
// re-creates every part element, and a running sketch would keep driving
// the old, removed ones — the 3D model would stop reacting mid-run.
async function applyHistorySnapshot(snap) {
  // Sensor readings are live inputs (the 3D view moves them all the time),
  // not circuit edits, so they don't count as a difference either.
  const withoutModel = (s) => JSON.stringify({
    ...s,
    model3d: null,
    components: (s.components || []).map((c) => ({ ...c, sensorValue: null, sensorTriggered: null })),
  });
  if (snap && withoutModel(snap) === withoutModel(serializeCircuit())) {
    model3d = snap.model3d ? JSON.parse(JSON.stringify(snap.model3d)) : null;
    window.dispatchEvent(new CustomEvent("arduino3d-model-restored"));
    return;
  }
  await restoreCircuit(snap);
}

async function undoCircuit() {
  if (!undoStack.length) return;
  const prev = undoStack.pop();
  redoStack.push(serializeCircuit());
  await applyHistorySnapshot(prev);
  updateUndoRedoButtons();
  scheduleAutoSave();
}

async function redoCircuit() {
  if (!redoStack.length) return;
  const next = redoStack.pop();
  undoStack.push(serializeCircuit());
  await applyHistorySnapshot(next);
  updateUndoRedoButtons();
  scheduleAutoSave();
}

function updateUndoRedoButtons() {
  const undoBtn = document.getElementById("undoBtn");
  const redoBtn = document.getElementById("redoBtn");
  if (undoBtn) undoBtn.disabled = undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = redoStack.length === 0;
}

document.getElementById("undoBtn")?.addEventListener("click", undoCircuit);
document.getElementById("redoBtn")?.addEventListener("click", redoCircuit);

// Ctrl/Cmd+Z and Ctrl/Cmd+Y (or Shift+Z) drive the CIRCUIT's undo/redo —
// but only when focus isn't inside the code editor, so Monaco's own
// undo/redo keeps working exactly as a student would expect while
// they're actually typing code, instead of this document-level listener
// stealing the keystroke.
document.addEventListener("keydown", (e) => {
  const key = e.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  if (!(e.ctrlKey || e.metaKey)) return;
  const codeEditorEl = document.getElementById("arduinoCodeEditor");
  if (codeEditorEl && document.activeElement && codeEditorEl.contains(document.activeElement)) return;
  e.preventDefault();
  if (key === "y" || (key === "z" && e.shiftKey)) redoCircuit();
  else undoCircuit();
});

function downloadTextFile(filename, text, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function copyCircuit() {
  const json = JSON.stringify(serializeCircuit(), null, 2);
  showToast((await copyTextToClipboard(json)) ? "Circuit copied to clipboard" : "Couldn't copy — clipboard access was blocked");
}

// Some browsers (older ones, locked-down/managed ones, and some automated
// contexts) block the async Clipboard API outright even with permission
// nominally granted — the classic execCommand fallback still works there,
// since it rides the same real user-gesture click this is always called
// from.
async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return ok;
    } catch (fallbackErr) {
      return false;
    }
  }
}

function downloadCircuit() {
  downloadTextFile("circuit.json", JSON.stringify(serializeCircuit(), null, 2), "application/json");
  showToast("Circuit downloaded");
}

function exportIno() {
  if (!codeEditor) return;
  downloadTextFile("sketch.ino", codeEditor.getValue(), "text/plain");
  showToast("sketch.ino downloaded");
}

// The counterpart to downloadCircuit() above — mirrors arduinoBlocksLab.js's
// importBlocksProject() exactly (confirm-before-overwrite via
// window.showConfirm, try/catch around JSON.parse, a minimal shape check
// before trusting the file), since restoring a circuit is the same kind
// of destructive "replace the whole canvas" operation importing a block
// project already handles that way — not the no-confirm plain-text path
// importInoFile() uses, since there's a real visual workspace to lose here.
// readFileAsText is defined in arduinoBlocksLab.js (loaded after this
// file) but not called until a user picks a file well after both scripts
// have finished loading, so referencing it here is safe.
async function importCircuit(file) {
  let data;
  try {
    data = JSON.parse(await readFileAsText(file));
  } catch (err) {
    showToast("That file isn't a valid circuit (couldn't parse JSON).");
    return;
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.components) || !Array.isArray(data.wires)) {
    showToast("That file doesn't look like a circuit export.");
    return;
  }
  const ok = window.showConfirm
    ? await window.showConfirm("Import this circuit? It will replace everything currently on the canvas.", { confirmText: "Import" })
    : confirm("Import this circuit? It will replace everything currently on the canvas.");
  if (!ok) return;

  recordHistory();
  try {
    await restoreCircuit(data);
  } catch (err) {
    console.error("Circuit import failed:", err);
    showToast("Couldn't load that circuit — it may be corrupted or from an incompatible version.");
    return;
  }
  scheduleAutoSave();
  showToast("Circuit imported");
}

document.getElementById("copyCircuitBtn")?.addEventListener("click", copyCircuit);
document.getElementById("downloadCircuitBtn")?.addEventListener("click", downloadCircuit);
document.getElementById("importCircuitBtn")?.addEventListener("click", () => document.getElementById("importCircuitInput")?.click());
document.getElementById("importCircuitInput")?.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) importCircuit(file);
  e.target.value = "";
});
document.getElementById("exportInoBtn")?.addEventListener("click", exportIno);

// ---------------------------------------------------------------------
// Image export (SVG/PNG/JPG/PDF) + copy-image-to-clipboard
// ---------------------------------------------------------------------
//
// Every placed part is a Shadow-DOM Lit web component (@wokwi/elements),
// and the standard "screenshot a DOM node" library this pulls in
// (html2canvas) is known to render an open shadow root as a blank box —
// it walks the light DOM only. Fixed here by recursively flattening
// every shadow root into ordinary light-DOM children first (inlining any
// adoptedStyleSheets — Lit's default, constructed-stylesheet style
// injection — as an explicit <style> tag, since those aren't part of the
// DOM tree at all and a plain clone would silently drop them), then
// handing html2canvas a shadow-free clone it can walk normally.
//
// This deliberately does NOT use the other classic technique — serialize
// the flattened tree into an SVG <foreignObject>, then Image+drawImage it
// onto a canvas — for the RASTER path: that traps the canvas as
// permanently "tainted" (toBlob/toDataURL/getImageData all throw
// SecurityError) in Chrome the instant a foreignObject-bearing SVG is
// drawn into it, even from a same-origin blob: URL with zero external
// references — a deliberate, undocumented-until-you-hit-it browser
// security policy specific to foreignObject, discovered empirically
// while building this (the very failure mode flagged as a risk to verify
// before committing to an approach). html2canvas never uses that trick —
// it manually repaints each element with canvas primitives — so its
// output stays exportable. The foreignObject+serializer approach is
// still used, but only for the SVG-file download below, where the
// output is plain text and a canvas is never involved.

// Recursively clones `node`, replacing any shadow root along the way
// with its real rendered content as plain children — the "flatten" both
// the html2canvas raster path and the SVG-file text path rely on.
//
// A custom element's clone can't just be `node.cloneNode(false)`, tag and
// all: once reattached to the document, a fresh <wokwi-led> (etc.) clone
// re-runs its OWN constructor/connectedCallback and builds a brand-new,
// empty shadow root of its own (Lit's normal element lifecycle) — which
// silently shadows whatever light-DOM children get appended here,
// rendering as nothing (discovered empirically: every flattened part
// measured 0x0 until this was in place). Swapping the outer tag for a
// plain, non-custom <div> avoids re-triggering that lifecycle entirely,
// carrying over the original's attributes so its inline position/size
// styles (set by placeComponent/renderPins) still apply.
let flattenHostCounter = 0;
function flattenShadowDom(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return node.cloneNode(false);

  const root = node.shadowRoot;
  const isCustomElement = node.tagName.includes("-");
  const clone = isCustomElement ? document.createElement("div") : node.cloneNode(false);
  if (isCustomElement) {
    for (const attr of node.attributes) clone.setAttribute(attr.name, attr.value);
  }

  if (root) {
    // The extracted CSS's `:host { ... }` rules used to size/display the
    // real custom element itself — meaningless text once flattened into
    // a plain div with no shadow root of its own, so a naive copy would
    // silently drop that sizing. Give the wrapper a unique class and
    // rewrite `:host` to target it directly instead.
    const hostClass = "flattened-host-" + ++flattenHostCounter;
    clone.classList.add(hostClass);
    for (const sheet of root.adoptedStyleSheets || []) {
      const styleEl = document.createElement("style");
      try {
        styleEl.textContent = [...sheet.cssRules]
          .map((r) => r.cssText)
          .join("\n")
          .replace(/:host\b/g, "." + hostClass);
      } catch (err) {
        // A cross-origin constructed sheet would throw reading cssRules —
        // never the case for anything this app creates, but harmless to
        // just skip rather than fail the whole export over it.
      }
      clone.appendChild(styleEl);
    }
    for (const child of root.childNodes) clone.appendChild(flattenShadowDom(child));
  } else {
    for (const child of node.childNodes) clone.appendChild(flattenShadowDom(child));
  }
  return clone;
}

// Shared crop/layout step for both export paths: temporarily resets
// pan/zoom to identity (so every position below is plain, unscaled
// screen pixels), measures the circuit's own bounding box (not the whole
// pannable canvas), and returns everything needed to place both the
// flattened components and the cloned wires into that cropped frame.
// Restores whatever pan/zoom the student had before returning.
async function measureCircuitForExport() {
  if (!placedComponents.size) return null;

  const savedZoom = viewZoom, savedPanX = viewPanX, savedPanY = viewPanY;
  viewZoom = 1;
  viewPanX = 0;
  viewPanY = 0;
  applyViewTransform();
  // Two rAFs: one for the transform reset to actually paint, one more so
  // every getBoundingClientRect() below reflects that painted layout —
  // a single rAF was observed to sometimes still read stale rects.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  try {
    const PAD = 24;
    const canvasRect = canvas.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const comp of placedComponents.values()) {
      const r = comp.el.getBoundingClientRect();
      minX = Math.min(minX, r.left - canvasRect.left);
      minY = Math.min(minY, r.top - canvasRect.top);
      maxX = Math.max(maxX, r.right - canvasRect.left);
      maxY = Math.max(maxY, r.bottom - canvasRect.top);
    }
    minX -= PAD; minY -= PAD; maxX += PAD; maxY += PAD;
    const width = Math.max(1, Math.ceil(maxX - minX));
    const height = Math.max(1, Math.ceil(maxY - minY));

    const components = [...placedComponents.values()].map((comp) => {
      const r = comp.el.getBoundingClientRect();
      return { comp, left: r.left - canvasRect.left - minX, top: r.top - canvasRect.top - minY };
    });

    return { width, height, minX, minY, components };
  } finally {
    viewZoom = savedZoom;
    viewPanX = savedPanX;
    viewPanY = savedPanY;
    applyViewTransform();
  }
}

// Builds one self-contained SVG string of the current circuit — wires
// (drawn the same way they are live, minus the UI-only pin dots and
// rubber-band preview) under the flattened, shadow-DOM-inlined parts.
// Pure text output, downloaded as-is — never drawn into a canvas, so the
// foreignObject-taint issue above doesn't apply to this path at all.
async function captureCircuitSvg() {
  const layout = await measureCircuitForExport();
  if (!layout) return null;
  const { width, height, minX, minY, components } = layout;

  // Wires render above components live (.wire-overlay's z-index) — same
  // stacking here. Pin dots, hole highlights, and the rubber-band
  // preview are UI-only, not part of "a picture of my circuit".
  const wireLayer = document.createElementNS(SVG_NS, "g");
  wireLayer.setAttribute("transform", `translate(${-minX}, ${-minY})`);
  wireOverlay.querySelectorAll(".wire-path, .snap-stub").forEach((el) => {
    wireLayer.appendChild(el.cloneNode(true));
  });

  const compWrapper = document.createElement("div");
  compWrapper.style.position = "relative";
  compWrapper.style.width = width + "px";
  compWrapper.style.height = height + "px";
  for (const { comp, left, top } of components) {
    const flat = flattenShadowDom(comp.el);
    flat.style.position = "absolute";
    flat.style.left = left + "px";
    flat.style.top = top + "px";
    flat.style.margin = "0";
    compWrapper.appendChild(flat);
  }

  // XMLSerializer already writes compWrapper's own xmlns="...xhtml" (it's
  // a real HTML-namespaced element, serialized standalone) — an explicit
  // one here would double up into an invalid "attribute xmlns redefined"
  // document (hit this empirically before removing it).
  const serializer = new XMLSerializer();
  const svgMarkup =
    `<svg xmlns="${SVG_NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="#e9ebee"/>` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">` +
    serializer.serializeToString(compWrapper) +
    `</foreignObject>` +
    serializer.serializeToString(wireLayer) +
    `</svg>`;

  return { svgMarkup, width, height };
}

// The raster path: same flattened-components + cloned-wires layout as
// above, but assembled as REAL (temporarily off-screen) DOM instead of a
// serialized string, and painted with html2canvas — which repaints each
// element with canvas primitives rather than embedding markup in an SVG
// image, so the output canvas is never tainted and toBlob/toDataURL work
// normally afterward.
async function captureCircuitCanvas() {
  const layout = await measureCircuitForExport();
  if (!layout) return null;
  if (!window.html2canvas) throw new Error("html2canvas failed to load");
  const { width, height, minX, minY, components } = layout;

  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.left = "-99999px"; // off-screen, but still really laid out — html2canvas needs real layout, not display:none
  container.style.top = "0";
  container.style.width = width + "px";
  container.style.height = height + "px";
  container.style.background = "#e9ebee";
  container.style.overflow = "hidden";

  for (const { comp, left, top } of components) {
    const flat = flattenShadowDom(comp.el);
    flat.style.position = "absolute";
    flat.style.left = left + "px";
    flat.style.top = top + "px";
    flat.style.margin = "0";
    container.appendChild(flat);
  }

  // Wires as a plain nested <svg> sibling, same stacking as live
  // (.wire-overlay paints above the components).
  const wireSvg = document.createElementNS(SVG_NS, "svg");
  wireSvg.setAttribute("width", String(width));
  wireSvg.setAttribute("height", String(height));
  wireSvg.style.position = "absolute";
  wireSvg.style.left = "0";
  wireSvg.style.top = "0";
  wireSvg.style.pointerEvents = "none";
  // Cloned wire-path/snap-stub `d` coordinates are in the ORIGINAL
  // (uncropped) canvas-local space — same offset the components above
  // already got via `left`/`top`, applied here as a transform instead
  // since these are raw <path> elements, not positioned boxes.
  const wireGroup = document.createElementNS(SVG_NS, "g");
  wireGroup.setAttribute("transform", `translate(${-minX}, ${-minY})`);
  wireOverlay.querySelectorAll(".wire-path, .snap-stub").forEach((el) => {
    wireGroup.appendChild(el.cloneNode(true));
  });
  wireSvg.appendChild(wireGroup);
  container.appendChild(wireSvg);

  document.body.appendChild(container);
  try {
    const shot = await window.html2canvas(container, {
      backgroundColor: "#e9ebee",
      scale: 2,
      width,
      height,
      windowWidth: width,
      windowHeight: height,
      // html2canvas clones the whole document by default (for accurate
      // computed styles) — the Monaco editor's own DOM is enormous and
      // irrelevant to this capture, and skipping it cuts the "document
      // clone" step from ~20s to a couple seconds in testing.
      ignoreElements: (el) => el.id === "arduinoCodeEditor",
    });
    // Brand every exported/copied circuit picture with the logo (labVideo.js).
    if (shot && window.LabVideo) LabVideo.stampLogo(shot, await LabVideo.loadLogo());
    return shot;
  } finally {
    container.remove();
  }
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// No execCommand equivalent exists for images — unlike copyTextToClipboard
// above, this is Async Clipboard API only, and simply fails (caught,
// reported via the caller's toast) wherever that's unavailable/blocked.
async function copyImageBlobToClipboard(blob) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
    return true;
  } catch (err) {
    return false;
  }
}

// Downloads the circuit as the chosen format AND copies a PNG snapshot
// to the clipboard in the same action (the user asked for both: a
// format picker for the download, and every export also landing on the
// clipboard so it can be pasted straight into a doc/chat without a
// separate step). SVG is the one format that never touches a canvas
// (captureCircuitSvg is plain text) — everything else goes through
// captureCircuitCanvas (html2canvas).
async function exportCircuitImage(format) {
  if (!placedComponents.size) {
    showToast("Nothing to export yet — place a component first");
    return;
  }
  showToast("Preparing image…");

  if (format === "svg") {
    let capture;
    try {
      capture = await captureCircuitSvg();
    } catch (err) {
      console.error("IMAGE EXPORT ERROR:", err);
      showToast("Couldn't generate the image.");
      return;
    }
    if (!capture) return;
    downloadBlob("circuit.svg", new Blob([capture.svgMarkup], { type: "image/svg+xml" }));
    // Still copy a PNG raster to clipboard per "every export also copies"
    // — best-effort, a failure here doesn't undo the download.
    let copied = false;
    try {
      const canvasEl = await captureCircuitCanvas();
      const pngBlob = canvasEl ? await new Promise((resolve) => canvasEl.toBlob(resolve, "image/png")) : null;
      copied = pngBlob ? await copyImageBlobToClipboard(pngBlob) : false;
    } catch (err) {
      console.error("IMAGE EXPORT (clipboard copy) ERROR:", err);
    }
    showToast("circuit.svg downloaded" + (copied ? " + copied to clipboard" : ""));
    return;
  }

  let canvasEl;
  try {
    canvasEl = await captureCircuitCanvas();
  } catch (err) {
    console.error("IMAGE EXPORT ERROR:", err);
    showToast("Couldn't generate the image.");
    return;
  }
  if (!canvasEl) return;
  const pngBlob = await new Promise((resolve) => canvasEl.toBlob(resolve, "image/png"));

  if (format === "jpg") {
    const jpgBlob = await new Promise((resolve) => canvasEl.toBlob(resolve, "image/jpeg", 0.95));
    if (jpgBlob) downloadBlob("circuit.jpg", jpgBlob);
  } else if (format === "pdf") {
    if (window.jspdf && pngBlob) {
      const { jsPDF } = window.jspdf;
      const doc = new jsPDF({
        orientation: canvasEl.width >= canvasEl.height ? "landscape" : "portrait",
        unit: "px",
        format: [canvasEl.width, canvasEl.height],
      });
      doc.addImage(canvasEl.toDataURL("image/png"), "PNG", 0, 0, canvasEl.width, canvasEl.height);
      doc.save("circuit.pdf");
    } else {
      showToast("PDF export isn't available right now.");
      return;
    }
  } else {
    // png — the default when no format matched
    if (pngBlob) downloadBlob("circuit.png", pngBlob);
  }

  // Clipboard image copy is always the PNG raster (SVG/PDF aren't valid
  // clipboard image types in any browser's Async Clipboard API), best-
  // effort — a failure here doesn't undo the download that already
  // happened, just skips the "+ copied" half of the toast.
  const copied = pngBlob ? await copyImageBlobToClipboard(pngBlob) : false;
  showToast(`circuit.${format} downloaded` + (copied ? " + copied to clipboard" : ""));
}

// Standalone "copy image" — same raster path, but only ever copies,
// never downloads (the separate ask from the format-picker export
// above: a quick way to paste the circuit into a doc/chat without a
// file ending up in Downloads at all).
async function copyCircuitImage() {
  if (!placedComponents.size) {
    showToast("Nothing to copy yet — place a component first");
    return;
  }
  let canvasEl;
  try {
    canvasEl = await captureCircuitCanvas();
  } catch (err) {
    console.error("IMAGE COPY ERROR:", err);
    showToast("Couldn't generate the image.");
    return;
  }
  if (!canvasEl) return;
  const blob = await new Promise((resolve) => canvasEl.toBlob(resolve, "image/png"));
  const ok = blob ? await copyImageBlobToClipboard(blob) : false;
  showToast(ok ? "Circuit image copied to clipboard" : "Couldn't copy — clipboard access was blocked");
}

document.getElementById("copyImageBtn")?.addEventListener("click", copyCircuitImage);
document.querySelectorAll("[data-img-format]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.getElementById("imageExportMenu")?.setAttribute("hidden", "");
    exportCircuitImage(btn.dataset.imgFormat);
  });
});
document.getElementById("exportImageBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  document.getElementById("imageExportMenu")?.toggleAttribute("hidden");
});
document.addEventListener("click", (e) => {
  const menu = document.getElementById("imageExportMenu");
  if (menu && !menu.hidden && !menu.contains(e.target) && e.target.id !== "exportImageBtn") {
    menu.setAttribute("hidden", "");
  }
});

// The File menu — same toggle-attribute + click-outside-close pattern as
// the Export Image popover just above, one level up (this one holds that
// one, among everything else). Every button inside keeps its own
// existing listener (wired by id, unaffected by which panel now
// contains it) — this only opens/closes the panel around them.
document.getElementById("fileMenuBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  document.getElementById("fileMenu")?.toggleAttribute("hidden");
});
document.addEventListener("click", (e) => {
  const menu = document.getElementById("fileMenu");
  const btn = document.getElementById("fileMenuBtn");
  if (menu && !menu.hidden && !menu.contains(e.target) && e.target !== btn && !btn?.contains(e.target)) {
    menu.setAttribute("hidden", "");
  }
});
// Picking anything that performs an immediate one-shot action (not one
// of the nested menus/selects, which manage their own open state) closes
// the File menu right after, instead of leaving it open over the canvas.
document.getElementById("fileMenu")?.addEventListener("click", (e) => {
  const item = e.target.closest(".lab-file-menu-item");
  if (!item || item.id === "myProjectsBtn" || item.id === "exportImageBtn") return;
  if (item.tagName === "LABEL") return; // the "Load an example" row — its own <select> handles itself
  document.getElementById("fileMenu")?.setAttribute("hidden", "");
});

// ---------------------------------------------------------------------
// Monaco editor
// ---------------------------------------------------------------------

require.config({
  paths: {
    vs: "https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.2/min/vs",
  },
});

// Component tutorials (docs/arduinoTutorials.js, served by
// /labs/arduino/tutorials/:tag/data) — a working circuit AND its sketch.
// Used by the "Load an example…" menu, the palette's 📘 Tutorial popup and
// /labs/arduino?tutorial=<tag> links. The circuit goes through the normal
// restoreCircuit path (one undo step brings the old circuit back).
async function loadTutorial(tag, opts = {}) {
  let t;
  try {
    const res = await fetch(`/labs/arduino/tutorials/${encodeURIComponent(tag)}/data`);
    const data = await res.json();
    if (!data.success) throw new Error(data.message || "Tutorial not found");
    t = data.tutorial;
  } catch (err) {
    showToast("Couldn't load that tutorial: " + err.message);
    return false;
  }
  if (opts.confirm !== false) {
    const msg = `Load the "${t.label}" example? Its circuit and code replace yours (Undo brings your circuit back).`;
    const ok = window.showConfirm ? await window.showConfirm(msg, { confirmText: "Load it" }) : confirm(msg);
    if (!ok) return false;
  }
  if (simState) stopSimulation();
  recordHistory();
  await restoreCircuit({ ...t.circuit, model3d });
  applyTutorialSnaps(t.circuit.snaps || []);
  // Example sketches are text — leave Blocks mode first, or the next save
  // would regenerate the code from the blocks and wipe the example.
  window.ArduinoBlocksLab?.useTextMode?.();
  codeEditor.setValue(t.code);
  // "Load as blocks": the same sketch turned into blocks (textToBlocks.js).
  let asBlocks = false;
  if (opts.blocks && window.ArduinoBlocksLab?.showCodeAsBlocks) {
    try { await window.ArduinoBlocksLab.showCodeAsBlocks(t.code); asBlocks = true; } catch (err) { console.error("Tutorial as blocks failed:", err); }
  }
  showToast(`Loaded "${t.label}"${asBlocks ? " as blocks" : ""} — press Run ▶`);
  scheduleAutoSave();
  return true;
}
window.ArduinoLabTutorials = { load: loadTutorial };

// Drops a part's leg into a named breadboard hole (as if dragged there),
// then lets the normal snapping record every leg's hole.
function applyTutorialSnaps(snaps) {
  for (const [compId, pin, boardId, hole] of snaps) {
    const comp = placedComponents.get(compId);
    const board = placedComponents.get(boardId);
    if (!comp || !board) continue;
    const target = breadboardHolePositions(board).find((h) => h.hole.name === hole);
    const at = getPinCanvasPos(compId, pin);
    if (!target || !at) continue;
    comp.el.style.left = parseFloat(comp.el.style.left) + (target.x - at.x) / viewZoom + "px";
    comp.el.style.top = parseFloat(comp.el.style.top) + (target.y - at.y) / viewZoom + "px";
    renderPins(compId);
    trySnapToBreadboard(compId);
  }
  if (snaps.length) { updateHoleOccupancyVisuals(); redrawWires(); }
}

const STARTER_SKETCH = `// An LED is already wired to pin 13 (and GND) on the canvas.
// Run it and watch the LED actually blink — drag more parts on and wire
// them to other pins to see the same thing happen for those too.

void setup() {
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(13, HIGH);
  Serial.println("LED ON");
  delay(500);
  digitalWrite(13, LOW);
  Serial.println("LED OFF");
  delay(500);
}
`;

let codeEditor = null;

// Small bridge so arduinoFlash.js (loaded after this file, same pattern
// as arduinoBlocksLab.js's own window.ArduinoBlocksLab bridge below) can
// read the current sketch without reaching into this file's module-
// scoped codeEditor variable directly.
window.ArduinoLab = {
  getCode: () => (codeEditor ? codeEditor.getValue() : null),
};

require(["vs/editor/editor.main"], function () {
  codeEditor = monaco.editor.create(document.getElementById("arduinoCodeEditor"), {
    value: STARTER_SKETCH,
    language: "cpp",
    automaticLayout: true,
    theme: "vs-dark",
    minimap: { enabled: false },
    fontSize: 15,
    wordWrap: "on",
    autoClosingBrackets: "always",
    autoClosingQuotes: "always",
    tabSize: 2,
  });

  document.getElementById("runBtn").addEventListener("click", runSketch);
  document.getElementById("stopBtn").addEventListener("click", stopSimulation);
  document.getElementById("saveBtn")?.addEventListener("click", () => saveProject(true));
  document.getElementById("exampleSelect")?.addEventListener("change", (e) => {
    const tag = e.target.value;
    e.target.value = ""; // reset to the placeholder — this is a one-shot action, not a persistent selection
    if (tag === "__all") { window.open("/labs/arduino/tutorials", "_blank", "noopener"); return; }
    if (tag) loadTutorial(tag);
  });
  clearSerialOutput();
  // /labs/arduino?tutorial=<tag> (the tutorial page's "Open in Arduino Lab"):
  // once the project has loaded, offer to load that tutorial into it.
  initArduinoProject().then(() => {
    const params = new URLSearchParams(location.search);
    const tag = params.get("tutorial");
    if (tag && !VIEW_PROJECT_ID) loadTutorial(tag, { blocks: params.get("blocks") === "1" });
  });

  // Any keystroke autosaves too, same as Web Lab's code editors — not
  // just circuit edits. codeEditor.setValue() calls (initial load, undo/
  // redo doesn't touch code, so the only other one is initArduinoProject
  // itself) also fire this event, but autoSaveEnabled is still false at
  // that point, so scheduleAutoSave() correctly no-ops for it.
  codeEditor.onDidChangeModelContent(() => scheduleAutoSave());
});

// ---------------------------------------------------------------------
// Status line
// ---------------------------------------------------------------------

function setStatus(message, kind) {
  const el = document.getElementById("arduinoStatus");
  if (!el) return;
  el.textContent = message;
  el.className = "arduino-status" + (kind ? " arduino-status--" + kind : "");
}

function setButtonsRunning(isRunning, isBusy) {
  const runBtn = document.getElementById("runBtn");
  const stopBtn = document.getElementById("stopBtn");
  runBtn.disabled = isRunning || isBusy;
  stopBtn.disabled = !isRunning;
}

// ---------------------------------------------------------------------
// Intel HEX -> program memory
// ---------------------------------------------------------------------

// avr8js's CPU wants program memory as a Uint16Array (word-addressed, the
// way AVR instructions actually are). ATmega328P has 32KB of flash.
function parseIntelHex(hexString) {
  const prog = new Uint8Array(32 * 1024);
  let extendedAddr = 0;

  for (const rawLine of hexString.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith(":")) continue;

    const byteCount = parseInt(line.substr(1, 2), 16);
    const address = parseInt(line.substr(3, 4), 16);
    const recordType = parseInt(line.substr(7, 2), 16);

    if (recordType === 1) break; // end-of-file record
    if (recordType === 4) {
      extendedAddr = parseInt(line.substr(9, 4), 16) << 16;
      continue;
    }
    if (recordType !== 0) continue; // only data records matter here

    for (let i = 0; i < byteCount; i++) {
      const byte = parseInt(line.substr(9 + i * 2, 2), 16);
      prog[extendedAddr + address + i] = byte;
    }
  }

  return new Uint16Array(prog.buffer, 0, prog.length / 2);
}

// ---------------------------------------------------------------------
// avr8js run loop
// ---------------------------------------------------------------------

const CPU_HZ = 16_000_000; // Uno's clock speed — the sketch's delay()/millis() math assumes this.
const MAX_FRAME_WALL_MS = 12; // guard rail so one batch can never jank the page

// A handful of protocols below (ultrasonic echo timing, rotary-encoder
// detent pulses, ...) need to flip a pin at a specific point in SIMULATED
// time after some trigger — not wall-clock time, since avr8js can run
// faster or slower than real-time depending on the host. This is a tiny
// cycle-scheduled event queue, checked once per emulated instruction
// inside frame()'s loop below (cheap: an empty-array check in the common
// case), giving effectively cycle-accurate (62.5ns) scheduling — far more
// precise than the microsecond-scale timing every protocol here needs.
let scheduledEvents = []; // { atCycle, fn }
function scheduleAt(cpu, delayUs, fn) {
  scheduledEvents.push({ atCycle: cpu.cycles + (delayUs * CPU_HZ) / 1_000_000, fn });
}
function runDueScheduledEvents(cpu) {
  if (!scheduledEvents.length) return;
  for (let i = scheduledEvents.length - 1; i >= 0; i--) {
    if (cpu.cycles >= scheduledEvents[i].atCycle) {
      const { fn } = scheduledEvents.splice(i, 1)[0];
      fn();
    }
  }
}

// Compiled programs kept on this device, keyed by the exact sketch text, so
// Run works with no internet for any sketch compiled here once while
// online (compiling itself needs the server's arduino-cli). Small: a hex
// is a few KB; the 40 most recently used are kept.
const HEX_CACHE_KEY = "arduinoHexCache";
const HEX_CACHE_MAX = 40;
function sketchKey(code) {
  // Two independent 32-bit string hashes + length — collisions between
  // two real sketches are practically impossible.
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < code.length; i++) {
    const c = code.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = ((b << 5) + b + c) >>> 0;
  }
  return a.toString(36) + b.toString(36) + code.length.toString(36);
}
function readHexCache() {
  try { return JSON.parse(localStorage.getItem(HEX_CACHE_KEY) || "{}"); } catch (e) { return {}; }
}
function rememberCompiledHex(code, hex) {
  const cache = readHexCache();
  cache[sketchKey(code)] = { hex, t: Date.now() };
  const keys = Object.keys(cache).sort((x, y) => cache[y].t - cache[x].t);
  keys.slice(HEX_CACHE_MAX).forEach((k) => delete cache[k]);
  try { localStorage.setItem(HEX_CACHE_KEY, JSON.stringify(cache)); } catch (e) { /* storage full — offline Run just won't have this one */ }
}
function recallCompiledHex(code) {
  const hit = readHexCache()[sketchKey(code)];
  if (!hit) return null;
  rememberCompiledHex(code, hit.hex); // refresh its recency
  return hit.hex;
}

let avr8jsLoaderPromise = null;
function loadAvr8js() {
  if (!avr8jsLoaderPromise) {
    avr8jsLoaderPromise = import("https://cdn.jsdelivr.net/npm/avr8js@0.21.1/+esm");
  }
  return avr8jsLoaderPromise;
}

let simState = null; // { cpu, startWallMs, timeoutId, unbindComponents }

async function runSketch() {
  if (!codeEditor) return;
  stopSimulation(); // a stray previous run should never keep ticking underneath a new one
  scheduledEvents = []; // a stale delayed flip from the last run must never fire under this one

  setButtonsRunning(false, true);
  setStatus("Compiling...", "busy");

  const sketchCode = codeEditor.getValue();
  let compileResult;
  let usedOfflineCopy = false;
  try {
    const res = await fetch("/labs/arduino/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: sketchCode }),
    });
    compileResult = await res.json();
    if (compileResult && compileResult.success && compileResult.hex) rememberCompiledHex(sketchCode, compileResult.hex);
  } catch (err) {
    // No connection to the compiler: run the copy compiled earlier on this
    // device, if this exact sketch was ever compiled here while online.
    const hex = recallCompiledHex(sketchCode);
    if (!hex) {
      setStatus("📡 You're offline — this version of the sketch hasn't been compiled on this device yet. Run it once while online, and after that it runs offline too.", "error");
      setButtonsRunning(false, false);
      return;
    }
    compileResult = { success: true, hex };
    usedOfflineCopy = true;
  }

  if (!compileResult.success) {
    setStatus(compileResult.error || "Compile failed.", "error");
    setButtonsRunning(false, false);
    return;
  }

  setStatus(usedOfflineCopy ? "📡 Offline — running the copy compiled earlier on this device..." : "Starting simulator...", "busy");

  let avr8js;
  try {
    avr8js = await loadAvr8js();
  } catch (err) {
    setStatus("Couldn't load the simulator — check your connection and try again.", "error");
    setButtonsRunning(false, false);
    return;
  }

  const {
    CPU, AVRIOPort, AVRTimer, AVRUSART, AVRADC, AVRTWI, AVRSPI, portBConfig, portCConfig, portDConfig,
    timer0Config, timer1Config, timer2Config, usart0Config, adcConfig, twiConfig, spiConfig, avrInstruction, PinState,
  } = avr8js;

  const progMem = parseIntelHex(compileResult.hex);
  const cpu = new CPU(progMem);
  // All three GPIO ports — a wired component could land on any of them
  // (digital pins 0-7 = PORTD, 8-13 = PORTB, A0-A5 = PORTC).
  const ports = {
    B: new AVRIOPort(cpu, portBConfig),
    C: new AVRIOPort(cpu, portCConfig),
    D: new AVRIOPort(cpu, portDConfig),
  };
  new AVRTimer(cpu, timer0Config); // required for delay()/millis() to ever advance
  // Arduino's Servo library doesn't touch Timer0 at all — it drives its
  // pulses off Timer1's own compare-match interrupt, entirely in the
  // background regardless of what loop() is doing. Without a Timer1
  // instance those registers are just inert memory: no interrupt ever
  // fires, no pulse ever appears on the pin, and the servo binding above
  // (which times whatever pulse IS there) sees nothing to measure.
  new AVRTimer(cpu, timer1Config);
  // The IRremote library's receiver (wokwi-ir-receiver binding below)
  // doesn't watch its data pin via a normal edge interrupt at all — it
  // uses a periodic ~50us Timer2 compare-match interrupt to repeatedly
  // sample the pin and build up mark/space durations from that (confirmed
  // against the actual installed IRremote source, IRTimer.hpp: TIMSK2 =
  // _BV(OCIE2B)). No Timer2 instance means that ISR never fires and
  // nothing is ever received, regardless of what the data pin is doing.
  new AVRTimer(cpu, timer2Config);
  // Feeds analogRead() a real voltage per channel — see the potentiometer/
  // photoresistor branches in bindComponentsToSimulation below, which set
  // adc.channelValues[n] instead of toggling a pin like everything else.
  const adc = new AVRADC(cpu, adcConfig);

  clearSerialOutput();
  const usart = new AVRUSART(cpu, usart0Config, CPU_HZ);
  usart.onLineTransmit = (line) => appendSerialLine(line.replace(/\r$/, "")); // Serial.println sends "\r\n"

  // Wire.h talks to the ATmega328P's dedicated hardware TWI (I2C)
  // peripheral, not bit-banged GPIO on A4/A5 — confirmed against avr8js's
  // own source (peripherals/twi.js): it exposes a clean byte-oriented
  // eventHandler (start/stop/connectToSlave/writeByte/readByte), so
  // simulating an I2C device means implementing that handler once, not
  // decoding SDA/SCL edges bit by bit. i2cDevices is populated by
  // bindComponentsToSimulation below (SSD1306/DS1307/MPU6050 register
  // themselves here); the dispatcher just routes by 7-bit address, the
  // same way a real shared I2C bus does.
  const twi = new AVRTWI(cpu, twiConfig, CPU_HZ);
  const i2cDevices = [];
  let activeI2CDevice = null;
  twi.eventHandler = {
    start() {
      twi.completeStart();
    },
    stop() {
      twi.completeStop();
    },
    connectToSlave(address, isRead) {
      activeI2CDevice = i2cDevices.find((d) => d.address === address) || null;
      activeI2CDevice?.onConnect?.(isRead);
      twi.completeConnect(!!activeI2CDevice);
    },
    writeByte(value) {
      const ack = activeI2CDevice ? activeI2CDevice.onWrite(value) !== false : false;
      twi.completeWrite(ack);
    },
    readByte() {
      twi.completeRead(activeI2CDevice ? activeI2CDevice.onRead() : 0xff);
    },
  };

  // SPI.h talks to the ATmega328P's dedicated hardware SPI peripheral —
  // confirmed against avr8js's own source (peripherals/spi.js): a clean
  // byte-oriented onTransfer(value)->response callback, the exact same
  // shape as AVRTWI's I2C eventHandler above, not bit-banged. Unlike
  // I2C's address-based device selection, SPI has no hardware-automated
  // select at all — each device's chip-select (CS) is just a plain GPIO
  // pin the sketch toggles itself — so spiDevices dispatches by asking
  // each registered device whether ITS OWN CS pin currently reads LOW
  // (bindComponentsToSimulation below registers e.g. the ILI9341 this
  // way), same "route to whoever's actually selected right now" idea as
  // the I2C address dispatch, just keyed differently.
  const spi = new AVRSPI(cpu, spiConfig, CPU_HZ);
  const spiDevices = [];
  spi.onTransfer = (value) => {
    const dev = spiDevices.find((d) => d.isSelected());
    return dev ? dev.onByte(value) : 0xff;
  };

  const unbindComponents = bindComponentsToSimulation(cpu, ports, PinState, adc, i2cDevices, spiDevices);

  simState = { cpu, startWallMs: performance.now(), timeoutId: null, unbindComponents };
  setButtonsRunning(true, false);
  setStatus("Running", "running");

  // Deliberately setTimeout, not requestAnimationFrame: rAF is throttled
  // (or stopped outright) whenever the page isn't actively painting — a
  // backgrounded/inactive tab in a real browser, or any headless run —
  // which starves this loop of ticks while wall-clock time (and the
  // sketch's own delay()/millis() math) keeps moving, so the simulation
  // falls further behind every frame and never catches up. setTimeout
  // keeps ticking regardless, and every wired component already updates
  // synchronously inside its own GPIO listener (bindComponentsToSimulation
  // above), so painting isn't tied to this timer either.
  function frame() {
    if (!simState) return;
    const frameStart = performance.now();
    const elapsedSimMs = frameStart - simState.startWallMs;
    const targetCycles = elapsedSimMs * (CPU_HZ / 1000);

    // performance.now() is cheap once, not thousands of times a batch —
    // calling it on every single simulated instruction (millions/sec) was
    // the actual bottleneck here, not the AVR emulation itself: checking
    // it only every 4096 instructions restores real throughput while still
    // capping how long one batch can ever block the page.
    let sinceCheck = 0;
    while (cpu.cycles < targetCycles) {
      avrInstruction(cpu);
      cpu.tick();
      runDueScheduledEvents(cpu);
      if (++sinceCheck >= 4096) {
        sinceCheck = 0;
        if (performance.now() - frameStart > MAX_FRAME_WALL_MS) break;
      }
    }

    simState.timeoutId = setTimeout(frame, 0);
  }

  simState.timeoutId = setTimeout(frame, 0);
}

function stopSimulation() {
  if (simState) {
    if (simState.timeoutId) clearTimeout(simState.timeoutId);
    if (simState.unbindComponents) simState.unbindComponents();
  }
  simState = null;
  scheduledEvents = [];

  setButtonsRunning(false, false);
  setStatus("Stopped", "idle");
}

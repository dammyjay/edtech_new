// Arduino Lab "Blocks" mode bootstrap. Loaded after arduinoLab.js (which
// owns the Monaco `codeEditor` instance, as a bare top-level `let` — not
// `window.codeEditor` — shared across <script> tags via the classic-script
// global lexical scope, same convention blocklyLab.js uses for its own
// `workspace` variable). This file is the ONLY place that knows about
// Blockly; arduinoLab.js integrates with it purely through the small
// window.ArduinoBlocksLab bridge at the bottom.

const CORE_TOOLBOX_CATEGORIES = [
  {
    kind: "category",
    name: "Setup / Loop",
    colour: "#5C6BC0",
    contents: [
      { kind: "block", type: "arduino_setup" },
      { kind: "block", type: "arduino_loop" },
    ],
  },
  {
    kind: "category",
    name: "Pins",
    colour: "#E65100",
    contents: [
      { kind: "block", type: "pin_mode" },
      { kind: "block", type: "digital_write" },
      { kind: "block", type: "digital_read" },
      {
        kind: "block",
        type: "analog_write",
        inputs: { VALUE: { shadow: { type: "math_number", fields: { NUM: 128 } } } },
      },
      { kind: "block", type: "analog_read" },
      { kind: "block", type: "arduino_level" },
      {
        kind: "block",
        type: "arduino_delay",
        inputs: { MS: { shadow: { type: "math_number", fields: { NUM: 1000 } } } },
      },
      { kind: "block", type: "arduino_millis" },
    ],
  },
  {
    kind: "category",
    name: "Serial",
    colour: "#6D4C41",
    contents: [
      { kind: "block", type: "serial_begin" },
      {
        kind: "block",
        type: "serial_print",
        inputs: { VALUE: { shadow: { type: "text", fields: { TEXT: "hello" } } } },
      },
    ],
  },
  {
    kind: "category",
    name: "Logic",
    colour: "#5C81A6",
    contents: [
      { kind: "block", type: "controls_if" },
      { kind: "block", type: "logic_compare" },
      { kind: "block", type: "logic_operation" },
      { kind: "block", type: "logic_negate" },
      { kind: "block", type: "logic_boolean" },
    ],
  },
  {
    kind: "category",
    name: "Loops",
    colour: "#5CA65C",
    contents: [
      {
        kind: "block",
        type: "controls_repeat_ext",
        inputs: { TIMES: { shadow: { type: "math_number", fields: { NUM: 10 } } } },
      },
      { kind: "block", type: "controls_whileUntil" },
      {
        kind: "block",
        type: "controls_for",
        inputs: {
          FROM: { shadow: { type: "math_number", fields: { NUM: 1 } } },
          TO: { shadow: { type: "math_number", fields: { NUM: 10 } } },
          BY: { shadow: { type: "math_number", fields: { NUM: 1 } } },
        },
      },
      { kind: "block", type: "controls_flow_statements" },
    ],
  },
  {
    kind: "category",
    name: "Math",
    colour: "#5C68A6",
    contents: [
      { kind: "block", type: "math_arithmetic" },
      { kind: "block", type: "math_number" },
      { kind: "block", type: "math_modulo" },
      {
        kind: "block",
        type: "arduino_map",
        inputs: {
          FROM_LOW: { shadow: { type: "math_number", fields: { NUM: 0 } } },
          FROM_HIGH: { shadow: { type: "math_number", fields: { NUM: 1023 } } },
          TO_LOW: { shadow: { type: "math_number", fields: { NUM: 0 } } },
          TO_HIGH: { shadow: { type: "math_number", fields: { NUM: 255 } } },
        },
      },
    ],
  },
  {
    kind: "category",
    name: "Text",
    colour: "#A65C81",
    contents: [
      { kind: "block", type: "text" },
      {
        kind: "block",
        type: "text_join",
        inputs: {
          ADD0: { shadow: { type: "text", fields: { TEXT: "Hello" } } },
          ADD1: { shadow: { type: "text", fields: { TEXT: "World" } } },
        },
      },
      {
        kind: "block",
        type: "text_length",
        inputs: { VALUE: { shadow: { type: "text", fields: { TEXT: "hello" } } } },
      },
      {
        kind: "block",
        type: "text_isEmpty",
        inputs: { VALUE: { shadow: { type: "text", fields: { TEXT: "" } } } },
      },
      {
        kind: "block",
        type: "text_indexOf",
        inputs: {
          VALUE: { shadow: { type: "text", fields: { TEXT: "hello" } } },
          FIND: { shadow: { type: "text", fields: { TEXT: "l" } } },
        },
      },
      {
        kind: "block",
        type: "text_charAt",
        inputs: { VALUE: { shadow: { type: "text", fields: { TEXT: "hello" } } } },
      },
      {
        kind: "block",
        type: "text_getSubstring",
        inputs: { STRING: { shadow: { type: "text", fields: { TEXT: "hello" } } } },
      },
      {
        kind: "block",
        type: "text_changeCase",
        inputs: { TEXT: { shadow: { type: "text", fields: { TEXT: "hello" } } } },
      },
      {
        kind: "block",
        type: "text_trim",
        inputs: { TEXT: { shadow: { type: "text", fields: { TEXT: "  hello  " } } } },
      },
    ],
  },
  { kind: "category", name: "Variables", colour: "#A65C81", custom: "VARIABLE" },
  // Blockly's own dynamic category: "to do something" (void function),
  // "to do something … return" (int function), plus a call block for every
  // function defined. Generated as real C++ functions (generators.js).
  { kind: "category", name: "Functions", colour: "#9A5CA6", custom: "PROCEDURE" },
  // Plain C++ for anything the blocks don't cover — also what Text → Blocks
  // uses for library calls, arrays, switch… (textToBlocks.js).
  {
    kind: "category",
    name: "Code",
    colour: "#78909C",
    contents: [
      { kind: "block", type: "arduino_globals" },
      { kind: "block", type: "arduino_code" },
      { kind: "block", type: "arduino_code_expr" },
      { kind: "block", type: "arduino_code_wrap" },
    ],
  },
];

let blocksWorkspace = null;
let activeExtensionIds = [];
let currentMode = "blocks"; // "blocks" | "text"
let lastGeneratedCode = "";
let regenTimer = null;
// The project can finish loading BEFORE this file's DOMContentLoaded init
// (Monaco, which triggers the load, is often cached and ready first). Its
// blocks/mode restore is parked here and applied once the workspace exists
// — otherwise the late init regenerated code from EMPTY blocks over the
// student's real sketch and autosave stored it.
let pendingRestore = null;
const loadedExtensionScripts = {};

function buildToolbox() {
  return {
    kind: "categoryToolbox",
    contents: [
      ...CORE_TOOLBOX_CATEGORIES,
      ...activeExtensionIds
        .map((id) => window.ARDUINO_BLOCK_EXTENSIONS[id])
        .filter(Boolean)
        .map(buildExtensionCategory),
    ],
  };
}

function buildExtensionCategory(ext) {
  return {
    kind: "category",
    name: ext.toolboxCategoryName,
    colour: "#00878F",
    contents: ext.blockTypes.map((type) => ({ kind: "block", type })),
  };
}

function seedHatBlocksIfEmpty(workspace) {
  if (workspace.getAllBlocks(false).length > 0) return;
  const setup = workspace.newBlock("arduino_setup");
  setup.initSvg();
  setup.render();
  setup.moveBy(40, 30);
  const loop = workspace.newBlock("arduino_loop");
  loop.initSvg();
  loop.render();
  loop.moveBy(40, 170);
}

function initBlocksWorkspace() {
  const container = document.getElementById("arduinoBlocksEditor");
  if (!container || typeof Blockly === "undefined") return;

  blocksWorkspace = Blockly.inject(container, {
    toolbox: buildToolbox(),
    trashcan: true,
    // A sketch has exactly one setup() and one loop().
    maxInstances: { arduino_setup: 1, arduino_loop: 1, arduino_globals: 1 },
    grid: { spacing: 20, length: 3, colour: "#e0e0e0", snap: true },
    // pinch defaults to true whenever wheel or controls is already on,
    // but set explicitly rather than relying on that default holding
    // across a future Blockly version bump.
    zoom: { controls: true, wheel: true, pinch: true, startScale: 0.9, maxScale: 3, minScale: 0.3, scaleSpeed: 1.2 },
  });

  seedHatBlocksIfEmpty(blocksWorkspace);
  blocksWorkspace.addChangeListener(onWorkspaceChanged);

  // Blockly measures its container on inject; if the tab/panel wasn't
  // visible yet (e.g. Text mode was last active) it can size to 0.
  // Resizing once after layout settles avoids a collapsed-looking canvas.
  setTimeout(() => Blockly.svgResize(blocksWorkspace), 50);

  if (pendingRestore) {
    const args = pendingRestore;
    pendingRestore = null;
    window.ArduinoBlocksLab.restoreFromProject(...args);
  } else if (currentMode === "blocks") {
    regenerateCodeFromBlocks();
  }
}

// setup grows downward as blocks are added; if it now reaches the loop
// block underneath, push loop down so the two never overlap.
function bumpLoopBelowSetup(ws) {
  const setup = ws.getTopBlocks(false).find((b) => b.type === "arduino_setup");
  const loop = ws.getTopBlocks(false).find((b) => b.type === "arduino_loop");
  if (!setup || !loop || setup.isDragging?.() || loop.isDragging?.()) return;
  const a = setup.getBoundingRectangle(), b = loop.getBoundingRectangle();
  const overlapX = a.left < b.right && b.left < a.right;
  const gap = 30;
  if (overlapX && b.top < a.bottom + gap && b.bottom > a.top) loop.moveBy(0, a.bottom + gap - b.top);
}

function onWorkspaceChanged(event) {
  if (event.isUiEvent) return;
  if (blocksWorkspace && !blocksWorkspace.isDragging()) {
    Blockly.Events.disable();
    try { bumpLoopBelowSetup(blocksWorkspace); } finally { Blockly.Events.enable(); }
  }
  // Only Blocks mode derives the code from the blocks; in Text mode the
  // typed sketch is the source of truth and must never be overwritten.
  if (currentMode !== "blocks") return;
  if (textStash && blocksWorkspace && !blocksWorkspace.isDragging()) textStash.blocksChanged = true;
  clearTimeout(regenTimer);
  regenTimer = setTimeout(() => { if (currentMode === "blocks") regenerateCodeFromBlocks(); }, 300);
}

function regenerateCodeFromBlocks() {
  if (!blocksWorkspace || typeof codeEditor === "undefined" || !codeEditor) return;
  const code = generateFullSketch(blocksWorkspace);
  lastGeneratedCode = code;
  codeEditor.setValue(code);
  if (typeof scheduleAutoSave === "function") scheduleAutoSave();
}

// ---------- Mode toggle ----------

function setModeButtonsActive() {
  const blocksBtn = document.getElementById("modeBlocksBtn");
  const textBtn = document.getElementById("modeTextBtn");
  const addExtBtn = document.getElementById("addExtensionBtn");
  if (blocksBtn) blocksBtn.classList.toggle("code-mode-btn--active", currentMode === "blocks");
  if (textBtn) textBtn.classList.toggle("code-mode-btn--active", currentMode === "text");
  if (addExtBtn) addExtBtn.hidden = currentMode !== "blocks";
  const blocksDiv = document.getElementById("arduinoBlocksEditor");
  const textDiv = document.getElementById("arduinoCodeEditor");
  if (blocksDiv) blocksDiv.hidden = currentMode !== "blocks";
  if (textDiv) textDiv.hidden = currentMode !== "text";
  if (currentMode === "blocks" && blocksWorkspace) {
    setTimeout(() => Blockly.svgResize(blocksWorkspace), 0);
  }
}

// Text typed (or an example loaded) before switching to Blocks. If the
// student comes straight back to Text without changing any block, their
// text comes back instead of the empty sketch the blocks produce.
let textStash = null;

async function switchToTextMode() {
  const stash = textStash;
  textStash = null;
  currentMode = "text";
  setModeButtonsActive();
  if (stash && !stash.blocksChanged && typeof codeEditor !== "undefined" && codeEditor) {
    clearTimeout(regenTimer);
    codeEditor.setValue(stash.code);
    if (typeof showToast === "function") showToast("Your text code is back");
    if (typeof scheduleAutoSave === "function") scheduleAutoSave();
  }
}

async function switchToBlocksMode() {
  const textNow = typeof codeEditor !== "undefined" && codeEditor ? codeEditor.getValue() : "";
  const textWasEdited = currentMode === "text" && textNow !== lastGeneratedCode;
  if (textWasEdited && textNow.trim()) {
    const ok = window.showConfirm
      ? await window.showConfirm(
          "Turn your text code into blocks? Anything without a matching block becomes a grey code block, so your sketch still works the same. (Come straight back to Text without changing a block and your exact text, with its comments, comes back.)",
          { confirmText: "Convert to blocks", cancelText: "Stay in Text" }
        )
      : confirm("Turn your text code into blocks?");
    if (!ok) return;
    let result;
    try {
      result = await convertTextToBlocks(textNow);
    } catch (err) {
      console.error("Text → Blocks failed:", err);
      const where = err && err.line ? ` (line ${err.line})` : "";
      if (typeof showToast === "function") showToast(`Couldn't turn this code into blocks${where}: ${err && err.message ? err.message : err}`);
      return;
    }
    textStash = { code: textNow, blocksChanged: false };
    currentMode = "blocks";
    setModeButtonsActive();
    regenerateCodeFromBlocks();
    if (typeof showToast === "function") {
      const { blocks, code } = result.stats;
      showToast(code ? `Converted to blocks — ${code} of ${blocks} blocks are grey code blocks (C++ the blocks don't cover)` : "Converted to blocks");
    }
    return;
  }
  currentMode = "blocks";
  setModeButtonsActive();
  regenerateCodeFromBlocks();
}

// Text → Blocks (textToBlocks.js): replaces the workspace with blocks built
// from a sketch. The circuit on the canvas tells the converter which part
// sits on which pin, so e.g. digitalRead(2) == LOW on a push button becomes
// the Push Button extension's "button is pressed" block. Every extension the
// result uses is switched on (script loaded) before the load — Blockly can't
// load blocks whose type isn't registered. Throws when the code can't be read.
async function convertTextToBlocks(code) {
  if (!window.ArduinoTextToBlocks || !blocksWorkspace) throw new Error("Blocks aren't ready yet");
  let pinParts = {};
  try { pinParts = typeof window.ArduinoLabCircuitPins === "function" ? window.ArduinoLabCircuitPins() : {}; } catch (e) { console.warn("Circuit pin map failed:", e); }
  const result = window.ArduinoTextToBlocks.convert(code, { pinParts });
  await ensureExtensionsFor(result.types || []);
  Blockly.Events.disable();
  try {
    blocksWorkspace.clear();
    Blockly.serialization.workspaces.load(result.workspace, blocksWorkspace);
    layoutTopBlocks(blocksWorkspace);
  } finally {
    Blockly.Events.enable();
  }
  blocksWorkspace.scrollCenter();
  return result;
}

// Switches on an extension for every block type the converter used that
// belongs to one — preferring the extension whose part is on the canvas
// (several, e.g. NeoPixel strip / ring / matrix, share block types).
async function ensureExtensionsFor(types) {
  const exts = Object.values(window.ARDUINO_BLOCK_EXTENSIONS || {});
  let onCanvas = new Set();
  try { onCanvas = new Set([...placedComponents.values()].map((c) => c.tag)); } catch (e) { /* no circuit */ }
  for (const type of types) {
    const owners = exts.filter((x) => (x.blockTypes || []).includes(type));
    if (!owners.length || owners.some((x) => activeExtensionIds.includes(x.id))) continue;
    const pick = owners.find((x) => onCanvas.has(x.componentTag)) || owners[0];
    await addExtension(pick.id);
  }
}

// Stacks "top of sketch", setup and loop down the left, functions in a
// second column — using each block's real rendered size so none overlap.
function layoutTopBlocks(ws) {
  const top = ws.getTopBlocks(false);
  const order = ["arduino_globals", "arduino_setup", "arduino_loop"];
  const left = order.map((t) => top.find((b) => b.type === t)).filter(Boolean);
  const right = top.filter((b) => !order.includes(b.type));
  const place = (list, x) => {
    let y = 20;
    let width = 0;
    for (const b of list) {
      const xy = b.getRelativeToSurfaceXY();
      b.moveBy(x - xy.x, y - xy.y);
      const r = b.getHeightWidth();
      y += r.height + 40;
      width = Math.max(width, r.width);
    }
    return width;
  };
  const w = place(left, 20);
  place(right, 20 + w + 60);
}

// ---------- Add Extension ----------

function loadScript(url) {
  if (loadedExtensionScripts[url]) return loadedExtensionScripts[url];
  loadedExtensionScripts[url] = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return loadedExtensionScripts[url];
}

function renderExtensionGrid() {
  const grid = document.getElementById("extensionGrid");
  if (!grid) return;
  grid.innerHTML = "";
  const placed = typeof placedComponents !== "undefined" && placedComponents ? placedComponents : new Map();
  Object.values(window.ARDUINO_BLOCK_EXTENSIONS).forEach((ext) => {
    const active = activeExtensionIds.includes(ext.id);
    let onCanvas = false;
    try {
      onCanvas = [...placed.values()].some((c) => c.tag === ext.componentTag);
    } catch (e) {
      // placedComponents shape not available yet — the hint is a nicety, never fatal.
    }
    const card = document.createElement("div");
    card.className = "extension-card" + (active ? " extension-card--active" : "");
    card.innerHTML =
      `<div class="extension-card-icon">${ext.icon || "🔌"}</div><div>${ext.label}</div>` +
      (onCanvas && !active ? `<div class="extension-card-hint">on your canvas</div>` : "");
    card.addEventListener("click", () => (active ? removeExtension(ext.id) : addExtension(ext.id)));
    grid.appendChild(card);
  });
}

async function addExtension(id) {
  const ext = window.ARDUINO_BLOCK_EXTENSIONS[id];
  if (!ext || activeExtensionIds.includes(id)) return;
  await loadScript(ext.scriptUrl);
  activeExtensionIds.push(id);
  blocksWorkspace.updateToolbox(buildToolbox());
  renderExtensionGrid();
  if (typeof scheduleAutoSave === "function") scheduleAutoSave();
}

function removeExtension(id) {
  activeExtensionIds = activeExtensionIds.filter((x) => x !== id);
  blocksWorkspace.updateToolbox(buildToolbox());
  renderExtensionGrid();
  if (typeof scheduleAutoSave === "function") scheduleAutoSave();
  // Blocks of this extension's types are deliberately left on the
  // workspace — Blockly renders any block whose type is no longer
  // registered as a flat "undefined block" warning placeholder rather
  // than throwing, both at render time and on a later
  // serialization.workspaces.load() of a saved/imported project.
}

function openExtensionModal() {
  renderExtensionGrid();
  const modal = document.getElementById("extensionModal");
  if (modal) modal.hidden = false;
}

function closeExtensionModal() {
  const modal = document.getElementById("extensionModal");
  if (modal) modal.hidden = true;
}

// ---------- Export / Import ----------

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function exportBlocksProject() {
  if (!blocksWorkspace) return;
  const payload = {
    formatVersion: 1,
    extensions: activeExtensionIds,
    workspace: Blockly.serialization.workspaces.save(blocksWorkspace),
  };
  if (typeof downloadTextFile === "function") {
    downloadTextFile("blocks-project.json", JSON.stringify(payload, null, 2), "application/json");
  }
  if (typeof showToast === "function") showToast("Block project downloaded");
}

async function importBlocksProject(file) {
  let data;
  try {
    data = JSON.parse(await readFileAsText(file));
  } catch (err) {
    if (typeof showToast === "function") showToast("That file isn't a valid block project (couldn't parse JSON).");
    return;
  }
  if (!data || typeof data !== "object" || !data.workspace) {
    if (typeof showToast === "function") showToast("That file doesn't look like a block project export.");
    return;
  }
  const ok = window.showConfirm
    ? await window.showConfirm("Import this block project? It will replace your current blocks.", { confirmText: "Import" })
    : confirm("Import this block project? It will replace your current blocks.");
  if (!ok) return;

  activeExtensionIds = [];
  for (const id of data.extensions || []) {
    if (window.ARDUINO_BLOCK_EXTENSIONS[id]) await addExtension(id);
  }

  blocksWorkspace.clear();
  try {
    Blockly.serialization.workspaces.load(data.workspace, blocksWorkspace);
  } catch (err) {
    console.error("Block project load failed:", err);
    if (typeof showToast === "function") showToast("Couldn't load that block project — it may be corrupted or from an incompatible version.");
    return;
  }
  seedHatBlocksIfEmpty(blocksWorkspace);
  regenerateCodeFromBlocks();
  if (typeof scheduleAutoSave === "function") scheduleAutoSave();
  if (typeof showToast === "function") showToast("Block project imported");
}

async function importInoFile(file) {
  const text = await readFileAsText(file);
  // Imported code is TEXT: staying in Blocks mode would let the next save
  // regenerate the code from the (unrelated) blocks and wipe it.
  if (currentMode !== "text") await switchToTextMode();
  if (typeof codeEditor !== "undefined" && codeEditor) codeEditor.setValue(text);
  if (typeof showToast === "function") showToast(`Loaded "${file.name}"`);
  if (typeof scheduleAutoSave === "function") scheduleAutoSave();
}

// ---------- Bridge consumed by arduinoLab.js's persistence functions ----------

window.ArduinoBlocksLab = {
  getCurrentMode: () => currentMode,
  // For code put in the editor by something other than the blocks
  // (example sketches): show it as text so no save overwrites it.
  useTextMode: () => { if (currentMode !== "text") switchToTextMode(); },
  // Shows a sketch as blocks (tutorials' "Load as blocks"). Returns the
  // conversion stats; throws if the code can't be read.
  showCodeAsBlocks: async (code) => {
    const result = await convertTextToBlocks(code);
    textStash = null;
    currentMode = "blocks";
    setModeButtonsActive();
    regenerateCodeFromBlocks();
    return result.stats;
  },
  getActiveExtensionIds: () => activeExtensionIds.slice(),
  getWorkspaceJson: () => (blocksWorkspace ? Blockly.serialization.workspaces.save(blocksWorkspace) : null),
  // regenerateCodeFromBlocks() normally only runs 300ms after the last
  // block edit (onWorkspaceChanged's debounce) — if a student edits a
  // block and saves/submits within that window, codeEditor can still
  // hold the PREVIOUS generated code, not what the blocks currently show.
  // arduinoLab.js's saveProject() calls this first, forcing codeEditor
  // in sync with the live workspace before every save, not just whenever
  // the debounce happens to have already fired.
  syncCodeFromBlocks: () => {
    if (currentMode === "blocks" && blocksWorkspace) {
      clearTimeout(regenTimer);
      regenerateCodeFromBlocks();
    }
  },
  restoreFromProject: async (extensions, workspaceJson, mode) => {
    if (!blocksWorkspace) {
      // Not initialised yet (or Blockly failed to load): remember the
      // project's mode now so saves don't record the wrong one, and finish
      // the restore when the workspace appears.
      currentMode = mode === "text" ? "text" : "blocks";
      pendingRestore = [extensions, workspaceJson, mode];
      return;
    }
    activeExtensionIds = [];
    for (const id of extensions || []) {
      if (window.ARDUINO_BLOCK_EXTENSIONS[id]) await addExtension(id);
    }
    if (workspaceJson) {
      blocksWorkspace.clear();
      try {
        Blockly.serialization.workspaces.load(workspaceJson, blocksWorkspace);
      } catch (err) {
        console.error("Saved block workspace failed to load:", err);
      }
    }
    // A project saved in Blocks mode whose blocks are EMPTY but whose saved
    // code is real (an example or .ino loaded while the Blocks tab was
    // showing, by an older version of this page) would otherwise have that
    // code silently replaced by an empty sketch and autosaved. Open it in
    // Text mode instead so the code survives.
    // "Empty" = nothing but the two starter setup/loop hats.
    const noBlocks = blocksWorkspace.getAllBlocks(false).every((b) => b.type === "arduino_setup" || b.type === "arduino_loop");
    seedHatBlocksIfEmpty(blocksWorkspace);
    const savedCode = typeof codeEditor !== "undefined" && codeEditor ? codeEditor.getValue() : "";
    const starter = typeof STARTER_SKETCH !== "undefined" ? STARTER_SKETCH : "";
    if (mode !== "text" && noBlocks && savedCode.trim() && savedCode.trim() !== starter.trim() && savedCode !== generateFullSketch(blocksWorkspace) && !/^\s*\/\/ Generated from Blocks/.test(savedCode)) {
      mode = "text";
    }
    currentMode = mode === "text" ? "text" : "blocks";
    if (currentMode === "text") clearTimeout(regenTimer);
    setModeButtonsActive();
    if (currentMode === "blocks") {
      // Overwrites codeEditor with the live blocks-generated code — correct
      // here since Blocks was the authoritative source last session too.
      regenerateCodeFromBlocks();
    } else {
      // Text mode was last active — arduinoLab.js's initArduinoProject
      // already set codeEditor to the saved raw text just before this runs;
      // don't silently overwrite it. Just compute what the blocks WOULD
      // generate so a later manual switch to Blocks mode has an accurate
      // "were my text edits different from the blocks?" baseline.
      lastGeneratedCode = generateFullSketch(blocksWorkspace);
    }
  },
};

// ---------- Init ----------

document.addEventListener("DOMContentLoaded", () => {
  initBlocksWorkspace();
  setModeButtonsActive();

  document.getElementById("modeTextBtn")?.addEventListener("click", switchToTextMode);
  document.getElementById("modeBlocksBtn")?.addEventListener("click", switchToBlocksMode);
  document.getElementById("addExtensionBtn")?.addEventListener("click", openExtensionModal);
  document.getElementById("closeExtensionModalBtn")?.addEventListener("click", closeExtensionModal);

  document.getElementById("exportBlocksBtn")?.addEventListener("click", exportBlocksProject);
  document.getElementById("importBlocksBtn")?.addEventListener("click", () => document.getElementById("importBlocksInput")?.click());
  document.getElementById("importInoBtn")?.addEventListener("click", () => document.getElementById("importInoInput")?.click());
  document.getElementById("importBlocksInput")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) importBlocksProject(file);
    e.target.value = "";
  });
  document.getElementById("importInoInput")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) importInoFile(file);
    e.target.value = "";
  });
});

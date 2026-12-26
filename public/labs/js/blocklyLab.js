// public/labs/js/blocklyLab.js

// Set when this editor was opened from a lesson's "Lab Task" tab
// (views/student/dashboard.ejs's loadLabTaskInline) via ?labId= — scopes
// the project to that specific task instead of the student's freeform
// playground project, and changes what Submit does on success.
const LESSON_LAB_ID = new URLSearchParams(window.location.search).get("labId");
// The lesson this task belongs to — used to build the result popup's
// "Back to Lesson" deep link (window.LESSON_MODULE_ID, the other half of
// that link, comes from views/labs/blockly/editor.ejs's inline script).
const LESSON_ID_FOR_LAB = new URLSearchParams(window.location.search).get("lessonId");
// Which of the student's (possibly several) freeform Blockly Lab projects
// to load — set by labProjectBar.js's "My Projects" switcher via a full
// ?projectId= reload (see public/labs/js/labProjectBar.js's contract).
const PROJECT_ID_FROM_URL = new URLSearchParams(window.location.search).get("projectId");
// Read-only "open someone else's published project to actually run it"
// mode — see the matching constant/comment in public/labs/js/arduinoLab.js.
const VIEW_PROJECT_ID = new URLSearchParams(window.location.search).get("viewProjectId");

let workspace;
let saveTimeout;
let stageWidth;
let stageHeight;
let recordingStartTime = null;
let recordingTimerInterval = null;

window.sprites = [];

window.currentSprite = null;
window.backgrounds = [];
window.isRunning = false;
window.stopRequested = false;

// Small, brief, auto-dismissing confirmation — same lifecycle as the
// app-wide `.app-toast` pattern used elsewhere (e.g. student dashboard
// coin/streak confirmations). type: info|success|error.
function showToast(message, type = "info") {
  const toast = document.createElement("div");
  toast.className = "blockly-toast blockly-toast-" + type;
  toast.textContent = message;
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add("show"));
  setTimeout(() => toast.classList.remove("show"), 2200);
  setTimeout(() => toast.remove(), 2600);
}

// Reflects window.currentProjectStatus/currentProjectPublished (kept in
// sync by initLab and the submit/publish handlers below) onto the Publish
// button — only rendered at all for freeform projects (views/labs/
// blockly/editor.ejs omits it entirely when lessonLab is set, so a lesson
// task submission never gets a "publish to the public gallery" affordance).
function updatePublishButtonState() {
  const btn = document.getElementById("publishBtn");
  if (!btn) return;

  if (window.currentProjectPublished) {
    btn.style.display = "inline-flex";
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-image"></i> View in Gallery';
  } else if (window.currentProjectStatus === "submitted") {
    btn.style.display = "inline-flex";
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-image"></i> Publish to Gallery';
  } else {
    btn.style.display = "none";
  }
}

// Sprite/background picker (spriteModal/backgroundModal) — category tab +
// live search, both combined (AND'd) client-side over the already-rendered
// items. Keeps the picker fast and uncluttered even with many assets: the
// grid itself scrolls in a bounded area (CSS), and this just toggles
// which already-in-the-DOM items are visible rather than re-rendering.
const assetPickerFilters = {
  sprite: { category: "all", search: "" },
  background: { category: "all", search: "" },
};

function applyAssetPickerFilter(type) {
  const grid = document.getElementById(type === "sprite" ? "spriteGrid" : "backgroundGrid");
  const emptyMsg = document.getElementById(type === "sprite" ? "spriteGridEmpty" : "backgroundGridEmpty");
  if (!grid) return;

  const { category, search } = assetPickerFilters[type];
  let visibleCount = 0;

  grid.querySelectorAll(".asset-picker-item").forEach((item) => {
    const matchesCategory = category === "all" || item.dataset.cat === category;
    const matchesSearch = !search || item.dataset.name.includes(search);
    const show = matchesCategory && matchesSearch;
    item.style.display = show ? "" : "none";
    if (show) visibleCount++;
  });

  if (emptyMsg) emptyMsg.style.display = visibleCount === 0 ? "block" : "none";
}

window.filterAssetPicker = function (type, value) {
  assetPickerFilters[type].search = value.trim().toLowerCase();
  applyAssetPickerFilter(type);
};

window.filterAssetPickerCategory = function (type, categoryId, btn) {
  assetPickerFilters[type].category = categoryId;
  btn.parentElement.querySelectorAll(".asset-picker-tab").forEach((el) => {
    el.classList.toggle("active", el === btn);
  });
  applyAssetPickerFilter(type);
};

let mediaRecorder;
let recordedChunks = [];

let recordingStream = null;

let isRecording = false;
let recordingCanvas;
let recordingCtx;

let cursorX = 0;
let cursorY = 0;

let backgroundImage = null;

// The site header's real rendered height isn't knowable from this page's
// own CSS in advance (it's shared across the whole app) — measure where
// .blockly-container actually starts and fill exactly the rest of the
// viewport, instead of guessing a fixed px number to subtract.
function fitBlocklyContainer() {
  const container = document.querySelector(".blockly-container");
  if (!container) return;

  // Works the same whether the site header is showing (normal mode) or
  // hidden (fullscreen, see body.blockly-fullscreen) — it just measures
  // whatever is actually above the container right now.
  const top = container.getBoundingClientRect().top;
  container.style.height = `calc(100vh - ${top}px)`;
}

window.addEventListener("resize", fitBlocklyContainer);

window.createSprite = function (spriteName, imageUrl, preCostumes, preSounds) {
  const stage = document.getElementById("stage");

  const sprite = document.createElement("img");

  // Must be set before .src — admin-uploaded sprites are Cloudinary URLs
  // (cross-origin), and drawing a cross-origin image onto a canvas
  // without this taints it, making Screenshot/Record throw a
  // SecurityError on export instead of working.
  sprite.crossOrigin = "anonymous";

  // imageUrl comes straight from the DB-driven sprite picker (admin
  // "Lab Assets" uploads) — a full Cloudinary/local URL, not a name to
  // reconstruct a path from. Falls back to the legacy local-file pattern
  // only if a caller ever invokes this the old, name-only way.
  sprite.src = imageUrl || `/labs/images/sprites/${spriteName}.png`;

  sprite.classList.add("sprite");

  sprite.style.position = "absolute";
  sprite.style.left = "100px";
  sprite.style.top = "200px";
  sprite.style.width = "120px";
  sprite.style.height = "120px";

  stage.appendChild(sprite);


  const spriteData = {
    id: Date.now(),
    name: spriteName,
    image: sprite.src,
    element: sprite,
    x: 100,
    y: 100,
    width: 120,
    height: 120,
    rotation: 0,
    visible: true,
    speed: 1,
    workspaceXml: "", // a new sprite starts with no scripts of its own
    // Captured once, at creation — Reset restores to these, not to a
    // single shared default, so each sprite gets its own "normal".
    spawnX: 100,
    spawnY: 100,
    spawnWidth: 120,
    spawnHeight: 120,
    spawnRotation: 0,
    // A sprite always has at least one costume — its own starting image —
    // so switch/next-costume blocks work even before "Add Costume" is
    // ever used. Any admin-curated costumes pre-attached to this sprite
    // asset (lab_asset_costumes) follow it, so a student sees them right
    // away without adding anything themselves.
    costumes: [{ name: spriteName, src: sprite.src }, ...(preCostumes || [])],
    costumeIndex: 0,
    draggable: true,
    // Admin-curated sound clips pre-attached to this sprite asset
    // (lab_asset_sounds) — a sprite has none by default (unlike costumes,
    // a sound isn't required for the sprite to function).
    sounds: [...(preSounds || [])],
  };

  sprites.push(spriteData);
  makeSpriteDraggable(spriteData);

  renderSpriteList();
  selectSpriteById(spriteData.id);

  document.getElementById("spriteModal").style.display = "none";
};

// Dispatcher for every click in the sprite-picker grid (editor.ejs's
// onclick="handleSpriteAssetPick(...)"): normally creates a brand-new
// sprite (the existing createSprite flow, unchanged), but when the modal
// was opened via "Add Costume" it instead appends the picked asset as a
// new costume on the currently-selected sprite and reuses the same
// modal/grid rather than building a separate picker.
window.spriteModalMode = "new";

window.handleSpriteAssetPick = function (name, url, costumesJson, soundsJson) {
  if (window.spriteModalMode === "addCostume" && window.currentSprite) {
    const sprite = window.currentSprite;
    sprite.costumes = sprite.costumes || [];
    sprite.costumes.push({ name, src: url });
    sprite.costumeIndex = sprite.costumes.length - 1;
    sprite.image = url;
    sprite.element.src = url;

    renderCostumeList(sprite);
    window.spriteModalMode = "new";
    document.getElementById("spriteModal").style.display = "none";
    return;
  }

  let preCostumes = [];
  if (costumesJson) {
    try {
      preCostumes = JSON.parse(costumesJson);
    } catch (e) {
      preCostumes = [];
    }
  }
  let preSounds = [];
  if (soundsJson) {
    try {
      preSounds = JSON.parse(soundsJson);
    } catch (e) {
      preSounds = [];
    }
  }
  createSprite(name, url, preCostumes, preSounds);
};

window.openAddCostumeModal = function () {
  if (!window.currentSprite) return;
  window.spriteModalMode = "addCostume";
  document.getElementById("spriteModal").style.display = "flex";
};

// Costumes panel — a dedicated modal (not the cramped inline strip this
// replaced) so a sprite with a large costume set (e.g. a full walk/run
// animation sequence, now that admin costume uploads allow up to 100
// files at once) stays browsable: real thumbnails with names, a search
// box, and per-costume delete.
window.openCostumesModal = function () {
  if (!window.currentSprite) return;
  renderCostumeList(window.currentSprite);
  document.getElementById("costumesModalSearch").value = "";
  document.getElementById("costumesModal").style.display = "flex";
};

window.filterCostumesModal = function (value) {
  const search = value.trim().toLowerCase();
  const grid = document.getElementById("costumesModalGrid");
  let visibleCount = 0;

  grid.querySelectorAll(".costume-grid-item").forEach((item) => {
    const show = !search || item.dataset.name.includes(search);
    item.style.display = show ? "" : "none";
    if (show) visibleCount++;
  });

  document.getElementById("costumesModalEmpty").style.display = visibleCount === 0 ? "block" : "none";
};

window.removeCostume = function (sprite, index) {
  if (!sprite.costumes || sprite.costumes.length <= 1) return; // a sprite always keeps at least one costume

  sprite.costumes.splice(index, 1);
  if (index < sprite.costumeIndex) {
    sprite.costumeIndex -= 1;
  } else if (index === sprite.costumeIndex) {
    sprite.costumeIndex = Math.min(sprite.costumeIndex, sprite.costumes.length - 1);
    sprite.image = sprite.costumes[sprite.costumeIndex].src;
    sprite.element.src = sprite.image;
  }

  renderCostumeList(sprite);
};

function renderCostumeList(sprite) {
  const countEl = document.getElementById("costumeCount");
  if (countEl) countEl.textContent = String((sprite.costumes || []).length);

  const grid = document.getElementById("costumesModalGrid");
  if (!grid) return;

  grid.innerHTML = "";
  (sprite.costumes || []).forEach((costume, index) => {
    const item = document.createElement("div");
    item.className = "costume-grid-item asset-picker-item";
    item.dataset.name = costume.name.toLowerCase();

    const thumb = document.createElement("img");
    thumb.src = costume.src;
    thumb.title = costume.name;
    if (index === sprite.costumeIndex) thumb.classList.add("selected");
    thumb.addEventListener("click", () => {
      sprite.costumeIndex = index;
      sprite.image = costume.src;
      sprite.element.src = costume.src;
      renderCostumeList(sprite);
    });

    const label = document.createElement("span");
    label.className = "asset-picker-label";
    label.textContent = costume.name;

    item.appendChild(thumb);
    item.appendChild(label);

    if (sprite.costumes.length > 1) {
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "costume-delete-btn";
      deleteBtn.title = "Remove this costume";
      deleteBtn.textContent = "✕";
      deleteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        removeCostume(sprite, index);
      });
      item.appendChild(deleteBtn);
    }

    grid.appendChild(item);
  });
}

// Sounds panel — mirrors the Costumes panel above, but with <audio
// controls> playback instead of selectable thumbnails (a sound isn't
// "the sprite's current state" the way a costume is — there's no
// single active sound to highlight) and a direct file upload for
// "+ Add Sound" instead of picking from the sprite library, since there's
// no shared sound library to pick from.
window.openSoundsModal = function () {
  if (!window.currentSprite) return;
  renderSoundList(window.currentSprite);
  document.getElementById("soundsModalSearch").value = "";
  document.getElementById("soundsModal").style.display = "flex";
};

window.filterSoundsModal = function (value) {
  const search = value.trim().toLowerCase();
  const grid = document.getElementById("soundsModalGrid");
  let visibleCount = 0;

  grid.querySelectorAll(".costume-grid-item").forEach((item) => {
    const show = !search || item.dataset.name.includes(search);
    item.style.display = show ? "" : "none";
    if (show) visibleCount++;
  });

  document.getElementById("soundsModalEmpty").style.display = visibleCount === 0 ? "block" : "none";
};

window.removeSound = function (sprite, index) {
  if (!sprite.sounds) return;
  sprite.sounds.splice(index, 1);
  renderSoundList(sprite);
};

window.handleSoundFileSelected = async function (input) {
  const file = input.files && input.files[0];
  if (!file || !window.currentSprite) {
    input.value = "";
    return;
  }

  const sprite = window.currentSprite;
  const name = file.name.replace(/\.[^/.]+$/, "");

  const formData = new FormData();
  formData.append("student_sound_file", file);
  formData.append("name", name);

  try {
    const res = await fetch("/labs/sound/upload", { method: "POST", body: formData });
    const data = await res.json();
    if (!data.success) {
      showToast(data.message || "Couldn't upload that sound.", "error");
      return;
    }

    sprite.sounds = sprite.sounds || [];
    sprite.sounds.push({ name: data.name, src: data.url });
    renderSoundList(sprite);
  } catch (err) {
    console.error("Sound upload error:", err);
    showToast("Couldn't upload that sound — try again.", "error");
  } finally {
    input.value = "";
  }
};

function renderSoundList(sprite) {
  const countEl = document.getElementById("soundCount");
  if (countEl) countEl.textContent = String((sprite.sounds || []).length);

  const grid = document.getElementById("soundsModalGrid");
  if (!grid) return;

  grid.innerHTML = "";
  (sprite.sounds || []).forEach((sound, index) => {
    const item = document.createElement("div");
    item.className = "costume-grid-item asset-picker-item";
    item.dataset.name = sound.name.toLowerCase();

    const audio = document.createElement("audio");
    audio.src = sound.src;
    audio.controls = true;
    audio.style.cssText = "width:120px; height:32px;";

    const label = document.createElement("span");
    label.className = "asset-picker-label";
    label.textContent = sound.name;

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "costume-delete-btn";
    deleteBtn.title = "Remove this sound";
    deleteBtn.textContent = "✕";
    deleteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeSound(sprite, index);
    });

    item.appendChild(audio);
    item.appendChild(label);
    item.appendChild(deleteBtn);

    grid.appendChild(item);
  });
}

function makeSpriteDraggable(spriteData) {
  const stage = document.getElementById("stage");

  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;

  // Pointer Events (not mousedown/mousemove/mouseup) — fires uniformly
  // for mouse, touch, and pen, so this one listener set covers dragging
  // a sprite by touch too, which plain mouse events never did.
  spriteData.element.addEventListener("pointerdown", (e) => {
    if (spriteData.draggable === false) return; // "set drag mode [not draggable]" was used on this sprite
    if (e.button !== undefined && e.button !== 0) return; // left mouse button only; every touch/pen contact reports button 0
    e.preventDefault();
    selectSpriteById(spriteData.id);

    dragging = true;

    offsetX = e.offsetX;
    offsetY = e.offsetY;
  });

  document.addEventListener("pointerup", () => {
    dragging = false;
  });

  document.addEventListener("pointermove", (e) => {

    const rect = stage.getBoundingClientRect();

    // Update cursor tracking
    cursorX = e.clientX - rect.left;
    cursorY = e.clientY - rect.top;

    // Drag sprite
    if (!dragging) return;

    spriteData.x = e.clientX - rect.left - offsetX;
    spriteData.y = e.clientY - rect.top - offsetY;

    if (spriteData.id === "mainSprite") {
      spriteX = spriteData.x;
      spriteY = spriteData.y;
    }

    spriteData.element.style.left = spriteData.x + "px";
    spriteData.element.style.top = spriteData.y + "px";

    if (currentSprite && currentSprite.id === spriteData.id) {
      loadSpriteProperties(spriteData);
    }

  });
}

window.renderSpriteList = function () {
  const container = document.getElementById("spriteList");

  container.innerHTML = "";

  sprites.forEach((sprite) => {
    const card = document.createElement("div");

    // card.className = "sprite-card";
    card.className = "sprite-card";
    card.dataset.spriteId = sprite.id;

    card.innerHTML = `
            <img src="${sprite.image || `/labs/images/sprites/${sprite.name}.png`}" >
            <br>
            <div class="sprite-action">
            <span>${sprite.name}</span>
            <button onclick="deleteSprite(${sprite.id})" style="background: none; border: none; color: red; font-size: 12px; cursor: pointer;">
                <i class="fas fa-trash"></i>
            </button>
            </div>
        `;

    card.onclick = () => {
      selectSpriteById(sprite.id);
    };

    container.appendChild(card);
  });
};

window.deleteSprite = function (id) {
  const index = sprites.findIndex((s) => s.id === id);

  if (index === -1) return;

  sprites[index].element.remove();

  sprites.splice(index, 1);

  renderSpriteList();
};

window.moveCurrentSprite = function (x, y) {
  if (!currentSprite) return;

  currentSprite.x = x;
  currentSprite.y = y;

  currentSprite.element.style.left = x + "px";

  currentSprite.element.style.top = y + "px";
};


// imageUrl is the DB-driven background's real URL (Cloudinary or local) —
// backgrounds are identified by {url, name} objects now, not bare
// filenames, so admin-uploaded (Cloudinary-hosted) backgrounds work the
// same way the original 3 built-in ones do.
window.addBackground = function (imageUrl, name) {
  backgrounds.push({ url: imageUrl, name: name || imageUrl });
  setBackground(imageUrl);

  renderBackgroundList();
};

window.setBackground = function (imageUrl) {
  // window.currentBackdropUrl tracks "what's actually on the stage right
  // now" (a URL) — kept separate from engine.js's window.currentBackground,
  // which is a numeric cycling INDEX for next/previous/random background
  // blocks. Reusing one variable for both used to silently break "next
  // background" the moment a student manually picked one (NaN from
  // incrementing a string).
  window.currentBackdropUrl = imageUrl;
  // Backs the "backdrop name" reporter block (engine.js's
  // getBackdropName) — looked up from the same {url,name} list the
  // picker/next/previous/random blocks already maintain, so it reports
  // whatever name the admin's Lab Assets library gave it rather than a
  // raw URL.
  const match = (window.backgrounds || []).find((b) => b.url === imageUrl);
  window.currentBackdropName = match ? match.name : imageUrl;
  if (window.fireBackdropSwitch) window.fireBackdropSwitch(window.currentBackdropName);
  setBackgroundImage(imageUrl);

  backgroundImage = new Image();
  // Same reasoning as sprite.crossOrigin in createSprite() — Cloudinary
  // backgrounds are cross-origin and would otherwise taint the canvas
  // used for Screenshot/Record.
  backgroundImage.crossOrigin = "anonymous";
  // Must match setBackgroundImage's resolution exactly (see
  // resolveBackdropUrl's comment) — using the raw, unresolved imageUrl
  // here was the cause of legacy bare-filename backgrounds 404ing and
  // breaking the Screenshot/Record canvas composition.
  backgroundImage.src = resolveBackdropUrl(imageUrl);
};

// window.renderBackgroundList = function () {
//   const container = document.getElementById("backgroundList");

//   container.innerHTML = "";

//   backgrounds.forEach((bg) => {
//     const item = document.createElement("div");

//     item.innerHTML = `
//     <img
//         src="/labs/images/backgrounds/${bg}"
//         style="
//             width:100%;
//             height:80px;
//             object-fit:cover;
//             border-radius:8px;
//         ">
//     `;

//     container.appendChild(item);
//   });
// };

window.renderBackgroundList = function () {
  const container = document.getElementById("backgroundList");

  container.innerHTML = "";

  backgrounds.forEach((bg, index) => {
    const item = document.createElement("div");

    item.className = "background-card";

    item.innerHTML = `
      <img
        src="${bg.url}"
        title="${bg.name}"
        style="
          width:100%;
          height:40px;
          object-fit:cover;
          border-radius:8px;
          cursor:pointer;
        "
      >

      <button
        class="delete-bg-btn"
        onclick="deleteBackground(${index})">
        <i class="fas fa-trash" style="background: none; border: none; color: red; font-size: 12px; cursor: pointer;"></i>
      </button>
    `;

    item.querySelector("img").addEventListener("click", () => {
      setBackground(bg.url);
    });

    container.appendChild(item);
  });
};

window.deleteBackground = function (index) {
  const deletedBg = backgrounds[index];

  backgrounds.splice(index, 1);

  if (deletedBg && deletedBg.url === window.currentBackdropUrl) {
    if (backgrounds.length > 0) {
      setBackground(backgrounds[0].url);
    } else {
      const stage = document.getElementById("stage");

      stage.style.backgroundImage = "none";

      backgroundImage = null;

      window.currentBackdropUrl = null;
    }
  }

  renderBackgroundList();
};

// DOMContentLoaded, not window's own "load" event — this <script> tag
// sits well ABOVE #blocklyDiv/#toolbox in the HTML (found via testing:
// they don't exist yet the instant this file starts running, so this
// really does need to wait for something), but nothing below actually
// needs any of the sprite/background picker's own (100+) <img> tags to
// finish DOWNLOADING, just the DOM to finish parsing. Gating this whole
// init on window.load (as it originally did) waits for ALL of those
// images too — on a slow connection, or if even a single one stalls,
// Blockly.inject/makeSpriteDraggable/etc. below would never run at all
// (found via testing: the workspace and sprite drag-handling both
// silently never appeared, with document.readyState stuck at
// "interactive" and dozens of still-pending Cloudinary image requests —
// very likely why dragging felt broken specifically on a touch/mobile
// connection, not really a touch-input problem on its own).
// readyState can already be past "loading" if this ever runs after the
// event has fired (e.g. a future reorder of these scripts) — the direct
// call covers that instead of hanging forever waiting for an event that
// already happened.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initBlocklyLab);
} else {
  initBlocklyLab();
}

async function initBlocklyLab() {
  try {
    fitBlocklyContainer();

    // Initialize Blockly
    console.log("toolbox", document.getElementById("toolbox"));

    workspace = Blockly.inject("blocklyDiv", {
      toolbox: document.getElementById("toolbox"),
      trashcan: true,

      grid: {
        spacing: 20,
        length: 3,
        colour: "#ccc",
        snap: true,
      },

      zoom: {
        controls: true,
        wheel: true,
        startScale: 1,
        maxScale: 3,
        minScale: 0.3,
        scaleSpeed: 1.2,
      },
    });

    // Makes Blockly's own code-generation machinery prepend a call to
    // highlightBlock(id) before every statement block's generated code
    // (nested statement inputs included) — same mechanism code.org-style
    // interpreters use to highlight the block currently executing, without
    // having to touch each of the ~40 individual generator functions.
    javascript.javascriptGenerator.STATEMENT_PREFIX = "await highlightBlock(%1);\n";

    window.addEventListener("resize", () => {
      if (workspace) {
        Blockly.svgResize(workspace);
      }
    });

    setTimeout(() => {
      Blockly.svgResize(workspace);
      workspace.resize();
      workspace.render();
    }, 3000);

    const defaultSprite = document.getElementById("sprite");
    defaultSprite.style.left = "100px";
    defaultSprite.style.top = "100px";
    defaultSprite.style.position = "absolute";
    const spriteData = {
      id: "mainSprite",
      name: "Jay",
      image: defaultSprite.src,
      element: defaultSprite,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      visible: true,
      speed: 1,
      workspaceXml: "",
      spawnX: 100,
      spawnY: 100,
      spawnWidth: 120,
      spawnHeight: 120,
      spawnRotation: 0,
      // Admin-curated extras on the library's "Jay" sprite (server-set in
      // editor.ejs) — same treatment a picked sprite gets via createSprite's
      // preCostumes/preSounds, so the one sprite every project starts with
      // isn't the one sprite that can never carry them.
      costumes: [{ name: "Jay", src: defaultSprite.src }, ...(window.DEFAULT_SPRITE_COSTUMES || [])],
      costumeIndex: 0,
      draggable: true,
      sounds: [...(window.DEFAULT_SPRITE_SOUNDS || [])],
    };

    makeSpriteDraggable(spriteData);

    defaultSprite.addEventListener("click", () => {
      selectSpriteById("mainSprite");
    });

    window.sprites.push(spriteData);
    renderSpriteList();

    // A project always has an active sprite from the start — otherwise a
    // student who builds blocks before ever clicking their own default
    // sprite would have currentSprite stay null, and Save/Run would have
    // nothing to attach that work to. This is a plain assignment, not the
    // full selectSpriteById() (which also calls workspace.clear() +
    // domToWorkspace()) — calling that here, and then AGAIN moments later
    // when initLab() below restores a real saved project, cleared and
    // reloaded the Blockly workspace twice in quick succession, which
    // left it visually fine but unable to accept clicks/drags afterward.
    // initLab() still properly selects the first restored sprite itself
    // (a single, real selectSpriteById call) when there's saved data.
    window.currentSprite = spriteData;
    loadSpriteProperties(spriteData);

    // Load project
    await initLab("blockly");
    // compileEvents();

    const stage = document.getElementById("stage");

    const mouseX = document.getElementById("mouseXIndicator");

    const mouseY = document.getElementById("mouseYIndicator");

    stage.addEventListener("mousemove", (e) => {
      const rect = stage.getBoundingClientRect();
      const x = Math.round(e.clientX - rect.left);
      const y = Math.round(e.clientY - rect.top);
      cursorX = x;
      cursorY = y;
      mouseX.textContent = `X: ${x}`;
      mouseY.textContent = `Y: ${y}`;
      const cursor = document.getElementById("recordCursor");
      cursor.style.left = x + "px";
      cursor.style.top = y + "px";
    });
    stage.addEventListener("mouseleave", () => {
      mouseX.textContent = "X: -";
      mouseY.textContent = "Y: -";
    });


    // Buttons
    // saveBtn/resetBtn/submitBtn don't exist in the read-only "view
    // someone else's project" mode (views/labs/blockly/editor.ejs omits
    // them when viewProject is set) — optional-chained so init doesn't
    // throw and stop the rest of this function from running.
    document.getElementById("saveBtn")?.addEventListener("click", () => saveProject(true));

    document.getElementById("runBtn").addEventListener("click", runCode);

    document.getElementById("resetBtn")?.addEventListener("click", resetStage);

    const MAX_LAB_SUBMISSIONS = 3; // must match controllers/labController.js

    document.getElementById("submitBtn")?.addEventListener("click", async () => {
      if (!window.currentProjectId) return;

      if (LESSON_LAB_ID && (window.labSubmissionCount || 0) >= MAX_LAB_SUBMISSIONS) {
        showAlert(`You've used all ${MAX_LAB_SUBMISSIONS} submissions for this task.`);
        return;
      }

      const confirmMessage = LESSON_LAB_ID && window.labSubmissionCount > 0
        ? `You've already submitted this task and it was graded. Submit again for updated feedback? (attempt ${window.labSubmissionCount + 1} of ${MAX_LAB_SUBMISSIONS})`
        : LESSON_LAB_ID
          ? "Submit this lab task? This will complete it and get you AI feedback."
          : "Submit this project? Your teacher/classmates may review it.";
      const confirmed = await showConfirm(confirmMessage, { confirmText: "Submit" });
      if (!confirmed) return;

      const { saved } = await saveProject(false);
      if (!saved) {
        // The workspace was queued offline or failed to save — the
        // server does NOT have the student's current blocks yet.
        // Submitting now would grade stale/empty project_data (exactly
        // how a real submission once scored 0 despite correct work).
        showAlert(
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
          body: JSON.stringify({ projectId: window.currentProjectId }),
        });
        const data = await res.json();

        if (!data.success) {
          showToast(data.message || "Couldn't submit — try again.", "error");
          return;
        }

        if (typeof data.submissionCount === "number") {
          window.labSubmissionCount = data.submissionCount;
        }
        if (data.isFirstSubmission && data.coinsGained) {
          window.LabProjectBar?.addCoins(data.coinsGained);
        }

        if (LESSON_LAB_ID) {
          // Lesson-attached task — submitting completes the LAB and pays
          // its own XP; the lesson only fully "completes" (unlocks the
          // next one) once every part it has is done — see
          // services/lessonCompletionService.js:maybeUnlockNextLesson. A
          // lesson with a quiz still pending won't unlock yet even on a
          // successful first lab submission.
          if (data.isFirstSubmission) {
            if (data.lessonComplete) {
              showToast(`🎉 Lesson complete! +${data.xpGained} XP, +${data.coinsGained} coins`);
            } else {
              showToast(`✅ Lab task submitted! +${data.xpGained} XP, +${data.coinsGained} coins`);
            }
            if (data.levelUp) {
              setTimeout(() => showToast("🎊 Level up!"), 1300);
            }
          } else {
            showToast("Task re-submitted!");
          }
          // AI-graded feedback (controllers/labController.js's
          // gradeLessonLabSubmission) — a result popup with real next
          // steps instead of a plain OK-only alert: always offers "Back
          // to Lesson", plus "Proceed to Next Lesson" when this
          // submission was the one that actually unlocked it.
          if (data.labFeedback) {
            const scoreLine = data.labFeedback.score !== null ? `Score: ${data.labFeedback.score}/100\n\n` : "";
            // Adaptive mastery signal (services/masteryPathService.js) —
            // folded into the same dialog rather than a second popup;
            // also persists in the dashboard's "Recommended for you"
            // widget either way.
            const masteryLine = data.labFeedback.masterySignal
              ? `\n\n${data.labFeedback.masterySignal.signalType === "bonus" ? "🌟" : "📘"} ${data.labFeedback.masterySignal.message}`
              : "";
            setTimeout(async () => {
              const buttons = [{ label: "⬅ Back to Lesson", value: "lesson", className: "ui-alert-btn-secondary" }];
              if (data.lessonComplete && data.nextLessonId) {
                buttons.push({ label: "➡️ Proceed to Next Lesson", value: "next", className: "ui-alert-btn-primary" });
              }
              const dialogType = data.labFeedback.score !== null && data.labFeedback.score >= 50 ? "success" : "info";
              const choice = await showActionDialog(`${scoreLine}${data.labFeedback.feedback}${masteryLine}`, dialogType, buttons);
              if (choice === "lesson" && LESSON_ID_FOR_LAB) {
                window.location.href = `/student/dashboard?section=module&moduleId=${window.LESSON_MODULE_ID}&openLesson=${LESSON_ID_FOR_LAB}`;
              } else if (choice === "next" && data.nextLessonId) {
                window.location.href = `/student/dashboard?section=module&moduleId=${data.nextLessonModuleId}&openLesson=${data.nextLessonId}`;
              }
            }, 600);
          }
        } else if (data.isFirstSubmission) {
          showToast(`🎉 Project submitted! +${data.xpGained} XP, +${data.coinsGained} coins`);
          if (data.levelUp) {
            setTimeout(() => showToast("🎊 Level up!"), 1300);
          }
        } else {
          showToast("Project re-submitted!");
        }

        window.currentProjectStatus = "submitted";
        updatePublishButtonState();
      } catch (err) {
        console.error("SUBMIT ERROR:", err);
        showToast("Couldn't submit — try again.", "error");
      } finally {
        window.LabProjectBar?.setButtonLoading(submitBtnEl, false);
      }
    });

    const publishBtn = document.getElementById("publishBtn");
    if (publishBtn) {
      publishBtn.addEventListener("click", async () => {
        if (window.currentProjectPublished) {
          window.location.href = "/labs/gallery";
          return;
        }

        const confirmed = await showConfirm(
          "Publish this project to the public Project Gallery? Any student on the platform will be able to view, like, and remix it.",
          { confirmText: "Publish" }
        );
        if (!confirmed) return;

        window.LabProjectBar?.setButtonLoading(publishBtn, true, "Publishing…");
        try {
          const res = await fetch("/labs/gallery/publish", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: window.currentProjectId }),
          });
          const data = await res.json();
          if (data.success) {
            window.currentProjectPublished = true;
            updatePublishButtonState();
            showToast("🖼️ Published to the gallery!", "success");
          } else {
            showToast(data.message || "Couldn't publish — try again.", "error");
          }
        } catch (err) {
          console.error("PUBLISH ERROR:", err);
          showToast("Couldn't publish — try again.", "error");
        } finally {
          window.LabProjectBar?.setButtonLoading(publishBtn, false);
        }
      });
    }

    const fullscreenBtn = document.getElementById("fullscreenBtn");

    const exitFullscreenBtn = document.getElementById("exitFullscreenBtn");

    const stagePanel = document.querySelector(".stage-panel");

    // Captured right before entering fullscreen — #stage's own pixel size
    // in the normal ("minimized") view, so fullscreen can scale that
    // EXACT box up uniformly instead of stretching it to a new aspect
    // ratio (which shifted sprite positions and cropped the backdrop
    // differently than the normal view showed).
    let preFullscreenStageSize = null;

    function applyFullscreenStageScale() {
      const stageEl = document.getElementById("stage");
      const stageArea = document.querySelector(".stage-area");
      if (!stageEl || !stageArea || !preFullscreenStageSize) return;

      stageEl.style.width = preFullscreenStageSize.width + "px";
      stageEl.style.height = preFullscreenStageSize.height + "px";

      const available = stageArea.getBoundingClientRect();
      const scale = Math.min(
        available.width / preFullscreenStageSize.width,
        available.height / preFullscreenStageSize.height,
      );
      stageEl.style.transform = `scale(${scale})`;
    }

    // Real Fullscreen API, targeting the WHOLE PAGE (not just the stage
    // panel) — the toolbar (Run/Stop/Save/etc.) is a sibling of
    // .blockly-container, so fullscreening only the stage panel hid the
    // toolbar entirely. Fullscreening the page instead keeps the toolbar
    // visible at the top, matching Scratch/PictoBlox's own presentation
    // mode; body.blockly-fullscreen (CSS) hides the site nav + blocks
    // workspace and lets the stage expand into the freed space.
    fullscreenBtn.addEventListener("click", () => {
      const stageEl = document.getElementById("stage");
      const rect = stageEl.getBoundingClientRect();
      preFullscreenStageSize = { width: rect.width, height: rect.height };

      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch((err) => {
          console.error("Fullscreen request failed:", err);
          showAlert("Fullscreen isn't available right now.");
        });
      } else {
        showAlert("Fullscreen isn't supported in this browser.");
      }
    });

    exitFullscreenBtn.addEventListener("click", () => {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      }
    });

    document.addEventListener("fullscreenchange", () => {
      const isFullscreen = !!document.fullscreenElement;
      const stageEl = document.getElementById("stage");

      document.body.classList.toggle("blockly-fullscreen", isFullscreen);
      stagePanel.classList.toggle("fullscreen", isFullscreen);
      fullscreenBtn.style.display = isFullscreen ? "none" : "inline-block";
      exitFullscreenBtn.style.display = isFullscreen ? "inline-block" : "none";

      if (!isFullscreen && stageEl) {
        // Back to normal — let CSS (width:100%, flex:1) take over again.
        stageEl.style.width = "";
        stageEl.style.height = "";
        stageEl.style.transform = "";
        preFullscreenStageSize = null;
      }

      setTimeout(() => {
        if (isFullscreen) applyFullscreenStageScale();
        fitBlocklyContainer();
        Blockly.svgResize(workspace);
      }, 100);
    });

    window.addEventListener("resize", () => {
      if (document.fullscreenElement) applyFullscreenStageScale();
    });

    document
      .getElementById("screenshotBtn")
      .addEventListener("click", takeStageScreenshot);

    document.getElementById("stopBtn").addEventListener("click", () => {
      stopRequested = true;

      document.getElementById("runStatus").textContent = "Stopped";
    });

    document
      .getElementById("recordBtn")
      .addEventListener("click", startRecording);
    
    document
      .getElementById("stopRecordBtn")
      .addEventListener("click", stopRecording);

    const addSpriteBtn = document.getElementById("addSpriteBtn");

    const addBackgroundBtn = document.getElementById("addBackgroundBtn");

    const spriteModal = document.getElementById("spriteModal");

    const backgroundModal = document.getElementById("backgroundModal");

    if (addSpriteBtn) {
      addSpriteBtn.addEventListener("click", () => {
        window.spriteModalMode = "new";
        spriteModal.style.display = "flex";
      });
    }

    if (addBackgroundBtn) {
      addBackgroundBtn.addEventListener("click", () => {
        backgroundModal.style.display = "flex";
      });
    }

    // Auto save
    workspace.addChangeListener(() => {
      clearTimeout(saveTimeout);

      saveTimeout = setTimeout(() => {
        saveProject();
      }, 5000);
      // Re-register events immediately
      compileEvents();
    });
  } catch (err) {
    console.error("Blockly Init Error:", err);
  }
}

// ---------------------------------------------------------------------
// Manual stage composition — shared by the Screenshot button and the
// recording loop. Draws directly from logical sprite/backdrop state
// (sprite.x/y/width/height, not DOM pixels), so it's immune to the whole
// class of DOM-capture problems a library like html2canvas has: CSS
// transforms (fullscreen scaling), object-fit being ignored (the cause of
// sprites looking "squashed" in the old html2canvas-based screenshot —
// html2canvas stretches <img> content to its layout box regardless of
// object-fit:contain), and cropping inside overflow:hidden ancestors.
// ---------------------------------------------------------------------

// "Cover" fit for the backdrop — crop the source image so it fills the
// destination box completely without distorting its aspect ratio.
function getCoverSourceRect(imgW, imgH, boxW, boxH) {
  const boxRatio = boxW / boxH;
  const imageRatio = imgW / imgH;

  let sx = 0, sy = 0, sw = imgW, sh = imgH;

  if (imageRatio > boxRatio) {
    sw = imgH * boxRatio;
    sx = (imgW - sw) / 2;
  } else {
    sh = imgW / boxRatio;
    sy = (imgH - sh) / 2;
  }

  return { sx, sy, sw, sh };
}

function drawBackdropToCanvas(ctx, img, boxW, boxH) {
  // naturalWidth is 0 on a "broken" image (e.g. a 404) even though
  // .complete is true — drawImage() throws InvalidStateError on those.
  // A missing/failed backdrop should just mean "no backdrop drawn", not
  // an entirely failed screenshot/recording.
  if (!img || !img.complete || !img.naturalWidth) return;
  const { sx, sy, sw, sh } = getCoverSourceRect(img.width, img.height, boxW, boxH);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, boxW, boxH);
}

// "Contain" fit for sprites — scale the image DOWN to fit fully inside
// its box, preserving aspect ratio (matches the .sprite CSS rule
// object-fit:contain), instead of stretching it to exactly
// sprite.width x sprite.height like a raw drawImage(img,x,y,w,h) would.
function drawSpriteToCanvas(ctx, sprite) {
  const img = sprite.element;
  if (!sprite.visible || !img || !img.complete || !img.naturalWidth) return;

  const boxW = sprite.width;
  const boxH = sprite.height;
  const boxRatio = boxW / boxH;
  const imgRatio = img.naturalWidth / img.naturalHeight;

  let drawW = boxW, drawH = boxH;
  if (imgRatio > boxRatio) {
    drawH = boxW / imgRatio;
  } else {
    drawW = boxH * imgRatio;
  }

  ctx.save();
  ctx.translate(sprite.x + boxW / 2, sprite.y + boxH / 2);
  ctx.rotate(((sprite.rotation || 0) * Math.PI) / 180);
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawSpeechBubbleToCanvas(ctx, stageEl) {
  const bubble = document.getElementById("speechBubble");
  if (!bubble || bubble.style.display === "none") return;

  const stageRect = stageEl.getBoundingClientRect();
  const bubbleRect = bubble.getBoundingClientRect();

  ctx.save();
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#A17807";
  ctx.lineWidth = 2;
  const bx = bubbleRect.left - stageRect.left;
  const by = bubbleRect.top - stageRect.top;
  ctx.fillRect(bx, by, bubbleRect.width, bubbleRect.height);
  ctx.strokeRect(bx, by, bubbleRect.width, bubbleRect.height);
  ctx.fillStyle = "#222";
  ctx.font = "13px sans-serif";
  ctx.fillText(bubble.innerText, bx + 8, by + 18, bubbleRect.width - 16);
  ctx.restore();
}

// One-shot version of renderRecordingFrame's composition, for the
// Screenshot button — built from stage.offsetWidth/offsetHeight (layout
// size, unaffected by the fullscreen CSS transform), so it looks
// identical whether taken in fullscreen or minimized mode.
function composeStageSnapshot() {
  const stage = document.getElementById("stage");
  const w = stage.offsetWidth;
  const h = stage.offsetHeight;
  const scale = 2; // crisp/retina-quality output, matches recording's own scale

  const canvas = document.createElement("canvas");
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  drawBackdropToCanvas(ctx, backgroundImage, w, h);

  const penCanvasEl = document.getElementById("penCanvas");
  if (penCanvasEl) ctx.drawImage(penCanvasEl, 0, 0, w, h);

  window.sprites.forEach((sprite) => drawSpriteToCanvas(ctx, sprite));

  drawSpeechBubbleToCanvas(ctx, stage);

  return canvas;
}

async function takeStageScreenshot() {
  try {
    const canvas = composeStageSnapshot();

    canvas.toBlob(async (blob) => {
      if (!blob) {
        showAlert("Screenshot failed — please try again.");
        return;
      }

      // Download — unchanged behavior.
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.download = `stage-${Date.now()}.png`;
      link.href = url;
      link.click();
      URL.revokeObjectURL(url);

      // Also copy to the clipboard, so it can be pasted straight into a
      // document — doesn't replace the download, just adds to it.
      if (navigator.clipboard && window.ClipboardItem) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          showToast("📋 Screenshot copied to clipboard and downloaded!");
        } catch (err) {
          console.error("Clipboard copy failed:", err);
          showToast("Screenshot downloaded (couldn't copy to clipboard).");
        }
      } else {
        showToast("Screenshot downloaded (clipboard copy isn't supported in this browser).");
      }
    }, "image/png");
  } catch (err) {
    console.error("Screenshot failed", err);
    showAlert("Screenshot failed — please try again.");
  }
}

function renderRecordingFrame() {
  if (!isRecording) return;

  recordingCtx.clearRect(0, 0, recordingCanvas.width, recordingCanvas.height);

  drawBackdropToCanvas(recordingCtx, backgroundImage, stageWidth, stageHeight);

  // Pen trails (drawn on #penCanvas live) sit between the backdrop and
  // the sprites on the real stage — match that order here, otherwise
  // anything drawn with the Pen blocks would be invisible in recordings
  // despite being visible on screen.
  const penCanvasEl = document.getElementById("penCanvas");
  if (penCanvasEl) {
    recordingCtx.drawImage(penCanvasEl, 0, 0, stageWidth, stageHeight);
  }

  sprites.forEach((sprite) => drawSpriteToCanvas(recordingCtx, sprite));

  // Speech bubble (say_text/say_for_seconds) — also invisible in the
  // recording without this, despite showing live on the real stage.
  drawSpeechBubbleToCanvas(recordingCtx, document.getElementById("stage"));

  // Draw cursor

  recordingCtx.beginPath();

  recordingCtx.arc(cursorX, cursorY, 8, 0, Math.PI * 2);

  recordingCtx.fillStyle = "red";

  recordingCtx.fill();

  // const elapsed = Math.floor((Date.now() - recordingStartTime) / 1000);

  // const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");

  // const seconds = String(elapsed % 60).padStart(2, "0");

  // recordingCtx.fillStyle = "red";
  // recordingCtx.font = "bold 18px Arial";
  // recordingCtx.fillText(`REC ${minutes}:${seconds}`, 15, 30);

  requestAnimationFrame(renderRecordingFrame);
}

async function startRecording() {
    document.getElementById("recordCursor").style.display = "block";
    const useMic =
        await showConfirm(
            "Do you want to record with microphone narration?"
        );

    await recordStage(useMic);

}

function startRecordingTimer() {
  recordingStartTime = Date.now();

  const timer = document.getElementById("recordingTimer");

  timer.classList.add("recording");

  recordingTimerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - recordingStartTime) / 1000);

    const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");

    const seconds = String(elapsed % 60).padStart(2, "0");

    timer.textContent = `🔴 REC ${minutes}:${seconds}`;
  }, 1000);
}

function stopRecordingTimer() {
  clearInterval(recordingTimerInterval);

  const timer = document.getElementById("recordingTimer");

  timer.classList.remove("recording");

  timer.textContent = "🔴 REC 00:00";
}

async function recordStage(useMic) {

    const stage =
    document.getElementById("stage");
  
  stageWidth = stage.offsetWidth;
  stageHeight = stage.offsetHeight;

    const scale = 2;
    

    recordingCanvas =
        document.createElement("canvas");

    recordingCanvas.width =
        stage.offsetWidth * scale;

    recordingCanvas.height =
        stage.offsetHeight * scale;

    recordingCtx =
        recordingCanvas.getContext("2d");

    recordingCtx.scale(scale, scale);

    isRecording = true;
    startRecordingTimer();

    renderRecordingFrame();

    recordingStream =
        recordingCanvas.captureStream(60);

    if (useMic) {

        try {

            const mic =
                await navigator.mediaDevices.getUserMedia({
                    audio: true
                });

            mic.getAudioTracks().forEach(track => {

                recordingStream.addTrack(track);

            });

        } catch (err) {

            showAlert(
                "Microphone permission denied"
            );

        }
    }

    recordedChunks = [];

    // Not every browser supports VP9 — check first and fall back to
    // whatever webm codec IS supported instead of throwing uncaught.
    const preferredType = "video/webm;codecs=vp9";
    const recorderOptions = {
        mimeType: MediaRecorder.isTypeSupported(preferredType) ? preferredType : "video/webm",
        videoBitsPerSecond: 12000000,
    };

    try {
        mediaRecorder = new MediaRecorder(recordingStream, recorderOptions);
    } catch (err) {
        console.error("MediaRecorder init failed:", err);
        isRecording = false;
        stopRecordingTimer();
        document.getElementById("recordCursor").style.display = "none";
        showAlert("Recording isn't supported in this browser.");
        return;
    }

    mediaRecorder.ondataavailable =
        event => {

            if (
                event.data.size > 0
            ) {

                recordedChunks.push(
                    event.data
                );

            }

        };

    mediaRecorder.onstop = () => {

        const blob =
            new Blob(
                recordedChunks,
                {
                    type:
                        "video/webm"
                }
            );

        const url =
            URL.createObjectURL(
                blob
            );

        const a =
            document.createElement("a");

        a.href = url;

        a.download =
            `recording-${Date.now()}.webm`;

        a.click();

    };

    mediaRecorder.start();

    document.getElementById(
        "recordBtn"
    ).style.display = "none";

    document.getElementById(
        "stopRecordBtn"
    ).style.display = "inline-block";
}

function stopRecording() {
  isRecording = false;
  stopRecordingTimer();

  mediaRecorder.stop();
  document.getElementById("recordCursor").style.display = "none";

  document.getElementById("recordBtn").style.display = "inline-block";

  document.getElementById("stopRecordBtn").style.display = "none";
}

window.addEventListener("click", (e) => {
  const spriteModal = document.getElementById("spriteModal");

  const backgroundModal = document.getElementById("backgroundModal");

  const costumesModal = document.getElementById("costumesModal");

  const soundsModal = document.getElementById("soundsModal");

  if (e.target === spriteModal) {
    spriteModal.style.display = "none";
    window.spriteModalMode = "new";
  }

  if (e.target === backgroundModal) {
    backgroundModal.style.display = "none";
  }

  if (e.target === costumesModal) {
    costumesModal.style.display = "none";
  }

  if (e.target === soundsModal) {
    soundsModal.style.display = "none";
  }
});

async function initLab(labType) {
  try {
    // Read-only "open someone else's published project to actually run
    // it" mode (?viewProjectId=, set by the gallery/admin "Open in
    // Simulator" link) — same restore logic below, but window.
    // currentProjectId deliberately never gets set, which is what
    // actually disables save/submit/publish (saveProject() already bails
    // out when it's falsy), not just the hidden buttons.
    // Own project: OfflineSync.initProject reopens the copy kept on this
    // device when there's no internet (public/labs/js/offlineSync.js).
    const initBody = { labType, labId: LESSON_LAB_ID || undefined, projectId: PROJECT_ID_FROM_URL || undefined };
    const data = VIEW_PROJECT_ID
      ? await (await fetch(`/labs/project/view/${VIEW_PROJECT_ID}`)).json()
      : window.OfflineSync
        ? await window.OfflineSync.initProject(initBody)
        : await (await fetch("/labs/project/init", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(initBody) })).json();

    if (!data.success) {
      console.error("Init failed", data);
      return;
    }
    if (data.offline) showToast("📡 Offline — opened the copy saved on this device. Your work will sync when you're back online.");

    if (!VIEW_PROJECT_ID) {
      window.currentProjectId = data.project.id;
      window.LabProjectBar?.setProject(data.project.id, data.project.project_name);
      // Only meaningful for a lesson-attached task (LESSON_LAB_ID set) —
      // how many times it's already been AI-graded, for the resubmit
      // confirm message and the MAX_LAB_SUBMISSIONS cap below.
      window.labSubmissionCount = data.submissionCount || 0;
      window.currentProjectStatus = data.project.status;
      window.currentProjectPublished = data.project.is_published;
      updatePublishButtonState();
    }

    const project = data.project.project_data || {};

    if (project.sprites && project.sprites.length) {
      // Real per-sprite save — restore every sprite exactly as saved.
      // The first one reuses the existing #sprite DOM element already
      // on the page; any additional ones are created the same way
      // "Add Sprite" already creates them.
      const stage = document.getElementById("stage");
      window.sprites = [];

      project.sprites.forEach((saved, index) => {
        const el = index === 0 ? document.getElementById("sprite") : document.createElement("img");

        if (index > 0) {
          el.classList.add("sprite");
          stage.appendChild(el);
        }

        // Must be set before .src (see createSprite's crossOrigin comment).
        el.crossOrigin = "anonymous";

        // saved.image is the DB-driven asset URL (Cloudinary or local) —
        // only missing on projects saved before Lab Assets existed, where
        // the old name-implies-local-path reconstruction still applies.
        el.src = saved.image || `/labs/images/sprites/${saved.name}.png`;
        el.style.position = "absolute";
        el.style.left = saved.x + "px";
        el.style.top = saved.y + "px";
        el.style.width = (saved.width || 120) + "px";
        el.style.height = (saved.height || 120) + "px";
        el.style.transform = `rotate(${saved.rotation || 0}deg)`;
        el.style.display = saved.visible === false ? "none" : "block";

        const spriteData = { ...saved, element: el };

        // Legacy projects saved before costumes/drag-mode existed —
        // synthesize the one-costume list from the sprite's own image
        // instead of leaving switch/next-costume with nothing to work on.
        if (!spriteData.costumes || !spriteData.costumes.length) {
          spriteData.costumes = [{ name: spriteData.name, src: spriteData.image }];
          spriteData.costumeIndex = 0;
        }
        if (spriteData.draggable === undefined) spriteData.draggable = true;
        if (!spriteData.sounds) spriteData.sounds = [];

        makeSpriteDraggable(spriteData);
        el.addEventListener("click", () => selectSpriteById(spriteData.id));

        window.sprites.push(spriteData);
      });

      renderSpriteList();

      if (project.backdrop) {
        setBackground(project.backdrop);
      }

      selectSpriteById(window.sprites[0].id);
    } else if (project.workspace) {
      // Legacy project, saved before per-sprite scripting existed —
      // treat the one saved script as the default sprite's own script.
      const mainSprite = window.sprites.find((s) => s.id === "mainSprite");
      if (mainSprite) {
        mainSprite.workspaceXml = project.workspace;
      }

      const xml = Blockly.utils.xml.textToDom(project.workspace);
      Blockly.Xml.domToWorkspace(xml, workspace);
    }

    compileEvents();
  } catch (err) {
    console.error("initLab error:", err);
  }
}

// Returns { saved: boolean } — saved is only true when the project data
// actually reached the server. A queued-offline save (data.queued, see
// offlineSync.js) returns `success: true` even though nothing was
// persisted server-side yet, and a thrown error here previously just
// logged to console — both cases used to let the Submit flow sail
// straight through and grade whatever stale/empty project_data was
// already on the server, scoring real, just-written work as 0.
async function saveProject(manual = false) {
  if (!window.currentProjectId || !workspace) return { saved: false };

  try {
    // Save whatever's currently in the visible workspace back onto the
    // sprite it belongs to before persisting — it's only ever synced to
    // the sprite object on selection-switch or here, not continuously.
    if (window.currentSprite) {
      window.currentSprite.workspaceXml = Blockly.Xml.domToText(Blockly.Xml.workspaceToDom(workspace));
    }

    const xml = Blockly.Xml.domToText(Blockly.Xml.workspaceToDom(workspace));

    const generatedCode =
      javascript.javascriptGenerator.workspaceToCode(workspace);

    const payload = {
      projectId: window.currentProjectId,

      projectData: {
        workspace: xml, // back-compat field only, sprites[] is authoritative
        generatedCode,
        backdrop: window.currentBackdropUrl || null,
        sprites: window.sprites.map((sprite) => ({
          id: sprite.id,
          name: sprite.name,
          image: sprite.image || null,
          x: sprite.x,
          y: sprite.y,
          width: sprite.width,
          height: sprite.height,
          rotation: sprite.rotation,
          visible: sprite.visible,
          speed: sprite.speed || 1,
          workspaceXml: sprite.workspaceXml || "",
          spawnX: sprite.spawnX ?? sprite.x,
          spawnY: sprite.spawnY ?? sprite.y,
          spawnWidth: sprite.spawnWidth ?? sprite.width,
          spawnHeight: sprite.spawnHeight ?? sprite.height,
          spawnRotation: sprite.spawnRotation ?? 0,
          costumes: sprite.costumes || [{ name: sprite.name, src: sprite.image }],
          costumeIndex: sprite.costumeIndex || 0,
          draggable: sprite.draggable !== false,
          sounds: sprite.sounds || [],
        })),
      },
    };

    // OfflineSync (public/labs/js/offlineSync.js) queues this in
    // localStorage and replays it once connectivity is back, instead of
    // just failing, if the fetch can't reach the server at all — falls
    // back to a plain fetch if that script somehow didn't load.
    const data = window.OfflineSync
      ? await window.OfflineSync.saveOrQueue("/labs/project/save", payload, `blockly:${window.currentProjectId}`)
      : await (await fetch("/labs/project/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })).json();

    console.log("Saved:", data);
    if (manual) {
      if (data.queued) showToast("📡 Offline — saved locally, will sync when back online", "info");
      else showToast("💾 Project saved!", "success");
    }
    return { saved: !data.queued };
  } catch (err) {
    console.error("Save Error:", err);
    if (manual) showToast("Couldn't save — try again.", "error");
    return { saved: false };
  }
}

// Runs every sprite's own "when run clicked" script independently and
// concurrently — each one gets its own temporary, never-rendered
// workspace built from its saved blocks, so a sprite that isn't
// currently open in the editor still runs correctly. The sprite
// currently open uses the live visible workspace directly, to include
// unsaved edits.
async function runCode() {
  const consoleBox = document.getElementById("console");

  if (consoleBox) {
    consoleBox.innerHTML = "";
  }

  if (window.currentSprite) {
    window.currentSprite.workspaceXml = Blockly.Xml.domToText(Blockly.Xml.workspaceToDom(workspace));
  }

  // Event handlers (When Key Pressed, When Sprite Clicked, ...) are
  // normally kept in sync by the workspace's change listener, but that's
  // a side effect of editing — it's not guaranteed to have fired with
  // the final state before Run is clicked (e.g. right after switching
  // sprites, or a block change that didn't register as a content event).
  // Run should always test the workspace exactly as it stands now.
  await compileEvents();

  isRunning = true;
  stopRequested = false;

  document.getElementById("runStatus").textContent = "Running...";
  document.getElementById("stopBtn").style.display = "inline-block";

  try {
    const runs = [];

    for (const sprite of window.sprites) {
      if (!sprite.workspaceXml) continue;

      const tempWorkspace = new Blockly.Workspace();
      const xml = Blockly.utils.xml.textToDom(sprite.workspaceXml);
      Blockly.Xml.domToWorkspace(xml, tempWorkspace);

      const generator = javascript.javascriptGenerator;
      generator.init(tempWorkspace);

      const runBlock = tempWorkspace
        .getTopBlocks(true)
        .find((block) => block.type === "when_run_clicked");

      if (runBlock) {
        let code = generator.blockToCode(runBlock);
        if (Array.isArray(code)) code = code[0];
        code = generator.finish(code);

        console.log("Sprite:", sprite.name, code);

        runs.push(runGeneratedCode(sprite, code));
      }

      tempWorkspace.dispose();
    }

    if (!runs.length) {
      showAlert("Add a When Run Clicked block to at least one sprite");
    }

    await Promise.all(runs);
  } catch (err) {
    console.error(err);
    logMessage("Error: " + err.message);
  } finally {
    isRunning = false;
    document.getElementById("runStatus").textContent = "Ready";
    document.getElementById("stopBtn").style.display = "none";
    if (workspace) workspace.highlightBlock(null);
  }
}

async function runGeneratedCode(sprite, code) {
  const fn = new Function(
    "sprite",
    `
    return (async () => {
      window.currentRuntimeSprite = sprite;
      ${code}
    })();
    `,
  );

  try {
    await fn(sprite);
  } finally {
    window.currentRuntimeSprite = null;
  }
}

// Re-registers every sprite's own event blocks (when_key_pressed,
// when_sprite_clicked, when_message_received, when_touching_edge) —
// each sprite's blocks are scanned independently (using its own saved
// XML, or the live workspace for whichever sprite is currently open),
// with currentRuntimeSprite set to the owning sprite while its
// event-setup code runs, so the handlers it registers stay bound to it.
//
// async + a plain for-of (not .forEach, which never awaits its callback)
// — generator.STATEMENT_PREFIX is set globally (blocklyLab.js init) to
// prepend `await highlightBlock(id);` before every block's generated
// code, including the top-level when_key_pressed/when_sprite_clicked
// block itself here (not just blocks inside its DO stack). That makes
// `eventCode` start with a bare top-level `await`, which a plain
// `new Function(eventCode)()` can't parse at all ("await is only valid
// in async functions") — it must run inside an async wrapper, and that
// wrapper must be awaited before currentRuntimeSprite is cleared so
// registerKeyEvent/registerSpriteClick (called after that leading
// await resolves) still see the right owning sprite.
async function compileEvents() {
  clearEvents();

  const generator = javascript.javascriptGenerator;

  for (const sprite of window.sprites) {
    const isOpenInEditor = window.currentSprite && window.currentSprite.id === sprite.id;

    let sourceWorkspace = null;
    let tempWorkspace = null;

    if (isOpenInEditor) {
      sourceWorkspace = workspace;
    } else if (sprite.workspaceXml) {
      tempWorkspace = new Blockly.Workspace();
      const xml = Blockly.utils.xml.textToDom(sprite.workspaceXml);
      Blockly.Xml.domToWorkspace(xml, tempWorkspace);
      sourceWorkspace = tempWorkspace;
    }

    if (!sourceWorkspace) continue;

    generator.init(sourceWorkspace);

    let eventCode = "";
    for (const block of sourceWorkspace.getTopBlocks(true)) {
      if (
        block.type === "when_key_pressed" ||
        block.type === "when_sprite_clicked" ||
        block.type === "when_message_received" ||
        block.type === "when_touching_edge" ||
        block.type === "when_backdrop_switches" ||
        block.type === "when_timer_greater_than" ||
        block.type === "when_video_motion_greater_than"
      ) {
        let code = generator.blockToCode(block);
        if (Array.isArray(code)) code = code[0];
        eventCode += code + "\n";
      }
    }

    if (eventCode) {
      window.currentRuntimeSprite = sprite;
      try {
        const fn = new Function(`return (async () => {\n${eventCode}\n})();`);
        await fn();
      } catch (err) {
        console.error("compileEvents: failed to register events for sprite", sprite.name, err);
      }
      window.currentRuntimeSprite = null;
    }

    if (tempWorkspace) tempWorkspace.dispose();
  }
}

function clearEvents() {
  window.keyEvents = {};
  window.broadcastListeners = {};
  window.backdropSwitchListeners = {};
  window.timerWatches = [];
  window.videoMotionWatches = [];
}

window.changeBackground = function (color) {
  const stage = document.getElementById("stage");

  if (stage) {
    stage.style.background = color;
  }
};

window.addEventListener("click", (e) => {
  if (e.target === spriteModal) {
    spriteModal.classList.remove("show");
  }

  if (e.target === backgroundModal) {
    backgroundModal.classList.remove("show");
  }
});


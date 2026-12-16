// public/labs/js/arduino3dBuilder.js — "My Model" builder for the Arduino
// Lab's 3D View (mounted by arduino3d.js).
//
// Students drop basic shapes on a workplane, move / size / rotate / colour
// them, and LINK any shape to a component in their circuit:
//   servo / stepper  -> the shape rotates with it (around a chosen hinge)
//   LED / RGB / NeoPixel / relay -> the shape lights up
//   buzzer           -> the shape pulses
//   HC-SR04 / PIR    -> the shape IS the sensor, or is the object the
//                       sensor detects (drag it in Test mode)
// Like every other 3D scene, nothing here simulates: it reads the live
// state the simulator writes onto each part and feeds sensor inputs the
// same way the circuit toolbar's slider/toggle does.
//
// The model is plain JSON saved inside the circuit snapshot (see
// ArduinoLabBridge.getModel/setModel in arduinoLab.js), so it autosaves,
// reloads, submits and undoes with the rest of the project.
//
// Units: 1 scene unit = 1 cm. Model shape:
//   { version: 1, shapes: [{ id, type, color, pos:[x,y,z], size:[w,h,d],
//     rot:[x,y,z] (deg), pivot, link: { comp, mode, axis, reverse } | null }] }

const SHAPES = {
  box: { name: "Box", icon: "◼" },
  cylinder: { name: "Cylinder", icon: "⬤" },
  sphere: { name: "Sphere", icon: "●" },
  cone: { name: "Cone", icon: "▲" },
  pyramid: { name: "Pyramid", icon: "◭" },
  wedge: { name: "Wedge", icon: "◣" },
  ring: { name: "Ring", icon: "◯" },
};
const DEFAULT_COLORS = ["#e03131", "#1c7ed6", "#2f9e44", "#f59f00", "#7048e8", "#0ca678", "#e8590c"];
const PIVOTS = {
  center: { label: "Centre", v: [0, 0, 0] },
  back: { label: "Back edge", v: [0, 0, -0.5] },
  front: { label: "Front edge", v: [0, 0, 0.5] },
  left: { label: "Left edge", v: [-0.5, 0, 0] },
  right: { label: "Right edge", v: [0.5, 0, 0] },
  bottom: { label: "Bottom", v: [0, -0.5, 0] },
  top: { label: "Top", v: [0, 0.5, 0] },
  "back-bottom": { label: "Back-bottom edge (lids, doors)", v: [0, -0.5, -0.5] },
};
// What a part can do to/with a shape. sensor/target only for sensors.
const MODES_BY_TAG = {
  "wokwi-servo": ["servo"],
  "wokwi-stepper-motor": ["stepper"],
  "wokwi-biaxial-stepper": ["stepper"],
  "wokwi-led": ["light"],
  "wokwi-rgb-led": ["light"],
  "wokwi-neopixel": ["light"],
  "wokwi-buzzer": ["buzzer"],
  "wokwi-ks2e-m-dc5": ["relay"],
  "wokwi-hc-sr04": ["target", "sensor"],
  "wokwi-pir-motion-sensor": ["target", "sensor"],
};
const MODE_LABELS = {
  servo: "rotates with the servo",
  stepper: "rotates with the stepper",
  light: "lights up with it",
  buzzer: "pulses while it beeps",
  relay: "lights up when energized",
  target: "is the object it detects (drag in Test)",
  sensor: "is the sensor itself",
};
const LED_COLORS = { red: 0xff2020, green: 0x20ff50, blue: 0x2080ff, yellow: 0xffe020, orange: 0xff8a20, white: 0xffffff, purple: 0xb040ff };
const PIR_RANGE_CM = 100;

let uid = 0;
const newId = () => "s" + Date.now().toString(36) + (uid++).toString(36);
const deg = (d) => (d * Math.PI) / 180;
const round1 = (v) => Math.round(v * 10) / 10;

// A ready-made example built from ordinary shapes — students can open it,
// see how a hinge + links work, and change anything.
function smartBinExample(comps) {
  const first = (tag) => (comps.find((c) => c.tag === tag) || {}).id || null;
  const servo = first("wokwi-servo");
  const sensor = first("wokwi-hc-sr04") || first("wokwi-pir-motion-sensor");
  const led = first("wokwi-led");
  return {
    version: 1,
    shapes: [
      { id: newId(), type: "box", color: "#2f9e6e", pos: [0, 15, 0], size: [20, 30, 20], rot: [0, 0, 0], pivot: "center", link: null },
      { id: newId(), type: "box", color: "#237a55", pos: [0, 31, 0], size: [21, 2, 21], rot: [0, 0, 0], pivot: "back-bottom",
        link: servo ? { comp: servo, mode: "servo", axis: "x", reverse: true } : null },
      { id: newId(), type: "box", color: "#1b5fa8", pos: [0, 26, 10.5], size: [8, 3, 1], rot: [0, 0, 0], pivot: "center",
        link: sensor ? { comp: sensor, mode: "sensor", axis: "y", reverse: false } : null },
      { id: newId(), type: "sphere", color: "#550000", pos: [7, 26, 10.6], size: [1.6, 1.6, 1.6], rot: [0, 0, 0], pivot: "center",
        link: led ? { comp: led, mode: "light", axis: "y", reverse: false } : null },
      { id: newId(), type: "box", color: "#e0ac69", pos: [0, 26, 45], size: [8, 10, 3], rot: [0, 0, 0], pivot: "center",
        link: sensor ? { comp: sensor, mode: "target", axis: "y", reverse: false } : null },
    ],
  };
}

export function mountBuilder(ctx) {
  const { THREE, scene, camera, canvas, panel, statusEl, hudEl, bridge, labelComponents, requestRender, orbit, zoom } = ctx;
  const components = () => bridge.getComponents();
  const getComp = (id) => (id ? components().find((c) => c.id === id) : null);

  let model = bridge.getModel() || { version: 1, shapes: [] };
  let selectedId = null;
  let mode = "edit"; // "edit" | "test"
  const testOffsets = new Map(); // shapeId -> [dx,dy,dz] while dragging targets in Test mode
  const nodes = new Map(); // shapeId -> { group, mesh, mat, pivotVec, anim }
  const feedState = new Map(); // shapeId -> { lastFed, toolbarOwned }

  // ---- workplane ----
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshStandardMaterial({ color: 0xeaf4fb, roughness: 1 }));
  plane.rotation.x = -Math.PI / 2; plane.receiveShadow = true;
  scene.add(plane);
  const grid = new THREE.GridHelper(100, 20, 0x74b0d8, 0xb9d9ee);
  grid.position.y = 0.02; scene.add(grid);
  const fine = new THREE.GridHelper(100, 100, 0xd6e9f5, 0xd6e9f5);
  fine.position.y = 0.01; scene.add(fine);
  const selBox = new THREE.BoxHelper(undefined, 0xff9f1c);
  selBox.visible = false; scene.add(selBox);

  // ---- geometry (unit-sized, scaled per shape) ----
  const geos = {
    box: new THREE.BoxGeometry(1, 1, 1),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 32),
    sphere: new THREE.SphereGeometry(0.5, 32, 20),
    cone: new THREE.ConeGeometry(0.5, 1, 32),
    pyramid: (() => { const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4); g.rotateY(Math.PI / 4); return g; })(),
    wedge: (() => {
      const s = new THREE.Shape(); s.moveTo(-0.5, -0.5); s.lineTo(0.5, -0.5); s.lineTo(-0.5, 0.5); s.lineTo(-0.5, -0.5);
      const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); return g;
    })(),
    ring: (() => { const g = new THREE.TorusGeometry(0.4, 0.1, 16, 40); g.rotateX(Math.PI / 2); g.scale(1, 5, 1); return g; })(),
  };

  function buildNode(s) {
    const mat = new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.55 });
    const mesh = new THREE.Mesh(geos[s.type] || geos.box, mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData.shapeId = s.id;
    const group = new THREE.Group();
    group.add(mesh);
    scene.add(group);
    const node = { group, mesh, mat };
    nodes.set(s.id, node);
    applyShape(s);
    return node;
  }

  // Places a shape: the group sits AT the hinge point (so animated rotation
  // swings around it) and the mesh is offset back so the shape's resting
  // position is the same whichever hinge is chosen.
  function applyShape(s, animQuat, extraScale) {
    const node = nodes.get(s.id);
    if (!node) return;
    const size = new THREE.Vector3(...s.size);
    const pv = new THREE.Vector3(...(PIVOTS[s.pivot] || PIVOTS.center).v).multiply(size);
    const base = new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(s.rot[0]), deg(s.rot[1]), deg(s.rot[2])));
    const off = testOffsets.get(s.id) || [0, 0, 0];
    const center = new THREE.Vector3(s.pos[0] + off[0], s.pos[1] + off[1], s.pos[2] + off[2]);
    node.group.position.copy(center).add(pv.clone().applyQuaternion(base));
    node.group.quaternion.copy(base);
    if (animQuat) node.group.quaternion.multiply(animQuat);
    node.mesh.position.copy(pv).multiplyScalar(-1);
    node.mesh.scale.copy(size).multiplyScalar(extraScale || 1);
  }

  function rebuildAll() {
    for (const n of nodes.values()) { scene.remove(n.group); n.mat.dispose(); }
    nodes.clear();
    for (const s of model.shapes) buildNode(s);
    if (selectedId && !model.shapes.find((s) => s.id === selectedId)) selectedId = null;
    updateSelection();
    renderPanel();
    requestRender();
  }

  const shapeById = (id) => model.shapes.find((s) => s.id === id);

  function commit(withHistory) {
    bridge.setModel(model, withHistory);
    requestRender();
  }

  function updateSelection() {
    const n = selectedId && nodes.get(selectedId);
    selBox.visible = !!n && mode === "edit";
    if (n) selBox.setFromObject(n.mesh);
  }

  // ---- adding shapes ----
  function addShape(type) {
    const n = model.shapes.length;
    // Drop it where the camera is looking (on the workplane), nudged
    // sideways if that spot is already taken.
    const t = ctx.getTarget();
    let x = Math.round(t.x), z = Math.round(t.z);
    while (model.shapes.some((o) => Math.abs(o.pos[0] - x) < 8 && Math.abs(o.pos[2] - z) < 8)) x += 12;
    const s = {
      id: newId(), type, color: DEFAULT_COLORS[n % DEFAULT_COLORS.length],
      pos: [x, 5, z],
      size: [10, 10, 10], rot: [0, 0, 0], pivot: "center", link: null,
    };
    if (type === "ring") s.size = [10, 2, 10];
    s.pos[1] = s.size[1] / 2;
    bridge.setModel(model, true); // undo point BEFORE the add
    model.shapes.push(s);
    buildNode(s);
    selectedId = s.id;
    commit(false);
    updateSelection();
    renderPanel();
  }

  // ---- live behaviour (every frame) ----
  function boxGapCm(a, b) {
    const A = new THREE.Box3().setFromObject(a), B = new THREE.Box3().setFromObject(b);
    const dx = Math.max(0, A.min.x - B.max.x, B.min.x - A.max.x);
    const dy = Math.max(0, A.min.y - B.max.y, B.min.y - A.max.y);
    const dz = Math.max(0, A.min.z - B.max.z, B.min.z - A.max.z);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function lightColor(comp) {
    if (comp.tag === "wokwi-led") return comp.el.value ? (LED_COLORS[comp.el.color] || LED_COLORS.red) : 0;
    if (comp.tag === "wokwi-rgb-led") return (comp.el.ledRed ? 0xff0000 : 0) | (comp.el.ledGreen ? 0x00ff00 : 0) | (comp.el.ledBlue ? 0x0000ff : 0);
    if (comp.tag === "wokwi-neopixel") {
      const n = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) <= 1 ? (Number(v) || 0) * 255 : Number(v))));
      return (n(comp.el.r) << 16) | (n(comp.el.g) << 8) | n(comp.el.b);
    }
    if (comp.tag === "wokwi-ks2e-m-dc5") return comp.el.classList.contains("relay-energized-1") || comp.el.classList.contains("relay-energized-2") ? 0xff3030 : 0;
    return 0;
  }

  let lastKey = "";
  const hud = [];
  function tick() {
    let animating = false;
    let key = "";
    hud.length = 0;
    for (const s of model.shapes) {
      const node = nodes.get(s.id);
      if (!node) continue;
      const link = s.link;
      const comp = link && getComp(link.comp);
      let animQuat = null, extraScale = 1, glow = 0;
      if (comp) {
        if (link.mode === "servo" || link.mode === "stepper") {
          const a = (Number(comp.el.angle) || 0) * (link.reverse ? -1 : 1);
          const target = a;
          node.anim = node.anim === undefined ? target : node.anim + (target - node.anim) * 0.3;
          if (Math.abs(target - node.anim) < 0.05) node.anim = target; else animating = true;
          const axis = new THREE.Vector3(link.axis === "x" ? 1 : 0, link.axis === "y" ? 1 : 0, link.axis === "z" ? 1 : 0);
          animQuat = new THREE.Quaternion().setFromAxisAngle(axis, deg(node.anim));
          key += s.id + ":" + round1(node.anim) + ";";
        } else if (link.mode === "light" || link.mode === "relay") {
          glow = lightColor(comp);
          key += s.id + ":" + glow + ";";
        } else if (link.mode === "buzzer") {
          if (comp.el.hasSignal) { extraScale = 1 + 0.06 * Math.sin(performance.now() / 40); animating = true; }
        } else if (link.mode === "target") {
          feedTarget(s, comp);
        }
      }
      applyShape(s, animQuat, extraScale);
      if (glow) { node.mat.emissive.setHex(glow); node.mat.color.setHex(glow); }
      else { node.mat.emissive.setHex(0); node.mat.color.set(s.color); }
    }
    if (key !== lastKey) { lastKey = key; requestRender(); }
    if (selBox.visible) { const n = nodes.get(selectedId); if (n) selBox.setFromObject(n.mesh); }
    renderHud();
    return animating;
  }

  function feedTarget(s, comp) {
    const sensorShape = model.shapes.find((x) => x.link && x.link.comp === comp.id && x.link.mode === "sensor");
    const fs = feedState.get(s.id) || {};
    feedState.set(s.id, fs);
    if (!sensorShape) { hud.push((labelComponents().get(comp.id) || "Sensor") + ": mark a shape as the sensor"); return; }
    const a = nodes.get(s.id), b = nodes.get(sensorShape.id);
    if (!a || !b) return;
    // Toolbar changed the value since we last fed it: leave it (the
    // student is using the slider/toggle) until they drag the object again.
    if (fs.lastFed !== undefined) {
      const changed = comp.tag === "wokwi-hc-sr04" ? comp.sensorValue !== fs.lastFed : !!comp.sensorTriggered !== fs.lastFed;
      if (changed && !fs.dragging) fs.toolbarOwned = true;
    }
    const cm = boxGapCm(a.mesh, b.mesh);
    const name = labelComponents().get(comp.id) || "Sensor";
    if (fs.toolbarOwned) {
      hud.push(name + ": set from the circuit toolbar (drag the object to take over)");
      fs.lastFed = comp.tag === "wokwi-hc-sr04" ? comp.sensorValue : !!comp.sensorTriggered;
      return;
    }
    if (comp.tag === "wokwi-hc-sr04") {
      const v = Math.round(Math.max(2, Math.min(400, cm)));
      if (comp.sensorValue !== v) { comp.sensorValue = v; comp.el.dispatchEvent(new CustomEvent("sensor-value-change")); ctx.toolbarDirty(); }
      fs.lastFed = v;
      hud.push(name + ": " + (cm >= 400 ? "out of range" : v + " cm"));
    } else {
      const t = cm <= PIR_RANGE_CM;
      if (!!comp.sensorTriggered !== t) { comp.sensorTriggered = t; comp.el.dispatchEvent(new CustomEvent("sensor-value-change")); ctx.toolbarDirty(); }
      fs.lastFed = t;
      hud.push(name + ": " + (t ? "motion detected" : "idle") + " (" + Math.round(cm) + " cm)");
    }
  }

  function renderHud() {
    const running = document.getElementById("stopBtn") && !document.getElementById("stopBtn").disabled;
    const txt = hud.join("  ·  ") + (running ? "" : (hud.length ? "  —  " : "") + "press ▶ Run to make it react");
    if (hudEl.textContent !== txt) hudEl.textContent = txt;
  }

  // ---- pointer: select / move (Edit), drag targets (Test), else orbit ----
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();
  let drag = null; // { shape, startPoint, startPos, recorded }
  let pointerMode = null, lastX = 0, lastY = 0, downX = 0, downY = 0;
  const pointers = new Map();
  let pinchDist = 0;

  function toNdc(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  }
  function pickShape(e) {
    toNdc(e);
    const meshes = [...nodes.values()].map((n) => n.mesh);
    const h = ray.intersectObjects(meshes, false)[0];
    return h ? shapeById(h.object.userData.shapeId) : null;
  }
  function planePoint(e) { toNdc(e); return ray.ray.intersectPlane(dragPlane, hit) ? hit.clone() : null; }

  const down = (e) => {
    pointers.set(e.pointerId, e);
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      pointerMode = "pinch"; drag = null; return;
    }
    downX = lastX = e.clientX; downY = lastY = e.clientY;
    const s = pickShape(e);
    const movable = s && (mode === "edit" || (s.link && s.link.mode === "target"));
    if (movable) {
      const off = testOffsets.get(s.id) || [0, 0, 0];
      dragPlane.constant = -(s.pos[1] + off[1]);
      drag = { shape: s, startPoint: planePoint(e), startPos: mode === "edit" ? s.pos.slice() : off.slice(), recorded: false };
      pointerMode = "drag";
      if (mode === "edit" && selectedId !== s.id) { selectedId = s.id; updateSelection(); renderPanel(); requestRender(); }
      const fs = feedState.get(s.id); if (fs) { fs.toolbarOwned = false; fs.dragging = true; }
      canvas.style.cursor = "grabbing";
    } else {
      pointerMode = "orbit";
    }
  };
  const move = (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, e);
    if (pointerMode === "pinch" && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinchDist) zoom(pinchDist / d);
      pinchDist = d; return;
    }
    if (pointerMode === "drag" && drag && drag.startPoint) {
      const p = planePoint(e);
      if (!p) return;
      const snap = ctx.snap() ? 1 : 0.1;
      const dx = Math.round((p.x - drag.startPoint.x) / snap) * snap;
      const dz = Math.round((p.z - drag.startPoint.z) / snap) * snap;
      if (mode === "edit") {
        if (!drag.recorded && (dx || dz)) { bridge.setModel(model, true); drag.recorded = true; }
        drag.shape.pos[0] = round1(drag.startPos[0] + dx);
        drag.shape.pos[2] = round1(drag.startPos[2] + dz);
        renderPanelValues();
      } else {
        testOffsets.set(drag.shape.id, [drag.startPos[0] + dx, drag.startPos[1], drag.startPos[2] + dz]);
      }
      requestRender();
    } else if (pointerMode === "orbit") {
      orbit(e.clientX - lastX, e.clientY - lastY);
    } else if (!pointerMode) {
      const s = pickShape(e);
      canvas.style.cursor = s && (mode === "edit" || (s.link && s.link.mode === "target")) ? "grab" : "default";
    }
    lastX = e.clientX; lastY = e.clientY;
  };
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size) return;
    // A click on empty space (no drag) in Edit mode deselects.
    if (pointerMode === "orbit" && mode === "edit" && Math.hypot(e.clientX - downX, e.clientY - downY) < 4 && selectedId) {
      selectedId = null; updateSelection(); renderPanel(); requestRender();
    }
    if (drag) {
      const fs = feedState.get(drag.shape.id); if (fs) fs.dragging = false;
      if (mode === "edit" && drag.recorded) commit(false);
    }
    drag = null; pointerMode = null; canvas.style.cursor = "default";
  };
  const wheel = (e) => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.1 : 0.9); };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", wheel, { passive: false });

  // ---- panel UI ----
  function compOptions(selected) {
    const labels = labelComponents();
    const opts = ['<option value="">— not linked —</option>'];
    for (const c of components()) {
      if (!MODES_BY_TAG[c.tag]) continue;
      opts.push(`<option value="${c.id}"${c.id === selected ? " selected" : ""}>${labels.get(c.id) || c.tag}</option>`);
    }
    return opts.join("");
  }
  const esc = (v) => String(v).replace(/"/g, "&quot;");
  const numInput = (field, i, v, step) => `<input type="number" step="${step || 1}" data-f="${field}" data-i="${i}" value="${esc(v)}">`;

  function renderPanel() {
    const s = shapeById(selectedId);
    const shapeBtns = Object.entries(SHAPES).map(([t, d]) => `<button type="button" class="v3d-btn" data-add="${t}" title="Add ${d.name}">${d.icon} ${d.name}</button>`).join("");
    let html = `
      <div class="v3b-row v3b-tools">
        <span class="v3b-modes">
          <button type="button" class="v3d-btn ${mode === "edit" ? "v3b-on" : ""}" data-mode="edit" title="Place, move and link shapes">✏️ Edit</button>
          <button type="button" class="v3d-btn ${mode === "test" ? "v3b-on" : ""}" data-mode="test" title="Drag the objects your sensors detect, like the real thing">▶ Test</button>
        </span>
        <label class="v3b-snap"><input type="checkbox" data-snap ${ctx.snap() ? "checked" : ""}> Snap 1 cm</label>
        <button type="button" class="v3d-btn" data-example title="Replace the model with a smart-bin example built from shapes">Example: bin</button>
        <button type="button" class="v3d-btn" data-clear title="Remove every shape">Clear</button>
      </div>`;
    if (mode === "edit") html += `<div class="v3b-row v3b-shapes">${shapeBtns}</div>`;
    if (mode === "edit" && s) {
      const link = s.link || {};
      const comp = getComp(link.comp);
      const modes = comp ? MODES_BY_TAG[comp.tag] || [] : [];
      html += `
      <div class="v3b-props">
        <div class="v3b-row"><strong>${SHAPES[s.type].name}</strong>
          <input type="color" data-color value="${esc(s.color)}" title="Colour">
          <span class="v3b-spacer"></span>
          <button type="button" class="v3d-btn" data-dup>Duplicate</button>
          <button type="button" class="v3d-btn v3b-danger" data-del>Delete</button></div>
        <div class="v3b-grid">
          <span>Position (cm)</span>${numInput("pos", 0, s.pos[0], 0.5)}${numInput("pos", 1, s.pos[1], 0.5)}${numInput("pos", 2, s.pos[2], 0.5)}
          <span>Size (cm)</span>${numInput("size", 0, s.size[0], 0.5)}${numInput("size", 1, s.size[1], 0.5)}${numInput("size", 2, s.size[2], 0.5)}
          <span>Rotate (°)</span>${numInput("rot", 0, s.rot[0], 5)}${numInput("rot", 1, s.rot[1], 5)}${numInput("rot", 2, s.rot[2], 5)}
          <span></span><em>X</em><em>Y (up)</em><em>Z</em>
        </div>
        <div class="v3b-row"><span>Hinge</span><select data-pivot>${Object.entries(PIVOTS).map(([k, p]) => `<option value="${k}"${k === s.pivot ? " selected" : ""}>${p.label}</option>`).join("")}</select></div>
        <div class="v3b-row"><span>Linked to</span><select data-link-comp>${compOptions(link.comp)}</select>
          ${modes.length > 1 ? `<select data-link-mode>${modes.map((m) => `<option value="${m}"${m === link.mode ? " selected" : ""}>${MODE_LABELS[m]}</option>`).join("")}</select>` : comp ? `<em>${MODE_LABELS[modes[0]] || ""}</em>` : ""}
        </div>
        ${comp && (link.mode === "servo" || link.mode === "stepper") ? `
        <div class="v3b-row"><span>Turns around</span>
          <select data-link-axis>${["x", "y", "z"].map((a) => `<option value="${a}"${a === link.axis ? " selected" : ""}>${a.toUpperCase()} axis</option>`).join("")}</select>
          <label><input type="checkbox" data-link-rev ${link.reverse ? "checked" : ""}> reverse</label></div>` : ""}
      </div>`;
    } else if (mode === "edit") {
      html += `<p class="v3b-tip">${model.shapes.length ? "Click a shape to edit or link it. Drag shapes to move them; drag empty space to look around." : "Add shapes above, then link them to parts of your circuit — or start from “Example: bin”."}</p>`;
    } else {
      html += `<p class="v3b-tip">Test mode: drag the objects your sensors detect. Run your sketch and watch the linked shapes move and light up. Positions reset when you go back to Edit.</p>`;
    }
    panel.innerHTML = html;
    renderStatus();
  }

  // Updates just the number fields during a drag (re-rendering the whole
  // panel on every pointermove would steal focus and be wasteful).
  function renderPanelValues() {
    const s = shapeById(selectedId);
    if (!s) return;
    panel.querySelectorAll("input[data-f]").forEach((inp) => {
      const v = s[inp.dataset.f][Number(inp.dataset.i)];
      if (document.activeElement !== inp) inp.value = v;
    });
  }

  function renderStatus() {
    const problems = [];
    for (const s of model.shapes) {
      if (s.link && s.link.mode === "target" && !model.shapes.some((x) => x.link && x.link.comp === s.link.comp && x.link.mode === "sensor")) {
        problems.push("a shape is linked as what the " + (labelComponents().get(s.link.comp) || "sensor") + " detects, but no shape is marked as that sensor itself");
      }
      if (s.link && !getComp(s.link.comp)) problems.push("a shape is linked to a part that's no longer in your circuit");
    }
    statusEl.className = "v3d-status" + (problems.length ? " v3d-status--warn" : "");
    statusEl.textContent = problems.length ? "Heads up: " + [...new Set(problems)].join("; ") + "." : "";
  }

  panel.addEventListener("click", (e) => {
    const t = e.target.closest("button, input[type=checkbox]");
    if (!t) return;
    if (t.dataset.add) return addShape(t.dataset.add);
    if (t.dataset.mode) {
      mode = t.dataset.mode;
      if (mode === "edit") testOffsets.clear();
      updateSelection(); renderPanel(); requestRender();
      return;
    }
    if (t.hasAttribute("data-snap")) { ctx.setSnap(t.checked); return; }
    if (t.hasAttribute("data-example")) {
      if (model.shapes.length && !confirm("Replace your current 3D model with the smart-bin example?")) return;
      bridge.setModel(model, true);
      model = smartBinExample(components());
      selectedId = null; commit(false); rebuildAll();
      return;
    }
    if (t.hasAttribute("data-clear")) {
      if (!model.shapes.length || !confirm("Remove every shape from your 3D model?")) return;
      bridge.setModel(model, true);
      model = { version: 1, shapes: [] };
      selectedId = null; commit(false); rebuildAll();
      return;
    }
    const s = shapeById(selectedId);
    if (!s) return;
    if (t.hasAttribute("data-dup")) {
      bridge.setModel(model, true);
      const c = JSON.parse(JSON.stringify(s));
      c.id = newId(); c.pos[0] = round1(c.pos[0] + s.size[0] + 2);
      model.shapes.push(c); buildNode(c); selectedId = c.id;
      commit(false); updateSelection(); renderPanel();
    } else if (t.hasAttribute("data-del")) {
      bridge.setModel(model, true);
      model.shapes = model.shapes.filter((x) => x.id !== s.id);
      const n = nodes.get(s.id); if (n) { scene.remove(n.group); n.mat.dispose(); nodes.delete(s.id); }
      selectedId = null; commit(false); updateSelection(); renderPanel();
    } else if (t.hasAttribute("data-link-rev")) {
      bridge.setModel(model, true);
      s.link.reverse = t.checked; commit(false);
    }
  });

  panel.addEventListener("change", (e) => {
    const t = e.target;
    const s = shapeById(selectedId);
    if (!s) return;
    if (t.dataset.f) {
      const v = Number(t.value);
      if (!Number.isFinite(v)) return;
      bridge.setModel(model, true);
      const arr = s[t.dataset.f];
      arr[Number(t.dataset.i)] = t.dataset.f === "size" ? Math.max(0.5, Math.min(200, v)) : Math.max(-500, Math.min(500, v));
      commit(false); updateSelection();
    } else if (t.hasAttribute("data-color")) {
      bridge.setModel(model, true); s.color = t.value; commit(false);
    } else if (t.hasAttribute("data-pivot")) {
      bridge.setModel(model, true); s.pivot = t.value; commit(false);
    } else if (t.hasAttribute("data-link-comp")) {
      bridge.setModel(model, true);
      const comp = getComp(t.value);
      if (!comp) s.link = null;
      else {
        const modes = MODES_BY_TAG[comp.tag] || [];
        const prev = s.link || {};
        s.link = { comp: comp.id, mode: modes.includes(prev.mode) ? prev.mode : modes[0], axis: prev.axis || (s.pivot.includes("back") || s.pivot.includes("front") ? "x" : "y"), reverse: !!prev.reverse };
      }
      feedState.delete(s.id);
      commit(false); renderPanel();
    } else if (t.hasAttribute("data-link-mode")) {
      bridge.setModel(model, true); s.link.mode = t.value; feedState.delete(s.id); commit(false); renderPanel();
    } else if (t.hasAttribute("data-link-axis")) {
      bridge.setModel(model, true); s.link.axis = t.value; commit(false);
    }
  });

  // Live colour preview while the picker is open.
  panel.addEventListener("input", (e) => {
    if (!e.target.hasAttribute("data-color")) return;
    const s = shapeById(selectedId);
    if (s) { s.color = e.target.value; requestRender(); }
  });

  // Undo/redo/project load also restores each sensor's saved reading — forget
  // what we last fed so that isn't mistaken for a toolbar slider change.
  const onRestored = () => { model = bridge.getModel() || { version: 1, shapes: [] }; testOffsets.clear(); feedState.clear(); rebuildAll(); };
  window.addEventListener("arduino3d-model-restored", onRestored);

  rebuildAll();

  return {
    tick,
    // Re-render the link dropdowns when parts are added/removed on the canvas.
    componentsChanged() { if (mode === "edit") renderPanel(); else renderStatus(); },
    camera: { target: [0, 8, 5], radius: 95, theta: 0.6, phi: 0.95 },
    dispose() {
      window.removeEventListener("arduino3d-model-restored", onRestored);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      Object.values(geos).forEach((g) => g.dispose());
    },
  };
}

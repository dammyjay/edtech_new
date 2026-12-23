// public/labs/js/arduino3dBuilder.js — "My Model" builder for the Arduino
// Lab's 3D View (mounted by arduino3d.js). A Tinkercad/Blender-style
// workflow:
//
//   * Shapes on a workplane. Gizmos on the selected shape, each switchable:
//       Move   — arrows along X (red), Y (green), Z (blue)
//       Scale  — boxes on each face, coloured by axis (Shift = proportional)
//       Rotate — rings around X/Y/Z (15° snaps, Shift = 1°)
//     Dragging the shape itself slides it on the workplane.
//   * Solid / Hole per shape, then Group: solids weld together and holes
//     cut away (real CSG, arduino3dCsg.js). Every part keeps its colour and
//     stays editable: double-click a part (or pick it in the list) to change
//     its colour, size, position, rotation or Solid/Hole without ungrouping.
//   * See-through, directional duplicate, multi-select (Shift+click).
//   * Toolbox: save a model (or the selection) to your own library, make it
//     public, insert anyone's public model — fully editable.
//   * Export: model file (.json, re-importable), OBJ+MTL / GLB for Blender,
//     STL for 3D printing (arduino3dExport.js). Import a model file.
//   * LINK any shape to a circuit part (servo/stepper rotate it, LEDs light
//     it, buzzer pulses it, ultrasonic/PIR: it's the sensor or the object
//     detected) — it reacts to the student's running sketch.
//   * Every edit goes through the lab's own undo/redo (the model is part of
//     the circuit snapshot — ArduinoLabBridge.getModel/setModel).
//
// Units: 1 scene unit = 1 cm. Model:
//   { version: 1, shapes: [Shape] }
//   Shape = { id, type, color, pos:[x,y,z], size:[w,h,d], rot:[x,y,z] (deg),
//             pivot, link: {comp, mode, axis, reverse} | null,
//             hole?: bool, seeThrough?: bool,
//             // groups only:
//             children?: [Shape] (positions relative to the group centre),
//             baseSize?: [w,h,d] (size when grouped; scale = size/baseSize) }

import { combine } from "./arduino3dCsg.js";
import { toSTL, toOBJ, toGLB, zip, download } from "./arduino3dExport.js";

const SHAPES = {
  box: { name: "Box", icon: "◼" },
  cylinder: { name: "Cylinder", icon: "⬤" },
  sphere: { name: "Sphere", icon: "●" },
  cone: { name: "Cone", icon: "▲" },
  pyramid: { name: "Pyramid", icon: "◭" },
  wedge: { name: "Wedge", icon: "◣" },
  ring: { name: "Ring", icon: "◯" },
};
const TYPE_NAMES = { ...Object.fromEntries(Object.entries(SHAPES).map(([k, v]) => [k, v.name])), group: "Group" };
const DEFAULT_COLORS = ["#e03131", "#1c7ed6", "#2f9e44", "#f59f00", "#7048e8", "#0ca678", "#e8590c"];
const PIVOTS = {
  center: { label: "Centre", v: [0, 0, 0] },
  "back-bottom": { label: "Back-bottom edge (lids, doors)", v: [0, -0.5, -0.5] },
  back: { label: "Back edge", v: [0, 0, -0.5] },
  front: { label: "Front edge", v: [0, 0, 0.5] },
  left: { label: "Left edge", v: [-0.5, 0, 0] },
  right: { label: "Right edge", v: [0.5, 0, 0] },
  bottom: { label: "Bottom", v: [0, -0.5, 0] },
  top: { label: "Top", v: [0, 0.5, 0] },
};
const MODES_BY_TAG = {
  "wokwi-servo": ["servo"],
  "wokwi-stepper-motor": ["stepper"],
  "wokwi-biaxial-stepper": ["stepper"],
  "wokwi-led": ["light"],
  "wokwi-rgb-led": ["light"],
  "wokwi-neopixel": ["light"],
  "wokwi-buzzer": ["buzzer"],
  "wokwi-ks2e-m-dc5": ["relay"],
  "custom-relay-module": ["relay"],
  "custom-dc-motor": ["wheel", "motor"],
  "wokwi-hc-sr04": ["target", "sensor"],
  "wokwi-pir-motion-sensor": ["target", "sensor"],
};
const MODE_LABELS = {
  servo: "rotates with the servo",
  stepper: "rotates with the stepper",
  light: "lights up with it",
  buzzer: "pulses while it beeps",
  relay: "lights up when energized",
  wheel: "is a wheel it drives (rolls the model)",
  motor: "spins with the motor (no rolling)",
  target: "is the object it detects (drag in Test)",
  sensor: "is the sensor itself",
};
const DIRS = {
  up: { label: "↑ Up", axis: 1, sign: 1 },
  down: { label: "↓ Down", axis: 1, sign: -1 },
  left: { label: "← Left", axis: 0, sign: -1 },
  right: { label: "→ Right", axis: 0, sign: 1 },
  back: { label: "↗ Back", axis: 2, sign: -1 },
  front: { label: "↙ Front", axis: 2, sign: 1 },
};
// Axis colours used everywhere (gizmos and the X/Y/Z number boxes).
const AXIS = ["x", "y", "z"];
const AXIS_COLOR = { x: 0xe03131, y: 0x2f9e44, z: 0x1c7ed6 };
const LED_COLORS = { red: 0xff2020, green: 0x20ff50, blue: 0x2080ff, yellow: 0xffe020, orange: 0xff8a20, white: 0xffffff, purple: 0xb040ff };
const PIR_RANGE_CM = 100;
const HOLE_COLOR = 0x9aa3ad;
const GIZMO_KEY = "arduino3d:gizmos";
const MODEL_FORMAT = "jkthub-arduino-3d";

let uid = 0;
const newId = () => "s" + Date.now().toString(36) + (uid++).toString(36);
const deg = (d) => (d * Math.PI) / 180;
const r1 = (v) => Math.round(v * 10) / 10;
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

function smartBinExample(comps) {
  const first = (tag) => (comps.find((c) => c.tag === tag) || {}).id || null;
  const servo = first("wokwi-servo");
  const sensor = first("wokwi-hc-sr04") || first("wokwi-pir-motion-sensor");
  const led = first("wokwi-led");
  const sh = (o) => ({ id: newId(), rot: [0, 0, 0], pivot: "center", link: null, hole: false, seeThrough: false, ...o });
  // The bin body is a real hollow box: an outer box with an inner box hole,
  // grouped — exactly how a student would build it.
  const outer = sh({ type: "box", color: "#2f9e6e", pos: [0, 0, 0], size: [20, 30, 20] });
  const inner = sh({ type: "box", color: "#2f9e6e", pos: [0, 2, 0], size: [18, 30, 18], hole: true });
  return {
    version: 1,
    shapes: [
      sh({ type: "group", color: "#2f9e6e", pos: [0, 15, 0], size: [20, 30, 20], baseSize: [20, 30, 20], children: [outer, inner] }),
      sh({ type: "box", color: "#237a55", pos: [0, 31, 0], size: [21, 2, 21], pivot: "back-bottom",
        link: servo ? { comp: servo, mode: "servo", axis: "x", reverse: true } : null }),
      sh({ type: "box", color: "#1b5fa8", pos: [0, 26, 10.5], size: [8, 3, 1],
        link: sensor ? { comp: sensor, mode: "sensor", axis: "y", reverse: false } : null }),
      sh({ type: "sphere", color: "#550000", pos: [7, 26, 10.6], size: [1.6, 1.6, 1.6],
        link: led ? { comp: led, mode: "light", axis: "y", reverse: false } : null }),
      sh({ type: "box", color: "#e0ac69", pos: [0, 26, 45], size: [8, 10, 3],
        link: sensor ? { comp: sensor, mode: "target", axis: "y", reverse: false } : null }),
    ],
  };
}

// A 2-wheel robot car: body, two wheels on the first two DC motors, a
// caster ball, and (if there's an HC-SR04) a sensor on the nose plus an
// obstacle ahead of it. Wheels are cylinders turned on their side; positive
// motor speed rolls the car forward (+Z, "front").
function carExample(comps) {
  const all = (tag) => comps.filter((c) => c.tag === tag).map((c) => c.id);
  const motors = all("custom-dc-motor");
  const left = motors[0] || null, right = motors[1] || motors[0] || null;
  const sensor = all("wokwi-hc-sr04")[0] || null;
  const sh = (o) => ({ id: newId(), rot: [0, 0, 0], pivot: "center", link: null, hole: false, seeThrough: false, ...o });
  const wheel = (x, comp) => sh({ type: "cylinder", color: "#222222", pos: [x, 3.3, -5], size: [6.6, 2.6, 6.6], rot: [0, 0, 90],
    link: comp ? { comp, mode: "wheel", axis: "y", reverse: true } : null });
  const shapes = [
    sh({ type: "box", color: "#f59f00", pos: [0, 5.5, 0], size: [15, 4, 22] }),
    sh({ type: "box", color: "#2b8a3e", pos: [0, 8.2, -2], size: [6, 1.4, 8] }),
    wheel(9.2, left), // facing +Z, the left side is +X
    wheel(-9.2, right),
    sh({ type: "sphere", color: "#adb5bd", pos: [0, 1.75, 7.5], size: [3.5, 3.5, 3.5] }),
  ];
  if (sensor) {
    shapes.push(sh({ type: "box", color: "#1b5fa8", pos: [0, 6, 11.5], size: [8, 3, 1], link: { comp: sensor, mode: "sensor", axis: "y", reverse: false } }));
    shapes.push(sh({ type: "box", color: "#e0ac69", pos: [0, 8, 70], size: [30, 16, 4], link: { comp: sensor, mode: "target", axis: "y", reverse: false } }));
  }
  return { version: 1, shapes };
}

export function mountBuilder(ctx) {
  const { THREE, scene, camera, canvas, panel, statusEl, hudEl, bridge, labelComponents, requestRender, orbit, zoom, pan } = ctx;
  const components = () => bridge.getComponents();
  const getComp = (id) => (id ? components().find((c) => c.id === id) : null);

  let model = bridge.getModel() || { version: 1, shapes: [] };
  const selected = new Set();
  let partIdx = null; // editing one part of the selected group (index into children)
  let mode = "edit";
  let dupGap = 1;
  let dragInfo = "";
  let gizmoOn = { move: true, scale: true, rotate: true };
  try { gizmoOn = { ...gizmoOn, ...JSON.parse(localStorage.getItem(GIZMO_KEY) || "{}") }; } catch (_) {}
  const testOffsets = new Map();
  const nodes = new Map(); // id -> { group, mesh, mat, ownGeo }
  const feedState = new Map();

  // ---------------- workplane ----------------
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0xeaf4fb, roughness: 1 }));
  plane.rotation.x = -Math.PI / 2; plane.position.y = -0.05; plane.receiveShadow = true;
  scene.add(plane);
  const grid = new THREE.GridHelper(200, 20, 0x74b0d8, 0xb9d9ee); grid.position.y = 0.02; scene.add(grid);
  const fine = new THREE.GridHelper(200, 200, 0xd6e9f5, 0xd6e9f5); fine.position.y = 0.01; scene.add(fine);

  // Everything the student built sits on a "rig" that drives like one
  // vehicle when wheels linked to DC motors turn (see driveCar). The object
  // a sensor detects stays on the ground, so a car can drive up to it.
  const rig = new THREE.Group();
  scene.add(rig);
  const car = { x: 0, z: 0, yaw: 0, last: 0, wasRunning: false, edge: false };
  const carMoved = () => car.x !== 0 || car.z !== 0 || car.yaw !== 0;
  function resetCar() {
    car.x = car.z = car.yaw = 0; car.edge = false;
    rig.position.set(0, 0, 0); rig.quaternion.identity();
    requestRender();
  }

  // ---------------- geometry ----------------
  const geos = {
    box: new THREE.BoxGeometry(1, 1, 1),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 40),
    sphere: new THREE.SphereGeometry(0.5, 32, 20),
    cone: new THREE.ConeGeometry(0.5, 1, 40),
    pyramid: (() => { const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4); g.rotateY(Math.PI / 4); return g; })(),
    wedge: (() => {
      const s = new THREE.Shape(); s.moveTo(-0.5, -0.5); s.lineTo(0.5, -0.5); s.lineTo(-0.5, 0.5); s.lineTo(-0.5, -0.5);
      const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); return g;
    })(),
    ring: (() => { const g = new THREE.TorusGeometry(0.4, 0.1, 16, 48); g.rotateX(Math.PI / 2); g.scale(1, 5, 1); return g; })(),
  };
  const isPrimitiveGeo = (g) => Object.values(geos).includes(g);

  const scaleOf = (s) => (s.type === "group" && s.baseSize
    ? new THREE.Vector3(s.size[0] / s.baseSize[0], s.size[1] / s.baseSize[1], s.size[2] / s.baseSize[2])
    : new THREE.Vector3(...s.size));
  const quatOf = (s) => new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(s.rot[0]), deg(s.rot[1]), deg(s.rot[2])));
  const localMatrix = (s) => new THREE.Matrix4().compose(new THREE.Vector3(...s.pos), quatOf(s), scaleOf(s));
  const linearRGB = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

  // A part of a group that is linked to the circuit (servo, LED, …) can't be
  // welded into the group's one mesh — it has to turn / glow on its own. It
  // gets its own mesh inside the group (the group's holes still cut it).
  // "The object a sensor detects" is dragged around in Test mode, which only
  // works for a whole shape, so such a link is kept (for Ungroup) but idle.
  const isLivePart = (c) => !!(c && c.link && !c.hole && c.link.mode !== "target");

  const partSpec = (c, i) => ({
    geometry: c.type === "group" ? groupGeometry(c) : geos[c.type] || geos.box,
    matrix: localMatrix(c),
    hole: !!c.hole,
    color: linearRGB(c.color || "#cccccc"),
    part: i,
  });
  const combineParts = (parts) => {
    const g = combine(THREE, parts);
    parts.forEach((p) => { if (!isPrimitiveGeo(p.geometry)) p.geometry.dispose(); });
    return g;
  };

  // A group's geometry: union of its solid children minus its holes,
  // recursively; each part keeps its colour (vertex colours) and is
  // findable by clicking (the "part" attribute = index into children).
  // welded: leave out the live parts (they get their own meshes).
  function groupGeometry(s, { welded = false } = {}) {
    return combineParts(s.children.map(partSpec).filter((p, i) => !(welded && isLivePart(s.children[i]))));
  }
  // One live part, with every hole of its group cut out of it.
  function livePartGeometry(s, idx) {
    return combineParts(s.children.map(partSpec).filter((p, i) => i === idx || s.children[i].hole));
  }

  function styleMaterial(s, mat) {
    if (s.hole) {
      mat.vertexColors = false;
      mat.color.setHex(HOLE_COLOR); mat.transparent = true; mat.opacity = 0.35; mat.depthWrite = false;
    } else {
      mat.vertexColors = s.type === "group";
      mat.color.set(s.type === "group" ? 0xffffff : s.color);
      mat.transparent = !!s.seeThrough; mat.opacity = s.seeThrough ? 0.4 : 1; mat.depthWrite = !s.seeThrough;
    }
    mat.needsUpdate = true;
  }

  function buildNode(s) {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, side: THREE.DoubleSide });
    styleMaterial(s, mat);
    const ownGeo = s.type === "group" ? groupGeometry(s, { welded: true }) : null;
    const mesh = new THREE.Mesh(ownGeo || geos[s.type] || geos.box, mat);
    mesh.castShadow = !s.hole; mesh.receiveShadow = true;
    mesh.userData.shapeId = s.id;
    const group = new THREE.Group();
    group.add(mesh);
    (s.link && s.link.mode === "target" ? scene : rig).add(group);
    const node = { group, mesh, mat, ownGeo, parts: [] };
    if (s.type === "group") {
      // The group's own (unscaled) space, mirroring the welded mesh; each
      // live part hangs from a holder at its own hinge point.
      node.space = new THREE.Group();
      group.add(node.space);
      s.children.forEach((c, i) => {
        if (!isLivePart(c)) return;
        const geo = livePartGeometry(s, i);
        const pmat = new THREE.MeshStandardMaterial({ roughness: 0.55, side: THREE.DoubleSide });
        styleMaterial(c, pmat);
        const pmesh = new THREE.Mesh(geo, pmat);
        pmesh.castShadow = true; pmesh.receiveShadow = true;
        pmesh.userData.shapeId = s.id; pmesh.userData.partIdx = i;
        const holder = new THREE.Group();
        holder.add(pmesh);
        node.space.add(holder);
        node.parts.push({ idx: i, holder, mesh: pmesh, mat: pmat, geo });
      });
    }
    nodes.set(s.id, node);
    applyShape(s);
  }
  function removeNode(id) {
    const n = nodes.get(id);
    if (!n) return;
    if (n.group.parent) n.group.parent.remove(n.group);
    n.mat.dispose(); if (n.ownGeo) n.ownGeo.dispose();
    n.parts.forEach((p) => { p.mat.dispose(); p.geo.dispose(); });
    nodes.delete(id);
  }
  const allMeshes = () => [...nodes.values()].flatMap((n) => [n.mesh, ...n.parts.map((p) => p.mesh)]);

  // A live part at rest, or turned by animQuat about its own axis and hinge.
  function posePart(g, p, animQuat, extraScale) {
    const c = g.children[p.idx];
    if (!c) return;
    const qc = quatOf(c);
    const hinge = new THREE.Vector3(...(PIVOTS[c.pivot] || PIVOTS.center).v).multiply(new THREE.Vector3(...c.size)).applyQuaternion(qc).add(new THREE.Vector3(...c.pos));
    p.holder.position.copy(hinge);
    if (animQuat) p.holder.quaternion.copy(qc).multiply(animQuat).multiply(qc.clone().invert());
    else p.holder.quaternion.identity();
    p.holder.scale.setScalar(extraScale || 1);
    p.mesh.position.copy(hinge).multiplyScalar(-1);
  }
  const rebuildNode = (s) => { removeNode(s.id); buildNode(s); };

  // The node's group sits AT the hinge point so animated rotation swings
  // around it; the mesh is offset back so the resting position is the same
  // whichever hinge is chosen.
  function applyShape(s, animQuat, extraScale) {
    const node = nodes.get(s.id);
    if (!node) return;
    const size = new THREE.Vector3(...s.size);
    const pv = new THREE.Vector3(...(PIVOTS[s.pivot] || PIVOTS.center).v).multiply(size);
    const base = quatOf(s);
    const off = testOffsets.get(s.id) || [0, 0, 0];
    const center = new THREE.Vector3(s.pos[0] + off[0], s.pos[1] + off[1], s.pos[2] + off[2]);
    node.group.position.copy(center).add(pv.clone().applyQuaternion(base));
    node.group.quaternion.copy(base);
    if (animQuat) node.group.quaternion.multiply(animQuat);
    node.mesh.position.copy(pv).multiplyScalar(-1);
    node.mesh.scale.copy(scaleOf(s)).multiplyScalar(extraScale || 1);
    if (node.space) {
      node.space.position.copy(node.mesh.position);
      node.space.scale.copy(node.mesh.scale);
      node.parts.forEach((p) => posePart(s, p)); // tick() then animates them
    }
  }

  function rebuildAll() {
    for (const id of [...nodes.keys()]) removeNode(id);
    for (const s of model.shapes) buildNode(s);
    for (const id of [...selected]) if (!shapeById(id)) selected.delete(id);
    if (!editingGroup()) partIdx = null;
    rebuildGizmo(); renderPanel(); requestRender();
  }
  const shapeById = (id) => model.shapes.find((s) => s.id === id);
  const selectedShapes = () => [...selected].map(shapeById).filter(Boolean);
  const single = () => (selected.size === 1 ? shapeById([...selected][0]) : null);
  const editingGroup = () => { const s = single(); return s && s.type === "group" && partIdx !== null && s.children[partIdx] ? s : null; };
  const selectOnly = (id) => { selected.clear(); if (id) selected.add(id); partIdx = null; };

  // Undo point BEFORE a change (call once per edit), then save after it.
  const before = () => { if (carMoved()) resetCar(); bridge.setModel(model, true); };
  const after = () => { bridge.setModel(model, false); requestRender(); };

  // World-space bounding box of shapes at their RESTING pose (no servo
  // animation / test offsets), used for duplicate spacing and grouping.
  function restingBox(shapes) {
    const box = new THREE.Box3();
    for (const s of shapes) {
      const n = nodes.get(s.id);
      if (!n) continue;
      const saved = testOffsets.get(s.id); testOffsets.delete(s.id);
      applyShape(s);
      n.group.updateMatrixWorld(true);
      box.union(new THREE.Box3().setFromObject(n.group));
      if (saved) testOffsets.set(s.id, saved);
    }
    return box;
  }

  // Re-centres a group on what its parts actually make (holes poking out
  // don't count), keeping its current stretch — after grouping, and after
  // any part is edited.
  function refitGroup(g) {
    const geo = groupGeometry(g);
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    geo.dispose();
    if (!bb || bb.isEmpty()) return false;
    const k = scaleOf(g);
    const gc = bb.getCenter(new THREE.Vector3()), gs = bb.getSize(new THREE.Vector3());
    g.children.forEach((c) => { c.pos = [c.pos[0] - gc.x, c.pos[1] - gc.y, c.pos[2] - gc.z]; });
    const shift = gc.clone().multiply(k).applyQuaternion(quatOf(g));
    g.pos = [r1(g.pos[0] + shift.x), r1(g.pos[1] + shift.y), r1(g.pos[2] + shift.z)];
    g.baseSize = [gs.x, gs.y, gs.z];
    g.size = [r1(gs.x * k.x), r1(gs.y * k.y), r1(gs.z * k.z)];
    return true;
  }

  // ---------------- edit operations ----------------
  function addShape(type) {
    const n = model.shapes.length;
    const t = ctx.getTarget();
    let x = Math.round(t.x), z = Math.round(t.z);
    while (model.shapes.some((o) => Math.abs(o.pos[0] - x) < 8 && Math.abs(o.pos[2] - z) < 8)) x += 12;
    const s = { id: newId(), type, color: DEFAULT_COLORS[n % DEFAULT_COLORS.length], pos: [x, 5, z], size: [10, 10, 10], rot: [0, 0, 0], pivot: "center", link: null, hole: false, seeThrough: false };
    if (type === "ring") s.size = [10, 2, 10];
    s.pos[1] = s.size[1] / 2;
    before();
    model.shapes.push(s); buildNode(s);
    selectOnly(s.id);
    after(); rebuildGizmo(); renderPanel();
  }

  function deleteSelected() {
    if (!selected.size) return;
    before();
    for (const id of selected) removeNode(id);
    model.shapes = model.shapes.filter((s) => !selected.has(s.id));
    selectOnly(null);
    after(); rebuildGizmo(); renderPanel();
  }

  function duplicate(dirKey) {
    const shapes = selectedShapes();
    if (!shapes.length) return;
    const dir = DIRS[dirKey] || DIRS.right;
    const box = restingBox(shapes);
    const extent = box.max.getComponent(dir.axis) - box.min.getComponent(dir.axis);
    const delta = (extent + Number(dupGap || 0)) * dir.sign;
    before();
    selectOnly(null);
    for (const s of shapes) {
      const c = clone(s);
      reId(c);
      c.pos[dir.axis] = r1(c.pos[dir.axis] + delta);
      model.shapes.push(c); buildNode(c); selected.add(c.id);
    }
    after(); rebuildGizmo(); renderPanel();
  }
  function reId(s) { s.id = newId(); (s.children || []).forEach(reId); }

  function groupSelected() {
    const shapes = selectedShapes();
    if (shapes.length < 2) return;
    if (!shapes.some((s) => !s.hole)) { flash("A group needs at least one solid shape — holes only cut into solids."); return; }
    const box = restingBox(shapes);
    const c = box.getCenter(new THREE.Vector3());
    const children = shapes.map((s) => {
      const k = clone(s);
      k.pos = [k.pos[0] - c.x, k.pos[1] - c.y, k.pos[2] - c.z];
      return k; // links are kept: a linked part still moves/lights on its own inside the group
    });
    const g ={ id: newId(), type: "group", color: (shapes.find((s) => !s.hole) || shapes[0]).color, pos: [c.x, c.y, c.z], size: [1, 1, 1], baseSize: [1, 1, 1], rot: [0, 0, 0], pivot: "center", link: null, hole: false, seeThrough: false, children };
    if (!refitGroup(g)) { flash("Nothing would be left after cutting the holes."); return; }
    before();
    for (const s of shapes) removeNode(s.id);
    model.shapes = model.shapes.filter((s) => !selected.has(s.id));
    model.shapes.push(g); buildNode(g);
    selectOnly(g.id);
    after(); rebuildGizmo(); renderPanel();
    if (children.some((k) => k.link && k.link.mode === "target")) {
      flash("Grouped. A shape that is “the object a sensor detects” only works on its own, so it won't be dragged in Test — its link is kept for when you ungroup.");
    } else if (children.some(isLivePart)) {
      flash("Grouped. Linked parts keep their links and still move or light up on their own — double-click one to edit it.");
    }
  }

  function ungroupSelected() {
    const g = single();
    if (!g || g.type !== "group") return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(...g.pos), quatOf(g), new THREE.Vector3(1, 1, 1));
    const k = scaleOf(g);
    before();
    removeNode(g.id);
    model.shapes = model.shapes.filter((s) => s.id !== g.id);
    selectOnly(null);
    for (const child of g.children) {
      const c = clone(child);
      const world = new THREE.Vector3(...c.pos).multiply(k).applyMatrix4(M);
      const e = new THREE.Euler().setFromQuaternion(quatOf(g).multiply(quatOf(c)));
      c.pos = [r1(world.x), r1(world.y), r1(world.z)];
      c.rot = [r1(THREE.MathUtils.radToDeg(e.x)), r1(THREE.MathUtils.radToDeg(e.y)), r1(THREE.MathUtils.radToDeg(e.z))];
      c.size = [r1(c.size[0] * k.x), r1(c.size[1] * k.y), r1(c.size[2] * k.z)];
      model.shapes.push(c); buildNode(c); selected.add(c.id);
    }
    after(); rebuildGizmo(); renderPanel();
    // Each part keeps its own link. The whole group's link can't be split
    // between the parts (each would swing around its own hinge), so say so.
    if (g.link && getComp(g.link.comp)) flash(`Ungrouped. The group was linked to ${labelComponents().get(g.link.comp) || "a part"} — link the shape(s) that should move again, or press Undo.`);
  }

  // Shapes from the Toolbox or a model file: new ids, placed at the centre
  // of the view resting on the workplane, links kept only where this
  // circuit has a matching part.
  function insertShapes(shapes, name) {
    if (!Array.isArray(shapes) || !shapes.length) { flash("That model has no shapes."); return; }
    const list = clone(shapes);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of list) {
      if (!Array.isArray(s.pos) || !Array.isArray(s.size)) { flash("That file isn't a 3D model from the Arduino Lab."); return; }
      reId(s);
      if (!Array.isArray(s.rot)) s.rot = [0, 0, 0];
      const fixLinks = (x) => {
        const comp = x.link && getComp(x.link.comp);
        if (!comp || !(MODES_BY_TAG[comp.tag] || []).includes(x.link.mode)) x.link = null;
        (x.children || []).forEach(fixLinks);
      };
      fixLinks(s);
      const ext = 0.5 * Math.max(...s.size);
      minX = Math.min(minX, s.pos[0] - ext); maxX = Math.max(maxX, s.pos[0] + ext);
      minZ = Math.min(minZ, s.pos[2] - ext); maxZ = Math.max(maxZ, s.pos[2] + ext);
      minY = Math.min(minY, s.pos[1] - s.size[1] / 2);
    }
    const t = ctx.getTarget();
    const dx = Math.round(t.x - (minX + maxX) / 2), dz = Math.round(t.z - (minZ + maxZ) / 2), dy = -minY;
    before();
    selectOnly(null);
    for (const s of list) {
      s.pos = [r1(s.pos[0] + dx), r1(s.pos[1] + dy), r1(s.pos[2] + dz)];
      model.shapes.push(s); buildNode(s); selected.add(s.id);
    }
    after(); rebuildGizmo(); renderPanel();
    flash(`Inserted “${name || "model"}” — ${list.length} shape${list.length === 1 ? "" : "s"}, all editable.`);
  }

  // ---------------- gizmos ----------------
  const gizmoLocal = new THREE.Group();  // follows the shape's own rotation: scale boxes
  const gizmoWorld = new THREE.Group();  // world-aligned at the shape: move arrows, rotation rings
  const outlines = new THREE.Group();    // at the origin: selection boxes, the edited part's outline
  rig.add(gizmoLocal, gizmoWorld); // positioned in model space, so they ride with a driving car
  scene.add(outlines);
  const handles = []; // meshes with userData.handle
  const sharedMats = new Set();
  const axisMat = (axis) => {
    const m = new THREE.MeshBasicMaterial({ color: AXIS_COLOR[axis], depthTest: false, transparent: true });
    sharedMats.add(m); return m;
  };

  function clearGizmo() {
    for (const g of [gizmoLocal, gizmoWorld, outlines]) {
      while (g.children.length) {
        const c = g.children.pop();
        c.traverse((n) => { if (n.geometry) n.geometry.dispose(); if (n.material) n.material.dispose(); });
      }
    }
    handles.length = 0;
    sharedMats.clear();
  }

  function track(mesh, info) {
    mesh.renderOrder = 999;
    mesh.userData.handle = info;
    handles.push(mesh);
    return mesh;
  }

  function rebuildGizmo() {
    clearGizmo();
    for (const sh of selectedShapes()) {
      const n = nodes.get(sh.id);
      if (!n) continue;
      const helper = new THREE.BoxHelper(n.group, 0xff9f1c);
      helper.material.depthTest = false; helper.renderOrder = 998;
      helper.userData.followId = sh.id;
      outlines.add(helper);
    }
    const g = editingGroup();
    if (g) {
      // Outline of the part being edited, inside its group.
      const c = g.children[partIdx];
      const cg = c.type === "group" ? groupGeometry(c) : (geos[c.type] || geos.box).clone();
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(cg, 25), new THREE.LineBasicMaterial({ color: 0xff00aa, depthTest: false }));
      cg.dispose();
      outline.renderOrder = 999; outline.matrixAutoUpdate = false;
      outline.userData.partOf = g.id;
      outlines.add(outline);
    }
    const s = single();
    if (!s || mode !== "edit") { positionGizmo(); requestRender(); return; }

    if (gizmoOn.scale) {
      // A coloured line from the centre to a box on each face.
      AXIS.forEach((axis, ai) => {
        for (const sign of [1, -1]) {
          const box = track(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), axisMat(axis)), { type: "scale", axis: ai, sign });
          box.userData.scaleBox = true;
          gizmoLocal.add(box);
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)]), new THREE.LineBasicMaterial({ color: AXIS_COLOR[axis], depthTest: false }));
          line.renderOrder = 998; line.userData.scaleLine = { ai, sign };
          gizmoLocal.add(line);
        }
      });
    }
    if (gizmoOn.move) {
      // Arrows along the world axes, just beyond the shape.
      AXIS.forEach((axis) => {
        const arrow = new THREE.Group();
        arrow.userData.moveArrow = axis;
        const shaft = track(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 6, 10).translate(0, 3, 0), axisMat(axis)), { type: "move", axis });
        const tip = track(new THREE.Mesh(new THREE.ConeGeometry(0.6, 2, 16).translate(0, 7, 0), axisMat(axis)), { type: "move", axis });
        const grab = track(new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 8, 8).translate(0, 4, 0), new THREE.MeshBasicMaterial({ visible: false })), { type: "move", axis });
        arrow.add(shaft, tip, grab);
        if (axis === "x") arrow.rotation.z = -Math.PI / 2;
        if (axis === "z") arrow.rotation.x = Math.PI / 2;
        gizmoWorld.add(arrow);
      });
    }
    if (gizmoOn.rotate) {
      for (const axis of AXIS) {
        const ring = track(new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 64), axisMat(axis)), { type: "rotate", axis });
        ring.material.opacity = 0.85;
        ring.userData.ring = true;
        if (axis === "x") ring.rotation.y = Math.PI / 2;
        if (axis === "y") ring.rotation.x = Math.PI / 2;
        // A fatter invisible copy makes the thin ring easy to grab.
        ring.add(track(new THREE.Mesh(new THREE.TorusGeometry(1, 0.12, 6, 48), new THREE.MeshBasicMaterial({ visible: false })), { type: "rotate", axis }));
        gizmoWorld.add(ring);
      }
    }
    positionGizmo();
    requestRender();
  }

  // Keeps gizmos on the selected shape and a constant size on screen.
  function positionGizmo() {
    for (const h of outlines.children) {
      if (h.userData.followId) { const n = nodes.get(h.userData.followId); if (n) h.setFromObject(n.group); }
      if (h.userData.partOf) {
        const g = shapeById(h.userData.partOf), n = g && nodes.get(g.id);
        if (n && g.children[partIdx]) {
          // A live part's mesh lives in the group's space too, but follows its own swing.
          const live = n.parts.find((p) => p.idx === partIdx);
          const ref = live ? live.mesh : n.mesh;
          ref.updateMatrixWorld(true);
          h.matrix.multiplyMatrices(ref.matrixWorld, localMatrix(g.children[partIdx])); h.matrixWorldNeedsUpdate = true;
        }
      }
    }
    const s = single();
    if (!s || mode !== "edit") return;
    const center = new THREE.Vector3(...s.pos);
    const q = quatOf(s);
    const [w, h, d] = s.size;
    const px = camera.position.distanceTo(center) * 0.012;
    gizmoLocal.position.copy(center); gizmoLocal.quaternion.copy(q);
    gizmoWorld.position.copy(center);
    const n = nodes.get(s.id);
    const wb = n ? new THREE.Box3().setFromObject(n.group) : new THREE.Box3(center.clone().subScalar(w / 2), center.clone().addScalar(w / 2));
    const half = [s.size[0] / 2, s.size[1] / 2, s.size[2] / 2];
    for (const c of gizmoLocal.children) {
      if (c.userData.scaleBox) {
        const { axis, sign } = c.userData.handle;
        const p = new THREE.Vector3(); p.setComponent(axis, sign * (half[axis] + 1.4 * px));
        c.position.copy(p); c.scale.setScalar(px * 1.1);
      } else if (c.userData.scaleLine) {
        const { ai, sign } = c.userData.scaleLine;
        const end = new THREE.Vector3(); end.setComponent(ai, sign * (half[ai] + 1.4 * px));
        c.geometry.setFromPoints([new THREE.Vector3(), end]);
      }
    }
    for (const c of gizmoWorld.children) {
      if (c.userData.moveArrow) {
        const ai = AXIS.indexOf(c.userData.moveArrow);
        const ext = wb.max.getComponent(ai) - center.getComponent(ai);
        const p = new THREE.Vector3(); p.setComponent(ai, ext + 3 * px);
        c.position.copy(p); c.scale.setScalar(px);
      } else if (c.userData.ring) {
        c.scale.setScalar(0.5 * Math.hypot(w, h, d) + 4 * px);
      }
    }
  }

  // ---------------- live behaviour ----------------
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
    if (comp.tag === "custom-relay-module") return comp.el.energized ? 0xff3030 : 0;
    if (comp.tag === "wokwi-ks2e-m-dc5") return comp.el.classList.contains("relay-energized-1") || comp.el.classList.contains("relay-energized-2") ? 0xff3030 : 0;
    return 0;
  }

  let lastKey = "";
  const hud = [];
  function tick() {
    let animating = false;
    let key = "";
    hud.length = 0;
    const now = performance.now();
    const dt = car.last ? Math.min(0.05, (now - car.last) / 1000) : 0;
    car.last = now;
    const running = !!(bridge.isRunning && bridge.isRunning());
    if (running && !car.wasRunning) resetCar(); // each run starts from where the car was built
    car.wasRunning = running;
    const wheels = [];
    // What a link does this frame. `st` keeps the smoothed servo angle.
    const drive = (link, st, id) => {
      const r = { animQuat: null, extraScale: 1, glow: 0 };
      const comp = link && getComp(link.comp);
      if (!comp) return r;
      if (link.mode === "servo" || link.mode === "stepper") {
        const target = (Number(comp.el.angle) || 0) * (link.reverse ? -1 : 1);
        st.anim = st.anim === undefined ? target : st.anim + (target - st.anim) * 0.3;
        if (Math.abs(target - st.anim) < 0.05) st.anim = target; else animating = true;
        const axis = new THREE.Vector3(link.axis === "x" ? 1 : 0, link.axis === "y" ? 1 : 0, link.axis === "z" ? 1 : 0);
        r.animQuat = new THREE.Quaternion().setFromAxisAngle(axis, deg(st.anim));
        key += id + ":" + r1(st.anim) + ";";
      } else if (link.mode === "wheel" || link.mode === "motor") {
        // DC gear motor: speed is -1..1 of its no-load RPM (TT motor ≈ 200).
        const rpm = (Number(comp.el.speed) || 0) * (Number(comp.el.maxRpm) || 200) * (link.reverse ? -1 : 1);
        const degPerS = rpm * 6;
        st.anim = ((st.anim || 0) + degPerS * dt) % 360;
        if (degPerS) animating = true;
        const axis = new THREE.Vector3(link.axis === "x" ? 1 : 0, link.axis === "y" ? 1 : 0, link.axis === "z" ? 1 : 0);
        r.animQuat = new THREE.Quaternion().setFromAxisAngle(axis, deg(st.anim));
        r.degPerS = degPerS;
        key += id + ":" + r1(st.anim) + ";";
        r.glow = lightColor(comp);
        key += id + ":" + r.glow + ";";
      } else if (link.mode === "buzzer") {
        if (comp.el.hasSignal) { r.extraScale = 1 + 0.06 * Math.sin(performance.now() / 40); animating = true; }
      }
      return r;
    };
    const paint = (mat, shape, glow) => {
      if (glow) { mat.emissive.setHex(glow); mat.color.setHex(glow); }
      else { mat.emissive.setHex(0); if (!shape.hole) mat.color.set(shape.type === "group" ? 0xffffff : shape.color); }
    };
    const still = { animQuat: null, extraScale: 1, glow: 0 };
    for (const s of model.shapes) {
      const node = nodes.get(s.id);
      if (!node) continue;
      const editing = drag && drag.shape === s && mode === "edit";
      const r = editing ? still : drive(s.link, node, s.id);
      if (s.link && s.link.mode === "wheel" && getComp(s.link.comp)) wheels.push(wheelInfo(s, null, r.degPerS || 0));
      if (!editing && s.link && s.link.mode === "target") { const comp = getComp(s.link.comp); if (comp) feedTarget(s, comp); }
      applyShape(s, r.animQuat, r.extraScale);
      paint(node.mat, s, r.glow);
      for (const p of node.parts) {
        const c = s.children[p.idx];
        const pr = editing ? still : drive(c.link, p, s.id + "." + p.idx);
        if (c.link && c.link.mode === "wheel" && getComp(c.link.comp)) wheels.push(wheelInfo(s, c, pr.degPerS || 0));
        if (pr.animQuat || pr.extraScale !== 1) posePart(s, p, pr.animQuat, pr.extraScale);
        paint(p.mat, c, pr.glow);
      }
    }
    if (running && wheels.length && driveCar(wheels, dt)) { animating = true; key += "car"; }
    if (key !== lastKey) { lastKey = key; requestRender(); }
    positionGizmo();
    renderHud();
    return animating;
  }

  // A wheel at rest in model space: centre, world turn axis, radius, spin.
  function wheelInfo(s, c, degPerS) {
    const local = (c || s).link.axis;
    const ax = new THREE.Vector3(local === "x" ? 1 : 0, local === "y" ? 1 : 0, local === "z" ? 1 : 0);
    const ai = AXIS.indexOf(local);
    let center, q, radius;
    if (!c) {
      center = new THREE.Vector3(...s.pos); q = quatOf(s);
      radius = Math.max(...s.size.filter((_, i) => i !== ai)) / 2;
    } else {
      center = new THREE.Vector3(...c.pos).applyMatrix4(localMatrix(s)); q = quatOf(s).multiply(quatOf(c));
      const sc = scaleOf(s);
      radius = (Math.max(...c.size.filter((_, i) => i !== ai)) / 2) * ((sc.x + sc.y + sc.z) / 3);
    }
    return { center, axis: ax.applyQuaternion(q), radius, omega: deg(degPerS) };
  }

  // Rolling without slipping: a wheel turning ω about axis a moves its
  // centre at ωR(a × up). The body's motion is the best rigid fit to every
  // wheel's push — straight ahead when they match, turning when they differ
  // (differential drive, like a real robot car).
  function driveCar(wheels, dt) {
    const up = new THREE.Vector3(0, 1, 0);
    const pts = wheels.map((w) => ({ p: w.center, v: w.axis.clone().cross(up).multiplyScalar(w.omega * w.radius) }));
    const c = pts.reduce((a, w) => a.add(w.p), new THREE.Vector3()).divideScalar(pts.length);
    const V = pts.reduce((a, w) => a.add(w.v), new THREE.Vector3()).divideScalar(pts.length);
    let num = 0, den = 0;
    for (const w of pts) {
      const x = w.p.x - c.x, z = w.p.z - c.z; // up × (x,0,z) = (z,0,-x)
      num += (w.v.x - V.x) * z + (w.v.z - V.z) * -x;
      den += x * x + z * z;
    }
    const omega = den > 1e-6 ? num / den : 0;
    const speed = Math.hypot(V.x, V.z);
    if (speed < 1e-3 && Math.abs(omega) < 1e-4) { hud.push("Car: stopped"); return false; }
    // Move the wheel-centre point in the world, then turn about it.
    const cos = Math.cos(car.yaw), sin = Math.sin(car.yaw);
    const rot = (x, z) => [x * cos + z * sin, -x * sin + z * cos]; // rotation about +Y by yaw
    const [cwx, cwz] = rot(c.x, c.z);
    const [vwx, vwz] = rot(V.x, V.z);
    let nx = car.x + cwx + vwx * dt, nz = car.z + cwz + vwz * dt;
    const LIMIT = 95;
    car.edge = Math.abs(nx) > LIMIT || Math.abs(nz) > LIMIT;
    nx = Math.max(-LIMIT, Math.min(LIMIT, nx)); nz = Math.max(-LIMIT, Math.min(LIMIT, nz));
    car.yaw += omega * dt;
    const c2 = Math.cos(car.yaw), s2 = Math.sin(car.yaw);
    car.x = nx - (c.x * c2 + c.z * s2);
    car.z = nz - (-c.x * s2 + c.z * c2);
    rig.position.set(car.x, 0, car.z);
    rig.quaternion.setFromAxisAngle(up, car.yaw);
    hud.push(car.edge ? "Car: reached the edge of the workplane" : `Car: ${Math.round(speed)} cm/s${Math.abs(omega) > 0.05 ? (omega > 0 ? ", turning left" : ", turning right") : ""}`);
    return true;
  }

  // The mesh standing in for a sensor: a shape, or a part inside a group.
  function sensorMesh(compId) {
    const isSensor = (x) => x && x.link && x.link.comp === compId && x.link.mode === "sensor";
    for (const s of model.shapes) {
      const n = nodes.get(s.id);
      if (!n) continue;
      if (isSensor(s)) return n.mesh;
      const p = n.parts.find((pp) => isSensor(s.children[pp.idx]));
      if (p) return p.mesh;
    }
    return null;
  }

  function feedTarget(s, comp) {
    const fs = feedState.get(s.id) || {};
    feedState.set(s.id, fs);
    const name = labelComponents().get(comp.id) || "Sensor";
    const b = sensorMesh(comp.id);
    if (!b) { hud.push(name + ": mark a shape as the sensor"); return; }
    const a = nodes.get(s.id);
    if (!a) return;
    if (fs.lastFed !== undefined) {
      const changed = comp.tag === "wokwi-hc-sr04" ? comp.sensorValue !== fs.lastFed : !!comp.sensorTriggered !== fs.lastFed;
      if (changed && !fs.dragging) fs.toolbarOwned = true;
    }
    const cm = boxGapCm(a.mesh, b);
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

  let flashMsg = "", flashUntil = 0;
  function flash(msg) { flashMsg = msg; flashUntil = performance.now() + 4500; renderHud(); }
  function renderHud() {
    const running = document.getElementById("stopBtn") && !document.getElementById("stopBtn").disabled;
    let txt;
    if (performance.now() < flashUntil) txt = flashMsg;
    else if (dragInfo) txt = dragInfo;
    else txt = hud.join("  ·  ") + (running ? "" : (hud.length ? "  —  " : "") + "press ▶ Run to make it react");
    if (hudEl.textContent !== txt) hudEl.textContent = txt;
  }

  // ---------------- pointer ----------------
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const dragPlane = new THREE.Plane();
  let drag = null;
  let pointerMode = null, lastX = 0, lastY = 0, downX = 0, downY = 0;
  const pointers = new Map();
  let pinchDist = 0;

  function setRay(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  }
  function pickHandle(e) {
    if (!handles.length) return null;
    setRay(e);
    const hits = ray.intersectObjects(handles, false);
    // Boxes and arrows win over a ring that happens to pass behind them.
    const h = hits.find((x) => x.object.userData.handle.type !== "rotate") || hits[0];
    return h ? h.object.userData.handle : null;
  }
  function pickShapeHit(e) {
    setRay(e);
    return ray.intersectObjects(allMeshes(), false)[0] || null;
  }
  const pickShape = (e) => { const h = pickShapeHit(e); return h ? shapeById(h.object.userData.shapeId) : null; };
  function planePoint(e) { setRay(e); const p = new THREE.Vector3(); return ray.ray.intersectPlane(dragPlane, p) ? p : null; }
  // Parameter t of the point on line (p + t·u) closest to the pointer ray.
  function lineParam(e, p, u) {
    setRay(e);
    const o = ray.ray.origin, d = ray.ray.direction;
    const w0 = o.clone().sub(p);
    const a = d.dot(d), b = d.dot(u), c = u.dot(u), dd = d.dot(w0), ee = u.dot(w0);
    const den = a * c - b * b;
    return Math.abs(den) < 1e-9 ? 0 : (a * ee - b * dd) / den;
  }
  const snapStep = () => (ctx.snap() ? 1 : 0.1);
  const snapV = (v) => { const st = snapStep(); return r1(Math.round(v / st) * st); };

  function startHandleDrag(e, info, s) {
    const center = new THREE.Vector3(...s.pos);
    const q = quatOf(s);
    drag = { kind: "handle", info, shape: s, recorded: false, center0: center, q0: q, size0: s.size.slice(), pos0: s.pos.slice() };
    if (info.type === "move") {
      drag.axis = new THREE.Vector3(info.axis === "x" ? 1 : 0, info.axis === "y" ? 1 : 0, info.axis === "z" ? 1 : 0);
      drag.t0 = lineParam(e, center, drag.axis);
    } else if (info.type === "scale") {
      const dirLocal = new THREE.Vector3(); dirLocal.setComponent(info.axis, info.sign);
      drag.u = dirLocal.applyQuaternion(q);
      drag.anchor = center.clone().addScaledVector(drag.u, -s.size[info.axis] / 2);
      drag.t0 = lineParam(e, drag.anchor, drag.u);
    } else if (info.type === "rotate") {
      const axis = new THREE.Vector3(info.axis === "x" ? 1 : 0, info.axis === "y" ? 1 : 0, info.axis === "z" ? 1 : 0);
      drag.axis = axis;
      dragPlane.setFromNormalAndCoplanarPoint(axis, center);
      drag.u = new THREE.Vector3(info.axis === "x" ? 0 : 1, info.axis === "x" ? 1 : 0, 0);
      drag.v = axis.clone().cross(drag.u);
      const p = planePoint(e);
      drag.a0 = p ? Math.atan2(p.clone().sub(center).dot(drag.v), p.clone().sub(center).dot(drag.u)) : 0;
    }
  }

  function moveHandleDrag(e) {
    const { info, shape: s, center0, q0, size0 } = drag;
    if (!drag.recorded) { before(); drag.recorded = true; }
    const name = "XYZ";
    if (info.type === "move") {
      const ai = AXIS.indexOf(info.axis);
      const delta = snapV(lineParam(e, center0, drag.axis) - drag.t0);
      s.pos = drag.pos0.slice(); s.pos[ai] = r1(drag.pos0[ai] + delta);
      dragInfo = `Move ${name[ai]}  ${delta >= 0 ? "+" : ""}${delta} cm  →  ${s.pos[ai]} cm`;
    } else if (info.type === "scale") {
      const ai = info.axis;
      const len = Math.max(0.5, snapV(size0[ai] + lineParam(e, drag.anchor, drag.u) - drag.t0));
      let size = size0.slice();
      if (e.shiftKey) { const k = len / size0[ai]; size = size0.map((v) => r1(Math.max(0.5, v * k))); }
      else size[ai] = len;
      const c = drag.anchor.clone().addScaledVector(drag.u, size[ai] / 2);
      s.size = size; s.pos = [r1(c.x), r1(c.y), r1(c.z)];
      dragInfo = `Scale ${name[ai]}  →  W ${size[0]} × H ${size[1]} × D ${size[2]} cm` + (e.shiftKey ? "  (proportional)" : "  —  hold Shift to keep proportions");
    } else if (info.type === "rotate") {
      const p = planePoint(e);
      if (!p) return;
      const a = Math.atan2(p.clone().sub(center0).dot(drag.v), p.clone().sub(center0).dot(drag.u));
      const step = e.shiftKey ? 1 : 15;
      const delta = Math.round(THREE.MathUtils.radToDeg(a - drag.a0) / step) * step;
      const qq = new THREE.Quaternion().setFromAxisAngle(drag.axis, deg(delta)).multiply(q0);
      const eu = new THREE.Euler().setFromQuaternion(qq);
      s.rot = [r1(THREE.MathUtils.radToDeg(eu.x)), r1(THREE.MathUtils.radToDeg(eu.y)), r1(THREE.MathUtils.radToDeg(eu.z))];
      dragInfo = `Rotate ${info.axis.toUpperCase()}  ${delta > 0 ? "+" : ""}${delta}°` + (e.shiftKey ? "" : "  —  hold Shift for 1° steps");
    }
    renderPanelValues();
    requestRender();
  }

  const down = (e) => {
    canvas.focus({ preventScroll: true });
    if (carMoved() && mode === "edit" && e.button === 0 && !e.altKey) resetCar(); // edit the model where it was built
    pointers.set(e.pointerId, e);
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      pointerMode = "pinch"; drag = null; return;
    }
    downX = lastX = e.clientX; downY = lastY = e.clientY;
    if (e.button === 2 || e.button === 1) { pointerMode = "pan"; return; }
    if (mode === "edit") {
      const hInfo = pickHandle(e);
      if (hInfo && single()) { startHandleDrag(e, hInfo, single()); pointerMode = "handle"; return; }
    }
    const s = pickShape(e);
    const movable = s && (mode === "edit" || (s.link && s.link.mode === "target"));
    if (movable) {
      if (mode === "edit") {
        if (e.shiftKey) { selected.has(s.id) ? selected.delete(s.id) : selected.add(s.id); partIdx = null; rebuildGizmo(); renderPanel(); pointerMode = "none"; return; }
        if (!selected.has(s.id)) { selectOnly(s.id); rebuildGizmo(); renderPanel(); }
      }
      const off = testOffsets.get(s.id) || [0, 0, 0];
      dragPlane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, s.pos[1] + off[1], 0));
      const group = mode === "edit" ? selectedShapes() : [s];
      drag = { kind: "move", shape: s, group, startPoint: planePoint(e), start: group.map((g) => (mode === "edit" ? g.pos.slice() : (testOffsets.get(g.id) || [0, 0, 0]).slice())), recorded: false };
      pointerMode = "drag";
      const fs = feedState.get(s.id); if (fs) { fs.toolbarOwned = false; fs.dragging = true; }
      canvas.style.cursor = "grabbing";
    } else {
      pointerMode = e.shiftKey ? "pan" : "orbit";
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
    if (pointerMode === "handle" && drag) moveHandleDrag(e);
    else if (pointerMode === "drag" && drag && drag.startPoint) {
      const p = planePoint(e);
      if (!p) return;
      const dx = snapV(p.x - drag.startPoint.x), dz = snapV(p.z - drag.startPoint.z);
      if (mode === "edit") {
        if (!drag.recorded && (dx || dz)) { before(); drag.recorded = true; }
        drag.group.forEach((g, i) => { g.pos[0] = r1(drag.start[i][0] + dx); g.pos[2] = r1(drag.start[i][2] + dz); });
        dragInfo = `Move  X ${drag.shape.pos[0]}  Z ${drag.shape.pos[2]} cm`;
        renderPanelValues();
      } else {
        testOffsets.set(drag.shape.id, [drag.start[0][0] + dx, drag.start[0][1], drag.start[0][2] + dz]);
      }
      requestRender();
    } else if (pointerMode === "orbit") {
      orbit(e.clientX - lastX, e.clientY - lastY);
    } else if (pointerMode === "pan") {
      pan(e.clientX - lastX, e.clientY - lastY);
    } else if (!pointerMode) {
      const overHandle = mode === "edit" && pickHandle(e);
      const s = !overHandle && pickShape(e);
      canvas.style.cursor = overHandle ? (overHandle.type === "rotate" ? "alias" : overHandle.type === "move" ? "move" : "nwse-resize")
        : s && (mode === "edit" || (s.link && s.link.mode === "target")) ? "grab" : "default";
    }
    lastX = e.clientX; lastY = e.clientY;
  };
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size) return;
    if (pointerMode === "orbit" && mode === "edit" && Math.hypot(e.clientX - downX, e.clientY - downY) < 4 && selected.size) {
      selectOnly(null); rebuildGizmo(); renderPanel();
    }
    if (drag) {
      const fs = feedState.get(drag.shape.id); if (fs) fs.dragging = false;
      if (drag.recorded) after();
      if (drag.kind === "handle") rebuildGizmo();
    }
    drag = null; pointerMode = null; dragInfo = ""; canvas.style.cursor = "default";
    requestRender();
  };
  // Double-click a part of a group to edit just that part.
  const dbl = (e) => {
    if (mode !== "edit") return;
    const hit = pickShapeHit(e);
    const s = hit && shapeById(hit.object.userData.shapeId);
    if (!s || s.type !== "group" || !hit.face) return;
    const pa = hit.object.geometry.attributes.part;
    const idx = hit.object.userData.partIdx ?? (pa ? Math.round(pa.getX(hit.face.a)) : -1);
    selectOnly(s.id);
    partIdx = idx >= 0 && s.children[idx] ? idx : null;
    rebuildGizmo(); renderPanel();
  };
  const wheel = (e) => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.1 : 0.9); };
  const noMenu = (e) => e.preventDefault();

  // Keyboard, only while the 3D canvas has focus (click it first) — never
  // steals keys from the code editor or the circuit.
  const keydown = (e) => {
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (k === "z" || k === "Z" || k === "y" || k === "Y")) return; // the lab's own undo/redo handler takes these
    if (mode !== "edit") return;
    let handled = true;
    if (k === "Delete" || k === "Backspace") deleteSelected();
    else if (ctrl && (k === "d" || k === "D")) duplicate("right");
    else if (ctrl && (k === "g" || k === "G")) { e.shiftKey ? ungroupSelected() : groupSelected(); }
    else if (k === "Escape") { if (partIdx !== null) partIdx = null; else selectOnly(null); rebuildGizmo(); renderPanel(); }
    else if (k.startsWith("Arrow") && selected.size) {
      const step = e.shiftKey ? 10 : snapStep();
      const v = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: ctrl ? [1, 1] : [2, -1], ArrowDown: ctrl ? [1, -1] : [2, 1] }[k];
      before();
      selectedShapes().forEach((s) => { s.pos[v[0]] = r1(s.pos[v[0]] + v[1] * step); });
      after(); renderPanelValues();
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  canvas.tabIndex = 0;
  canvas.style.outline = "none";
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("dblclick", dbl);
  canvas.addEventListener("wheel", wheel, { passive: false });
  canvas.addEventListener("contextmenu", noMenu);
  canvas.addEventListener("keydown", keydown);

  // Camera buttons over the canvas.
  const camBar = document.createElement("div");
  camBar.className = "v3b-cam";
  camBar.innerHTML = `
    <button type="button" data-cam="home" title="Reset view">⌂</button>
    <button type="button" data-cam="fit" title="Zoom to the selection (or everything)">⤢</button>
    <button type="button" data-cam="in" title="Zoom in">+</button>
    <button type="button" data-cam="out" title="Zoom out">−</button>`;
  canvas.parentElement.appendChild(camBar);
  camBar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-cam]");
    if (!b) return;
    const c = b.dataset.cam;
    if (c === "in") zoom(0.8);
    else if (c === "out") zoom(1.25);
    else if (c === "home") ctx.resetCamera();
    else if (c === "fit") {
      const shapes = selected.size ? selectedShapes() : model.shapes;
      if (!shapes.length) return ctx.resetCamera();
      const box = restingBox(shapes);
      ctx.frame(box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3()).length());
    }
  });
  const help = document.createElement("div");
  help.className = "v3b-help";
  help.textContent = "Drag: move · Right-drag / Shift+drag: pan · Wheel: zoom · Shift+click: multi-select · Double-click a group: edit one part";
  canvas.parentElement.appendChild(help);

  // ---------------- export / import / toolbox ----------------
  const projectName = () => {
    const v = (document.querySelector(".lab-title input") || {}).value || "my-3d-model";
    return v.trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 60) || "my-3d-model";
  };
  const exportScope = () => (selected.size ? selectedShapes() : model.shapes);

  // Each shape as world-space geometry at its resting pose (cm).
  function exportItems(shapes) {
    const items = [];
    for (const s of shapes) {
      if (s.hole) continue; // a loose hole isn't part of the object
      const n = nodes.get(s.id);
      if (!n) continue;
      const saved = testOffsets.get(s.id); testOffsets.delete(s.id);
      applyShape(s);
      n.group.updateMatrixWorld(true);
      const g = (n.mesh.geometry.index ? n.mesh.geometry.toNonIndexed() : n.mesh.geometry.clone()).applyMatrix4(n.mesh.matrixWorld);
      if (g.attributes.position && g.attributes.position.count) {
        items.push({ name: TYPE_NAMES[s.type] || s.type, geometry: g, color: s.type === "group" ? null : new THREE.Color(s.color), opacity: s.seeThrough ? 0.4 : 1 });
      } else g.dispose(); // a group whose parts are all linked has nothing welded
      // A group's linked parts are their own meshes (at rest: applyShape above).
      for (const p of n.parts) {
        const c = s.children[p.idx];
        const pg = (p.mesh.geometry.index ? p.mesh.geometry.toNonIndexed() : p.mesh.geometry.clone()).applyMatrix4(p.mesh.matrixWorld);
        items.push({ name: TYPE_NAMES[c.type] || c.type, geometry: pg, color: c.type === "group" ? null : new THREE.Color(c.color), opacity: c.seeThrough ? 0.4 : 1 });
      }
      if (saved) testOffsets.set(s.id, saved);
    }
    requestRender();
    return items;
  }

  async function doExport(kind) {
    const shapes = exportScope();
    if (!shapes.length) { flash("Nothing to export — add some shapes first."); return; }
    const name = projectName();
    if (kind === "json") {
      const data = { format: MODEL_FORMAT, version: 1, name, shapes: clone(shapes) };
      download(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }), `${name}.3d.json`);
      flash(`Exported ${shapes.length} shape(s) as a model file — Import it into any project to keep editing.`);
      return;
    }
    const items = exportItems(shapes);
    if (!items.length) { flash("Only holes are selected — there's nothing solid to export."); return; }
    try {
      if (kind === "stl") download(toSTL(items), `${name}.stl`);
      else if (kind === "obj") { const { obj, mtl } = toOBJ(THREE, items, name); download(zip([{ name: `${name}.obj`, data: obj }, { name: `${name}.mtl`, data: mtl }]), `${name}-obj.zip`); }
      else if (kind === "glb") download(await toGLB(THREE, items), `${name}.glb`);
      flash({ stl: "STL exported (millimetres) — ready for a 3D-printing slicer.", obj: "OBJ + colours exported (zip, metres) — unzip, then File › Import › Wavefront (.obj) in Blender.", glb: "GLB exported (metres, with colours) — File › Import › glTF 2.0 in Blender." }[kind]);
    } catch (err) {
      console.error("3D export failed:", err);
      flash("Export failed — check your internet connection (GLB needs it) and try again.");
    } finally {
      items.forEach((it) => it.geometry.dispose());
    }
  }

  const fileInput = document.createElement("input");
  fileInput.type = "file"; fileInput.accept = ".json,application/json"; fileInput.hidden = true;
  document.body.appendChild(fileInput);
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const shapes = Array.isArray(data) ? data : data && (data.shapes || (data.model && data.model.shapes));
      if (!Array.isArray(shapes)) throw new Error("no shapes");
      insertShapes(shapes, data.name || file.name.replace(/\.(3d\.)?json$/i, ""));
    } catch (_) {
      flash("That file isn't a 3D model exported from the Arduino Lab.");
    }
  });

  // 256×192 JPEG of the current view (gizmos hidden) for Toolbox cards.
  function thumbnail() {
    gizmoLocal.visible = gizmoWorld.visible = outlines.visible = false;
    try { return ctx.snapshot(); } catch (_) { return null; } finally { gizmoLocal.visible = gizmoWorld.visible = outlines.visible = true; requestRender(); }
  }

  const api = async (url, body) => {
    const res = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok || !data || !data.success) throw new Error((data && data.message) || "Something went wrong — try again.");
    return data;
  };

  let toolbox = null;
  function openToolbox(startTab) {
    closeToolbox();
    toolbox = document.createElement("div");
    toolbox.className = "v3t-overlay";
    toolbox.innerHTML = `
      <div class="v3t-dialog" role="dialog" aria-label="3D Toolbox">
        <div class="v3t-head">
          <strong>🧰 Toolbox</strong>
          <span class="v3t-tabs">
            <button type="button" data-tab="public">Public models</button>
            <button type="button" data-tab="mine">My models</button>
            <button type="button" data-tab="save">⬆ Save to Toolbox</button>
          </span>
          <button type="button" class="v3t-close" data-close aria-label="Close">✕</button>
        </div>
        <div class="v3t-body"></div>
      </div>`;
    document.body.appendChild(toolbox);
    toolbox.addEventListener("click", onToolboxClick);
    toolbox.addEventListener("keydown", (e) => { if (e.key === "Escape") closeToolbox(); });
    showTab(startTab || "public");
  }
  function closeToolbox() { if (toolbox) { toolbox.remove(); toolbox = null; } }

  let tbTab = "public", tbQuery = "";
  async function showTab(tab) {
    tbTab = tab;
    if (!toolbox) return;
    toolbox.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
    const body = toolbox.querySelector(".v3t-body");
    if (tab === "save") {
      const n = selected.size;
      body.innerHTML = `
        <form class="v3t-save" data-save-form>
          <img class="v3t-preview" alt="Preview" src="${esc(thumbnail() || "")}">
          <label>Name <input name="name" maxlength="120" required placeholder="e.g. Smart bin with lid"></label>
          <label>Description <textarea name="description" maxlength="500" rows="2" placeholder="What is it, how to use it (optional)"></textarea></label>
          ${n ? `<label class="v3t-check"><input type="checkbox" name="selectionOnly" checked> Only the ${n} selected shape${n === 1 ? "" : "s"}</label>` : ""}
          <label class="v3t-check"><input type="checkbox" name="isPublic"> Public — everyone can find and insert it</label>
          <p class="v3t-note">Saved models keep every shape, colour, hole and group, so whoever inserts one can re-edit any part. Links to circuit parts are kept only where the other project has a matching part.</p>
          <button type="submit" class="v3d-btn v3b-primary">Save to Toolbox</button>
          <span class="v3t-msg" data-msg></span>
        </form>`;
      body.querySelector("[data-save-form]").addEventListener("submit", onSave);
      body.querySelector("input[name=name]").value = projectName().replace(/-/g, " ");
      return;
    }
    body.innerHTML = `
      <div class="v3t-search"><input type="search" placeholder="Search models…" value="${esc(tbQuery)}" data-search></div>
      <div class="v3t-grid" data-grid><p class="v3t-note">Loading…</p></div>`;
    const search = body.querySelector("[data-search]");
    let timer = null;
    search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { tbQuery = search.value.trim(); loadGrid(); }, 300); });
    loadGrid();
  }

  async function loadGrid() {
    if (!toolbox) return;
    const grid = toolbox.querySelector("[data-grid]");
    if (!grid) return;
    try {
      const { models } = await api(`/labs/arduino/models?scope=${tbTab === "mine" ? "mine" : "public"}&q=${encodeURIComponent(tbQuery)}`);
      if (!toolbox) return;
      if (!models.length) {
        grid.innerHTML = `<p class="v3t-note">${tbTab === "mine" ? "You haven't saved any models yet — use “⬆ Save to Toolbox”." : tbQuery ? "No public models match that search." : "No public models yet — save one of yours and tick Public to be the first!"}</p>`;
        return;
      }
      grid.innerHTML = models.map((m) => `
        <div class="v3t-card" data-id="${m.id}">
          <div class="v3t-thumb">${m.thumbnail ? `<img alt="" src="${esc(m.thumbnail)}">` : "<span>🧊</span>"}</div>
          <div class="v3t-name" title="${esc(m.description || "")}">${esc(m.name)}</div>
          <div class="v3t-meta">${m.mine ? (m.is_public ? "🌍 Public" : "🔒 Only you") : "by " + esc(m.owner_name || "a student")} · ⬇ ${m.downloads}</div>
          <div class="v3t-actions">
            <button type="button" class="v3d-btn v3b-primary" data-insert="${m.id}" data-name="${esc(m.name)}">Insert</button>
            ${m.mine ? `<button type="button" class="v3d-btn" data-visibility="${m.id}" data-public="${m.is_public ? 1 : 0}">${m.is_public ? "Make private" : "Make public"}</button>
            <button type="button" class="v3d-btn v3b-danger" data-delete="${m.id}">Delete</button>` : ""}
          </div>
        </div>`).join("");
    } catch (err) {
      grid.innerHTML = `<p class="v3t-note">${esc(err.message)}</p>`;
    }
  }

  async function onToolboxClick(e) {
    if (e.target === toolbox || e.target.closest("[data-close]")) return closeToolbox();
    const t = e.target.closest("button");
    if (!t) return;
    const d = t.dataset;
    try {
      if (d.tab) return showTab(d.tab);
      if (d.insert) {
        t.disabled = true;
        const { model: m } = await api(`/labs/arduino/models/${d.insert}`);
        closeToolbox();
        if (mode !== "edit") { mode = "edit"; testOffsets.clear(); }
        insertShapes(m.model && m.model.shapes, m.name);
      } else if (d.visibility) {
        await api(`/labs/arduino/models/${d.visibility}/visibility`, { isPublic: d.public !== "1" });
        loadGrid();
      } else if (d.delete) {
        if (!confirm("Delete this model from your Toolbox? Projects that already inserted it keep their copy.")) return;
        await api(`/labs/arduino/models/${d.delete}/delete`, {});
        loadGrid();
      }
    } catch (err) {
      t.disabled = false;
      alert(err.message);
    }
  }

  async function onSave(e) {
    e.preventDefault();
    const f = e.target;
    const msg = f.querySelector("[data-msg]");
    const only = f.selectionOnly && f.selectionOnly.checked;
    const shapes = only ? selectedShapes() : model.shapes;
    if (!shapes.length) { msg.textContent = "Add some shapes first."; return; }
    const btn = f.querySelector("button[type=submit]");
    btn.disabled = true; msg.textContent = "Saving…";
    try {
      await api("/labs/arduino/models", {
        name: f.name.value, description: f.description.value, isPublic: f.isPublic.checked,
        model: { version: 1, shapes: clone(shapes) }, thumbnail: f.querySelector(".v3t-preview").getAttribute("src") || null,
      });
      msg.textContent = "Saved ✓";
      setTimeout(() => showTab("mine"), 600);
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
    }
  }

  // ---------------- panel ----------------
  function compOptions(sel) {
    const labels = labelComponents();
    const opts = ['<option value="">— not linked —</option>'];
    for (const c of components()) {
      if (!MODES_BY_TAG[c.tag]) continue;
      opts.push(`<option value="${esc(c.id)}"${c.id === sel ? " selected" : ""}>${esc(labels.get(c.id) || c.tag)}</option>`);
    }
    return opts.join("");
  }
  // Hinge + "Linked to" (+ what it does, + turn axis) for a shape, or with
  // prefix "p" for the part being edited inside a group.
  function linkRows(sh, prefix) {
    const link = sh.link || {};
    const comp = getComp(link.comp);
    const isPart = prefix === "p";
    let modes = comp ? MODES_BY_TAG[comp.tag] || [] : [];
    if (isPart) modes = modes.filter((m) => m !== "target");
    const a = (name) => `data-${prefix}${name}`;
    const idleTarget = isPart && comp && link.mode === "target";
    return `
        <div class="v3b-row"><span>Hinge</span><select ${a("pivot")}>${Object.entries(PIVOTS).map(([k, p]) => `<option value="${k}"${k === (sh.pivot || "center") ? " selected" : ""}>${p.label}</option>`).join("")}</select></div>
        <div class="v3b-row"><span>Linked to</span><select ${a("link-comp")}>${compOptions(link.comp)}</select>
          ${idleTarget ? `<em>${MODE_LABELS.target}</em>`
            : modes.length > 1 ? `<select ${a("link-mode")}>${modes.map((m) => `<option value="${m}"${m === link.mode ? " selected" : ""}>${MODE_LABELS[m]}</option>`).join("")}</select>`
            : comp ? `<em>${MODE_LABELS[modes[0]] || ""}</em>` : ""}
        </div>
        ${idleTarget ? `<p class="v3b-tip">“The object it detects” is dragged in Test mode, which works on a whole shape only — this link is kept, and works again after Ungroup. Pick “is the sensor itself” to use this part as the sensor.</p>` : ""}
        ${comp && /^(servo|stepper|wheel|motor)$/.test(link.mode) ? `
        <div class="v3b-row"><span>Turns around</span>
          <select ${a("link-axis")}>${AXIS.map((x) => `<option value="${x}"${x === link.axis ? " selected" : ""}>${x.toUpperCase()} axis</option>`).join("")}</select>
          <label><input type="checkbox" ${a("link-rev")} ${link.reverse ? "checked" : ""}> reverse</label></div>` : ""}`;
  }
  // A new link for a shape/part from the "Linked to" picker.
  function linkFor(sh, compId, isPart) {
    const comp = getComp(compId);
    if (!comp) return null;
    let modes = MODES_BY_TAG[comp.tag] || [];
    if (isPart) modes = modes.filter((m) => m !== "target");
    const prev = sh.link || {};
    return { comp: comp.id, mode: modes.includes(prev.mode) ? prev.mode : modes[0], axis: prev.axis || (/back|front/.test(sh.pivot) ? "x" : "y"), reverse: !!prev.reverse };
  }
  const num = (f, i, v, step) => `<input type="number" class="v3b-${AXIS[i]}" step="${step || 1}" data-f="${f}" data-i="${i}" value="${esc(v)}" title="${"XYZ"[i]}">`;
  const xyzGrid = (src) => `
    <div class="v3b-grid">
      <span></span><em class="v3b-ax v3b-x">X</em><em class="v3b-ax v3b-y">Y</em><em class="v3b-ax v3b-z">Z</em>
      <span>Position (cm)</span>${num("pos", 0, src.pos[0], 0.5)}${num("pos", 1, src.pos[1], 0.5)}${num("pos", 2, src.pos[2], 0.5)}
      <span>Size (cm)</span>${num("size", 0, src.size[0], 0.5)}${num("size", 1, src.size[1], 0.5)}${num("size", 2, src.size[2], 0.5)}
      <span>Rotate (°)</span>${num("rot", 0, src.rot[0], 15)}${num("rot", 1, src.rot[1], 15)}${num("rot", 2, src.rot[2], 15)}
    </div>`;
  const dupRow = () => `
    <div class="v3b-row"><span>Duplicate</span>
      ${Object.entries(DIRS).map(([k, d]) => `<button type="button" class="v3d-btn" data-dup="${k}" title="Copy and place it ${k}">${d.label}</button>`).join("")}
      <label class="v3b-gap">gap <input type="number" step="0.5" min="0" data-gap value="${esc(dupGap)}"> cm</label>
    </div>`;

  // A part's numbers as you see them (the group may have been stretched).
  function partView(g) {
    const c = g.children[partIdx], k = scaleOf(g);
    return { pos: c.pos.map((v, i) => r1(v * k.getComponent(i))), size: c.size.map((v, i) => r1(v * k.getComponent(i))), rot: c.rot.slice() };
  }

  function renderPanel() {
    const s = single();
    const g = editingGroup();
    const shapeBtns = Object.entries(SHAPES).map(([t, d]) => `<button type="button" class="v3d-btn" data-add="${t}" title="Add a ${d.name.toLowerCase()}">${d.icon} ${d.name}</button>`).join("");
    let html = `
      <div class="v3b-row v3b-tools">
        <span class="v3b-modes">
          <button type="button" class="v3d-btn ${mode === "edit" ? "v3b-on" : ""}" data-mode="edit" title="Build and link shapes">✏️ Edit</button>
          <button type="button" class="v3d-btn ${mode === "test" ? "v3b-on" : ""}" data-mode="test" title="Drag the objects your sensors detect">▶ Test</button>
        </span>
        <span class="v3b-modes">
          <button type="button" class="v3d-btn" data-undo title="Undo (Ctrl+Z)">↶ Undo</button>
          <button type="button" class="v3d-btn" data-redo title="Redo (Ctrl+Y)">↷ Redo</button>
        </span>
        <label class="v3b-snap"><input type="checkbox" data-snap ${ctx.snap() ? "checked" : ""}> Snap 1 cm</label>
      </div>
      <div class="v3b-row v3b-files">
        <button type="button" class="v3d-btn v3b-primary" data-toolbox title="Your saved models and everyone's public models">🧰 Toolbox</button>
        <button type="button" class="v3d-btn" data-toolbox-save title="Save this model (or the selection) to your Toolbox">⬆ Save</button>
        <button type="button" class="v3d-btn" data-import title="Insert a model file (.json) exported from the Arduino Lab">⬇ Import</button>
        <select data-export title="Export ${selected.size ? "the selected shapes" : "the whole model"}">
          <option value="">⤓ Export…</option>
          <option value="json">Model file (.json) — re-import & edit</option>
          <option value="obj">OBJ + colours (.zip) — Blender</option>
          <option value="glb">GLB (.glb) — Blender, with colours</option>
          <option value="stl">STL (.stl) — 3D printing</option>
        </select>
        <button type="button" class="v3d-btn" data-example title="Replace the model with a smart-bin example">Example: bin</button>
        <button type="button" class="v3d-btn" data-example-car title="Replace the model with a robot car whose wheels are driven by your DC motors">Example: car</button>
        <button type="button" class="v3d-btn" data-clear title="Remove every shape">Clear</button>
      </div>`;
    if (mode === "edit") {
      html += `<div class="v3b-row v3b-shapes">${shapeBtns}</div>
      <div class="v3b-row v3b-gizmos"><span>Gizmos</span>
        <label class="v3b-snap"><input type="checkbox" data-gizmo="move" ${gizmoOn.move ? "checked" : ""}> ✥ Move arrows</label>
        <label class="v3b-snap"><input type="checkbox" data-gizmo="scale" ${gizmoOn.scale ? "checked" : ""}> ▣ Scale boxes</label>
        <label class="v3b-snap"><input type="checkbox" data-gizmo="rotate" ${gizmoOn.rotate ? "checked" : ""}> ⟳ Rotate rings</label>
      </div>`;
    }
    if (mode === "edit" && selected.size > 1) {
      html += `
      <div class="v3b-props">
        <div class="v3b-row"><strong>${selected.size} shapes selected</strong><span class="v3b-spacer"></span>
          <button type="button" class="v3d-btn v3b-primary" data-group title="Weld solids together and cut holes (Ctrl+G)">⧉ Group</button>
          <button type="button" class="v3d-btn v3b-danger" data-del>Delete</button></div>
        ${dupRow()}
        <p class="v3b-tip">Group welds the solids into one shape and cuts every <em>Hole</em> shape out of them. Each part keeps its colour, and you can still edit any part afterwards (double-click it).</p>
      </div>`;
    } else if (mode === "edit" && g) {
      const c = g.children[partIdx];
      html += `
      <div class="v3b-props v3b-partprops">
        <div class="v3b-row"><button type="button" class="v3d-btn" data-part-back>‹ Back to group</button>
          <strong>Part ${partIdx + 1}: ${esc(TYPE_NAMES[c.type] || c.type)}</strong></div>
        <div class="v3b-row">
          <span class="v3b-modes">
            <button type="button" class="v3d-btn ${!c.hole ? "v3b-on" : ""}" data-psolid>Solid</button>
            <button type="button" class="v3d-btn ${c.hole ? "v3b-on" : ""}" data-phole>Hole</button>
          </span>
          ${c.hole ? "" : `<input type="color" data-pcolor value="${esc(c.color)}" title="Part colour">`}
          ${isLivePart(c) ? `<label class="v3b-snap"><input type="checkbox" data-psee ${c.seeThrough ? "checked" : ""}> See-through</label>` : ""}
          <span class="v3b-spacer"></span>
          ${g.children.length > 1 ? `<button type="button" class="v3d-btn v3b-danger" data-pdel title="Remove this part from the group">Remove part</button>` : ""}
        </div>
        ${xyzGrid(partView(g))}
        ${c.hole ? `<p class="v3b-tip">Holes cut the group; link a solid part to make it move or light up.</p>` : linkRows(c, "p")}
        <p class="v3b-tip">Position is measured from the group's centre. A linked part keeps its own mesh so it can turn on its hinge or light up while the group stays put. Changes rebuild the group instantly — Undo works as usual.</p>
      </div>`;
    } else if (mode === "edit" && s) {
      html += `
      <div class="v3b-props">
        <div class="v3b-row"><strong>${esc(TYPE_NAMES[s.type] || s.type)}</strong>
          <span class="v3b-modes">
            <button type="button" class="v3d-btn ${!s.hole ? "v3b-on" : ""}" data-solid title="A normal solid shape">Solid</button>
            <button type="button" class="v3d-btn ${s.hole ? "v3b-on" : ""}" data-hole title="Cuts away whatever it overlaps once grouped">Hole</button>
          </span>
          ${s.hole ? "" : `<input type="color" data-color value="${esc(s.color)}" title="${s.type === "group" ? "Colour every part" : "Colour"}">
          <label class="v3b-snap"><input type="checkbox" data-see ${s.seeThrough ? "checked" : ""}> See-through</label>`}
          <span class="v3b-spacer"></span>
          ${s.type === "group" ? `<button type="button" class="v3d-btn" data-ungroup title="Back to separate shapes (Ctrl+Shift+G)">Ungroup</button>` : ""}
          <button type="button" class="v3d-btn v3b-danger" data-del title="Delete (Del)">Delete</button></div>
        ${xyzGrid(s)}
        ${s.type === "group" ? `<div class="v3b-row v3b-parts"><span>Parts</span>${s.children.map((c, i) => `<button type="button" class="v3d-btn v3b-chip" data-part="${i}" title="Edit this part"><i style="background:${c.hole ? "#9aa3ad" : esc(c.color)}"></i>${i + 1}. ${esc(TYPE_NAMES[c.type] || c.type)}${c.hole ? " (hole)" : ""}${c.link && getComp(c.link.comp) ? ` 🔗 ${esc(labelComponents().get(c.link.comp) || "")}` : ""}</button>`).join("")}</div>
        <p class="v3b-tip">Double-click a part in the view, or pick it here, to edit just that part. The colour box above recolours every part.</p>` : ""}
        ${dupRow()}
        ${linkRows(s, "")}
        ${s.hole ? `<p class="v3b-tip">This shape is a <em>Hole</em>: select it together with a solid (Shift+click) and press Group to cut it out.</p>` : ""}
      </div>`;
    } else if (mode === "edit") {
      html += `<p class="v3b-tip">${model.shapes.length
        ? "Click a shape to select it. Gizmos: <b style=\"color:#e03131\">X</b> <b style=\"color:#2f9e44\">Y</b> <b style=\"color:#1c7ed6\">Z</b> — <b>arrows</b> move, <b>boxes</b> scale (Shift = keep proportions), <b>rings</b> rotate. Keys: arrows nudge, Ctrl+↑/↓ lift, Del delete, Ctrl+D duplicate, Ctrl+G group."
        : "Add shapes above, insert one from the 🧰 Toolbox, then link shapes to parts of your circuit — or start from “Example: bin”."}</p>`;
    } else {
      html += `<p class="v3b-tip">Test mode: drag the objects your sensors detect. Run your sketch and watch the linked shapes move and light up. Positions reset when you go back to Edit.</p>`;
    }
    panel.innerHTML = html;
    renderStatus();
  }

  function renderPanelValues() {
    const g = editingGroup();
    const src = g ? partView(g) : single();
    if (!src) return;
    panel.querySelectorAll("input[data-f]").forEach((inp) => {
      const v = src[inp.dataset.f][Number(inp.dataset.i)];
      if (document.activeElement !== inp) inp.value = v;
    });
  }

  function renderStatus() {
    const problems = [];
    const linked = model.shapes.flatMap((s) => [s, ...(s.type === "group" ? s.children : [])]).filter((x) => x.link);
    for (const s of model.shapes) {
      if (s.link && s.link.mode === "target" && !linked.some((x) => x.link.comp === s.link.comp && x.link.mode === "sensor")) {
        problems.push("a shape is linked as what the " + (labelComponents().get(s.link.comp) || "sensor") + " detects, but no shape is marked as that sensor itself");
      }
    }
    if (linked.some((x) => !getComp(x.link.comp))) problems.push("a shape is linked to a part that's no longer in your circuit");
    statusEl.className = "v3d-status" + (problems.length ? " v3d-status--warn" : "");
    statusEl.textContent = problems.length ? "Heads up: " + [...new Set(problems)].join("; ") + "." : "";
  }

  // Applies a change to the part being edited, then rebuilds its group.
  function editPart(fn) {
    const g = editingGroup();
    if (!g) return;
    before();
    fn(g.children[partIdx], g);
    if (!refitGroup(g)) { flash("Nothing would be left after cutting the holes — undoing."); bridge.undo(); return; }
    rebuildNode(g);
    after(); rebuildGizmo(); renderPanel();
  }
  const recolorAll = (shape, color) => { (shape.children || []).forEach((c) => { if (!c.hole) c.color = color; recolorAll(c, color); }); };

  panel.addEventListener("click", (e) => {
    const t = e.target.closest("button, input[type=checkbox]");
    if (!t) return;
    const d = t.dataset;
    if (d.add) return addShape(d.add);
    if (d.mode) { mode = d.mode; if (mode === "edit") testOffsets.clear(); partIdx = null; rebuildGizmo(); renderPanel(); requestRender(); return; }
    if ("undo" in d) return bridge.undo();
    if ("redo" in d) return bridge.redo();
    if ("snap" in d) return ctx.setSnap(t.checked);
    if (d.gizmo) { gizmoOn[d.gizmo] = t.checked; try { localStorage.setItem(GIZMO_KEY, JSON.stringify(gizmoOn)); } catch (_) {} rebuildGizmo(); return; }
    if ("toolbox" in d) return openToolbox("public");
    if ("toolboxSave" in d) return openToolbox("save");
    if ("import" in d) return fileInput.click();
    if ("exampleCar" in d) {
      if (model.shapes.length && !confirm("Replace your current 3D model with the robot-car example?")) return;
      before(); model = carExample(components()); selectOnly(null); after(); rebuildAll();
      ctx.frame(new THREE.Vector3(0, 4, 18), 75); // room to watch it drive off
      return;
    }
    if ("example" in d) {
      if (model.shapes.length && !confirm("Replace your current 3D model with the smart-bin example?")) return;
      before(); model = smartBinExample(components()); selectOnly(null); after(); rebuildAll(); return;
    }
    if ("clear" in d) {
      if (!model.shapes.length || !confirm("Remove every shape from your 3D model?")) return;
      before(); model = { version: 1, shapes: [] }; selectOnly(null); after(); rebuildAll(); return;
    }
    if (d.dup) return duplicate(d.dup);
    if ("group" in d) return groupSelected();
    if ("ungroup" in d) return ungroupSelected();
    if ("del" in d) return deleteSelected();
    if (d.part !== undefined) { partIdx = Number(d.part); rebuildGizmo(); renderPanel(); return; }
    if ("partBack" in d) { partIdx = null; rebuildGizmo(); renderPanel(); return; }
    if ("psolid" in d || "phole" in d) {
      const hole = "phole" in d;
      const g = editingGroup();
      if (!g || !!g.children[partIdx].hole === hole) return;
      if (hole && g.children.filter((c, i) => i !== partIdx && !c.hole).length === 0) { flash("A group needs at least one solid part."); return; }
      return editPart((c) => { c.hole = hole; });
    }
    if ("pdel" in d) {
      const g = editingGroup();
      if (!g) return;
      const rest = g.children.filter((_, i) => i !== partIdx);
      if (!rest.some((c) => !c.hole)) { flash("A group needs at least one solid part."); return; }
      const idx = partIdx;
      partIdx = 0;
      before();
      g.children.splice(idx, 1);
      partIdx = null;
      refitGroup(g); rebuildNode(g);
      after(); rebuildGizmo(); renderPanel();
      return;
    }
    if ("psee" in d) return editPart((c) => { c.seeThrough = t.checked; });
    if ("plinkRev" in d) return editPart((c) => { if (c.link) c.link.reverse = t.checked; });
    const s = single();
    if (!s) return;
    if ("solid" in d || "hole" in d) {
      const hole = "hole" in d;
      if (!!s.hole === hole) return;
      before(); s.hole = hole; styleMaterial(s, nodes.get(s.id).mat); nodes.get(s.id).mesh.castShadow = !hole; after(); renderPanel();
    } else if ("see" in d) {
      before(); s.seeThrough = t.checked; styleMaterial(s, nodes.get(s.id).mat); after();
    } else if ("linkRev" in d) {
      before(); s.link.reverse = t.checked; after();
    }
  });

  panel.addEventListener("change", (e) => {
    const t = e.target;
    if (t.hasAttribute("data-gap")) { dupGap = Math.max(0, Number(t.value) || 0); return; }
    if (t.hasAttribute("data-export")) { const k = t.value; t.value = ""; if (k) doExport(k); return; }
    const g = editingGroup();
    if (g) {
      if (t.dataset.f) {
        const v = Number(t.value);
        if (!Number.isFinite(v)) return;
        const f = t.dataset.f, i = Number(t.dataset.i), k = scaleOf(g).getComponent(i);
        editPart((c) => {
          if (f === "rot") c.rot[i] = Math.max(-360, Math.min(360, v));
          else if (f === "size") c.size[i] = Math.max(0.5, Math.min(500, v)) / k;
          else c.pos[i] = Math.max(-1000, Math.min(1000, v)) / k;
        });
      } else if (t.hasAttribute("data-pcolor")) {
        editPart((c) => { c.color = t.value; });
      } else if (t.hasAttribute("data-ppivot")) {
        editPart((c) => { c.pivot = t.value; });
      } else if (t.hasAttribute("data-plink-comp")) {
        feedState.delete(g.id);
        editPart((c) => { c.link = linkFor(c, t.value, true); });
      } else if (t.hasAttribute("data-plink-mode")) {
        editPart((c) => { if (c.link) c.link.mode = t.value; });
      } else if (t.hasAttribute("data-plink-axis")) {
        editPart((c) => { if (c.link) c.link.axis = t.value; });
      }
      return;
    }
    const s = single();
    if (!s) return;
    if (t.dataset.f) {
      const v = Number(t.value);
      if (!Number.isFinite(v)) return;
      before();
      s[t.dataset.f][Number(t.dataset.i)] = t.dataset.f === "size" ? Math.max(0.5, Math.min(500, v)) : Math.max(-1000, Math.min(1000, v));
      after(); rebuildGizmo();
    } else if (t.hasAttribute("data-color")) {
      before(); s.color = t.value;
      if (s.type === "group") { recolorAll(s, t.value); rebuildNode(s); rebuildGizmo(); renderPanel(); }
      else styleMaterial(s, nodes.get(s.id).mat);
      after();
    } else if (t.hasAttribute("data-pivot")) {
      before(); s.pivot = t.value; after();
    } else if (t.hasAttribute("data-link-comp")) {
      before();
      s.link = linkFor(s, t.value, false);
      feedState.delete(s.id); after(); renderPanel();
    } else if (t.hasAttribute("data-link-mode")) {
      before(); s.link.mode = t.value; feedState.delete(s.id); after(); renderPanel();
    } else if (t.hasAttribute("data-link-axis")) {
      before(); s.link.axis = t.value; after();
    }
  });
  panel.addEventListener("input", (e) => {
    if (!e.target.hasAttribute("data-color")) return;
    const s = single();
    if (s && s.type !== "group") { s.color = e.target.value; styleMaterial(s, nodes.get(s.id).mat); requestRender(); }
  });

  // Project load / undo / redo: reload the model (and forget what we last
  // fed each sensor, so a restored reading isn't mistaken for a slider move).
  const onRestored = () => {
    model = bridge.getModel() || { version: 1, shapes: [] };
    testOffsets.clear(); feedState.clear();
    const g = single();
    if (partIdx !== null && !(g && g.type === "group" && g.children[partIdx])) partIdx = null;
    rebuildAll();
  };
  window.addEventListener("arduino3d-model-restored", onRestored);

  rebuildAll();
  // Read-only handles for automated UI tests (projecting handles to screen).
  canvas._v3b = { camera, handles, nodes, selected, get partIdx() { return partIdx; }, exportItems, insertShapes, car, rig };

  return {
    tick,
    // Hide gizmos/outlines for a clean screenshot.
    setOverlays(visible) { gizmoLocal.visible = gizmoWorld.visible = outlines.visible = !!visible; },
    componentsChanged() { if (mode === "edit") renderPanel(); else renderStatus(); },
    dispose() {
      window.removeEventListener("arduino3d-model-restored", onRestored);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("dblclick", dbl);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("contextmenu", noMenu);
      canvas.removeEventListener("keydown", keydown);
      camBar.remove(); help.remove(); fileInput.remove(); closeToolbox();
      clearGizmo();
      for (const id of [...nodes.keys()]) removeNode(id);
      Object.values(geos).forEach((g) => g.dispose());
    },
  };
}

// public/labs/js/arduino3dBuilder.js — "My Model" builder for the Arduino
// Lab's 3D View (mounted by arduino3d.js). A Tinkercad-style workflow:
//
//   * Shapes on a workplane: drag to slide, ↑ arrow handle to lift,
//     corner handles to resize width/depth (Shift = keep proportions),
//     top handle for height, rings to rotate (15° snaps, Shift = 1°).
//   * Solid / Hole per shape, then Group: solids weld together and holes
//     cut away (real CSG, see arduino3dCsg.js). Ungroup takes it apart.
//   * See-through shapes, directional duplicate, multi-select (Shift+click).
//   * Right-drag / Shift+drag to pan, wheel to zoom, camera buttons.
//   * LINK any shape to a circuit part (servo/stepper rotate it, LEDs light
//     it, buzzer pulses it, ultrasonic/PIR: it's the sensor or the object
//     detected) — it reacts to the student's running sketch.
//   * Every edit goes through the lab's own undo/redo (the model is part of
//     the circuit snapshot — ArduinoLabBridge.getModel/setModel).
//
// Like every other 3D scene, nothing here simulates: it reads the live
// state the simulator writes onto each part, and feeds sensor inputs the
// same way the circuit toolbar's slider/toggle does.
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
const DIRS = {
  up: { label: "↑ Up", axis: 1, sign: 1 },
  down: { label: "↓ Down", axis: 1, sign: -1 },
  left: { label: "← Left", axis: 0, sign: -1 },
  right: { label: "→ Right", axis: 0, sign: 1 },
  back: { label: "↗ Back", axis: 2, sign: -1 },
  front: { label: "↙ Front", axis: 2, sign: 1 },
};
const LED_COLORS = { red: 0xff2020, green: 0x20ff50, blue: 0x2080ff, yellow: 0xffe020, orange: 0xff8a20, white: 0xffffff, purple: 0xb040ff };
const PIR_RANGE_CM = 100;
const HOLE_COLOR = 0x9aa3ad;

let uid = 0;
const newId = () => "s" + Date.now().toString(36) + (uid++).toString(36);
const deg = (d) => (d * Math.PI) / 180;
const r1 = (v) => Math.round(v * 10) / 10;
const clone = (o) => JSON.parse(JSON.stringify(o));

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

export function mountBuilder(ctx) {
  const { THREE, scene, camera, canvas, panel, statusEl, hudEl, bridge, labelComponents, requestRender, orbit, zoom, pan } = ctx;
  const components = () => bridge.getComponents();
  const getComp = (id) => (id ? components().find((c) => c.id === id) : null);

  let model = bridge.getModel() || { version: 1, shapes: [] };
  const selected = new Set();
  let mode = "edit";
  let dupGap = 1;
  let dragInfo = ""; // live "W×D×H" / angle readout while dragging a handle
  const testOffsets = new Map();
  const nodes = new Map(); // id -> { group, mesh, mat, ownGeo }
  const feedState = new Map();

  // ---------------- workplane ----------------
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0xeaf4fb, roughness: 1 }));
  plane.rotation.x = -Math.PI / 2; plane.position.y = -0.05; plane.receiveShadow = true;
  scene.add(plane);
  const grid = new THREE.GridHelper(200, 20, 0x74b0d8, 0xb9d9ee); grid.position.y = 0.02; scene.add(grid);
  const fine = new THREE.GridHelper(200, 200, 0xd6e9f5, 0xd6e9f5); fine.position.y = 0.01; scene.add(fine);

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

  const scaleOf = (s) => (s.type === "group" && s.baseSize
    ? new THREE.Vector3(s.size[0] / s.baseSize[0], s.size[1] / s.baseSize[1], s.size[2] / s.baseSize[2])
    : new THREE.Vector3(...s.size));
  const quatOf = (s) => new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(s.rot[0]), deg(s.rot[1]), deg(s.rot[2])));
  const localMatrix = (s) => new THREE.Matrix4().compose(new THREE.Vector3(...s.pos), quatOf(s), scaleOf(s));

  // A group's geometry: union of its solid children minus its holes,
  // recursively (a child can itself be a group, and a whole group can be a
  // hole inside a bigger group).
  function groupGeometry(s) {
    const parts = s.children.map((c) => ({
      geometry: c.type === "group" ? groupGeometry(c) : geos[c.type] || geos.box,
      matrix: localMatrix(c),
      hole: !!c.hole,
    }));
    const g = combine(THREE, parts);
    parts.forEach((p) => { if (!Object.values(geos).includes(p.geometry)) p.geometry.dispose(); });
    return g;
  }

  function styleMaterial(s, mat) {
    if (s.hole) {
      mat.color.setHex(HOLE_COLOR); mat.transparent = true; mat.opacity = 0.35; mat.depthWrite = false;
    } else {
      mat.color.set(s.color); mat.transparent = !!s.seeThrough; mat.opacity = s.seeThrough ? 0.4 : 1; mat.depthWrite = !s.seeThrough;
    }
    mat.needsUpdate = true;
  }

  function buildNode(s) {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, side: THREE.DoubleSide });
    styleMaterial(s, mat);
    const ownGeo = s.type === "group" ? groupGeometry(s) : null;
    const mesh = new THREE.Mesh(ownGeo || geos[s.type] || geos.box, mat);
    mesh.castShadow = !s.hole; mesh.receiveShadow = true;
    mesh.userData.shapeId = s.id;
    const group = new THREE.Group();
    group.add(mesh);
    scene.add(group);
    nodes.set(s.id, { group, mesh, mat, ownGeo });
    applyShape(s);
  }
  function removeNode(id) {
    const n = nodes.get(id);
    if (!n) return;
    scene.remove(n.group); n.mat.dispose(); if (n.ownGeo) n.ownGeo.dispose();
    nodes.delete(id);
  }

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
  }

  function rebuildAll() {
    for (const id of [...nodes.keys()]) removeNode(id);
    for (const s of model.shapes) buildNode(s);
    for (const id of [...selected]) if (!shapeById(id)) selected.delete(id);
    rebuildGizmo(); renderPanel(); requestRender();
  }
  const shapeById = (id) => model.shapes.find((s) => s.id === id);
  const selectedShapes = () => [...selected].map(shapeById).filter(Boolean);
  const single = () => (selected.size === 1 ? shapeById([...selected][0]) : null);

  // Undo point BEFORE a change (call once per edit), then save after it.
  const before = () => bridge.setModel(model, true);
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
      box.union(new THREE.Box3().setFromObject(n.mesh));
      if (saved) testOffsets.set(s.id, saved);
    }
    return box;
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
    selected.clear(); selected.add(s.id);
    after(); rebuildGizmo(); renderPanel();
  }

  function deleteSelected() {
    if (!selected.size) return;
    before();
    for (const id of selected) removeNode(id);
    model.shapes = model.shapes.filter((s) => !selected.has(s.id));
    selected.clear();
    after(); rebuildGizmo(); renderPanel();
  }

  // Copies the selection and places the copies touching-plus-gap in the
  // chosen direction (based on the selection's real outer size).
  function duplicate(dirKey) {
    const shapes = selectedShapes();
    if (!shapes.length) return;
    const dir = DIRS[dirKey] || DIRS.right;
    const box = restingBox(shapes);
    const extent = box.max.getComponent(dir.axis) - box.min.getComponent(dir.axis);
    const delta = (extent + Number(dupGap || 0)) * dir.sign;
    before();
    selected.clear();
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
      k.pos = [r1(k.pos[0] - c.x), r1(k.pos[1] - c.y), r1(k.pos[2] - c.z)];
      return k;
    });
    const g = { id: newId(), type: "group", color: (shapes.find((s) => !s.hole) || shapes[0]).color, pos: [c.x, c.y, c.z], size: [1, 1, 1], baseSize: [1, 1, 1], rot: [0, 0, 0], pivot: "center", link: null, hole: false, seeThrough: false, children };
    // Re-centre on the CSG result's real bounds (holes sticking out of the
    // solid don't count), so resize handles hug what you actually see.
    const geo = groupGeometry(g);
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    geo.dispose();
    if (!bb || bb.isEmpty()) { flash("Nothing would be left after cutting the holes."); return; }
    const gc = bb.getCenter(new THREE.Vector3()), gs = bb.getSize(new THREE.Vector3());
    g.children.forEach((k) => { k.pos = [k.pos[0] - gc.x, k.pos[1] - gc.y, k.pos[2] - gc.z]; });
    g.pos = [r1(c.x + gc.x), r1(c.y + gc.y), r1(c.z + gc.z)];
    g.size = [r1(gs.x), r1(gs.y), r1(gs.z)];
    g.baseSize = [gs.x, gs.y, gs.z];
    before();
    for (const s of shapes) removeNode(s.id);
    model.shapes = model.shapes.filter((s) => !selected.has(s.id));
    model.shapes.push(g); buildNode(g);
    selected.clear(); selected.add(g.id);
    after(); rebuildGizmo(); renderPanel();
  }

  function ungroupSelected() {
    const g = single();
    if (!g || g.type !== "group") return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(...g.pos), quatOf(g), new THREE.Vector3(1, 1, 1));
    const k = scaleOf(g);
    before();
    removeNode(g.id);
    model.shapes = model.shapes.filter((s) => s.id !== g.id);
    selected.clear();
    for (const child of g.children) {
      const c = clone(child);
      const local = new THREE.Vector3(...c.pos).multiply(k);
      const world = local.applyMatrix4(M);
      const q = quatOf(g).multiply(quatOf(c));
      const e = new THREE.Euler().setFromQuaternion(q);
      c.pos = [r1(world.x), r1(world.y), r1(world.z)];
      c.rot = [r1(THREE.MathUtils.radToDeg(e.x)), r1(THREE.MathUtils.radToDeg(e.y)), r1(THREE.MathUtils.radToDeg(e.z))];
      c.size = [r1(c.size[0] * k.x), r1(c.size[1] * k.y), r1(c.size[2] * k.z)];
      if (c.type === "group" && c.baseSize) { /* nested group: its own baseSize stays, size scaled above */ }
      model.shapes.push(c); buildNode(c); selected.add(c.id);
    }
    after(); rebuildGizmo(); renderPanel();
  }

  // ---------------- gizmo (handles) ----------------
  const gizmoLocal = new THREE.Group();  // follows the shape's own rotation: outline, resize handles
  const gizmoWorld = new THREE.Group();  // world-aligned: lift arrow, rotation rings
  scene.add(gizmoLocal, gizmoWorld);
  const handleMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
  const handleEdgeMat = new THREE.MeshBasicMaterial({ color: 0x1b5fa8, depthTest: false });
  const handles = []; // meshes with userData.handle

  function clearGizmo() {
    for (const g of [gizmoLocal, gizmoWorld]) {
      while (g.children.length) {
        const c = g.children.pop();
        c.traverse((n) => { if (n.geometry) n.geometry.dispose(); if (n.material && n.material !== handleMat && n.material !== handleEdgeMat) n.material.dispose(); });
      }
    }
    handles.length = 0;
  }

  function addHandle(parent, geo, mat, info, pos) {
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 999;
    m.position.copy(pos);
    m.userData.handle = info;
    parent.add(m);
    handles.push(m);
    return m;
  }

  function rebuildGizmo() {
    clearGizmo();
    const s = single();
    // Multi-selection: just outline each.
    for (const sh of selectedShapes()) {
      const n = nodes.get(sh.id);
      if (!n) continue;
      const helper = new THREE.BoxHelper(n.mesh, 0xff9f1c);
      helper.material.depthTest = false; helper.renderOrder = 998;
      helper.userData.followId = sh.id;
      gizmoWorld.add(helper);
    }
    if (!s || mode !== "edit") { requestRender(); return; }
    const cube = new THREE.BoxGeometry(1, 1, 1);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const h = addHandle(gizmoLocal, cube.clone(), handleMat, { type: "corner", sx, sz }, new THREE.Vector3());
      const edge = new THREE.Mesh(new THREE.BoxGeometry(1.25, 1.25, 1.25), handleEdgeMat); edge.renderOrder = 998; h.add(edge);
    }
    const top = addHandle(gizmoLocal, cube.clone(), handleMat, { type: "height" }, new THREE.Vector3());
    const topEdge = new THREE.Mesh(new THREE.BoxGeometry(1.25, 1.25, 1.25), handleEdgeMat); topEdge.renderOrder = 998; top.add(topEdge);
    addHandle(gizmoWorld, new THREE.ConeGeometry(0.6, 1.6, 20), new THREE.MeshBasicMaterial({ color: 0x222222, depthTest: false }), { type: "lift" }, new THREE.Vector3());
    const ringColors = { x: 0xe03131, y: 0x1c7ed6, z: 0x2f9e44 };
    for (const axis of ["x", "y", "z"]) {
      const ring = addHandle(gizmoWorld, new THREE.TorusGeometry(1, 0.035, 8, 64), new THREE.MeshBasicMaterial({ color: ringColors[axis], depthTest: false, transparent: true, opacity: 0.85 }), { type: "rotate", axis }, new THREE.Vector3());
      if (axis === "x") ring.rotation.y = Math.PI / 2;
      if (axis === "y") ring.rotation.x = Math.PI / 2;
      // A fatter invisible copy makes the thin ring easy to grab.
      const grab = new THREE.Mesh(new THREE.TorusGeometry(1, 0.12, 6, 48), new THREE.MeshBasicMaterial({ visible: false }));
      grab.userData.handle = ring.userData.handle; ring.add(grab); handles.push(grab);
    }
    positionGizmo();
    requestRender();
  }

  // Keeps handles on the selected shape and a constant size on screen.
  function positionGizmo() {
    for (const h of gizmoWorld.children) {
      if (h.userData.followId) { const n = nodes.get(h.userData.followId); if (n) h.setFromObject(n.mesh); }
    }
    const s = single();
    if (!s || mode !== "edit" || !handles.length) return;
    const center = new THREE.Vector3(...s.pos);
    const q = quatOf(s);
    const [w, h, d] = s.size;
    const px = camera.position.distanceTo(center) * 0.012;
    gizmoLocal.position.copy(center); gizmoLocal.quaternion.copy(q);
    gizmoWorld.position.copy(center);
    // Rings sit outside the box's corners so they never cover the squares.
    const radius = 0.5 * Math.hypot(w, h, d) + 4 * px;
    // World-space top of the shape (for the lift arrow).
    const n = nodes.get(s.id);
    const wb = n ? new THREE.Box3().setFromObject(n.mesh) : null;
    for (const m of handles) {
      const info = m.userData.handle;
      if (m.parent !== gizmoLocal && m.parent !== gizmoWorld) continue; // grab helpers ride on their ring
      if (info.type === "corner") { m.position.set(info.sx * w / 2, -h / 2, info.sz * d / 2); m.scale.setScalar(px); }
      else if (info.type === "height") { m.position.set(0, h / 2, 0); m.scale.setScalar(px); }
      else if (info.type === "lift") { m.position.set(0, (wb ? wb.max.y - center.y : h / 2) + 4 * px, 0); m.scale.setScalar(px * 1.4); }
      else if (info.type === "rotate") { m.scale.setScalar(radius); }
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
      // While a shape is being edited, show it at rest so handles line up.
      const editing = drag && drag.shape === s && mode === "edit";
      if (comp && !editing) {
        if (link.mode === "servo" || link.mode === "stepper") {
          const target = (Number(comp.el.angle) || 0) * (link.reverse ? -1 : 1);
          node.anim = node.anim === undefined ? target : node.anim + (target - node.anim) * 0.3;
          if (Math.abs(target - node.anim) < 0.05) node.anim = target; else animating = true;
          const axis = new THREE.Vector3(link.axis === "x" ? 1 : 0, link.axis === "y" ? 1 : 0, link.axis === "z" ? 1 : 0);
          animQuat = new THREE.Quaternion().setFromAxisAngle(axis, deg(node.anim));
          key += s.id + ":" + r1(node.anim) + ";";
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
      else { node.mat.emissive.setHex(0); if (!s.hole) node.mat.color.set(s.color); }
    }
    if (key !== lastKey) { lastKey = key; requestRender(); }
    positionGizmo();
    renderHud();
    return animating;
  }

  function feedTarget(s, comp) {
    const sensorShape = model.shapes.find((x) => x.link && x.link.comp === comp.id && x.link.mode === "sensor");
    const fs = feedState.get(s.id) || {};
    feedState.set(s.id, fs);
    const name = labelComponents().get(comp.id) || "Sensor";
    if (!sensorShape) { hud.push(name + ": mark a shape as the sensor"); return; }
    const a = nodes.get(s.id), b = nodes.get(sensorShape.id);
    if (!a || !b) return;
    if (fs.lastFed !== undefined) {
      const changed = comp.tag === "wokwi-hc-sr04" ? comp.sensorValue !== fs.lastFed : !!comp.sensorTriggered !== fs.lastFed;
      if (changed && !fs.dragging) fs.toolbarOwned = true;
    }
    const cm = boxGapCm(a.mesh, b.mesh);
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
  function flash(msg) { flashMsg = msg; flashUntil = performance.now() + 4000; renderHud(); }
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
    // Squares and the arrow win over a ring that happens to pass behind them.
    const h = hits.find((x) => x.object.userData.handle.type !== "rotate") || hits[0];
    return h ? h.object.userData.handle : null;
  }
  function pickShape(e) {
    setRay(e);
    const h = ray.intersectObjects([...nodes.values()].map((n) => n.mesh), false)[0];
    return h ? shapeById(h.object.userData.shapeId) : null;
  }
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
    if (info.type === "corner") {
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      const handleWorld = new THREE.Vector3(info.sx * s.size[0] / 2, -s.size[1] / 2, info.sz * s.size[2] / 2).applyQuaternion(q).add(center);
      dragPlane.setFromNormalAndCoplanarPoint(up, handleWorld);
    } else if (info.type === "height") {
      drag.axis = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    } else if (info.type === "lift") {
      drag.axis = new THREE.Vector3(0, 1, 0);
      drag.t0 = lineParam(e, center, drag.axis);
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
    const qi = q0.clone().invert();
    if (info.type === "corner") {
      const p = planePoint(e);
      if (!p) return;
      const local = p.clone().sub(center0).applyQuaternion(qi);
      const ox = -info.sx * size0[0] / 2, oz = -info.sz * size0[2] / 2;
      let w = Math.max(0.5, snapV(info.sx * (local.x - ox)));
      let d = Math.max(0.5, snapV(info.sz * (local.z - oz)));
      let h = size0[1];
      if (e.shiftKey) { // keep proportions
        const k = Math.max(w / size0[0], d / size0[2]);
        w = r1(size0[0] * k); d = r1(size0[2] * k); h = r1(size0[1] * k);
      }
      const offLocal = new THREE.Vector3(ox + info.sx * w / 2, (h - size0[1]) / 2, oz + info.sz * d / 2);
      const c = offLocal.applyQuaternion(q0).add(center0);
      s.size = [w, h, d]; s.pos = [r1(c.x), r1(c.y), r1(c.z)];
      dragInfo = `Size  W ${w} × D ${d} × H ${h} cm` + (e.shiftKey ? "  (proportional)" : "  —  hold Shift to keep proportions");
    } else if (info.type === "height") {
      const bottom = center0.clone().add(drag.axis.clone().multiplyScalar(-size0[1] / 2));
      const h = Math.max(0.5, snapV(lineParam(e, bottom, drag.axis)));
      const c = bottom.clone().add(drag.axis.clone().multiplyScalar(h / 2));
      s.size = [size0[0], h, size0[2]]; s.pos = [r1(c.x), r1(c.y), r1(c.z)];
      dragInfo = `Height ${h} cm`;
    } else if (info.type === "lift") {
      const dy = lineParam(e, center0, drag.axis) - drag.t0;
      s.pos = [drag.pos0[0], snapV(drag.pos0[1] + dy), drag.pos0[2]];
      const n = nodes.get(s.id);
      const bottom = n ? r1(new THREE.Box3().setFromObject(n.mesh).min.y) : 0;
      dragInfo = `Lift  bottom at ${bottom} cm above the workplane`;
    } else if (info.type === "rotate") {
      const p = planePoint(e);
      if (!p) return;
      const a = Math.atan2(p.clone().sub(center0).dot(drag.v), p.clone().sub(center0).dot(drag.u));
      const step = e.shiftKey ? 1 : 15;
      const delta = Math.round(THREE.MathUtils.radToDeg(a - drag.a0) / step) * step;
      const q = new THREE.Quaternion().setFromAxisAngle(drag.axis, deg(delta)).multiply(q0);
      const eu = new THREE.Euler().setFromQuaternion(q);
      s.rot = [r1(THREE.MathUtils.radToDeg(eu.x)), r1(THREE.MathUtils.radToDeg(eu.y)), r1(THREE.MathUtils.radToDeg(eu.z))];
      dragInfo = `Rotate ${info.axis.toUpperCase()}  ${delta > 0 ? "+" : ""}${delta}°` + (e.shiftKey ? "" : "  —  hold Shift for 1° steps");
    }
    renderPanelValues();
    requestRender();
  }

  const down = (e) => {
    canvas.focus({ preventScroll: true });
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
        if (e.shiftKey) { selected.has(s.id) ? selected.delete(s.id) : selected.add(s.id); rebuildGizmo(); renderPanel(); pointerMode = "none"; return; }
        if (!selected.has(s.id)) { selected.clear(); selected.add(s.id); rebuildGizmo(); renderPanel(); }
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
      canvas.style.cursor = overHandle ? (overHandle.type === "rotate" ? "alias" : overHandle.type === "lift" ? "ns-resize" : "nwse-resize")
        : s && (mode === "edit" || (s.link && s.link.mode === "target")) ? "grab" : "default";
    }
    lastX = e.clientX; lastY = e.clientY;
  };
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size) return;
    if (pointerMode === "orbit" && mode === "edit" && Math.hypot(e.clientX - downX, e.clientY - downY) < 4 && selected.size) {
      selected.clear(); rebuildGizmo(); renderPanel();
    }
    if (drag) {
      const fs = feedState.get(drag.shape.id); if (fs) fs.dragging = false;
      if (drag.recorded) after();
      if (drag.kind === "handle") rebuildGizmo();
    }
    drag = null; pointerMode = null; dragInfo = ""; canvas.style.cursor = "default";
    requestRender();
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
    else if (k === "Escape") { selected.clear(); rebuildGizmo(); renderPanel(); }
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
  help.textContent = "Drag: move · Right-drag / Shift+drag: pan · Wheel: zoom · Shift+click: multi-select";
  canvas.parentElement.appendChild(help);

  // ---------------- panel ----------------
  function compOptions(sel) {
    const labels = labelComponents();
    const opts = ['<option value="">— not linked —</option>'];
    for (const c of components()) {
      if (!MODES_BY_TAG[c.tag]) continue;
      opts.push(`<option value="${c.id}"${c.id === sel ? " selected" : ""}>${labels.get(c.id) || c.tag}</option>`);
    }
    return opts.join("");
  }
  const esc = (v) => String(v).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  const num = (f, i, v, step) => `<input type="number" step="${step || 1}" data-f="${f}" data-i="${i}" value="${esc(v)}">`;
  const dupRow = () => `
    <div class="v3b-row"><span>Duplicate</span>
      ${Object.entries(DIRS).map(([k, d]) => `<button type="button" class="v3d-btn" data-dup="${k}" title="Copy and place it ${k}">${d.label}</button>`).join("")}
      <label class="v3b-gap">gap <input type="number" step="0.5" min="0" data-gap value="${esc(dupGap)}"> cm</label>
    </div>`;

  function renderPanel() {
    const s = single();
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
        <button type="button" class="v3d-btn" data-example title="Replace the model with a smart-bin example">Example: bin</button>
        <button type="button" class="v3d-btn" data-clear title="Remove every shape">Clear</button>
      </div>`;
    if (mode === "edit") html += `<div class="v3b-row v3b-shapes">${shapeBtns}</div>`;
    if (mode === "edit" && selected.size > 1) {
      html += `
      <div class="v3b-props">
        <div class="v3b-row"><strong>${selected.size} shapes selected</strong><span class="v3b-spacer"></span>
          <button type="button" class="v3d-btn v3b-primary" data-group title="Weld solids together and cut holes (Ctrl+G)">⧉ Group</button>
          <button type="button" class="v3d-btn v3b-danger" data-del>Delete</button></div>
        ${dupRow()}
        <p class="v3b-tip">Group welds the solids into one shape and cuts every <em>Hole</em> shape out of them. Set a shape to <em>Hole</em> first to make it cut.</p>
      </div>`;
    } else if (mode === "edit" && s) {
      const link = s.link || {};
      const comp = getComp(link.comp);
      const modes = comp ? MODES_BY_TAG[comp.tag] || [] : [];
      html += `
      <div class="v3b-props">
        <div class="v3b-row"><strong>${TYPE_NAMES[s.type] || s.type}</strong>
          <span class="v3b-modes">
            <button type="button" class="v3d-btn ${!s.hole ? "v3b-on" : ""}" data-solid title="A normal solid shape">Solid</button>
            <button type="button" class="v3d-btn ${s.hole ? "v3b-on" : ""}" data-hole title="Cuts away whatever it overlaps once grouped">Hole</button>
          </span>
          ${s.hole ? "" : `<input type="color" data-color value="${esc(s.color)}" title="Colour">
          <label class="v3b-snap"><input type="checkbox" data-see ${s.seeThrough ? "checked" : ""}> See-through</label>`}
          <span class="v3b-spacer"></span>
          ${s.type === "group" ? `<button type="button" class="v3d-btn" data-ungroup title="Back to separate shapes (Ctrl+Shift+G)">Ungroup</button>` : ""}
          <button type="button" class="v3d-btn v3b-danger" data-del title="Delete (Del)">Delete</button></div>
        <div class="v3b-grid">
          <span>Position (cm)</span>${num("pos", 0, s.pos[0], 0.5)}${num("pos", 1, s.pos[1], 0.5)}${num("pos", 2, s.pos[2], 0.5)}
          <span>Size (cm)</span>${num("size", 0, s.size[0], 0.5)}${num("size", 1, s.size[1], 0.5)}${num("size", 2, s.size[2], 0.5)}
          <span>Rotate (°)</span>${num("rot", 0, s.rot[0], 15)}${num("rot", 1, s.rot[1], 15)}${num("rot", 2, s.rot[2], 15)}
          <span></span><em>X (left/right)</em><em>Y (up)</em><em>Z (front/back)</em>
        </div>
        ${dupRow()}
        <div class="v3b-row"><span>Hinge</span><select data-pivot>${Object.entries(PIVOTS).map(([k, p]) => `<option value="${k}"${k === s.pivot ? " selected" : ""}>${p.label}</option>`).join("")}</select></div>
        <div class="v3b-row"><span>Linked to</span><select data-link-comp>${compOptions(link.comp)}</select>
          ${modes.length > 1 ? `<select data-link-mode>${modes.map((m) => `<option value="${m}"${m === link.mode ? " selected" : ""}>${MODE_LABELS[m]}</option>`).join("")}</select>` : comp ? `<em>${MODE_LABELS[modes[0]] || ""}</em>` : ""}
        </div>
        ${comp && (link.mode === "servo" || link.mode === "stepper") ? `
        <div class="v3b-row"><span>Turns around</span>
          <select data-link-axis>${["x", "y", "z"].map((a) => `<option value="${a}"${a === link.axis ? " selected" : ""}>${a.toUpperCase()} axis</option>`).join("")}</select>
          <label><input type="checkbox" data-link-rev ${link.reverse ? "checked" : ""}> reverse</label></div>` : ""}
        ${s.hole ? `<p class="v3b-tip">This shape is a <em>Hole</em>: select it together with a solid (Shift+click) and press Group to cut it out.</p>` : ""}
      </div>`;
    } else if (mode === "edit") {
      html += `<p class="v3b-tip">${model.shapes.length
        ? "Click a shape to select it. Handles: <b>corner squares</b> resize (Shift = keep proportions), <b>top square</b> sets height, <b>black arrow</b> lifts, <b>coloured rings</b> rotate. Keys: arrows nudge, Ctrl+↑/↓ lift, Del delete, Ctrl+D duplicate, Ctrl+G group."
        : "Add shapes above, then link them to parts of your circuit — or start from “Example: bin”."}</p>`;
    } else {
      html += `<p class="v3b-tip">Test mode: drag the objects your sensors detect. Run your sketch and watch the linked shapes move and light up. Positions reset when you go back to Edit.</p>`;
    }
    panel.innerHTML = html;
    renderStatus();
  }

  function renderPanelValues() {
    const s = single();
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
    const d = t.dataset;
    if (d.add) return addShape(d.add);
    if (d.mode) { mode = d.mode; if (mode === "edit") testOffsets.clear(); rebuildGizmo(); renderPanel(); requestRender(); return; }
    if ("undo" in d) return bridge.undo();
    if ("redo" in d) return bridge.redo();
    if ("snap" in d) return ctx.setSnap(t.checked);
    if ("example" in d) {
      if (model.shapes.length && !confirm("Replace your current 3D model with the smart-bin example?")) return;
      before(); model = smartBinExample(components()); selected.clear(); after(); rebuildAll(); return;
    }
    if ("clear" in d) {
      if (!model.shapes.length || !confirm("Remove every shape from your 3D model?")) return;
      before(); model = { version: 1, shapes: [] }; selected.clear(); after(); rebuildAll(); return;
    }
    if (d.dup) return duplicate(d.dup);
    if ("group" in d) return groupSelected();
    if ("ungroup" in d) return ungroupSelected();
    if ("del" in d) return deleteSelected();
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
    const s = single();
    if (!s) return;
    if (t.dataset.f) {
      const v = Number(t.value);
      if (!Number.isFinite(v)) return;
      before();
      s[t.dataset.f][Number(t.dataset.i)] = t.dataset.f === "size" ? Math.max(0.5, Math.min(500, v)) : Math.max(-1000, Math.min(1000, v));
      after(); rebuildGizmo();
    } else if (t.hasAttribute("data-color")) {
      before(); s.color = t.value; styleMaterial(s, nodes.get(s.id).mat); after();
    } else if (t.hasAttribute("data-pivot")) {
      before(); s.pivot = t.value; after();
    } else if (t.hasAttribute("data-link-comp")) {
      before();
      const comp = getComp(t.value);
      if (!comp) s.link = null;
      else {
        const modes = MODES_BY_TAG[comp.tag] || [];
        const prev = s.link || {};
        s.link = { comp: comp.id, mode: modes.includes(prev.mode) ? prev.mode : modes[0], axis: prev.axis || (/back|front/.test(s.pivot) ? "x" : "y"), reverse: !!prev.reverse };
      }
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
    if (s) { s.color = e.target.value; styleMaterial(s, nodes.get(s.id).mat); requestRender(); }
  });

  // Project load / undo / redo: reload the model (and forget what we last
  // fed each sensor, so a restored reading isn't mistaken for a slider move).
  const onRestored = () => { model = bridge.getModel() || { version: 1, shapes: [] }; testOffsets.clear(); feedState.clear(); rebuildAll(); };
  window.addEventListener("arduino3d-model-restored", onRestored);

  rebuildAll();
  // Read-only handles for automated UI tests (projecting handles to screen).
  canvas._v3b = { camera, handles, nodes, selected };

  return {
    tick,
    componentsChanged() { if (mode === "edit") renderPanel(); else renderStatus(); },
    dispose() {
      window.removeEventListener("arduino3d-model-restored", onRestored);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("contextmenu", noMenu);
      canvas.removeEventListener("keydown", keydown);
      camBar.remove(); help.remove();
      clearGizmo();
      for (const id of [...nodes.keys()]) removeNode(id);
      Object.values(geos).forEach((g) => g.dispose());
    },
  };
}

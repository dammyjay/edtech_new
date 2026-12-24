// public/labs/js/arduino3dCircuit.js — the "3D Circuit" scene of the
// Arduino Lab's 3D View: the student's own circuit, laid out exactly as on
// the canvas, as a 3D model on a cutting mat.
//
// How each part is made:
//   - Every part's look comes from its OWN drawing — the same SVG the canvas
//     shows — rendered into a texture. So a part looks exactly like it does
//     on the canvas, and anything the simulator changes in that drawing (an
//     LCD's text, a 7-segment digit, a NeoPixel colour, the Uno's L LED, a
//     servo horn, the OLED/TFT screen) shows up live in 3D too.
//   - Parts drawn from above become a solid of their real height with the
//     drawing on top (a box for rectangular boards; for odd shapes, a stack
//     of cut-out layers so the 3D outline follows the drawing).
//   - Parts drawn from the front with their legs at the bottom (HC-SR04,
//     DHT22, PIR, ...) stand upright on their legs, the way they really sit
//     in a breadboard.
//   - The most common parts are real 3D models: LED (lights up), resistor
//     (with its colour bands), push button (moves when pressed),
//     potentiometer (knob turns), buzzer (sound rings), the ultrasonic
//     sensor's two transducers, the Uno's headers/USB/power jack.
//   - Wires are 3D cables in their canvas colour along the same route, with
//     a Dupont plug at each end.
// It never simulates anything: it only reads what the simulator already
// writes onto each part (same rule as the rest of arduino3d.js).

const PX = 37.8; // canvas px per cm (Wokwi parts are drawn at 1 mm = 3.78 px)
const SVGNS = "http://www.w3.org/2000/svg";
const BB_TOP = 0.85; // breadboard height, cm

// Body height (cm) of parts drawn from above. Anything not listed: 0.3.
const HEIGHT = {
  "wokwi-arduino-uno": 0.16, "wokwi-arduino-nano": 0.16, "custom-breadboard": BB_TOP,
  "wokwi-lcd1602": 1.1, "wokwi-lcd2004": 1.1, "wokwi-servo": 2.3,
  "wokwi-stepper-motor": 3.4, "wokwi-biaxial-stepper": 3.4,
  "wokwi-membrane-keypad": 0.08, "wokwi-ir-remote": 0.9, "wokwi-ssd1306": 0.35, "wokwi-ili9341": 0.45,
  "wokwi-neopixel-matrix": 0.3, "wokwi-led-ring": 0.3, "wokwi-neopixel": 0.25, "wokwi-7segment": 0.8, "wokwi-led-bar-graph": 0.8,
  "custom-dc-motor": 1.9, "custom-l298n": 1.4, "custom-l293d": 0.5, "custom-relay-module": 1.6, "custom-battery": 1.6,
  "custom-sensor-shield": 0.16, "wokwi-ks2e-m-dc5": 1.0, "wokwi-rotary-dialer": 1.2, "wokwi-analog-joystick": 0.16,
  "wokwi-ky-040": 1.8, "wokwi-slide-potentiometer": 0.9, "wokwi-dip-switch-8": 0.7, "wokwi-slide-switch": 0.6,
  "wokwi-ds1307": 0.5, "wokwi-hx711": 0.3, "wokwi-microsd-card": 0.5, "wokwi-mpu6050": 0.3, "wokwi-ir-receiver": 0.6,
  "wokwi-rgb-led": 0.9, "wokwi-photoresistor-sensor": 0.4, "wokwi-tilt-switch": 0.6,
};
// Drawn from above even though their pins are along the bottom edge.
const FLAT = new Set([
  "wokwi-membrane-keypad", "wokwi-ir-remote", "wokwi-rotary-dialer", "wokwi-slide-potentiometer", "wokwi-analog-joystick",
  "wokwi-ky-040", "wokwi-dip-switch-8", "wokwi-neopixel-matrix", "wokwi-led-ring", "wokwi-7segment", "wokwi-led-bar-graph",
  "wokwi-servo", "wokwi-lcd1602", "wokwi-lcd2004", "wokwi-ssd1306", "wokwi-slide-switch", "wokwi-microsd-card",
  "wokwi-photoresistor-sensor", "wokwi-ds1307", "wokwi-hx711", "wokwi-mpu6050",
]);
// Parts whose drawing is pieces on a board the drawing leaves out: the board.
const BACKED = { "wokwi-neopixel-matrix": 0x161616 };
const BOARDS = new Set(["wokwi-arduino-uno", "wokwi-arduino-nano"]);
// Parts that sense something in front of them: get a block to drag.
const SENSES = new Set(["wokwi-hc-sr04", "wokwi-pir-motion-sensor"]);

// Rendered drawings, reused while a part's drawing hasn't changed.
const rasterCache = new WeakMap(); // el -> { str, canvas }

function svgOf(el) {
  const root = el.shadowRoot || el;
  return { root, svg: root.querySelector && root.querySelector("svg") };
}

// The part's drawing as a canvas (4 px per canvas px at most, 2048 max side).
// Returns null if it has no SVG or the browser won't let us read it back.
async function rasterize(el, liveCanvases) {
  const { root, svg } = svgOf(el);
  if (!svg) return null;
  const bw = svg.width.baseVal.value || svg.getBoundingClientRect().width;
  const bh = svg.height.baseVal.value || svg.getBoundingClientRect().height;
  if (!bw || !bh) return null;
  const scale = Math.min(4, 2048 / Math.max(bw, bh));
  const W = Math.max(2, Math.round(bw * scale)), H = Math.max(2, Math.round(bh * scale));
  const clone = svg.cloneNode(true);
  // A foreignObject would taint the canvas (no WebGL upload) — live
  // <canvas> screens inside one are drawn separately below.
  clone.querySelectorAll("foreignObject, script").forEach((n) => n.remove());
  if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${bw} ${bh}`);
  clone.setAttribute("width", W);
  clone.setAttribute("height", H);
  clone.setAttribute("xmlns", SVGNS);
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  let css = "";
  try { for (const sh of root.adoptedStyleSheets || []) for (const r of sh.cssRules) css += r.cssText + "\n"; } catch (_) { /* cross-origin sheet */ }
  if (root !== el || el.shadowRoot) root.querySelectorAll("style").forEach((s) => { if (!svg.contains(s)) css += s.textContent + "\n"; });
  if (css) {
    const st = document.createElementNS(SVGNS, "style");
    st.textContent = css;
    clone.insertBefore(st, clone.firstChild);
  }
  const str = new XMLSerializer().serializeToString(clone);
  const cached = rasterCache.get(el);
  if (cached && cached.str === str && !liveCanvases) return cached.canvas;

  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(str);
  try { await img.decode(); } catch (_) { return null; }
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.drawImage(img, 0, 0, W, H);
  // Screens that draw into a <canvas> (TFT, OLED): copy them in place.
  const sr = svg.getBoundingClientRect();
  for (const c of root.querySelectorAll("canvas")) {
    const r = c.getBoundingClientRect();
    if (!sr.width || !r.width) continue;
    try { g.drawImage(c, ((r.left - sr.left) / sr.width) * W, ((r.top - sr.top) / sr.height) * H, (r.width / sr.width) * W, (r.height / sr.height) * H); } catch (_) { /* tainted */ }
  }
  try { g.getImageData(0, 0, 1, 1); } catch (_) { return null; } // tainted: can't be a texture
  rasterCache.set(el, { str, canvas: cv });
  return cv;
}

// How much of the drawing is solid, and its average colour (for box sides).
function analyse(cv) {
  const s = document.createElement("canvas");
  s.width = 32; s.height = 32;
  const g = s.getContext("2d");
  g.drawImage(cv, 0, 0, 32, 32);
  const d = g.getImageData(0, 0, 32, 32).data;
  let solid = 0, r = 0, gg = 0, b = 0, edge = 0, er = 0, eg = 0, eb = 0;
  for (let i = 0; i < 1024; i++) {
    const a = d[i * 4 + 3];
    if (a < 128) continue;
    solid++; r += d[i * 4]; gg += d[i * 4 + 1]; b += d[i * 4 + 2];
    const x = i % 32, y = (i / 32) | 0;
    if (x < 2 || y < 2 || x > 29 || y > 29) { edge++; er += d[i * 4]; eg += d[i * 4 + 1]; eb += d[i * 4 + 2]; }
  }
  const n = edge > 20 ? edge : Math.max(1, solid);
  const rgb = edge > 20 ? [er, eg, eb] : [r, gg, b];
  return { coverage: solid / 1024, color: (Math.round(rgb[0] / n) << 16) | (Math.round(rgb[1] / n) << 8) | Math.round(rgb[2] / n) };
}

function resistorBands(value) {
  const COLORS = [0x111111, 0x7b3f12, 0xd42020, 0xff7f00, 0xffd400, 0x2a9d48, 0x1e5bd8, 0x8a2be2, 0x8a8a8a, 0xf5f5f5];
  let v = parseFloat(String(value).replace(/[^\d.]/g, "")) || 220;
  if (/k/i.test(String(value))) v *= 1e3;
  if (/m/i.test(String(value))) v *= 1e6;
  let e = Math.floor(Math.log10(v)) - 1;
  let two = Math.round(v / Math.pow(10, e));
  if (two >= 100) { two = Math.round(two / 10); e++; }
  const d1 = Math.floor(two / 10), d2 = two % 10;
  return [COLORS[d1], COLORS[d2], e >= 0 && e <= 9 ? COLORS[e] : 0xd4af37, 0xd4af37];
}

export function buildCircuitScene(THREE, scene, _comps, ctx) {
  const layout = ctx.bridge && ctx.bridge.getLayout ? ctx.bridge.getLayout() : { comps: [], wires: [] };
  const items = []; // { update(now) -> animating }
  const movers = [];
  const observers = [];
  const pinTop = new Map(); // compId -> (pinName) => y of the plug's bottom
  const frontOf = new Map(); // compId -> {x,z}: standing parts take their wires in front
  const mats = {
    leg: new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.8, roughness: 0.35 }),
    black: new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 }),
    silver: new THREE.MeshStandardMaterial({ color: 0xd7dadf, metalness: 0.85, roughness: 0.3 }),
    plug: new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.5 }),
  };
  const render = () => ctx.requestRender && ctx.requestRender();
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const shadow = (m) => { m.castShadow = true; m.receiveShadow = true; return m; };

  function rod(a, b, r, mat) {
    const d = new THREE.Vector3().subVectors(b, a);
    const len = d.length() || 0.001;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 8), mat);
    m.position.copy(a).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize());
    m.castShadow = true;
    return m;
  }

  // ---- geometry helpers in canvas space ----
  const sizes = (c) => {
    const sw = c.rotation === 90 || c.rotation === 270;
    return { nw: sw ? c.h : c.w, nh: sw ? c.w : c.h };
  };
  // A point given in the part's own (unrotated) drawing -> world x/z (cm).
  function n2w(c, nx, ny) {
    const { nw, nh } = sizes(c);
    let x = nx - nw / 2, y = ny - nh / 2;
    if (c.flipped) x = -x;
    let rx, ry;
    switch (c.rotation) {
      case 90: rx = -y; ry = x; break;
      case 180: rx = -x; ry = -y; break;
      case 270: rx = y; ry = -x; break;
      default: rx = x; ry = y;
    }
    return { x: (c.x + c.w / 2 + rx) / PX, z: (c.y + c.h / 2 + ry) / PX };
  }
  const pinW = (c, name) => { const p = c.pins[name]; return p ? { x: p.x / PX, z: p.y / PX } : null; };
  const boards = layout.comps.filter((c) => c.tag === "custom-breadboard");
  const onBreadboard = (x, z) => boards.some((b) => x >= b.x / PX && x <= (b.x + b.w) / PX && z >= b.y / PX && z <= (b.y + b.h) / PX);
  // A group placed/turned/mirrored like the part, its origin at the part's
  // drawing point (nx, ny); children use drawing-relative cm (x right, z down).
  function partGroup(c, nx, ny, y) {
    const outer = new THREE.Group();
    const p = n2w(c, nx, ny);
    outer.position.set(p.x, y, p.z);
    outer.rotation.y = (-c.rotation * Math.PI) / 180;
    const inner = new THREE.Group();
    if (c.flipped) inner.scale.x = -1;
    outer.add(inner);
    scene.add(outer);
    return inner;
  }
  function texture(cv) {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }
  // Keeps a part's textures in step with its drawing while the sketch runs:
  // repaint(cv) gets each fresh rendering of the drawing.
  function live(c, repaint) {
    const { root } = svgOf(c.el);
    const hasCanvas = !!root.querySelector("canvas");
    const st = { dirty: false, busy: false, last: 0 };
    try {
      const mo = new MutationObserver(() => { st.dirty = true; });
      mo.observe(root, { subtree: true, attributes: true, childList: true, characterData: true });
      if (root !== c.el) mo.observe(c.el, { attributes: true });
      observers.push(mo);
    } catch (_) { /* no observer: stays a still picture */ }
    items.push({
      update(now) {
        if (hasCanvas && ctx.bridge.isRunning && ctx.bridge.isRunning() && now - st.last > 150) st.dirty = true;
        if (!st.dirty || st.busy || now - st.last < 100) return false;
        st.dirty = false; st.busy = true; st.last = now;
        rasterize(c.el, hasCanvas).then((cv) => {
          st.busy = false;
          if (!cv) return;
          repaint(cv);
          render();
        });
        return false;
      },
    });
  }

  // ---- solid from a drawing's outline ----
  // The drawing's opaque area on a grid (128 cells on the long side), with
  // each cell's colour (for the side walls).
  function gridOf(cv) {
    const k = 128 / Math.max(cv.width, cv.height);
    const gw = Math.max(2, Math.round(cv.width * k)), gh = Math.max(2, Math.round(cv.height * k));
    const t = document.createElement("canvas");
    t.width = gw; t.height = gh;
    const g = t.getContext("2d");
    g.drawImage(cv, 0, 0, gw, gh);
    const d = g.getImageData(0, 0, gw, gh).data;
    const m = new Uint8Array(gw * gh), col = new Float32Array(gw * gh * 3);
    for (let i = 0; i < gw * gh; i++) {
      m[i] = d[i * 4 + 3] > 110 ? 1 : 0;
      col[i * 3] = d[i * 4] / 255; col[i * 3 + 1] = d[i * 4 + 1] / 255; col[i * 3 + 2] = d[i * 4 + 2] / 255;
    }
    return { gw, gh, m, col };
  }
  // Morphological opening: removes thin bits (pins, leads, wires) so what's
  // left is the part's main body.
  function openMask({ gw, gh, m }, r) {
    const pass = (src, keep) => {
      const tmp = new Uint8Array(gw * gh), out = new Uint8Array(gw * gh);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        let v = keep;
        for (let k = -r; k <= r && v === keep; k++) { const xx = x + k; const s = xx < 0 || xx >= gw ? 0 : src[y * gw + xx]; if (s !== keep) v = s; }
        tmp[y * gw + x] = v;
      }
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        let v = keep;
        for (let k = -r; k <= r && v === keep; k++) { const yy = y + k; const s = yy < 0 || yy >= gh ? 0 : tmp[yy * gw + x]; if (s !== keep) v = s; }
        out[y * gw + x] = v;
      }
      return out;
    };
    const eroded = pass(m, 1);               // a cell stays only if all around it are solid
    const dil = pass(eroded.map((v) => 1 - v), 1).map((v) => 1 - v); // grow back
    for (let i = 0; i < dil.length; i++) dil[i] &= m[i];
    return dil;
  }
  // Vertical walls around the cells of `sel`, from y0 to y1, coloured like
  // the drawing's edge. Image x -> x, image down -> +z, centred, W x D cm.
  function wallsGeometry(grid, sel, solidAround, W, D, y0, y1) {
    const { gw, gh, col } = grid;
    const pos = [], cols = [];
    // One colour for the sides: the commonest colour along this outline (a
    // board's PCB colour, a motor's yellow) — per-cell colours would paint
    // every drawn detail that touches the edge down the whole wall.
    const out0 = (x, y) => x < 0 || y < 0 || x >= gw || y >= gh || !solidAround[y * gw + x];
    const votes = new Map();
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (!sel[i] || !(out0(x, y - 1) || out0(x, y + 1) || out0(x - 1, y) || out0(x + 1, y))) continue;
      // look one cell inward too: outlines are often drawn darker
      const key = ((col[i * 3] * 7.99) | 0) * 64 + ((col[i * 3 + 1] * 7.99) | 0) * 8 + ((col[i * 3 + 2] * 7.99) | 0);
      const v = votes.get(key) || { n: 0, r: 0, g: 0, b: 0 };
      v.n++; v.r += col[i * 3]; v.g += col[i * 3 + 1]; v.b += col[i * 3 + 2];
      votes.set(key, v);
    }
    let best = { n: 1, r: 0.5, g: 0.5, b: 0.5 };
    for (const v of votes.values()) if (v.n > best.n) best = v;
    const side = [(best.r / best.n) * 0.85, (best.g / best.n) * 0.85, (best.b / best.n) * 0.85];
    const cw = W / gw, ch = D / gh;
    const X = (i) => (i / gw - 0.5) * W, Z = (j) => (j / gh - 0.5) * D;
    const quad = (xa, za, xb, zb, i) => {
      const [r, g, b] = side;
      pos.push(xa, y0, za, xb, y0, zb, xb, y1, zb, xa, y0, za, xb, y1, zb, xa, y1, za);
      for (let k = 0; k < 6; k++) cols.push(r, g, b);
    };
    const out = (x, y) => x < 0 || y < 0 || x >= gw || y >= gh || !solidAround[y * gw + x];
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (!sel[i]) continue;
      if (out(x, y - 1)) quad(X(x + 1), Z(y), X(x), Z(y), i);
      if (out(x, y + 1)) quad(X(x), Z(y + 1), X(x + 1), Z(y + 1), i);
      if (out(x - 1, y)) quad(X(x), Z(y), X(x), Z(y + 1), i);
      if (out(x + 1, y)) quad(X(x + 1), Z(y + 1), X(x + 1), Z(y), i);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    return geo;
  }
  // A copy of the drawing showing only the cells of `sel`.
  function maskedPainter(grid, sel, w, h) {
    const mc = document.createElement("canvas");
    mc.width = grid.gw; mc.height = grid.gh;
    const mg = mc.getContext("2d");
    const id = mg.createImageData(grid.gw, grid.gh);
    for (let i = 0; i < sel.length; i++) id.data[i * 4 + 3] = sel[i] ? 255 : 0;
    mg.putImageData(id, 0, 0);
    const own = document.createElement("canvas");
    own.width = w; own.height = h;
    const g = own.getContext("2d");
    const tex = texture(own);
    const paint = (cv) => {
      g.globalCompositeOperation = "source-over";
      g.clearRect(0, 0, w, h);
      g.drawImage(cv, 0, 0, w, h);
      g.globalCompositeOperation = "destination-in";
      g.imageSmoothingEnabled = false;
      g.drawImage(mc, 0, 0, w, h);
      g.imageSmoothingEnabled = true;
      tex.needsUpdate = true;
    };
    return { tex, paint };
  }
  // The drawing as a solid: main body `height` tall, thin bits (pins,
  // leads) only `thin` tall, each with the drawing on top. Built lying
  // flat (top at +y); returns the group.
  function extrude(c, cv, W, D, height, thin) {
    const grid = gridOf(cv);
    const r = Math.max(2, Math.round(Math.max(grid.gw, grid.gh) * 0.05));
    let body = thin < height ? openMask(grid, r) : grid.m.slice();
    let bodyCount = 0, all = 0;
    for (let i = 0; i < body.length; i++) { bodyCount += body[i]; all += grid.m[i]; }
    if (bodyCount < all * 0.25) body = grid.m.slice(); // no clear body: one level
    // The biggest blob is the part's body; other blobs (a servo's cable
    // plug, a module's separate connector) are lower; thin bits lowest.
    const { gw, gh } = grid;
    const label = new Int32Array(gw * gh).fill(-1);
    const blobs = [];
    for (let i = 0; i < body.length; i++) {
      if (!body[i] || label[i] >= 0) continue;
      const id = blobs.length, stack = [i];
      let n = 0;
      label[i] = id;
      while (stack.length) {
        const j = stack.pop(); n++;
        const x = j % gw, y = (j / gw) | 0;
        for (const k of [x > 0 ? j - 1 : -1, x < gw - 1 ? j + 1 : -1, y > 0 ? j - gw : -1, y < gh - 1 ? j + gw : -1]) {
          if (k >= 0 && body[k] && label[k] < 0) { label[k] = id; stack.push(k); }
        }
      }
      blobs.push(n);
    }
    const mainId = blobs.indexOf(Math.max(...blobs, 0));
    const main = body.map((v, i) => (v && label[i] === mainId ? 1 : 0));
    // Small blobs (keypad keys, LED pixels...) belong with the body.
    const mid = body.map((v, i) => (v && label[i] !== mainId && blobs[label[i]] < blobs[mainId] * 0.04 ? 0 : v && label[i] !== mainId ? 1 : 0));
    for (let i = 0; i < body.length; i++) if (body[i] && !main[i] && !mid[i]) main[i] = 1;
    const rest = grid.m.map((v, i) => (v && !body[i] ? 1 : 0));
    const midH = Math.max(Math.min(thin, height), Math.min(height * 0.45, 0.8));
    const thinH = Math.min(thin, height);
    const mainOrMid = main.map((v, i) => v | mid[i]);
    const g = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
    const levels = [[main, height, main], [mid, midH, mainOrMid], [rest, thinH, grid.m]];
    const painters = [];
    // Height of the solid at a point of the drawing (0..1 across, 0..1 down):
    // where a wire plugs in.
    g.userData.heightAt = (fx, fy) => {
      const cx = Math.floor(fx * gw), cy = Math.floor(fy * gh);
      let best = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= gw || y >= gh) continue;
        const i = y * gw + x;
        best = Math.max(best, main[i] ? height : mid[i] ? midH : grid.m[i] ? thinH : 0);
      }
      return best || thinH;
    };
    for (const [sel, hgt, around] of levels) {
      if (!sel.some((v) => v)) continue;
      const walls = new THREE.Mesh(wallsGeometry(grid, sel, around, W, D, 0, hgt), wallMat);
      walls.castShadow = true; walls.receiveShadow = false; // (self-shadow stripes otherwise)
      g.add(walls);
      const p = maskedPainter(grid, sel, cv.width, cv.height);
      p.paint(cv);
      painters.push(p.paint);
      const top = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ map: p.tex, alphaTest: 0.5, roughness: 0.6 }));
      top.rotation.x = -Math.PI / 2;
      top.position.y = hgt;
      top.castShadow = true; top.receiveShadow = true;
      g.add(top);
    }
    live(c, (fresh) => painters.forEach((paint) => paint(fresh)));
    return g;
  }

  // ---- a part drawn from above: solid of its height with the drawing on top
  function flatPart(c, base, height, cv, info) {
    const { nw, nh } = sizes(c);
    const g = partGroup(c, nw / 2, nh / 2, base);
    const w = nw / PX, d = nh / PX;
    if (info.coverage > 0.9) {
      const own = document.createElement("canvas");
      own.width = cv.width; own.height = cv.height;
      own.getContext("2d").drawImage(cv, 0, 0);
      const tex = texture(own);
      const side = new THREE.MeshStandardMaterial({ color: info.color, roughness: 0.7 });
      const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
      const box = shadow(new THREE.Mesh(new THREE.BoxGeometry(w, height, d), [side, side, top, side, side, side]));
      box.position.y = height / 2;
      g.add(box);
      live(c, (fresh) => {
        const ctx2 = own.getContext("2d");
        ctx2.clearRect(0, 0, own.width, own.height);
        ctx2.drawImage(fresh, 0, 0, own.width, own.height);
        tex.needsUpdate = true;
      });
    } else {
      const backing = BACKED[c.tag];
      const lift = backing != null ? 0.16 : 0;
      if (backing != null) {
        const pcb = shadow(new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, d), new THREE.MeshStandardMaterial({ color: backing, roughness: 0.7 })));
        pcb.position.y = 0.08;
        g.add(pcb);
      }
      const solid = extrude(c, cv, w, d, Math.max(0.05, height - lift), Math.min(0.2, height));
      solid.position.y = lift;
      g.add(solid);
      // Wires plug in at the real height of the spot they connect to.
      pinTop.set(c.id, (pin) => {
        const p = c.pins[pin];
        if (!p) return base + height;
        return base + lift + solid.userData.heightAt(p.nx / nw, p.ny / nh);
      });
    }
    return g;
  }

  // ---- a part drawn from the front, legs down: stands on its legs
  function uprightPart(c, base, cv) {
    const { nw, nh } = sizes(c);
    const g = partGroup(c, nw / 2, nh, base);
    const w = nw / PX, h = nh / PX;
    // Built flat, then stood up: image top -> up, its top face -> the front.
    const solid = extrude(c, cv, w, h, 0.16, 0.16);
    solid.rotation.x = Math.PI / 2;
    solid.position.set(0, h / 2, -0.16);
    g.add(solid);
    return { g, w, h };
  }

  // ---- hand-made models ----
  function ledModel(c, base) {
    const a = pinW(c, "A"), k = pinW(c, "C");
    if (!a || !k) return false;
    const mid = { x: (a.x + k.x) / 2, z: (a.z + k.z) / 2 };
    const color = new THREE.Color(c.el.color || "red");
    const lens = new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.82, roughness: 0.15 });
    const foot = base + 0.95;
    const body = new THREE.Group();
    body.position.set(mid.x, foot, mid.z);
    scene.add(body);
    const rim = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.1, 24), lens));
    rim.position.y = 0.05; body.add(rim);
    const cyl = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.45, 24), lens));
    cyl.position.y = 0.32; body.add(cyl);
    const dome = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.25, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), lens));
    dome.position.y = 0.545; body.add(dome);
    const light = new THREE.PointLight(color, 0, 4);
    light.position.y = 0.4; body.add(light);
    const dir = new THREE.Vector3(a.x - k.x, 0, a.z - k.z).normalize().multiplyScalar(0.1);
    for (const [p, s, extra] of [[a, 1, 0.12], [k, -1, 0]]) {
      const top = V(mid.x + dir.x * s, foot, mid.z + dir.z * s);
      const knee = V(p.x, base + 0.45 + extra, p.z);
      scene.add(rod(V(p.x, base, p.z), knee, 0.022, mats.leg));
      scene.add(rod(knee, top, 0.022, mats.leg));
    }
    let was = null;
    items.push({ update() {
      const on = !!c.el.value;
      if (on !== was) {
        was = on;
        lens.emissive.copy(on ? color : new THREE.Color(0));
        lens.emissiveIntensity = on ? 1.4 : 0;
        light.intensity = on ? 2.5 : 0;
        render();
      }
      return false;
    } });
    pinTop.set(c.id, () => base);
    return true;
  }

  function resistorModel(c, base) {
    const p1 = pinW(c, "1"), p2 = pinW(c, "2");
    if (!p1 || !p2) return false;
    const y = base + 0.32;
    const a = V(p1.x, y, p1.z), b = V(p2.x, y, p2.z);
    const len = a.distanceTo(b);
    const bodyLen = Math.min(0.65, len * 0.6);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const dir = b.clone().sub(a).normalize();
    const g = new THREE.Group();
    g.position.copy(mid);
    g.quaternion.setFromUnitVectors(V(1, 0, 0), dir);
    scene.add(g);
    const beige = new THREE.MeshStandardMaterial({ color: 0xd9c39a, roughness: 0.55 });
    const body = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, bodyLen * 0.7, 16), beige));
    body.rotation.z = Math.PI / 2; g.add(body);
    for (const s of [-1, 1]) {
      const end = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 12), beige));
      end.scale.set(1.1, 1, 1); end.position.x = (s * bodyLen) / 2 - s * 0.1; g.add(end);
    }
    resistorBands(c.el.value).forEach((col, i) => {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(i === 3 ? 0.128 : 0.104, i === 3 ? 0.128 : 0.104, 0.045, 16), new THREE.MeshStandardMaterial({ color: col, roughness: 0.4, metalness: i === 3 ? 0.6 : 0 }));
      band.rotation.z = Math.PI / 2;
      band.position.x = i === 3 ? bodyLen / 2 - 0.1 : -bodyLen / 2 + 0.12 + i * 0.09;
      g.add(band);
    });
    const ea = mid.clone().addScaledVector(dir, -bodyLen / 2), eb = mid.clone().addScaledVector(dir, bodyLen / 2);
    scene.add(rod(V(p1.x, base, p1.z), a, 0.02, mats.leg), rod(a, ea, 0.02, mats.leg));
    scene.add(rod(V(p2.x, base, p2.z), b, 0.02, mats.leg), rod(b, eb, 0.02, mats.leg));
    pinTop.set(c.id, () => base);
    return true;
  }

  function buttonModel(c, base) {
    const ps = Object.values(c.pins).map((p) => ({ x: p.x / PX, z: p.y / PX }));
    if (ps.length < 2) return false;
    const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length, cz = ps.reduce((s, p) => s + p.z, 0) / ps.length;
    const small = /6mm/.test(c.tag);
    const s = small ? 0.62 : 1.2;
    const top = base + 0.35;
    const g = new THREE.Group();
    g.position.set(cx, top, cz);
    g.rotation.y = (-c.rotation * Math.PI) / 180;
    scene.add(g);
    const body = shadow(new THREE.Mesh(new THREE.BoxGeometry(s, 0.35, s), mats.black));
    body.position.y = -0.175; g.add(body);
    const plate = shadow(new THREE.Mesh(new THREE.BoxGeometry(s * 0.96, 0.03, s * 0.96), mats.silver));
    plate.position.y = 0.015; g.add(plate);
    const capMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(c.el.color || "red"), roughness: 0.45 });
    const cap = shadow(new THREE.Mesh(new THREE.CylinderGeometry(s * 0.3, s * 0.32, small ? 0.2 : 0.32, 28), capMat));
    const up = small ? 0.13 : 0.19;
    cap.position.y = up; g.add(cap);
    for (const p of ps) scene.add(rod(V(p.x, base, p.z), V(p.x + (cx - p.x) * 0.15, base + 0.12, p.z + (cz - p.z) * 0.15), 0.03, mats.leg));
    let was = null;
    items.push({ update() {
      const down = !!c.el.pressed;
      if (down !== was) { was = down; cap.position.y = down ? up - 0.12 : up; render(); }
      return false;
    } });
    pinTop.set(c.id, () => base);
    return true;
  }

  function potModel(c, base) {
    const { nw, nh } = sizes(c);
    const s = Math.min(nw, nh) / PX;
    const g = partGroup(c, nw / 2, nh * 0.42, base);
    const body = shadow(new THREE.Mesh(new THREE.BoxGeometry(s * 0.9, 0.55, s * 0.8), new THREE.MeshStandardMaterial({ color: 0x1d5fbf, roughness: 0.5 })));
    body.position.y = 0.275; g.add(body);
    const bush = shadow(new THREE.Mesh(new THREE.CylinderGeometry(s * 0.2, s * 0.2, 0.25, 24), mats.silver));
    bush.position.y = 0.67; g.add(bush);
    const knob = new THREE.Group();
    knob.position.y = 0.8; g.add(knob);
    const k = shadow(new THREE.Mesh(new THREE.CylinderGeometry(s * 0.3, s * 0.32, 0.75, 32), new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.5 })));
    k.position.y = 0.37; knob.add(k);
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, s * 0.26), new THREE.MeshStandardMaterial({ color: 0xffffff }));
    mark.position.set(0, 0.755, -s * 0.15); knob.add(mark);
    for (const name of Object.keys(c.pins)) {
      const p = pinW(c, name);
      const foot = n2w(c, c.pins[name].nx, nh * 0.42 + (s * PX * 0.4));
      scene.add(rod(V(p.x, base, p.z), V(foot.x, base + 0.15, foot.z), 0.03, mats.leg));
    }
    let was = null;
    items.push({ update() {
      const min = Number(c.el.min) || 0, max = Number(c.el.max) || 1023;
      const v = Number(c.el.value) || 0;
      const ang = -135 + (270 * (v - min)) / Math.max(1, max - min);
      if (ang !== was) { was = ang; knob.rotation.y = (-ang * Math.PI) / 180; render(); }
      return false;
    } });
    pinTop.set(c.id, () => base);
    return true;
  }

  function buzzerModel(c, base) {
    const { nw, nh } = sizes(c);
    const r = Math.min(nw, nh * 0.8) / 2 / PX;
    const g = partGroup(c, nw / 2, nh * 0.42, base + 0.15);
    const body = shadow(new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.9, 40), mats.black));
    body.position.y = 0.45; g.add(body);
    const hole = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.15, r * 0.15, 0.02, 20), new THREE.MeshStandardMaterial({ color: 0x050505 }));
    hole.position.y = 0.91; g.add(hole);
    const rings = [];
    for (let k = 0; k < 3; k++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * (1.2 + k * 0.35), 0.03, 8, 48), new THREE.MeshStandardMaterial({ color: 0xffb020, transparent: true, opacity: 0, emissive: 0xff9000, emissiveIntensity: 0.6 }));
      ring.rotation.x = Math.PI / 2; ring.position.y = 0.95; g.add(ring); rings.push(ring);
    }
    for (const name of Object.keys(c.pins)) {
      const p = pinW(c, name);
      const foot = n2w(c, c.pins[name].nx, nh * 0.42);
      scene.add(rod(V(p.x, base, p.z), V(foot.x, base + 0.15, foot.z), 0.025, mats.leg));
    }
    items.push({ update(now) {
      const on = !!c.el.hasSignal;
      rings.forEach((ring, k) => { ring.material.opacity = on ? 0.45 + 0.45 * Math.sin(now / 90 - k) : 0; });
      return on;
    } });
    pinTop.set(c.id, () => base);
    return true;
  }

  // The Uno/Nano: the drawing on a PCB, plus real headers, USB and jack.
  function boardExtras(c, base) {
    const { nw, nh } = sizes(c);
    const g = partGroup(c, nw / 2, nh / 2, base + 0.16);
    const L = (nx, ny) => ({ x: (nx - nw / 2) / PX, z: (ny - nh / 2) / PX });
    const uno = c.tag === "wokwi-arduino-uno";
    const names = Object.keys(c.pins);
    if (uno) {
      // Female headers: one black strip per row of pins, a hole per pin.
      const holeCv = document.createElement("canvas");
      holeCv.width = holeCv.height = 32;
      const hg = holeCv.getContext("2d");
      hg.fillStyle = "#16181b"; hg.fillRect(0, 0, 32, 32);
      hg.fillStyle = "#000"; hg.fillRect(10, 10, 12, 12);
      hg.strokeStyle = "#2a2d31"; hg.lineWidth = 2; hg.strokeRect(1, 1, 30, 30);
      const rows = new Map();
      for (const n of names) {
        if (/^ICSP/i.test(n)) continue;
        const p = c.pins[n];
        const key = Math.round(p.ny / 3);
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push(p);
      }
      for (const list of rows.values()) {
        if (list.length < 2) continue;
        list.sort((p, q) => p.nx - q.nx);
        // split into runs of evenly spaced pins
        let run = [list[0]];
        const flush = () => {
          if (run.length < 2) { run = []; return; }
          const x0 = run[0].nx, x1 = run[run.length - 1].nx;
          const len = (x1 - x0) / PX + 0.254;
          const ht = new THREE.CanvasTexture(holeCv);
          ht.colorSpace = THREE.SRGBColorSpace;
          ht.wrapS = THREE.RepeatWrapping; ht.repeat.set(run.length, 1);
          const top = new THREE.MeshStandardMaterial({ map: ht, roughness: 0.7 });
          const box = shadow(new THREE.Mesh(new THREE.BoxGeometry(len, 0.85, 0.254), [mats.black, mats.black, top, mats.black, mats.black, mats.black]));
          const at = L((x0 + x1) / 2, run[0].ny);
          box.position.set(at.x, 0.425, at.z);
          g.add(box);
          run = [];
        };
        for (let i = 1; i < list.length; i++) {
          if (list[i].nx - list[i - 1].nx > 12) { flush(); run = [list[i]]; } else run.push(list[i]);
        }
        flush();
      }
      // USB-B socket and DC power jack on the left edge.
      const usb = shadow(new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.1, 1.2), mats.silver));
      const u = L(0, 15.5 * 3.78);
      usb.position.set(u.x + 0.2, 0.55, u.z); g.add(usb);
      const jack = shadow(new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.1, 0.9), mats.black));
      const j = L(0, 46 * 3.78);
      jack.position.set(j.x + 0.4, 0.55, j.z); g.add(jack);
      pinTop.set(c.id, (pin) => (/^ICSP/i.test(pin) ? base + 0.16 + 0.6 : base + 0.16 + 0.85));
    } else {
      // Nano: gold header pins showing through the board.
      const gold = new THREE.MeshStandardMaterial({ color: 0xd4a72c, metalness: 0.9, roughness: 0.3 });
      for (const n of names) {
        const p = L(c.pins[n].nx, c.pins[n].ny);
        const pin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.06), gold);
        pin.position.set(p.x, 0.09, p.z); g.add(pin);
      }
      pinTop.set(c.id, () => base + 0.16 + 0.18);
    }
  }

  // The biggest circles of a part's drawing, in drawing px (largest first).
  function drawnCircles(c) {
    try {
      const { svg } = svgOf(c.el);
      const { nw, nh } = sizes(c);
      const vb = svg.viewBox.baseVal;
      const sx = vb && vb.width ? nw / vb.width : 1, sy = vb && vb.height ? nh / vb.height : 1;
      return [...svg.querySelectorAll("circle")]
        .map((e) => ({ x: e.cx.baseVal.value * sx, y: e.cy.baseVal.value * sy, r: e.r.baseVal.value * sx }))
        .sort((a, b) => b.r - a.r);
    } catch (_) { return []; }
  }

  // Thumb joystick: gimbal, stick and cap over the drawn knob; tilts with X/Y.
  function joystickExtras(c, g) {
    const { nw, nh } = sizes(c);
    const big = drawnCircles(c)[0];
    const at = big && big.r > Math.min(nw, nh) * 0.15 ? big : { x: nw / 2, y: nh * 0.45, r: Math.min(nw, nh) * 0.3 };
    const R = at.r / PX;
    const base = new THREE.Group();
    base.position.set((at.x - nw / 2) / PX, 0.16, (at.y - nh / 2) / PX);
    g.add(base);
    const gimbal = shadow(new THREE.Mesh(new THREE.BoxGeometry(R * 1.7, 0.9, R * 1.7), mats.black));
    gimbal.position.y = 0.45; base.add(gimbal);
    const dome = shadow(new THREE.Mesh(new THREE.SphereGeometry(R * 0.55, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mats.black));
    dome.position.y = 0.9; base.add(dome);
    const stick = new THREE.Group();
    stick.position.y = 0.9; base.add(stick);
    const rodM = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.9, 12), mats.black));
    rodM.position.y = 0.45; stick.add(rodM);
    const cap = shadow(new THREE.Mesh(new THREE.CylinderGeometry(R * 0.95, R * 0.85, 0.45, 32), new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.8 })));
    cap.position.y = 1.05; stick.add(cap);
    let was = "";
    items.push({ update() {
      const x = Number(c.el.xValue) || 0, y = Number(c.el.yValue) || 0;
      const key = x + "," + y + (c.el.pressed ? "p" : "");
      if (key === was) return false;
      was = key;
      // xValue/yValue: -1..1 (Wokwi) — tip the stick up to 25°.
      stick.rotation.z = -Math.max(-1, Math.min(1, x)) * 0.44;
      stick.rotation.x = -Math.max(-1, Math.min(1, y)) * 0.44;
      stick.position.y = c.el.pressed ? 0.8 : 0.9;
      render();
      return false;
    } });
  }

  function addSensorMover(c, g, frontZ, h) {
    if (!SENSES.has(c.tag) || c.rotation || c.flipped) return;
    const world = new THREE.Vector3();
    g.getWorldPosition(world);
    const block = shadow(new THREE.Mesh(new THREE.BoxGeometry(4, 4, 1), new THREE.MeshStandardMaterial({ color: 0xf59f00, roughness: 0.6 })));
    const face = world.z + frontZ;
    block.position.set(world.x, world.y + Math.max(2, h * 0.6), face + 0.5 + 15);
    scene.add(block);
    movers.push({ obj: block, comp: c.comp, axis: "z", min: face + 0.5 + 1, max: face + 0.5 + 60, sensorFace: face, frontOffset: 0.5 });
  }

  function hcsr04Extras(c, g, w, h) {
    // Two transducers sticking out of the front of the board, exactly over
    // the two big circles of the part's own drawing.
    let eyes = [];
    try {
      const { svg } = svgOf(c.el);
      const vb = svg.viewBox.baseVal;
      const sx = vb && vb.width ? w / vb.width : PX / 3.78, sy = vb && vb.height ? h / vb.height : PX / 3.78;
      eyes = [...svg.querySelectorAll("circle")]
        .map((e) => ({ x: e.cx.baseVal.value * sx - w / 2, y: h - e.cy.baseVal.value * sy, r: e.r.baseVal.value * sx }))
        .sort((a, b) => b.r - a.r)
        .filter((e, i, all) => all.findIndex((o) => Math.hypot(o.x - e.x, o.y - e.y) < o.r) === i);
      eyes = eyes.filter((e) => e.r >= eyes[0].r * 0.7).slice(0, 2);
      // Only one found: the other is its mirror image.
      if (eyes.length === 1) eyes.push({ ...eyes[0], x: -eyes[0].x });
    } catch (_) { /* fall back below */ }
    if (eyes.length < 2 || eyes[0].r < w * 0.08) {
      const k = w / 4.5;
      eyes = [-1, 1].map((s) => ({ x: s * 1.3 * k, y: h - 1.0 * k, r: 0.8 * k }));
    }
    const face = new THREE.MeshStandardMaterial({ color: 0x9a9da3, roughness: 0.95, metalness: 0.2 });
    for (const e of eyes) {
      const can = shadow(new THREE.Mesh(new THREE.CylinderGeometry(e.r, e.r, 1.2, 40, 1, true), mats.silver));
      can.rotation.x = Math.PI / 2; can.position.set(e.x, e.y, 0.6); g.add(can);
      const lip = new THREE.Mesh(new THREE.TorusGeometry(e.r * 0.97, e.r * 0.05, 8, 40), mats.silver);
      lip.position.set(e.x, e.y, 1.2); g.add(lip);
      const mesh = new THREE.Mesh(new THREE.CircleGeometry(e.r * 0.95, 40), face);
      mesh.position.set(e.x, e.y, 1.19); g.add(mesh);
    }
  }

  // ---------------------------------------------------------------- parts
  const pending = [];
  const minMax = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const c of layout.comps) {
    minMax.x0 = Math.min(minMax.x0, c.x / PX); minMax.z0 = Math.min(minMax.z0, c.y / PX);
    minMax.x1 = Math.max(minMax.x1, (c.x + c.w) / PX); minMax.z1 = Math.max(minMax.z1, (c.y + c.h) / PX);
    const center = { x: (c.x + c.w / 2) / PX, z: (c.y + c.h / 2) / PX };
    const firstPin = Object.values(c.pins)[0];
    const ref = firstPin ? { x: firstPin.x / PX, z: firstPin.y / PX } : center;
    const isBoard = BOARDS.has(c.tag) || c.tag === "custom-breadboard";
    let base = !isBoard && onBreadboard(ref.x, ref.z) ? BB_TOP : 0;
    if (c.tag === "wokwi-arduino-nano" && onBreadboard(center.x, center.z)) base = BB_TOP + 0.25;

    if (c.tag === "wokwi-led" && ledModel(c, base)) continue;
    if (c.tag === "wokwi-resistor" && resistorModel(c, base)) continue;
    if (/^wokwi-pushbutton/.test(c.tag) && buttonModel(c, base)) continue;
    if (c.tag === "wokwi-potentiometer" && potModel(c, base)) continue;
    if (c.tag === "wokwi-buzzer" && buzzerModel(c, base)) continue;

    const { nh } = sizes(c);
    const pins = Object.values(c.pins);
    const upright = !isBoard && !FLAT.has(c.tag) && pins.length > 0 && pins.every((p) => p.ny >= nh * 0.8);
    const height = HEIGHT[c.tag] != null ? HEIGHT[c.tag] : 0.3;
    if (!pinTop.has(c.id)) pinTop.set(c.id, () => (upright ? base : base + height));
    if (c.tag === "custom-breadboard") pinTop.set(c.id, () => BB_TOP);
    if (BOARDS.has(c.tag)) boardExtras(c, base);
    pending.push(rasterize(c.el).then((cv) => {
      if (!cv) {
        // No drawing we can read: a plain block of the right size.
        const { nw } = sizes(c);
        const g = partGroup(c, nw / 2, nh / 2, base);
        const box = shadow(new THREE.Mesh(new THREE.BoxGeometry(nw / PX, height, nh / PX), new THREE.MeshStandardMaterial({ color: 0x8a929c })));
        box.position.y = height / 2; g.add(box);
        return;
      }
      if (upright) {
        const ang = (-c.rotation * Math.PI) / 180;
        frontOf.set(c.id, { x: Math.sin(ang) * 0.3, z: Math.cos(ang) * 0.3 });
        const { g, w, h } = uprightPart(c, base, cv);
        if (c.tag === "wokwi-hc-sr04") hcsr04Extras(c, g, w, h);
        addSensorMover(c, g, c.tag === "wokwi-hc-sr04" ? 1.2 : 0.4, h);
      } else {
        const g = flatPart(c, base, height, cv, analyse(cv));
        if (c.tag === "wokwi-analog-joystick") joystickExtras(c, g);
        addSensorMover(c, g, nh / PX / 2, height);
      }
    }).catch((e) => console.warn("3D part failed:", c.tag, e)).finally(render));
  }

  // ---------------------------------------------------------------- wires
  const wireTop = (end) => {
    const f = pinTop.get(end.componentId);
    return f ? f(end.pin) : 0.3;
  };
  // Built once every part is ready: a wire plugs in at its part's real height.
  let disposed = false;
  const buildWires = () => { if (disposed) return; for (const w of layout.wires) {
    if (w.points.length < 2) continue;
    const y0 = wireTop(w.from), y1 = wireTop(w.to);
    const P = w.points.map((p) => ({ x: p.x / PX, z: p.y / PX }));
    const fa = frontOf.get(w.from.componentId), fb = frontOf.get(w.to.componentId);
    if (fa) { P[0] = { x: P[0].x + fa.x, z: P[0].z + fa.z }; }
    if (fb) { const k = P.length - 1; P[k] = { x: P[k].x + fb.x, z: P[k].z + fb.z }; }
    let len = 0;
    for (let i = 1; i < P.length; i++) len += Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z);
    const lift = Math.max(0.5, Math.min(2.2, len * 0.12));
    const a = y0 + 0.7, b = y1 + 0.7;
    const pts = [V(P[0].x, a, P[0].z), V(P[0].x, a + 0.25, P[0].z)];
    for (let i = 1; i < P.length - 1; i++) {
      const t = i / (P.length - 1);
      pts.push(V(P[i].x, a + (b - a) * t + lift * Math.sin(Math.PI * t) + 0.25, P[i].z));
    }
    const last = P[P.length - 1];
    pts.push(V(last.x, b + 0.25, last.z), V(last.x, b, last.z));
    const curve = new THREE.CatmullRomCurve3(pts, false, "centripetal");
    let col;
    try { col = new THREE.Color(w.color); } catch (_) { col = new THREE.Color(0xe5352b); }
    const cable = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(300, pts.length * 6), 0.055, 8, false), new THREE.MeshStandardMaterial({ color: col, roughness: 0.45 }));
    cable.castShadow = true;
    scene.add(cable);
    for (const [p, y] of [[P[0], y0], [last, y1]]) {
      const plug = shadow(new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.7, 0.24), mats.plug));
      plug.position.set(p.x, y + 0.35, p.z);
      scene.add(plug);
    }
  }
  render(); };
  Promise.allSettled(pending).then(buildWires);

  // ---------------------------------------------------------------- mat
  const empty = !layout.comps.length;
  if (empty) { minMax.x0 = -10; minMax.x1 = 10; minMax.z0 = -8; minMax.z1 = 8; }
  const bw = minMax.x1 - minMax.x0, bd = minMax.z1 - minMax.z0;
  const margin = 3;
  const mw = minMax.x1 - minMax.x0 + margin * 2, md = minMax.z1 - minMax.z0 + margin * 2;
  const cx = (minMax.x0 + minMax.x1) / 2, cz = (minMax.z0 + minMax.z1) / 2;
  const grid = document.createElement("canvas");
  grid.width = grid.height = 128;
  const gg = grid.getContext("2d");
  gg.fillStyle = "#1f5f4d"; gg.fillRect(0, 0, 128, 128);
  gg.strokeStyle = "rgba(255,255,255,0.18)"; gg.lineWidth = 2; gg.strokeRect(0, 0, 128, 128);
  gg.strokeStyle = "rgba(255,255,255,0.07)"; gg.lineWidth = 1;
  for (let i = 1; i < 4; i++) { gg.beginPath(); gg.moveTo(i * 32, 0); gg.lineTo(i * 32, 128); gg.moveTo(0, i * 32); gg.lineTo(128, i * 32); gg.stroke(); }
  const gt = new THREE.CanvasTexture(grid);
  gt.colorSpace = THREE.SRGBColorSpace;
  gt.wrapS = gt.wrapT = THREE.RepeatWrapping;
  gt.repeat.set(mw / 2, md / 2); // one square = 2 cm
  const matTop = new THREE.Mesh(new THREE.BoxGeometry(mw, 0.3, md), new THREE.MeshStandardMaterial({ map: gt, roughness: 0.9 }));
  matTop.position.set(cx, -0.15, cz);
  matTop.receiveShadow = true;
  scene.add(matTop);

  return {
    movers,
    empty,
    frameCenter: [cx, 0.5, cz],
    frameSize: Math.max(bw, bd * 1.3) * 0.62,
    update() {
      const now = performance.now();
      let animating = false;
      for (const it of items) if (it.update(now)) animating = true;
      return animating;
    },
    dispose() {
      disposed = true;
      observers.forEach((o) => o.disconnect());
    },
  };
}

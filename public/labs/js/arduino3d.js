// public/labs/js/arduino3d.js — "3D View" for the Arduino Lab.
//
// Shows a ready-made 3D model of a real project (smart bin, automatic
// gate, ...) whose moving parts are LINKED to components in the student's
// circuit. It never simulates anything itself: the real avr8js simulation
// in arduinoLab.js keeps running the student's compiled sketch exactly as
// before, and this view only
//   - READS the live state the simulator already writes onto each part's
//     element every frame (servo.angle, led.value, buzzer.hasSignal), and
//   - WRITES sensor inputs (an object's distance from an HC-SR04, whether
//     something is in front of a PIR) the exact same way the selection
//     toolbar's slider/toggle already does.
// So if the student's code is wrong, the 3D model misbehaves too — which
// is the point.
//
// three.js is loaded lazily on first open (it's ~600KB) so the Lab doesn't
// get slower for students who never open the 3D View.

const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";
const STORAGE_KEY = "arduino3d:" + location.pathname;

const TAG_NAMES = {
  "wokwi-servo": "Servo",
  "wokwi-hc-sr04": "Ultrasonic (HC-SR04)",
  "wokwi-pir-motion-sensor": "PIR motion sensor",
  "wokwi-led": "LED",
  "wokwi-buzzer": "Buzzer",
};

// ---------------------------------------------------------------------
// Scene catalog. Each scene declares:
//   slots: what it can link to. kind "output" = driven BY the sketch,
//          "input" = a sensor the 3D view feeds. `optional` slots can be
//          left unlinked.
//   cmPerUnit: scale between scene units and real centimetres (what an
//          HC-SR04 reports / a PIR's range is measured in).
//   pirRangeCm: how close the moving object must be to trigger a PIR.
//   build(THREE, scene): creates the meshes, returns
//          { mover, moverAxis, moverMin, moverMax, sensorPos, update(state) }
//          — `mover` is the object the student drags (hand, car) along one
//          axis toward the sensor.
// ---------------------------------------------------------------------
const SCENES = {
  "smart-bin": {
    name: "Smart Bin",
    waveLabel: "👋 Wave",
    hint: "Drag the hand toward the bin (or press Wave). Your sketch reads the distance from the ultrasonic sensor and should turn the servo to open the lid.",
    cmPerUnit: 10, // bin is 40×60×40 cm
    pirRangeCm: 60,
    slots: [
      { key: "lid", label: "Lid hinge", kind: "output", accepts: ["wokwi-servo"] },
      { key: "sensor", label: "Hand sensor", kind: "input", accepts: ["wokwi-hc-sr04", "wokwi-pir-motion-sensor"] },
      { key: "led", label: "Status light", kind: "output", accepts: ["wokwi-led"], optional: true },
      { key: "buzzer", label: "Beeper", kind: "output", accepts: ["wokwi-buzzer"], optional: true },
    ],
    camera: { target: [0, 3, 5], radius: 17, theta: 1.0, phi: 1.15 },
    build(THREE, scene) {
      const W = 4, H = 6, D = 4, T = 0.12;
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2f9e6e, roughness: 0.55 });
      const innerMat = new THREE.MeshStandardMaterial({ color: 0x1d5e43, roughness: 0.9, side: THREE.DoubleSide });
      const body = new THREE.Group();
      const wall = (w, h, d, x, y, z) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), bodyMat);
        m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; body.add(m);
      };
      wall(W, H, T, 0, H / 2, D / 2 - T / 2);   // front
      wall(W, H, T, 0, H / 2, -D / 2 + T / 2);  // back
      wall(T, H, D, -W / 2 + T / 2, H / 2, 0);  // left
      wall(T, H, D, W / 2 - T / 2, H / 2, 0);   // right
      wall(W, T, D, 0, T / 2, 0);               // floor
      const inside = new THREE.Mesh(new THREE.PlaneGeometry(W - 2 * T, D - 2 * T), innerMat);
      inside.rotation.x = -Math.PI / 2; inside.position.y = 0.4; body.add(inside);
      // recycling stripe
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, 0.35, D + 0.02), new THREE.MeshStandardMaterial({ color: 0xf5f5f5 }));
      stripe.position.y = 2.2; body.add(stripe);
      scene.add(body);

      // Lid hinged along the BACK top edge — a Group whose origin IS the
      // hinge, so rotating it swings the lid open like the real thing.
      const lidPivot = new THREE.Group();
      lidPivot.position.set(0, H, -D / 2);
      const lid = new THREE.Mesh(new THREE.BoxGeometry(W + 0.2, 0.2, D + 0.2), new THREE.MeshStandardMaterial({ color: 0x237a55, roughness: 0.5 }));
      lid.position.set(0, 0.1, D / 2); lid.castShadow = true;
      lidPivot.add(lid);
      const handle = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.15, 0.25), new THREE.MeshStandardMaterial({ color: 0x333333 }));
      handle.position.set(0, 0.25, D - 0.1); lidPivot.add(handle);
      scene.add(lidPivot);

      // HC-SR04-style sensor on the front, near the top (fixed to the body
      // so it keeps measuring while the lid moves).
      const sensorY = H - 0.7, sensorZ = D / 2 + 0.05;
      const board = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.6, 0.08), new THREE.MeshStandardMaterial({ color: 0x1b5fa8 }));
      board.position.set(0, sensorY, sensorZ); scene.add(board);
      const eyeMat = new THREE.MeshStandardMaterial({ color: 0xc0c4c8, metalness: 0.7, roughness: 0.3 });
      for (const x of [-0.42, 0.42]) {
        const eye = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.25, 24), eyeMat);
        eye.rotation.x = Math.PI / 2; eye.position.set(x, sensorY, sensorZ + 0.12); scene.add(eye);
      }

      // Status light + beeper on the lid-side of the front panel.
      const ledMat = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0x000000 });
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 16), ledMat);
      led.position.set(1.4, sensorY, sensorZ + 0.08); scene.add(led);
      const beeper = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.14, 24), new THREE.MeshStandardMaterial({ color: 0x111111 }));
      beeper.rotation.x = Math.PI / 2; beeper.position.set(-1.4, sensorY, sensorZ + 0.08); scene.add(beeper);

      // The hand: palm + 4 fingers + thumb, reaching toward the bin.
      const hand = new THREE.Group();
      const skin = new THREE.MeshStandardMaterial({ color: 0xe0ac69, roughness: 0.7 });
      const palm = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.0, 0.3), skin); hand.add(palm);
      for (let i = 0; i < 4; i++) {
        const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.45, 4, 8), skin);
        f.position.set(-0.33 + i * 0.22, 0.75, 0); hand.add(f);
      }
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.35, 4, 8), skin);
      thumb.position.set(0.55, 0.15, 0); thumb.rotation.z = -0.8; hand.add(thumb);
      hand.rotation.x = -Math.PI / 2 + 0.25; // palm facing the sensor
      hand.position.set(0, sensorY, sensorZ + 6.5); // fingertips ~50 cm away
      hand.traverse((n) => { if (n.isMesh) n.castShadow = true; });
      scene.add(hand);

      let lidAngle = 0;
      return {
        mover: hand,
        moverAxis: "z",
        // Fingertips reach ~1.05 units in front of the hand's centre
        // (fingers are along local +y, rotated to point at the bin).
        moverMin: sensorZ + 0.25 + 1.05 + 0.2, // fingertips ~2 cm from the sensor
        moverMax: sensorZ + 15,
        sensorFace: sensorZ + 0.25,
        moverFrontOffset: 1.05,
        update(s) {
          // servo 0° = closed; opening follows the servo angle, capped
          // at 110° so a servo.write(180) doesn't fold the lid through
          // the bin's back wall.
          const target = s.lid == null ? 0 : Math.min(s.lid, 110);
          lidAngle += (target - lidAngle) * 0.25;
          lidPivot.rotation.x = -THREE.MathUtils.degToRad(lidAngle);
          ledMat.color.setHex(s.led ? 0xff3030 : 0x550000);
          ledMat.emissive.setHex(s.led ? 0xff2020 : 0x000000);
          beeper.scale.setScalar(s.buzzer ? 1 + 0.12 * Math.sin(performance.now() / 40) : 1);
        },
      };
    },
  },

  "auto-gate": {
    name: "Automatic Gate",
    waveLabel: "🚗 Drive up",
    hint: "Drag the car toward the gate. Your sketch reads the sensor on the post and should raise the barrier with the servo. The car can't pass a closed barrier.",
    cmPerUnit: 100, // 1 unit = 1 m
    pirRangeCm: 300,
    slots: [
      { key: "arm", label: "Barrier arm", kind: "output", accepts: ["wokwi-servo"] },
      { key: "sensor", label: "Car sensor", kind: "input", accepts: ["wokwi-hc-sr04", "wokwi-pir-motion-sensor"] },
      { key: "red", label: "Red lamp", kind: "output", accepts: ["wokwi-led"], optional: true },
      { key: "green", label: "Green lamp", kind: "output", accepts: ["wokwi-led"], optional: true },
      { key: "buzzer", label: "Beeper", kind: "output", accepts: ["wokwi-buzzer"], optional: true },
    ],
    camera: { target: [0, 1, 5], radius: 21, theta: 0.8, phi: 1.0 },
    build(THREE, scene) {
      const road = new THREE.Mesh(new THREE.PlaneGeometry(6, 40), new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.95 }));
      road.rotation.x = -Math.PI / 2; road.position.set(0, 0.01, 4); road.receiveShadow = true; scene.add(road);
      for (let z = -14; z < 24; z += 3) {
        const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 1.4), new THREE.MeshStandardMaterial({ color: 0xf2f2f2 }));
        dash.rotation.x = -Math.PI / 2; dash.position.set(0, 0.02, z); scene.add(dash);
      }
      const postMat = new THREE.MeshStandardMaterial({ color: 0xd0d4da, metalness: 0.3, roughness: 0.5 });
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.4, 0.5), postMat);
      post.position.set(-3.5, 0.7, 0); post.castShadow = true; scene.add(post);

      const armPivot = new THREE.Group();
      armPivot.position.set(-3.5, 1.25, 0.32);
      const armMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
      const arm = new THREE.Mesh(new THREE.BoxGeometry(7, 0.18, 0.1), armMat);
      arm.position.x = 3.5; arm.castShadow = true; armPivot.add(arm);
      for (let i = 0; i < 4; i++) {
        const band = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.19, 0.11), new THREE.MeshStandardMaterial({ color: 0xe03131 }));
        band.position.x = 1.2 + i * 1.6; armPivot.add(band);
      }
      scene.add(armPivot);

      // Sensor on the post, facing oncoming traffic (+z).
      const sensorY = 0.55, sensorZ = 0.3;
      const board = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.18, 0.05), new THREE.MeshStandardMaterial({ color: 0x1b5fa8 }));
      board.position.set(-3.5, sensorY, sensorZ); scene.add(board);

      // Lamp head on top of the post.
      const lampBox = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.8, 0.3), new THREE.MeshStandardMaterial({ color: 0x222222 }));
      lampBox.position.set(-3.5, 1.9, 0); scene.add(lampBox);
      const redMat = new THREE.MeshStandardMaterial({ color: 0x440000 });
      const greenMat = new THREE.MeshStandardMaterial({ color: 0x003300 });
      const redLamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), redMat);
      redLamp.position.set(-3.5, 2.08, 0.16); scene.add(redLamp);
      const greenLamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), greenMat);
      greenLamp.position.set(-3.5, 1.75, 0.16); scene.add(greenLamp);

      // The car, driving toward -z. Its origin is its centre; front bumper
      // is at z - CAR_HALF.
      const CAR_HALF = 2.1;
      const car = new THREE.Group();
      const paint = new THREE.MeshStandardMaterial({ color: 0x2563eb, metalness: 0.4, roughness: 0.4 });
      const bodyM = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.2), paint); bodyM.position.y = 0.55; car.add(bodyM);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 2.2), new THREE.MeshStandardMaterial({ color: 0x9ec5ff, metalness: 0.2, roughness: 0.1 }));
      cabin.position.set(0, 1.1, 0.2); car.add(cabin);
      const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111 });
      for (const [x, z] of [[-0.9, 1.3], [0.9, 1.3], [-0.9, -1.3], [0.9, -1.3]]) {
        const w = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.25, 18), wheelMat);
        w.rotation.z = Math.PI / 2; w.position.set(x, 0.33, z); car.add(w);
      }
      car.traverse((n) => { if (n.isMesh) n.castShadow = true; });
      car.position.set(0, 0, 10); // bumper ~7.6 m out: beyond HC-SR04 range
      scene.add(car);

      let armAngle = 0;
      return {
        mover: car,
        moverAxis: "z",
        moverMin: -14,
        moverMax: 22,
        sensorFace: sensorZ,
        moverFrontOffset: CAR_HALF,
        // A closed barrier physically blocks the car — students see the
        // car stop dead at the arm until their code raises it.
        constrain(z) {
          const armClear = armAngle > 60;
          const stopZ = 0.32 + 0.1 + CAR_HALF;
          if (!armClear && z < stopZ && car.position.z >= stopZ - 0.01) return stopZ;
          return z;
        },
        update(s) {
          const target = s.arm == null ? 0 : Math.min(s.arm, 90);
          armAngle += (target - armAngle) * 0.2;
          armPivot.rotation.z = THREE.MathUtils.degToRad(armAngle);
          redMat.color.setHex(s.red ? 0xff2a2a : 0x440000);
          redMat.emissive.setHex(s.red ? 0xff0000 : 0x000000);
          greenMat.color.setHex(s.green ? 0x33ff66 : 0x003300);
          greenMat.emissive.setHex(s.green ? 0x00cc33 : 0x000000);
          lampBox.scale.x = s.buzzer ? 1 + 0.06 * Math.sin(performance.now() / 40) : 1;
        },
      };
    },
  },
};

// ---------------------------------------------------------------------
// Panel controller
// ---------------------------------------------------------------------
let THREE = null;
let state = null; // live scene state while the panel is open

function bridge() { return window.ArduinoLabBridge; }
function components() { return bridge() ? bridge().getComponents() : []; }

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); } catch (_) { return {}; }
}
function save(data) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (_) { /* private mode */ }
}

// Human labels like "Servo 1", "Servo 2" — numbered per type in canvas order.
function labelComponents() {
  const counts = {};
  const labels = new Map();
  for (const c of components()) {
    if (!TAG_NAMES[c.tag]) continue;
    counts[c.tag] = (counts[c.tag] || 0) + 1;
    labels.set(c.id, TAG_NAMES[c.tag] + " " + counts[c.tag]);
  }
  return labels;
}

// Saved links first (if that part still exists and still fits the slot),
// then auto-link every remaining slot to the first unused matching part.
function resolveLinks(sceneDef, saved) {
  const comps = components();
  const used = new Set();
  const links = {};
  for (const slot of sceneDef.slots) {
    const id = saved && saved[slot.key];
    if (id === "") { links[slot.key] = ""; continue; } // explicitly "not linked"
    const c = id && comps.find((x) => x.id === id && slot.accepts.includes(x.tag));
    if (c) { links[slot.key] = c.id; used.add(c.id); }
  }
  for (const slot of sceneDef.slots) {
    if (links[slot.key] !== undefined) continue;
    const c = comps.find((x) => slot.accepts.includes(x.tag) && !used.has(x.id));
    links[slot.key] = c ? c.id : "";
    if (c) used.add(c.id);
  }
  return links;
}

function el(id) { return document.getElementById(id); }

function renderLinks() {
  const box = el("view3dLinks");
  if (!box || !state) return;
  const labels = labelComponents();
  const comps = components();
  box.innerHTML = "";
  for (const slot of state.def.slots) {
    const row = document.createElement("label");
    row.className = "v3d-link";
    const name = document.createElement("span");
    name.className = "v3d-link-name";
    name.textContent = (slot.kind === "input" ? "⬅ " : "➡ ") + slot.label + (slot.optional ? " (optional)" : "");
    name.title = slot.kind === "input"
      ? "Input: the 3D view feeds this sensor's reading to your sketch."
      : "Output: your sketch drives this part of the model.";
    const sel = document.createElement("select");
    const none = document.createElement("option");
    none.value = ""; none.textContent = "— not linked —";
    sel.appendChild(none);
    for (const c of comps) {
      if (!slot.accepts.includes(c.tag)) continue;
      const o = document.createElement("option");
      o.value = c.id; o.textContent = labels.get(c.id) || c.tag;
      sel.appendChild(o);
    }
    sel.value = state.links[slot.key] || "";
    sel.addEventListener("change", () => {
      state.links[slot.key] = sel.value;
      const saved = loadSaved();
      saved.links = saved.links || {};
      saved.links[state.id] = { ...state.links };
      save(saved);
      renderStatus();
    });
    row.append(name, sel);
    box.appendChild(row);
  }
  state.componentSignature = comps.map((c) => c.id).join(",");
  renderStatus();
}

function renderStatus() {
  const s = el("view3dStatus");
  if (!s || !state) return;
  const missing = state.def.slots.filter((sl) => !sl.optional && !state.links[sl.key]);
  if (missing.length) {
    const need = missing.map((sl) => sl.accepts.map((t) => TAG_NAMES[t]).join(" or ")).join(", ");
    s.textContent = "Add to your circuit and link: " + need + ".";
    s.className = "v3d-status v3d-status--warn";
  } else {
    s.textContent = state.def.hint;
    s.className = "v3d-status";
  }
}

function getComp(id) { return id ? components().find((c) => c.id === id) : null; }

// Feeds the moving object's position to the linked sensor exactly like
// the toolbar does (see arduinoLab.js's componentSliderInput / sensor
// toggle handlers), so the running sketch sees it immediately.
function feedSensor(distanceCm) {
  const comp = getComp(state.links.sensor);
  if (!comp) return;
  if (comp.tag === "wokwi-hc-sr04") {
    const v = Math.round(Math.max(2, Math.min(400, distanceCm)));
    if (comp.sensorValue !== v) {
      comp.sensorValue = v;
      comp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
      state.toolbarDirty = true;
    }
  } else if (comp.tag === "wokwi-pir-motion-sensor") {
    const triggered = distanceCm <= state.def.pirRangeCm;
    if (!!comp.sensorTriggered !== triggered) {
      comp.sensorTriggered = triggered;
      comp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
      state.toolbarDirty = true;
    }
  }
}

function readOutputs() {
  const out = {};
  for (const slot of state.def.slots) {
    if (slot.kind !== "output") continue;
    const comp = getComp(state.links[slot.key]);
    if (!comp) { out[slot.key] = null; continue; }
    if (comp.tag === "wokwi-servo") out[slot.key] = Number(comp.el.angle) || 0;
    else if (comp.tag === "wokwi-led") out[slot.key] = !!comp.el.value;
    else if (comp.tag === "wokwi-buzzer") out[slot.key] = !!comp.el.hasSignal;
  }
  return out;
}

function updateCamera() {
  const c = state.cam;
  const t = c.target;
  state.camera.position.set(
    t.x + c.radius * Math.sin(c.phi) * Math.sin(c.theta),
    t.y + c.radius * Math.cos(c.phi),
    t.z + c.radius * Math.sin(c.phi) * Math.cos(c.theta)
  );
  state.camera.lookAt(t);
}

function fit() {
  if (!state) return;
  const wrap = el("view3dCanvasWrap");
  const w = wrap.clientWidth || 1, h = wrap.clientHeight || 1;
  state.renderer.setSize(w, h, false);
  state.camera.aspect = w / h;
  state.camera.updateProjectionMatrix();
}

function buildScene(sceneId) {
  teardownScene();
  const def = SCENES[sceneId] || SCENES["smart-bin"];
  const wrap = el("view3dCanvasWrap");
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  renderer.domElement.style.display = "block";
  renderer.domElement.style.touchAction = "none";
  wrap.innerHTML = "";
  wrap.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdfe6ee);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(8, 14, 10); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20 });
  scene.add(sun);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0xc9d3c0, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  const built = def.build(THREE, scene);

  const saved = loadSaved();
  state = {
    id: sceneId, def, renderer, scene, camera, built,
    links: resolveLinks(def, saved.links && saved.links[sceneId]),
    cam: { target: new THREE.Vector3(...def.camera.target), radius: def.camera.radius, theta: def.camera.theta, phi: def.camera.phi },
    raf: 0, wave: null, toolbarDirty: false, lastToolbarRefresh: 0,
  };
  updateCamera();
  fit();
  const waveBtn = el("view3dWave");
  if (waveBtn) waveBtn.textContent = def.waveLabel || "Wave";
  renderLinks();
  bindPointer();
  loop();
}

function teardownScene() {
  if (!state) return;
  cancelAnimationFrame(state.raf);
  state.unbindPointer && state.unbindPointer();
  state.scene.traverse((n) => {
    if (n.geometry) n.geometry.dispose();
    if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.dispose());
  });
  state.renderer.dispose();
  state = null;
}

function distanceCm() {
  const b = state.built;
  const front = b.mover.position[b.moverAxis] - b.moverFrontOffset;
  const d = front - b.sensorFace;
  // Behind the sensor (e.g. the car already drove past it): out of range.
  if (d < 0) return 400;
  return d * state.def.cmPerUnit;
}

function setMover(v) {
  const b = state.built;
  v = Math.max(b.moverMin, Math.min(b.moverMax, v));
  if (b.constrain) v = b.constrain(v);
  b.mover.position[b.moverAxis] = v;
}

function loop() {
  if (!state) return;
  state.raf = requestAnimationFrame(loop);

  // "Wave" animation: approach, hold, retreat.
  if (state.wave) {
    const w = state.wave;
    const t = (performance.now() - w.start) / 1000;
    const b = state.built;
    const near = b.sensorFace + b.moverFrontOffset + 10 / state.def.cmPerUnit; // ~10 cm (bin) / 10 m scaled
    const target = t < 1.2 ? w.from + (near - w.from) * (t / 1.2)
      : t < 3.7 ? near
      : t < 4.9 ? near + (w.from - near) * ((t - 3.7) / 1.2)
      : null;
    // On a slow device one frame can jump past the retreat phase entirely
    // — always finish back where the wave started.
    if (target === null) { setMover(w.from); state.wave = null; }
    else setMover(target);
  }

  const d = distanceCm();
  feedSensor(d);
  state.built.update(readOutputs());

  const hud = el("view3dDistance");
  if (hud) {
    const sensor = getComp(state.links.sensor);
    hud.textContent = !sensor ? "" : sensor.tag === "wokwi-pir-motion-sensor"
      ? (d <= state.def.pirRangeCm ? "PIR: motion detected" : "PIR: idle")
      : "Distance: " + (d >= 400 ? "out of range" : Math.round(d) + " cm");
  }

  // Keep the selection-toolbar slider in step with the 3D object (at most
  // ~5×/s — re-rendering the toolbar every frame is wasteful).
  const now = performance.now();
  if (state.toolbarDirty && now - state.lastToolbarRefresh > 200) {
    state.toolbarDirty = false;
    state.lastToolbarRefresh = now;
    bridge() && bridge().refreshToolbar();
  }

  // Parts added/removed on the canvas while the panel is open.
  if (now - (state.lastSigCheck || 0) > 1000) {
    state.lastSigCheck = now;
    const sig = components().map((c) => c.id).join(",");
    if (sig !== state.componentSignature) {
      const saved = loadSaved();
      state.links = resolveLinks(state.def, saved.links && saved.links[state.id]);
      renderLinks();
    }
  }

  state.renderer.render(state.scene, state.camera);
}

// Drag the hand/car if the pointer lands on it; otherwise orbit the
// camera. Wheel / pinch zooms.
function bindPointer() {
  const canvas = state.renderer.domElement;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane();
  const hit = new THREE.Vector3();
  let mode = null, lastX = 0, lastY = 0, grabOffset = 0;
  const pointers = new Map();
  let pinchDist = 0;

  function toNdc(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }
  function pointOnDragPlane(e) {
    toNdc(e);
    ray.setFromCamera(ndc, state.camera);
    return ray.ray.intersectPlane(plane, hit) ? hit : null;
  }

  const down = (e) => {
    pointers.set(e.pointerId, e);
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      mode = "pinch";
      return;
    }
    state.wave = null;
    toNdc(e);
    ray.setFromCamera(ndc, state.camera);
    const mover = state.built.mover;
    if (ray.intersectObject(mover, true).length) {
      // Drag on a horizontal plane through the object, project onto its axis.
      plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), mover.position);
      const p = pointOnDragPlane(e);
      grabOffset = p ? mover.position[state.built.moverAxis] - p[state.built.moverAxis] : 0;
      mode = "drag";
      canvas.style.cursor = "grabbing";
    } else {
      mode = "orbit";
    }
    lastX = e.clientX; lastY = e.clientY;
  };
  const move = (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, e);
    if (mode === "pinch" && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinchDist) zoom(pinchDist / d);
      pinchDist = d;
      return;
    }
    if (mode === "drag") {
      const p = pointOnDragPlane(e);
      if (p) setMover(p[state.built.moverAxis] + grabOffset);
    } else if (mode === "orbit") {
      state.cam.theta -= (e.clientX - lastX) * 0.008;
      state.cam.phi = Math.max(0.25, Math.min(1.5, state.cam.phi - (e.clientY - lastY) * 0.006));
      updateCamera();
    } else {
      // hover feedback
      toNdc(e);
      ray.setFromCamera(ndc, state.camera);
      canvas.style.cursor = ray.intersectObject(state.built.mover, true).length ? "grab" : "default";
    }
    lastX = e.clientX; lastY = e.clientY;
  };
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) { mode = null; canvas.style.cursor = "default"; }
  };
  function zoom(factor) {
    state.cam.radius = Math.max(5, Math.min(40, state.cam.radius * factor));
    updateCamera();
  }
  const wheel = (e) => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.1 : 0.9); };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", wheel, { passive: false });
  state.unbindPointer = () => {
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointercancel", up);
    canvas.removeEventListener("wheel", wheel);
  };
}

async function openPanel() {
  const panel = el("view3dPanel");
  panel.hidden = false;
  el("view3dBtn")?.classList.add("lab-icon-btn--active");
  if (!THREE) {
    el("view3dCanvasWrap").innerHTML = '<div class="v3d-loading">Loading 3D…</div>';
    try {
      THREE = await import(THREE_URL);
    } catch (err) {
      el("view3dCanvasWrap").innerHTML = '<div class="v3d-loading">Couldn\'t load the 3D engine — check your internet connection and try again.</div>';
      return;
    }
  }
  const saved = loadSaved();
  const select = el("view3dScene");
  select.value = SCENES[saved.scene] ? saved.scene : "smart-bin";
  buildScene(select.value);
}

function closePanel() {
  teardownScene();
  el("view3dPanel").hidden = true;
  el("view3dBtn")?.classList.remove("lab-icon-btn--active");
}

function init() {
  const btn = el("view3dBtn");
  const panel = el("view3dPanel");
  if (!btn || !panel) return;
  const select = el("view3dScene");
  select.innerHTML = Object.entries(SCENES).map(([id, s]) => `<option value="${id}">${s.name}</option>`).join("");
  btn.addEventListener("click", () => (panel.hidden ? openPanel() : closePanel()));
  el("view3dClose").addEventListener("click", closePanel);
  select.addEventListener("change", () => {
    const saved = loadSaved();
    saved.scene = select.value;
    save(saved);
    if (THREE) buildScene(select.value);
  });
  el("view3dWave").addEventListener("click", () => {
    if (!state) return;
    state.wave = { start: performance.now(), from: state.built.mover.position[state.built.moverAxis] };
  });
  el("view3dResetCam").addEventListener("click", () => {
    if (!state) return;
    const c = state.def.camera;
    state.cam = { target: new THREE.Vector3(...c.target), radius: c.radius, theta: c.theta, phi: c.phi };
    updateCamera();
  });
  window.addEventListener("resize", () => requestAnimationFrame(fit));
  if (window.ResizeObserver) new ResizeObserver(() => fit()).observe(el("view3dCanvasWrap"));
}

init();

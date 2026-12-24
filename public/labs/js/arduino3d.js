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

import { mountBuilder } from "./arduino3dBuilder.js";
import { buildCircuitScene } from "./arduino3dCircuit.js";

const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";
const STORAGE_KEY = "arduino3d:" + location.pathname;

const TAG_NAMES = {
  "wokwi-servo": "Servo",
  "wokwi-hc-sr04": "Ultrasonic (HC-SR04)",
  "wokwi-pir-motion-sensor": "PIR motion sensor",
  "wokwi-led": "LED",
  "wokwi-buzzer": "Buzzer",
  "wokwi-rgb-led": "RGB LED",
  "wokwi-neopixel": "NeoPixel",
  "wokwi-stepper-motor": "Stepper motor",
  "wokwi-ks2e-m-dc5": "Relay",
  "custom-relay-module": "Relay module",
  "custom-dc-motor": "DC motor",
};

// ---------------------------------------------------------------------
// Scene catalog. Each scene declares:
//   slots: what it can link to. kind "output" = driven BY the sketch,
//          "input" = a sensor the 3D view feeds. `optional` slots can be
//          left unlinked.
//   cmPerUnit: scale between scene units and real centimetres (what an
//          HC-SR04 reports / a PIR's range is measured in).
//   pirRangeCm: how close the moving object must be to trigger a PIR.
//   build(THREE, scene, components): creates the meshes, returns
//          { movers: [...], update(outputs) -> stillAnimating }
//          — each mover is an object the student drags (hand, car, block)
//          along one axis toward a sensor: { obj, axis, min, max,
//          sensorFace, frontOffset, slot (linked scenes) | comp (workbench),
//          constrain? }. update() returning false lets the view stop
//          redrawing, which keeps the simulator (same thread) at full speed.
//   dynamic: true (workbench) — no slots; the scene is rebuilt from
//          whatever parts are on the canvas.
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
        movers: [{
          obj: hand,
          slot: "sensor",
          axis: "z",
          // Fingertips reach ~1.05 units in front of the hand's centre
          // (fingers are along local +y, rotated to point at the bin).
          min: sensorZ + 0.25 + 1.05 + 0.2, // fingertips ~2 cm from the sensor
          max: sensorZ + 15,
          sensorFace: sensorZ + 0.25,
          frontOffset: 1.05,
        }],
        // Returns true while still animating, so the view keeps redrawing
        // until the lid settles (and stops redrawing once it has).
        update(s) {
          // servo 0° = closed; opening follows the servo angle, capped
          // at 110° so a servo.write(180) doesn't fold the lid through
          // the bin's back wall.
          const target = s.lid == null ? 0 : Math.min(s.lid, 110);
          lidAngle += (target - lidAngle) * 0.25;
          if (Math.abs(target - lidAngle) < 0.05) lidAngle = target;
          lidPivot.rotation.x = -THREE.MathUtils.degToRad(lidAngle);
          ledMat.color.setHex(s.led ? 0xff3030 : 0x550000);
          ledMat.emissive.setHex(s.led ? 0xff2020 : 0x000000);
          beeper.scale.setScalar(s.buzzer ? 1 + 0.12 * Math.sin(performance.now() / 40) : 1);
          return lidAngle !== target || !!s.buzzer;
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
        movers: [{
          obj: car,
          slot: "sensor",
          axis: "z",
          min: -14,
          max: 22,
          sensorFace: sensorZ,
          frontOffset: CAR_HALF,
          // A closed barrier physically blocks the car — students see the
          // car stop dead at the arm until their code raises it.
          constrain(z) {
            const armClear = armAngle > 60;
            const stopZ = 0.32 + 0.1 + CAR_HALF;
            if (!armClear && z < stopZ && car.position.z >= stopZ - 0.01) return stopZ;
            return z;
          },
        }],
        update(s) {
          const target = s.arm == null ? 0 : Math.min(s.arm, 90);
          armAngle += (target - armAngle) * 0.2;
          if (Math.abs(target - armAngle) < 0.05) armAngle = target;
          armPivot.rotation.z = THREE.MathUtils.degToRad(armAngle);
          redMat.color.setHex(s.red ? 0xff2a2a : 0x440000);
          redMat.emissive.setHex(s.red ? 0xff0000 : 0x000000);
          greenMat.color.setHex(s.green ? 0x33ff66 : 0x003300);
          greenMat.emissive.setHex(s.green ? 0x00cc33 : 0x000000);
          lampBox.scale.x = s.buzzer ? 1 + 0.06 * Math.sin(performance.now() / 40) : 1;
          return armAngle !== target || !!s.buzzer;
        },
      };
    },
  },
  // The student's own model, built from basic shapes and linked to their
  // circuit — see arduino3dBuilder.js. Saved with the project.
  "my-model": {
    name: "My Model (build your own)",
    builder: true,
    slots: [],
    cmPerUnit: 1,
    pirRangeCm: 100,
    camera: { target: [0, 8, 5], radius: 95, theta: 0.6, phi: 0.95 },
    build: () => ({ movers: [], update: () => false }),
  },

  // The student's own circuit in 3D, exactly as laid out on the canvas —
  // board, breadboard, every part and every wire — animated live by the
  // simulation. See arduino3dCircuit.js.
  circuit: {
    name: "3D Circuit (your layout)",
    waveLabel: "👋 Wave",
    hint: "Your circuit in 3D, live: press ▶ Run and watch it work. Drag to look around, scroll to zoom. Drag the orange block toward a distance/motion sensor.",
    cmPerUnit: 1,
    pirRangeCm: 25,
    slots: [],
    dynamic: true,
    layoutAware: true,
    zoomRange: [3, 140],
    camera: { target: [0, 0, 0], radius: 40, theta: 0.0, phi: 0.85 },
    build: (THREE, scene, comps, ctx) => buildCircuitScene(THREE, scene, comps, ctx),
  },

  // Works for ANY circuit: every part the simulator drives gets a 3D
  // stand-in on a workbench (servo with a moving horn, glowing LED, pulsing
  // buzzer, spinning stepper...), and every ultrasonic/PIR sensor gets its
  // own draggable block in front of it. No linking needed — it reads the
  // circuit directly. Parts the simulator doesn't animate are shown as a
  // labelled grey block so nothing silently disappears.
  workbench: {
    name: "Workbench (any project)",
    waveLabel: "👋 Wave",
    hint: "Every part in your circuit appears here. Drag a block toward a sensor (or press Wave) and watch your outputs react.",
    cmPerUnit: 10,
    pirRangeCm: 100,
    slots: [],
    dynamic: true,
    camera: { target: [0, 0.5, 2.5], radius: 15, theta: 0.35, phi: 0.95 },
    build(THREE, scene, comps) {
      const items = []; // { comp, update(): animating }
      const movers = [];
      const table = new THREE.Mesh(new THREE.BoxGeometry(1, 0.3, 1), new THREE.MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.8 }));
      table.receiveShadow = true;
      scene.add(table);

      const label = (text) => {
        const c = document.createElement("canvas");
        c.width = 256; c.height = 64;
        const g = c.getContext("2d");
        g.fillStyle = "rgba(20,24,32,0.85)";
        g.fillRect(0, 0, 256, 64);
        g.fillStyle = "#fff";
        g.font = "bold 26px sans-serif";
        g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(text.length > 18 ? text.slice(0, 17) + "…" : text, 128, 32);
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
        s.scale.set(1.6, 0.4, 1);
        return s;
      };
      const mat = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, ...extra });

      const parts = comps.filter((c) => !/arduino|breadboard/.test(c.tag));
      const cols = Math.max(1, Math.ceil(Math.sqrt(parts.length)));
      const SPACING = 3.2;
      parts.forEach((comp, i) => {
        const g = new THREE.Group();
        const col = i % cols, row = Math.floor(i / cols);
        g.position.set((col - (cols - 1) / 2) * SPACING, 0, -row * SPACING);
        scene.add(g);
        const name = comp.tag.replace(/^wokwi-/, "").replace(/-/g, " ");
        const tag = label(name);
        tag.position.set(0, 2.1, 0);
        g.add(tag);

        if (comp.tag === "wokwi-servo") {
          const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.9, 0.6), mat(0x1f4fa8));
          body.position.y = 0.45; body.castShadow = true; g.add(body);
          const horn = new THREE.Group(); horn.position.set(0.3, 0.95, 0); g.add(horn);
          const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.1, 20), mat(0xffffff));
          horn.add(hub);
          const arm = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.06, 0.16), mat(0xffffff));
          arm.position.x = 0.4; horn.add(arm);
          let cur = 0;
          items.push({ update() {
            const t = Number(comp.el.angle) || 0;
            cur += (t - cur) * 0.3; if (Math.abs(t - cur) < 0.05) cur = t;
            horn.rotation.y = THREE.MathUtils.degToRad(cur);
            return cur !== t;
          } });
        } else if (comp.tag === "wokwi-led" || comp.tag === "wokwi-rgb-led" || comp.tag === "wokwi-neopixel") {
          const COLORS = { red: 0xff2020, green: 0x20ff50, blue: 0x2080ff, yellow: 0xffe020, orange: 0xff8a20, white: 0xffffff, purple: 0xb040ff };
          const m = mat(0x333333, { transparent: true, opacity: 0.9 });
          const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.35, 24, 16), m);
          bulb.position.y = 0.6; g.add(bulb);
          const base = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.25, 24), m);
          base.position.y = 0.3; g.add(base);
          const light = new THREE.PointLight(0xffffff, 0, 4); light.position.y = 0.8; g.add(light);
          items.push({ update() {
            let hex = 0;
            if (comp.tag === "wokwi-led") hex = comp.el.value ? (COLORS[comp.el.color] || COLORS.red) : 0;
            else if (comp.tag === "wokwi-rgb-led") hex = (comp.el.ledRed ? 0xff0000 : 0) | (comp.el.ledGreen ? 0x00ff00 : 0) | (comp.el.ledBlue ? 0x0000ff : 0);
            else {
              const n = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) <= 1 ? (Number(v) || 0) * 255 : Number(v))));
              hex = (n(comp.el.r) << 16) | (n(comp.el.g) << 8) | n(comp.el.b);
            }
            m.color.setHex(hex || 0x333333);
            m.emissive.setHex(hex);
            light.color.setHex(hex || 0xffffff);
            light.intensity = hex ? 3 : 0;
            return false;
          } });
        } else if (comp.tag === "wokwi-buzzer") {
          const m = mat(0x111111);
          const b = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.5, 28), m);
          b.position.y = 0.25; g.add(b);
          const rings = [];
          for (let k = 0; k < 3; k++) {
            const r = new THREE.Mesh(new THREE.TorusGeometry(0.6 + k * 0.25, 0.03, 8, 40), mat(0xffb020, { transparent: true, opacity: 0 }));
            r.rotation.x = Math.PI / 2; r.position.y = 0.55; g.add(r); rings.push(r);
          }
          items.push({ update() {
            const on = !!comp.el.hasSignal;
            const t = performance.now() / 300;
            rings.forEach((r, k) => { r.material.opacity = on ? 0.5 + 0.5 * Math.sin(t * 3 - k) : 0; });
            return on;
          } });
        } else if (comp.tag === "wokwi-stepper-motor" || comp.tag === "wokwi-biaxial-stepper") {
          const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.0, 1.2), mat(0x3a3f47, { metalness: 0.5 }));
          body.position.y = 0.5; g.add(body);
          const disc = new THREE.Group(); disc.position.y = 1.05; g.add(disc);
          const d = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.08, 32), mat(0xdddddd));
          disc.add(d);
          const mark = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 0.1), mat(0xe03131));
          mark.position.x = 0.22; disc.add(mark);
          items.push({ update() {
            disc.rotation.y = -THREE.MathUtils.degToRad(Number(comp.el.angle) || 0);
            return false;
          } });
        } else if (comp.tag === "wokwi-ks2e-m-dc5") {
          const m = mat(0x2b2f36);
          const body = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.8, 0.7), m);
          body.position.y = 0.4; g.add(body);
          const lamp = mat(0x330000);
          const ind = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), lamp);
          ind.position.set(0, 0.9, 0); g.add(ind);
          items.push({ update() {
            const on = comp.el.classList.contains("relay-energized-1") || comp.el.classList.contains("relay-energized-2");
            lamp.color.setHex(on ? 0xff3030 : 0x330000);
            lamp.emissive.setHex(on ? 0xff0000 : 0);
            return false;
          } });
        } else if (comp.tag === "wokwi-hc-sr04" || comp.tag === "wokwi-pir-motion-sensor") {
          const isUs = comp.tag === "wokwi-hc-sr04";
          const board = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.6, 0.1), mat(isUs ? 0x1b5fa8 : 0x2e7d32));
          board.position.set(0, 0.6, 0.6); g.add(board);
          if (isUs) {
            for (const x of [-0.38, 0.38]) {
              const eye = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.22, 20), mat(0xc0c4c8, { metalness: 0.7 }));
              eye.rotation.x = Math.PI / 2; eye.position.set(x, 0.6, 0.75); g.add(eye);
            }
          } else {
            const dome = new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xf5f5f5));
            dome.rotation.x = Math.PI / 2; dome.position.set(0, 0.6, 0.65); g.add(dome);
          }
          // Draggable target block in front of the sensor (+z).
          const block = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.3), mat(0xf59f00));
          block.castShadow = true;
          const face = g.position.z + 0.8;
          block.position.set(g.position.x, 0.6, face + 0.15 + 5);
          scene.add(block);
          movers.push({ obj: block, comp, axis: "z", min: face + 0.15 + 0.2, max: face + 0.15 + 12, sensorFace: face, frontOffset: 0.15 });
        } else {
          // Not animated by the simulator (yet): show it, honestly labelled.
          const box = new THREE.Mesh(new THREE.BoxGeometry(1, 0.6, 0.8), mat(0x9aa0a8));
          box.position.y = 0.3; g.add(box);
          tag.material.map.dispose();
          const t2 = label(name + " (static)");
          g.remove(tag); t2.position.copy(tag.position); g.add(t2);
        }
      });

      // Size the table to fit everything (plus room for sensor blocks).
      const rows = Math.max(1, Math.ceil(parts.length / cols));
      table.scale.set(cols * SPACING + 1, 1, rows * SPACING + 4);
      table.position.set(0, -0.15, -(rows - 1) * SPACING / 2 + 1.5);

      return {
        movers,
        empty: parts.length === 0,
        frameCenter: [table.position.x, 0.5, table.position.z],
        frameSize: Math.max(table.scale.x, table.scale.z),
        update() {
          let animating = false;
          for (const it of items) if (it.update()) animating = true;
          return animating;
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
function getComp(id) { return id ? components().find((c) => c.id === id) : null; }
function moverComp(m) { return m.comp || getComp(state.links[m.slot]); }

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
      for (const m of state.built.movers) m.lastFed = undefined;
      renderStatus();
      state.dirty = true;
    });
    row.append(name, sel);
    box.appendChild(row);
  }
  renderStatus();
}

function renderStatus() {
  const s = el("view3dStatus");
  if (!s || !state) return;
  if (state.def.dynamic && state.built.empty) {
    s.textContent = "Add parts to your circuit — each one will appear here in 3D.";
    s.className = "v3d-status v3d-status--warn";
    return;
  }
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

// ---- sensor <-> mover, both directions ----
function moverDistanceCm(m) {
  const front = m.obj.position[m.axis] - m.frontOffset;
  const d = front - m.sensorFace;
  return d < 0 ? 400 : d * state.def.cmPerUnit; // behind the sensor: out of range
}

function setMoverPos(m, v) {
  v = Math.max(m.min, Math.min(m.max, v));
  if (m.constrain) v = m.constrain(v);
  if (m.obj.position[m.axis] !== v) { m.obj.position[m.axis] = v; state.dirty = true; }
}

// Writes the mover's distance into the linked sensor exactly the way the
// selection toolbar's slider/toggle does (see arduinoLab.js), so the running
// sketch reads it on its very next trigger.
function feedSensor(m) {
  const comp = moverComp(m);
  if (!comp) return;
  // The toolbar set this value last (and the 3D object may not even be
  // able to reach it, e.g. 400 cm in the bin scene) — leave it alone until
  // the student drags/waves the object again.
  if (m.toolbarOwned) return;
  const d = moverDistanceCm(m);
  if (comp.tag === "wokwi-hc-sr04") {
    const v = Math.round(Math.max(2, Math.min(400, d)));
    if (comp.sensorValue !== v) {
      comp.sensorValue = v;
      comp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
      state.toolbarDirty = true;
    }
    m.lastFed = v;
  } else if (comp.tag === "wokwi-pir-motion-sensor") {
    const triggered = d <= state.def.pirRangeCm;
    if (!!comp.sensorTriggered !== triggered) {
      comp.sensorTriggered = triggered;
      comp.el.dispatchEvent(new CustomEvent("sensor-value-change"));
      state.toolbarDirty = true;
    }
    m.lastFed = triggered;
  }
}

// The other direction: if the student changed the sensor from the circuit
// toolbar (slider / Idle-Triggered toggle) since we last fed it, move the
// 3D object to match instead of overwriting their value.
function followToolbar(m) {
  const comp = moverComp(m);
  if (!comp || m.lastFed === undefined) return false;
  if (comp.tag === "wokwi-hc-sr04" && comp.sensorValue !== undefined && comp.sensorValue !== m.lastFed) {
    setMoverPos(m, m.sensorFace + m.frontOffset + comp.sensorValue / state.def.cmPerUnit);
    m.lastFed = comp.sensorValue;
    m.toolbarOwned = true;
    return true;
  }
  if (comp.tag === "wokwi-pir-motion-sensor" && !!comp.sensorTriggered !== m.lastFed) {
    const inside = m.sensorFace + m.frontOffset + (state.def.pirRangeCm * 0.5) / state.def.cmPerUnit;
    const outside = m.sensorFace + m.frontOffset + (state.def.pirRangeCm * 1.6) / state.def.cmPerUnit;
    setMoverPos(m, comp.sensorTriggered ? inside : outside);
    m.lastFed = !!comp.sensorTriggered;
    m.toolbarOwned = true;
    return true;
  }
  return false;
}

function readOutputs() {
  const out = {};
  for (const slot of state.def.slots) {
    if (slot.kind !== "output") continue;
    const comp = getComp(state.links[slot.key]);
    if (!comp) { out[slot.key] = null; continue; }
    if (comp.tag === "wokwi-servo") out[slot.key] = Math.round((Number(comp.el.angle) || 0) * 10) / 10;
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
  state.camera.updateMatrixWorld();
  state.dirty = true;
}

function fit() {
  if (!state) return;
  const wrap = el("view3dCanvasWrap");
  const w = wrap.clientWidth || 1, h = wrap.clientHeight || 1;
  state.renderer.setSize(w, h, false);
  state.camera.aspect = w / h;
  state.camera.updateProjectionMatrix();
  state.dirty = true;
}

function buildScene(sceneId, opts = {}) {
  // An automatic rebuild (parts moved on the canvas) keeps the camera where it was.
  const prevCam = opts.keepCam && state && state.id === sceneId
    ? { ...state.cam, target: state.cam.target.clone() } : null;
  teardownScene();
  const def = SCENES[sceneId] || SCENES.workbench;
  const wrap = el("view3dCanvasWrap");
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  // Capped pixel ratio: a 3x phone screen would otherwise render 9x the
  // pixels for no visible benefit, stealing time from the simulator.
  renderer.setPixelRatio(screenPixelRatio());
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
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20 });
  scene.add(sun);
  if (def.builder) {
    // Builder works in centimetres on a 100 cm workplane — a bigger sun
    // shadow box, and no extra ground (the workplane is the ground).
    sun.position.set(40, 90, 50);
    Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, far: 300 });
    scene.background = new THREE.Color(0xf4f7fa);
  } else {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0xc9d3c0, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.31; ground.receiveShadow = true; scene.add(ground);
  }

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  const comps = components();
  const built = def.build(THREE, scene, comps, { bridge: bridge(), requestRender: () => { if (state) state.dirty = true; } });

  const saved = loadSaved();
  state = {
    id: sceneId, def, renderer, scene, camera, built,
    links: resolveLinks(def, saved.links && saved.links[sceneId]),
    cam: { target: new THREE.Vector3(...def.camera.target), radius: def.camera.radius, theta: def.camera.theta, phi: def.camera.phi },
    raf: 0, wave: null, toolbarDirty: false, lastToolbarRefresh: 0,
    dirty: true, lastOutputs: "", lastRender: 0, dragging: false,
    componentSignature: comps.map((c) => c.id + c.tag).join(","),
    layoutSignature: def.layoutAware && bridge().getLayoutSignature ? bridge().getLayoutSignature() : "",
  };
  if (prevCam) {
    Object.assign(state.cam, prevCam);
  } else if (def.dynamic) {
    // Frame the whole bench, however many parts the circuit has.
    const maxR = def.zoomRange ? def.zoomRange[1] : 45;
    state.cam.radius = Math.max(def.zoomRange ? 8 : 12, Math.min(maxR, built.frameSize * 1.9 + 4));
    state.cam.target.set(...built.frameCenter);
  }
  // Start every sensor's object where the sensor's current reading says it is.
  for (const m of built.movers) {
    const comp = moverComp(m);
    if (comp && comp.tag === "wokwi-hc-sr04" && comp.sensorValue !== undefined) {
      m.lastFed = -1; // forces followToolbar to place it from the reading
    } else if (comp && comp.tag === "wokwi-pir-motion-sensor") {
      m.lastFed = !comp.sensorTriggered; // ditto
    }
  }
  updateCamera();
  fit();
  const waveBtn = el("view3dWave");
  if (waveBtn) {
    waveBtn.textContent = def.waveLabel || "Wave";
    waveBtn.hidden = built.movers.length === 0;
  }
  el("view3dPanel").classList.toggle("v3d-wide", !!def.builder);
  if (def.builder) {
    // The builder owns the canvas pointer, the links/properties area, the
    // HUD and the status line.
    state.builder = mountBuilder({
      THREE, scene, camera, canvas: renderer.domElement,
      panel: el("view3dLinks"), statusEl: el("view3dStatus"), hudEl: el("view3dDistance"),
      bridge: bridge(), labelComponents,
      requestRender: () => { if (state) state.dirty = true; },
      toolbarDirty: () => { if (state) state.toolbarDirty = true; },
      orbit: (dx, dy) => {
        state.cam.theta -= dx * 0.008;
        state.cam.phi = Math.max(0.2, Math.min(1.52, state.cam.phi - dy * 0.006));
        updateCamera();
      },
      zoom: (f) => { state.cam.radius = Math.max(5, Math.min(400, state.cam.radius * f)); updateCamera(); },
      // Slide the view sideways/up with the pointer (right-drag / Shift+drag).
      pan: (dx, dy) => {
        const cam = state.camera;
        const k = (state.cam.radius * Math.tan((cam.fov * Math.PI) / 360) * 2) / Math.max(1, renderer.domElement.clientHeight);
        const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
        state.cam.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
        updateCamera();
      },
      resetCamera: () => {
        state.cam.target.set(...def.camera.target);
        Object.assign(state.cam, { radius: def.camera.radius, theta: def.camera.theta, phi: def.camera.phi });
        updateCamera();
      },
      frame: (center, size) => {
        state.cam.target.copy(center);
        state.cam.radius = Math.max(5, Math.min(400, size * 1.6 + 5));
        updateCamera();
      },
      // A 256×192 JPEG of the current view, for Toolbox cards. Read straight
      // after rendering, in the same task, so the WebGL buffer is still there.
      snapshot: () => {
        renderer.render(scene, camera);
        const src = renderer.domElement;
        const c = document.createElement("canvas");
        c.width = 256; c.height = 192;
        const g = c.getContext("2d");
        g.fillStyle = "#f4f7fa"; g.fillRect(0, 0, 256, 192);
        let sw = src.width, sh = src.height, sx = 0, sy = 0;
        if (sw / sh > 256 / 192) { sw = sh * 256 / 192; sx = (src.width - sw) / 2; } else { sh = sw * 192 / 256; sy = (src.height - sh) / 2; }
        g.drawImage(src, sx, sy, sw, sh, 0, 0, 256, 192);
        return c.toDataURL("image/jpeg", 0.8);
      },
      getTarget: () => state.cam.target,
      snap: () => loadSaved().snap !== false,
      setSnap: (on) => { const s = loadSaved(); s.snap = !!on; save(s); },
    });
    // fit() ran before the panel widened — re-fit once layout settles.
    requestAnimationFrame(fit);
  } else {
    renderLinks();
    bindPointer();
  }
  loop();
}

// ---------------- capture: screenshot / copy / record ----------------
// The canvas alone: no page around it. Gizmos and selection outlines are
// hidden for screenshots; a recording shows exactly what you see.
let recording = null;

function captureName() {
  const raw = (document.getElementById("projectNameInput") || {}).value || "arduino-3d";
  const name = raw.trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 50) || "arduino-3d";
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${name}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function downloadBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

// The pixel ratio normally used on screen (kept low so the simulator stays fast).
const screenPixelRatio = () => Math.min(window.devicePixelRatio || 1, 1.5);

// A sharp, high-resolution ratio for screenshots and recordings: the long
// side at least 2560 px (never below the screen's own sharpness), capped at
// about 5 megapixels so the simulator keeps up.
function hiResRatio() {
  const c = state.renderer.domElement;
  const w = c.clientWidth || 1, h = c.clientHeight || 1;
  const r = Math.max(window.devicePixelRatio || 1, 2560 / Math.max(w, h));
  return Math.min(r, Math.sqrt(5.2e6 / (w * h)), 4);
}
function setPixelRatio(r) { state.renderer.setPixelRatio(r); fit(); }

// Render a clean, high-resolution frame and copy it out in the same task
// (the WebGL buffer is only readable until the browser shows the frame).
// The logo is stamped on (the 3D frame is copied to a 2D canvas right
// after rendering, then stamped).
async function captureBlob() {
  if (!state) throw new Error("Open the 3D View first.");
  const logo = window.LabVideo ? await LabVideo.loadLogo() : null;
  if (!state) throw new Error("Open the 3D View first.");
  const before = state.renderer.getPixelRatio();
  if (!recording) setPixelRatio(hiResRatio());
  state.builder && state.builder.setOverlays(false);
  state.renderer.render(state.scene, state.camera);
  const gl = state.renderer.domElement;
  const shot = document.createElement("canvas");
  shot.width = gl.width;
  shot.height = gl.height;
  shot.getContext("2d").drawImage(gl, 0, 0);
  state.builder && state.builder.setOverlays(true);
  if (!recording) setPixelRatio(before);
  state.dirty = true;
  if (logo) LabVideo.stampLogo(shot, logo);
  return new Promise((resolve, reject) => shot.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't capture the 3D view."))), "image/png"));
}

// 🎙 next to ⏺: record your voice with the 3D video (remembered).
const MIC_KEY = "arduino3d.recMic";
function micWanted() { try { return localStorage.getItem(MIC_KEY) === "1"; } catch (_) { return false; } }
function showMicState() {
  const b = el("view3dMic");
  if (!b) return;
  const on = micWanted();
  b.classList.toggle("v3d-btn--on", on);
  b.setAttribute("aria-pressed", on ? "true" : "false");
  b.title = "Record my voice with the 3D video (microphone): " + (on ? "ON" : "off");
}

let startingRecording = false;
async function startRecording() {
  if (!state || startingRecording) return;
  const canvas = state.renderer.domElement;
  if (!window.LabVideo) { toast("Recording needs Chrome or Edge."); return; }
  startingRecording = true;
  // Render at high resolution for the whole recording.
  setPixelRatio(hiResRatio());
  // Record a 2D copy of the canvas, refreshed right after every render
  // (see loop()): the WebGL buffer is cleared once shown, so it can't be
  // read later.
  const copy = document.createElement("canvas");
  copy.width = LabVideo.even(canvas.width);
  copy.height = LabVideo.even(canvas.height);
  const copyCtx = copy.getContext("2d", { alpha: false });
  copyCtx.imageSmoothingQuality = "high";
  state.renderer.render(state.scene, state.camera);
  copyCtx.drawImage(canvas, 0, 0, copy.width, copy.height);
  let mic = null, micNote = "";
  if (micWanted()) {
    try { mic = await LabVideo.getMic(); }
    catch (_) { micNote = " Microphone blocked — no voice (allow it in the address bar)."; }
  }
  let rec;
  try {
    rec = await LabVideo.createRecorder({
      canvas: copy, prefix: "arduino-3d", audioTrack: mic && mic.getAudioTracks()[0],
      onSaved: (blob, name) => toast(`Saved ${name} (${copy.width}×${copy.height}, ${LabVideo.mb(blob.size)}) 🎬`),
      onEmpty: () => toast("Nothing was recorded. " + LabVideo.STALL_MSG),
      onStall: () => toast(LabVideo.STALL_MSG),
    });
  } catch (err) {
    if (mic) mic.getTracks().forEach((t) => t.stop());
    if (state) setPixelRatio(screenPixelRatio());
    toast("Couldn't start recording: " + err.message);
    return;
  } finally {
    startingRecording = false;
  }
  if (!state) { Promise.resolve(rec.stop()).finally(() => mic && mic.getTracks().forEach((t) => t.stop())); return; } // 3D view closed meanwhile
  rec.frame();
  const startedAt = performance.now();
  const btn = el("view3dRec");
  const show = () => { if (btn) btn.textContent = "⏹ " + LabVideo.mmss(performance.now() - startedAt); };
  recording = { rec, mic, timer: setInterval(show, 500), copy, copyCtx };
  show();
  if (btn) { btn.classList.add("v3d-btn--rec"); btn.title = "Stop recording and save the video"; }
  if (mic && !rec.audio) micNote = " This browser couldn't record the sound; the video is silent.";
  toast(`Recording the 3D view at ${copy.width}×${copy.height}${mic && rec.audio ? " with your voice 🎙" : ""} — press ⏹ to stop and save.${micNote}`);
}

// A slow computer (no graphics card) can't draw 5 megapixels 30 times a
// second and run the simulator. If frames keep taking too long, step the
// render resolution down; the video keeps its size (frames are scaled).
function adaptRecordingQuality(ms) {
  const r = recording;
  r.slow = ms > 28 ? (r.slow || 0) + 1 : 0;
  // A very slow frame steps down at once (and further); a mildly slow
  // streak of 8 frames steps down gently.
  if (ms < 90 && r.slow < 8) return;
  r.slow = 0;
  const now = state.renderer.getPixelRatio();
  const next = Math.max(screenPixelRatio(), now * (ms >= 90 ? 0.65 : 0.8));
  if (next < now - 0.01) setPixelRatio(next);
}

function stopRecording() {
  if (!recording) return;
  const { rec, mic, timer } = recording;
  recording = null;
  clearInterval(timer);
  Promise.resolve(rec.stop()).finally(() => { if (mic) mic.getTracks().forEach((t) => t.stop()); });
  if (state) setPixelRatio(screenPixelRatio());
  const btn = el("view3dRec");
  if (btn) { btn.textContent = "⏺"; btn.classList.remove("v3d-btn--rec"); btn.title = "Record the 3D view as a video"; }
}

let toastTimer = 0;
function toast(msg) {
  const panel = el("view3dPanel");
  if (!panel) return;
  let t = panel.querySelector(".v3d-toast");
  if (!t) { t = document.createElement("div"); t.className = "v3d-toast"; t.setAttribute("role", "status"); panel.appendChild(t); }
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

function teardownScene() {
  if (!state) return;
  stopRecording(); // the canvas being recorded is about to go away
  cancelAnimationFrame(state.raf);
  state.built && state.built.dispose && state.built.dispose();
  state.unbindPointer && state.unbindPointer();
  state.builder && state.builder.dispose();
  state.scene.traverse((n) => {
    if (n.geometry) n.geometry.dispose();
    if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
  });
  state.renderer.dispose();
  state = null;
}

function loop() {
  if (!state) return;
  state.raf = requestAnimationFrame(loop);
  const now = performance.now();
  const movers = state.built.movers;

  // "Wave": every sensor's object approaches, holds, and retreats.
  if (state.wave) {
    const w = state.wave;
    const t = (now - w.start) / 1000;
    movers.forEach((m, i) => {
      const from = w.from[i];
      const near = m.sensorFace + m.frontOffset + 10 / state.def.cmPerUnit;
      const target = t < 1.2 ? from + (near - from) * (t / 1.2)
        : t < 4.2 ? near
        : t < 5.4 ? near + (from - near) * ((t - 4.2) / 1.2)
        : from; // always finish where it started, even if a slow frame skipped the retreat
      setMoverPos(m, target);
    });
    if (t >= 5.4) state.wave = null;
  }

  for (const m of movers) {
    if (!state.dragging && !state.wave) followToolbar(m);
    feedSensor(m);
  }

  let animating;
  if (state.builder) {
    animating = state.builder.tick();
  } else {
    const outputs = readOutputs();
    const outKey = JSON.stringify(outputs);
    if (outKey !== state.lastOutputs) { state.lastOutputs = outKey; state.dirty = true; }
    animating = state.built.update(outputs);
  }

  // Only draw when something actually changed (or is mid-animation), and
  // at most ~30 fps. The simulator shares this thread: every millisecond
  // spent redrawing an unchanged scene is a millisecond the student's
  // sketch falls behind real time.
  // While recording, draw every frame so the video plays smoothly.
  if ((state.dirty || animating || recording) && now - state.lastRender >= 33) {
    state.dirty = false;
    state.lastRender = now;
    const t0 = performance.now();
    state.renderer.render(state.scene, state.camera);
    if (recording) {
      recording.copyCtx.drawImage(state.renderer.domElement, 0, 0, recording.copy.width, recording.copy.height);
      const ms = performance.now() - t0;
      recording.rec.frame();
      adaptRecordingQuality(ms);
    }
  }

  if (now - state.lastToolbarRefresh > 250) {
    state.lastToolbarRefresh = now;
    if (!state.builder) renderHud();
    if (state.toolbarDirty) {
      state.toolbarDirty = false;
      bridge() && bridge().refreshToolbar();
    }
  }

  // Parts added/removed on the canvas while the panel is open.
  if (now - (state.lastSigCheck || 0) > 1000) {
    state.lastSigCheck = now;
    const sig = components().map((c) => c.id + c.tag).join(",");
    if (state.def.layoutAware && sig === state.componentSignature && bridge().getLayoutSignature) {
      // Moved a part, re-routed or re-coloured a wire: rebuild, same camera.
      const ls = bridge().getLayoutSignature();
      if (ls !== state.layoutSignature) { buildScene(state.id, { keepCam: true }); return; }
    }
    if (sig !== state.componentSignature) {
      if (state.def.dynamic) { buildScene(state.id, { keepCam: !!state.def.layoutAware }); return; }
      state.componentSignature = sig;
      if (state.builder) { state.builder.componentsChanged(); return; }
      const saved = loadSaved();
      state.links = resolveLinks(state.def, saved.links && saved.links[state.id]);
      state.componentSignature = sig;
      renderLinks();
    }
  }
}

function renderHud() {
  const hud = el("view3dDistance");
  if (!hud) return;
  const lines = [];
  for (const m of state.built.movers) {
    const comp = moverComp(m);
    if (!comp) continue;
    const d = moverDistanceCm(m);
    const who = state.built.movers.length > 1 ? (labelComponents().get(comp.id) || "Sensor") + ": " : "";
    lines.push(who + (comp.tag === "wokwi-pir-motion-sensor"
      ? (d <= state.def.pirRangeCm ? "PIR motion detected" : "PIR idle")
      : "Distance " + (d >= 400 ? "out of range" : Math.round(d) + " cm")));
  }
  const running = document.getElementById("stopBtn") && !document.getElementById("stopBtn").disabled;
  hud.textContent = lines.join("  ·  ") + (running ? "" : (lines.length ? "  —  " : "") + "press ▶ Run to make it react");
}

// Drag a hand/car/block if the pointer lands on one; otherwise orbit the
// camera. Wheel / pinch zooms.
function bindPointer() {
  const canvas = state.renderer.domElement;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane();
  const hit = new THREE.Vector3();
  let mode = null, lastX = 0, lastY = 0, grabOffset = 0, active = null;
  const pointers = new Map();
  let pinchDist = 0;

  function toNdc(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }
  function pickMover(e) {
    toNdc(e);
    ray.setFromCamera(ndc, state.camera);
    let best = null, bestDist = Infinity;
    for (const m of state.built.movers) {
      const h = ray.intersectObject(m.obj, true)[0];
      if (h && h.distance < bestDist) { best = m; bestDist = h.distance; }
    }
    return best;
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
    const m = pickMover(e);
    if (m) {
      active = m;
      m.toolbarOwned = false; // the student grabbed the object: it drives the sensor again
      plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), m.obj.position);
      const p = pointOnDragPlane(e);
      grabOffset = p ? m.obj.position[m.axis] - p[m.axis] : 0;
      mode = "drag";
      state.dragging = true;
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
    if (mode === "drag" && active) {
      const p = pointOnDragPlane(e);
      if (p) setMoverPos(active, p[active.axis] + grabOffset);
    } else if (mode === "orbit") {
      state.cam.theta -= (e.clientX - lastX) * 0.008;
      state.cam.phi = Math.max(0.25, Math.min(1.5, state.cam.phi - (e.clientY - lastY) * 0.006));
      updateCamera();
    } else if (!mode) {
      canvas.style.cursor = pickMover(e) ? "grab" : "default";
    }
    lastX = e.clientX; lastY = e.clientY;
  };
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) { mode = null; active = null; state.dragging = false; canvas.style.cursor = "default"; }
  };
  function zoom(factor) {
    const [zMin, zMax] = state.def.zoomRange || [4, 50];
    state.cam.radius = Math.max(zMin, Math.min(zMax, state.cam.radius * factor));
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

// Workspace view: "circuit" (3D closed), "3d" (3D fills the workspace — the
// circuit stays laid out underneath, hidden, so wires keep measuring right
// and the simulation keeps running) or "both" (side by side).
let viewMode = "circuit";
function setViewMode(m, remember = true) {
  viewMode = m;
  const wrap = el("view3dPanel")?.parentElement;
  wrap?.classList.toggle("v3d-only", m === "3d");
  // 3D only: the page is for 3D — the parts palette and the code/serial
  // column step aside so the canvas gets the whole width (the circuit and
  // sketch keep running underneath).
  const body = document.querySelector(".lab-body");
  const was3d = body?.classList.contains("lab-body--3d");
  body?.classList.toggle("lab-body--3d", m === "3d");
  if (was3d && m !== "3d") {
    // Editors measured while hidden need a nudge to lay out again.
    setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
      try { if (typeof codeEditor !== "undefined" && codeEditor && codeEditor.layout) codeEditor.layout(); } catch (_) {}
    }, 50);
  }
  document.querySelectorAll("#viewModeSwitch [data-view]").forEach((b) => b.classList.toggle("is-active", b.dataset.view === m));
  if (remember) { const s = loadSaved(); s.view = m; save(s); }
  if (m === "circuit") { if (state || !el("view3dPanel").hidden) closePanel(true); }
  else if (el("view3dPanel").hidden) openPanel(true);
  requestAnimationFrame(fit);
}

async function openPanel(fromSwitch) {
  if (!fromSwitch) return setViewMode("both");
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
  select.value = pickScene(saved);
  buildScene(select.value);
}

// Which scene to show for THIS project: the one picked in it before; else
// its own 3D design if it has one; else the last scene used anywhere.
// (Remembering one scene for every project made a project with a "My
// Model" design open on, say, the Workbench — looking like the design
// was gone.)
const projectKey = () => new URLSearchParams(location.search).get("projectId") || "default";
const modelHasShapes = () => { const m = bridge().getModel(); return !!(m && m.shapes && m.shapes.length); };
function pickScene(saved) {
  const own = saved.sceneByProject && saved.sceneByProject[projectKey()];
  if (SCENES[own]) return own;
  if (modelHasShapes()) return "my-model";
  return SCENES[saved.scene] ? saved.scene : "circuit";
}

function closePanel(fromSwitch) {
  if (fromSwitch !== true) return setViewMode("circuit");
  teardownScene();
  el("view3dPanel").hidden = true;
  el("view3dBtn")?.classList.remove("lab-icon-btn--active");
}

function init() {
  const btn = el("view3dBtn");
  const panel = el("view3dPanel");
  if (!btn || !panel) return;
  const select = el("view3dScene");
  const order = ["circuit", "workbench", "my-model", ...Object.keys(SCENES).filter((k) => !["circuit", "workbench", "my-model"].includes(k))];
  // Undo/redo/project load re-creates every part object on the canvas
  // (same ids, new objects) — the Workbench holds direct references, so
  // rebuild it. (Linked scenes and the builder look parts up by id.)
  window.addEventListener("arduino3d-model-restored", () => {
    if (!state) return;
    // The project finished loading after the 3D view opened: show its
    // design if it has one and no other scene was picked for it.
    const want = pickScene(loadSaved());
    if (want !== state.id && want === "my-model") { select.value = want; buildScene(want); return; }
    if (state.def.dynamic) buildScene(state.id);
  });
  select.innerHTML = order.map((id) => `<option value="${id}">${SCENES[id].name}</option>`).join("");
  btn.addEventListener("click", () => (panel.hidden ? openPanel() : closePanel()));
  el("view3dClose").addEventListener("click", closePanel);
  select.addEventListener("change", () => {
    const saved = loadSaved();
    saved.scene = select.value;
    saved.sceneByProject = { ...(saved.sceneByProject || {}), [projectKey()]: select.value };
    save(saved);
    if (THREE) buildScene(select.value);
  });
  el("view3dWave").addEventListener("click", () => {
    if (!state) return;
    state.built.movers.forEach((m) => { m.toolbarOwned = false; });
    state.wave = { start: performance.now(), from: state.built.movers.map((m) => m.obj.position[m.axis]) };
  });
  el("view3dShot")?.addEventListener("click", async () => {
    try { downloadBlob(await captureBlob(), captureName() + ".png"); toast("Screenshot saved 📷"); }
    catch (err) { toast(err.message); }
  });
  el("view3dCopy")?.addEventListener("click", async () => {
    if (!state) return;
    if (!navigator.clipboard || !window.ClipboardItem) {
      toast("This browser can't copy images — downloading it instead.");
      try { downloadBlob(await captureBlob(), captureName() + ".png"); } catch (err) { toast(err.message); }
      return;
    }
    try {
      // Hand the clipboard a promise, so the click still counts as the user's gesture.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": captureBlob() })]);
      toast("Copied — paste it anywhere (Ctrl+V) 📋");
    } catch (err) {
      toast("Couldn't copy (" + (err.message || "blocked") + ") — try 📷 to download it.");
    }
  });
  el("view3dRec")?.addEventListener("click", () => (recording ? stopRecording() : startRecording()));
  el("view3dMic")?.addEventListener("click", () => {
    try { localStorage.setItem(MIC_KEY, micWanted() ? "0" : "1"); } catch (_) {}
    showMicState();
    toast(micWanted() ? "🎙 Your voice will be recorded with the next 3D video." : "🎙 Voice off for 3D videos.");
  });
  showMicState();
  el("view3dResetCam").addEventListener("click", () => {
    if (!state) return;
    buildScene(state.id);
  });
  el("viewModeSwitch")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]");
    if (b && b.dataset.view !== viewMode) setViewMode(b.dataset.view);
  });
  const startView = loadSaved().view;
  setViewMode(startView === "3d" || startView === "both" ? startView : "circuit", false);
  window.addEventListener("resize", () => requestAnimationFrame(fit));
  if (window.ResizeObserver) new ResizeObserver(() => fit()).observe(el("view3dCanvasWrap"));
}

init();

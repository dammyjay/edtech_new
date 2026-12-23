// Arduino Lab parts that @wokwi/elements doesn't have: a 1-channel relay
// module, DC gear motor, L298N and L293D motor drivers, Arduino Sensor
// Shield, battery pack and a set of common sensor modules.
//
// Each one is a real custom element with the same contract the lab expects
// from every @wokwi/elements part (`pinInfo` [{name, x, y}] in its own
// CSS-pixel space, `updateComplete`), so placing, wiring, saving, undo, the
// palette preview and image export all work with no special cases.
//
// How they're SIMULATED lives in arduinoLab.js (bindPoweredParts for the
// motor/driver/relay power chain, the custom-sensor binding for sensors);
// this file only describes them:
//   window.ArduinoCustomParts = {
//     tags,                // every tag defined here
//     sensors[tag],        // {kind:"toggle"|"slider", ..., outputs(state) -> {pin: volts}}
//     drivers[tag],        // motor driver logic: outputs, supply pin, default enable
//     boardLinks(tag),     // pins that ARE the Arduino's pins (sensor shield)
//   }
(function () {
  const parts = {};
  const T = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-family="Arial,Helvetica,sans-serif" font-size="${o.size || 7}" fill="${o.fill || "#fff"}" text-anchor="${o.anchor || "middle"}" font-weight="${o.weight || 700}"${o.rot ? ` transform="rotate(${o.rot} ${x} ${y})"` : ""}>${s}</text>`;
  const hole = (x, y) => `<circle cx="${x}" cy="${y}" r="4.2" fill="#d9d9d9" stroke="#999" stroke-width="0.6"/><circle cx="${x}" cy="${y}" r="2.4" fill="#fff"/>`;
  const headerPin = (x, y, dir) => {
    // a male header pin sticking out of the board edge, pinInfo sits at its tip
    const len = 9;
    const [x2, y2] = dir === "right" ? [x - len, y] : dir === "left" ? [x + len, y] : dir === "down" ? [x, y - len] : [x, y + len];
    return `<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" stroke="#c9a227" stroke-width="2.2" stroke-linecap="round"/>`;
  };
  const screw = (cx, cy) => `<circle cx="${cx}" cy="${cy}" r="6" fill="#c7ccd1" stroke="#6b7177"/><line x1="${cx - 4}" y1="${cy + 4}" x2="${cx + 4}" y2="${cy - 4}" stroke="#555" stroke-width="1.6"/>`;

  // A small sensor-module board with a header on its right edge.
  function moduleBoard({ w, h, color, title, pins, art = "" }) {
    const pitch = 12;
    const top = h / 2 - ((pins.length - 1) * pitch) / 2;
    const pinInfo = pins.map((name, i) => ({ name, x: w, y: top + i * pitch }));
    const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0.5" y="0.5" width="${w - 10}" height="${h - 1}" rx="5" fill="${color}" stroke="#0004"/>
      ${hole(9, 9)}${hole(9, h - 9)}
      <rect x="${w - 22}" y="${top - 6}" width="11" height="${(pins.length - 1) * pitch + 12}" fill="#222" rx="1.5"/>
      ${pinInfo.map((p) => headerPin(p.x, p.y, "right") + T(w - 26, p.y + 2.5, p.name, { anchor: "end", size: 6.5 })).join("")}
      ${art}
      ${T((w - 30) / 2 + 6, h - 6, title, { size: 7 })}
    </svg>`;
    return { width: w, height: h, pinInfo, svg };
  }

  // ------------------------------------------------------------------ define
  function define(tag, spec) {
    parts[tag] = spec;
    if (customElements.get(tag)) return;
    customElements.define(tag, class extends HTMLElement {
      constructor() {
        super();
        this.updateComplete = Promise.resolve();
        this._state = {};
      }
      get pinInfo() { return spec.layout().pinInfo; }
      connectedCallback() {
        if (this._drawn) return;
        this._drawn = true;
        const lay = spec.layout();
        this.style.display = "inline-block";
        this.style.width = lay.width + "px";
        this.style.height = lay.height + "px";
        this.style.lineHeight = "0";
        this.innerHTML = lay.svg;
        if (spec.init) spec.init(this);
      }
    });
  }

  // ------------------------------------------------------- 1-channel relay
  // Looks like the common SRD-05VDC-SL-C module: screw terminals NO/COM/NC
  // on the left, GND/VCC/SIG header on the right, an "on" LED that lights
  // while the coil is energized (SIG HIGH, VCC powered).
  define("custom-relay-module", {
    layout: () => {
      const w = 176, h = 112;
      const pinInfo = [
        { name: "NO", x: 0, y: 34 }, { name: "COM", x: 0, y: 56 }, { name: "NC", x: 0, y: 78 },
        { name: "GND", x: w, y: 42 }, { name: "VCC", x: w, y: 56 }, { name: "SIG", x: w, y: 70 },
      ];
      const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
        <rect x="8" y="1" width="${w - 18}" height="${h - 2}" rx="6" fill="#151515" stroke="#000"/>
        ${hole(20, 12)}${hole(20, h - 12)}${hole(w - 24, 12)}${hole(w - 24, h - 12)}
        <rect x="6" y="20" width="30" height="72" rx="2" fill="#1f6fd1" stroke="#0d4a96"/>
        ${screw(21, 34)}${screw(21, 56)}${screw(21, 78)}
        ${headerPin(0, 34, "left")}${headerPin(0, 56, "left")}${headerPin(0, 78, "left")}
        ${T(40, 36, "NO", { anchor: "start", size: 6.5 })}${T(40, 58, "COM", { anchor: "start", size: 6.5 })}${T(40, 80, "NC", { anchor: "start", size: 6.5 })}
        <rect x="56" y="16" width="78" height="66" rx="3" fill="#2f63d6" stroke="#1d47a6"/>
        ${T(95, 30, "SONGLE", { size: 8 })}
        ${T(95, 44, "SRD-05VDC-SL-C", { size: 6 })}
        ${T(95, 56, "10A 250VAC 10A 125VAC", { size: 4.6, weight: 400 })}
        ${T(95, 64, "10A 30VDC 10A 28VDC", { size: 4.6, weight: 400 })}
        <rect class="cp-relay-arm" x="64" y="70" width="18" height="4" rx="2" fill="#9fb7ff"/>
        <rect x="${w - 34}" y="32" width="12" height="48" fill="#222" rx="1.5"/>
        ${headerPin(w, 42, "right")}${headerPin(w, 56, "right")}${headerPin(w, 70, "right")}
        ${T(w - 38, 44, "GND", { anchor: "end", size: 6.5 })}${T(w - 38, 58, "VCC", { anchor: "end", size: 6.5 })}${T(w - 38, 72, "SIG", { anchor: "end", size: 6.5 })}
        <rect x="${w - 50}" y="88" width="9" height="6" rx="1" fill="#eee"/>
        <circle class="cp-led" cx="${w - 45.5}" cy="91" r="3.4" fill="#3a0a0a"/>
        ${T(w - 36, 93, "On", { anchor: "start", size: 6 })}
        ${T(95, 100, "1 Relay Module", { size: 7 })}
      </svg>`;
      return { width: w, height: h, pinInfo, svg };
    },
    init(el) {
      Object.defineProperty(el, "energized", {
        get() { return !!el._state.energized; },
        set(v) {
          v = !!v;
          el._state.energized = v;
          const led = el.querySelector(".cp-led");
          if (led) { led.setAttribute("fill", v ? "#ff2b2b" : "#3a0a0a"); led.style.filter = v ? "drop-shadow(0 0 3px #ff3030)" : ""; }
          const arm = el.querySelector(".cp-relay-arm");
          if (arm) arm.setAttribute("x", v ? "100" : "64");
          el.classList.toggle("relay-energized-1", v); // same hook the 3D view uses for the KS2E relay
        },
        configurable: true,
      });
    },
  });

  // -------------------------------------------------------- DC gear motor
  // The yellow "TT" gear motor robot cars use. speed: -1..1 (sign =
  // direction). The output hub spins on the canvas at a speed you can see.
  define("custom-dc-motor", {
    layout: () => {
      const w = 196, h = 88;
      const pinInfo = [{ name: "M+", x: w, y: 34 }, { name: "M-", x: w, y: 54 }];
      const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
        <rect x="4" y="14" width="108" height="60" rx="6" fill="#f2c200" stroke="#b38f00"/>
        <rect x="10" y="20" width="96" height="48" rx="4" fill="#ffd21f" opacity=".7"/>
        <rect x="112" y="22" width="62" height="44" rx="5" fill="#c3c8cc" stroke="#7d8388"/>
        <rect x="118" y="26" width="50" height="36" rx="3" fill="#dfe3e6"/>
        <rect x="174" y="27" width="8" height="34" rx="2" fill="#9aa0a5"/>
        <line x1="182" y1="34" x2="${w}" y2="34" stroke="#c9a227" stroke-width="2.4"/>
        <line x1="182" y1="54" x2="${w}" y2="54" stroke="#c9a227" stroke-width="2.4"/>
        ${T(186, 30, "+", { fill: "#d33", size: 9 })}${T(186, 66, "−", { fill: "#333", size: 9 })}
        <g class="cp-hub" transform="rotate(0 46 44)">
          <circle cx="46" cy="44" r="22" fill="#fafafa" stroke="#999" stroke-width="1.2"/>
          <rect x="43" y="24" width="6" height="40" rx="2" fill="#666"/>
          <rect x="26" y="41" width="40" height="6" rx="2" fill="#666"/>
          <circle cx="46" cy="44" r="4" fill="#e03131"/>
        </g>
        <text class="cp-rpm" x="141" y="49" font-family="Arial" font-size="9" font-weight="700" fill="#333" text-anchor="middle">0 RPM</text>
        ${T(60, 84, "DC gear motor", { fill: "#555", size: 7 })}
      </svg>`;
      return { width: w, height: h, pinInfo, svg };
    },
    init(el) {
      el._angle = 0;
      let raf = 0, last = 0;
      const MAX_RPM = 200; // a TT motor at 6V, roughly
      const spin = (t) => {
        raf = 0;
        const sp = el._state.speed || 0;
        if (!sp) return;
        const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
        last = t;
        el._angle = (el._angle + sp * MAX_RPM * 6 * dt) % 360; // RPM*6 = deg/s
        const hub = el.querySelector(".cp-hub");
        if (hub) hub.setAttribute("transform", `rotate(${el._angle.toFixed(1)} 46 44)`);
        raf = requestAnimationFrame(spin);
      };
      Object.defineProperty(el, "speed", {
        get() { return el._state.speed || 0; },
        set(v) {
          v = Math.max(-1, Math.min(1, Number(v) || 0));
          if (Math.abs(v) < 0.02) v = 0;
          const was = el._state.speed || 0;
          el._state.speed = v;
          const rpm = el.querySelector(".cp-rpm");
          if (rpm) rpm.textContent = v ? `${v > 0 ? "⟳" : "⟲"} ${Math.round(Math.abs(v) * MAX_RPM)} RPM` : "0 RPM";
          if (v && !was) { last = 0; if (!raf) raf = requestAnimationFrame(spin); }
        },
        configurable: true,
      });
      Object.defineProperty(el, "warning", {
        get() { return el._state.warning || ""; },
        set(v) { el._state.warning = v || ""; el.title = v || ""; el.classList.toggle("cp-warn", !!v); },
        configurable: true,
      });
    },
  });

  // --------------------------------------------------------------- L298N
  define("custom-l298n", {
    layout: () => {
      const w = 206, h = 176;
      const hdr = ["ENA", "IN1", "IN2", "IN3", "IN4", "ENB"];
      const pinInfo = [
        { name: "OUT1", x: 0, y: 52 }, { name: "OUT2", x: 0, y: 74 },
        { name: "OUT3", x: w, y: 52 }, { name: "OUT4", x: w, y: 74 },
        { name: "+12V", x: 30, y: h }, { name: "GND", x: 50, y: h }, { name: "+5V", x: 70, y: h },
        ...hdr.map((name, i) => ({ name, x: 106 + i * 14, y: h })),
      ];
      const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
        <rect x="8" y="2" width="${w - 16}" height="${h - 14}" rx="6" fill="#c62828" stroke="#7f1414"/>
        ${hole(19, 13)}${hole(w - 19, 13)}${hole(19, h - 25)}${hole(w - 19, h - 25)}
        <rect x="64" y="6" width="78" height="56" rx="2" fill="#1d1d1d"/>
        ${[0, 1, 2, 3, 4, 5, 6].map((i) => `<rect x="${68 + i * 10.5}" y="8" width="5" height="52" fill="#3b3b3b"/>`).join("")}
        <rect x="80" y="62" width="46" height="18" fill="#111"/>${T(103, 74, "L298N", { size: 8 })}
        <rect x="8" y="40" width="26" height="46" rx="2" fill="#1f6fd1"/>${screw(21, 52)}${screw(21, 74)}
        <rect x="${w - 34}" y="40" width="26" height="46" rx="2" fill="#1f6fd1"/>${screw(w - 21, 52)}${screw(w - 21, 74)}
        ${headerPin(0, 52, "left")}${headerPin(0, 74, "left")}${headerPin(w, 52, "right")}${headerPin(w, 74, "right")}
        ${T(42, 54, "OUT1", { anchor: "start", size: 6.5 })}${T(42, 76, "OUT2", { anchor: "start", size: 6.5 })}
        ${T(w - 42, 54, "OUT3", { anchor: "end", size: 6.5 })}${T(w - 42, 76, "OUT4", { anchor: "end", size: 6.5 })}
        ${T(42, 96, "MOTOR A", { anchor: "start", size: 6 })}${T(w - 42, 96, "MOTOR B", { anchor: "end", size: 6 })}
        <rect x="18" y="128" width="66" height="22" rx="2" fill="#1f6fd1"/>${screw(30, 139)}${screw(50, 139)}${screw(70, 139)}
        ${headerPin(30, h, "down")}${headerPin(50, h, "down")}${headerPin(70, h, "down")}
        ${T(30, 124, "12V", { size: 6.5 })}${T(50, 124, "GND", { size: 6.5 })}${T(70, 124, "5V", { size: 6.5 })}
        <rect x="98" y="132" width="${5 * 14 + 16}" height="14" fill="#222" rx="1.5"/>
        ${hdr.map((n, i) => headerPin(106 + i * 14, h, "down") + T(106 + i * 14, 126, n, { size: 5.8 })).join("")}
        <rect x="100" y="134" width="12" height="10" fill="#111" stroke="#555"/><rect x="170" y="134" width="12" height="10" fill="#111" stroke="#555"/>
        <circle class="cp-pwr" cx="${w - 30}" cy="110" r="3.6" fill="#3a0a0a"/>${T(w - 40, 112, "PWR", { anchor: "end", size: 6 })}
        <circle cx="40" cy="110" r="7" fill="#333"/><circle cx="40" cy="110" r="5" fill="#555"/>
      </svg>`;
      return { width: w, height: h, pinInfo, svg };
    },
    init: (el) => definePowered(el, ".cp-pwr"),
  });

  // --------------------------------------------------------------- L293D
  // The 16-pin chip, top view, notch on the left: pins 1-8 along the
  // bottom (left to right), 9-16 along the top (right to left).
  const L293D_PINS = ["EN1,2", "IN1", "OUT1", "GND", "GND", "OUT2", "IN2", "VS", "EN3,4", "IN3", "OUT3", "GND", "GND", "OUT4", "IN4", "VSS"];
  define("custom-l293d", {
    layout: () => {
      const pitch = 14, w = 8 * pitch + 10, h = 92;
      const name = (i) => (L293D_PINS[i] === "GND" ? `GND${i + 1}` : L293D_PINS[i]); // four GND pins need unique names
      const pinInfo = [];
      for (let i = 0; i < 8; i++) pinInfo.push({ name: name(i), x: 12 + i * pitch, y: h });
      for (let i = 8; i < 16; i++) pinInfo.push({ name: name(i), x: 12 + (15 - i) * pitch, y: 0 });
      const legs = pinInfo.map((p) => `<rect x="${p.x - 2.5}" y="${p.y === 0 ? 0 : h - 16}" width="5" height="16" fill="#bfc4c8"/>`).join("");
      const labels = pinInfo.map((p, i) => T(p.x, p.y === 0 ? 26 : h - 22, String(i + 1), { size: 6, fill: "#bbb" })).join("");
      const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
        ${legs}
        <rect x="0" y="14" width="${w}" height="${h - 28}" rx="3" fill="#1e1e1e"/>
        <path d="M0 ${h / 2 - 7} a7 7 0 0 1 0 14" fill="#3a3a3a"/>
        <circle cx="10" cy="${h - 30}" r="2.5" fill="#444"/>
        ${labels}
        ${T(w / 2 + 4, h / 2 + 4, "L293D", { size: 12, fill: "#e8e8e8" })}
      </svg>`;
      return { width: w, height: h, pinInfo, svg };
    },
    init: (el) => definePowered(el),
  });

  // An element with a `powered` flag (lights its PWR led if it has one).
  function definePowered(el, ledSel) {
    Object.defineProperty(el, "powered", {
      get() { return !!el._state.powered; },
      set(v) {
        el._state.powered = !!v;
        const led = ledSel && el.querySelector(ledSel);
        if (led) { led.setAttribute("fill", v ? "#ff2b2b" : "#3a0a0a"); led.style.filter = v ? "drop-shadow(0 0 3px #ff3030)" : ""; }
      },
      configurable: true,
    });
    Object.defineProperty(el, "warning", {
      get() { return el._state.warning || ""; },
      set(v) { el._state.warning = v || ""; el.title = v || ""; el.classList.toggle("cp-warn", !!v); },
      configurable: true,
    });
  }

  // ----------------------------------------------------- Sensor Shield v5
  // Plugs on top of the Arduino: every S pin IS that Arduino pin, every V is
  // 5V and every G is GND, so sensors wire with one 3-pin cable each.
  const SHIELD_DIGITAL = Array.from({ length: 14 }, (_, i) => String(i));
  const SHIELD_ANALOG = ["A0", "A1", "A2", "A3", "A4", "A5"];
  define("custom-sensor-shield", {
    layout: () => {
      const pitch = 13, w = 14 * pitch + 40, h = 190;
      const pinInfo = [];
      SHIELD_DIGITAL.forEach((p, i) => {
        const x = w - 20 - i * pitch;
        pinInfo.push({ name: `D${p}.G`, x, y: 0 }, { name: `D${p}.V`, x, y: 13 }, { name: `D${p}.S`, x, y: 26 });
      });
      SHIELD_ANALOG.forEach((p, i) => {
        const x = w - 20 - (13 - i) * pitch + 4 * pitch;
        pinInfo.push({ name: `${p}.S`, x, y: h - 26 }, { name: `${p}.V`, x, y: h - 13 }, { name: `${p}.G`, x, y: h });
      });
      pinInfo.push({ name: "5V", x: 0, y: 92 }, { name: "GND", x: 0, y: 106 }, { name: "SDA", x: 0, y: 120 }, { name: "SCL", x: 0, y: 134 });
      const dots = pinInfo.map((p) => `<rect x="${p.x - 4.5}" y="${Math.max(0, Math.min(h - 9, p.y - 4.5))}" width="9" height="9" fill="${/\.S$|SDA|SCL/.test(p.name) ? "#f6d32d" : /\.V$|5V/.test(p.name) ? "#e03131" : "#222"}" stroke="#000" stroke-width=".6"/>`).join("");
      const dl = SHIELD_DIGITAL.map((p, i) => T(w - 20 - i * pitch, 44, p, { size: 6.5 })).join("");
      const al = SHIELD_ANALOG.map((p, i) => T(w - 20 - (13 - i) * pitch + 4 * pitch, h - 36, p, { size: 6.5 })).join("");
      const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="${w}" height="${h}" rx="6" fill="#1565c0" stroke="#0b3c7a"/>
        ${dots}${dl}${al}
        ${T(14, 8, "G", { size: 6.5 })}${T(14, 17, "V", { size: 6.5 })}${T(14, 30, "S", { size: 6.5 })}
        ${T(14, h - 22, "S", { size: 6.5 })}${T(14, h - 10, "V", { size: 6.5 })}${T(14, h - 1, "G", { size: 6.5 })}
        ${T(10, 96, "5V", { anchor: "start", size: 6.5 })}${T(10, 110, "GND", { anchor: "start", size: 6.5 })}${T(10, 124, "SDA", { anchor: "start", size: 6.5 })}${T(10, 138, "SCL", { anchor: "start", size: 6.5 })}
        ${T(w / 2 + 20, 92, "SENSOR SHIELD V5.0", { size: 10 })}
        ${T(w / 2 + 20, 108, "S = signal · V = 5V · G = GND", { size: 7, weight: 400 })}
        ${T(w / 2 + 20, 122, "plugs onto your Arduino", { size: 7, weight: 400 })}
      </svg>`;
      return { width: w, height: h, pinInfo, svg };
    },
  });
  function shieldBoardLinks() {
    const links = [];
    for (const p of SHIELD_DIGITAL) links.push([`D${p}.S`, p], [`D${p}.V`, "5V"], [`D${p}.G`, "GND.1"]);
    for (const p of SHIELD_ANALOG) links.push([`${p}.S`, p], [`${p}.V`, "5V"], [`${p}.G`, "GND.1"]);
    links.push(["5V", "5V"], ["GND", "GND.1"], ["SDA", "A4"], ["SCL", "A5"]);
    return links;
  }

  // -------------------------------------------------------------- battery
  define("custom-battery", {
    layout: () => {
      const w = 76, h = 120;
      const pinInfo = [{ name: "+", x: 24, y: 0 }, { name: "-", x: 52, y: 0 }];
      const svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
        <rect x="16" y="0" width="16" height="12" rx="2" fill="#c0c0c0" stroke="#777"/>
        <rect x="44" y="0" width="16" height="12" rx="2" fill="#c0c0c0" stroke="#777"/><polygon points="52,2 58,6 52,10 46,6" fill="#777"/>
        <rect x="4" y="12" width="68" height="104" rx="6" fill="#222"/>
        <rect x="4" y="50" width="68" height="66" rx="6" fill="#f08c00"/>
        ${T(38, 40, "9V", { size: 18 })}${T(24, 26, "+", { size: 11, fill: "#e03131" })}${T(52, 26, "−", { size: 11 })}
        ${T(38, 90, "BATTERY", { size: 9, fill: "#222" })}
      </svg>`;
      return { width: w, height: h, pinInfo, svg };
    },
  });

  // --------------------------------------------------------- sensor modules
  const eye = (cx, cy, c1, c2) => `<circle cx="${cx}" cy="${cy}" r="7" fill="${c1}" stroke="#0006"/><circle cx="${cx}" cy="${cy}" r="3.5" fill="${c2}"/>`;
  const led = (x, y) => `<circle class="cp-sled" cx="${x}" cy="${y}" r="3" fill="#0b3d0b"/>`;
  const sensorParts = {
    "custom-ir-obstacle": { board: { w: 120, h: 54, color: "#1b5e20", title: "IR obstacle (FC-51)", pins: ["OUT", "GND", "VCC"], art: eye(-2 + 14, 18, "#111", "#4a2b8a") + eye(12, 38, "#dfe6ee", "#aab") + led(44, 16) + `<rect x="34" y="30" width="16" height="14" fill="#1565c0"/><circle cx="42" cy="37" r="4" fill="#ddd"/>` } },
    "custom-line-sensor": { board: { w: 120, h: 54, color: "#1565c0", title: "Line sensor (TCRT5000)", pins: ["VCC", "GND", "DO", "AO"], art: `<rect x="14" y="14" width="22" height="26" rx="2" fill="#111"/>` + eye(25, 21, "#2a2a2a", "#3a63ff") + eye(25, 34, "#2a2a2a", "#222") + led(48, 16) },
    },
    "custom-touch-sensor": { board: { w: 100, h: 54, color: "#c2185b", title: "Touch (TTP223)", pins: ["SIG", "VCC", "GND"], art: `<circle class="cp-pad" cx="34" cy="25" r="15" fill="#f8bbd0" stroke="#fff" stroke-width="2"/>${T(34, 28, "TOUCH", { size: 6, fill: "#880e4f" })}` } },
    "custom-hall-sensor": { board: { w: 100, h: 54, color: "#212121", title: "Hall magnet (KY-003)", pins: ["OUT", "VCC", "GND"], art: `<rect x="20" y="14" width="22" height="14" fill="#333" stroke="#888"/>${T(31, 24, "3144", { size: 6 })}` + led(54, 18) } },
    "custom-soil-moisture": { board: { w: 150, h: 58, color: "#33691e", title: "Soil moisture", pins: ["VCC", "GND", "DO", "AO"], art: `<path d="M14 10 h40 v24 l-6 18 h-6 l-6 -18 h-4 l-6 18 h-6 l-6 -18 z" fill="#c9a227" opacity=".85"/>` + led(70, 16) } },
    "custom-water-level": { board: { w: 150, h: 58, color: "#b71c1c", title: "Water level", pins: ["S", "+", "-"], art: Array.from({ length: 8 }, (_, i) => `<rect x="${14 + i * 12}" y="12" width="5" height="30" fill="#e0c060"/>`).join("") + `<rect class="cp-water" x="10" y="42" width="100" height="0" fill="#4dabf7" opacity=".6"/>` } },
    "custom-lm35": { board: { w: 90, h: 58, color: "#455a64", title: "LM35 temp", pins: ["+VS", "OUT", "GND"], art: `<path d="M16 16 h28 v14 a14 8 0 0 1 -28 0 z" fill="#111"/>${T(30, 26, "LM35", { size: 6 })}` } },
  };
  for (const [tag, def] of Object.entries(sensorParts)) {
    define(tag, { layout: () => moduleBoard(def.board), init: (el) => defineSensorLed(el) });
  }
  // Modules light their on-board LED while they detect something.
  function defineSensorLed(el) {
    Object.defineProperty(el, "detecting", {
      get() { return !!el._state.detecting; },
      set(v) {
        el._state.detecting = !!v;
        const l = el.querySelector(".cp-sled");
        if (l) { l.setAttribute("fill", v ? "#39ff6a" : "#0b3d0b"); l.style.filter = v ? "drop-shadow(0 0 3px #39ff6a)" : ""; }
        const pad = el.querySelector(".cp-pad");
        if (pad) pad.setAttribute("fill", v ? "#ff4081" : "#f8bbd0");
      },
      configurable: true,
    });
    Object.defineProperty(el, "level", {
      set(v) { const w = el.querySelector(".cp-water"); if (w) { const hh = Math.max(0, Math.min(1, v)) * 30; w.setAttribute("y", String(42 - hh)); w.setAttribute("height", String(hh)); } },
      get() { return 0; },
      configurable: true,
    });
  }

  // How each sensor drives its pins. state = { triggered, value }.
  // Returns { pinName: volts } (0 or 5 for digital outputs).
  const V = (b) => (b ? 5 : 0);
  const sensors = {
    "custom-ir-obstacle": { kind: "toggle", label: "Obstacle", outputs: (s) => ({ OUT: V(!s.triggered) }), detecting: (s) => s.triggered },
    "custom-line-sensor": { kind: "toggle", label: "On black line", outputs: (s) => ({ DO: V(s.triggered), AO: s.triggered ? 4.2 : 0.4 }), detecting: (s) => !s.triggered },
    "custom-touch-sensor": { kind: "toggle", label: "Touched", outputs: (s) => ({ SIG: V(s.triggered) }), detecting: (s) => s.triggered },
    "custom-hall-sensor": { kind: "toggle", label: "Magnet near", outputs: (s) => ({ OUT: V(!s.triggered) }), detecting: (s) => s.triggered },
    "custom-soil-moisture": { kind: "slider", label: "Moisture", unit: "%", min: 0, max: 100, default: 40,
      outputs: (s) => ({ AO: 5 - (s.value / 100) * 3.5, DO: V(s.value < 50) }), detecting: (s) => s.value >= 50 },
    "custom-water-level": { kind: "slider", label: "Water level", unit: "%", min: 0, max: 100, default: 30,
      outputs: (s) => ({ S: (s.value / 100) * 3.4 }), level: (s) => s.value / 100 },
    "custom-lm35": { kind: "slider", label: "Temperature", unit: "°C", min: -10, max: 100, default: 25,
      outputs: (s) => ({ OUT: Math.max(0, s.value) * 0.01 }) },
  };

  // Motor drivers: which input + enable controls each output, the motor
  // supply pin, and whether an unwired enable counts as ON (the L298N ships
  // with jumpers on ENA/ENB; the bare L293D chip needs EN wired).
  const drivers = {
    "custom-l298n": {
      outputs: { OUT1: { in: "IN1", en: "ENA" }, OUT2: { in: "IN2", en: "ENA" }, OUT3: { in: "IN3", en: "ENB" }, OUT4: { in: "IN4", en: "ENB" } },
      supply: "+12V", enDefault: 1, regulator: "+5V",
    },
    "custom-l293d": {
      outputs: { OUT1: { in: "IN1", en: "EN1,2" }, OUT2: { in: "IN2", en: "EN1,2" }, OUT3: { in: "IN3", en: "EN3,4" }, OUT4: { in: "IN4", en: "EN3,4" } },
      supply: "VS", logic: "VSS", enDefault: 0,
    },
  };

  window.ArduinoCustomParts = {
    tags: Object.keys(parts),
    sensors,
    drivers,
    motors: ["custom-dc-motor"],
    relays: ["custom-relay-module"],
    batteries: ["custom-battery"],
    boardLinks: (tag) => (tag === "custom-sensor-shield" ? shieldBoardLinks() : null),
    // pins inside one part that are the same electrical point
    selfLinks: (tag) => (tag === "custom-l293d" ? [["GND4", "GND5"], ["GND5", "GND12"], ["GND12", "GND13"]] : null),
  };
})();

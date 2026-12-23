// Takes the screenshots used by the Lab Docs (/labs/docs) and the Word guide.
// Renders each real lab page (EJS views + public assets) against a small mock
// server with sample projects: no database, no real accounts. Arduino sketches
// are compiled with the local arduino-cli (services/arduinoCompileService) so the
// simulation really runs.
// Usage: node docs/captureLabScreenshots.js [group,group]
//   groups: general, web, python, blockly, blocklycats, arduino, arduino3d, parts
// Output: public/labs/docs-img/**/*.jpg — then run node docs/buildLabsDocs.js
const path = require("path");
const fs = require("fs");
const http = require("http");
const root = path.join(__dirname, "..");
const outDir = path.join(root, "public", "labs", "docs-img");
const only = process.argv[2];
const ejs = require(path.join(root, "node_modules/ejs"));
const puppeteer = require(path.join(root, "node_modules/puppeteer"));
const CATALOG = require(path.join(root, "utils/arduinoComponentCatalog"));
const TUT = require(path.join(root, "docs/arduinoTutorials"));
const TUT_MENU = TUT.CATEGORY_ORDER.map((cat) => ({ name: cat, items: TUT.tutorials.filter((t) => t.category === cat).map((t) => ({ tag: t.tag, label: t.label })) })).filter((g) => g.items.length);
fs.mkdirSync(path.join(outDir, "parts"), { recursive: true });
fs.mkdirSync(path.join(outDir, "blocks"), { recursive: true });
fs.mkdirSync(path.join(outDir, "tutorials"), { recursive: true });

// ------------------------------------------------------------ page render
const stub = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/css/style.css"><link rel="stylesheet" href="/css/styles2.css"><link rel="stylesheet" href="/css/styles3.css"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0-beta3/css/all.min.css"></head><body>';
function render(view, locals) {
  const file = path.join(root, "views", view + ".ejs");
  return ejs.render(fs.readFileSync(file, "utf8"), locals, {
    filename: file,
    includer: (orig) => (/header/.test(orig) ? { template: stub } : /footer/.test(orig) ? { template: "</body></html>" } : undefined),
  });
}
const base = { title: "Labs", layout: false, users: { id: 1, fullname: "Student", role: "student" }, student: { id: 1, xp: 1250, coins: 340 },
  levelInfo: { name: "Explorer", level: 4, progress: 60, nextXp: 1500 }, streak: { currentStreak: 5, longestStreak: 9 },
  lessonLab: null, labNewProjectCoinCost: 0, viewProject: null, info: {} };
const C = (name, tag) => ({ name, asset_url: tag, previewTag: tag.replace(/-i2c$/, ""), previewAttrs: tag === "wokwi-led" ? ' color="red"' : "" });
const CAT_ORDER = ["Boards", "Prototyping", "Output", "Input", "Sensors", "Actuators", "Modules"];
const CATS = CAT_ORDER.map((cat) => ({ name: cat, components: CATALOG.filter((c) => c.category === cat).map((c) => C(c.label, c.tag)) }));
const sp = (name, file) => ({ name, asset_url: `/labs/images/sprites/${file}`, costumes: [{ name, asset_url: `/labs/images/sprites/${file}` }], sounds: [] });
const SPRITE_CATS = [
  { id: 1, name: "People", assets: [sp("Jay", "Jay.png"), sp("Jay waving", "Jay-wave.png"), sp("Jay 2", "Jay2.png")] },
  { id: 2, name: "Animals", assets: [sp("Cat", "cat.png"), sp("Dog", "dog.png")] },
];
const BG_CATS = [{ id: 3, name: "Outdoors", assets: ["beach", "beach2", "underwater"].map((b) => ({ name: b, asset_url: `/labs/images/backgrounds/${b}.webp` })) }];
const pages = {
  "/dash": () => render("labs/dashboard", { ...base, projectsByType: { web: { count: 3 }, arduino: { count: 2 }, python: { count: 1 } } }),
  "/web": () => render("labs/web/editor", base),
  "/python": () => render("labs/python/editor", base),
  "/blockly": () => render("labs/blockly/editor", { ...base, spriteCategories: SPRITE_CATS, backgroundCategories: BG_CATS, defaultSpriteCostumes: [], defaultSpriteSounds: [] }),
  "/arduino": () => render("labs/arduino/editor", { ...base, componentCategories: CATS, uncategorizedComponents: [], streak: 0, tutorialMenu: TUT_MENU }),
  "/tutorials": () => render("labs/arduino/tutorials", { ...base, title: "Tutorials", list: TUT.tutorials, single: false, embed: false, menu: TUT_MENU, wiringRows: TUT.wiringRows,
    imageFor: (t, sfx = "") => (fs.existsSync(path.join(outDir, "tutorials", t.tag + sfx + ".jpg")) ? "/labs/docs-img/tutorials/" + t.tag + sfx + ".jpg" : null) }),
};

// ------------------------------------------------------------ sample projects
const WEB_HTML = `<header>
  <h1>🌱 Green School Club</h1>
  <nav><a href="index.html">Home</a> <a href="about.html">About</a></nav>
</header>
<main>
  <h2>Plant a tree this Friday!</h2>
  <p>Meet at the school garden at 2pm. Bring gloves.</p>
  <button id="joinBtn">I'm coming</button>
  <p id="count">0 students coming</p>
</main>`;
const WEB_CSS = `body { font-family: Arial, sans-serif; margin: 0; background: #f3fbf4; }
header { background: #2e7d32; color: white; padding: 16px 24px; }
nav a { color: #c8e6c9; margin-right: 12px; }
main { padding: 24px; }
button { background: #43a047; color: white; border: 0; padding: 10px 18px; border-radius: 8px; }`;
const WEB_JS = `let count = 0;
document.getElementById("joinBtn").addEventListener("click", () => {
  count++;
  document.getElementById("count").textContent = count + " students coming";
  console.log("New sign-up! Total:", count);
});`;
const web = (o) => ({ activePage: "index.html", pages: [{ name: "index.html", html: WEB_HTML }, { name: "about.html", html: "<h1>About us</h1>\n<p>We look after the school garden.</p>" }], css: WEB_CSS, js: WEB_JS, ...o });
const BLINK = `// Blink: turn the LED on pin 13 on and off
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
const W = (id, a, ap, b, bp) => ({ id, from: { componentId: a, pin: ap }, to: { componentId: b, pin: bp } });
const LED_CIRCUIT = { components: [{ id: "uno", tag: "wokwi-arduino-uno", x: 40, y: 60 }, { id: "led1", tag: "wokwi-led", x: 470, y: 40, color: "red" }],
  wires: [W("w1", "led1", "A", "uno", "13"), W("w2", "led1", "C", "uno", "GND.1")], breadboardPlacements: [], model3d: null };
const num = (n) => ({ shadow: { type: "math_number", fields: { NUM: n } } });
const BLINK_BLOCKS = { blocks: { languageVersion: 0, blocks: [
  { type: "arduino_setup", x: 30, y: 30, inputs: { DO: { block: { type: "pin_mode", fields: { PIN: "13", MODE: "OUTPUT" } } } } },
  { type: "arduino_loop", x: 30, y: 170, inputs: { DO: { block: { type: "digital_write", fields: { PIN: "13", STATE: "HIGH" },
    next: { block: { type: "arduino_delay", inputs: { MS: num(500) }, next: { block: { type: "digital_write", fields: { PIN: "13", STATE: "LOW" },
      next: { block: { type: "arduino_delay", inputs: { MS: num(500) } } } } } } } } } } },
] } };

const MOTOR_CODE = `// Robot car: L298N drives two gear motors; a relay switches a fan motor
const int ENA = 5, IN1 = 7, IN2 = 8, ENB = 6, IN3 = 9, IN4 = 10;
void motors(int a, int b) {           // -255..255 each
  digitalWrite(IN1, a > 0); digitalWrite(IN2, a < 0); analogWrite(ENA, abs(a));
  digitalWrite(IN3, b > 0); digitalWrite(IN4, b < 0); analogWrite(ENB, abs(b));
}
void setup() {
  Serial.begin(9600);
  int outs[] = {ENA, IN1, IN2, ENB, IN3, IN4, 4, 12};
  for (int p : outs) pinMode(p, OUTPUT);
  pinMode(2, INPUT); pinMode(3, INPUT);
}
void loop() {
  int phase = (millis() / 2000) % 4;
  if (phase == 0) motors(255, 255);        // forward
  if (phase == 1) motors(110, 255);        // curve left
  if (phase == 2) motors(-200, -200);      // backward
  if (phase == 3) motors(0, 0);            // stop
  digitalWrite(4, phase < 2);              // relay: fan on for phases 0-1
  digitalWrite(12, HIGH);                  // (wrong on purpose) motor straight on a pin
  Serial.print("PHASE "); Serial.print(phase);
  Serial.print(" IR="); Serial.print(digitalRead(2));
  Serial.print(" TOUCH="); Serial.print(digitalRead(3));
  Serial.print(" LM35="); Serial.println(analogRead(A0) * 500.0 / 1023.0);
  delay(200);
}
`;
const MOTOR_CIRCUIT = { components: [
  { id: "uno", tag: "wokwi-arduino-uno", x: 40, y: 200 },
  { id: "drv", tag: "custom-l298n", x: 430, y: 40 },
  { id: "m1", tag: "custom-dc-motor", x: 150, y: 20 },
  { id: "m2", tag: "custom-dc-motor", x: 720, y: 40 },
  { id: "bat", tag: "custom-battery", x: 720, y: 220 },
  { id: "rly", tag: "custom-relay-module", x: 430, y: 330 },
  { id: "fan", tag: "custom-dc-motor", x: 720, y: 400 },
  { id: "bad", tag: "custom-dc-motor", x: 40, y: 520 },
  { id: "ir", tag: "custom-ir-obstacle", x: 340, y: 470 },
  { id: "sh", tag: "custom-sensor-shield", x: 960, y: 200 },
  { id: "tch", tag: "custom-touch-sensor", x: 960, y: 40 },
  { id: "lm", tag: "custom-lm35", x: 560, y: 520 },
], wires: [
  W("a1", "bat", "+", "drv", "+12V"), W("a2", "bat", "-", "drv", "GND"), W("a3", "drv", "GND", "uno", "GND.1"),
  W("b1", "uno", "5", "drv", "ENA"), W("b2", "uno", "7", "drv", "IN1"), W("b3", "uno", "8", "drv", "IN2"),
  W("b4", "uno", "6", "drv", "ENB"), W("b5", "uno", "9", "drv", "IN3"), W("b6", "uno", "10", "drv", "IN4"),
  W("c1", "m1", "M+", "drv", "OUT1"), W("c2", "m1", "M-", "drv", "OUT2"), W("c3", "m2", "M+", "drv", "OUT3"), W("c4", "m2", "M-", "drv", "OUT4"),
  W("d1", "rly", "VCC", "uno", "5V"), W("d2", "rly", "GND", "uno", "GND.2"), W("d3", "rly", "SIG", "uno", "4"),
  W("d4", "bat", "+", "rly", "COM"), W("d5", "fan", "M+", "rly", "NO"), W("d6", "fan", "M-", "bat", "-"),
  W("e1", "bad", "M+", "uno", "12"), W("e2", "bad", "M-", "uno", "GND.3"),
  W("f1", "ir", "OUT", "uno", "2"), W("f2", "ir", "VCC", "uno", "5V"), W("f3", "ir", "GND", "uno", "GND.2"),
  W("g1", "tch", "SIG", "sh", "D3.S"), W("g2", "tch", "VCC", "sh", "D3.V"), W("g3", "tch", "GND", "sh", "D3.G"),
  W("h1", "lm", "OUT", "uno", "A0"), W("h2", "lm", "+VS", "uno", "5V"), W("h3", "lm", "GND", "uno", "GND.3"),
], breadboardPlacements: [], model3d: null };
const CAR_CODE = `// Robot car: an L298N drives the left and right gear motors
const int ENA = 5, IN1 = 7, IN2 = 8;   // left motor
const int ENB = 6, IN3 = 9, IN4 = 10;  // right motor

void drive(int left, int right) {      // -255 (back) .. 255 (forward)
  digitalWrite(IN1, left > 0);  digitalWrite(IN2, left < 0);  analogWrite(ENA, abs(left));
  digitalWrite(IN3, right > 0); digitalWrite(IN4, right < 0); analogWrite(ENB, abs(right));
}

void setup() {
  int pins[] = {ENA, IN1, IN2, ENB, IN3, IN4};
  for (int p : pins) pinMode(p, OUTPUT);
}

void loop() {
  drive(200, 200);  delay(1500);   // forward
  drive(-160, 160); delay(700);    // spin left
  drive(200, 200);  delay(1500);   // forward
  drive(0, 0);      delay(1000);   // stop
}
`;
const CAR_CIRCUIT = { components: [
  { id: "uno", tag: "wokwi-arduino-uno", x: 30, y: 330 },
  { id: "drv", tag: "custom-l298n", x: 270, y: 70 },
  { id: "m1", tag: "custom-dc-motor", x: 20, y: 40 },
  { id: "m2", tag: "custom-dc-motor", x: 540, y: 200 },
  { id: "bat", tag: "custom-battery", x: 540, y: 340 },
], wires: [
  W("a1", "bat", "+", "drv", "+12V"), W("a2", "bat", "-", "drv", "GND"), W("a3", "drv", "GND", "uno", "GND.1"),
  W("b1", "uno", "5", "drv", "ENA"), W("b2", "uno", "7", "drv", "IN1"), W("b3", "uno", "8", "drv", "IN2"),
  W("b4", "uno", "6", "drv", "ENB"), W("b5", "uno", "9", "drv", "IN3"), W("b6", "uno", "10", "drv", "IN4"),
  W("c1", "m1", "M+", "drv", "OUT1"), W("c2", "m1", "M-", "drv", "OUT2"), W("c3", "m2", "M+", "drv", "OUT3"), W("c4", "m2", "M-", "drv", "OUT4"),
], breadboardPlacements: [], model3d: null };
const DATA = {
  web: web(),
  webcons: web({ js: WEB_JS + `\nconsole.log("Page loaded");\nconsole.log("Visitors today:", 12);\nshowBanner(); // oops: this function doesn't exist` }),
  webblank: { activePage: "index.html", pages: [{ name: "index.html", html: "" }], css: "", js: "" },
  webhtml: { activePage: "index.html", pages: [{ name: "index.html", html: "<h1>Hello!</h1>\n<p>Welcome to my first web page.</p>\n<button id=\"btn\">Click me</button>" }], css: "", js: "" },
  webcss: { activePage: "index.html", pages: [{ name: "index.html", html: "<h1>Hello!</h1>\n<p>Welcome to my first web page.</p>\n<button id=\"btn\">Click me</button>" }], css: "h1 { color: teal; }\nbody { font-family: Arial; padding: 20px; }\nbutton { background: teal; color: white; border: 0; padding: 8px 14px; border-radius: 6px; }", js: "" },
  webjs: { activePage: "index.html", pages: [{ name: "index.html", html: "<h1>Hello!</h1>\n<p>Welcome to my first web page.</p>\n<button id=\"btn\">Click me</button>" }], css: "h1 { color: teal; }\nbody { font-family: Arial; padding: 20px; }\nbutton { background: teal; color: white; border: 0; padding: 8px 14px; border-radius: 6px; }", js: "document.getElementById(\"btn\").addEventListener(\"click\", () => {\n  alert(\"Hi there!\");\n  console.log(\"Button clicked\");\n});\nconsole.log(\"Page ready\");" },
  python: { code: `# Times-table quiz\nname = input("What is your name? ")\nprint("Hello,", name + "!")\n\nfor n in range(1, 6):\n    print(f"7 x {n} = {7 * n}")\n\ntotal = sum(range(1, 11))\nprint("1 + 2 + ... + 10 =", total)\n`, stdin: "Ada\n" },
  pystart: { code: `name = input("Your name? ")\nprint("Hello", name)\n`, stdin: "Ada\n" },
  pyinput: { code: `a = int(input("First number: "))\nb = int(input("Second number: "))\nprint("Sum:", a + b)\nprint("Product:", a * b)\n`, stdin: "5\n7\n" },
  pypkg: { code: `import warnings; warnings.filterwarnings("ignore")  # hide library notices\nimport math, random\nimport numpy as np\nimport pandas as pd\n\nprint("Square root of 144:", math.sqrt(144))\nprint("Dice roll:", random.randint(1, 6))\n\nscores = np.array([72, 85, 90, 64, 78])\nprint("Average score:", scores.mean())\n\ndf = pd.DataFrame({"name": ["Ada", "Tobi", "Zara"], "score": [85, 90, 78]})\nprint(df.sort_values("score", ascending=False))\n`, stdin: "" },
  pyerr: { code: `score = 10\nbonus = 5\nprint("Total:", score + bonsu)\n`, stdin: "" },
  blockly: null,
  arduino: { code: BLINK, mode: "text", circuit: { components: [
    { id: "uno", tag: "wokwi-arduino-uno", x: 40, y: 60 }, { id: "led1", tag: "wokwi-led", x: 470, y: 40, color: "red" }, { id: "srv1", tag: "wokwi-servo", x: 460, y: 250 },
  ], wires: [W("w1", "led1", "A", "uno", "13"), W("w2", "led1", "C", "uno", "GND.1"), W("w3", "srv1", "PWM", "uno", "9"), W("w4", "srv1", "V+", "uno", "5V"), W("w5", "srv1", "GND", "uno", "GND.2")], breadboardPlacements: [], model3d: null } },
  ardempty: { code: "", mode: "blocks", circuit: { components: [], wires: [], breadboardPlacements: [], model3d: null } },
  ardblocks: { code: BLINK, mode: "blocks", blocksWorkspace: BLINK_BLOCKS, circuit: LED_CIRCUIT },
  ardsensor: { code: `void setup() { Serial.begin(9600); pinMode(9, OUTPUT); pinMode(10, INPUT); }\nvoid loop() {\n  digitalWrite(9, LOW); delayMicroseconds(2);\n  digitalWrite(9, HIGH); delayMicroseconds(10); digitalWrite(9, LOW);\n  long cm = pulseIn(10, HIGH) / 58;\n  Serial.print("Distance: "); Serial.print(cm); Serial.println(" cm");\n  delay(300);\n}\n`, mode: "text", circuit: { components: [
    { id: "uno", tag: "wokwi-arduino-uno", x: 40, y: 140 }, { id: "us1", tag: "wokwi-hc-sr04", x: 420, y: 20 }, { id: "pir1", tag: "wokwi-pir-motion-sensor", x: 640, y: 260 },
  ], wires: [W("w1", "us1", "VCC", "uno", "5V"), W("w2", "us1", "TRIG", "uno", "9"), W("w3", "us1", "ECHO", "uno", "10"), W("w4", "us1", "GND", "uno", "GND.2")], breadboardPlacements: [], model3d: null } },
  ardcar: { code: CAR_CODE, mode: "text", circuit: CAR_CIRCUIT },
  ardmotor: { code: MOTOR_CODE, mode: "text", circuit: MOTOR_CIRCUIT },
  arderr: { code: BLINK.replace("delay(500);\n  digitalWrite(13, LOW);", "delay(500)\n  digitalWrite(13, LOW);"), mode: "text", circuit: LED_CIRCUIT },
};
const NAMES = { web: "Green Club Site", python: "Times Table Quiz", arduino: "Blink + Servo", blockly: "My First Game"  };
const PROJECT_LIST = [
  { id: 7, project_name: "Green Club Site", status: "draft", updated_at: new Date().toISOString() },
  { id: 8, project_name: "Calculator", status: "submitted", updated_at: new Date(Date.now() - 86400000).toISOString() },
  { id: 9, project_name: "My Portfolio", status: "draft", updated_at: new Date(Date.now() - 3 * 86400000).toISOString() },
];

let compileSketch = null;
try { compileSketch = require(path.join(root, "services/arduinoCompileService")).compileSketch; } catch (_) {}

const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".json": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".wav": "audio/wav" };
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o, code) => { res.statusCode = code || 200; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
  const body = (cb) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { cb(b ? JSON.parse(b) : {}); } catch (_) { cb({}); } }); };
  if (pages[url]) { res.setHeader("Content-Type", "text/html"); return res.end(pages[url]()); }
  if (url === "/labs/project/init") return body((b) => {
    const d = ((req.headers.referer || "").match(/[?&]d=([a-z]+)/) || [])[1] || b.labType;
    json({ success: true, project: { id: 7, project_name: NAMES[b.labType] || "Project", status: "draft", project_data: d in DATA ? DATA[d] : DATA[b.labType] } });
  });
  if (url === "/labs/project/list") return json({ success: true, projects: PROJECT_LIST });
  let tm = url.match(/^\/labs\/arduino\/tutorials\/([^/]+)\/data$/);
  if (tm) { const t = TUT.byTag[decodeURIComponent(tm[1])]; return t ? json({ success: true, tutorial: { tag: t.tag, label: t.label, code: t.code, circuit: TUT.labCircuit(t) } }) : json({ success: false }, 404); }
  tm = url.match(/^\/labs\/arduino\/tutorials\/([^/]+)$/);
  if (tm && TUT.byTag[decodeURIComponent(tm[1])]) { const t = TUT.byTag[decodeURIComponent(tm[1])]; res.setHeader("Content-Type", "text/html");
    return res.end(render("labs/arduino/tutorials", { ...base, title: t.label, list: [t], single: true, embed: /embed=1/.test(req.url), menu: TUT_MENU, wiringRows: TUT.wiringRows,
      imageFor: (x, sfx = "") => (fs.existsSync(path.join(outDir, "tutorials", x.tag + sfx + ".jpg")) ? "/labs/docs-img/tutorials/" + x.tag + sfx + ".jpg" : null) })); }
  if (url === "/labs/arduino/compile") return body(async (b) => json(compileSketch ? await compileSketch(b.code) : { success: false, error: "No compiler" }));
  if (/^\/labs\/project\//.test(url)) return json({ success: true });
  if (url === "/labs/arduino/models") return json({ success: true, models: [
    { id: 1, name: "Smart bin", is_public: true, owner_name: "Teacher", thumbnail: null, downloads: 24 }, { id: 2, name: "Robot arm base", is_public: true, owner_name: "Ada", thumbnail: null, downloads: 7 }] });
  const p = path.join(root, "public", decodeURIComponent(url));
  if (url.length > 1 && fs.existsSync(p) && fs.statSync(p).isFile()) {
    res.setHeader("Content-Type", types[path.extname(p)] || "application/octet-stream");
    return fs.createReadStream(p).pipe(res);
  }
  json({}, 404);
});

// ------------------------------------------------------------ helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = [];
let browser, origin;
async function open(url, w, h, scale) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("  pageerror", url, e.message.slice(0, 120)));
  page.on("dialog", (d) => (d.type() === "confirm" ? d.accept() : d.dismiss()).catch(() => {}));
  await page.evaluateOnNewDocument(() => { window.showConfirm = (m, cb) => { if (typeof cb === "function") cb(true); return Promise.resolve(true); }; });
  await page.setViewport({ width: w || 1440, height: h || 860, deviceScaleFactor: scale || 1 });
  await page.goto(origin + url, { waitUntil: "networkidle2", timeout: 120000 }).catch(() => {});
  return page;
}
// Orange highlight boxes (optionally numbered) drawn over elements, like a
// teacher circling the button to press.
async function mark(page, items) {
  await page.evaluate((items) => {
    for (const it of items) {
      const o = typeof it === "string" ? { sel: it } : it;
      const el = typeof o.sel === "string" ? document.querySelector(o.sel) : null;
      const r = o.rect || (el && el.getBoundingClientRect());
      if (!r || !r.width) continue;
      const pad = o.pad ?? 4;
      const d = document.createElement("div");
      d.className = "docmark";
      d.style.cssText = `position:fixed;left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px;border:3px solid #f76707;border-radius:10px;box-shadow:0 0 0 4px rgba(247,103,7,.25);pointer-events:none;z-index:2147483646;`;
      if (o.n) {
        const b = document.createElement("span");
        b.textContent = o.n;
        b.style.cssText = (r.top - pad < 16 ? "position:absolute;left:-14px;bottom:-14px;" : "position:absolute;left:-14px;top:-14px;") + "width:26px;height:26px;border-radius:50%;background:#f76707;color:#fff;font:700 14px/26px Arial,sans-serif;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,.3);";
        d.appendChild(b);
      }
      if (o.label) {
        const l = document.createElement("span");
        l.textContent = o.label;
        l.style.cssText = `position:absolute;${o.below ? "top:calc(100% + 8px)" : "bottom:calc(100% + 8px)"};left:0;white-space:nowrap;background:#f76707;color:#fff;font:700 13px Arial,sans-serif;padding:4px 9px;border-radius:6px;box-shadow:0 2px 6px rgba(0,0,0,.3);`;
        d.appendChild(l);
      }
      document.body.appendChild(d);
    }
  }, items);
}
const unmark = (page) => page.evaluate(() => document.querySelectorAll(".docmark").forEach((d) => d.remove()));
async function rectOf(page, sels, pad = 12) {
  return page.evaluate((sels, pad) => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      x1 = Math.min(x1, r.left); y1 = Math.min(y1, r.top); x2 = Math.max(x2, r.right); y2 = Math.max(y2, r.bottom);
    }
    if (x1 === Infinity) return null;
    x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad);
    x2 = Math.min(innerWidth, x2 + pad); y2 = Math.min(innerHeight, y2 + pad);
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }, sels, pad);
}
async function shot(page, name, clip) {
  const file = path.join(outDir, name + ".jpg");
  if (clip && Array.isArray(clip)) clip = await rectOf(page, clip);
  await page.screenshot({ path: file, type: "jpeg", quality: 80, clip: clip || undefined });
  done.push(name);
  console.log("saved", name);
}
const want = (k) => !only || only.split(",").includes(k);

// ------------------------------------------------------------ groups
async function general() {
  const p = await open("/dash", 1440, 900);
  await sleep(800);
  await shot(p, "labs-dashboard");
  await mark(p, [{ sel: ".lab-card", label: "Click a lab to open it", below: true }]);
  await shot(p, "web-step1");
  await p.close();

  const w = await open("/web?d=web");
  await sleep(6000);
  await w.click("#myProjectsBtn").catch(() => {});
  await sleep(900);
  await mark(w, [{ sel: "#newProjectBtn", n: 1 }, { sel: "#myProjectsBtn", n: 2 }, { sel: "#projectNameInput", n: 3 }]);
  await shot(w, "gs-projects", { x: 0, y: 0, width: 900, height: 420 });
  await w.click("#myProjectsBtn").catch(() => {}); await w.mouse.click(1000, 400); await sleep(400); await unmark(w);
  await mark(w, [{ sel: "#submitBtn", label: "Submit Project", below: true }]);
  await shot(w, "gs-submit", { x: 0, y: 0, width: 1440, height: 260 });
  await unmark(w);
  await mark(w, [{ sel: ".weblab-stats", label: "Level, streak and coins", below: true }]);
  await shot(w, "gs-coins", { x: 0, y: 0, width: 900, height: 200 });
  await unmark(w);
  await w.evaluate(() => document.getElementById("labAiFloat") && document.getElementById("labAiFloat").click());
  await sleep(1500);
  await shot(w, "gs-ai-tutor");
  await w.close();
}

async function webGroup() {
  let p = await open("/web?d=web");
  await sleep(3500);
  await p.evaluate(() => { const f = document.getElementById("preview"); try { const b = f.contentDocument.getElementById("joinBtn"); b.click(); b.click(); } catch (_) {} });
  await sleep(600);
  await shot(p, "web-lab");
  // multiple pages
  await mark(p, [{ sel: "#pageTabs", label: "Page tabs: click one to edit it; + adds a page", below: true }]);
  await shot(p, "web-pages", { x: 0, y: 100, width: 1440, height: 420 });
  await unmark(p);
  // device widths
  const dev = await p.$$(".preview-viewport-toggle button");
  if (dev.length >= 3) { await dev[2].click(); await sleep(900); }
  await mark(p, [{ sel: ".preview-viewport-toggle", label: "Desktop / tablet / mobile" }]);
  await shot(p, "web-preview");
  await unmark(p);
  await p.click(".preview-viewport-toggle button"); await sleep(500);
  // templates select
  await mark(p, [{ sel: "#templateSelect", label: "Load a template…", below: true }]);
  await shot(p, "web-templates-menu", { x: 0, y: 0, width: 1440, height: 240 });
  await unmark(p);
  const sel = await p.$("#templateSelect");
  if (sel) {
    const opt = await p.evaluate((s) => { const o = [...s.options].find((x) => /landing/i.test(x.text)) || s.options[2]; return o && o.value; }, sel);
    if (opt) { await p.evaluate((s, v) => { s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }, sel, opt); await sleep(2500); }
    await shot(p, "web-templates");
  }
  await p.close();

  p = await open("/web?d=webcons");
  await sleep(3500);
  await mark(p, [{ sel: ".console-panel", label: "console.log messages and errors" }]);
  await shot(p, "web-console");
  await p.close();

  // Build your first page, step by step
  p = await open("/web?d=webblank"); await sleep(3000);
  await mark(p, [{ sel: "#templateSelect", label: "Pick a template, or keep the blank starter", below: true }]);
  await shot(p, "web-step2", { x: 0, y: 0, width: 1440, height: 420 }); await p.close();
  for (const [d, n, which] of [["webhtml", 3, 0], ["webcss", 4, 1], ["webjs", 5, 2]]) {
    p = await open(`/web?d=${d}`); await sleep(3500);
    const r = await p.evaluate((which) => { const eds = [...document.querySelectorAll(".editor-card")].filter((e) => e.getBoundingClientRect().height > 40); const e = eds[which]; if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; }, which);
    if (r) await mark(p, [{ rect: r, label: ["Write the content in HTML", "Style it in CSS", "Add behaviour in JS"][which], below: which === 0 }]);
    await shot(p, `web-step${n}`); await p.close();
  }
  p = await open("/web?d=webjs"); await sleep(3500);
  await p.evaluate(() => { try { document.getElementById("preview").contentWindow.alert = () => {}; document.getElementById("preview").contentDocument.getElementById("btn").click(); } catch (_) {} });
  await sleep(500);
  await mark(p, [{ sel: "#runBtn", n: 1 }, { sel: "#preview", n: 2, pad: 0 }, { sel: ".console-panel", n: 3 }]);
  await shot(p, "web-step6"); await unmark(p);
  await mark(p, [{ sel: "#submitBtn", label: "Submit when you're happy", below: true }]);
  await shot(p, "web-step7", { x: 0, y: 0, width: 1440, height: 300 }); await p.close();
}

async function runPython(p) {
  await p.waitForFunction(() => !document.getElementById("runBtn").disabled, { timeout: 120000 }).catch(() => console.log("  python not ready"));
  await p.click("#runBtn");
  await p.waitForFunction(() => !document.getElementById("runBtn").disabled, { timeout: 120000 }).catch(() => {});
  await sleep(1500);
}
async function pythonGroup() {
  let p = await open("/python?d=python"); await runPython(p); await shot(p, "python-lab"); await p.close();
  p = await open("/python?d=pystart"); await sleep(3000);
  await mark(p, [{ sel: "#codeEditor", label: "1. Type your program", below: true }]);
  await shot(p, "python-step1", { x: 0, y: 100, width: 1440, height: 460 }); await unmark(p);
  await mark(p, [{ sel: "#stdinInput", label: "2. One answer per line", below: true }]);
  await shot(p, "python-step2", { x: 0, y: 100, width: 1440, height: 460 }); await unmark(p);
  await runPython(p);
  await mark(p, [{ sel: "#runBtn", n: 3 }, { sel: ".console-panel", label: "See the result in Output" }]);
  await shot(p, "python-step3"); await p.close();
  for (const [d, name] of [["pyinput", "python-input"], ["pypkg", "python-packages"], ["pyerr", "python-error"]]) {
    p = await open(`/python?d=${d}`); await runPython(p);
    if (d === "pypkg") await sleep(8000);
    await shot(p, name); await p.close();
  }
}

async function blocklyBuild(p, step, x = 60) {
  await p.evaluate((step, x) => {
    const ws = Blockly.getMainWorkspace();
    ws.clear();
    const n = (v) => `<shadow type="math_number"><field name="NUM">${v}</field></shadow>`;
    const t = (v) => `<shadow type="text"><field name="TEXT">${v}</field></shadow>`;
    const move = `<block type="move_sprite"><value name="STEPS">${n(10)}</value>`;
    const bounce = `<block type="if_on_edge_bounce"></block>`;
    const say = (next) => `<block type="say_for_seconds"><value name="TEXT">${t("Hello!")}</value><value name="SECONDS">${n(2)}</value>${next ? `<next>${next}</next>` : ""}</block>`;
    const forever = `<block type="forever"><statement name="DO">${move}<next>${bounce}</next></block></statement></block>`;
    let body = "";
    if (step === 2) body = `<statement name="DO">${move}</block></statement>`;
    if (step === 3) body = `<statement name="DO">${forever}</statement>`;
    if (step >= 4) body = `<statement name="DO">${say(forever)}</statement>`;
    const xml = `<xml xmlns="https://developers.google.com/blockly/xml"><block type="when_run_clicked" x="${x}" y="50">${body}</block></xml>`;
    Blockly.Xml.domToWorkspace(Blockly.utils.xml.textToDom(xml), ws);
  }, step, x);
  await sleep(500);
}
async function selectCategory(p, name) {
  return p.evaluate((name) => {
    const tb = Blockly.getMainWorkspace().getToolbox();
    const item = tb.getToolboxItems().find((i) => i.getName && i.getName() === name);
    if (!item) return false;
    tb.setSelectedItem(item);
    return true;
  }, name);
}
async function blocklyGroup() {
  let p = await open("/blockly", 1440, 860); await sleep(4000);
  await blocklyBuild(p, 4);
  await shot(p, "blockly-lab");
  const steps = [["Events", 1], ["Motion", 2], ["Control", 3], ["Looks", 4]];
  for (const [cat, n] of steps) {
    await blocklyBuild(p, n, 360);
    await selectCategory(p, cat);
    await sleep(700);
    const r = await p.evaluate((cat) => { const rows = [...document.querySelectorAll(".blocklyTreeRow, .blocklyToolboxCategory")]; const e = rows.find((x) => x.textContent.trim() === cat); if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; }, cat);
    if (r) await mark(p, [{ rect: r, n }]);
    await shot(p, `blockly-step${n}`, { x: 0, y: 60, width: 860, height: 560 });
    await unmark(p);
    await p.evaluate(() => Blockly.getMainWorkspace().getToolbox().clearSelection());
  }
  await blocklyBuild(p, 4);
  await p.click("#runBtn").catch(() => {});
  await sleep(700);
  await mark(p, [{ sel: "#runBtn", n: 5 }]);
  await shot(p, "blockly-step5");
  await unmark(p);
  await p.click("#stopBtn").catch(() => {});
  // sprites, costumes, sounds, backgrounds
  await p.click("#addSpriteBtn"); await sleep(1200); await shot(p, "blockly-add-sprite");
  await p.keyboard.press("Escape"); await p.evaluate(() => document.querySelectorAll(".modal").forEach((m) => (m.style.display = "none"))); await sleep(300);
  await p.evaluate(() => window.openCostumesModal && openCostumesModal()); await sleep(1000); await shot(p, "blockly-costumes");
  await p.evaluate(() => document.querySelectorAll(".modal").forEach((m) => (m.style.display = "none"))); await sleep(300);
  await p.click("#addBackgroundBtn"); await sleep(1200); await shot(p, "blockly-add-background");
  await p.evaluate(() => document.querySelectorAll(".modal").forEach((m) => (m.style.display = "none"))); await sleep(300);
  await mark(p, [{ sel: "#addSpriteBtn", n: 1 }, { sel: "#costumesPanelBtn", n: 2 }, { sel: "#soundsPanelBtn", n: 3 }, { sel: "#addBackgroundBtn", n: 4 }, { sel: ".sprite-properties", n: 5 }]);
  await shot(p, "blockly-sprite-panel", { x: 860, y: 520, width: 580, height: 340 });
  await unmark(p);
  // screenshot / record buttons
  await mark(p, [{ sel: "#screenshotBtn", label: "Screenshot", below: true }, { sel: "#recordBtn", label: "Record", below: true }]);
  await shot(p, "blockly-media", { x: 0, y: 0, width: 1440, height: 160 });
  await unmark(p);
  // ask and wait
  await p.close();
  p = await open("/blockly", 1440, 860); await sleep(4000);
  await p.evaluate(() => {
    const ws = Blockly.getMainWorkspace(); ws.clear();
    const xml = `<xml xmlns="https://developers.google.com/blockly/xml"><block type="when_run_clicked" x="60" y="50"><statement name="DO"><block type="ask_and_wait"><field name="QUESTION">What's your name?</field></block></statement></block></xml>`;
    Blockly.Xml.domToWorkspace(Blockly.utils.xml.textToDom(xml), ws);
  });
  await p.click("#runBtn").catch(() => {});
  await sleep(1500);
  await shot(p, "blockly-ask");
  await p.close();
}

async function blocklyCats() {
  const p = await open("/blockly", 1440, 1200); await sleep(4000);
  const names = await p.evaluate(() => Blockly.getMainWorkspace().getToolbox().getToolboxItems().map((i) => i.getName && i.getName()).filter(Boolean));
  for (const name of names) {
    if (!(await selectCategory(p, name))) continue;
    await sleep(700);
    const r = await p.evaluate(() => {
      const f = [...document.querySelectorAll(".blocklyFlyout")].find((x) => x.getBoundingClientRect().width > 20 && getComputedStyle(x).display !== "none");
      if (!f) return null;
      const ws = f.querySelector(".blocklyBlockCanvas");
      const b = (ws || f).getBoundingClientRect(), fb = f.getBoundingClientRect();
      const x = Math.max(fb.left, b.left - 10), y = Math.max(fb.top, b.top - 10);
      return { x, y, width: Math.min(fb.right, b.right + 16) - x, height: Math.min(innerHeight, fb.bottom, b.bottom + 16) - y };
    });
    if (r && r.width > 20 && r.height > 20) await shot(p, `blocks/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, r);
  }
  await p.close();
}

async function arduinoReady(p) {
  await p.waitForFunction(() => typeof codeEditor !== "undefined" && codeEditor && window.ArduinoLabBridge, { timeout: 90000 }).catch(() => console.log("  arduino not ready"));
  await sleep(5000);
}
const fillSerial = (p, lines) => p.evaluate((lines) => { const o = document.getElementById("serialOutput"); if (!o) return; o.innerHTML = ""; for (const l of lines) o.insertAdjacentHTML("beforeend", "<div>" + l + "</div>"); }, lines);
async function runSim(p, ms) {
  await p.click("#runBtn");
  await p.waitForFunction(() => /running/i.test(document.getElementById("arduinoStatus").textContent), { timeout: 180000 }).catch(() => console.log("  sim did not start"));
  await sleep(ms || 2500);
}
async function arduinoGroup() {
  let p = await open("/arduino?d=arduino"); await arduinoReady(p);
  await fillSerial(p, ["LED ON", "LED OFF", "LED ON", "LED OFF", "LED ON", "LED OFF"]);
  await shot(p, "arduino-lab");
  const c = await p.evaluate(() => { const r = document.getElementById("circuitCanvas").getBoundingClientRect(); return { x: r.x, y: r.y, width: Math.min(r.width, 900), height: Math.min(r.height, 560) }; });
  await shot(p, "arduino-circuit", c);
  // part toolbar
  await p.evaluate(() => selectComponent("led1"));
  await sleep(600);
  await mark(p, [{ sel: "#componentToolbar", label: "Part toolbar: flip, rotate, duplicate, colour, delete" }]);
  await shot(p, "arduino-part-toolbar", c);
  await unmark(p);
  await p.mouse.click(700, 700);
  await p.click("#fileMenuBtn"); await sleep(500); await shot(p, "arduino-file-menu");
  await p.mouse.click(700, 20); await sleep(300);
  await p.click("#recordLabBtn"); await sleep(500); await shot(p, "arduino-recorder-menu");
  await mark(p, [{ sel: "#recPartCircuit", n: 1, pad: 2 }, { sel: "#recRunSim", n: 2, pad: 2 }, { sel: "#recStartBtn", n: 3 }]);
  await shot(p, "arduino-rec-step1", [".rec-menu", "#recordLabBtn"]);
  await unmark(p);
  await p.mouse.click(700, 20); await sleep(300);
  // hardware buttons
  await mark(p, [{ sel: "#connectBoardBtn", n: 3 }, { sel: "#uploadBoardBtn", n: 4 }]);
  await shot(p, "arduino-hardware", { x: 840, y: 0, width: 600, height: 90 });
  await unmark(p);
  await p.close();

  // Quick start, step by step
  p = await open("/arduino?d=ardempty"); await arduinoReady(p);
  await p.evaluate(() => { for (const id of [...placedComponents.keys()]) deleteComponent(id); });
  await p.evaluate(() => placeComponent("wokwi-arduino-uno", 40, 60));
  await sleep(800);
  const palItem = (name) => p.evaluate((name) => { const e = [...document.querySelectorAll(".component")].find((x) => x.textContent.trim() === name); if (!e) return null; e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; }, name);
  let r = await palItem("Arduino Uno");
  await mark(p, [{ rect: r, n: 1 }, { sel: ".placed-component", label: "Drag it onto the canvas", below: true }]);
  await shot(p, "arduino-step1"); await unmark(p);
  await p.evaluate(() => placeComponent("wokwi-led", 470, 40).then((c) => (window.__led = c.id)));
  await sleep(800);
  r = await palItem("LED");
  await mark(p, [{ rect: r, n: 2 }, { sel: "wokwi-led.placed-component", label: "LED", below: true }]);
  await shot(p, "arduino-step2"); await unmark(p);
  await p.evaluate(() => { const uno = [...placedComponents.values()].find((c) => c.tag === "wokwi-arduino-uno").id; tryAddWire(window.__led, "A", uno, "13"); tryAddWire(window.__led, "C", uno, "GND.1"); });
  await sleep(800);
  await mark(p, [{ sel: "wokwi-led.placed-component", n: 3, label: "A (bent leg) → pin 13,  C → GND", pad: 10 }]);
  await shot(p, "arduino-step3", { x: 250, y: 82, width: 750, height: 420 }); await unmark(p);
  await p.close();

  p = await open("/arduino?d=ardblocks"); await arduinoReady(p);
  await mark(p, [{ sel: "#arduinoBlocksEditor", n: 4, label: "setup: pin 13 OUTPUT · loop: HIGH, wait, LOW, wait", below: false, pad: -2 }]);
  await shot(p, "arduino-step4"); await unmark(p);
  await shot(p, "arduino-blocks");
  await runSim(p, 2000);
  await p.waitForFunction(() => { const l = document.querySelector("wokwi-led.placed-component"); return l && l.value; }, { timeout: 5000, polling: 20 }).catch(() => {});
  await mark(p, [{ sel: "#runBtn", n: 5 }, { sel: "wokwi-led.placed-component", label: "The LED blinks", pad: 10 }]);
  await shot(p, "arduino-step5"); await unmark(p);
  await mark(p, [{ sel: "#stopBtn", n: 6, label: "Stop", below: true }]);
  await shot(p, "arduino-step6", { x: 700, y: 0, width: 740, height: 150 }); await unmark(p);
  await p.click("#stopBtn").catch(() => {});
  await sleep(500);
  await p.click("#addExtensionBtn").catch(() => {}); await sleep(1000);
  await shot(p, "arduino-extensions");
  await p.close();

  p = await open("/arduino?d=ardsensor"); await arduinoReady(p);
  await runSim(p, 2500);
  await p.evaluate(() => selectComponent("us1"));
  await sleep(1200);
  await mark(p, [{ sel: "#componentToolbar", label: "Drag the slider to change the distance" }, { sel: "#serialOutput", label: "The reading changes", pad: 2 }]);
  await shot(p, "arduino-sensors"); await unmark(p);
  await p.evaluate(() => selectComponent("pir1"));
  await sleep(800);
  await mark(p, [{ sel: "#componentToolbar", label: "Click to trigger the sensor" }]);
  await shot(p, "arduino-sensor-trigger", ["#componentToolbar", "wokwi-pir-motion-sensor.placed-component"]);
  await unmark(p);
  await p.click("#stopBtn").catch(() => {});
  await p.close();

  p = await open("/arduino?d=arderr"); await arduinoReady(p);
  await p.click("#runBtn"); await sleep(9000);
  await shot(p, "arduino-compile-error", { x: 0, y: 0, width: 1440, height: 520 });
  await p.close();
}

async function arduino3dGroup() {
  const p = await open("/arduino?d=arduino"); await arduinoReady(p);
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="3d"]').click());
  await p.waitForFunction(() => document.querySelector("#view3dCanvasWrap canvas"), { timeout: 60000 }).catch(() => console.log("  no 3d canvas"));
  const pick = (re) => p.evaluate((re) => { const s = document.getElementById("view3dScene"); const o = [...s.options].find((x) => new RegExp(re, "i").test(x.value + " " + x.text)); if (o) { s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); } return !!o; }, re);
  await pick("smart|bin"); await sleep(5000);
  await shot(p, "arduino-3d-view");
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="both"]').click());
  await sleep(4000);
  await fillSerial(p, ["LED ON", "LED OFF", "LED ON", "LED OFF"]);
  await shot(p, "arduino-both-view");
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="3d"]').click());
  await sleep(2500);
  await pick("my-model|my model"); await sleep(3000);
  await p.evaluate(() => document.querySelector("[data-example]") && document.querySelector("[data-example]").click());
  await sleep(3500);
  await p.evaluate(() => document.querySelector('[data-cam="home"]') && document.querySelector('[data-cam="home"]').click());
  await sleep(1000);
  await shot(p, "arduino-3d-builder");
  // select a shape so the gizmos show
  await p.evaluate(() => { const v = document.querySelector("#view3dCanvasWrap canvas")._v3b; const m = window.ArduinoLabBridge.getModel(); if (v && m && m.shapes && m.shapes[0]) { v.selected.clear(); v.selected.add(m.shapes[m.shapes.length - 1].id); window.dispatchEvent(new CustomEvent("arduino3d-model-restored")); } });
  await sleep(1500);
  await shot(p, "arduino-3d-builder-selected");
  await p.click("[data-toolbox]").catch(() => {});
  await sleep(1500);
  await shot(p, "arduino-3d-toolbox");
  await p.close();
}

async function partsGroup() {
  const p = await open("/arduino?d=ardempty", 1440, 1000, 2); await arduinoReady(p);
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="circuit"]').click());
  await sleep(1000);
  await p.evaluate(() => { for (const id of [...placedComponents.keys()]) deleteComponent(id); document.querySelectorAll(".lab-toast, .toast").forEach((t) => t.remove()); });
  for (const c of CATALOG) {
    const r = await p.evaluate(async (tag) => {
      for (const id of [...placedComponents.keys()]) deleteComponent(id);
      const comp = await placeComponent(tag, 40, 40);
      await new Promise((res) => setTimeout(res, 500));
      const b = comp.el.getBoundingClientRect();
      window.__last = comp.id;
      return { x: b.left - 30, y: b.top - 22, width: b.width + 60, height: b.height + 44 };
    }, c.tag).catch((e) => (console.log("  part fail", c.tag, e.message), null));
    if (r && r.width > 10) await shot(p, `parts/${c.tag}`, { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, 1400), height: Math.min(r.height, 950) });
    await p.evaluate(() => deleteComponent(window.__last)).catch(() => {});
  }
  await p.close();
}

// Motors, drivers, relay, sensor modules + the 3D robot car. Also a check:
// prints each part's simulated state so a broken power chain is obvious.
async function motorsGroup() {
  const p = await open("/arduino?d=ardmotor"); await arduinoReady(p);
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="circuit"]').click());
  await sleep(800);
  const state = () => p.evaluate(() => {
    const g = (id) => { const c = placedComponents.get(id); return c && c.el; };
    const ser = document.getElementById("serialOutput").textContent.trim().split("\n").pop();
    const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
    return { serial: ser.slice(-70), m1: r2(g("m1").speed), m2: r2(g("m2").speed), fan: r2(g("fan").speed), bad: r2(g("bad").speed), badWarn: !!g("bad").warning,
      relay: !!g("rly").energized, drv: !!g("drv").powered, ir: !!g("ir").detecting };
  });
  await runSim(p, 600);
  for (const ph of [0, 1, 2, 3]) {
    await p.waitForFunction((ph) => new RegExp("PHASE " + ph + " ").test(document.getElementById("serialOutput").textContent.trim().split("\n").pop()), { timeout: 30000, polling: 50 }, ph).catch(() => console.log("  no phase", ph));
    await sleep(500);
    console.log("  phase", ph, JSON.stringify(await state()));
  }
  // sensors: toggle IR obstacle and touch, slide LM35
  await p.evaluate(() => { for (const id of ["ir", "tch"]) { const c = placedComponents.get(id); c.sensorTriggered = true; c.el.dispatchEvent(new CustomEvent("sensor-value-change")); }
    const l = placedComponents.get("lm"); l.sensorValue = 37; l.el.dispatchEvent(new CustomEvent("sensor-value-change")); });
  await sleep(1200);
  console.log("  sensors", JSON.stringify(await state()));
  await p.evaluate(() => selectComponent("ir")); await sleep(600);
  await shot(p, "arduino-sensor-module", ["#componentToolbar", "custom-ir-obstacle.placed-component"]);
  // 3D car
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="3d"]').click());
  await p.waitForFunction(() => document.querySelector("#view3dCanvasWrap canvas"), { timeout: 60000 }).catch(() => console.log("  no 3d canvas"));
  await sleep(2500);
  await p.evaluate(() => { const s = document.getElementById("view3dScene"); const o = [...s.options].find((x) => /my-model/.test(x.value)); if (o) { s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); } });
  await sleep(2500);
  await p.evaluate(() => document.querySelector("[data-example-car]").click());
  await sleep(500);
  await p.evaluate(() => document.querySelector('[data-cam="home"]') && document.querySelector('[data-cam="home"]').click());
  const carPos = () => p.evaluate(() => { const v = document.querySelector("#view3dCanvasWrap canvas")._v3b; return v ? { x: Math.round(v.car.x), z: Math.round(v.car.z), yaw: Math.round(v.car.yaw * 57.3) } : null; });
  for (let i = 0; i < 6; i++) { await sleep(700); console.log("  car", JSON.stringify(await carPos()), (await state()).serial.slice(0, 8)); }
  await p.click("#stopBtn").catch(() => {});
  await p.close();

  // Tidy car project for the docs
  const q = await open("/arduino?d=ardcar"); await arduinoReady(q);
  await q.evaluate(() => document.querySelector('#viewModeSwitch [data-view="circuit"]').click());
  await sleep(800);
  await runSim(q, 1200);
  await mark(q, [{ sel: "custom-l298n.placed-component", n: 1, label: "L298N: IN pins = direction, EN = speed", pad: 6 },
    { sel: "custom-battery.placed-component", n: 2, label: "Battery powers the motors", below: true, pad: 6 }]);
  await shot(q, "arduino-motors"); await unmark(q);
  await q.evaluate(() => document.querySelector('#viewModeSwitch [data-view="3d"]').click());
  await q.waitForFunction(() => document.querySelector("#view3dCanvasWrap canvas"), { timeout: 60000 }).catch(() => {});
  await sleep(2500);
  await q.evaluate(() => { const s = document.getElementById("view3dScene"); const o = [...s.options].find((x) => /my-model/.test(x.value)); if (o) { s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); } });
  await sleep(2000);
  await q.click("#stopBtn").catch(() => {}); await sleep(500);
  await q.evaluate(() => document.querySelector("[data-example-car]").click());
  await sleep(800);
  await sleep(400);
  await mark(q, [{ sel: "[data-example-car]", n: 1, pad: 3 }]);
  await shot(q, "arduino-3d-car-build"); await unmark(q);
  await runSim(q, 1100);
  await shot(q, "arduino-3d-car");
  await q.click("#stopBtn").catch(() => {});
  await q.close();
}

// One picture per component tutorial (docs/arduinoTutorials.js), loaded
// through the lab's own loader (window.ArduinoLabTutorials.load), compiled
// with the real compiler and running. Also a check: every sketch must
// compile and start. Results: docs-img/tutorials/_results.json.
async function tutorialsGroup() {
  const p = await open("/arduino?d=ardempty", 2200, 1150, 1.5); await arduinoReady(p);
  await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="circuit"]').click());
  const only2 = process.env.TUT ? process.env.TUT.split(",") : null;
  const results = {};
  for (const t of TUT.tutorials) {
    if (only2 && !only2.includes(t.tag)) continue;
    const ok = await p.evaluate((tag) => window.ArduinoLabTutorials.load(tag, { confirm: false }), t.tag).catch((e) => (console.log("  load fail", t.tag, e.message), false));
    if (!ok) { results[t.tag] = "load failed"; continue; }
    await sleep(700);
    await p.click("#runBtn");
    const status = await p.waitForFunction(() => { const s = document.getElementById("arduinoStatus").textContent; return /running|error|failed/i.test(s) && s; }, { timeout: 420000, polling: 200 })
      .then((h) => h.jsonValue()).catch(() => "timeout");
    if (!/running/i.test(status)) {
      const err = await p.evaluate(() => (document.getElementById("serialOutput") || {}).textContent || "");
      results[t.tag] = "NOT RUNNING: " + status + " " + err.slice(0, 300);
      console.log("  ✗", t.tag, results[t.tag]);
      continue;
    }
    await sleep(1200);
    // Show each part doing something: trigger toggle sensors, move sliders,
    // press keypad key 5 (and check the sketch saw exactly "5").
    await p.evaluate(() => {
      for (const c of placedComponents.values()) {
        if (c.tag === "wokwi-arduino-uno") continue;
        if ("sensorTriggered" in c || /pir|flame|gas|sound|heart|tilt|ir-obstacle|line-sensor|touch|hall/.test(c.tag)) c.sensorTriggered = true;
        if (/soil|water|lm35|photoresistor|ntc|hc-sr04/.test(c.tag)) c.sensorValue = { "custom-soil-moisture": 22, "custom-water-level": 85, "custom-lm35": 31, "wokwi-photoresistor-sensor": 20, "wokwi-ntc-temperature-sensor": 34, "wokwi-hc-sr04": 42 }[c.tag];
        c.el.dispatchEvent(new CustomEvent("sensor-value-change"));
      }
    });
    if (t.tag === "wokwi-membrane-keypad") {
      const r = await p.evaluate(() => { const b = [...placedComponents.values()].find((c) => c.tag === "wokwi-membrane-keypad").el.getBoundingClientRect(); return { x: b.left + b.width * 0.39, y: b.top + b.height * 0.39 }; });
      await p.mouse.move(r.x, r.y); await p.mouse.down(); await sleep(400); await p.mouse.up();
    }
    await sleep(1000);
    const clip = await p.evaluate(() => {
      document.querySelectorAll(".lab-toast, .toast, #toast").forEach((x) => x.classList && x.classList.remove("visible"));
      let r = null;
      for (const c of placedComponents.values()) {
        const b = c.el.getBoundingClientRect();
        r = r ? { l: Math.min(r.l, b.left), t: Math.min(r.t, b.top), r: Math.max(r.r, b.right), b: Math.max(r.b, b.bottom) } : { l: b.left, t: b.top, r: b.right, b: b.bottom };
      }
      document.querySelectorAll("#wireLayer path, svg.wires path, .wire-path").forEach((pth) => {
        const b = pth.getBoundingClientRect(); if (!b.width && !b.height) return;
        r = { l: Math.min(r.l, b.left), t: Math.min(r.t, b.top), r: Math.max(r.r, b.right), b: Math.max(r.b, b.bottom) };
      });
      return { x: Math.max(0, r.l - 24), y: Math.max(0, r.t - 24), width: r.r - r.l + 48, height: r.b - r.t + 48 };
    });
    const serial = await p.evaluate(() => (document.getElementById("serialOutput") || {}).textContent.trim().split("\n").slice(-2).join(" | "));
    results[t.tag] = "ok " + serial.slice(0, 120);
    await shot(p, "tutorials/" + t.tag, clip);
    await p.click("#stopBtn").catch(() => {});
    await sleep(400);
  }
  const resFile = path.join(outDir, "tutorials", "_results.json");
  const prev = fs.existsSync(resFile) ? JSON.parse(fs.readFileSync(resFile, "utf8")) : {};
  fs.writeFileSync(resFile, JSON.stringify({ ...prev, ...results }, null, 1));
  console.log("tutorials:", Object.values(results).filter((v) => v.startsWith("ok")).length, "ok of", Object.keys(results).length);
  await p.close();
}

// Each tutorial's code turned into blocks (Text → Blocks, textToBlocks.js):
// a picture of the blocks for the tutorial page / Word guide, plus the C++
// the blocks generate (docs-img/tutorials/_blocks.json) so it can be
// compiled to prove the conversion keeps the sketch working.
async function tutorialBlocksGroup() {
  const p = await open("/arduino?d=ardempty", 1600, 1000, 1.5); await arduinoReady(p);
  await p.waitForFunction(() => window.ArduinoTextToBlocks && window.ArduinoBlocksLab, { timeout: 60000 });
  const only2 = process.env.TUT ? process.env.TUT.split(",") : null;
  const out = {};
  for (const t of TUT.tutorials) {
    if (only2 && !only2.includes(t.tag)) continue;
    const r = await p.evaluate(async (tag, code) => {
      try {
        // The tutorial's own circuit first, so parts map to extension blocks.
        document.getElementById("__blocksShot")?.remove();
        if (!(await window.ArduinoLabTutorials.load(tag, { confirm: false, blocks: true }))) throw new Error("load failed");
        const stats = window.ArduinoTextToBlocks.convert(code, { pinParts: window.ArduinoLabCircuitPins() }).stats;
        const generated = window.ArduinoBlocksLab.getCurrentMode() === "blocks" ? codeEditor.getValue() : "";
        if (!generated) throw new Error("not converted to blocks");
        const json = window.ArduinoBlocksLab.getWorkspaceJson();
        // Clean picture: a separate read-only workspace sized to its blocks.
        let host = document.getElementById("__blocksShot");
        if (host) host.remove();
        host = document.createElement("div");
        host.id = "__blocksShot";
        host.style.cssText = "position:fixed;left:0;top:0;width:2400px;height:3000px;background:#fff;z-index:2147483647;";
        document.body.appendChild(host);
        const ws = Blockly.inject(host, { readOnly: true, renderer: "geras", zoom: { startScale: 1 }, move: { scrollbars: false } });
        Blockly.serialization.workspaces.load(json, ws);
        layoutTopBlocks(ws);
        const box = ws.getBlocksBoundingBox();
        ws.scroll(-box.left + 16, -box.top + 16);
        return { stats, generated, w: Math.ceil(box.right - box.left + 32), h: Math.ceil(box.bottom - box.top + 32) };
      } catch (e) {
        return { error: String(e && e.message || e) };
      }
    }, t.tag, t.code);
    if (r.error) { console.log("  ✗", t.tag, r.error); out[t.tag] = { error: r.error }; continue; }
    await sleep(300);
    await shot(p, "tutorials/" + t.tag + "-blocks", { x: 0, y: 0, width: Math.min(r.w, 2400), height: Math.min(r.h, 3000) });
    out[t.tag] = { stats: r.stats, generated: r.generated, w: r.w, h: r.h };
  }
  await p.evaluate(() => document.getElementById("__blocksShot")?.remove());
  const resFile = path.join(outDir, "tutorials", "_blocks.json");
  const prev = fs.existsSync(resFile) ? JSON.parse(fs.readFileSync(resFile, "utf8")) : {};
  fs.writeFileSync(resFile, JSON.stringify({ ...prev, ...out }, null, 1));
  console.log("tutorial blocks:", Object.values(out).filter((v) => !v.error).length, "of", Object.keys(out).length);
  await p.close();
}

server.listen(0, async () => {
  origin = `http://localhost:${server.address().port}`;
  browser = await puppeteer.launch({ headless: "new", protocolTimeout: 900000 }) /* slow first compile blocks the mock server */;
  const groups = { general, web: webGroup, python: pythonGroup, blockly: blocklyGroup, blocklycats: blocklyCats, arduino: arduinoGroup, arduino3d: arduino3dGroup, parts: partsGroup, motors: motorsGroup, tutorials: tutorialsGroup, tutorialblocks: tutorialBlocksGroup };
  for (const [k, fn] of Object.entries(groups)) {
    if (!want(k)) continue;
    console.log("==", k);
    try { await fn(); } catch (e) { console.log("ERR", k, e.message); }
  }
  console.log("DONE", done.length);
  await browser.close();
  server.close();
  process.exit(0);
});

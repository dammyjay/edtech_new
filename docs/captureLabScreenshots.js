// Takes the screenshots used by the Lab Docs (/labs/docs) and the Word guide.
// Renders each real lab page (EJS views + public assets) against a small mock
// server with sample projects: no database, no real accounts.
// Usage: node docs/captureLabScreenshots.js [only]   e.g. "arduino" or "web,python"
// Output: public/labs/docs-img/*.jpg, then run node docs/buildLabsDocs.js
const path0 = require("path");
const root = path0.join(__dirname, "..");
const outDir = path0.join(root, "public", "labs", "docs-img");
const only = process.argv[2];
const path = require("path");
const fs = require("fs");
const http = require("http");
const ejs = require(path.join(root, "node_modules/ejs"));
const puppeteer = require(path.join(root, "node_modules/puppeteer"));
fs.mkdirSync(outDir, { recursive: true });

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
  lessonLab: null, labNewProjectCoinCost: 0, viewProject: null };
const C = (name, tag, attrs) => ({ name, asset_url: tag, previewTag: tag, previewAttrs: attrs || "" });
const CATS = [
  { name: "Boards", components: [C("Arduino Uno", "wokwi-arduino-uno"), C("Arduino Nano", "wokwi-arduino-nano")] },
  { name: "Outputs", components: [C("LED", "wokwi-led", ' color="red"'), C("RGB LED", "wokwi-rgb-led"), C("Buzzer", "wokwi-buzzer"), C("Servo", "wokwi-servo")] },
  { name: "Inputs", components: [C("Pushbutton", "wokwi-pushbutton"), C("Potentiometer", "wokwi-potentiometer"), C("Ultrasonic (HC-SR04)", "wokwi-hc-sr04")] },
  { name: "Basics", components: [C("Resistor", "wokwi-resistor"), { name: "Breadboard", asset_url: "custom-breadboard" }] },
];
const pages = {
  "/dash": () => render("labs/dashboard", { ...base, projectsByType: { web: { count: 3 }, arduino: { count: 2 }, python: { count: 1 } } }),
  "/web": () => render("labs/web/editor", base),
  "/python": () => render("labs/python/editor", base),
  "/blockly": () => render("labs/blockly/editor", { ...base, spriteCategories: [], backgroundCategories: [], defaultSpriteCostumes: [], defaultSpriteSounds: [], info: {} }),
  "/arduino": () => render("labs/arduino/editor", { ...base, componentCategories: CATS, uncategorizedComponents: [], streak: 0 }),
};

const WEB = { activePage: "index.html", pages: [{ name: "index.html", html:
`<header>
  <h1>🌱 Green School Club</h1>
  <nav><a href="#">Home</a> <a href="#">Events</a> <a href="#">Join</a></nav>
</header>
<main>
  <h2>Plant a tree this Friday!</h2>
  <p>Meet at the school garden at 2pm. Bring gloves.</p>
  <button id="joinBtn">I'm coming</button>
  <p id="count">0 students coming</p>
</main>` }],
  css: `body { font-family: Arial, sans-serif; margin: 0; background: #f3fbf4; }
header { background: #2e7d32; color: white; padding: 16px 24px; }
nav a { color: #c8e6c9; margin-right: 12px; }
main { padding: 24px; }
button { background: #43a047; color: white; border: 0; padding: 10px 18px; border-radius: 8px; }`,
  js: `let count = 0;
document.getElementById("joinBtn").addEventListener("click", () => {
  count++;
  document.getElementById("count").textContent = count + " students coming";
  console.log("New sign-up! Total:", count);
});` };
const PY = { code: `# Times-table quiz
name = input("What is your name? ")
print("Hello,", name + "!")

for n in range(1, 6):
    print(f"7 x {n} = {7 * n}")

total = sum(range(1, 11))
print("1 + 2 + ... + 10 =", total)
`, stdin: "Ada\n" };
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
const ARD = { code: BLINK, mode: "text", circuit: { components: [
  { id: "uno", tag: "wokwi-arduino-uno", x: 40, y: 60 },
  { id: "led1", tag: "wokwi-led", x: 470, y: 40, color: "red" },
  { id: "srv1", tag: "wokwi-servo", x: 460, y: 250 },
], wires: [
  { id: "w1", from: { componentId: "led1", pin: "A" }, to: { componentId: "uno", pin: "13" } },
  { id: "w2", from: { componentId: "led1", pin: "C" }, to: { componentId: "uno", pin: "GND.1" } },
  { id: "w3", from: { componentId: "srv1", pin: "PWM" }, to: { componentId: "uno", pin: "9" } },
  { id: "w4", from: { componentId: "srv1", pin: "V+" }, to: { componentId: "uno", pin: "5V" } },
  { id: "w5", from: { componentId: "srv1", pin: "GND" }, to: { componentId: "uno", pin: "GND.2" } },
], breadboardPlacements: [], model3d: null } };
const DATA = { web: WEB, python: PY, arduino: ARD, blockly: null };
const NAMES = { web: "Green Club Site", python: "Times Table Quiz", arduino: "Blink + Servo", blockly: "My First Game" };

const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o, code) => { res.statusCode = code || 200; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
  const body = (cb) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { cb(b ? JSON.parse(b) : {}); } catch (_) { cb({}); } }); };
  if (pages[url]) { res.setHeader("Content-Type", "text/html"); return res.end(pages[url]()); }
  if (url === "/labs/project/init") return body((b) => json({ success: true, project: { id: 7, project_name: NAMES[b.labType] || "Project", status: "draft", project_data: DATA[b.labType] } }));
  if (url === "/labs/project/list") return json({ success: true, projects: [] });
  if (/^\/labs\/project\//.test(url)) return json({ success: true });
  if (url === "/labs/arduino/models") return json({ success: true, models: [] });
  const p = path.join(root, "public", decodeURIComponent(url));
  if (url.length > 1 && fs.existsSync(p) && fs.statSync(p).isFile()) {
    res.setHeader("Content-Type", types[path.extname(p)] || "application/octet-stream");
    return fs.createReadStream(p).pipe(res);
  }
  json({}, 404);
}).listen(0, async () => {
  const origin = `http://localhost:${server.address().port}`;
  const browser = await puppeteer.launch({ headless: "new" });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const done = [];
  async function open(url, w, h) {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.log("  pageerror", url, e.message.slice(0, 120)));
    page.on("dialog", (d) => d.dismiss());
    await page.setViewport({ width: w || 1440, height: h || 860, deviceScaleFactor: 1 });
    await page.goto(origin + url, { waitUntil: "networkidle2", timeout: 120000 }).catch(() => {});
    return page;
  }
  async function shot(page, name, clip) {
    const file = path.join(outDir, name + ".jpg");
    await page.screenshot({ path: file, type: "jpeg", quality: 82, clip });
    done.push(name);
    console.log("saved", name);
  }
  const want = (k) => !only || only.split(",").includes(k);

  try {
    if (want("dash")) { const p = await open("/dash", 1440, 900); await sleep(800); await shot(p, "labs-dashboard"); await p.close(); }

    if (want("web")) {
      const p = await open("/web");
      await sleep(3500);
      await p.evaluate(() => { const f = document.getElementById("preview"); try { const b = f.contentDocument.getElementById("joinBtn"); b.click(); b.click(); b.click(); } catch (_) {} });
      await sleep(800);
      await shot(p, "web-lab");
      await p.close();
    }

    if (want("python")) {
      const p = await open("/python");
      await p.waitForFunction(() => !document.getElementById("runBtn").disabled, { timeout: 90000 }).catch(() => console.log("  python not ready"));
      await p.click("#runBtn");
      await sleep(5000);
      await shot(p, "python-lab");
      await p.close();
    }

    if (want("blockly")) {
      const p = await open("/blockly");
      await sleep(4000);
      // A small starter script so the workspace isn't empty.
      await p.evaluate(() => {
        try {
          const ws = Blockly.getMainWorkspace();
          const xml = `<xml xmlns="https://developers.google.com/blockly/xml"><block type="${Blockly.Blocks.event_whenflagclicked ? "event_whenflagclicked" : "controls_repeat_ext"}" x="40" y="40"></block></xml>`;
          Blockly.Xml.domToWorkspace(Blockly.utils.xml.textToDom(xml), ws);
        } catch (e) { console.log(e.message); }
      });
      await sleep(600);
      await shot(p, "blockly-lab");
      await p.close();
    }

    if (want("arduino")) {
      const p = await open("/arduino", 1440, 860);
      await p.waitForFunction(() => typeof codeEditor !== "undefined" && codeEditor && window.ArduinoLabBridge, { timeout: 90000 }).catch(() => console.log("  arduino not ready"));
      await sleep(6000);
      const fillSerial = () => p.evaluate(() => { const o = document.getElementById("serialOutput"); if (!o) return; o.innerHTML = ""; for (let i = 0; i < 6; i++) o.insertAdjacentHTML("beforeend", "<div>" + (i % 2 ? "LED OFF" : "LED ON") + "</div>"); });
      await fillSerial();
      await shot(p, "arduino-lab");
      const c = await p.evaluate(() => { const r = document.getElementById("circuitCanvas").getBoundingClientRect(); return { x: r.x, y: r.y, width: Math.min(r.width, 900), height: Math.min(r.height, 560) }; });
      await shot(p, "arduino-circuit", c);

      await p.click("#fileMenuBtn"); await sleep(500);
      await shot(p, "arduino-file-menu");
      await p.keyboard.press("Escape"); await p.mouse.click(700, 20); await sleep(300);

      await p.click("#recordLabBtn"); await sleep(500);
      await shot(p, "arduino-recorder-menu");
      await p.mouse.click(700, 20); await sleep(300);

      await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="3d"]').click());
      await p.waitForFunction(() => document.querySelector("#view3dCanvasWrap canvas"), { timeout: 60000 }).catch(() => console.log("  no 3d canvas"));
      await p.evaluate(() => { const s = document.getElementById("view3dScene"); const o = [...s.options].find((x) => /smart|bin/i.test(x.value + x.text)); if (o) { s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); } });
      await sleep(5000);
      await shot(p, "arduino-3d-view");

      await p.evaluate(() => document.querySelector('#viewModeSwitch [data-view="both"]').click());
      await sleep(4000);
      await fillSerial();
      await shot(p, "arduino-both-view");
      await p.close();
    }
  } catch (e) { console.log("ERR", e.message); }
  console.log("DONE", done.length, done.join(","));
  await browser.close();
  server.close();
});

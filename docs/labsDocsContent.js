// Learning Labs user guide: the ONE source of truth for both
//   • the web docs page  →  GET /labs/docs   (views/labs/docs.ejs)
//   • the Word guide     →  node docs/buildLabsDocs.js  → docs/jkthub-labs-user-guide.docx
// Edit the text here, then re-run the builder; the web page picks changes up on restart.
//
// Block types inside a section's `blocks`:
//   { p: "text" }                       paragraph
//   { list: ["a", ["Term", "desc"]] }   bullet list (a pair renders as **Term** — desc)
//   { steps: ["do this", "then this"] } numbered steps
//   { table: { head: [...], rows: [[...]] } }
//   { tip: "text" } / { note: "text" } / { warn: "text" }   call-out boxes
//   { h: "text" }                       small sub-heading inside a section
// Only plain text: never HTML (the page escapes everything).

const fs = require("fs");
const path = require("path");
const CATALOG = require("../utils/arduinoComponentCatalog");

const CATEGORY_ORDER = ["Boards", "Prototyping", "Output", "Input", "Sensors", "Actuators", "Modules"];

// Arduino parts table straight from the admin allowlist, so the guide never
// promises a part the lab can't do.
function arduinoComponentTables() {
  return CATEGORY_ORDER.map((cat) => {
    const parts = CATALOG.filter((c) => c.category === cat);
    return [{ h: cat }, { gallery: parts.map((c) => ({
      img: partImage(c.tag),
      title: c.label,
      sub: c.simulated ? "Simulated" : "Visual only",
      text: c.note || defaultPartNote(c),
    })) }];
  }).flat();
}

// Pictures of each part (public/labs/docs-img/parts/<tag>.jpg, taken by
// docs/captureLabScreenshots.js). Falls back to the board picture if missing.
function partImage(tag) {
  const file = "parts/" + tag + ".jpg";
  return fs.existsSync(path.join(__dirname, "..", "public", "labs", "docs-img", file)) ? file : "parts/wokwi-arduino-uno.jpg";
}

function defaultPartNote(c) {
  const t = c.tag;
  if (t.includes("arduino-uno") || t.includes("arduino-nano")) return "The board your sketch runs on (ATmega328P). Every circuit needs exactly one. Pins are labelled like the real board (D0–D13, A0–A5, 5V, GND, SDA/SCL).";
  if (t === "custom-breadboard") return "Each 5-hole column is joined end to end, and the long red/blue rails are joined along their length, exactly like a real breadboard. Drop it first, then drag parts near it so their legs snap in.";
  if (t === "wokwi-resistor") return "Passive. Wire it in series with LEDs as you would in real life; the simulator does not model current, so it never burns out.";
  if (t === "wokwi-led") return "Lights when its anode (A) is HIGH and cathode (C) goes to GND. Pick its colour from the part's toolbar.";
  if (t === "wokwi-rgb-led") return "Three LEDs in one (R, G, B + common). Use analogWrite on PWM pins (3, 5, 6, 9, 10, 11) to mix colours.";
  if (t === "wokwi-buzzer") return "Beeps with tone()/noTone() or digitalWrite. Sound plays through your speakers.";
  if (t === "wokwi-servo") return "Turns to the angle you write with the Servo library (0–180°). Signal → a PWM pin, V+ → 5V, GND → GND.";
  if (t.includes("bar-graph")) return "Ten LEDs in a row; each segment is its own LED with its own pins.";
  if (t.includes("7segment")) return "Seven segments + dot, each driven by its own pin (common-cathode).";
  if (t.includes("neopixel") || t.includes("led-ring")) return "Addressable RGB LEDs driven by the Adafruit_NeoPixel library on one data pin.";
  if (t.includes("pushbutton")) return "Click and hold it on the canvas while the sketch runs. Use INPUT_PULLUP and read LOW when pressed.";
  if (t.includes("slide-switch")) return "Click to flip it while running.";
  if (t.includes("potentiometer")) return "Drag the knob/slider while running; analogRead gives 0–1023.";
  if (t.includes("dip-switch")) return "Eight small switches; click each one while running.";
  if (t.includes("joystick")) return "Drag the stick while running: VRX/VRY give analog values, SW is the push button.";
  if (t.includes("ky-040")) return "Turn it with the arrows on the part; CLK/DT give real quadrature pulses, SW is the push.";
  if (t.includes("keypad")) return "Click the keys while running; works with the Keypad library.";
  if (t.includes("photoresistor")) return "Select it and drag the light slider on its toolbar; read the AO pin with analogRead (or DO digitally).";
  if (t.includes("ntc")) return "Select it and drag the temperature slider; read OUT with analogRead and convert with the usual NTC formula.";
  if (t.includes("hc-sr04")) return "Select it and drag the distance slider (or use the 3D View's Wave button). TRIG/ECHO work with pulseIn().";
  if (t.includes("stepper")) return "Turns step by step as your sketch pulses its coils (Stepper / AccelStepper libraries).";
  return "";
}

// Blockly categories: [name, what it does, example blocks]. The pictures are
// each category's block palette (docs-img/blocks/<name>.jpg).
const BLOCKLY_CATEGORIES = [
                  ["Motion", "Move and turn sprites", "move steps, turn, point in direction, go to x/y, glide to, change x/y, set x/y, if on edge bounce, rotation style, speed"],
                  ["Looks", "Speech, costumes, size, effects, backgrounds", "say / think (for seconds), switch costume, next costume, show / hide, set / change size, graphic effects, go to layer, next / previous / random background"],
                  ["Events", "Start scripts", "when Run clicked, when key pressed, when sprite clicked, broadcast (and wait), when I receive, when backdrop switches, when timer >"],
                  ["Control", "Timing and flow", "wait seconds, forever, repeat, if / if-else, repeat until, wait until, stop all"],
                  ["Logic", "True/false decisions", "compare, and / or, not, true / false, ternary"],
                  ["Loops", "Classic loops", "repeat, while / until, count with, for each, break / continue"],
                  ["Math", "Numbers", "arithmetic, random number, round, modulo, trig, constrain"],
                  ["Text", "Words", "join, length, find, letter of, substring, upper/lower case, trim, prompt"],
                  ["Lists", "Collections", "create list, length, get / set item, find, sort"],
                  ["Sensing", "React to the world", "touching edge / sprite / mouse / colour, mouse x/y, mouse down, key pressed, distance to, ask and wait + answer, timer, date/time, username, drag mode"],
                  ["Variables", "Remember values", "create a variable, set / change it, show a variable monitor"],
                  ["Functions", "Your own blocks", "define a function once and call it many times"],
                  ["Console", "Debug output", "print a message to the console"],
                  ["Pen", "Draw on the stage", "pen down / up, clear, stamp, pen colour and size"],
                  ["Text to Speech", "Make sprites talk out loud", "speak, set voice, set language"],
                  ["Sound", "Play sounds", "start sound, play until done, stop all, volume, sound effects"],
                  ["Music", "Compose", "play drum, rest, play note, instrument, tempo"],
                  ["Video Sensing", "Use your webcam", "turn video on/off, transparency, motion amount, when video motion >"],
                  ["Translate", "Other languages", "translate text, the viewer's language"],
];
const blocklyGallery = () => ({ wide: true, gallery: BLOCKLY_CATEGORIES.map(([name, what]) => ({ img: "blocks/" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".jpg", title: name, text: what })) });

module.exports = {
  title: "JKT Hub Learning Labs — User Guide",
  subtitle: "Everything you can do in each lab: the tools, the parts, and step-by-step how-tos.",
  updated: "December 2026",

  // The general chapter every lab shares.
  overview: {
    id: "getting-started",
    icon: "🧪",
    name: "Getting Started",
    summary: "How the Learning Labs work: projects, saving, submitting, the gallery, coins and XP.",
    sections: [
      {
        id: "what-are-labs",
        title: "What the Learning Labs are",
        blocks: [
          { img: "labs-dashboard.jpg", caption: "The Labs page: pick a lab card to start. Your level, streak and coins are at the top, with links to the Project Gallery and these Lab Docs." },
          { p: "The Learning Labs are hands-on coding studios that run in your web browser. Nothing to install: open a lab, build something, and see it run instantly. Open them from the Labs page (the 🧪 Learning Labs link)." },
          {
            table: {
              head: ["Lab", "What you build", "Status"],
              rows: [
                ["🌐 Web Development Lab", "Websites with HTML, CSS and JavaScript, with a live preview", "Available"],
                ["🧩 Blockly Lab", "Animations, stories and games with drag-and-drop blocks, sprites and sounds", "Available"],
                ["🐍 Python Lab", "Real Python programs that run in your browser", "Available"],
                ["🔌 Arduino Lab", "Electronic circuits with a real Arduino simulator, a 3D designer, and upload to a real board", "Available"],
                ["📱 App Inventor Lab", "Mobile apps", "Coming soon"],
                ["🤖 AI Lab", "Experiments with artificial intelligence", "Coming soon"],
              ],
            },
          },
          { p: "The top of the Labs page shows your Level, your daily Streak and your Coins. Each lab card says ✨ Start Building, or 🚀 Continue with how many projects you already have in that lab." },
        ],
      },
      {
        id: "projects",
        title: "Projects: create, switch, rename, delete",
        blocks: [
            { img: "gs-projects.jpg", caption: "1 New Project, 2 My Projects (the menu lists your projects; Manage all projects opens the full page), 3 the project name: type to rename." },
          { p: "Everything you build lives in a project. Each lab keeps its own list of projects." },
          {
            list: [
              ["Your first project", "The first time you open a lab, a project is created for you automatically, for free."],
              ["New Project", "Starts another, separate project. It costs coins (50 by default; the school admin can change the price). Your current project is saved first."],
              ["My Projects", "Switch between your projects from the menu in the editor's top bar, or open the full My Projects page from it."],
              ["Rename", "Type a new name in the project-name box at the top of the editor; it saves by itself. You can also rename from the My Projects page."],
              ["Delete", "On the My Projects page, use 🗑️ Delete on a project card. This cannot be undone."],
            ],
          },
          { tip: "Lesson tasks (a lab opened from a lesson) always use their own project linked to that lesson, so you never mix your free projects with homework." },
        ],
      },
      {
        id: "saving",
        title: "Saving and working offline",
        blocks: [
          { list: [
            ["Autosave", "Your work is saved automatically a moment after you stop typing or editing. The status in the top bar shows Saving… / Saved."],
            ["Save button", "Saves right now. Use it before closing the tab if you want to be sure."],
            ["Offline", "If your internet drops, changes are kept in your browser and sent to the server as soon as you are back online."],
            ["Reset", "Puts the editor back to the starting code for that lab. It asks first."],
          ] },
          { warn: "Clearing your browser data while offline can lose changes that were not sent yet. Reconnect and let it say Saved first." },
        ],
      },
      {
        id: "submit",
        title: "Submitting your work",
        blocks: [
            { img: "gs-submit.jpg", caption: "Submit Project is at the top right of every lab." },
          { p: "Press Submit when your project is finished." },
          { list: [
            ["Rewards", "The first time you submit a project you earn 15 XP and 10 coins."],
            ["Lesson tasks", "If the lab came from a lesson, your submission is checked by AI against the task and you get feedback. You can submit up to 3 times per task, so read the feedback before trying again."],
            ["Teacher view", "Your teacher or instructor can open and review submitted projects."],
          ] },
        ],
      },
      {
        id: "gallery",
        title: "The Project Gallery: publish, like, remix",
        blocks: [
          { p: "The Gallery (🖼️ Browse the Project Gallery on the Labs page) shows projects other students chose to share." },
          { list: [
            ["Publish to Gallery", "Appears in the editor after you have submitted a project (not for lesson tasks). Publishing shares a read-only copy that anyone signed in can view."],
            ["Browse", "Filter by lab (Web, Blockly, Arduino, Python), sort by 🆕 Newest or 🔥 Popular, and search by name. Use Load more for older projects."],
            ["Open a project", "Shows a live preview (web projects can open a full Desktop/Tablet/Mobile preview), its likes, star rating and reviews."],
            ["Like ❤️", "Like projects you enjoy (not your own)."],
            ["Remix 🍴", "Makes your own editable copy of someone's project. It costs the same coins as a New Project, and the original creator receives a coin reward."],
            ["Report", "Flag a project that is inappropriate so an admin can check it."],
          ] },
        ],
      },
      {
        id: "peer-review",
        title: "Peer review",
        blocks: [
          { p: "Classmates in the same class can review each other's submitted projects: give 1 to 5 stars and an optional comment. The owner gets a notification." },
          { note: "Be kind and specific. Rude words are blocked automatically, and you can review each project once." },
        ],
      },
      {
        id: "ai-tutor",
        title: "AI Lab Tutor",
        blocks: [
            { img: "gs-ai-tutor.jpg", caption: "The AI Lab Tutor: type (or speak) your question at the bottom; it can see your code." },
          { p: "In the Web, Blockly and Python labs, the 🤖 button opens the AI Lab Tutor. It can see your current code, so you can ask things like \"why doesn't my button work?\"." },
          { list: [
            ["Ask", "Type in Ask about your code… and press send."],
            ["Talk 🎤", "Press the microphone to speak your question instead of typing (Chrome or Edge)."],
            ["Listen 🔊", "Have the answer read aloud, and pick the voice you like."],
            ["Cost", "You get some free questions every day. After that, each extra question costs a few coins; the tutor tells you before it charges."],
          ] },
          { tip: "The tutor explains and hints. It is there to help you learn, so try its hint before asking for the whole answer." },
        ],
      },
      {
        id: "coins-xp",
        title: "Coins, XP, levels and streaks",
        blocks: [
            { img: "gs-coins.jpg", caption: "Your level, streak and coins show at the top of every lab." },
          { list: [
            ["XP", "Earned by learning and by submitting projects; XP raises your Level."],
            ["Coins 💰", "Earned from submissions and other activities; spent on new projects, remixes and extra tutor questions. Your balance shows at the top of every lab."],
            ["Streak 🔥", "Counts the days in a row you have been active. Miss a day and it starts again."],
          ] },
        ],
      },
      {
        id: "shortcuts-general",
        title: "Tips for every lab",
        blocks: [
          { list: [
            "Use Full Screen to give yourself more room; press it again (or Esc) to come back.",
            "Undo / redo inside code editors: Ctrl+Z and Ctrl+Y (Cmd on Mac).",
            "Chrome or Edge on a laptop or desktop gives the best experience. Phones work for viewing, but building is much easier with a mouse.",
            "If something looks stuck, press Save, then reload the page: your saved work comes back.",
          ] },
        ],
      },
    ],
  },

  labs: [
    // ------------------------------------------------------------------ WEB
    {
      id: "web",
      icon: "🌐",
      name: "Web Development Lab",
      open: "/labs/web",
      summary: "Build real websites with HTML, CSS and JavaScript and see them live as you type.",
      sections: [
        {
          id: "web-layout",
          title: "The screen",
          blocks: [
          { img: "web-lab.jpg", caption: "Web Lab: the HTML, CSS and JS editors on the left, the Live Preview of your page on the right, and the Console underneath it." },
            { list: [
              ["Toolbar", "Back to Labs, your coins, project name, New Project / My Projects, then Run, Save, Reset, the 📋 Load a template… menu and Fullscreen."],
              ["Stats row", "Your Level, Streak and Coins, plus Submit Project (and Publish to Gallery after submitting)."],
              ["Code editors", "Three editors: HTML (the page content), CSS (the styling) and JS (the behaviour). Use the HTML / CSS / JS rail on the side to show or hide each one, so you can focus on one language at a time."],
              ["Live Preview", "Your web page, running. The desktop, tablet and mobile icons switch its width so you can check your design on every screen; New Tab opens it in its own tab."],
              ["Console", "Shows console.log messages and JavaScript errors from your page. Clear empties it."],
            ] },
          ],
        },
        {
          id: "web-start",
          title: "Build your first page",
          blocks: [
            { steps: [
              { s: "Open the Web Development Lab from the Labs page.", img: "web-step1.jpg" },
              { s: "Pick one from 📋 Load a template… to start from, or keep the blank starter.", img: "web-step2.jpg" },
              { s: "Write your content in the HTML editor, for example <h1>Hello!</h1>.", img: "web-step3.jpg" },
              { s: "Style it in the CSS editor, for example h1 { color: teal; }.", img: "web-step4.jpg" },
              { s: "Add behaviour in the JavaScript editor, for example a button click handler.", img: "web-step5.jpg" },
              { s: "Press Run (the preview also updates as you work) and check the Console for errors.", img: "web-step6.jpg" },
              { s: "Press Submit Project when you are happy, then Publish to Gallery to share it.", img: "web-step7.jpg" },] },
          ],
        },
        {
          id: "web-templates",
          title: "Templates",
          blocks: [
            { p: "Templates fill the editors with a ready-made project you can learn from and change:" },
            { img: "web-templates-menu.jpg", caption: "Open 📋 Load a template… and pick one." },
            { list: [
              ["Basic HTML", "A minimal page skeleton."],
              ["Portfolio Website", "A personal page with sections for about, projects and contact."],
              ["Landing Page", "A product-style page with a hero, features and a call to action."],
              ["Calculator", "A working calculator: a good example of HTML + CSS + JavaScript together."],
            ] },
            { img: "web-templates.jpg", caption: "A template loaded into the editors, with its live preview." },
            { warn: "Loading a template replaces what is in the editors. Start a New Project first if you want to keep your current work." },
          ],
        },
        {
          id: "web-pages",
          title: "Multiple pages",
          blocks: [
            { img: "web-pages.jpg", caption: "Page tabs: index.html and about.html. Click a tab to edit that page; + adds a new page." },
            { p: "Websites usually have more than one page. Press the + after the page tabs to add another HTML page (for example about.html), then switch between pages with their tabs." },
            { list: [
              "Each page has its own HTML.",
              "CSS and JavaScript are shared by every page, so one stylesheet styles the whole site.",
              "Link pages together with normal links, for example <a href=\"about.html\">About</a>; links work inside the preview.",
            ] },
          ],
        },
        {
          id: "web-preview",
          title: "Preview, devices and full preview",
          blocks: [
            { img: "web-preview.jpg", caption: "Mobile width selected: check that your page still looks good on a phone." },
            { list: [
              ["Device widths", "The desktop (full width), tablet (768 px) and mobile (375 px) icons resize the preview so you can build responsive designs."],
              ["New Tab", "Opens the live preview in its own browser tab, at full size; it keeps updating as you type."],
              ["Fullscreen", "Expands the whole lab to fill your screen; Exit returns."],
            ] },
            { tip: "Responsive tip: start with Mobile width, then add CSS @media rules for bigger screens." },
          ],
        },
        {
          id: "web-console",
          title: "Debugging with the Console",
          blocks: [
            { img: "web-console.jpg", caption: "console.log messages in white; an error in red, with the line number." },
            { list: [
              "console.log(\"value\", x) prints values while your page runs.",
              "Red messages are errors: they tell you the problem and often the line.",
              "Clear empties the console so you only see new messages.",
              "Stuck? Ask the 🤖 AI Lab Tutor: it can read your HTML, CSS and JavaScript.",
            ] },
          ],
        },
      ],
    },

    // -------------------------------------------------------------- BLOCKLY
    {
      id: "blockly",
      icon: "🧩",
      name: "Blockly Lab",
      open: "/labs/blockly",
      summary: "Drag-and-drop block coding: make sprites move, talk, draw, play music and react to you.",
      sections: [
        {
          id: "blockly-layout",
          title: "The screen",
          blocks: [
          { img: "blockly-lab.jpg", caption: "Blockly Lab: block categories on the left, your scripts in the middle workspace, the stage with your sprite on the right, and the sprite settings (costumes, sounds) below it." },
            { list: [
              ["Toolbar", "Run / Stop, Submit (and Publish to Gallery), Save / Reset, Screenshot, Record / Stop Recording, Full Screen. A status shows Ready or Running."],
              ["Block palette and workspace", "Pick a category on the left, then drag blocks into the workspace and snap them together."],
              ["Console", "Under the workspace; shows text from the Console blocks and errors."],
              ["Stage", "Where your sprites perform. The X and Y of the mouse are shown as you move over it."],
              ["Sprite panel", "The selected sprite's name, X, Y, size (width/height), direction and Show checkbox, plus 🎭 Costumes and 🔊 Sounds. Below that: your sprite list and + Add Sprite."],
              ["Background panel", "+ Add Background and your list of backgrounds."],
            ] },
          ],
        },
        {
          id: "blockly-start",
          title: "Make your first program",
          blocks: [
            { steps: [
              { s: "Open Events and drag when Run clicked into the workspace.", img: "blockly-step1.jpg" },
              { s: "Open Motion and snap move 10 steps under it.", img: "blockly-step2.jpg" },
              { s: "Open Control and wrap it in forever, then add if on edge, bounce from Motion.", img: "blockly-step3.jpg" },
              { s: "Open Looks and add say Hello! for 2 seconds at the top.", img: "blockly-step4.jpg" },
              { s: "Press Run. Press Stop to end it.", img: "blockly-step5.jpg" },] },
            { tip: "Blocks only run when they are connected under an event block (the rounded \"hat\" blocks in Events)." },
          ],
        },
        {
          id: "blockly-sprites",
          title: "Sprites, costumes, sounds and backgrounds",
          blocks: [
            { img: "blockly-sprite-panel.jpg", caption: "1 + Add Sprite, 2 Costumes, 3 Sounds, 4 + Add Background, 5 the selected sprite's properties." },
            { list: [
              ["+ Add Sprite", "Opens Choose Sprite: search, or filter by category, and click a sprite to add it (sprites come with their own costumes and sounds)."],
              ["Select a sprite", "Click it in the sprite list; the blocks you see and the properties panel belong to that sprite."],
              ["Properties", "Type a new name, X/Y position, width/height, direction, or untick Show to hide it."],
              ["🎭 Costumes", "Opens the costume list for this sprite: search, pick one, or + Add Costume to upload your own picture. Use switch costume to / next costume blocks to animate."],
              ["🔊 Sounds", "Opens the sound list: search, preview, or + Add Sound to upload an audio file. Play them with the Sound blocks."],
              ["+ Add Background", "Opens Choose Background: search or filter, click to add. Switch backgrounds with the Looks blocks."],
            ] },
            { img: "blockly-add-sprite.jpg", caption: "Choose Sprite: search or pick a category, then click a sprite to add it." },
            { img: "blockly-costumes.jpg", caption: "The Costumes list for the selected sprite; + Add Costume uploads your own picture." },
            { img: "blockly-add-background.jpg", caption: "Choose Background: click one to add it to the stage." },
          ],
        },
        {
          id: "blockly-blocks",
          title: "Block categories",
          blocks: [
            {
              table: {
                head: ["Category", "What it does", "Example blocks"],
                rows: [
                  ...BLOCKLY_CATEGORIES,
                ],
              },
            },
            { p: "What the blocks in each category look like (open a category in the lab to drag them out):" },
            blocklyGallery(),
          ],
        },
        {
          id: "blockly-ask",
          title: "Asking the player a question",
          blocks: [
            { img: "blockly-ask.jpg", caption: "ask … and wait shows the question box on the stage; the reply goes into answer." },
            { p: "ask … and wait (Sensing) shows a box on the stage with your question. The player types and presses OK; the reply is in the answer block." },
            { p: "Example: ask \"What's your name?\" and wait → say join \"Hello \" answer." },
          ],
        },
        {
          id: "blockly-media",
          title: "Screenshots and recordings",
          blocks: [
            { img: "blockly-media.jpg", caption: "Screenshot and Record are in the Blockly toolbar." },
            { list: [
              ["Screenshot", "Saves a picture of the stage."],
              ["Record", "Records the stage as a video (a 🔴 REC timer shows). Press Stop Recording to download it — great for sharing your game."],
            ] },
            { note: "Video Sensing and some Text to Speech voices need your browser's permission (camera / sound). Allow it when asked." },
          ],
        },
      ],
    },

    // --------------------------------------------------------------- PYTHON
    {
      id: "python",
      icon: "🐍",
      name: "Python Lab",
      open: "/labs/python",
      summary: "Write real Python 3 and run it instantly in your browser: no installation.",
      sections: [
        {
          id: "python-layout",
          title: "The screen",
          blocks: [
          { img: "python-lab.jpg", caption: "Python Lab: write code on the left, type answers for input() in the Input box, press Run, and see the results in Output." },
            { list: [
              ["Code editor", "Write your Python program here (with colours and line numbers)."],
              ["Input box", "If your program uses input(), type the answers here before you press Run, one value per line, in the order your program asks."],
              ["Output", "Everything your program prints, and any error messages. Clear empties it."],
              ["Buttons", "Run, Submit, Save, Reset and Full Screen."],
            ] },
          ],
        },
        {
          id: "python-start",
          title: "Run your first program",
          blocks: [
            { steps: [
              { s: "Type: name = input(\"Your name? \")  and on the next line  print(\"Hello\", name).", img: "python-step1.jpg" },
              { s: "Type a name on the first line of the Input box.", img: "python-step2.jpg" },
              { s: "Press Run and read the Output.", img: "python-step3.jpg" },] },
            { tip: "The first run of a session takes a few seconds while Python loads in your browser. After that it is fast." },
          ],
        },
        {
          id: "python-input",
          title: "Using input()",
          blocks: [
            { img: "python-input.jpg", caption: "Two input() calls, so two lines in the Input box: 5 and 7." },
            { p: "Programs here can't pause and wait for you while they run, so give the answers up front: each line of the Input box is used by the next input() call." },
            { p: "Example: a program that asks for two numbers needs two lines in the Input box, such as 5 and 7." },
            { warn: "If there are fewer lines than input() calls, the program stops with an error. Add another line and run again." },
          ],
        },
        {
          id: "python-packages",
          title: "Libraries you can import",
          blocks: [
            { img: "python-packages.jpg", caption: "math and random from the standard library, plus numpy and pandas, loaded automatically on the first run." },
            { p: "The Python standard library works(math, random, datetime, json, and more). Popular data and science packages that have browser builds (for example numpy and pandas) are loaded automatically when your code imports them; the first time takes longer." },
            { note: "Things that need a real computer don't work in the browser: opening windows (turtle, tkinter), reading files from your computer, or network access." },
          ],
        },
        {
          id: "python-limits",
          title: "Time limit and errors",
          blocks: [
            { img: "python-error.jpg", caption: "A NameError: Python names the problem and the line (here a typo, bonsu instead of bonus)." },
            { list: [
              ["15-second limit", "A program that runs longer than 15 seconds is stopped. This protects you from infinite loops. Check your while loops if you hit it."],
              ["Reading errors", "Python errors end with the type and line, for example NameError on line 3. Fix that line and run again."],
              ["Help", "Ask the 🤖 AI Lab Tutor about an error; it can see your code."],
            ] },
          ],
        },
      ],
    },

    // -------------------------------------------------------------- ARDUINO
    {
      id: "arduino",
      icon: "🔌",
      name: "Arduino Lab",
      open: "/labs/arduino",
      summary: "Design a circuit, program it with blocks or C++, simulate it, see it in 3D, and upload it to a real Arduino.",
      sections: [
        {
          id: "arduino-layout",
          title: "The screen",
          blocks: [
          { img: "arduino-lab.jpg", caption: "Arduino Lab: the components list on the left, your circuit in the middle, the code editor (Blocks or Text) on the right and the Serial Monitor under it. Run, Stop, Record, 3D and the Circuit / 3D / Both switch are in the top bar." },
            { list: [
              ["Top bar (left)", "Back, Arduino Lab title, coins, project name, the 📁 File menu, and Undo / Redo for your design."],
              ["Top bar (right)", "Save status, simulator status (Idle / Running), ▶ Run and ■ Stop, the 3D View button, the Circuit / 3D / Both switch, 🔌 Connect board, ⚡ Upload, ✓ Submit and Publish to Gallery."],
              ["Components panel", "Every part you can use, grouped by category, with a search box."],
              ["Circuit canvas", "Where you place and wire parts. Pan / zoom pad and wire-style buttons are in the corner."],
              ["Code panel", "🧩 Blocks or { } Text (C++) mode, + Add Extension, and the Serial Monitor (9600 baud) underneath."],
            ] },
          ],
        },
        {
          id: "arduino-start",
          title: "Quick start: blink an LED",
          blocks: [
            { steps: [
              { s: "Drag an Arduino Uno onto the canvas.", img: "arduino-step1.jpg" },
              { s: "Drag an LED next to it.", img: "arduino-step2.jpg" },
              { s: "Drag from the LED's anode pin (A, the bent leg) to pin 13; drag from its cathode (C) to GND. Hover a pin to see its name.", img: "arduino-step3.jpg" },
              { s: "In 🧩 Blocks mode, build: in setup → set pin 13 as OUTPUT; in loop → set pin 13 HIGH, wait 500 ms, set pin 13 LOW, wait 500 ms. (Or open 📁 File → Load an example… → Blink an LED.)", img: "arduino-step4.jpg" },
              { s: "Press ▶ Run. The sketch is compiled and the simulator starts: the LED blinks.", img: "arduino-step5.jpg" },
              { s: "Press ■ Stop when done.", img: "arduino-step6.jpg" },] },
          ],
        },
        {
          id: "arduino-circuit",
          title: "Building circuits",
          blocks: [
          { img: "arduino-circuit.jpg", caption: "A wired circuit: an LED on pin 13 and GND, and a servo on pin 9, 5V and GND. Wires go from pin to pin; the zoom and wire-style controls are at the bottom right." },
            { list: [
              ["Place", "Drag a part from the Components panel onto the canvas. Search the panel by name."],
              ["Wire", "Drag from one pin to another. Click a wire to select it, then recolour it (red, green, blue, yellow, black, white) or delete it."],
              ["Bend wires", "Double-click along a selected wire to add a bend point and drag it; double-click a bend point to remove it."],
              ["Wire style", "Corner buttons switch new wires between curved, straight and right-angle."],
              ["Breadboard", "Drop it first. Drag a part near it: nearby holes light up and the legs snap into a row. Rows are connected like a real breadboard. The magnet button turns snapping on or off."],
              ["Part toolbar", "Click a part for flip, rotate 90°, duplicate, bring to front, send to back and delete. LEDs also get colour swatches; sensors get a slider or a trigger toggle."],
              ["Select several", "Shift-click parts to select more than one."],
              ["View", "Ctrl/Cmd + scroll zooms, scroll pans, or use the pad: arrows, ⟲ reset view, − / + zoom."],
              ["Undo / Redo", "The arrow buttons in the top bar (or Ctrl+Z / Ctrl+Y) undo any design change."],
            ] },
            { img: "arduino-part-toolbar.jpg", caption: "Click a part to get its toolbar: flip, rotate, duplicate, layer, delete, and (for an LED) colours." },
          ],
        },
        {
          id: "arduino-sensors",
          title: "Testing sensors while it runs",
          blocks: [
            { img: "arduino-sensors.jpg", caption: "An ultrasonic sensor selected while the sketch runs: drag its Distance slider and watch the Serial Monitor." },
            { img: "arduino-sensor-trigger.jpg", caption: "A PIR motion sensor: click its toggle to switch between detected and idle." },
            { p: "Real sensors react to the world; in the simulator you play the world:" },
            { list: [
              ["Sliders", "Select a light sensor, temperature sensor or ultrasonic sensor: drag the slider on its toolbar to change the reading while the sketch runs."],
              ["Trigger toggles", "Select a PIR motion, flame, gas, sound, heart-rate or tilt sensor: click ◯ Idle — click to trigger to switch it between detected and idle."],
              ["Hands-on parts", "Buttons, switches, potentiometers, joysticks, keypads, rotary encoders and the rotary dialer are operated directly on the canvas with your mouse."],
              ["IR receiver", "Select it and press Send NEC Code to send a remote-control signal."],
              ["Sensor modules", "IR obstacle, line tracker, touch and hall (magnet) modules have a toggle; soil moisture, water level and LM35 temperature have a slider. Each module behaves like the real one — for example the IR obstacle and hall modules pull OUT LOW when they detect something."],
            ] },
            { img: "arduino-sensor-module.jpg", caption: "An IR obstacle sensor selected while the sketch runs: click its toggle to put an obstacle in front of it." },
          ],
        },
        {
          id: "arduino-motors",
          title: "Motors, motor drivers, relays and the sensor shield",
          blocks: [
            { img: "arduino-motors.jpg", caption: "A robot-car circuit running: the L298N driver (1) takes direction and speed from the Arduino, the battery (2) powers the two gear motors, and each motor shows its live RPM." },
            { p: "A DC gear motor needs far more current than an Arduino pin can give, so — exactly like real hardware — it must be powered through a motor driver or a relay. The simulator follows the real wiring: if the power chain is wrong, the motor doesn't turn." },
            { steps: [
              { s: "Place an Arduino Uno, an L298N Motor Driver, two DC Gear Motors and a 9V Battery." },
              { s: "Power: battery + → L298N +12V, battery − → L298N GND, and L298N GND → Arduino GND (the grounds must be joined)." },
              { s: "Motors: left motor M+ / M- → OUT1 / OUT2, right motor → OUT3 / OUT4." },
              { s: "Control: Arduino pins → IN1, IN2, IN3, IN4 (direction) and ~PWM pins → ENA, ENB (speed). Leave ENA/ENB unwired to run at full speed (like the jumper on a real board)." },
              { s: "Code: IN1 HIGH + IN2 LOW = forward, IN1 LOW + IN2 HIGH = backward, both the same = stop; analogWrite(ENA, 0-255) sets the speed. Press Run — the motors spin and show their RPM.", img: "arduino-motors.jpg" },
            ] },
            { list: [
              ["DC Gear Motor", "Speed and direction follow the voltage across M+ and M-. Wired straight to an Arduino pin it stays still and flashes an orange warning — use a driver or a relay."],
              ["L298N module", "Two motors (A and B). +12V is motor power, 5V is an output from its regulator, ENA/ENB take PWM for speed."],
              ["L293D chip", "Same idea in a 16-pin chip: pin 1 (EN1,2) and pin 9 (EN3,4) must be HIGH or PWM, VS (pin 8) is motor power, VSS (pin 16) is 5V, the four GND pins are joined inside."],
              ["Relay Module", "VCC → 5V, GND → GND, SIG → a pin. digitalWrite(pin, HIGH) clicks it on (red LED): COM connects to NO; off, COM connects to NC. Put the battery on COM and a motor on NO to switch the motor on and off."],
              ["Sensor Shield V5", "Joined to the Uno's pins automatically. Each pin has a G-V-S header (GND, 5V, signal), so a 3-wire sensor plugs into one header with no breadboard."],
            ] },
            { tip: "In Blocks mode, add the Motor Driver extension for ready-made “run motor A forward at speed …” blocks, and the Sensor Modules extension for IR, line, touch, hall, soil, water and LM35 blocks." },
          ],
        },
        {
          id: "arduino-code",
          title: "Coding: Blocks and Text",
          blocks: [
            { img: "arduino-blocks.jpg", caption: "Blocks mode: setup and loop blocks on the right, categories beside them, + Add Extension at the top." },
            { list: [
              ["🧩 Blocks mode", "Drag Arduino blocks (pins, timing, logic, Serial, variables…). The C++ code is generated for you."],
              ["setup and loop", "Drag them anywhere by their top bar. When setup grows, loop moves down by itself so they never overlap. A sketch has exactly one of each."],
              ["Functions", "Make your own: “to do something” becomes a void function, “to do something … return” a function that returns a number. Click ⚙ on it to add inputs, rename it, then use its call block (it appears in Functions) inside setup, loop or another function."],
              ["+ Add Extension", "Adds a component's own blocks to the palette, for example Servo, LCD, NeoPixel, Ultrasonic Sensor, Keypad, OLED and more (see the list below)."],
              ["{ } Text mode", "Write real Arduino C++ in a full code editor. Switching to Text keeps the code; switching back to Blocks rebuilds code from your blocks."],
              ["Text → Blocks", "Typed or edited code in Text? Press 🧩 Blocks and choose Convert to blocks: your sketch becomes blocks. Build the circuit first: the parts on each pin decide which extension block is used (a button on pin 2 gives “button is pressed”, an L298N gives “run motor”), and those extensions switch on by themselves. Anything with no matching block becomes a grey code block that keeps working."],
              ["Serial Monitor", "Shows Serial.print output at 9600 baud. Start with Serial.begin(9600) in setup()."],
              ["Compile errors", "If the code does not compile, the error is shown with the line; fix it and Run again."],
            ] },
            { img: "arduino-extensions.jpg", caption: "+ Add Extension: pick a component to add its own blocks to the palette." },
            { p: "Extensions available: LED, Push Button, Potentiometer, Buzzer, RGB LED, Servo Motor, Ultrasonic Sensor (HC-SR04), LCD 16x2 (parallel and I2C), LCD 20x4 (parallel and I2C), LED Bar Graph, 7-Segment Display, Relay Module, Slide Switch, Slide Potentiometer, DIP Switch, Analog Joystick, Tilt Switch, PIR Motion Sensor, Heart Rate, Flame, Gas, Sound (small/large) and Light sensors, Temperature Sensor (NTC), Rotary Encoder, Rotary Dialer, Stepper and Biaxial Stepper Motors, Motor Driver (L298N / L293D), Sensor Modules (IR, line, touch, hall, soil, water, LM35), NeoPixel LED / Matrix / Ring, Membrane Keypad, OLED (SSD1306), Load Cell (HX711), Real-Time Clock (DS1307), MPU6050, IR Receiver, MicroSD Card and TFT Display (ILI9341)." },
          ],
        },
        {
          id: "arduino-file",
          title: "The File menu: examples, import and export",
          blocks: [
          { img: "arduino-file-menu.jpg", caption: "The File menu (folder button): Project, Code and Circuit options, including Copy Image and Export Image for your circuit." },
            {
              table: {
                head: ["Section", "Item", "What it does"],
                rows: [
                  ["Project", "New Project / My Projects / Save", "Create, switch and save projects."],
                  ["Code", "Load an example…", "Blink an LED, Push Button controls an LED, Servo Sweep, RGB LED Color Cycle, Buzzer Beep Pattern, Slide Switch controls an LED, Potentiometer Reading (Serial), Light Sensor Reading (Serial). Examples load in Text mode."],
                  ["Code", "Export / Import Sketch (.ino)", "Download your code as an Arduino IDE file, or open one (opens in Text mode)."],
                  ["Code", "Export / Import Blocks", "Save or load your block program as a file."],
                  ["Circuit", "Export / Import Circuit", "Save or load the whole circuit (parts and wires) as a file."],
                  ["Circuit", "Copy Circuit / Copy Image", "Copy the circuit, or a picture of it, to the clipboard."],
                  ["Circuit", "Export Image", "Download a picture of the circuit as PNG, JPG, SVG or PDF — handy for reports."],
                ],
              },
            },
          ],
        },
        {
          id: "arduino-hardware",
          title: "Upload to a real Arduino",
          blocks: [
            { steps: [
              "Use Chrome or Edge on a computer (this uses Web Serial, which other browsers don't have).",
              "Plug your Arduino Uno into the computer with a USB cable.",
              { s: "Press 🔌 Connect board and pick the Arduino's port in the browser's list.", img: "arduino-hardware.jpg" },
              "Press ⚡ Upload. Your sketch is compiled and flashed to the board.",
            ] },
            { note: "Upload targets the Arduino Uno. Close the Arduino IDE's serial monitor first if it is open, since only one program can use the port." },
          ],
        },
        {
          id: "arduino-3d",
          title: "3D View: see your project move",
          blocks: [
          { img: "arduino-3d-view.jpg", caption: "3D View showing the Smart Bin. Choose the model at the top; the side panel links each moving part to a part in your circuit (Lid hinge → Servo 1, Status light → LED 1)." },
          { img: "arduino-both-view.jpg", caption: "Both view: your circuit and the 3D model side by side, so you can see the model react while the simulation runs." },
            { p: "Press the 3D View button, or use the Circuit / 3D / Both switch: Circuit shows only the circuit, 3D gives a full-width 3D page with the tools on the right, and Both shows them side by side." },
            { list: [
              ["3D Circuit", "The first scene: your own circuit in 3D exactly as you laid it out: the board, breadboard, every part and every wire (in its colour, with a plug at each end). Each part is made from its own drawing, so it looks just like it does on the canvas; LEDs, resistors, buttons, potentiometers, the buzzer, the ultrasonic sensor, the joystick and the board headers are real 3D models. Press ▶ Run and it works in 3D too: LEDs light, a pressed button goes down, knobs turn, LCDs, 7-segments and NeoPixels show what your sketch draws, motors and servos move. Move a part on the canvas and the 3D view follows."],
              ["Scenes", "Pick from the scene menu: Smart Bin (lid opens when the ultrasonic sensor sees a hand), Automatic Gate, 3D Circuit (your real layout), Workbench (your parts side by side), or My Model (build your own)."],
              ["Wave 👋", "Moves an object toward the sensor and back, to test detection."],
              ["Live", "While the sketch runs, linked 3D parts react: servos turn, LEDs glow, buzzers pulse, relays light."],
              ["Memory", "Each project remembers its own scene and 3D model; they are saved with the project."],
              ["📷 Screenshot", "Downloads a high-resolution PNG (about 2560 px wide) of the 3D view only (no page around it), with the JK Technology logo in the corner. Gizmos and selection outlines are left out so the picture is clean."],
              ["🎙 Voice", "Turn it on (it lights up blue) to record your voice with the next 3D video. Your browser asks once for the microphone. Remembered for next time."],
              ["📋 Copy", "Copies that picture to the clipboard — paste it straight into Google Docs, Slides, Word or a chat with Ctrl+V."],
              ["⏺ Record", "Records the 3D view as a sharp, high-bitrate video (rendered at about 2560 px wide while recording); the button shows ⏹ and a timer. Press ⏹ to stop and the video downloads (MP4 in Chrome/Edge, WebM in Firefox). On a slower computer the detail steps down automatically so the simulation keeps running smoothly. Press Esc to deselect first for a clean recording."],
            ] },
            { tip: "For a project demo: open the 3D view, press ⏺, press ▶ Run, let your sensors and servos do their thing, then press ⏹." },
            { h: "Recording the simulation and Serial Monitor" },
            { img: "arduino-recorder-menu.jpg", caption: "The 🎥 Record menu: tick what to film (Circuit, 3D view, Serial Monitor, or the whole lab), choose whether to start the simulation, record your voice and/or the lab sounds, then press Start recording." },
            { p: "The 🎥 button in the top bar (next to Stop) records the lab itself: the running circuit (or the 3D view, if that's what's showing) together with the Serial Monitor, as an MP4 video at your screen's normal resolution." },
            { steps: [
              { s: "Press 🎥 and tick what to film: Circuit, 3D view and/or Serial Monitor, in any combination (default: Circuit + Serial Monitor). Or tick Whole lab instead to film everything, code too.", img: "arduino-rec-step1.jpg" },
              "Leave “Start the simulation too” ticked to press ▶ Run for you. Tick “🎙 My voice” to talk over the video (your browser asks once for the microphone), and/or “🔊 Lab sounds” to record the buzzer (also tick “Share tab audio” in the share window).",
              "Press ⏺ Start recording. Your browser asks what to share: choose this tab and press Share.",
              "While recording, the lab switches its view for you (e.g. Circuit + 3D side by side), hides the palette and code, and shows the Serial Monitor with larger text. Afterwards your normal view comes back.",
              "Press 🎥 again (it shows a red timer), or “Stop sharing” in the browser bar. The video downloads and the layout comes back.",
            ] },
            { note: "Every recording (lab and 3D view), 3D screenshot and circuit image export carries the JK Technology logo in the top-right corner, on a see-through badge. Works in Chrome and Edge on a computer. The video is cropped to the lab area, so the browser tabs and the top bar aren't in it. Your choices are remembered for next time." },
          ],
        },
        {
          id: "arduino-3d-builder",
          title: "My Model: the 3D builder",
          blocks: [
            { img: "arduino-3d-builder.jpg", caption: "My Model with the smart-bin example loaded: shapes on the left, the builder tools on the right." },
            { p: "Choose My Model (build your own) to design your own 3D model and link it to your circuit." },
            { h: "Shapes and modes" },
            { list: [
              ["Add shapes", "Box, Cylinder, Sphere, Cone, Pyramid, Wedge and Ring."],
              ["✏️ Edit / ▶ Test", "Edit builds the model. Test lets you drag the objects your sensors detect, while the sketch runs."],
              ["Snap 1 cm", "Keeps moves and sizes on whole centimetres."],
              ["↶ Undo / ↷ Redo", "Undo anything (Ctrl+Z / Ctrl+Y)."],
            ] },
            { h: "Moving, sizing and turning" },
            { img: "arduino-3d-builder-selected.jpg", caption: "A selected shape with its gizmos (move arrows, scale boxes, rotate rings) and its exact Position / Size / Rotate numbers." },
            { list: [
              ["Gizmos", "Tick or untick each one: ✥ Move arrows (drag an arrow to move along that axis), ▣ Scale boxes (drag a box to stretch that side; the opposite side stays put; hold Shift to scale evenly), ⟳ Rotate rings (15° steps; hold Shift for 1°). Your choice is remembered."],
              ["Colours", "X is red, Y is green, Z is blue: on the gizmos and on the number boxes."],
              ["Numbers", "Type exact Position (cm), Size (cm) and Rotate (°) values for X, Y and Z."],
              ["Mouse", "Drag a shape to move it; right-drag or Shift+drag pans; wheel zooms; Shift+click selects several. Camera buttons: ⌂ reset view, ⤢ zoom to the selection."],
              ["Keyboard", "Click the 3D view first. Arrows move the selection (Shift = 10 cm; Ctrl+↑/↓ = up/down), Delete removes it, Ctrl+D duplicates, Ctrl+G groups, Ctrl+Shift+G ungroups, Esc deselects."],
              ["Duplicate", "Copy and place it ↑ Up, ↓ Down, ← Left, → Right, ↗ Back or ↙ Front, with a gap you choose."],
            ] },
            { h: "Holes and groups" },
            { list: [
              ["Solid / Hole", "Make any shape a Hole: once grouped, it cuts away what it overlaps (for example a cylinder hole through a box)."],
              ["⧉ Group", "Select several shapes and Group: solids weld into one shape and holes are cut out. Every part keeps its own colour."],
              ["Edit a part", "Double-click a part of a group (or pick it from the Parts chips) to change only that part's colour, size, position, solid/hole, Hinge and Linked to. ‹ Back to group returns; Remove part takes it out."],
              ["Linked parts in a group", "A part linked to the circuit (servo, stepper, LED, buzzer, relay, or the sensor itself) keeps its link when you group it and still moves or lights up on its own — for example a gate arm grouped with its post still swings with the servo. Linked parts show 🔗 in the Parts chips. “The object a sensor detects” only works on a shape of its own: inside a group that link is kept but waits until you ungroup."],
              ["Ungroup", "Turns a group back into separate shapes. Every part keeps its own link and hinge. (A link on the whole group can't be split between its parts, so you'll be asked to relink.)"],
              ["See-through", "Makes a shape transparent so you can see inside."],
            ] },
            { h: "Linking to your circuit" },
            { list: [
              ["Linked to", "Pick a circuit part: the shape rotates with a servo or stepper, spins with a DC motor, lights up with an LED, pulses with a buzzer, lights when a relay is energized, or becomes the sensor / the object a sensor detects."],
              ["Hinge", "Choose where a shape turns from: Centre, Back-bottom edge (lids, doors), Back, Front, Left, Right, Bottom or Top."],
              ["Example: bin", "Loads a ready smart-bin model to learn from (replaces the current model)."],
              ["Example: car", "Loads a robot car whose two wheels are linked to your first two DC motors (and, if you have an ultrasonic sensor, a sensor on the nose and a wall ahead of it)."],
            ] },
            { h: "Wheels and robot cars" },
            { img: "arduino-3d-car.jpg", caption: "The example car driving while the sketch runs: the wheels turn with the motors and the whole model rolls across the workplane." },
            { steps: [
              { s: "Build the motor circuit above (or open a project that has it).", img: "arduino-motors.jpg" },
              { s: "In 3D View → My Model, press Example: car — or build your own: a body box, plus a Cylinder for each wheel turned on its side (Rotate Z = 90).", img: "arduino-3d-car-build.jpg" },
              { s: "Select a wheel, set Linked to → your DC motor and choose “is a wheel it drives”. Turns around = Y (a cylinder's own axis). Tick reverse if it rolls the wrong way." },
              { s: "Press Run. Each wheel spins at its motor's real speed, and the model rolls: same speed on both sides = straight, different speeds = it turns (differential drive), opposite directions = it spins on the spot.", img: "arduino-3d-car.jpg" },
            ] },
            { list: [
              ["is a wheel it drives", "The wheel turns AND pushes the model along the ground."],
              ["spins with the motor", "The shape only turns (a fan, a propeller, a conveyor roller) — the model stays put."],
              ["Where it starts", "The car goes back to where you built it every time you press Run, and when you click to edit it. The object a sensor detects stays on the ground, so an ultrasonic car can drive up to a wall."],
            ] },
            { note: "Driving is a simple model: every wheel is treated as touching the ground and rolling without slipping, with no weight, friction or collisions. The car stops at the edge of the workplane." },
          ],
        },
        {
          id: "arduino-3d-files",
          title: "Toolbox, import and export (Blender, 3D printing)",
          blocks: [
            { img: "arduino-3d-toolbox.jpg", caption: "The 🧰 Toolbox: Public models, My models and Save to Toolbox." },
            { list: [
              ["🧰 Toolbox", "A library of 3D models. Public models tab: models anyone shared (search, then Insert). My models tab: your saved models (make public / private, delete)."],
              ["⬆ Save", "Saves your model (or only the selected shapes) to your Toolbox, with a name and a thumbnail. Tick public to share it with everyone."],
              ["⬇ Import", "Inserts a .json model file exported from the Arduino Lab, fully editable."],
              ["⤓ Export", "Model file (.json) to re-import and edit later; OBJ + colours (.zip) for Blender; GLB (.glb) for Blender with colours; STL (.stl) for 3D printing (millimetres). Exports the selection if shapes are selected, otherwise the whole model."],
              ["Clear", "Removes every shape (Undo brings them back)."],
            ] },
            { tip: "In Blender: File → Import → glTF 2.0 for .glb (colours included), or Wavefront (.obj) after unzipping the OBJ export." },
          ],
        },
        {
          id: "arduino-parts",
          title: "Component reference",
          blocks: [
            { p: "Every part your admin can enable in the Components panel. Simulated parts drive or react to your running sketch; Visual only parts can be placed and wired but don't respond yet. Your school's panel may show only some of them." },
            { tip: "Every part has a full step-by-step tutorial — wiring (with wire colours), code, how to test it in the simulator, and a challenge. In the lab, hover a part in the Components list and click 📘, then Load into my project to build it for you. All tutorials: Arduino Lab → File → Load an example… → 📘 All component tutorials (or /labs/arduino/tutorials), and in the Word document docs/jkthub-arduino-component-tutorials.docx." },
            ...arduinoComponentTables(),
          ],
        },
        {
          id: "arduino-trouble",
          title: "Troubleshooting",
          blocks: [
            { img: "arduino-compile-error.jpg", caption: "A compile error is shown in the top bar with the line: here a missing ; on line 10." },
            { list: [
              ["Nothing happens on Run", "Make sure there is exactly one Arduino Uno or Nano on the canvas and the part's pins are wired to the pins your code uses."],
              ["LED stays off", "Check its direction: anode (A) to the signal pin, cathode (C) to GND."],
              ["Button always reads the same", "Use pinMode(pin, INPUT_PULLUP) and wire the button between the pin and GND (pressed = LOW)."],
              ["Serial Monitor is empty", "Add Serial.begin(9600) in setup()."],
              ["Compile failed", "Read the error line in the message, fix it in Text mode, Run again."],
              ["Upload button disabled", "Use Chrome/Edge and press Connect board first."],
            ] },
          ],
        },
      ],
    },

    // ------------------------------------------------------- COMING SOON
    {
      id: "appinventor",
      icon: "📱",
      name: "App Inventor Lab",
      comingSoon: true,
      summary: "Design and build your own mobile apps.",
      sections: [
        { id: "appinventor-status", title: "Status", blocks: [{ note: "This lab is coming soon. Its card is on the Labs page, but the editor is not available yet. This guide will be updated when it launches." }] },
      ],
    },
    {
      id: "ai",
      icon: "🤖",
      name: "AI Lab",
      comingSoon: true,
      summary: "Explore and experiment with artificial intelligence.",
      sections: [
        { id: "ai-status", title: "Status", blocks: [{ note: "This lab is coming soon. Its card is on the Labs page, but the editor is not available yet. In the meantime, the 🤖 AI Lab Tutor is available inside the Web, Blockly and Python labs." }] },
      ],
    },
  ],
};

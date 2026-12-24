// Component tutorials for the Arduino Lab — one per catalog part.
// Single source for:
//   * the in-lab "📘 Tutorial" popup (hover a part in the palette),
//   * the tutorial pages at /labs/arduino/tutorials,
//   * the Word document docs/jkthub-arduino-component-tutorials.docx
//     (node docs/buildArduinoTutorials.js),
//   * the circuit pictures (node docs/captureLabScreenshots.js tutorials),
//     which also compiles every sketch below with the real compiler.
//
// Each tutorial: tag, what (what the part is), circuit { components:
// [id, tag, x, y, extra?], wires: [compA, pinA, compB, pinB] }, code,
// test (how to try it in the simulator), how (how the code works), and
// challenge (something to try next). Wire colours come from the lab's
// own convention (black = GND, red = power, others = signals).
const CATALOG = require("../utils/arduinoComponentCatalog");

const UNO = (x = 30, y = 250) => ["uno", "wokwi-arduino-uno", x, y];

const T = [];
const add = (t) => T.push(t);

// ------------------------------------------------------------------ Boards
add({
  tag: "wokwi-arduino-uno",
  what: "The Arduino Uno is the brain of your circuit. Digital pins 0-13 can be switched on (HIGH, 5V) or off (LOW, 0V) or read as inputs; pins marked ~ (3, 5, 6, 9, 10, 11) can also do PWM (analogWrite) for brightness and speed; A0-A5 read voltages from 0 to 5V as numbers 0-1023. 5V, 3.3V and GND power your parts. The built-in LED is on pin 13.",
  circuit: { components: [UNO(30, 40)], wires: [] },
  code: `// Blink the Uno's own LED (marked L, on pin 13) and say hello.
void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(9600);
  Serial.println("Hello from the Uno!");
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}`,
  test: ["Press Run. The small L LED on the board blinks and the Serial Monitor shows the greeting."],
  how: ["setup() runs once: pin 13 becomes an OUTPUT and Serial starts at 9600 baud.", "loop() runs forever: LED on, wait 0.5 s, LED off, wait 0.5 s."],
  challenge: "Make it blink faster, then make it blink SOS (3 short, 3 long, 3 short).",
});
add({
  tag: "wokwi-arduino-nano",
  what: "The Arduino Nano is a small Uno: same chip, same pin numbers (D0-D13, A0-A7), so every Uno tutorial works on it. Its pins are labelled D2, D3 … on the board; in code you still write 2, 3 ….",
  circuit: { components: [["nano", "wokwi-arduino-nano", 40, 60], ["led", "wokwi-led", 120, 0, { color: "green" }]],
    wires: [["led", "A", "nano", "13"], ["led", "C", "nano", "GND.2"]] },
  code: `void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(300);
  digitalWrite(13, LOW);
  delay(300);
}`,
  test: ["Press Run: the green LED on D13 blinks."],
  how: ["Exactly the same code as on an Uno — only the board's shape is different."],
  challenge: "Move the LED to D7 and change the code to match.",
});
add({
  tag: "custom-breadboard",
  what: "A breadboard joins wires without soldering. Each short column of 5 holes (a-e, and f-j) is connected inside; the long + and − rails along the edges are connected end to end. Put a part's legs in different columns, then wire each column.",
  circuit: { components: [UNO(30, 260), ["bb", "custom-breadboard", 330, 20], ["led", "wokwi-led", 400, 40, { color: "red", flipped: true }]],
    // The LED's legs sit in two breadboard columns (snaps); the wires go to
    // other holes of those same columns. Flipped so its long leg (A) is on
    // the right, next to pin 13's side — the two wires don't cross.
    snaps: [["led", "A", "bb", "e12"]],
    wires: [["uno", "13", "bb", "a12"], ["bb", "a11", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(1000);
  digitalWrite(13, LOW);
  delay(1000);
}`,
  test: ["Drag the LED over the breadboard: nearby holes light up and its legs snap into two columns.", "Wire pin 13 to the LED's long-leg column and GND to the other column, then Run."],
  how: ["The holes in one column are one electrical point, so a wire into any hole of that column reaches the LED leg."],
  challenge: "Use the + and − rails: wire 5V and GND to them once, then take power for several parts from the rails.",
});
add({
  tag: "wokwi-resistor",
  what: "A resistor limits current. On a real board an LED always needs one (220 Ω-1 kΩ) or it burns out. The simulator doesn't model current, but wiring it is a good habit — the circuit works the same with it.",
  circuit: { components: [UNO(30, 250), ["r1", "wokwi-resistor", 200, 60], ["led", "wokwi-led", 330, 20, { color: "yellow" }]],
    wires: [["uno", "13", "r1", "1"], ["r1", "2", "led", "A"], ["led", "C", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(700);
  digitalWrite(13, LOW);
  delay(700);
}`,
  test: ["Press Run: the yellow LED blinks through the resistor."],
  how: ["Pin 13 → resistor → LED long leg (A); LED short leg (C) → GND. A resistor has no direction."],
  challenge: "Add a second LED with its own resistor on pin 12 and blink them in turn.",
});

// ------------------------------------------------------------------ Output
add({
  tag: "wokwi-led",
  what: "An LED lights when current flows from its long leg (A, anode, +) to its short leg (C, cathode, −).",
  circuit: { components: [UNO(), ["led", "wokwi-led", 170, 80, { color: "red" }]],
    wires: [["led", "A", "uno", "13"], ["led", "C", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(13, OUTPUT);   // the LED's pin sends power out
}

void loop() {
  digitalWrite(13, HIGH);  // on
  delay(500);
  digitalWrite(13, LOW);   // off
  delay(500);
}`,
  test: ["Press Run: the LED blinks every half second.", "Select the LED to change its colour from the toolbar."],
  how: ["pinMode(13, OUTPUT) in setup, then HIGH/LOW with a delay in loop."],
  challenge: "Add a green LED on pin 12 and make a traffic light with the red one.",
});
add({
  tag: "wokwi-rgb-led",
  what: "Three LEDs (red, green, blue) in one, with a shared common leg (COM). Turn the colours on and off to mix: red + green = yellow, all three = white.",
  circuit: { components: [UNO(), ["rgb", "wokwi-rgb-led", 220, 40]],
    wires: [["rgb", "R", "uno", "11"], ["rgb", "G", "uno", "10"], ["rgb", "B", "uno", "9"], ["rgb", "COM", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(11, OUTPUT);   // R
  pinMode(10, OUTPUT);   // G
  pinMode(9, OUTPUT);    // B
}

void loop() {
  // red
  digitalWrite(11, HIGH); digitalWrite(10, LOW);  digitalWrite(9, LOW);  delay(600);
  // green
  digitalWrite(11, LOW);  digitalWrite(10, HIGH); digitalWrite(9, LOW);  delay(600);
  // blue
  digitalWrite(11, LOW);  digitalWrite(10, LOW);  digitalWrite(9, HIGH); delay(600);
  // yellow = red + green
  digitalWrite(11, HIGH); digitalWrite(10, HIGH); digitalWrite(9, LOW);  delay(600);
  // white = all three
  digitalWrite(11, HIGH); digitalWrite(10, HIGH); digitalWrite(9, HIGH); delay(600);
}`,
  test: ["Press Run: the LED cycles red, green, blue, yellow, white."],
  how: ["Each colour is three digitalWrite() lines in the order R (11), G (10), B (9). In Blocks each group of three becomes one \"set RGB LED\" block."],
  challenge: "Add cyan (green + blue) and magenta (red + blue).",
});
add({
  tag: "wokwi-buzzer",
  what: "A buzzer beeps. digitalWrite(pin, HIGH) turns it on and LOW turns it off. (In text code you can also play notes with tone(pin, frequency) and noTone(pin).)",
  circuit: { components: [UNO(), ["bz", "wokwi-buzzer", 190, 60]],
    wires: [["bz", "2", "uno", "8"], ["bz", "1", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(8, OUTPUT);
}

void loop() {
  digitalWrite(8, HIGH);   // beep on
  delay(300);
  digitalWrite(8, LOW);    // beep off
  delay(700);
}`,
  test: ["Press Run: the buzzer shows sound waves for a short beep once a second."],
  how: ["HIGH switches the buzzer on until LOW switches it off; delay() decides how long. In Blocks these are \"turn buzzer on pin\" blocks."],
  challenge: "Make a pattern: three short beeps, then a long pause. For real notes, try tone(8, 262) in text code.",
});
add({
  tag: "wokwi-servo",
  what: "A servo turns its arm to an angle from 0° to 180° and holds it. Brown/black = GND, red = 5V, orange = signal (PWM).",
  circuit: { components: [UNO(), ["sv", "wokwi-servo", 330, 40]],
    wires: [["sv", "PWM", "uno", "9"], ["sv", "V+", "uno", "5V"], ["sv", "GND", "uno", "GND.2"]] },
  code: `#include <Servo.h>
Servo arm;

void setup() {
  arm.attach(9);
}

void loop() {
  for (int a = 0; a <= 180; a += 5) { arm.write(a); delay(20); }
  for (int a = 180; a >= 0; a -= 5) { arm.write(a); delay(20); }
}`,
  test: ["Press Run: the arm sweeps from 0° to 180° and back."],
  how: ["arm.attach(9) connects the Servo library to pin 9; arm.write(angle) moves it."],
  challenge: "Add a potentiometer on A0 and make the servo follow the knob (map 0-1023 to 0-180).",
});
add({
  tag: "wokwi-led-bar-graph",
  what: "Ten LEDs in a row (anodes A1-A10, cathodes C1-C10) — great for showing a level, like a volume meter.",
  circuit: { components: [UNO(), ["bar", "wokwi-led-bar-graph", 200, 40]],
    wires: [["bar", "A1", "uno", "2"], ["bar", "A2", "uno", "3"], ["bar", "A3", "uno", "4"], ["bar", "A4", "uno", "5"], ["bar", "A5", "uno", "6"],
      ["bar", "C1", "uno", "GND.1"], ["bar", "C2", "uno", "GND.1"], ["bar", "C3", "uno", "GND.1"], ["bar", "C4", "uno", "GND.1"], ["bar", "C5", "uno", "GND.1"]] },
  code: `// First five bars on pins 2-6
void setup() {
  pinMode(2, OUTPUT);
  pinMode(3, OUTPUT);
  pinMode(4, OUTPUT);
  pinMode(5, OUTPUT);
  pinMode(6, OUTPUT);
}

void loop() {
  for (int n = 0; n <= 5; n++) {        // light 0, 1, 2 … 5 bars
    if (n >= 1) { digitalWrite(2, HIGH); } else { digitalWrite(2, LOW); }
    if (n >= 2) { digitalWrite(3, HIGH); } else { digitalWrite(3, LOW); }
    if (n >= 3) { digitalWrite(4, HIGH); } else { digitalWrite(4, LOW); }
    if (n >= 4) { digitalWrite(5, HIGH); } else { digitalWrite(5, LOW); }
    if (n >= 5) { digitalWrite(6, HIGH); } else { digitalWrite(6, LOW); }
    delay(250);
  }
}`,
  test: ["Press Run: the bars fill up one by one, then start again."],
  how: ["For each level n, bar k is on when n is at least k. Each digitalWrite becomes an \"LED bar segment\" block."],
  challenge: "Add a potentiometer on A0 and show its value as a level.",
});
add({
  tag: "wokwi-7segment",
  what: "Seven LED segments (A-G) plus a dot (DP) that draw digits. Segment A is the top, then clockwise B, C, D, E, F, and G is the middle.",
  circuit: { components: [UNO(), ["seg", "wokwi-7segment", 220, 30]],
    wires: [["seg", "A", "uno", "2"], ["seg", "B", "uno", "3"], ["seg", "C", "uno", "4"], ["seg", "D", "uno", "5"], ["seg", "E", "uno", "6"], ["seg", "F", "uno", "7"], ["seg", "G", "uno", "8"], ["seg", "COM.1", "uno", "GND.1"]] },
  code: `// Segments A-G on pins 2-8 (A=2, B=3, C=4, D=5, E=6, F=7, G=8)
void allOff() {
  digitalWrite(2, LOW); digitalWrite(3, LOW); digitalWrite(4, LOW); digitalWrite(5, LOW);
  digitalWrite(6, LOW); digitalWrite(7, LOW); digitalWrite(8, LOW);
}

void setup() {
  pinMode(2, OUTPUT); pinMode(3, OUTPUT); pinMode(4, OUTPUT); pinMode(5, OUTPUT);
  pinMode(6, OUTPUT); pinMode(7, OUTPUT); pinMode(8, OUTPUT);
}

void loop() {
  // 0 = A B C D E F
  allOff();
  digitalWrite(2, HIGH); digitalWrite(3, HIGH); digitalWrite(4, HIGH);
  digitalWrite(5, HIGH); digitalWrite(6, HIGH); digitalWrite(7, HIGH);
  delay(600);
  // 1 = B C
  allOff();
  digitalWrite(3, HIGH); digitalWrite(4, HIGH);
  delay(600);
  // 2 = A B D E G
  allOff();
  digitalWrite(2, HIGH); digitalWrite(3, HIGH); digitalWrite(5, HIGH);
  digitalWrite(6, HIGH); digitalWrite(8, HIGH);
  delay(600);
  // 3 = A B C D G
  allOff();
  digitalWrite(2, HIGH); digitalWrite(3, HIGH); digitalWrite(4, HIGH);
  digitalWrite(5, HIGH); digitalWrite(8, HIGH);
  delay(600);
}`,
  test: ["Press Run: the display counts 0, 1, 2, 3 and repeats."],
  how: ["allOff() clears every segment, then each digit switches on only the segments it needs. Each digitalWrite becomes a \"set 7-segment\" block."],
  challenge: "Add digits 4 to 9 (4 = B C F G, 5 = A C D F G, 6 = A C D E F G, 7 = A B C, 8 = all, 9 = A B C D F G).",
});
add({
  tag: "wokwi-neopixel",
  what: "A NeoPixel is a full-colour LED you control with one data wire (DIN). Any colour from red, green and blue values 0-255.",
  circuit: { components: [UNO(), ["px", "wokwi-neopixel", 220, 90]],
    wires: [["px", "DIN", "uno", "6"], ["px", "VDD", "uno", "5V"], ["px", "VSS", "uno", "GND.2"]] },
  code: `#include <Adafruit_NeoPixel.h>
Adafruit_NeoPixel px(1, 6, NEO_GRB + NEO_KHZ800);

void setup() {
  px.begin();
}

void loop() {
  px.setPixelColor(0, px.Color(255, 0, 0));   px.show(); delay(500);
  px.setPixelColor(0, px.Color(0, 255, 0));   px.show(); delay(500);
  px.setPixelColor(0, px.Color(0, 0, 255));   px.show(); delay(500);
  px.setPixelColor(0, px.Color(255, 120, 0)); px.show(); delay(500);
}`,
  test: ["Press Run: the pixel goes red, green, blue, orange."],
  how: ["Adafruit_NeoPixel px(1, 6, …) = 1 pixel on pin 6. setPixelColor() changes the colour in memory; show() sends it."],
  challenge: "Fade slowly from red to blue by changing the numbers in a for loop.",
});
add({
  tag: "wokwi-neopixel-matrix",
  what: "An 8×8 grid of NeoPixels (64 LEDs) on one data wire. Pixel 0 is the top-left; they count along each row.",
  circuit: { components: [UNO(), ["mx", "wokwi-neopixel-matrix", 330, 20]],
    wires: [["mx", "DIN", "uno", "6"], ["mx", "VCC", "uno", "5V"], ["mx", "GND", "uno", "GND.2"]] },
  code: `#include <Adafruit_NeoPixel.h>
Adafruit_NeoPixel mx(64, 6, NEO_GRB + NEO_KHZ800);

void setup() {
  mx.begin();
}

void loop() {
  for (int i = 0; i < 64; i++) {
    mx.setPixelColor(i, mx.Color(0, 150, 255));   // light pixel i
    mx.show();
    delay(60);
    mx.setPixelColor(i, mx.Color(0, 0, 0));       // and turn it off again
  }
}`,
  test: ["Press Run: a blue dot runs across every row of the grid."],
  how: ["Each pixel is lit, shown, then set back to black (0, 0, 0) before the next one, 64 times."],
  challenge: "Draw a smiley face by lighting the right pixel numbers.",
});
add({
  tag: "wokwi-led-ring",
  what: "A ring of 16 NeoPixels on one data wire — great for spinners, clocks and level meters.",
  circuit: { components: [UNO(), ["ring", "wokwi-led-ring", 330, 30]],
    wires: [["ring", "DIN", "uno", "6"], ["ring", "VCC", "uno", "5V"], ["ring", "GND", "uno", "GND.2"]] },
  code: `#include <Adafruit_NeoPixel.h>
Adafruit_NeoPixel ring(16, 6, NEO_GRB + NEO_KHZ800);

void setup() {
  ring.begin();
}

void loop() {
  for (int i = 0; i < 16; i++) {
    ring.setPixelColor(i, ring.Color(255, 60, 0));
    ring.setPixelColor((i + 8) % 16, ring.Color(0, 80, 255));
    ring.show();
    delay(80);
    ring.setPixelColor(i, ring.Color(0, 0, 0));          // off again
    ring.setPixelColor((i + 8) % 16, ring.Color(0, 0, 0));
  }
}`,
  test: ["Press Run: an orange and a blue dot chase each other round the ring."],
  how: ["(i + 8) % 16 is the pixel opposite i — % wraps the number back to 0 after 15."],
  challenge: "Make all 16 light up one after another like a loading spinner.",
});

// ------------------------------------------------------------------ Input
add({
  tag: "wokwi-pushbutton",
  what: "A push button connects its two sides while pressed. With INPUT_PULLUP the pin reads HIGH when released and LOW when pressed — no resistor needed.",
  circuit: { components: [UNO(), ["btn", "wokwi-pushbutton", 160, 70], ["led", "wokwi-led", 330, 50, { color: "green" }]],
    wires: [["btn", "1.l", "uno", "2"], ["btn", "2.l", "uno", "GND.1"], ["led", "A", "uno", "13"], ["led", "C", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(2, INPUT_PULLUP);   // button: HIGH released, LOW pressed
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(2) == LOW) {   // pressed
    digitalWrite(13, HIGH);
    Serial.println("Pressed!");
  } else {
    digitalWrite(13, LOW);
  }
  delay(50);
}`,
  test: ["Press Run, then click and hold the button on the canvas: the LED lights and the Serial Monitor prints Pressed!"],
  how: ["digitalRead(2) == LOW means pressed (INPUT_PULLUP is backwards — that's normal)."],
  challenge: "Make each press toggle the LED (press once = on, again = off). Hint: remember the last reading.",
});
add({
  tag: "wokwi-pushbutton-6mm",
  what: "A small tactile button — works exactly like the big push button.",
  circuit: { components: [UNO(), ["btn", "wokwi-pushbutton-6mm", 180, 90], ["bz", "wokwi-buzzer", 320, 40]],
    wires: [["btn", "1.l", "uno", "2"], ["btn", "2.l", "uno", "GND.1"], ["bz", "2", "uno", "8"], ["bz", "1", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(8, OUTPUT);
}

void loop() {
  if (digitalRead(2) == LOW) {   // a doorbell
    digitalWrite(8, HIGH);
  } else {
    digitalWrite(8, LOW);
  }
}`,
  test: ["Press Run and hold the little button: the buzzer sounds while it's pressed."],
  how: ["Same INPUT_PULLUP idea: LOW = pressed."],
  challenge: "Make each press give two short beeps (ding-dong).",
});
add({
  tag: "wokwi-slide-switch",
  what: "A slide switch stays where you put it — on or off — unlike a button that springs back.",
  circuit: { components: [UNO(), ["sw", "wokwi-slide-switch", 190, 80], ["led", "wokwi-led", 320, 60, { color: "blue" }]],
    wires: [["sw", "2", "uno", "2"], ["led", "A", "uno", "13"], ["led", "C", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(2, INPUT);
  pinMode(13, OUTPUT);
}

void loop() {
  if (digitalRead(2) == HIGH) {   // switch on → LED on
    digitalWrite(13, HIGH);
  } else {
    digitalWrite(13, LOW);
  }
}`,
  test: ["Press Run, then click the switch on the canvas to slide it: the LED follows."],
  how: ["The switch's middle leg (2) goes to the pin; the reading is HIGH in one position and LOW in the other."],
  challenge: "Use the switch as a night mode: when it's on, blink the LED instead.",
});
add({
  tag: "wokwi-potentiometer",
  what: "A potentiometer (knob) gives a voltage from 0 to 5V on its middle pin (SIG). analogRead turns it into 0-1023.",
  circuit: { components: [UNO(), ["pot", "wokwi-potentiometer", 360, 250]],
    wires: [["pot", "SIG", "uno", "A0"], ["pot", "VCC", "uno", "5V"], ["pot", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  Serial.begin(9600);
}

void loop() {
  int value = analogRead(A0);           // 0 … 1023
  int percent = map(value, 0, 1023, 0, 100);
  Serial.print("Knob: ");
  Serial.print(percent);
  Serial.println("%");
  delay(200);
}`,
  test: ["Press Run, then drag the knob on the canvas: the percentage in the Serial Monitor changes."],
  how: ["map() rescales 0-1023 to 0-100."],
  challenge: "Use the knob to set how fast an LED blinks (delay(value)).",
});
add({
  tag: "wokwi-slide-potentiometer",
  what: "A slider version of the potentiometer — same 0-1023 reading on SIG.",
  circuit: { components: [UNO(), ["sl", "wokwi-slide-potentiometer", 330, 260]],
    wires: [["sl", "SIG", "uno", "A0"], ["sl", "VCC", "uno", "5V"], ["sl", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  Serial.begin(9600);
}

void loop() {
  Serial.println(analogRead(A0));
  delay(200);
}`,
  test: ["Press Run and drag the slider: the number goes from 0 to 1023."],
  how: ["analogRead(A0) measures the slider's voltage."],
  challenge: "Light 0-5 LEDs depending on how far the slider is pushed.",
});
add({
  tag: "wokwi-dip-switch-8",
  what: "Eight tiny switches in one block — each one is on or off. Good for settings or entering a binary number.",
  circuit: { components: [UNO(), ["dip", "wokwi-dip-switch-8", 200, 60]],
    wires: [["dip", "1a", "uno", "2"], ["dip", "2a", "uno", "3"], ["dip", "3a", "uno", "4"], ["dip", "4a", "uno", "5"]] },
  code: `// Switches 1-4 on pins 2-5 make a number from 0 to 15.
void setup() {
  pinMode(2, INPUT);
  pinMode(3, INPUT);
  pinMode(4, INPUT);
  pinMode(5, INPUT);
  Serial.begin(9600);
}

void loop() {
  int n = 0;
  if (digitalRead(2) == HIGH) n += 1;   // switch 1
  if (digitalRead(3) == HIGH) n += 2;   // switch 2
  if (digitalRead(4) == HIGH) n += 4;   // switch 3
  if (digitalRead(5) == HIGH) n += 8;   // switch 4
  Serial.print("Number: ");
  Serial.println(n);
  delay(400);
}`,
  test: ["Press Run, then click switches 1-4 on the canvas: the number changes (switch 1 = 1, 2 = 2, 3 = 4, 4 = 8)."],
  how: ["Each switch is a binary digit worth 1, 2, 4 or 8 — add up the ones that are on."],
  challenge: "Show the number on a 7-segment display.",
});
add({
  tag: "wokwi-analog-joystick",
  what: "A joystick is two potentiometers (HORZ and VERT, 0-1023, about 512 in the middle) and a button (SEL, LOW when pressed).",
  circuit: { components: [UNO(), ["js", "wokwi-analog-joystick", 340, 250]],
    wires: [["js", "HORZ", "uno", "A0"], ["js", "VERT", "uno", "A1"], ["js", "SEL", "uno", "2"], ["js", "VCC", "uno", "5V"], ["js", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(2, INPUT_PULLUP);
  Serial.begin(9600);
}

void loop() {
  int x = analogRead(A0), y = analogRead(A1);
  Serial.print("x="); Serial.print(x);
  Serial.print(" y="); Serial.print(y);
  if (digitalRead(2) == LOW) Serial.print("  CLICK");
  Serial.println();
  delay(200);
}`,
  test: ["Press Run, then drag the stick on the canvas: x and y change. Click its middle to press SEL."],
  how: ["Both axes are analog readings; SEL is a button with INPUT_PULLUP."],
  challenge: "Print LEFT / RIGHT / UP / DOWN instead of numbers (e.g. x < 300 = LEFT).",
});
add({
  tag: "wokwi-tilt-switch",
  what: "A tilt switch closes when it's tipped over — used in alarms and toys. OUT goes HIGH when tilted.",
  circuit: { components: [UNO(), ["tilt", "wokwi-tilt-switch", 330, 60]],
    wires: [["tilt", "OUT", "uno", "2"], ["tilt", "VCC", "uno", "5V"], ["tilt", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(2, INPUT);
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(2) == HIGH) {   // HIGH = tilted
    digitalWrite(13, HIGH);
    Serial.println("Tilted!");
  } else {
    digitalWrite(13, LOW);
    Serial.println("Level");
  }
  delay(300);
}`,
  test: ["Press Run, select the tilt switch, then use its toolbar toggle to tilt it: the board LED lights and Serial says Tilted!"],
  how: ["You can't tip a screen, so the toolbar toggle plays the part of tipping it."],
  challenge: "Count how many times it was tilted.",
});
add({
  tag: "wokwi-ky-040",
  what: "A rotary encoder turns without end in clicks. Each click sends a pattern on CLK and DT that tells you the direction. Its knob is also a button (SW).",
  circuit: { components: [UNO(), ["enc", "wokwi-ky-040", 330, 60]],
    wires: [["enc", "CLK", "uno", "2"], ["enc", "DT", "uno", "3"], ["enc", "SW", "uno", "4"], ["enc", "VCC", "uno", "5V"], ["enc", "GND", "uno", "GND.2"]] },
  code: `int count = 0;
int lastClk;

void setup() {
  pinMode(2, INPUT); pinMode(3, INPUT); pinMode(4, INPUT_PULLUP);
  Serial.begin(9600);
  lastClk = digitalRead(2);
}

void loop() {
  int clk = digitalRead(2);
  if (clk != lastClk && clk == LOW) {          // one click
    if (digitalRead(3) != clk) count++; else count--;
    Serial.print("Count: "); Serial.println(count);
  }
  lastClk = clk;
  if (digitalRead(4) == LOW) { count = 0; Serial.println("Reset"); delay(200); }
}`,
  test: ["Press Run, then click the arrows on the encoder: the count goes up or down. Click the knob to reset."],
  how: ["When CLK falls, DT tells the direction: different = clockwise, same = anticlockwise."],
  challenge: "Use the count to set a servo angle (count × 10).",
});
add({
  tag: "wokwi-membrane-keypad",
  what: "A 4×4 keypad: 4 row wires (R1-R4) and 4 column wires (C1-C4). The Keypad library scans them and tells you which key is pressed.",
  // The keypad's 8-pin connector sits just above Uno pins 9…2, in the same order.
  circuit: { components: [UNO(30, 400), ["kp", "wokwi-membrane-keypad", 92, 10]],
    wires: [["kp", "R1", "uno", "9"], ["kp", "R2", "uno", "8"], ["kp", "R3", "uno", "7"], ["kp", "R4", "uno", "6"],
      ["kp", "C1", "uno", "5"], ["kp", "C2", "uno", "4"], ["kp", "C3", "uno", "3"], ["kp", "C4", "uno", "2"]] },
  code: `#include <Keypad.h>

const byte ROWS = 4, COLS = 4;
char keys[ROWS][COLS] = {
  {'1','2','3','A'},
  {'4','5','6','B'},
  {'7','8','9','C'},
  {'*','0','#','D'}
};
byte rowPins[ROWS] = {9, 8, 7, 6};
byte colPins[COLS] = {5, 4, 3, 2};
Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);

void setup() {
  Serial.begin(9600);
  Serial.println("Press a key");
}

void loop() {
  char key = keypad.getKey();
  if (key) {
    Serial.print("You pressed: ");
    Serial.println(key);
  }
}`,
  test: ["Press Run, then click keys on the keypad on the canvas: each key appears in the Serial Monitor."],
  how: ["keys[][] says which character sits at each row/column; getKey() returns 0 when nothing is pressed."],
  challenge: "Make a door lock: when the keys 1-2-3-4 are pressed in order, print Unlocked!",
});
add({
  tag: "wokwi-rotary-dialer",
  what: "An old telephone dial. Dialling a digit holds DIAL low and sends that many pulses on PULSE (0 sends ten).",
  circuit: { components: [UNO(30, 330), ["dial", "wokwi-rotary-dialer", 330, 10]],
    wires: [["dial", "DIAL", "uno", "2"], ["dial", "PULSE", "uno", "3"], ["dial", "GND", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(3, INPUT_PULLUP);
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(2) == LOW) {             // dialling started
    int pulses = 0, last = HIGH;
    while (digitalRead(2) == LOW) {
      int p = digitalRead(3);
      if (p == LOW && last == HIGH) pulses++;
      last = p;
    }
    if (pulses == 10) pulses = 0;           // 0 sends ten pulses
    Serial.print("Dialled: ");
    Serial.println(pulses);
  }
}`,
  test: ["Press Run, then click a digit on the dial: the Serial Monitor shows it."],
  how: ["Count each HIGH→LOW change on PULSE while DIAL is LOW."],
  challenge: "Collect 4 digits into a PIN code.",
});

// ------------------------------------------------------------------ Sensors
add({
  tag: "wokwi-photoresistor-sensor",
  what: "A light sensor module. AO gives a voltage that rises with the light level (read it with analogRead).",
  circuit: { components: [UNO(), ["ldr", "wokwi-photoresistor-sensor", 330, 270]],
    wires: [["ldr", "AO", "uno", "A0"], ["ldr", "VCC", "uno", "5V"], ["ldr", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int light = analogRead(A0);
  Serial.print("Light: ");
  Serial.println(light);
  if (light < 300) {          // dark → turn the light on
    digitalWrite(13, HIGH);
  } else {
    digitalWrite(13, LOW);
  }
  delay(300);
}`,
  test: ["Press Run, select the sensor, and drag its Light Level slider: the reading changes, and below 300 the board LED turns on."],
  how: ["An automatic night light: compare the reading with a threshold."],
  challenge: "Try different thresholds and print Dark / Dim / Bright.",
});
add({
  tag: "wokwi-ntc-temperature-sensor",
  what: "A temperature sensor module. OUT gives a voltage that changes with temperature; in this simulator 0-5V covers −10 °C to 50 °C.",
  circuit: { components: [UNO(), ["ntc", "wokwi-ntc-temperature-sensor", 340, 270]],
    wires: [["ntc", "OUT", "uno", "A0"], ["ntc", "VCC", "uno", "5V"], ["ntc", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  Serial.begin(9600);
}

void loop() {
  int raw = analogRead(A0);
  float celsius = -10 + raw * 60.0 / 1023.0;   // simulator scale: -10 … 50 °C
  Serial.print("Temperature: ");
  Serial.print(celsius);
  Serial.println(" C");
  delay(500);
}`,
  test: ["Press Run, select the sensor and drag its Temperature slider: the Serial Monitor follows."],
  how: ["The reading is turned into °C with the simulator's straight-line scale. A real NTC needs its own formula from its datasheet."],
  challenge: "Turn on a fan (LED for now) above 30 °C.",
});
add({
  tag: "wokwi-dht22",
  what: "The DHT22 measures temperature and humidity on one data wire. In this simulator it's for wiring practice only: the DHT library reads NaN (not a number) here.",
  circuit: { components: [UNO(), ["dht", "wokwi-dht22", 240, 30]],
    wires: [["dht", "SDA", "uno", "2"], ["dht", "VCC", "uno", "5V"], ["dht", "GND", "uno", "GND.1"]] },
  code: `#include <DHT.h>
DHT dht(2, DHT22);

void setup() {
  Serial.begin(9600);
  dht.begin();
}

void loop() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (isnan(t)) Serial.println("No reading (not simulated yet)");
  else { Serial.print(t); Serial.print(" C  "); Serial.print(h); Serial.println(" %"); }
  delay(2000);
}`,
  test: ["Press Run: in the simulator it prints No reading. On a real board with a real DHT22 the same code prints temperature and humidity."],
  how: ["isnan() checks for a failed reading — always do this with DHT sensors."],
  challenge: "Use the NTC temperature sensor or the LM35 when you need a reading in the simulator.",
});
const toggleSensor = (tag, pinName, activeHigh, name, thing, extra) => add({
  tag,
  what: extra.what,
  circuit: { components: [UNO(), ["s", tag, 330, 40]],
    wires: [["s", pinName, "uno", "2"], ["s", "VCC", "uno", "5V"], ["s", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(2, INPUT);
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(2) == ${activeHigh ? "HIGH" : "LOW"}) {   // ${activeHigh ? "HIGH" : "LOW"} = ${thing}
    digitalWrite(13, HIGH);
    Serial.println("${name}: ${thing}!");
  } else {
    digitalWrite(13, LOW);
    Serial.println("${name}: nothing");
  }
  delay(300);
}`,
  test: [`Press Run, select the ${name.toLowerCase()} and click its toolbar toggle (◯ … click to trigger): the board LED lights and Serial says ${thing}!`, "Click the toggle again to clear it."],
  how: [`${pinName} is ${activeHigh ? "HIGH" : "LOW"} while the sensor detects — ${activeHigh ? "" : "like most of these modules, it's active-LOW, "}so the code compares with ${activeHigh ? "HIGH" : "LOW"}.`],
  challenge: extra.challenge,
});
toggleSensor("wokwi-pir-motion-sensor", "OUT", true, "PIR", "motion", {
  what: "A PIR sensor notices people and animals moving (body heat). OUT goes HIGH when it sees motion.",
  challenge: "Make a security light that stays on for 5 seconds after the last motion.",
});
toggleSensor("wokwi-flame-sensor", "DOUT", false, "Flame sensor", "fire", {
  what: "A flame sensor sees the infrared light of a flame. DOUT goes LOW when a flame is detected; AOUT gives a strength reading.",
  challenge: "Add a buzzer alarm that beeps while fire is detected.",
});
toggleSensor("wokwi-gas-sensor", "DOUT", false, "Gas sensor", "gas", {
  what: "A gas sensor (MQ type) detects smoke and gases. DOUT goes LOW when gas is above its threshold; AOUT gives the level.",
  challenge: "Read AOUT on A0 as well and print the level.",
});
toggleSensor("wokwi-small-sound-sensor", "DOUT", false, "Sound sensor", "sound", {
  what: "A sound sensor hears loud noises. DOUT goes LOW on a loud sound; AOUT gives the loudness.",
  challenge: "Make a clap switch: each sound toggles the LED.",
});
toggleSensor("wokwi-big-sound-sensor", "DOUT", false, "Sound sensor", "sound", {
  what: "A larger, more sensitive sound sensor — same pins and code as the small one.",
  challenge: "Count claps and print how many in 5 seconds.",
});
toggleSensor("wokwi-heart-beat-sensor", "OUT", true, "Heart sensor", "beat", {
  what: "A heart-beat (pulse) sensor clips on a finger. OUT goes HIGH on each beat.",
  challenge: "Count beats for 10 seconds and print beats per minute (× 6).",
});
add({
  tag: "wokwi-hc-sr04",
  what: "The ultrasonic sensor measures distance like a bat: TRIG sends a sound pulse, ECHO stays HIGH until the echo returns. Time ÷ 58 = distance in cm.",
  circuit: { components: [UNO(), ["us", "wokwi-hc-sr04", 300, 40]],
    wires: [["us", "TRIG", "uno", "9"], ["us", "ECHO", "uno", "10"], ["us", "VCC", "uno", "5V"], ["us", "GND", "uno", "GND.2"]] },
  code: `// TRIG on pin 9, ECHO on pin 10
void setup() {
  pinMode(9, OUTPUT);
  pinMode(10, INPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(9, LOW);  delayMicroseconds(2);
  digitalWrite(9, HIGH); delayMicroseconds(10);   // 10 µs pulse starts a measurement
  digitalWrite(9, LOW);
  int cm = pulseIn(10, HIGH) / 58;                 // echo time ÷ 58 = cm
  Serial.print("Distance: ");
  Serial.print(cm);
  Serial.println(" cm");
  delay(300);
}`,
  test: ["Press Run, select the sensor and drag its Distance slider: the Serial Monitor shows the new distance.", "In 3D View you can also drag an object towards it."],
  how: ["A 10 µs pulse on TRIG starts a measurement; pulseIn() times the ECHO pulse."],
  challenge: "Make a parking sensor: beep faster as something gets closer.",
});

// ------------------------------------------------------------------ Actuators
add({
  tag: "wokwi-ks2e-m-dc5",
  what: "A bare dual relay (two coils). Driving COIL1 or COIL2 HIGH energizes that relay (it glows). For switching motors, use the 1-channel Relay Module — it really switches its COM/NO/NC contacts.",
  circuit: { components: [UNO(), ["rl", "wokwi-ks2e-m-dc5", 230, 90]],
    wires: [["rl", "COIL1", "uno", "7"], ["rl", "COIL2", "uno", "GND.1"]] },
  code: `void setup() {
  pinMode(7, OUTPUT);
}

void loop() {
  digitalWrite(7, HIGH); delay(1000);   // click on
  digitalWrite(7, LOW);  delay(1000);   // click off
}`,
  test: ["Press Run: the relay glows for a second, then goes dark."],
  how: ["The coil is an electromagnet: HIGH pulls the switch inside."],
  challenge: "Switch to the Relay Module tutorial to turn a real motor on and off.",
});
add({
  tag: "wokwi-stepper-motor",
  what: "A stepper motor moves in exact steps (200 per turn = 1.8° each). Its four wires (A+, A−, B+, B−) are switched in a pattern; the Stepper library does it for you.",
  circuit: { components: [UNO(30, 300), ["st", "wokwi-stepper-motor", 340, 10]],
    wires: [["st", "A-", "uno", "8"], ["st", "A+", "uno", "9"], ["st", "B+", "uno", "10"], ["st", "B-", "uno", "11"]] },
  code: `#include <Stepper.h>
Stepper motor(200, 8, 9, 10, 11);   // 200 steps per turn

void setup() {
  motor.setSpeed(30);   // RPM
}

void loop() {
  motor.step(50);    // quarter turn clockwise
  delay(500);
  motor.step(-50);   // and back
  delay(500);
}`,
  test: ["Press Run: the shaft turns a quarter turn, then back."],
  how: ["step(n) moves n steps; a minus sign turns the other way."],
  challenge: "Make it point like a clock hand: one step every second.",
});
add({
  tag: "wokwi-biaxial-stepper",
  what: "Two stepper shafts in one body (like a clock's hands). In the simulator both show the same coil wires' movement.",
  circuit: { components: [UNO(30, 300), ["st", "wokwi-biaxial-stepper", 340, 10]],
    wires: [["st", "A1-", "uno", "8"], ["st", "A1+", "uno", "9"], ["st", "B1+", "uno", "10"], ["st", "B1-", "uno", "11"]] },
  code: `#include <Stepper.h>
Stepper hands(200, 8, 9, 10, 11);

void setup() {
  hands.setSpeed(20);
}

void loop() {
  hands.step(10);
  delay(200);
}`,
  test: ["Press Run: the hands tick round."],
  how: ["Same Stepper library as the single stepper."],
  challenge: "Make it tick once per second like a real clock.",
});
add({
  tag: "custom-relay-module",
  what: "A relay is a switch that the Arduino flips with a small signal, so it can turn on things that need much more power (motors, lamps). VCC/GND power the module; SIG HIGH clicks it on (red LED): COM joins NO. Off, COM joins NC.",
  circuit: { components: [UNO(30, 280), ["rly", "custom-relay-module", 350, 250], ["bat", "custom-battery", 560, 40], ["m", "custom-dc-motor", 330, 40]],
    wires: [["rly", "SIG", "uno", "7"], ["rly", "VCC", "uno", "5V"], ["rly", "GND", "uno", "GND.2"],
      ["bat", "+", "rly", "COM"], ["m", "M+", "rly", "NO"], ["m", "M-", "bat", "-"]] },
  code: `void setup() {
  pinMode(7, OUTPUT);
}

void loop() {
  digitalWrite(7, HIGH);   // relay on → motor runs
  delay(2000);
  digitalWrite(7, LOW);    // relay off → motor stops
  delay(2000);
}`,
  test: ["Press Run: every 2 seconds the relay clicks (red LED), and the motor spins and stops."],
  how: ["The motor's power comes from the battery through the relay's COM→NO contact, not from the Arduino.", "pinMode(7, OUTPUT) matters: without it the pin can't switch the relay."],
  challenge: "Add a button: the motor runs only while it's pressed.",
});
add({
  tag: "custom-dc-motor",
  what: "A DC gear motor (the yellow TT motor in robot kits) spins faster with more voltage and backwards when the voltage is reversed. It needs more current than a pin can give — drive it through an L298N / L293D driver or a relay.",
  circuit: { components: [UNO(30, 300), ["drv", "custom-l298n", 300, 70], ["m", "custom-dc-motor", 40, 50], ["bat", "custom-battery", 560, 80]],
    wires: [["bat", "+", "drv", "+12V"], ["bat", "-", "drv", "GND"], ["drv", "GND", "uno", "GND.1"],
      ["uno", "5", "drv", "ENA"], ["uno", "7", "drv", "IN1"], ["uno", "8", "drv", "IN2"],
      ["m", "M+", "drv", "OUT1"], ["m", "M-", "drv", "OUT2"]] },
  code: `const int ENA = 5, IN1 = 7, IN2 = 8;

void setup() {
  pinMode(ENA, OUTPUT); pinMode(IN1, OUTPUT); pinMode(IN2, OUTPUT);
}

void loop() {
  // IN1, IN2 = direction, ENA = speed (0-255)
  digitalWrite(IN1, HIGH); digitalWrite(IN2, LOW); analogWrite(ENA, 255);   // forward, full speed
  delay(2000);
  digitalWrite(IN1, HIGH); digitalWrite(IN2, LOW); analogWrite(ENA, 120);   // forward, slower
  delay(2000);
  digitalWrite(IN1, LOW); digitalWrite(IN2, HIGH); analogWrite(ENA, 200);   // backward
  delay(2000);
  digitalWrite(IN1, LOW); digitalWrite(IN2, LOW); analogWrite(ENA, 0);      // stop
  delay(1000);
}`,
  test: ["Press Run: the motor shows its RPM — full speed, slower, backwards (minus RPM), then stop.", "Wire a motor straight to an Arduino pin instead and it stays still with an orange warning — that's what would happen (or worse) on a real board."],
  how: ["IN1/IN2 choose the direction; analogWrite on ENA (a ~PWM pin) sets the speed 0-255."],
  challenge: "In 3D View → My Model, press Example: car and watch the wheels follow your code.",
});
add({
  tag: "custom-l298n",
  what: "The L298N drives two DC motors. Motor A: OUT1/OUT2, controlled by IN1/IN2 (direction) and ENA (speed). Motor B: OUT3/OUT4 with IN3/IN4 and ENB. +12V takes motor power (battery), GND must join the Arduino's GND.",
  circuit: { components: [UNO(30, 330), ["drv", "custom-l298n", 270, 90], ["m1", "custom-dc-motor", 20, 60], ["m2", "custom-dc-motor", 540, 80, { flipped: true }], ["bat", "custom-battery", 590, 230]],
    wires: [["bat", "+", "drv", "+12V"], ["bat", "-", "drv", "GND"], ["drv", "GND", "uno", "GND.1"],
      ["uno", "5", "drv", "ENA"], ["uno", "7", "drv", "IN1"], ["uno", "8", "drv", "IN2"],
      ["uno", "6", "drv", "ENB"], ["uno", "9", "drv", "IN3"], ["uno", "10", "drv", "IN4"],
      ["m1", "M+", "drv", "OUT1"], ["m1", "M-", "drv", "OUT2"], ["m2", "M+", "drv", "OUT3"], ["m2", "M-", "drv", "OUT4"]] },
  code: `// Robot car: left motor on A, right motor on B
const int ENA = 5, IN1 = 7, IN2 = 8;
const int ENB = 6, IN3 = 9, IN4 = 10;

void forward(int speed) {
  digitalWrite(IN1, HIGH); digitalWrite(IN2, LOW); analogWrite(ENA, speed);   // left motor forward
  digitalWrite(IN3, HIGH); digitalWrite(IN4, LOW); analogWrite(ENB, speed);   // right motor forward
}

void spinLeft(int speed) {
  digitalWrite(IN1, LOW); digitalWrite(IN2, HIGH); analogWrite(ENA, speed);   // left motor backward
  digitalWrite(IN3, HIGH); digitalWrite(IN4, LOW); analogWrite(ENB, speed);   // right motor forward
}

void stopMotors() {
  digitalWrite(IN1, LOW); digitalWrite(IN2, LOW); analogWrite(ENA, 0);
  digitalWrite(IN3, LOW); digitalWrite(IN4, LOW); analogWrite(ENB, 0);
}

void setup() {
  pinMode(IN1, OUTPUT); pinMode(IN2, OUTPUT); pinMode(ENA, OUTPUT);
  pinMode(IN3, OUTPUT); pinMode(IN4, OUTPUT); pinMode(ENB, OUTPUT);
}

void loop() {
  forward(200);   delay(1500);
  spinLeft(160);  delay(700);
  forward(200);   delay(1500);
  stopMotors();   delay(1000);
}`,
  test: ["Press Run: both motors show their RPM — forward together, then opposite (spin), then stop.", "3D View → My Model → Example: car drives this exact program."],
  how: ["Each motor needs three lines: IN pins HIGH/LOW for forward, LOW/HIGH for backward, LOW/LOW to stop — and analogWrite on its EN pin for the speed.", "forward(), spinLeft() and stopMotors() wrap those lines so loop() reads like instructions.", "ENA/ENB must be ~PWM pins (3, 5, 6, 9, 10, 11) for speed control."],
  challenge: "Add an ultrasonic sensor and stop (or turn) when something is closer than 20 cm.",
});
add({
  tag: "custom-l293d",
  what: "The L293D is the motor-driver chip inside many kits. Pin 1 (EN1,2) enables motor 1 (HIGH or PWM), IN1/IN2 set its direction, OUT1/OUT2 go to the motor. VS (pin 8) is motor power, VSS (pin 16) is 5V for the chip, GND pins go to ground.",
  circuit: { components: [UNO(30, 330), ["ic", "custom-l293d", 300, 140], ["m", "custom-dc-motor", 40, 40], ["bat", "custom-battery", 520, 40]],
    wires: [["uno", "5", "ic", "EN1,2"], ["uno", "7", "ic", "IN1"], ["uno", "8", "ic", "IN2"],
      ["m", "M+", "ic", "OUT1"], ["m", "M-", "ic", "OUT2"],
      ["bat", "+", "ic", "VS"], ["uno", "5V", "ic", "VSS"], ["bat", "-", "ic", "GND4"], ["ic", "GND5", "uno", "GND.1"]] },
  code: `const int EN = 5, IN1 = 7, IN2 = 8;

void setup() {
  pinMode(EN, OUTPUT); pinMode(IN1, OUTPUT); pinMode(IN2, OUTPUT);
}

void loop() {
  digitalWrite(IN1, HIGH); digitalWrite(IN2, LOW); analogWrite(EN, 255); delay(2000);  // forward
  digitalWrite(IN1, LOW);  digitalWrite(IN2, HIGH); analogWrite(EN, 150); delay(2000); // back, slower
  digitalWrite(IN1, LOW);  digitalWrite(IN2, LOW);  analogWrite(EN, 0);   delay(1000); // stop
}`,
  test: ["Press Run: the motor runs forward, backward slower, then stops."],
  how: ["Unlike the L298N module, the chip has no jumper: EN must be wired (HIGH or PWM) or the motor never turns."],
  challenge: "Wire a second motor to OUT3/OUT4 with EN3,4, IN3 and IN4.",
});
add({
  tag: "custom-battery",
  what: "A 9V battery powers motors through a driver or relay. + goes to the driver's motor supply (+12V on the L298N, VS on the L293D, or a relay's COM); − goes to GND, joined with the Arduino's GND.",
  circuit: { components: [UNO(30, 300), ["rly", "custom-relay-module", 330, 270], ["bat", "custom-battery", 560, 40], ["m", "custom-dc-motor", 330, 40]],
    wires: [["rly", "SIG", "uno", "7"], ["rly", "VCC", "uno", "5V"], ["rly", "GND", "uno", "GND.2"],
      ["bat", "+", "rly", "COM"], ["m", "M+", "rly", "NO"], ["m", "M-", "bat", "-"]] },
  code: `void setup() {
  pinMode(7, OUTPUT);
  digitalWrite(7, HIGH);   // relay on: battery → motor
}

void loop() {
}`,
  test: ["Press Run: the relay clicks on and the motor runs from the battery."],
  how: ["The Arduino only flips the relay; the battery does the heavy work."],
  challenge: "Try the L298N tutorial to control speed too.",
});

// ------------------------------------------------------------------ Sensor modules (custom)
add({
  tag: "custom-sensor-shield",
  what: "The Sensor Shield V5 sits on the Uno and gives every pin its own 3-pin header: G (GND), V (5V), S (signal = that Arduino pin). A 3-wire sensor plugs straight in — no breadboard. It's joined to the Uno automatically.",
  circuit: { components: [UNO(30, 260), ["sh", "custom-sensor-shield", 330, 220], ["tch", "custom-touch-sensor", 380, 40], ["ir", "custom-ir-obstacle", 600, 60]],
    wires: [["tch", "SIG", "sh", "D3.S"], ["tch", "VCC", "sh", "D3.V"], ["tch", "GND", "sh", "D3.G"],
      ["ir", "OUT", "sh", "D4.S"], ["ir", "VCC", "sh", "D4.V"], ["ir", "GND", "sh", "D4.G"]] },
  code: `void setup() {
  pinMode(3, INPUT);   // touch sensor on the D3 header
  pinMode(4, INPUT);   // IR obstacle sensor on the D4 header
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(3) == HIGH) Serial.print("Touch: yes");   // touch = HIGH
  else Serial.print("Touch: no");
  if (digitalRead(4) == LOW) Serial.println("   Obstacle: yes");   // obstacle = LOW
  else Serial.println("   Obstacle: no");
  delay(300);
}`,
  test: ["Press Run, select the touch sensor and click its toggle, then the IR sensor's toggle: both readings change."],
  how: ["The D3 header's S pin IS Arduino pin 3, so the code just reads pin 3."],
  challenge: "Plug a servo into the D9 header (orange = S, red = V, brown = G) and move it when touched.",
});
const moduleTutorial = (t) => add(t);
moduleTutorial({
  tag: "custom-ir-obstacle",
  what: "An IR obstacle sensor shines infrared light and sees it bounce back from something close. OUT goes LOW when an obstacle is in front (the module's light turns on).",
  circuit: { components: [UNO(), ["ir", "custom-ir-obstacle", 330, 60]],
    wires: [["ir", "OUT", "uno", "2"], ["ir", "VCC", "uno", "5V"], ["ir", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(2, INPUT);
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(2) == LOW) {   // LOW = something in front
    digitalWrite(13, HIGH);
    Serial.println("Obstacle!");
  } else {
    digitalWrite(13, LOW);
    Serial.println("Clear");
  }
  delay(200);
}`,
  test: ["Press Run, select the sensor and click its toolbar toggle (◯ Obstacle? — click to trigger): Serial says Obstacle! and the board LED lights."],
  how: ["Active-LOW: compare with LOW."],
  challenge: "On a robot car, stop the motors when an obstacle is seen.",
});
moduleTutorial({
  tag: "custom-line-sensor",
  what: "A line tracking sensor (TCRT5000) tells black from white under it. DO goes HIGH over a black line; AO gives a number (high on black, low on white).",
  circuit: { components: [UNO(), ["ln", "custom-line-sensor", 330, 270]],
    wires: [["ln", "DO", "uno", "2"], ["ln", "AO", "uno", "A0"], ["ln", "VCC", "uno", "5V"], ["ln", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(2, INPUT);
  Serial.begin(9600);
}

void loop() {
  if (digitalRead(2) == HIGH) Serial.print("On the line  ");   // HIGH = black
  else Serial.print("Off the line ");
  Serial.print("(AO = ");
  Serial.print(analogRead(A0));
  Serial.println(")");
  delay(250);
}`,
  test: ["Press Run, select the sensor and click its toggle to put it over the black line: the reading changes."],
  how: ["Use DO for yes/no, AO when you want to know how dark it is."],
  challenge: "With two line sensors and the L298N, make a line-following car.",
});
moduleTutorial({
  tag: "custom-touch-sensor",
  what: "A touch sensor (TTP223) works like a button you just touch. SIG goes HIGH while a finger is on the pad.",
  circuit: { components: [UNO(), ["t", "custom-touch-sensor", 330, 60]],
    wires: [["t", "SIG", "uno", "2"], ["t", "VCC", "uno", "5V"], ["t", "GND", "uno", "GND.2"]] },
  code: `int lampOn = 0;     
int wasTouched = 0;

void setup() {
  pinMode(2, INPUT);
  pinMode(13, OUTPUT);
}

void loop() {
  int touched = digitalRead(2) == HIGH;
  if (touched == 1 && wasTouched == 0) {   // a new touch toggles the lamp
    lampOn = 1 - lampOn;
  }
  wasTouched = touched;
  if (lampOn == 1) {
    digitalWrite(13, HIGH);
  } else {
    digitalWrite(13, LOW);
  }
  delay(20);
}`,
  test: ["Press Run, select the sensor and click its toggle (touch), then again (release): each touch switches the board LED on or off."],
  how: ["Only a change from not-touched to touched flips the lamp, so holding a finger doesn't flicker it."],
  challenge: "Make a long touch (over 1 second) turn the lamp off whatever its state.",
});
moduleTutorial({
  tag: "custom-hall-sensor",
  what: "A hall sensor feels a magnet. OUT goes LOW when a magnet is near — used for door alarms and counting wheel turns.",
  circuit: { components: [UNO(), ["h", "custom-hall-sensor", 330, 60]],
    wires: [["h", "OUT", "uno", "2"], ["h", "VCC", "uno", "5V"], ["h", "GND", "uno", "GND.2"]] },
  code: `int count = 0;
int wasNear = 0;

void setup() {
  pinMode(2, INPUT);
  Serial.begin(9600);
}

void loop() {
  int near = digitalRead(2) == LOW;    // LOW = magnet detected
  if (near == 1 && wasNear == 0) {
    count++;
    Serial.print("Magnet passes: ");
    Serial.println(count);
  }
  wasNear = near;
  delay(20);
}`,
  test: ["Press Run, select the sensor and click its toggle on and off a few times: each magnet pass is counted."],
  how: ["Counting the changes (not the level) is how a bike computer counts wheel turns."],
  challenge: "Print a door alarm message when the magnet goes away.",
});
moduleTutorial({
  tag: "custom-soil-moisture",
  what: "A soil moisture probe: the wetter the soil, the lower AO reads. DO goes LOW when it's wet enough.",
  circuit: { components: [UNO(), ["soil", "custom-soil-moisture", 330, 280]],
    wires: [["soil", "AO", "uno", "A0"], ["soil", "DO", "uno", "2"], ["soil", "VCC", "uno", "5V"], ["soil", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  pinMode(13, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int moisture = constrain(map(analogRead(A0), 1023, 307, 0, 100), 0, 100);   // dry … wet
  Serial.print("Moisture: ");
  Serial.print(moisture);
  Serial.println("%");
  if (moisture < 30) {        // too dry → turn the pump (LED) on
    digitalWrite(13, HIGH);
  } else {
    digitalWrite(13, LOW);
  }
  delay(500);
}`,
  test: ["Press Run, select the probe and drag its Moisture slider: the % follows, and the board LED (the pump) lights below 30%."],
  how: ["map() turns the backwards reading (high = dry) into a friendly 0-100%."],
  challenge: "Drive a real pump: a DC motor through the Relay Module.",
});
moduleTutorial({
  tag: "custom-water-level",
  what: "A water level sensor: S reads higher the deeper it sits in water.",
  circuit: { components: [UNO(), ["w", "custom-water-level", 330, 280]],
    wires: [["w", "S", "uno", "A0"], ["w", "+", "uno", "5V"], ["w", "-", "uno", "GND.2"]] },
  code: `void setup() {
  Serial.begin(9600);
}

void loop() {
  int level = constrain(map(analogRead(A0), 0, 696, 0, 100), 0, 100);
  Serial.print("Water level: ");
  Serial.print(level);
  Serial.println("%");
  if (level > 80) Serial.println("  Almost full!");
  delay(500);
}`,
  test: ["Press Run, select the sensor and drag its Water Level slider."],
  how: ["Full depth reads about 3.4V (≈ 696), so 0-696 becomes 0-100%."],
  challenge: "Sound the buzzer when the tank is almost full.",
});
moduleTutorial({
  tag: "custom-lm35",
  what: "The LM35 is a precise temperature sensor: OUT gives 10 mV for every °C (25 °C = 0.25 V).",
  circuit: { components: [UNO(), ["lm", "custom-lm35", 340, 280]],
    wires: [["lm", "OUT", "uno", "A0"], ["lm", "+VS", "uno", "5V"], ["lm", "GND", "uno", "GND.2"]] },
  code: `void setup() {
  Serial.begin(9600);
}

void loop() {
  float celsius = analogRead(A0) * 500.0 / 1023.0;   // 5V = 500 °C worth of 10 mV steps
  Serial.print("Temperature: ");
  Serial.print(celsius);
  Serial.println(" C");
  delay(500);
}`,
  test: ["Press Run, select the LM35 and drag its Temperature slider: the Serial Monitor follows it."],
  how: ["analogRead × 5V / 1023 = volts; × 100 = °C. Together that's × 500 / 1023."],
  challenge: "Show the temperature on an LCD.",
});

// ------------------------------------------------------------------ Modules
const LCD_PARALLEL = (tag, cols, rows) => add({
  tag,
  what: `A ${cols}×${rows} character LCD, wired in 4-bit mode: RS, E and D4-D7 to Arduino pins, VSS/RW/K to GND, VDD/A to 5V. The LiquidCrystal library prints text on it.`,
  circuit: { components: [UNO(30, 300), ["lcd", tag, 300, 20]],
    wires: [["lcd", "RS", "uno", "12"], ["lcd", "E", "uno", "11"], ["lcd", "D4", "uno", "5"], ["lcd", "D5", "uno", "4"], ["lcd", "D6", "uno", "3"], ["lcd", "D7", "uno", "2"],
      ["lcd", "VSS", "uno", "GND.1"], ["lcd", "RW", "uno", "GND.1"], ["lcd", "K", "uno", "GND.1"], ["lcd", "VDD", "uno", "5V"], ["lcd", "A", "uno", "5V"]] },
  code: `#include <LiquidCrystal.h>
LiquidCrystal lcd(12, 11, 5, 4, 3, 2);   // RS, E, D4, D5, D6, D7

void setup() {
  lcd.begin(${cols}, ${rows});
  lcd.setCursor(0, 0);          // column 0, first row
  lcd.print("Hello, world!");
}

void loop() {
  lcd.setCursor(0, 1);          // column 0, second row
  lcd.print("Seconds: ");
  lcd.setCursor(9, 1);
  lcd.print(millis() / 1000);
  delay(200);
}`,
  test: ["Press Run: the LCD shows Hello, world! and counts seconds on the second line."],
  how: ["setCursor(column, row) — both start at 0 — chooses where the next print goes."],
  challenge: "Show a sensor reading (like the LM35 temperature) on the second line.",
});
LCD_PARALLEL("wokwi-lcd1602", 16, 2);
LCD_PARALLEL("wokwi-lcd2004", 20, 4);
const LCD_I2C = (tag, cols, rows) => add({
  tag,
  what: `A ${cols}×${rows} LCD with an I2C backpack: only 4 wires — GND, VCC, SDA (A4) and SCL (A5). Address 0x27.`,
  circuit: { components: [UNO(30, 300), ["lcd", tag, 300, 20]],
    wires: [["lcd", "SDA", "uno", "A4"], ["lcd", "SCL", "uno", "A5"], ["lcd", "VCC", "uno", "5V"], ["lcd", "GND", "uno", "GND.2"]] },
  code: `#include <Wire.h>
#include <LiquidCrystal_I2C.h>
LiquidCrystal_I2C lcd(0x27, ${cols}, ${rows});

void setup() {
  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("I2C LCD ready");
}

void loop() {
  lcd.setCursor(0, 1);
  lcd.print("Seconds: ");
  lcd.setCursor(9, 1);
  lcd.print(millis() / 1000);
  delay(200);
}`,
  test: ["Press Run: the LCD shows a title and counts seconds."],
  how: ["I2C shares two wires (SDA, SCL) between many devices — each has its own address."],
  challenge: "Add the DS1307 clock on the same SDA/SCL wires and show the time.",
});
LCD_I2C("wokwi-lcd1602-i2c", 16, 2);
LCD_I2C("wokwi-lcd2004-i2c", 20, 4);
add({
  tag: "wokwi-ssd1306",
  what: "A small 128×64 OLED screen that can draw text, lines and shapes. Wired over I2C: DATA → A4 (SDA), CLK → A5 (SCL), VIN → 5V, GND → GND. Address 0x3C.",
  circuit: { components: [UNO(30, 300), ["oled", "wokwi-ssd1306", 330, 40]],
    wires: [["oled", "DATA", "uno", "A4"], ["oled", "CLK", "uno", "A5"], ["oled", "VIN", "uno", "5V"], ["oled", "GND", "uno", "GND.2"]] },
  code: `#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 oled(128, 64, &Wire, -1);

void setup() {
  oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  oled.setTextColor(SSD1306_WHITE);   // must be set, or text is invisible
}

void loop() {
  oled.clearDisplay();
  oled.setCursor(0, 0);         // x, y in pixels
  oled.print("Hello!");
  oled.setCursor(0, 20);
  oled.print("Seconds:");
  oled.setCursor(60, 20);
  oled.print(millis() / 1000);
  oled.display();               // nothing shows until display()
  delay(100);
}`,
  test: ["Press Run: the OLED shows Hello! and counts seconds."],
  how: ["Drawing happens in memory; display() sends it to the screen.", "setTextColor(SSD1306_WHITE) is needed once: the library starts with no text colour, so print() would draw nothing."],
  challenge: "Draw a bouncing ball with fillCircle().",
});
add({
  tag: "wokwi-hx711",
  what: "The HX711 reads a load cell (a weighing sensor). In this simulator it always reports the same fixed reading — enough to practise the wiring and code.",
  circuit: { components: [UNO(30, 320), ["hx", "wokwi-hx711", 330, 20]],
    wires: [["hx", "DT", "uno", "3"], ["hx", "SCK", "uno", "2"], ["hx", "VCC", "uno", "5V"], ["hx", "GND", "uno", "GND.2"]] },
  code: `#include <HX711.h>
HX711 scale;

void setup() {
  Serial.begin(9600);
  scale.begin(3, 2);   // DT, SCK
}

void loop() {
  Serial.print("Raw reading: ");
  Serial.println(scale.read());
  delay(500);
}`,
  test: ["Press Run: the Serial Monitor prints the load cell's raw reading."],
  how: ["A real scale subtracts an empty reading (tare) and divides by a calibration number."],
  challenge: "Use scale.tare() in setup and print get_units() instead.",
});
add({
  tag: "wokwi-ds1307",
  what: "A real-time clock keeps the date and time. Wired over I2C (SDA → A4, SCL → A5).",
  circuit: { components: [UNO(30, 300), ["rtc", "wokwi-ds1307", 340, 60]],
    wires: [["rtc", "SDA", "uno", "A4"], ["rtc", "SCL", "uno", "A5"], ["rtc", "5V", "uno", "5V"], ["rtc", "GND", "uno", "GND.2"]] },
  code: `#include <RTClib.h>
RTC_DS1307 rtc;

void setup() {
  Serial.begin(9600);
  rtc.begin();
}

void loop() {
  Serial.print(rtc.now().hour());   Serial.print(":");
  Serial.print(rtc.now().minute()); Serial.print(":");
  Serial.println(rtc.now().second());
  delay(1000);
}`,
  test: ["Press Run: the current time prints every second."],
  how: ["rtc.now() reads the clock; .hour(), .minute(), .second(), .day(), .month() and .year() pick one part of it."],
  challenge: "Show the time on an I2C LCD and add leading zeros (09:05:03).",
});
add({
  tag: "wokwi-mpu6050",
  what: "The MPU6050 measures tilt and movement (accelerometer + gyroscope) over I2C. In this simulator it reports lying flat and still: Z ≈ 9.8 m/s², the rest 0.",
  circuit: { components: [UNO(30, 300), ["mpu", "wokwi-mpu6050", 340, 60]],
    wires: [["mpu", "SDA", "uno", "A4"], ["mpu", "SCL", "uno", "A5"], ["mpu", "VCC", "uno", "5V"], ["mpu", "GND", "uno", "GND.2"]] },
  code: `#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <Wire.h>
Adafruit_MPU6050 mpu;

void setup() {
  Serial.begin(9600);
  mpu.begin();
}

void loop() {
  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);
  Serial.print("Accel X/Y/Z: ");
  Serial.print(a.acceleration.x); Serial.print(" ");
  Serial.print(a.acceleration.y); Serial.print(" ");
  Serial.println(a.acceleration.z);
  delay(500);
}`,
  test: ["Press Run: it prints about 0, 0, 9.8 — gravity pulling straight down on a flat sensor."],
  how: ["getEvent() fills three structures: acceleration, rotation (gyro) and temperature."],
  challenge: "Print LEVEL when X and Y are both close to 0.",
});
add({
  tag: "wokwi-ir-receiver",
  what: "An IR receiver picks up remote-control signals. DAT → a pin; the IRremote library decodes the button code.",
  circuit: { components: [UNO(), ["ir", "wokwi-ir-receiver", 240, 50]],
    wires: [["ir", "DAT", "uno", "2"], ["ir", "VCC", "uno", "5V"], ["ir", "GND", "uno", "GND.1"]] },
  code: `#include <IRremote.hpp>

void setup() {
  Serial.begin(9600);
  IrReceiver.begin(2, DISABLE_LED_FEEDBACK);
  Serial.println("Waiting for a remote...");
}

void loop() {
  if (IrReceiver.decode()) {
    Serial.print("Button code: ");
    Serial.println(IrReceiver.decodedIRData.command);
    IrReceiver.resume();   // ready for the next one
  }
}`,
  test: ["Press Run, select the IR receiver and press Send NEC Code on its toolbar: the code appears in the Serial Monitor."],
  how: ["decode() is true when a full signal arrived; resume() listens again."],
  challenge: "Turn an LED on for one code and off for another.",
});
add({
  tag: "wokwi-ir-remote",
  what: "A picture of an IR remote control. It has no pins, so it can't be wired; to send a remote signal, use the IR Receiver's Send NEC Code button.",
  circuit: { components: [UNO(), ["rem", "wokwi-ir-remote", 360, 0], ["ir", "wokwi-ir-receiver", 240, 50]],
    wires: [["ir", "DAT", "uno", "2"], ["ir", "VCC", "uno", "5V"], ["ir", "GND", "uno", "GND.1"]] },
  code: `#include <IRremote.hpp>

void setup() {
  Serial.begin(9600);
  IrReceiver.begin(2, DISABLE_LED_FEEDBACK);
}

void loop() {
  if (IrReceiver.decode()) {
    Serial.println(IrReceiver.decodedIRData.command);
    IrReceiver.resume();
  }
}`,
  test: ["Select the IR receiver and press Send NEC Code."],
  how: ["Same code as the IR Receiver tutorial."],
  challenge: "See the IR Receiver tutorial.",
});
add({
  tag: "wokwi-microsd-card",
  what: "A microSD card module stores files, using SPI: CS → 10, DI → 11 (MOSI), DO → 12 (MISO), SCK → 13. In the simulator the card starts (SD.begin works) but files can't be saved yet.",
  circuit: { components: [UNO(30, 300), ["sd", "wokwi-microsd-card", 340, 60]],
    wires: [["sd", "CS", "uno", "10"], ["sd", "DI", "uno", "11"], ["sd", "DO", "uno", "12"], ["sd", "SCK", "uno", "13"], ["sd", "VCC", "uno", "5V"], ["sd", "GND", "uno", "GND.2"]] },
  code: `#include <SD.h>

void setup() {
  Serial.begin(9600);
  if (SD.begin(10)) Serial.println("SD card ready");
  else Serial.println("No SD card");
}

void loop() {
}`,
  test: ["Press Run: the Serial Monitor says SD card ready."],
  how: ["SD.begin(CS pin) starts the card. On a real board you would then use SD.open(\"log.txt\", FILE_WRITE)."],
  challenge: "On a real board: log a sensor reading to a file every second.",
});
add({
  tag: "wokwi-ili9341",
  what: "A 240×320 colour TFT screen over SPI: CS → 10, D/C → 9, MOSI → 11, SCK → 13, MISO → 12, RST and LED → 5V.",
  circuit: { components: [UNO(30, 300), ["tft", "wokwi-ili9341", 380, 10]],
    wires: [["tft", "CS", "uno", "10"], ["tft", "D/C", "uno", "9"], ["tft", "MOSI", "uno", "11"], ["tft", "SCK", "uno", "13"], ["tft", "MISO", "uno", "12"],
      ["tft", "RST", "uno", "5V"], ["tft", "LED", "uno", "5V"], ["tft", "VCC", "uno", "5V"], ["tft", "GND", "uno", "GND.2"]] },
  code: `#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>
Adafruit_ILI9341 tft(10, 9);   // CS, D/C

void setup() {
  tft.begin();
  tft.fillScreen(ILI9341_BLUE);
  tft.setTextSize(3);
  tft.setCursor(20, 40);
  tft.setTextColor(ILI9341_WHITE);
  tft.print("Hello!");
  tft.fillCircle(120, 200, 50, ILI9341_ORANGE);
}

void loop() {
}`,
  test: ["Press Run: the screen turns blue with Hello! and an orange circle."],
  how: ["Same drawing functions as the OLED (Adafruit GFX), but in colour and no display() needed."],
  challenge: "Draw a bar chart of a potentiometer reading.",
});

// ------------------------------------------------------------------ assemble
const byTag = Object.fromEntries(T.map((t) => [t.tag, t]));
const tutorials = CATALOG.map((c) => byTag[c.tag] && { ...byTag[c.tag], label: c.label, category: c.category, simulated: c.simulated, note: c.note || "" }).filter(Boolean);

// Same wire-colour convention as the lab (arduinoLab.js autoWireColor):
// black = GND, red = power, yellow = motor/switched, green = analog/I2C,
// blue = digital signal.
function pinRole(pin, tag) {
  const p = String(pin || "");
  if (p === "VSS") return tag === "custom-l293d" ? "power" : "gnd";
  if (p === "K" && /lcd/.test(tag || "")) return "gnd";
  if (/^GND|^-$|\.G$|^G$/i.test(p)) return "gnd";
  if (/^(5V|3\.3V|3V3|VIN|VCC|VDD|V\+|\+|\+5V|\+12V|\+VS|VS|IOREF)$|\.V$/i.test(p)) return "power";
  if (/^(OUT\d|M\+|M-|NO|NC|COM|COIL\d?)$/i.test(p)) return "load";
  if (/^A\d$|SDA|SCL|\.S$|^AO$/i.test(p)) return "analog";
  return "signal";
}
const WIRE = { gnd: ["#111827", "black"], power: ["#e5352b", "red"], load: ["#f1c40f", "yellow"], analog: ["#2ecc71", "green"], signal: ["#3498db", "blue"] };
function wireColor(pa, ta, pb, tb) {
  const r = [pinRole(pa, ta), pinRole(pb, tb)];
  return WIRE[["gnd", "power", "load", "analog"].find((k) => r.includes(k)) || "signal"];
}

// Human-readable wiring list: "LED A (long leg / +) → Arduino 13".
const PIN_HINTS = { A: "long leg / +", C: "short leg / −" };
function wiringRows(t) {
  const tagOf = Object.fromEntries(t.circuit.components.map(([id, tag]) => [id, tag]));
  const names = Object.fromEntries(t.circuit.components.map(([id, tag]) => [id, ((CATALOG.find((c) => c.tag === tag) || {}).label || tag).replace(/\s*\(.*\)$/, "")]));
  const fmt = (id, rawPin) => {
    const pin = String(rawPin).replace(/^GND\.\d$/, "GND");
    if (tagOf[id] === "wokwi-arduino-uno" || tagOf[id] === "wokwi-arduino-nano") return `Arduino ${pin}`;
    if (tagOf[id] === "custom-breadboard") return `Breadboard hole ${pin}`;
    const hint = pin in PIN_HINTS && /^wokwi-led$/.test(tagOf[id]) ? ` (${PIN_HINTS[pin]})` : "";
    return `${names[id]} ${pin}${hint}`;
  };
  return t.circuit.wires.map(([a, ap, b, bp]) => {
    const [hex, name] = wireColor(ap, tagOf[a], bp, tagOf[b]);
    return { from: fmt(a, ap), to: fmt(b, bp), color: hex, colorName: name };
  });
}

// Circuit in the lab's own project format (restoreCircuit), for "Load into my project".
function labCircuit(t) {
  return {
    snaps: t.circuit.snaps || [],
    components: t.circuit.components.map(([id, tag, x, y, extra]) => ({ id, tag, x, y, ...(extra || {}) })),
    wires: t.circuit.wires.map(([a, ap, b, bp], i) => ({ id: `w${i + 1}`, from: { componentId: a, pin: ap }, to: { componentId: b, pin: bp } })),
    breadboardPlacements: [],
    model3d: null,
  };
}

module.exports = { tutorials, byTag: Object.fromEntries(tutorials.map((t) => [t.tag, t])), wiringRows, labCircuit, CATEGORY_ORDER: ["Boards", "Prototyping", "Output", "Input", "Sensors", "Actuators", "Modules"] };

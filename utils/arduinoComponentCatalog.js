// Shared Arduino Lab component allowlist (moved out of
// controllers/adminArduinoComponentController.js so the Labs user guide —
// docs/labsDocsContent.js, served at /labs/docs and built into the Word guide —
// lists exactly the parts admin can add, with the same honest
// simulated / visual-only notes).
//
// See the long comment in adminArduinoComponentController.js for why this is
// a fixed allowlist and which boards are deliberately excluded.
module.exports = [
  // --- Boards -----------------------------------------------------------
  { tag: "wokwi-arduino-uno", label: "Arduino Uno", category: "Boards", simulated: true },
  { tag: "wokwi-arduino-nano", label: "Arduino Nano", category: "Boards", simulated: true },

  // --- Prototyping --------------------------------------------------------
  { tag: "custom-breadboard", label: "Breadboard", category: "Prototyping", simulated: true },
  // Genuinely passive — this simulator doesn't model current/voltage limiting.
  { tag: "wokwi-resistor", label: "Resistor", category: "Prototyping", simulated: true },

  // --- Output -------------------------------------------------------------
  { tag: "wokwi-led", label: "LED", category: "Output", simulated: true },
  { tag: "wokwi-rgb-led", label: "RGB LED", category: "Output", simulated: true },
  { tag: "wokwi-buzzer", label: "Buzzer", category: "Output", simulated: true },
  { tag: "wokwi-servo", label: "Servo Motor", category: "Output", simulated: true },
  { tag: "wokwi-led-bar-graph", label: "LED Bar Graph", category: "Output", simulated: true },
  { tag: "wokwi-7segment", label: "7-Segment Display", category: "Output", simulated: true },
  { tag: "wokwi-neopixel", label: "NeoPixel LED", category: "Output", simulated: true },
  { tag: "wokwi-neopixel-matrix", label: "NeoPixel Matrix", category: "Output", simulated: true },
  { tag: "wokwi-led-ring", label: "NeoPixel Ring", category: "Output", simulated: true },

  // --- Input ----------------------------------------------------------------
  { tag: "wokwi-pushbutton", label: "Push Button", category: "Input", simulated: true },
  { tag: "wokwi-pushbutton-6mm", label: "Push Button (6mm)", category: "Input", simulated: true },
  { tag: "wokwi-slide-switch", label: "Slide Switch", category: "Input", simulated: true },
  { tag: "wokwi-potentiometer", label: "Potentiometer", category: "Input", simulated: true },
  { tag: "wokwi-slide-potentiometer", label: "Slide Potentiometer", category: "Input", simulated: true },
  { tag: "wokwi-dip-switch-8", label: "DIP Switch (8-way)", category: "Input", simulated: true },
  { tag: "wokwi-analog-joystick", label: "Analog Joystick", category: "Input", simulated: true },
  {
    tag: "wokwi-tilt-switch",
    label: "Tilt Switch",
    category: "Input",
    simulated: true,
    note: "No built-in interactive control (no way to physically tilt it in the browser) — select it on the canvas to toggle its state from the selection toolbar instead.",
  },
  { tag: "wokwi-ky-040", label: "Rotary Encoder", category: "Input", simulated: true },
  { tag: "wokwi-membrane-keypad", label: "Membrane Keypad", category: "Input", simulated: true },
  {
    tag: "wokwi-rotary-dialer",
    label: "Rotary Dialer",
    category: "Input",
    simulated: true,
    note: "Real pulse-dial protocol — click a digit on the dial itself (no toolbar control needed) to send that many real pulses on the PULSE pin, DIAL held low the whole time.",
  },

  // --- Sensors --------------------------------------------------------------
  { tag: "wokwi-photoresistor-sensor", label: "Light Sensor", category: "Sensors", simulated: true },
  { tag: "wokwi-ntc-temperature-sensor", label: "Temperature Sensor (NTC)", category: "Sensors", simulated: true },
  {
    tag: "wokwi-dht22",
    label: "DHT22",
    category: "Sensors",
    simulated: false,
    note: "Visual/wireable only — a real single-wire protocol attempt exists in code but doesn't interoperate with the DHT sensor library correctly yet (dht.readTemperature()/readHumidity() still return NaN).",
  },
  {
    tag: "wokwi-pir-motion-sensor",
    label: "PIR Motion Sensor",
    category: "Sensors",
    simulated: true,
    note: "No built-in interactive control — select it on the canvas to toggle motion detected/idle from the selection toolbar instead.",
  },
  {
    tag: "wokwi-flame-sensor",
    label: "Flame Sensor",
    category: "Sensors",
    simulated: true,
    note: "No built-in interactive control — select it on the canvas to toggle flame detected/idle from the selection toolbar instead.",
  },
  {
    tag: "wokwi-gas-sensor",
    label: "Gas Sensor",
    category: "Sensors",
    simulated: true,
    note: "No built-in interactive control — select it on the canvas to toggle gas detected/idle from the selection toolbar instead.",
  },
  {
    tag: "wokwi-small-sound-sensor",
    label: "Sound Sensor (Small)",
    category: "Sensors",
    simulated: true,
    note: "No built-in interactive control — select it on the canvas to toggle sound detected/idle from the selection toolbar instead.",
  },
  {
    tag: "wokwi-big-sound-sensor",
    label: "Sound Sensor (Large)",
    category: "Sensors",
    simulated: true,
    note: "No built-in interactive control — select it on the canvas to toggle sound detected/idle from the selection toolbar instead.",
  },
  {
    tag: "wokwi-heart-beat-sensor",
    label: "Heart Rate Sensor",
    category: "Sensors",
    simulated: true,
    note: "No built-in interactive control — select it on the canvas to toggle pulse detected/idle from the selection toolbar instead.",
  },
  { tag: "wokwi-hc-sr04", label: "Ultrasonic Distance Sensor", category: "Sensors", simulated: true },

  // --- Actuators --------------------------------------------------------------
  {
    tag: "wokwi-ks2e-m-dc5",
    label: "Relay Module",
    category: "Actuators",
    simulated: true,
    note: "Coil on/off is real (driving COIL1/COIL2 high energizes that relay, shown as a glow) — switching what its NO/NC/P pins are electrically connected to mid-run isn't modeled, since this app's wiring is computed once when a sketch starts running.",
  },
  { tag: "wokwi-stepper-motor", label: "Stepper Motor", category: "Actuators", simulated: true },
  { tag: "wokwi-biaxial-stepper", label: "Biaxial Stepper Motor", category: "Actuators", simulated: true },

  // --- Modules (I2C/SPI displays, storage, RF) ---------------------------
  {
    tag: "wokwi-lcd1602",
    label: "LCD Display (16x2)",
    category: "Modules",
    simulated: true,
    note: "Real parallel HD44780 protocol — shows actual text a sketch writes via the standard LiquidCrystal library (4-bit wiring: RS/E/D4-D7).",
  },
  {
    tag: "wokwi-lcd2004",
    label: "LCD Display (20x4)",
    category: "Modules",
    simulated: true,
    note: "Real parallel HD44780 protocol — shows actual text a sketch writes via the standard LiquidCrystal library (4-bit wiring: RS/E/D4-D7).",
  },
  // "-i2c" is a synthetic tag placeComponent() maps to the real element + its
  // `pins` attribute (see SYNTHETIC_COMPONENT_VARIANTS in arduinoLab.js).
  {
    tag: "wokwi-lcd1602-i2c",
    label: "LCD Display (16x2, I2C)",
    category: "Modules",
    simulated: true,
    note: "Real PCF8574-backpack HD44780 protocol over I2C — shows actual text a sketch writes via the LiquidCrystal_I2C library (4-pin wiring: GND/VCC/SDA/SCL, fixed address 0x27).",
  },
  {
    tag: "wokwi-lcd2004-i2c",
    label: "LCD Display (20x4, I2C)",
    category: "Modules",
    simulated: true,
    note: "Real PCF8574-backpack HD44780 protocol over I2C — shows actual text a sketch writes via the LiquidCrystal_I2C library (4-pin wiring: GND/VCC/SDA/SCL, fixed address 0x27).",
  },
  {
    tag: "wokwi-ssd1306",
    label: "OLED Display (SSD1306)",
    category: "Modules",
    simulated: true,
    note: "Real command/pixel protocol over I2C — draws whatever a sketch actually sends (text, shapes, etc.); the SSD1306 status/read-back path isn't modeled, but nothing common needs it.",
  },
  {
    tag: "wokwi-hx711",
    label: "Load Cell Amplifier (HX711)",
    category: "Modules",
    simulated: true,
    note: "No built-in interactive control — reports a fixed real 24-bit reading over the actual bit-banged protocol, not adjustable yet.",
  },
  {
    tag: "wokwi-ds1307",
    label: "Real-Time Clock (DS1307)",
    category: "Modules",
    simulated: true,
    note: "Runs a real live clock over I2C — reads back the actual current time by default, and honors rtc.adjust() to set it.",
  },
  {
    tag: "wokwi-mpu6050",
    label: "Accelerometer/Gyroscope (MPU6050)",
    category: "Modules",
    simulated: true,
    note: "No built-in interactive control — reports a fixed real I2C reading (level and still: accel Z = +1g, everything else zero).",
  },
  {
    tag: "wokwi-ir-receiver",
    label: "IR Receiver",
    category: "Modules",
    simulated: true,
    note: "Real NEC infrared protocol over the actual IRremote library — select it, then use the toolbar's \"Send NEC Code\" button to transmit a fixed address/command your sketch can decode.",
  },
  {
    tag: "wokwi-ir-remote",
    label: "IR Remote Control",
    category: "Modules",
    simulated: false,
    note: "Visual only — this part has no pins in @wokwi/elements at all, so it can't be wired to anything. Use the IR Receiver above (with its \"Send NEC Code\" button) to simulate a signal instead.",
  },
  {
    tag: "wokwi-microsd-card",
    label: "MicroSD Card Module",
    category: "Modules",
    simulated: true,
    note: "Real SPI init handshake and a genuinely valid, empty FAT16 volume — SD.begin() actually succeeds. File storage isn't modeled yet: reading/creating files will fail (cleanly, not hang), since the card has no real data on it.",
  },
  {
    tag: "wokwi-ili9341",
    label: "TFT Display (ILI9341)",
    category: "Modules",
    simulated: true,
    note: "Real command/GRAM protocol over hardware SPI — draws whatever a sketch actually sends via the standard Adafruit_GFX/ILI9341 libraries; orientation and secondary features (scrolling, color-invert, sleep) aren't modeled.",
  },
];

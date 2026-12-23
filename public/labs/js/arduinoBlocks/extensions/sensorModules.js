// Sensor Modules extension — IR obstacle, line tracker, touch, hall,
// soil moisture, water level, LM35. Sugar over digitalRead/analogRead with
// each module's real polarity built in (IR/hall are active-LOW).

const SENSOR_DIGITAL = [
  ["IR obstacle detected", "IR"],
  ["line sensor sees black", "LINE"],
  ["touch sensor touched", "TOUCH"],
  ["magnet near hall sensor", "HALL"],
];
const SENSOR_ACTIVE_LOW = { IR: true, HALL: true };

Blockly.Blocks["sensor_module_digital"] = {
  init: function () {
    this.appendDummyInput()
      .appendField(new Blockly.FieldDropdown(SENSOR_DIGITAL), "KIND")
      .appendField("on pin")
      .appendField(new Blockly.FieldDropdown(ARDUINO_PIN_OPTIONS), "PIN");
    this.setOutput(true, "Boolean");
    this.setColour("#00897B");
    this.setTooltip("True when the sensor module detects something. IR and hall modules pull their OUT pin LOW when they detect — this block handles that for you.");
  },
};

cppGenerator.forBlock["sensor_module_digital"] = function (block) {
  const kind = block.getFieldValue("KIND");
  const pin = normalizePin(block.getFieldValue("PIN"));
  cppGenerator.setups_["sensor_pin_" + pin] = `pinMode(${pin}, INPUT);`;
  return [`(digitalRead(${pin}) == ${SENSOR_ACTIVE_LOW[kind] ? "LOW" : "HIGH"})`, Order.ATOMIC];
};

const SENSOR_ANALOG_PINS = [["A0", "A0"], ["A1", "A1"], ["A2", "A2"], ["A3", "A3"], ["A4", "A4"], ["A5", "A5"]];

Blockly.Blocks["sensor_module_analog"] = {
  init: function () {
    this.appendDummyInput()
      .appendField(new Blockly.FieldDropdown([
        ["soil moisture %", "SOIL"],
        ["water level %", "WATER"],
        ["LM35 temperature °C", "LM35"],
      ]), "KIND")
      .appendField("on pin")
      .appendField(new Blockly.FieldDropdown(SENSOR_ANALOG_PINS), "PIN");
    this.setOutput(true, "Number");
    this.setColour("#00897B");
    this.setTooltip("Reads an analog sensor module and converts it to a friendly number.");
  },
};

cppGenerator.forBlock["sensor_module_analog"] = function (block) {
  const kind = block.getFieldValue("KIND");
  const pin = block.getFieldValue("PIN");
  if (kind === "LM35") return [`(analogRead(${pin}) * 500.0 / 1023.0)`, Order.ATOMIC];
  // Soil probe: dry ≈ 5V (1023), soaked ≈ 1.5V (~307).
  if (kind === "SOIL") return [`constrain(map(analogRead(${pin}), 1023, 307, 0, 100), 0, 100)`, Order.ATOMIC];
  // Water level: full ≈ 3.4V (~696).
  return [`constrain(map(analogRead(${pin}), 0, 696, 0, 100), 0, 100)`, Order.ATOMIC];
};

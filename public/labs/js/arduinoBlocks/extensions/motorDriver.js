// Motor Driver extension (L298N module / L293D chip) — sugar over
// pinMode/digitalWrite/analogWrite. The simulator really spins the DC gear
// motor from these pins (bindPoweredParts in arduinoLab.js).

Blockly.Blocks["motor_driver_setup"] = {
  init: function () {
    this.appendDummyInput()
      .appendField("motor")
      .appendField(new Blockly.FieldDropdown([["A", "A"], ["B", "B"]]), "M")
      .appendField("IN pins")
      .appendField(new Blockly.FieldDropdown(ARDUINO_PIN_OPTIONS), "IN1")
      .appendField(new Blockly.FieldDropdown(ARDUINO_PIN_OPTIONS), "IN2")
      .appendField("speed (EN) pin")
      .appendField(new Blockly.FieldDropdown(ARDUINO_PIN_OPTIONS), "EN");
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour("#E65100");
    this.setTooltip("Tell the program which pins drive motor A or B on an L298N / L293D. Pick a ~PWM pin (3, 5, 6, 9, 10, 11) for EN to control speed.");
  },
  // analogWrite on a non-PWM pin just writes HIGH (value ≥ 128) or LOW —
  // so a speed under 128 leaves that motor switched OFF. Warn on the block.
  onchange: function () {
    if (!this.workspace || this.isInFlyout) return;
    const en = this.getFieldValue("EN");
    this.setWarningText(["3", "5", "6", "9", "10", "11"].includes(en) ? null
      : "Pin " + en + " can't do speed (PWM). Use 3, 5, 6, 9, 10 or 11 for EN — otherwise any speed below 128 turns this motor OFF.");
  },
};

cppGenerator.forBlock["motor_driver_setup"] = function (block) {
  const m = block.getFieldValue("M");
  const in1 = normalizePin(block.getFieldValue("IN1"));
  const in2 = normalizePin(block.getFieldValue("IN2"));
  const en = normalizePin(block.getFieldValue("EN"));
  cppGenerator.definitions_["motor_pins_" + m] =
    `const int MOTOR_${m}_IN1 = ${in1};\nconst int MOTOR_${m}_IN2 = ${in2};\nconst int MOTOR_${m}_EN = ${en};`;
  cppGenerator.definitions_["motor_fn"] =
    "void motorRun(int in1, int in2, int en, int dir, int speed) {\n" +
    "  digitalWrite(in1, dir > 0 ? HIGH : LOW);\n" +
    "  digitalWrite(in2, dir < 0 ? HIGH : LOW);\n" +
    "  analogWrite(en, dir == 0 ? 0 : speed);\n" +
    "}";
  return `pinMode(MOTOR_${m}_IN1, OUTPUT);\npinMode(MOTOR_${m}_IN2, OUTPUT);\npinMode(MOTOR_${m}_EN, OUTPUT);\n`;
};

Blockly.Blocks["motor_driver_run"] = {
  init: function () {
    this.appendValueInput("SPEED")
      .setCheck("Number")
      .appendField("run motor")
      .appendField(new Blockly.FieldDropdown([["A", "A"], ["B", "B"]]), "M")
      .appendField(new Blockly.FieldDropdown([["forward", "1"], ["backward", "-1"]]), "DIR")
      .appendField("at speed (0-255)");
    this.setInputsInline(true);
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour("#E65100");
    this.setTooltip("Spin the motor. Needs a 'motor ... IN pins' block first (in setup).");
  },
};

cppGenerator.forBlock["motor_driver_run"] = function (block) {
  const m = block.getFieldValue("M");
  const dir = block.getFieldValue("DIR");
  const speed = cppGenerator.valueToCode(block, "SPEED", Order.ATOMIC) || "255";
  return `motorRun(MOTOR_${m}_IN1, MOTOR_${m}_IN2, MOTOR_${m}_EN, ${dir}, ${speed});\n`;
};

Blockly.Blocks["motor_driver_stop"] = {
  init: function () {
    this.appendDummyInput()
      .appendField("stop motor")
      .appendField(new Blockly.FieldDropdown([["A", "A"], ["B", "B"], ["A and B", "AB"]]), "M");
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour("#E65100");
    this.setTooltip("Stop the motor(s).");
  },
};

cppGenerator.forBlock["motor_driver_stop"] = function (block) {
  const m = block.getFieldValue("M");
  return m.split("").map((x) => `motorRun(MOTOR_${x}_IN1, MOTOR_${x}_IN2, MOTOR_${x}_EN, 0, 0);\n`).join("");
};

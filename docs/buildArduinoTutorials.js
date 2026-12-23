// Generates docs/jkthub-arduino-component-tutorials.docx — one tutorial per
// Arduino Lab component: what it is, circuit picture, colour-coded wiring
// table, code, how to test it in the simulator, how the code works and a
// challenge. Content: docs/arduinoTutorials.js (shared with the
// /labs/arduino/tutorials pages and the lab's 📘 popup). Pictures:
// public/labs/docs-img/tutorials (node docs/captureLabScreenshots.js tutorials).
// Do not hand-edit the .docx — edit the content and re-run this script.

const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell,
  WidthType, ShadingType, BorderStyle, VerticalAlign, LevelFormat, PageBreak, Header, Footer,
  PageNumber, InternalHyperlink, Bookmark, ImageRun,
} = require("docx");
const T = require("./arduinoTutorials");

const BRAND = "A17807";
const BRAND_DARK = "4C3802";
const LIGHT = "F4F1EA";
const WHITE = "FFFFFF";
const DARK_TEXT = "2B2B2B";
const MUTED = "666666";
const FULL_WIDTH = 10080;
const IMG_DIR = path.join(__dirname, "..", "public", "labs", "docs-img", "tutorials");

const run = (text, o = {}) => new TextRun({ text, size: 21, ...o });
const para = (children, o = {}) => new Paragraph({ children, spacing: { after: 120, line: 300 }, ...o });
const bm = (tag) => "tut_" + tag.replace(/[^a-zA-Z0-9_]/g, "_");

function jpegSize(buf) {
  for (let i = 2; i < buf.length - 9;) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { w: 1000, h: 700 };
}
function picture(t) {
  const file = path.join(IMG_DIR, t.tag + ".jpg");
  if (!fs.existsSync(file)) return [];
  const data = fs.readFileSync(file);
  const { w, h } = jpegSize(data);
  const k = Math.min(620 / w, 420 / h, 1);
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 80, after: 40 }, keepNext: true,
      children: [new ImageRun({ type: "jpg", data, transformation: { width: Math.round(w * k), height: Math.round(h * k) }, altText: { title: t.label, description: t.label + " wired to an Arduino", name: t.tag } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [run("The finished circuit, running in the Arduino Lab.", { italics: true, color: MUTED, size: 18 })] }),
  ];
}

// The tutorial code as blocks (Text → Blocks), captured by
// captureLabScreenshots.js "tutorialblocks". Tall pictures are scaled to fit a page.
function blocksPicture(t) {
  const file = path.join(IMG_DIR, t.tag + "-blocks.jpg");
  if (!fs.existsSync(file)) return [];
  const data = fs.readFileSync(file);
  const { w, h } = jpegSize(data);
  const k = Math.min(560 / w, 760 / h, 0.6);
  return [
    new Paragraph({ spacing: { before: 160, after: 60 }, keepNext: true, children: [run("The same code as blocks", { bold: true, color: BRAND })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, keepNext: true,
      children: [new ImageRun({ type: "jpg", data, transformation: { width: Math.round(w * k), height: Math.round(h * k) }, altText: { title: t.label + " blocks", description: t.label + " code as blocks", name: t.tag + "-blocks" } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [run("In the lab: 🧩 Load as blocks. Grey blocks hold C++ that has no block (library calls, arrays…), written exactly as in the text code.", { italics: true, color: MUTED, size: 18 })] }),
  ];
}

function cell(children, { width, fill, header } = {}) {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    verticalAlign: VerticalAlign.CENTER,
    shading: fill ? { type: ShadingType.CLEAR, color: "auto", fill } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: [new Paragraph({ children: typeof children === "string" ? [new TextRun({ text: children, bold: !!header, color: header ? WHITE : DARK_TEXT, size: 19 })] : children })],
  });
}
function wiringTable(t) {
  const rows = T.wiringRows(t);
  if (!rows.length) return [];
  const widths = [1700, 4190, FULL_WIDTH - 5890];
  return [
    new Paragraph({ heading: HeadingLevel.HEADING_3, children: [run("1. Wire it")] }),
    new Table({
      width: { size: FULL_WIDTH, type: WidthType.DXA },
      columnWidths: widths,
      rows: [
        new TableRow({ tableHeader: true, children: ["Wire", "From", "To"].map((h, i) => cell(h, { width: widths[i], fill: BRAND, header: true })) }),
        ...rows.map((r, i) => new TableRow({ cantSplit: true, children: [
          cell([new TextRun({ text: "▬▬ ", color: r.color.replace("#", ""), bold: true, size: 22 }), new TextRun({ text: r.colorName, size: 19 })], { width: widths[0], fill: i % 2 ? LIGHT : undefined }),
          cell(r.from, { width: widths[1], fill: i % 2 ? LIGHT : undefined }),
          cell(r.to, { width: widths[2], fill: i % 2 ? LIGHT : undefined }),
        ] })),
      ],
    }),
  ];
}
function codeBlock(code) {
  return new Table({
    width: { size: FULL_WIDTH, type: WidthType.DXA },
    columnWidths: [FULL_WIDTH],
    rows: [new TableRow({ children: [new TableCell({
      width: { size: FULL_WIDTH, type: WidthType.DXA },
      shading: { type: ShadingType.CLEAR, color: "auto", fill: "1E1E2E" },
      margins: { top: 120, bottom: 120, left: 180, right: 180 },
      children: code.split("\n").map((line) => new Paragraph({ spacing: { after: 0, line: 250 }, children: [new TextRun({ text: line || " ", font: "Consolas", size: 17, color: "E6E6F0" })] })),
    })] })],
  });
}
let listN = 0;
const numbered = [];
function list(items, ordered) {
  const ref = ordered ? "steps" + listN++ : "bullets";
  if (ordered) numbered.push(ref);
  return items.map((s) => new Paragraph({ children: [run(s)], numbering: { reference: ref, level: 0 }, spacing: { after: 70, line: 290 } }));
}
function boxed(label, text, color, fill) {
  return new Table({
    width: { size: FULL_WIDTH, type: WidthType.DXA },
    columnWidths: [FULL_WIDTH],
    borders: { top: { style: BorderStyle.SINGLE, size: 2, color: fill }, bottom: { style: BorderStyle.SINGLE, size: 2, color: fill }, right: { style: BorderStyle.SINGLE, size: 2, color: fill }, left: { style: BorderStyle.SINGLE, size: 24, color } },
    rows: [new TableRow({ children: [new TableCell({ width: { size: FULL_WIDTH, type: WidthType.DXA }, shading: { type: ShadingType.CLEAR, color: "auto", fill }, margins: { top: 100, bottom: 100, left: 200, right: 200 },
      children: [new Paragraph({ children: [run(label + " ", { bold: true, color }), run(text)] })] })] })],
  });
}

function tutorial(t) {
  const n = T.wiringRows(t).length ? 1 : 0;
  return [
    new Paragraph({ heading: HeadingLevel.HEADING_2, pageBreakBefore: true, children: [new Bookmark({ id: bm(t.tag), children: [run(t.label)] })] }),
    para([run(t.category + "   ", { bold: true, color: BRAND, size: 18 }), run(t.simulated ? "Simulated" : "Visual only", { bold: true, color: t.simulated ? "1F7A45" : "A85A14", size: 18 })]),
    para([run(t.what)]),
    ...(t.note && !t.simulated ? [boxed("Note:", t.note, "D9480F", "FDEFE7"), para([])] : []),
    ...picture(t),
    ...wiringTable(t),
    new Paragraph({ heading: HeadingLevel.HEADING_3, children: [run(`${n + 1}. Code it`)] }),
    codeBlock(t.code),
    ...blocksPicture(t),
    new Paragraph({ heading: HeadingLevel.HEADING_3, children: [run(`${n + 2}. Test it in the simulator`)] }),
    ...list(t.test, true),
    new Paragraph({ heading: HeadingLevel.HEADING_3, children: [run("How the code works")] }),
    ...list(t.how, false),
    para([]),
    boxed("🚀 Try this:", t.challenge, "1C7ED6", "E8F2FC"),
  ];
}

const cover = [
  new Paragraph({ spacing: { before: 2400 }, alignment: AlignmentType.CENTER, children: [run("JKT Hub · Arduino Lab", { size: 28, color: BRAND, bold: true })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200, after: 200 }, children: [run("Component Tutorials", { size: 60, bold: true, color: BRAND_DARK })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [run(`How to wire, code and test every one of the ${T.tutorials.length} parts in the Arduino Lab`, { size: 26, color: MUTED })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 600 }, children: [run("Wire colours: black = GND · red = power · yellow = motor / switched · green = analog & I2C · blue = digital signal", { size: 20, color: MUTED })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200 }, children: [run("In the lab: hover a part in the Components list and click 📘 to open its tutorial, then Load into my project.", { size: 20, color: MUTED })] }),
];
const toc = [
  new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [run("Contents")] }),
  ...T.CATEGORY_ORDER.flatMap((cat) => {
    const items = T.tutorials.filter((t) => t.category === cat);
    if (!items.length) return [];
    return [
      new Paragraph({ spacing: { before: 160, after: 60 }, children: [run(cat, { bold: true, color: BRAND })] }),
      ...items.map((t) => new Paragraph({ spacing: { after: 30 }, indent: { left: 360 }, children: [new InternalHyperlink({ anchor: bm(t.tag), children: [run(t.label, { color: "1C5FA8", underline: {} })] })] })),
    ];
  }),
];
const body = T.CATEGORY_ORDER.flatMap((cat) => {
  const items = T.tutorials.filter((t) => t.category === cat);
  if (!items.length) return [];
  return [new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [run(cat)] }), ...items.flatMap(tutorial)];
});

const doc = new Document({
  creator: "JKT Hub",
  title: "Arduino Lab Component Tutorials",
  styles: {
    default: { document: { run: { font: "Calibri", size: 21, color: DARK_TEXT } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 40, color: BRAND_DARK, font: "Calibri" },
        paragraph: { spacing: { before: 200, after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: BRAND, space: 6 } } } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 32, color: BRAND_DARK, font: "Calibri" },
        paragraph: { spacing: { before: 120, after: 100 }, keepNext: true } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 23, color: BRAND, font: "Calibri" },
        paragraph: { spacing: { before: 220, after: 80 }, keepNext: true } },
    ],
  },
  numbering: {
    config: [
      { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } }] },
      ...numbered.map((reference) => ({ reference, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 340 } } } }] })),
    ],
  },
  sections: [{
    properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1080, bottom: 1080, left: 1080, right: 1080 } }, titlePage: true },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "JKT Hub · Arduino Lab Component Tutorials", size: 16, color: MUTED })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ["Page ", PageNumber.CURRENT], size: 16, color: MUTED })] })] }) },
    children: [...cover, ...toc, ...body],
  }],
});

const outPath = path.join(__dirname, "jkthub-arduino-component-tutorials.docx");
Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(outPath, buf);
  console.log("Wrote", outPath, `(${(buf.length / 1024).toFixed(0)} KB)`);
});

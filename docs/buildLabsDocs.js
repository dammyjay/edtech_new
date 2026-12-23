// Generates docs/jkthub-labs-user-guide.docx — the Learning Labs user guide /
// instruction manual, one chapter per lab. The text lives in
// docs/labsDocsContent.js (shared with the /labs/docs web page): edit it
// there and re-run `node docs/buildLabsDocs.js`. Do not hand-edit the .docx.

const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell,
  WidthType, ShadingType, BorderStyle, VerticalAlign, LevelFormat, PageBreak, Header, Footer,
  PageNumber, InternalHyperlink, Bookmark, ImageRun,
} = require("docx");
const content = require("./labsDocsContent");

const BRAND = "A17807";
const BRAND_DARK = "4C3802";
const LIGHT = "F4F1EA";
const WHITE = "FFFFFF";
const DARK_TEXT = "2B2B2B";
const MUTED = "666666";
const FULL_WIDTH = 10080; // US Letter minus 0.75" margins
const CALLOUT = {
  tip: { title: "Tip", color: "1F9D55", fill: "EAF7EF" },
  note: { title: "Note", color: "1C7ED6", fill: "E8F2FC" },
  warn: { title: "Careful", color: "D9480F", fill: "FDEFE7" },
};

const run = (text, o = {}) => new TextRun({ text, size: 21, ...o });
const para = (children, o = {}) => new Paragraph({ children, spacing: { after: 140, line: 300 }, ...o });
const bm = (id) => `lab_${id.replace(/[^a-zA-Z0-9_]/g, "_")}`;

function cell(text, { header = false, width, shade, bold = false } = {}) {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    verticalAlign: VerticalAlign.CENTER,
    shading: header ? { type: ShadingType.CLEAR, color: "auto", fill: BRAND } : shade ? { type: ShadingType.CLEAR, color: "auto", fill: shade } : undefined,
    margins: { top: 70, bottom: 70, left: 100, right: 100 },
    children: [new Paragraph({ children: [new TextRun({ text, bold: header || bold, color: header ? WHITE : DARK_TEXT, size: 19 })] })],
  });
}

function table({ head, rows }) {
  const widths = head.length === 3 ? [2300, 1500, FULL_WIDTH - 3800] : head.length === 2 ? [3000, FULL_WIDTH - 3000] : head.map(() => Math.floor(FULL_WIDTH / head.length));
  // A 3-column table whose middle column is long text (Category / What / Examples) reads better split evenly-ish.
  if (head.length === 3 && rows.some((r) => String(r[1]).length > 40)) widths.splice(0, 3, 2000, 3300, FULL_WIDTH - 5300);
  return new Table({
    width: { size: FULL_WIDTH, type: WidthType.DXA },
    columnWidths: widths,
    rows: [
      new TableRow({ tableHeader: true, children: head.map((h, i) => cell(h, { header: true, width: widths[i] })) }),
      ...rows.map((r, ri) => new TableRow({
        cantSplit: true,
        children: r.map((c, i) => cell(String(c), { width: widths[i], shade: ri % 2 ? LIGHT : undefined, bold: i === 0 })),
      })),
    ],
  });
}

function callout(kind, text) {
  const k = CALLOUT[kind];
  return new Table({
    width: { size: FULL_WIDTH, type: WidthType.DXA },
    columnWidths: [FULL_WIDTH],
    borders: {
      top: { style: BorderStyle.SINGLE, size: 2, color: k.fill },
      bottom: { style: BorderStyle.SINGLE, size: 2, color: k.fill },
      right: { style: BorderStyle.SINGLE, size: 2, color: k.fill },
      left: { style: BorderStyle.SINGLE, size: 24, color: k.color },
    },
    rows: [new TableRow({ children: [new TableCell({
      width: { size: FULL_WIDTH, type: WidthType.DXA },
      shading: { type: ShadingType.CLEAR, color: "auto", fill: k.fill },
      margins: { top: 110, bottom: 110, left: 200, right: 200 },
      children: [new Paragraph({ children: [run(`${k.title}: `, { bold: true, color: k.color }), run(text)] })],
    })] })],
  });
}

// Screenshots live in public/labs/docs-img (shared with the /labs/docs page).
const IMG_DIR = path.join(__dirname, "..", "public", "labs", "docs-img");
function jpegSize(buf) {
  for (let i = 2; i < buf.length - 9;) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { w: 1440, h: 860 };
}
function imageRun(file, maxW, maxH, alt) {
  const data = fs.readFileSync(path.join(IMG_DIR, file));
  const { w, h } = jpegSize(data);
  const k = Math.min(maxW / w, maxH / h, 1);
  return new ImageRun({ type: "jpg", data, transformation: { width: Math.round(w * k), height: Math.round(h * k) }, altText: { title: alt || file, description: alt || "", name: file } });
}
function gallery(b) {
  const IMG_W = 2600, TXT_W = FULL_WIDTH - IMG_W;
  return new Table({
    width: { size: FULL_WIDTH, type: WidthType.DXA },
    columnWidths: [IMG_W, TXT_W],
    rows: b.gallery.map((g, i) => new TableRow({ cantSplit: true, children: [
      new TableCell({ width: { size: IMG_W, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER, shading: { type: ShadingType.CLEAR, color: "auto", fill: "EEF0F3" }, margins: { top: 80, bottom: 80, left: 80, right: 80 },
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [imageRun(g.img, 160, b.wide ? 300 : 120, g.title)] })] }),
      new TableCell({ width: { size: TXT_W, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER, shading: i % 2 ? { type: ShadingType.CLEAR, color: "auto", fill: LIGHT } : undefined, margins: { top: 80, bottom: 80, left: 140, right: 140 },
        children: [new Paragraph({ children: [run(g.title, { bold: true }), ...(g.sub ? [run("   " + g.sub, { color: /visual/i.test(g.sub) ? "A85A14" : "1F7A45", size: 18, bold: true })] : [])] }),
          ...(g.text ? [new Paragraph({ spacing: { before: 60 }, children: [run(g.text, { size: 19 })] })] : [])] }),
    ] })),
  });
}

function figure(b) {
  const data = fs.readFileSync(path.join(IMG_DIR, b.img));
  const { w, h } = jpegSize(data);
  const width = Math.min(640, w); // ~6.7" — the text width
  const out = [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 80, after: 60 }, keepNext: true,
    children: [new ImageRun({ type: "jpg", data, transformation: { width, height: Math.round((h / w) * width) }, altText: { title: b.caption || b.img, description: b.alt || b.caption || "", name: b.img } })] })];
  if (b.caption) out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 }, children: [run(b.caption, { italics: true, color: MUTED, size: 18 })] }));
  return out;
}

let stepsCount = 0;
const stepRefs = [];
function blocksToDocx(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.img) out.push(...figure(b));
    else if (b.p) out.push(para([run(b.p)]));
    else if (b.h) out.push(new Paragraph({ text: b.h, heading: HeadingLevel.HEADING_3 }));
    else if (b.list) {
      for (const item of b.list) {
        const children = Array.isArray(item) ? [run(`${item[0]} — `, { bold: true }), run(item[1])] : [run(item)];
        out.push(new Paragraph({ children, numbering: { reference: "bullets", level: 0 }, spacing: { after: 80, line: 290 } }));
      }
      out.push(new Paragraph({ spacing: { after: 60 }, children: [] }));
    } else if (b.steps) {
      const ref = `steps${++stepsCount}`; // each list restarts at 1
      stepRefs.push(ref);
      for (const st of b.steps) {
        const o = typeof st === "string" ? { s: st } : st;
        out.push(new Paragraph({ children: [run(o.s)], numbering: { reference: ref, level: 0 }, spacing: { after: 80, line: 290 }, keepNext: !!o.img }));
        if (o.img) out.push(new Paragraph({ indent: { left: 720 }, spacing: { after: 160 }, children: [imageRun(o.img, 520, 340, o.s)] }));
      }
      out.push(new Paragraph({ spacing: { after: 60 }, children: [] }));
    } else if (b.gallery) {
      out.push(gallery(b));
      out.push(new Paragraph({ spacing: { after: 160 }, children: [] }));
    } else if (b.table) {
      out.push(table(b.table));
      out.push(new Paragraph({ spacing: { after: 160 }, children: [] }));
    } else {
      const kind = ["tip", "note", "warn"].find((k) => b[k]);
      if (kind) { out.push(callout(kind, b[kind])); out.push(new Paragraph({ spacing: { after: 160 }, children: [] })); }
    }
  }
  return out;
}

function chapter(lab, number) {
  const out = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      pageBreakBefore: true,
      children: [new Bookmark({ id: bm(lab.id), children: [new TextRun(`${number}. ${lab.icon}  ${lab.name}`)] })],
    }),
    para([run(lab.summary, { italics: true, color: MUTED })]),
  ];
  if (lab.open) out.push(para([run("Open it: ", { bold: true }), run(`Labs page → ${lab.name}  (${lab.open})`, { color: MUTED })]));
  lab.sections.forEach((s, i) => {
    out.push(new Paragraph({ text: `${number}.${i + 1}  ${s.title}`, heading: HeadingLevel.HEADING_2 }));
    out.push(...blocksToDocx(s.blocks));
  });
  return out;
}

const chapters = [content.overview, ...content.labs];

const cover = [
  new Paragraph({ spacing: { before: 2400 }, children: [] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "🧪", size: 96 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200, after: 200 }, children: [new TextRun({ text: "Learning Labs", bold: true, size: 64, color: BRAND_DARK })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "User Guide & Instruction Manual", size: 36, color: BRAND })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400 }, children: [new TextRun({ text: content.subtitle, size: 22, color: MUTED, italics: true })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1600 }, children: [new TextRun({ text: `JKT Hub · Updated ${content.updated}`, size: 20, color: MUTED })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Also available online: Labs page → 📘 Lab Docs", size: 20, color: MUTED })] }),
];

const toc = [
  new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, text: "Contents" }),
  ...chapters.flatMap((lab, i) => [
    new Paragraph({
      spacing: { before: 100, after: 30 },
      children: [new InternalHyperlink({ anchor: bm(lab.id), children: [new TextRun({ text: `${i + 1}. ${lab.icon}  ${lab.name}${lab.comingSoon ? "  (coming soon)" : ""}`, bold: true, size: 24, color: BRAND_DARK })] })],
    }),
    ...(lab.comingSoon ? [] : lab.sections.map((s, j) => new Paragraph({ indent: { left: 480 }, spacing: { after: 10 }, children: [run(`${i + 1}.${j + 1}  ${s.title}`, { size: 19, color: MUTED })] }))),
  ]),
];

const body = chapters.flatMap((lab, i) => chapter(lab, i + 1));

const doc = new Document({
  creator: "JKT Hub",
  title: content.title,
  description: content.subtitle,
  styles: {
    default: { document: { run: { font: "Calibri", size: 21, color: DARK_TEXT } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 36, color: BRAND_DARK, font: "Calibri" },
        paragraph: { spacing: { before: 200, after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: BRAND, space: 6 } } } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 26, color: BRAND, font: "Calibri" },
        paragraph: { spacing: { before: 320, after: 120 }, keepNext: true } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 22, color: BRAND_DARK, font: "Calibri" },
        paragraph: { spacing: { before: 200, after: 80 }, keepNext: true } },
    ],
  },
  numbering: {
    config: [
      { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } }] },
      ...stepRefs.map((reference) => ({
        reference,
        levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 340 } } } }],
      })),
    ],
  },
  sections: [{
    properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1080, bottom: 1080, left: 1080, right: 1080 } }, titlePage: true },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "JKT Hub · Learning Labs User Guide", size: 16, color: MUTED })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ["Page ", PageNumber.CURRENT], size: 16, color: MUTED })] })] }) },
    children: [...cover, ...toc, ...body],
  }],
});

const outPath = path.join(__dirname, "jkthub-labs-user-guide.docx");
Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(outPath, buf);
  console.log("Wrote", outPath, `(${(buf.length / 1024).toFixed(0)} KB)`);
});

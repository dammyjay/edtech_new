// public/labs/js/arduino3dExport.js — exports the 3D builder's model to
// files other 3D tools open:
//   * STL  (binary, millimetres, Z-up)     — 3D printing / slicers
//   * OBJ  (+ MTL colours, zipped, metres)  — Blender and most 3D apps
//   * GLB  (glTF binary, metres, colours)   — Blender, web viewers
// Input "items": [{ name, geometry (BufferGeometry already in world space,
// in cm), color: THREE.Color | null (null = use the geometry's vertex
// colours), opacity }]. Geometry is in centimetres (1 scene unit = 1 cm).

const GLTF_EXPORTER_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/exporters/GLTFExporter.js";

function triangles(geometry) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  return { g, pos: g.attributes.position.array, col: g.attributes.color ? g.attributes.color.array : null, temp: g !== geometry };
}

// ---------- STL (binary) ----------
export function toSTL(items) {
  let count = 0;
  const tris = items.map((it) => { const t = triangles(it.geometry); count += t.pos.length / 9; return t; });
  const buf = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buf);
  const header = "JKT Hub Arduino Lab 3D model - units: mm";
  for (let i = 0; i < 80; i++) dv.setUint8(i, i < header.length ? header.charCodeAt(i) : 0);
  dv.setUint32(80, count, true);
  let o = 84;
  // cm -> mm, and three.js Y-up -> STL Z-up: (x, y, z) -> (x, -z, y)
  const P = (a, i) => [a[i] * 10, -a[i + 2] * 10, a[i + 1] * 10];
  for (const t of tris) {
    const a = t.pos;
    for (let i = 0; i < a.length; i += 9) {
      const v0 = P(a, i), v1 = P(a, i + 3), v2 = P(a, i + 6);
      const ux = v1[0] - v0[0], uy = v1[1] - v0[1], uz = v1[2] - v0[2];
      const wx = v2[0] - v0[0], wy = v2[1] - v0[1], wz = v2[2] - v0[2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      for (const f of [nx, ny, nz, ...v0, ...v1, ...v2]) { dv.setFloat32(o, f, true); o += 4; }
      dv.setUint16(o, 0, true); o += 2;
    }
    if (t.temp) t.g.dispose();
  }
  return new Blob([buf], { type: "model/stl" });
}

// ---------- OBJ + MTL ----------
const hex = (THREE, r, g, b) => new THREE.Color().setRGB(r, g, b).getHexString(); // linear in, sRGB hex out
export function toOBJ(THREE, items, baseName) {
  const lines = [`# JKT Hub Arduino Lab 3D model — units: metres`, `mtllib ${baseName}.mtl`];
  const mats = new Map(); // name -> { hex, opacity }
  let vBase = 1;
  items.forEach((it, idx) => {
    const t = triangles(it.geometry);
    const a = t.pos;
    lines.push(`o ${String(it.name || "part").replace(/\s+/g, "_")}_${idx + 1}`);
    for (let i = 0; i < a.length; i += 3) lines.push(`v ${(a[i] / 100).toFixed(5)} ${(a[i + 1] / 100).toFixed(5)} ${(a[i + 2] / 100).toFixed(5)}`);
    let current = null;
    for (let i = 0, f = 0; i < a.length; i += 9, f++) {
      const h = it.color ? it.color.getHexString() : t.col ? hex(THREE, t.col[i], t.col[i + 1], t.col[i + 2]) : "cccccc";
      const op = it.opacity === undefined ? 1 : it.opacity;
      const name = `color_${h}${op < 1 ? "_seethrough" : ""}`;
      if (!mats.has(name)) mats.set(name, { h, op });
      if (name !== current) { lines.push(`usemtl ${name}`); current = name; }
      const v = vBase + f * 3;
      lines.push(`f ${v} ${v + 1} ${v + 2}`);
    }
    vBase += a.length / 3;
    if (t.temp) t.g.dispose();
  });
  const mtl = [...mats.entries()].map(([name, m]) => {
    const r = parseInt(m.h.slice(0, 2), 16) / 255, g = parseInt(m.h.slice(2, 4), 16) / 255, b = parseInt(m.h.slice(4, 6), 16) / 255;
    return `newmtl ${name}\nKd ${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)}\nKa 0 0 0\nKs 0.1 0.1 0.1\nd ${m.op}\nillum 2\n`;
  }).join("\n");
  return { obj: lines.join("\n") + "\n", mtl };
}

// ---------- GLB ----------
export async function toGLB(THREE, items) {
  const { GLTFExporter } = await import(GLTF_EXPORTER_URL);
  const scene = new THREE.Scene();
  items.forEach((it, idx) => {
    const g = it.geometry.clone();
    g.scale(0.01, 0.01, 0.01); // cm -> m
    const mat = new THREE.MeshStandardMaterial({
      color: it.color || 0xffffff, vertexColors: !it.color && !!g.attributes.color, roughness: 0.6,
      transparent: (it.opacity ?? 1) < 1, opacity: it.opacity ?? 1,
    });
    if (g.attributes.part) g.deleteAttribute("part");
    const m = new THREE.Mesh(g, mat);
    m.name = `${it.name || "part"}_${idx + 1}`;
    scene.add(m);
  });
  const result = await new Promise((resolve, reject) => new GLTFExporter().parse(scene, resolve, reject, { binary: true }));
  scene.traverse((n) => { if (n.geometry) n.geometry.dispose(); if (n.material) n.material.dispose(); });
  return new Blob([result], { type: "model/gltf-binary" });
}

// ---------- tiny ZIP (stored, no compression) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function zip(files) { // files: [{ name, data: string | Uint8Array }]
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(8, 0, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

export function download(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

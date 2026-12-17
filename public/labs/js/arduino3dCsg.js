// public/labs/js/arduino3dCsg.js — tiny constructive solid geometry (CSG)
// for the 3D builder's Group: solids are welded together (union) and
// "hole" shapes are cut out of them (subtract).
//
// A compact BSP-tree implementation of the classic, well-known algorithm
// from Evan Wallace's csg.js (MIT). Written into the project rather than
// pulled from a CDN so it can't drift out of step with the three.js
// version the lab loads. Works on plain triangle soups: give it three.js
// BufferGeometries already transformed into the group's local space, get a
// BufferGeometry back.

const EPS = 1e-5;
const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;

class Vertex {
  constructor(pos, normal) { this.pos = pos; this.normal = normal; }
  clone() { return new Vertex(this.pos.slice(), this.normal.slice()); }
  flip() { this.normal = this.normal.map((v) => -v); }
  interpolate(o, t) {
    const lerp = (a, b) => a.map((v, i) => v + (b[i] - v) * t);
    return new Vertex(lerp(this.pos, o.pos), lerp(this.normal, o.normal));
  }
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

class Plane {
  constructor(normal, w) { this.normal = normal; this.w = w; }
  static fromPoints(a, b, c) {
    const n = unit(cross(sub(b, a), sub(c, a)));
    return new Plane(n, dot(n, a));
  }
  clone() { return new Plane(this.normal.slice(), this.w); }
  flip() { this.normal = this.normal.map((v) => -v); this.w = -this.w; }
  splitPolygon(poly, coFront, coBack, front, back) {
    let polyType = 0;
    const types = poly.vertices.map((v) => {
      const t = dot(this.normal, v.pos) - this.w;
      const type = t < -EPS ? BACK : t > EPS ? FRONT : COPLANAR;
      polyType |= type;
      return type;
    });
    switch (polyType) {
      case COPLANAR: (dot(this.normal, poly.plane.normal) > 0 ? coFront : coBack).push(poly); break;
      case FRONT: front.push(poly); break;
      case BACK: back.push(poly); break;
      default: {
        const f = [], b = [];
        const n = poly.vertices.length;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const ti = types[i], tj = types[j];
          const vi = poly.vertices[i], vj = poly.vertices[j];
          if (ti !== BACK) f.push(vi);
          if (ti !== FRONT) b.push(ti !== BACK ? vi.clone() : vi);
          if ((ti | tj) === SPANNING) {
            const t = (this.w - dot(this.normal, vi.pos)) / dot(this.normal, sub(vj.pos, vi.pos));
            const v = vi.interpolate(vj, t);
            f.push(v); b.push(v.clone());
          }
        }
        if (f.length >= 3) front.push(new Polygon(f));
        if (b.length >= 3) back.push(new Polygon(b));
      }
    }
  }
}

class Polygon {
  constructor(vertices) {
    this.vertices = vertices;
    this.plane = Plane.fromPoints(vertices[0].pos, vertices[1].pos, vertices[2].pos);
  }
  clone() { const p = new Polygon(this.vertices.map((v) => v.clone())); return p; }
  flip() { this.vertices.reverse().forEach((v) => v.flip()); this.plane.flip(); }
}

class Node {
  constructor(polygons) {
    this.plane = null; this.front = null; this.back = null; this.polygons = [];
    if (polygons) this.build(polygons);
  }
  invert() {
    this.polygons.forEach((p) => p.flip());
    if (this.plane) this.plane.flip();
    if (this.front) this.front.invert();
    if (this.back) this.back.invert();
    const t = this.front; this.front = this.back; this.back = t;
  }
  clipPolygons(polygons) {
    if (!this.plane) return polygons.slice();
    let front = [], back = [];
    for (const p of polygons) this.plane.splitPolygon(p, front, back, front, back);
    if (this.front) front = this.front.clipPolygons(front);
    back = this.back ? this.back.clipPolygons(back) : [];
    return front.concat(back);
  }
  clipTo(bsp) {
    this.polygons = bsp.clipPolygons(this.polygons);
    if (this.front) this.front.clipTo(bsp);
    if (this.back) this.back.clipTo(bsp);
  }
  allPolygons() {
    let out = this.polygons.slice();
    if (this.front) out = out.concat(this.front.allPolygons());
    if (this.back) out = out.concat(this.back.allPolygons());
    return out;
  }
  // Iterative-friendly recursion: polygons are partitioned by the first
  // polygon's plane; coplanar ones stay at this node.
  build(polygons) {
    if (!polygons.length) return;
    if (!this.plane) this.plane = polygons[0].plane.clone();
    const front = [], back = [];
    for (const p of polygons) this.plane.splitPolygon(p, this.polygons, this.polygons, front, back);
    if (front.length) { if (!this.front) this.front = new Node(); this.front.build(front); }
    if (back.length) { if (!this.back) this.back = new Node(); this.back.build(back); }
  }
}

function union(aPolys, bPolys) {
  const a = new Node(aPolys.map((p) => p.clone())), b = new Node(bPolys.map((p) => p.clone()));
  a.clipTo(b); b.clipTo(a); b.invert(); b.clipTo(a); b.invert();
  a.build(b.allPolygons());
  return a.allPolygons();
}

function subtract(aPolys, bPolys) {
  const a = new Node(aPolys.map((p) => p.clone())), b = new Node(bPolys.map((p) => p.clone()));
  a.invert(); a.clipTo(b); b.clipTo(a); b.invert(); b.clipTo(a); b.invert();
  a.build(b.allPolygons()); a.invert();
  return a.allPolygons();
}

// three.js BufferGeometry (any, indexed or not) + Matrix4 -> polygons
function toPolygons(THREE, geometry, matrix) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  g.applyMatrix4(matrix);
  if (!g.attributes.normal) g.computeVertexNormals();
  const pos = g.attributes.position.array, nor = g.attributes.normal.array;
  const polys = [];
  for (let i = 0; i < pos.length; i += 9) {
    const vs = [];
    for (let k = 0; k < 3; k++) {
      const o = i + k * 3;
      vs.push(new Vertex([pos[o], pos[o + 1], pos[o + 2]], [nor[o], nor[o + 1], nor[o + 2]]));
    }
    // Skip degenerate triangles (zero area) — they break plane maths.
    const c = cross(sub(vs[1].pos, vs[0].pos), sub(vs[2].pos, vs[0].pos));
    if (Math.hypot(c[0], c[1], c[2]) < 1e-10) continue;
    polys.push(new Polygon(vs));
  }
  g.dispose();
  return polys;
}

function toGeometry(THREE, polygons) {
  const positions = [], normals = [];
  for (const p of polygons) {
    const v = p.vertices;
    for (let i = 2; i < v.length; i++) {
      for (const vv of [v[0], v[i - 1], v[i]]) { positions.push(...vv.pos); normals.push(...vv.normal); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return g;
}

/**
 * parts: [{ geometry, matrix (Matrix4, into the group's local space), hole: bool }]
 * Returns one BufferGeometry: union of every solid, minus every hole.
 */
export function combine(THREE, parts) {
  let result = null;
  for (const p of parts.filter((x) => !x.hole)) {
    const polys = toPolygons(THREE, p.geometry, p.matrix);
    result = result ? union(result, polys) : polys;
  }
  if (!result) return new THREE.BufferGeometry(); // only holes: nothing solid to cut
  for (const p of parts.filter((x) => x.hole)) {
    result = subtract(result, toPolygons(THREE, p.geometry, p.matrix));
  }
  return toGeometry(THREE, result);
}

// フラットシェーディングのローポリ形状を三角形の頂点列として作る。
// すべての形は凸（または中心から見て星形）なので、三角形の向きは
// 「形の中心から三角形の重心へ向かう方向」と法線が同じ向きになるよう揃える。

import type { Vec3 } from "./schema";

export type Shape = "box" | "cyl" | "ico" | "prism";

/** 1つの部品。pos は「底面の中心」。size は幅(x)・高さ(y)・奥行き(z)。 */
export interface Part {
  shape: Shape;
  pos: Vec3;
  size: Vec3;
  rotY?: number; // 度
  color: string;
  glow?: boolean;
  /** cyl: 角数（既定 8） */
  sides?: number;
  /** cyl: 上面・底面の半径比（0 で尖る）。既定 1 */
  rTop?: number;
  rBottom?: number;
  /** ico: 細分化（0 か 1） */
  detail?: number;
  /** ico: 頂点の揺らぎ（0〜0.3） */
  jitter?: number;
  seed?: number;
}

/** 三角形の頂点列（9要素で1三角形）。 */
export type Tris = number[];

// ---------- 乱数（決定的） ----------

export function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 単位形状（x,z: -0.5〜0.5, y: 0〜1） ----------

function pushTri(out: Tris, a: Vec3, b: Vec3, c: Vec3) {
  out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}
function pushQuad(out: Tris, a: Vec3, b: Vec3, c: Vec3, d: Vec3) {
  pushTri(out, a, b, c);
  pushTri(out, a, c, d);
}

function unitBox(): Tris {
  const o: Tris = [];
  const x0 = -0.5, x1 = 0.5, y0 = 0, y1 = 1, z0 = -0.5, z1 = 0.5;
  pushQuad(o, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  pushQuad(o, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  pushQuad(o, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
  pushQuad(o, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  pushQuad(o, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
  pushQuad(o, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  return o;
}

function unitCyl(sides: number, rTop: number, rBottom: number): Tris {
  const o: Tris = [];
  const n = Math.max(3, Math.min(24, Math.round(sides)));
  const ring = (y: number, r: number): Vec3[] =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + Math.PI / n;
      return [Math.cos(a) * 0.5 * r, y, Math.sin(a) * 0.5 * r] as Vec3;
    });
  const top = ring(1, rTop);
  const bot = ring(0, rBottom);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (rTop <= 1e-4) pushTri(o, bot[i], bot[j], [0, 1, 0]);
    else if (rBottom <= 1e-4) pushTri(o, [0, 0, 0], top[j], top[i]);
    else pushQuad(o, bot[i], bot[j], top[j], top[i]);
    if (rTop > 1e-4) pushTri(o, [0, 1, 0], top[i], top[j]);
    if (rBottom > 1e-4) pushTri(o, [0, 0, 0], bot[j], bot[i]);
  }
  return o;
}

function unitPrism(): Tris {
  // 切妻屋根：棟は x 方向。断面は z-y 平面の三角形
  const o: Tris = [];
  const a: Vec3 = [-0.5, 0, -0.5], b: Vec3 = [-0.5, 0, 0.5], c: Vec3 = [-0.5, 1, 0];
  const d: Vec3 = [0.5, 0, -0.5], e: Vec3 = [0.5, 0, 0.5], f: Vec3 = [0.5, 1, 0];
  pushTri(o, a, b, c);
  pushTri(o, d, f, e);
  pushQuad(o, b, e, f, c);
  pushQuad(o, a, c, f, d);
  pushQuad(o, a, d, e, b);
  return o;
}

function unitIco(detail: number, jitter: number, seed: number): Tris {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  let faces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const norm = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  verts = verts.map(norm);
  for (let d = 0; d < Math.min(1, detail); d++) {
    const cache = new Map<string, number>();
    const mid = (i: number, j: number) => {
      const k = i < j ? `${i}_${j}` : `${j}_${i}`;
      const hit = cache.get(k);
      if (hit !== undefined) return hit;
      const a = verts[i], b = verts[j];
      verts.push(norm([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]));
      cache.set(k, verts.length - 1);
      return verts.length - 1;
    };
    const next: [number, number, number][] = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  const rnd = mulberry32(seed);
  const j = Math.max(0, Math.min(0.3, jitter));
  const moved = verts.map((v) => {
    const k = 1 + (rnd() * 2 - 1) * j;
    // 単位球(半径1) → 直径1・底面y=0 に合わせる
    return [v[0] * 0.5 * k, v[1] * 0.5 * k + 0.5, v[2] * 0.5 * k] as Vec3;
  });
  const o: Tris = [];
  for (const [a, b, c] of faces) pushTri(o, moved[a], moved[b], moved[c]);
  return o;
}

// ---------- 部品 → 三角形 ----------

/** 部品を三角形にし、部品のサイズ・回転・位置を適用する（結果はオブジェクトのローカル座標）。 */
export function partToTris(p: Part): Tris {
  let unit: Tris;
  switch (p.shape) {
    case "box":
      unit = unitBox();
      break;
    case "cyl":
      unit = unitCyl(p.sides ?? 8, p.rTop ?? 1, p.rBottom ?? 1);
      break;
    case "prism":
      unit = unitPrism();
      break;
    case "ico":
      unit = unitIco(p.detail ?? 0, p.jitter ?? 0, p.seed ?? 1);
      break;
  }
  const [sx, sy, sz] = p.size;
  const r = ((p.rotY ?? 0) * Math.PI) / 180;
  const cos = Math.cos(r), sin = Math.sin(r);
  const out: Tris = new Array(unit.length);
  for (let i = 0; i < unit.length; i += 3) {
    const x = unit[i] * sx, y = unit[i + 1] * sy, z = unit[i + 2] * sz;
    out[i] = x * cos + z * sin + p.pos[0];
    out[i + 1] = y + p.pos[1];
    out[i + 2] = -x * sin + z * cos + p.pos[2];
  }
  // 部品の中心（ローカル）
  const c: Vec3 = [p.pos[0], p.pos[1] + sy * 0.5, p.pos[2]];
  return orientOutward(out, c);
}

/** 三角形の法線が中心から外向きになるよう、必要なら頂点順を入れ替える。 */
function orientOutward(t: Tris, c: Vec3): Tris {
  for (let i = 0; i < t.length; i += 9) {
    const ax = t[i], ay = t[i + 1], az = t[i + 2];
    const bx = t[i + 3], by = t[i + 4], bz = t[i + 5];
    const cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const gx = (ax + bx + cx) / 3 - c[0], gy = (ay + by + cy) / 3 - c[1], gz = (az + bz + cz) / 3 - c[2];
    if (nx * gx + ny * gy + nz * gz < 0) {
      // b と c を入れ替える
      t[i + 3] = cx; t[i + 4] = cy; t[i + 5] = cz;
      t[i + 6] = bx; t[i + 7] = by; t[i + 8] = bz;
    }
  }
  return t;
}

/** 三角形ごとの法線（フラットシェーディング）。 */
export function flatNormals(t: Tris): Float32Array {
  const n = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 9) {
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let k = 0; k < 3; k++) {
      n[i + k * 3] = nx;
      n[i + k * 3 + 1] = ny;
      n[i + k * 3 + 2] = nz;
    }
  }
  return n;
}

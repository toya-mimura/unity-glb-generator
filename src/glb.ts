// シーン設計JSON → GLB（バイナリ glTF）。Workers 上でも Node 上でも動く（DOM/WebGL 不要）。
//
// GLB に入るもの：メッシュ（フラットシェーディング）、PBR マテリアル、発光（emissive_strength）、
//                 ライト（KHR_lights_punctual：太陽＝directional、街灯＝point）、
//                 extras（mood など Unity 側で使う演出パラメータ）。
// GLB に入らないもの：ポストプロセス、環境光、スカイ → Unity（URP Volume）やビューア側で mood を読んで反映する。

import { Document, WebIO, type Material, type Node } from "@gltf-transform/core";
import { KHRLightsPunctual, KHRMaterialsEmissiveStrength } from "@gltf-transform/extensions";
import { flatNormals, hashString, partToTris, type Tris } from "./geometry";
import { buildPrefab, type PointLight } from "./prefabs";
import { BOUNDS, type SceneSpec, type Vec3 } from "./schema";

export interface GlbResult {
  glb: Uint8Array;
  stats: { objects: number; triangles: number; materials: number; lights: number; fitScale: number };
}

/** 1シーンあたりの点光源の上限（実機での負荷対策） */
const MAX_POINT_LIGHTS = 6;
/** 箱をどこまで埋めるか */
const FILL = 0.94;

function hexToLinear(hex: string): Vec3 {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return [ch[0], ch[1], ch[2]];
}

/** Y軸回転＋一様スケール＋平行移動 */
function transformPoint(p: Vec3, pos: Vec3, rotYDeg: number, s: number): Vec3 {
  const r = (rotYDeg * Math.PI) / 180;
  const cos = Math.cos(r), sin = Math.sin(r);
  const x = p[0] * s, y = p[1] * s, z = p[2] * s;
  return [x * cos + z * sin + pos[0], y + pos[1], -x * sin + z * cos + pos[2]];
}

function quatYaw(deg: number): [number, number, number, number] {
  const h = (deg * Math.PI) / 360;
  return [0, Math.sin(h), 0, Math.cos(h)];
}

/** (0,0,-1) を dir に向ける回転（glTF のライトは -Z 方向を照らす） */
function quatFromForward(dir: Vec3): [number, number, number, number] {
  const from: Vec3 = [0, 0, -1];
  const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const to: Vec3 = [dir[0] / l, dir[1] / l, dir[2] / l];
  const d = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (d < -0.9999) return [0, 1, 0, 0];
  const cx = from[1] * to[2] - from[2] * to[1];
  const cy = from[2] * to[0] - from[0] * to[2];
  const cz = from[0] * to[1] - from[1] * to[0];
  const w = 1 + d;
  const n = Math.hypot(cx, cy, cz, w);
  return [cx / n, cy / n, cz / n, w / n];
}

interface BuiltObject {
  name: string;
  kind: string;
  pos: Vec3;
  rotY: number;
  scale: number;
  groups: Map<string, { color: string; glow: boolean; tris: Tris }>;
  lights: PointLight[];
}

export async function buildGlb(spec: SceneSpec, seedKey: string): Promise<GlbResult> {
  const baseSeed = hashString(seedKey);

  // 1) プレハブ展開と、全体のバウンディングボックス計算
  const built: BuiltObject[] = [];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];

  spec.objects.forEach((obj, i) => {
    const prefab = buildPrefab(obj, (baseSeed + i * 7919) >>> 0);
    const groups = new Map<string, { color: string; glow: boolean; tris: Tris }>();
    for (const part of prefab.parts) {
      const tris = partToTris(part);
      const key = `${part.color}|${part.glow ? 1 : 0}`;
      const g = groups.get(key) ?? { color: part.color, glow: !!part.glow, tris: [] };
      for (let k = 0; k < tris.length; k++) g.tris.push(tris[k]);
      groups.set(key, g);
      for (let k = 0; k < tris.length; k += 3) {
        const w = transformPoint([tris[k], tris[k + 1], tris[k + 2]], obj.pos, obj.rotY, obj.scale);
        for (let a = 0; a < 3; a++) {
          if (w[a] < min[a]) min[a] = w[a];
          if (w[a] > max[a]) max[a] = w[a];
        }
      }
    }
    built.push({
      name: `${String(i).padStart(2, "0")}_${obj.kind}`,
      kind: obj.kind,
      pos: obj.pos,
      rotY: obj.rotY,
      scale: obj.scale,
      groups,
      lights: prefab.lights,
    });
  });

  // 2) 縦長の箱にぴったり収める（中心合わせ・接地・一様スケール）
  const size: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const fit =
    FILL *
    Math.min(BOUNDS.width / Math.max(size[0], 1e-3), BOUNDS.height / Math.max(size[1], 1e-3), BOUNDS.depth / Math.max(size[2], 1e-3));
  const center: Vec3 = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];

  // 3) glTF ドキュメント
  const doc = new Document();
  doc.createBuffer();
  const lightsExt = doc.createExtension(KHRLightsPunctual);
  const emissiveExt = doc.createExtension(KHRMaterialsEmissiveStrength);

  const scene = doc.createScene("Diorama");
  const root = doc
    .createNode("DioramaRoot")
    .setScale([fit, fit, fit])
    .setTranslation([-center[0] * fit, -center[1] * fit, -center[2] * fit])
    .setExtras({
      generator: "elf-diorama-poc",
      title: spec.title,
      theme: spec.theme,
      mood: spec.mood,
      bounds: BOUNDS,
    });
  scene.addChild(root);
  scene.setExtras({ title: spec.title, mood: spec.mood, bounds: BOUNDS });

  const materials = new Map<string, Material>();
  const getMaterial = (color: string, glow: boolean): Material => {
    const key = `${color}|${glow ? 1 : 0}`;
    const hit = materials.get(key);
    if (hit) return hit;
    const lin = hexToLinear(color);
    const m = doc
      .createMaterial(`${glow ? "glow" : "mat"}_${color.slice(1)}`)
      .setBaseColorFactor([lin[0], lin[1], lin[2], 1])
      .setMetallicFactor(0)
      .setRoughnessFactor(0.85)
      // Unity 側でシェーダーを差し替えるための目印
      .setExtras({ role: glow ? "glow" : "toonable", srgb: color });
    if (glow) {
      m.setEmissiveFactor(lin);
      m.setExtension("KHR_materials_emissive_strength", emissiveExt.createEmissiveStrength().setEmissiveStrength(1.6));
    }
    materials.set(key, m);
    return m;
  };

  let triangles = 0;
  let pointLights = 0;
  const buffer = doc.getRoot().listBuffers()[0];

  for (const b of built) {
    const mesh = doc.createMesh(b.name);
    for (const g of b.groups.values()) {
      const positions = new Float32Array(g.tris);
      const normals = flatNormals(g.tris);
      triangles += positions.length / 9;
      const prim = doc
        .createPrimitive()
        .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(positions).setBuffer(buffer))
        .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(normals).setBuffer(buffer))
        .setMaterial(getMaterial(g.color, g.glow));
      mesh.addPrimitive(prim);
    }
    const node: Node = doc
      .createNode(b.name)
      .setMesh(mesh)
      .setTranslation(b.pos)
      .setRotation(quatYaw(b.rotY))
      .setScale([b.scale, b.scale, b.scale])
      .setExtras({ kind: b.kind });
    root.addChild(node);

    for (const l of b.lights) {
      if (pointLights >= MAX_POINT_LIGHTS) break;
      pointLights++;
      const light = lightsExt
        .createLight(`${b.name}_light`)
        .setType("point")
        .setColor(hexToLinear(l.color))
        .setIntensity(l.intensity * b.scale * fit)
        .setRange(l.range * b.scale * fit);
      node.addChild(doc.createNode(`${b.name}_light`).setTranslation(l.pos).setExtension("KHR_lights_punctual", light));
    }
  }

  // 太陽（directional）。方位角 0 = 手前(+Z)側から照らす
  const az = (spec.mood.sunAzimuth * Math.PI) / 180;
  const el = (spec.mood.sunElevation * Math.PI) / 180;
  const toSun: Vec3 = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const sun = lightsExt
    .createLight("Sun")
    .setType("directional")
    .setColor(hexToLinear(spec.mood.sunColor))
    .setIntensity(spec.mood.sunIntensity);
  scene.addChild(
    doc
      .createNode("Sun")
      .setTranslation([toSun[0] * 2, toSun[1] * 2, toSun[2] * 2])
      .setRotation(quatFromForward([-toSun[0], -toSun[1], -toSun[2]]))
      .setExtension("KHR_lights_punctual", sun),
  );

  const io = new WebIO().registerExtensions([KHRLightsPunctual, KHRMaterialsEmissiveStrength]);
  const glb = await io.writeBinary(doc);

  return {
    glb,
    stats: {
      objects: built.length,
      triangles,
      materials: materials.size,
      lights: pointLights + 1,
      fitScale: Number(fit.toFixed(4)),
    },
  };
}

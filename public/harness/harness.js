// コード生成ハーネス（ブラウザ側）。
// LLM が書いた「シーン生成モジュール」を実行し、縦長の箱に収め、検査し、GLB に書き出す。
// Browser Run（Cloudflare のヘッドレス Chrome）から window.__runScene(code) として呼ばれる。
// 普通のブラウザで /harness/ を開けば、手で貼ったコードを試すこともできる。
//
// 生成モジュールの約束（src/codegen.ts の SYSTEM_PROMPT と同じ内容）：
//   export default function build(ctx) { ...; return { root, mood, title, theme }; }
//   ctx = { THREE, addons, helpers, budget, bounds }

import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { SimplexNoise } from "three/addons/math/SimplexNoise.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

export const BUDGET = { maxTriangles: 60000, maxTextures: 12, maxTextureSize: 512 };
export const BOUNDS = { width: 1, depth: 1, height: 1.8 };
const FILL = 0.94;

const DEFAULT_MOOD = {
  sunAzimuth: 35, sunElevation: 50, sunColor: "#fff1d6", sunIntensity: 2.6,
  ambientColor: "#b9c8ff", bloom: 0.35, tint: "#ffffff", background: "#1d2236",
};

// ---------------------------------------------------------------- helpers（生成コードに渡す道具）

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeHelpers(textures) {
  const perlin = new ImprovedNoise();
  const clampSize = (n) => Math.max(8, Math.min(BUDGET.maxTextureSize, Math.round(n) || 256));

  const helpers = {
    /** 決定的な乱数 */
    rng: (seed = 1) => mulberry32(seed),
    /** 滑らかな3Dノイズ（-1〜1 くらい） */
    noise3: (x, y, z) => perlin.noise(x, y, z),
    /** テクスチャを描くための canvas（最大 512px） */
    canvas(w = 256, h = w) {
      const canvas = document.createElement("canvas");
      canvas.width = clampSize(w);
      canvas.height = clampSize(h);
      return { canvas, ctx: canvas.getContext("2d") };
    },
    /** canvas → テクスチャ。color:true なら sRGB（色）、false ならデータ（粗さ・法線など） */
    texture(canvas, { color = true, repeat = [1, 1] } = {}) {
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeat[0], repeat[1]);
      tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = 4;
      textures.add(tex);
      return tex;
    },
    /** グレースケールの高さ canvas → 法線マップ（bumpMap は GLB に入らないので、凹凸はこれで付ける） */
    normalFromHeight(heightCanvas, { strength = 2, repeat = [1, 1] } = {}) {
      return helpers.texture(heightToNormalCanvas(heightCanvas, strength), { color: false, repeat });
    },
    /** 頂点を法線方向へノイズで押し出す（岩・雪・葉の塊などの有機的な形に） */
    displace(geometry, { amount = 0.05, frequency = 3, seed = 0 } = {}) {
      const g = geometry.index ? geometry.toNonIndexed() : geometry;
      const merged = mergeVertices(g.deleteAttribute("normal") ?? g);
      merged.computeVertexNormals();
      const pos = merged.attributes.position, nor = merged.attributes.normal;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const n = perlin.noise(x * frequency + seed, y * frequency + seed * 0.7, z * frequency - seed * 0.3);
        pos.setXYZ(i, x + nor.getX(i) * n * amount, y + nor.getY(i) * n * amount, z + nor.getZ(i) * n * amount);
      }
      merged.computeVertexNormals();
      return merged;
    },
  };
  return helpers;
}

function heightToNormalCanvas(src, strength) {
  const w = src.width, h = src.height;
  const sctx = src.getContext("2d");
  const data = sctx.getImageData(0, 0, w, h).data;
  const out = document.createElement("canvas");
  out.width = w; out.height = h;
  const octx = out.getContext("2d");
  const img = octx.createImageData(w, h);
  const H = (x, y) => data[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      img.data[i] = ((-dx / l) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / l) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / l) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

// ---------------------------------------------------------------- 実行・検査・書き出し

class SceneError extends Error {}

function lockDownNetwork() {
  // 生成コードから外へ通信させない（Browser Run 側でもリクエストを遮断している）
  const deny = () => { throw new SceneError("network access is not allowed in scene code"); };
  try {
    window.fetch = deny;
    window.XMLHttpRequest = function () { deny(); };
    window.WebSocket = function () { deny(); };
    window.EventSource = function () { deny(); };
  } catch {}
}

async function loadModule(code) {
  if (/^\s*import\s/m.test(code)) {
    throw new SceneError("Do not use import statements. Everything you need is passed in ctx (THREE, addons, helpers).");
  }
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const mod = await import(url);
    const build = mod.default ?? mod.build;
    if (typeof build !== "function") throw new SceneError("The module must `export default function build(ctx)`.");
    return build;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function countTriangles(root) {
  let tris = 0, meshes = 0;
  const materials = new Set(), lights = [];
  root.traverse((o) => {
    if (o.isMesh && o.geometry) {
      meshes++;
      const g = o.geometry;
      const n = g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
      tris += o.isInstancedMesh ? n * o.count : n;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m && materials.add(m));
    }
    if (o.isLight) lights.push(o);
  });
  return { triangles: Math.round(tris), meshes, materials, lights };
}

/** 材質を GLB に入る形へ寄せる。直したことは warnings に残す */
function fixMaterials(materials, textures, warnings) {
  for (const m of materials) {
    if (m.isShaderMaterial || m.isRawShaderMaterial) {
      throw new SceneError(`ShaderMaterial "${m.name}" cannot be exported to GLB. Use MeshStandardMaterial or MeshPhysicalMaterial.`);
    }
    if (m.bumpMap && !m.normalMap && m.bumpMap.image?.getContext) {
      m.normalMap = new THREE.CanvasTexture(heightToNormalCanvas(m.bumpMap.image, 2 + (m.bumpScale ?? 1) * 40));
      m.normalMap.wrapS = m.normalMap.wrapT = THREE.RepeatWrapping;
      m.normalMap.repeat.copy(m.bumpMap.repeat);
      m.normalMap.colorSpace = THREE.NoColorSpace;
      textures.add(m.normalMap);
      warnings.push(`material "${m.name}": bumpMap converted to normalMap`);
    }
    for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap", "alphaMap"]) {
      if (m[key]) textures.add(m[key]);
    }
  }
}

function fitToBounds(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root, true);
  if (box.isEmpty()) throw new SceneError("The scene is empty (no geometry inside root).");
  const size = box.getSize(new THREE.Vector3());
  const s = FILL * Math.min(BOUNDS.width / Math.max(size.x, 1e-3), BOUNDS.height / Math.max(size.y, 1e-3), BOUNDS.depth / Math.max(size.z, 1e-3));
  const wrapper = new THREE.Group();
  wrapper.name = "DioramaRoot";
  wrapper.scale.setScalar(s);
  wrapper.position.set(-((box.min.x + box.max.x) / 2) * s, -box.min.y * s, -((box.min.z + box.max.z) / 2) * s);
  wrapper.add(root);
  // 縮めると点光源と面の距離も縮み、明るさが距離の2乗で強くなる。見た目を保つよう光の強さと届く距離を補正する
  root.traverse((o) => {
    if (o.isPointLight || o.isSpotLight) {
      o.intensity *= s * s;
      if (o.distance > 0) o.distance *= s;
    }
  });
  wrapper.updateMatrixWorld(true);
  return { wrapper, scale: s };
}

function normalizeMood(m) {
  const out = { ...DEFAULT_MOOD };
  if (m && typeof m === "object") {
    for (const k of Object.keys(DEFAULT_MOOD)) {
      const v = m[k];
      if (typeof DEFAULT_MOOD[k] === "number" && typeof v === "number" && Number.isFinite(v)) out[k] = v;
      if (typeof DEFAULT_MOOD[k] === "string" && typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v)) out[k] = v.toLowerCase();
    }
  }
  out.bloom = Math.min(1, Math.max(0, out.bloom));
  out.sunElevation = Math.min(85, Math.max(5, out.sunElevation));
  return out;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function renderThumbnail(object, mood, width = 360, height = 640) {
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(mood.background);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.add(new THREE.HemisphereLight(mood.ambientColor, "#2a2233", 0.8));
    const sun = new THREE.DirectionalLight(mood.sunColor, mood.sunIntensity);
    const az = (mood.sunAzimuth * Math.PI) / 180, el = (mood.sunElevation * Math.PI) / 180;
    sun.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(5);
    scene.add(sun);
    scene.add(object);
    const camera = new THREE.PerspectiveCamera(28, width / height, 0.05, 50);
    camera.position.set(1.6, 1.3, 4.9);
    camera.lookAt(0, 0.85, 0);
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL("image/png");
    scene.remove(object);
    renderer.dispose();
    return url.split(",")[1] ?? null;
  } catch (e) {
    console.warn("thumbnail failed", e);
    return null;
  }
}

/**
 * 生成コードを実行して GLB にする。
 * 成功：{ ok:true, glb(base64), thumbnail(base64|null), title, theme, mood, stats, warnings }
 * 失敗：{ ok:false, error, phase }（error は LLM に修正させるための説明）
 */
export async function runScene(code, { thumbnail = true } = {}) {
  const warnings = [];
  let phase = "load";
  try {
    lockDownNetwork();
    const build = await loadModule(code);

    phase = "build";
    const textures = new Set();
    const ctx = {
      THREE,
      addons: { RoundedBoxGeometry, mergeGeometries, mergeVertices, ImprovedNoise, SimplexNoise },
      helpers: makeHelpers(textures),
      budget: { ...BUDGET },
      bounds: { ...BOUNDS },
    };
    const result = await build(ctx);
    const root = result?.root ?? result;
    if (!root || !root.isObject3D) throw new SceneError("build(ctx) must return { root: THREE.Object3D, mood, title, theme }.");

    phase = "validate";
    const stats0 = countTriangles(root);
    if (stats0.meshes === 0) throw new SceneError("root contains no meshes.");
    if (stats0.triangles > BUDGET.maxTriangles) {
      throw new SceneError(`Too many triangles: ${stats0.triangles} > ${BUDGET.maxTriangles}. Lower the segment counts (radial/height/widthSegments, detail) and merge small repeated parts.`);
    }
    fixMaterials(stats0.materials, textures, warnings);
    // 法線マップを使うメッシュには接線を入れておく（Unity 側での計算差を避ける）
    root.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry, ms = Array.isArray(o.material) ? o.material : [o.material];
      if (!ms.some((m) => m?.normalMap) || g.attributes.tangent) return;
      if (g.index && g.attributes.uv && g.attributes.normal) {
        try { g.computeTangents(); } catch {}
      }
    });
    if (textures.size > BUDGET.maxTextures) {
      throw new SceneError(`Too many textures: ${textures.size} > ${BUDGET.maxTextures}. Reuse textures between materials.`);
    }
    const nonExportable = stats0.lights.filter((l) => l.isAmbientLight || l.isHemisphereLight || l.isRectAreaLight);
    nonExportable.forEach((l) => l.parent?.remove(l));
    if (nonExportable.length) warnings.push(`${nonExportable.length} ambient/hemisphere/area light(s) removed (not exportable; use mood.ambientColor)`);

    const mood = normalizeMood(result?.mood);
    const title = typeof result?.title === "string" ? result.title.slice(0, 80) : "Untitled diorama";
    const theme = typeof result?.theme === "string" ? result.theme.slice(0, 200) : "";

    phase = "fit";
    const { wrapper, scale } = fitToBounds(root);
    wrapper.userData = { generator: "elf-diorama-poc/codegen", title, theme, mood, bounds: BOUNDS };

    phase = "export";
    const exporter = new GLTFExporter();
    const glb = await exporter.parseAsync(wrapper, {
      binary: true,
      onlyVisible: true,
      maxTextureSize: BUDGET.maxTextureSize,
    });

    const thumb = thumbnail ? renderThumbnail(wrapper, mood) : null;

    return {
      ok: true,
      glb: toBase64(glb),
      thumbnail: thumb,
      title,
      theme,
      mood,
      stats: {
        triangles: stats0.triangles,
        meshes: stats0.meshes,
        materials: stats0.materials.size,
        textures: textures.size,
        lights: stats0.lights.length - nonExportable.length,
        fitScale: Number(scale.toFixed(4)),
        bytes: glb.byteLength,
      },
      warnings,
    };
  } catch (e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    const stack = e instanceof Error && e.stack ? e.stack.split("\n").slice(1, 6).join("\n") : "";
    return { ok: false, phase, error: stack ? `${msg}\n${stack}` : msg, warnings };
  }
}

window.__runScene = runScene;
window.__harnessReady = true;

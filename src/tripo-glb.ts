// Tripo の GLB の後処理（Workers でも Node でも動く。DOM / WebGL 不要）。
//
//   - 縦長の箱（BOUNDS 1×1×1.8）に収める：一様スケールで縮め、x=z=0 に中央寄せ、底を y=0 に置く
//     （元のノードは DioramaRoot の下にまとめ、DioramaRoot に拡大縮小と移動を入れる。パーツ方式の GLB と同じ形）
//   - 点光源があれば、縮めたぶん強さ ×s²・届く距離 ×s を補正する（Tripo の GLB には通常ライトはない）
//   - テクスチャを 512px 以下に縮める（Cloudflare Images バインディング。無ければ縮めずに警告を残す）
//   - extras に title / theme / mood / bounds を入れる（ビューアと Unity が mood を読む）

import { getBounds, ImageUtils, WebIO, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS, type Light } from "@gltf-transform/extensions";
import { CODE_BUDGET } from "./codegen";
import { BOUNDS, type Mood } from "./schema";

/** 箱をどこまで埋めるか（パーツ方式と同じ） */
const FILL = 0.94;

/** 画像の縮小に使うもの（Cloudflare Images バインディングの必要な部分だけ。テストでは差し替えられる） */
export type ImageResizer = Pick<ImagesBinding, "input">;

export interface TripoGlbInput {
  title: string;
  theme: string;
  mood: Mood;
  /** Y 軸まわりの回転（度）。Tripo の正面が +z（手前）を向いていないときに使う */
  yawDeg?: number;
  images?: ImageResizer;
  maxTextureSize?: number;
}

export interface TripoGlbResult {
  glb: Uint8Array;
  stats: Record<string, number>;
  warnings: string[];
}

function newIO() {
  return new WebIO().registerExtensions(ALL_EXTENSIONS);
}

export async function fitTripoGlb(bytes: Uint8Array, input: TripoGlbInput): Promise<TripoGlbResult> {
  const warnings: string[] = [];
  const io = newIO();
  let doc: Document;
  try {
    doc = await io.readBinary(bytes);
  } catch (e) {
    throw new Error(`Tripo GLB could not be parsed: ${(e as Error).message}`);
  }
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw new Error("Tripo GLB has no scene");
  // 使わないシーンは消す（Unity はメインシーンだけを出す）
  for (const s of root.listScenes()) if (s !== scene) s.dispose();
  root.setDefaultScene(scene);

  // 1) 元のノードを TripoModel（向きの補正）→ DioramaRoot（箱へのフィット）の下にまとめる
  const model = doc.createNode("TripoModel");
  if (input.yawDeg) {
    const h = ((input.yawDeg * Math.PI) / 180) / 2;
    model.setRotation([0, Math.sin(h), 0, Math.cos(h)]);
  }
  for (const child of scene.listChildren()) model.addChild(child);
  const dioramaRoot = doc.createNode("DioramaRoot").addChild(model);
  scene.addChild(dioramaRoot);

  // 2) 箱に収める
  const b = getBounds(scene);
  const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  if (!size.every((v) => Number.isFinite(v)) || Math.max(...size) <= 0) throw new Error("Tripo GLB has no geometry");
  const s =
    FILL *
    Math.min(BOUNDS.width / Math.max(size[0], 1e-6), BOUNDS.height / Math.max(size[1], 1e-6), BOUNDS.depth / Math.max(size[2], 1e-6));
  const cx = (b.min[0] + b.max[0]) / 2;
  const cz = (b.min[2] + b.max[2]) / 2;
  dioramaRoot.setScale([s, s, s]).setTranslation([-cx * s, -b.min[1] * s, -cz * s]);

  // 3) 点光源の補正（縮めたぶん暗く・遠くまで届きすぎるのを戻す）
  let lights = 0;
  for (const node of root.listNodes()) {
    const light = node.getExtension<Light>("KHR_lights_punctual");
    if (!light) continue;
    lights++;
    if (light.getType() === "directional") continue;
    light.setIntensity(light.getIntensity() * s * s);
    const range = light.getRange();
    if (range != null) light.setRange(range * s);
  }

  // 4) テクスチャを縮める
  const maxSize = input.maxTextureSize ?? CODE_BUDGET.maxTextureSize;
  let resized = 0;
  let oversized = 0;
  for (const tex of root.listTextures()) {
    const img = tex.getImage();
    if (!img) continue;
    const mime = tex.getMimeType() || ImageUtils.getMimeType(img) || "";
    const dim = ImageUtils.getSize(img, mime);
    if (dim && dim[0] <= maxSize && dim[1] <= maxSize && (mime === "image/png" || mime === "image/jpeg")) continue;
    if (!input.images) {
      oversized++;
      continue;
    }
    try {
      // PNG / JPEG はそのまま、それ以外（WebP など）は Unity の glTFast でそのまま読める PNG にする
      const format = mime === "image/jpeg" ? "image/jpeg" : "image/png";
      const out = await input.images
        .input(new Blob([img]).stream())
        .transform({ width: maxSize, height: maxSize, fit: "scale-down" })
        .output({ format, quality: 88 });
      const next = new Uint8Array(await out.response().arrayBuffer());
      tex.setImage(next).setMimeType(format);
      const uri = tex.getURI();
      if (uri) tex.setURI(uri.replace(/\.[a-z0-9]+$/i, "") + (format === "image/jpeg" ? ".jpg" : ".png"));
      resized++;
    } catch (e) {
      oversized++;
      warnings.push(`texture "${tex.getName() || tex.getURI() || "?"}" could not be resized: ${(e as Error).message}`.slice(0, 300));
    }
  }
  if (oversized) {
    warnings.push(
      input.images
        ? `${oversized} texture(s) kept at original size`
        : `${oversized} texture(s) larger than ${maxSize}px or not PNG/JPEG were kept as-is (no IMAGES binding)`,
    );
  }
  // PNG / JPEG に変えた結果、WebP / AVIF が残っていなければ拡張の宣言も外す
  const remaining = new Set(root.listTextures().map((t) => t.getMimeType()));
  for (const ext of root.listExtensionsUsed()) {
    if (ext.extensionName === "EXT_texture_webp" && !remaining.has("image/webp")) ext.dispose();
    if (ext.extensionName === "EXT_texture_avif" && !remaining.has("image/avif")) ext.dispose();
  }

  // 5) 演出パラメータ（パーツ方式と同じ場所に入れる）
  const extras = { title: input.title, theme: input.theme, mood: input.mood, bounds: BOUNDS };
  dioramaRoot.setExtras({ generator: "elf-diorama-poc/tripo", ...extras });
  scene.setExtras(extras);

  // 6) 統計
  let triangles = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue;
      const idx = prim.getIndices();
      triangles += (idx ? idx.getCount() : prim.getAttribute("POSITION")?.getCount() ?? 0) / 3;
    }
  }
  const textures = root.listTextures().length;
  if (textures > CODE_BUDGET.maxTextures) warnings.push(`${textures} textures (budget ${CODE_BUDGET.maxTextures})`);

  const glb = await io.writeBinary(doc);
  return {
    glb,
    warnings,
    stats: {
      triangles: Math.round(triangles),
      materials: root.listMaterials().length,
      textures,
      texturesResized: resized,
      lights,
      fitScale: Number(s.toPrecision(4)),
      sourceBytes: bytes.byteLength,
      bytes: glb.byteLength,
    },
  };
}

// スモークテスト：モックの設計JSONから GLB を作り、glTF Validator で検証し、
// 縦長の箱（BOUNDS）に収まっているかを確認する。Cloudflare のアカウント不要。
//
//   npm run smoke                  → out/ に GLB と結果を書き出す
//   npm run smoke -- "灯台のある港町"  → プロンプトを変えて試す

import { mkdir, writeFile } from "node:fs/promises";
import { getBounds, NodeIO } from "@gltf-transform/core";
import { deflateSync } from "node:zlib";
import { KHRLightsPunctual, KHRMaterialsEmissiveStrength, type Light } from "@gltf-transform/extensions";
// @ts-expect-error gltf-validator は型定義を同梱していない
import validator from "gltf-validator";
import { buildGlb } from "../src/glb";
import { mockScene } from "../src/mock";
import { BOUNDS, normalizeScene } from "../src/schema";
import { fitTripoGlb } from "../src/tripo-glb";

const prompts = process.argv.slice(2).length ? process.argv.slice(2) : ["cozy floating village", "lighthouse town at night"];

await mkdir("out", { recursive: true });
let failed = false;

for (const [i, prompt] of prompts.entries()) {
  // normalizeScene を通して、LLM 出力と同じ経路で検証する
  const spec = normalizeScene(JSON.parse(JSON.stringify(mockScene(prompt))));
  const { glb, stats } = await buildGlb(spec, `smoke:${prompt}`);
  const file = `out/mock-${i}.glb`;
  await writeFile(file, glb);

  const report = await validator.validateBytes(glb);
  const { numErrors, numWarnings } = report.issues;

  const io = new NodeIO().registerExtensions([KHRLightsPunctual, KHRMaterialsEmissiveStrength]);
  const doc = await io.readBinary(glb);
  const b = getBounds(doc.getRoot().listScenes()[0]);
  const eps = 1e-3;
  const fits =
    b.min[0] >= -BOUNDS.width / 2 - eps && b.max[0] <= BOUNDS.width / 2 + eps &&
    b.min[2] >= -BOUNDS.depth / 2 - eps && b.max[2] <= BOUNDS.depth / 2 + eps &&
    b.min[1] >= -eps && b.max[1] <= BOUNDS.height + eps;

  console.log(`\n[${file}] "${prompt}"`);
  console.log(`  ${glb.byteLength} bytes`, stats);
  console.log(`  validator: ${numErrors} errors, ${numWarnings} warnings`);
  for (const m of report.issues.messages.slice(0, 10)) console.log(`    ${m.severity === 0 ? "ERROR" : "warn"} ${m.code}: ${m.message} (${m.pointer ?? ""})`);
  console.log(`  bounds: min ${b.min.map((v) => v.toFixed(3))} max ${b.max.map((v) => v.toFixed(3))} → ${fits ? "OK" : "OUT OF BOUNDS"}`);

  await writeFile(`out/mock-${i}.json`, JSON.stringify({ spec, stats, validator: report.issues }, null, 2));
  if (numErrors > 0 || !fits) failed = true;
}

// ---------- Tripo 方式の後処理（fitTripoGlb）----------
// Tripo の GLB の代わりに、モックの GLB を「大きく・ずれた位置に」置き直し、1024px のテクスチャを足したものを作る。
// それを fitTripoGlb に通して、箱に収まること・点光源の補正・テクスチャの縮小・extras の mood を確かめる
{
  const spec = normalizeScene(JSON.parse(JSON.stringify(mockScene("tripo post-process"))));
  const { glb: base } = await buildGlb(spec, "smoke:tripo");
  const io = new NodeIO().registerExtensions([KHRLightsPunctual, KHRMaterialsEmissiveStrength]);
  const doc = await io.readBinary(base);
  const scene = doc.getRoot().listScenes()[0];
  const offset = doc.createNode("TripoExport").setScale([37, 37, 37]).setTranslation([12, -40, 5]);
  for (const c of scene.listChildren()) offset.addChild(c);
  scene.addChild(offset);
  doc.createTexture("big").setImage(makePng(1024, 1024)).setMimeType("image/png");
  const pointBefore = pointIntensity(doc);
  const fake = await io.writeBinary(doc);
  // wrangler dev で偽の Tripo サーバーから返す用（TRIPO_BASE_URL で差し替えて試すとき）
  await writeFile("out/tripo-source.glb", fake);

  // Cloudflare Images の代わり：どんな入力にも 4×4 の PNG を返す
  const small = makePng(4, 4);
  let resizeCalls = 0;
  const images = {
    input: () => {
      const t = {
        transform: () => t,
        draw: () => t,
        output: async () => {
          resizeCalls++;
          return { response: () => new Response(small), contentType: () => "image/png", image: () => new Response(small).body! };
        },
      };
      return t;
    },
  } as unknown as Parameters<typeof fitTripoGlb>[1]["images"];

  const out = await fitTripoGlb(fake, { title: "Smoke", theme: "", mood: spec.mood, images });
  const report = await validator.validateBytes(out.glb);
  const doc2 = await new NodeIO().registerExtensions([KHRLightsPunctual, KHRMaterialsEmissiveStrength]).readBinary(out.glb);
  const scene2 = doc2.getRoot().listScenes()[0];
  const b = getBounds(scene2);
  const eps = 1e-3;
  const fits =
    b.min[0] >= -BOUNDS.width / 2 - eps && b.max[0] <= BOUNDS.width / 2 + eps &&
    b.min[2] >= -BOUNDS.depth / 2 - eps && b.max[2] <= BOUNDS.depth / 2 + eps &&
    Math.abs(b.min[1]) <= eps && b.max[1] <= BOUNDS.height + eps;
  const centered = Math.abs(b.min[0] + b.max[0]) < 1e-3 && Math.abs(b.min[2] + b.max[2]) < 1e-3;
  const s = out.stats.fitScale;
  const pointAfter = pointIntensity(doc2);
  const lightOk = pointBefore === 0 || Math.abs(pointAfter - pointBefore * s * s) / (pointBefore * s * s) < 1e-3;
  const tex = doc2.getRoot().listTextures().find((t) => t.getName() === "big");
  const texOk = resizeCalls === 1 && !!tex && tex.getImage()!.byteLength === small.byteLength;
  const moodOk = (scene2.getExtras() as { mood?: unknown }).mood !== undefined;

  console.log(`\n[tripo post-process] fitScale ${s}, ${out.glb.byteLength} bytes`, out.stats);
  console.log(`  validator: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings`);
  for (const m of report.issues.messages.filter((m: { severity: number }) => m.severity === 0).slice(0, 10)) console.log(`    ERROR ${m.code}: ${m.message}`);
  console.log(`  bounds: min ${b.min.map((v) => v.toFixed(3))} max ${b.max.map((v) => v.toFixed(3))} → ${fits && centered ? "OK" : "OUT OF BOUNDS / NOT CENTERED"}`);
  console.log(`  point light ${pointBefore.toFixed(3)} → ${pointAfter.toFixed(5)} (×s²) → ${lightOk ? "OK" : "NG"}`);
  console.log(`  texture resize (${resizeCalls} call) → ${texOk ? "OK" : "NG"}; mood in extras → ${moodOk ? "OK" : "NG"}`);
  await writeFile("out/tripo-fit.glb", out.glb);
  if (report.issues.numErrors > 0 || !fits || !centered || !lightOk || !texOk || !moodOk) failed = true;

  // Images バインディングが無いときは、縮めずに警告を残す
  const noImages = await fitTripoGlb(fake, { title: "Smoke", theme: "", mood: spec.mood });
  const warned = noImages.warnings.some((w) => w.includes("no IMAGES binding"));
  console.log(`  without IMAGES binding → ${warned ? "warning OK" : "NG (no warning)"}`);
  if (!warned) failed = true;
}

/** 点光源の強さの合計 */
function pointIntensity(doc: Awaited<ReturnType<NodeIO["readBinary"]>>): number {
  let sum = 0;
  for (const n of doc.getRoot().listNodes()) {
    const l = n.getExtension<Light>("KHR_lights_punctual");
    if (l && l.getType() !== "directional") sum += l.getIntensity();
  }
  return sum;
}

/** 単色の PNG（RGB）を作る */
function makePng(w: number, h: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([200, 120, 80], y * (w * 3 + 1) + 1 + x * 3);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

if (failed) {
  console.error("\nsmoke test FAILED");
  process.exit(1);
}
console.log("\nsmoke test passed");

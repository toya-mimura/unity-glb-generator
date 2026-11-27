// スモークテスト：モックの設計JSONから GLB を作り、glTF Validator で検証し、
// 縦長の箱（BOUNDS）に収まっているかを確認する。Cloudflare のアカウント不要。
//
//   npm run smoke                  → out/ に GLB と結果を書き出す
//   npm run smoke -- "灯台のある港町"  → プロンプトを変えて試す

import { mkdir, writeFile } from "node:fs/promises";
import { getBounds, NodeIO } from "@gltf-transform/core";
import { KHRLightsPunctual, KHRMaterialsEmissiveStrength } from "@gltf-transform/extensions";
// @ts-expect-error gltf-validator は型定義を同梱していない
import validator from "gltf-validator";
import { buildGlb } from "../src/glb";
import { mockScene } from "../src/mock";
import { BOUNDS, normalizeScene } from "../src/schema";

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

if (failed) {
  console.error("\nsmoke test FAILED");
  process.exit(1);
}
console.log("\nsmoke test passed");

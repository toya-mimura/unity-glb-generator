// node_modules/three から、ビューアとハーネスが使う分だけを public/vendor/three にコピーする。
// 外部 CDN に頼らず、Worker 自身から three.js を配信するため（Browser Run の中では外部通信を遮断する）。
// public/vendor は .gitignore 済み。npm run dev / deploy の前に自動で実行される。

import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "three");
const dst = join(root, "public", "vendor", "three");

const files = ["build/three.module.js", "build/three.core.js", "examples/jsm/loaders/GLTFLoader.js"];
const dirs = [
  "examples/jsm/controls",
  "examples/jsm/exporters",
  "examples/jsm/geometries",
  "examples/jsm/math",
  "examples/jsm/utils",
  "examples/jsm/postprocessing",
  "examples/jsm/shaders",
  "examples/jsm/environments",
];

await rm(dst, { recursive: true, force: true });
for (const f of files) {
  await mkdir(dirname(join(dst, f)), { recursive: true });
  await cp(join(src, f), join(dst, f));
}
for (const d of dirs) await cp(join(src, d), join(dst, d), { recursive: true });
console.log(`vendored three.js → ${dst}`);

// ブラウザから戻ってきた GLB を Worker 側でも検査する（ハーネスの検査をすり抜けた不具合の保険）。

import { getBounds, WebIO } from "@gltf-transform/core";
import { KHRONOS_EXTENSIONS } from "@gltf-transform/extensions";
import { BOUNDS } from "./schema";
import { CODE_BUDGET } from "./codegen";

export interface GlbCheck {
  ok: boolean;
  problems: string[];
  triangles: number;
  bounds?: { min: number[]; max: number[] };
}

export async function inspectGlb(bytes: Uint8Array): Promise<GlbCheck> {
  const problems: string[] = [];
  let triangles = 0;
  try {
    const doc = await new WebIO().registerExtensions(KHRONOS_EXTENSIONS).readBinary(bytes);
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        const idx = prim.getIndices();
        const pos = prim.getAttribute("POSITION");
        if (prim.getMode() === 4) triangles += (idx ? idx.getCount() : pos?.getCount() ?? 0) / 3;
      }
    }
    triangles = Math.round(triangles);
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
    if (!scene) problems.push("GLB has no scene");
    const b = scene ? getBounds(scene) : undefined;
    if (b) {
      const eps = 0.02;
      const fits =
        b.min[0] >= -BOUNDS.width / 2 - eps && b.max[0] <= BOUNDS.width / 2 + eps &&
        b.min[2] >= -BOUNDS.depth / 2 - eps && b.max[2] <= BOUNDS.depth / 2 + eps &&
        b.min[1] >= -eps && b.max[1] <= BOUNDS.height + eps;
      if (!fits) problems.push(`out of bounds: min ${b.min.map((v) => v.toFixed(3))} max ${b.max.map((v) => v.toFixed(3))}`);
    }
    if (triangles === 0) problems.push("GLB has no triangles");
    if (triangles > CODE_BUDGET.maxTriangles * 1.05) problems.push(`too many triangles: ${triangles}`);
    return { ok: problems.length === 0, problems, triangles, bounds: b ? { min: [...b.min], max: [...b.max] } : undefined };
  } catch (e) {
    return { ok: false, problems: [`GLB could not be parsed: ${(e as Error).message}`], triangles };
  }
}

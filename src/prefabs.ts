// 「パーツ辞書」：kind ごとに、プリミティブを組み合わせた小さなプレハブを作る。
// 座標はオブジェクトのローカル（scale=1 のとき）。原点は底面の中心（island だけ上面の中心）。
// 見た目を育てたいときは、ここに kind を足したり形を作り込んだりする。

import type { Part } from "./geometry";
import { mulberry32 } from "./geometry";
import type { SceneObject, Vec3 } from "./schema";

export interface PointLight {
  pos: Vec3;
  color: string;
  intensity: number;
  range: number;
}

export interface Prefab {
  parts: Part[];
  lights: PointLight[];
}

/** kind ごとの既定色（主色・副色・アクセント） */
const DEFAULT_COLORS: Record<string, string[]> = {
  island: ["#8fd16a", "#b07a4f", "#8a8f9c"],
  house: ["#fff4e0", "#e2675a", "#ffd27a"],
  tower: ["#f3e6d0", "#6d7fd6", "#ffd27a"],
  tree: ["#6cc46a", "#8a5a3b", "#9bdc7a"],
  pine: ["#3f9e6b", "#7a4e33", "#57b57c"],
  rock: ["#9aa1ad", "#7f8794", "#b9bec8"],
  cloud: ["#ffffff", "#f2f5ff", "#ffffff"],
  lamp: ["#4b4f63", "#ffe29a", "#ffe29a"],
  stairs: ["#d9c3a0", "#b9a27f", "#d9c3a0"],
  fence: ["#f2e3c6", "#d6c3a0", "#f2e3c6"],
  bridge: ["#c99a6b", "#8a6446", "#c99a6b"],
  block: ["#f4b6c2", "#f4b6c2", "#f4b6c2"],
  cylinder: ["#a8d8ea", "#a8d8ea", "#a8d8ea"],
  cone: ["#ffd3b6", "#ffd3b6", "#ffd3b6"],
  sphere: ["#d5aaff", "#d5aaff", "#d5aaff"],
};

function pick(obj: SceneObject, i: number): string {
  return obj.colors[i] ?? DEFAULT_COLORS[obj.kind]?.[i] ?? "#cccccc";
}

export function buildPrefab(obj: SceneObject, seed: number): Prefab {
  const rnd = mulberry32(seed);
  const c0 = pick(obj, 0), c1 = pick(obj, 1), c2 = pick(obj, 2);
  const parts: Part[] = [];
  const lights: PointLight[] = [];

  switch (obj.kind) {
    case "island": {
      // 上面 y=0。草の板 → 土 → 下に尖る岩
      parts.push(
        { shape: "cyl", pos: [0, -0.05, 0], size: [0.6, 0.05, 0.6], sides: 9, color: c0 },
        { shape: "cyl", pos: [0, -0.12, 0], size: [0.58, 0.07, 0.58], sides: 9, rBottom: 0.88, color: c1 },
        { shape: "cyl", pos: [0, -0.42, 0], size: [0.52, 0.3, 0.52], sides: 7, rTop: 1, rBottom: 0.12, color: c2 },
      );
      // 草のふち（小さな茂み）
      for (let i = 0; i < 3; i++) {
        const a = rnd() * Math.PI * 2;
        const r = 0.2 + rnd() * 0.06;
        parts.push({
          shape: "ico", pos: [Math.cos(a) * r, -0.01, Math.sin(a) * r],
          size: [0.05, 0.035, 0.05], jitter: 0.15, seed: seed + i, color: c0,
        });
      }
      break;
    }
    case "house": {
      parts.push(
        { shape: "box", pos: [0, 0, 0], size: [0.2, 0.15, 0.16], color: c0 },
        { shape: "prism", pos: [0, 0.15, 0], size: [0.24, 0.1, 0.2], color: c1 },
        { shape: "box", pos: [0.06, 0.19, -0.035], size: [0.03, 0.07, 0.03], color: c1 },
        { shape: "box", pos: [0, 0, 0.08], size: [0.045, 0.08, 0.008], color: c1 },
        { shape: "box", pos: [-0.065, 0.065, 0.08], size: [0.035, 0.035, 0.008], color: c2, glow: true },
        { shape: "box", pos: [0.065, 0.065, 0.08], size: [0.035, 0.035, 0.008], color: c2, glow: true },
        { shape: "box", pos: [0.1, 0.065, 0], size: [0.008, 0.035, 0.035], color: c2, glow: true },
      );
      break;
    }
    case "tower": {
      parts.push(
        { shape: "cyl", pos: [0, 0, 0], size: [0.18, 0.48, 0.18], sides: 6, color: c0 },
        { shape: "cyl", pos: [0, 0.48, 0], size: [0.21, 0.03, 0.21], sides: 6, color: c1 },
        { shape: "cyl", pos: [0, 0.51, 0], size: [0.16, 0.12, 0.16], sides: 6, color: c0 },
        { shape: "cyl", pos: [0, 0.63, 0], size: [0.23, 0.17, 0.23], sides: 6, rTop: 0, color: c1 },
      );
      for (const y of [0.12, 0.27, 0.4, 0.55]) {
        parts.push({ shape: "box", pos: [0, y, 0.078], size: [0.032, 0.05, 0.01], color: c2, glow: true });
      }
      break;
    }
    case "tree": {
      parts.push(
        { shape: "cyl", pos: [0, 0, 0], size: [0.03, 0.08, 0.03], sides: 5, color: c1 },
        { shape: "ico", pos: [0, 0.06, 0], size: [0.15, 0.13, 0.15], detail: 1, jitter: 0.12, seed, color: c0 },
        { shape: "ico", pos: [0.04, 0.14, 0.02], size: [0.09, 0.08, 0.09], detail: 1, jitter: 0.12, seed: seed + 7, color: c2 },
      );
      break;
    }
    case "pine": {
      parts.push(
        { shape: "cyl", pos: [0, 0, 0], size: [0.025, 0.05, 0.025], sides: 5, color: c1 },
        { shape: "cyl", pos: [0, 0.04, 0], size: [0.15, 0.1, 0.15], sides: 7, rTop: 0, color: c0 },
        { shape: "cyl", pos: [0, 0.1, 0], size: [0.12, 0.09, 0.12], sides: 7, rTop: 0, color: c2 },
        { shape: "cyl", pos: [0, 0.16, 0], size: [0.085, 0.08, 0.085], sides: 7, rTop: 0, color: c0 },
      );
      break;
    }
    case "rock": {
      parts.push({ shape: "ico", pos: [0, -0.01, 0], size: [0.1, 0.07, 0.085], jitter: 0.22, seed, color: c0 });
      if (rnd() > 0.4) {
        parts.push({ shape: "ico", pos: [0.05, -0.01, 0.03], size: [0.05, 0.04, 0.05], jitter: 0.2, seed: seed + 3, color: c1 });
      }
      break;
    }
    case "cloud": {
      parts.push(
        { shape: "ico", pos: [0, 0, 0], size: [0.13, 0.08, 0.1], detail: 1, jitter: 0.08, seed, color: c0 },
        { shape: "ico", pos: [0.075, 0.005, 0.01], size: [0.09, 0.065, 0.08], detail: 1, jitter: 0.08, seed: seed + 1, color: c1 },
        { shape: "ico", pos: [-0.075, 0.003, -0.01], size: [0.085, 0.06, 0.075], detail: 1, jitter: 0.08, seed: seed + 2, color: c2 },
      );
      break;
    }
    case "lamp": {
      parts.push(
        { shape: "cyl", pos: [0, 0, 0], size: [0.03, 0.01, 0.03], sides: 6, color: c0 },
        { shape: "cyl", pos: [0, 0.01, 0], size: [0.012, 0.13, 0.012], sides: 5, color: c0 },
        { shape: "ico", pos: [0, 0.135, 0], size: [0.04, 0.04, 0.04], color: c1, glow: true },
        { shape: "cyl", pos: [0, 0.172, 0], size: [0.045, 0.02, 0.045], sides: 6, rTop: 0, color: c0 },
      );
      lights.push({ pos: [0, 0.155, 0], color: c1, intensity: 0.025, range: 0.45 });
      break;
    }
    case "stairs": {
      for (let i = 0; i < 5; i++) {
        parts.push({ shape: "box", pos: [0, 0, -0.06 + i * 0.03], size: [0.1, 0.03 * (i + 1), 0.03], color: i % 2 ? c1 : c0 });
      }
      break;
    }
    case "fence": {
      for (let i = 0; i < 4; i++) {
        parts.push({ shape: "box", pos: [-0.09 + i * 0.06, 0, 0], size: [0.012, 0.055, 0.012], color: c0 });
      }
      parts.push(
        { shape: "box", pos: [0, 0.035, 0], size: [0.2, 0.01, 0.008], color: c1 },
        { shape: "box", pos: [0, 0.015, 0], size: [0.2, 0.01, 0.008], color: c1 },
      );
      break;
    }
    case "bridge": {
      for (let i = 0; i < 7; i++) {
        parts.push({ shape: "box", pos: [-0.135 + i * 0.045, 0, 0], size: [0.038, 0.012, 0.07], rotY: (rnd() - 0.5) * 6, color: i % 2 ? c0 : c2 });
      }
      parts.push(
        { shape: "box", pos: [0, 0.045, 0.036], size: [0.3, 0.008, 0.008], color: c1 },
        { shape: "box", pos: [0, 0.045, -0.036], size: [0.3, 0.008, 0.008], color: c1 },
      );
      for (const x of [-0.14, 0, 0.14]) {
        parts.push(
          { shape: "box", pos: [x, 0, 0.036], size: [0.01, 0.05, 0.01], color: c1 },
          { shape: "box", pos: [x, 0, -0.036], size: [0.01, 0.05, 0.01], color: c1 },
        );
      }
      break;
    }
    case "block":
    case "cylinder":
    case "cone":
    case "sphere": {
      const size = obj.size ?? [0.1, 0.1, 0.1];
      const shape: Part["shape"] = obj.kind === "block" ? "box" : obj.kind === "sphere" ? "ico" : "cyl";
      parts.push({
        shape,
        pos: [0, 0, 0],
        size,
        sides: 10,
        rTop: obj.kind === "cone" ? 0 : 1,
        detail: 1,
        seed,
        color: c0,
        glow: obj.glow,
      });
      break;
    }
  }

  // glow はプリミティブ（block/cylinder/cone/sphere）にだけ効く。
  // house/tower の窓と lamp の灯りは常に光る。
  return { parts, lights };
}

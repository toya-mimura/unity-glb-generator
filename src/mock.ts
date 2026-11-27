// API キーが無いときや LLM が失敗したときに使う、決定的な「お手本」シーン。
// 同じプロンプトなら同じシーンになる。LLM に渡す例としても読める形にしてある。

import { hashString, mulberry32 } from "./geometry";
import { DEFAULT_MOOD, type SceneObject, type SceneSpec, type Vec3 } from "./schema";

const PALETTES = [
  { grass: "#8fd16a", soil: "#b07a4f", rock: "#8a8f9c", wall: "#fff4e0", roof: "#e2675a", light: "#ffd27a", bg: "#1d2236" },
  { grass: "#a6e3c4", soil: "#c08b6a", rock: "#9b93b8", wall: "#fdf0f5", roof: "#7e8ce0", light: "#ffe7a3", bg: "#251f3a" },
  { grass: "#f4c27a", soil: "#a5694a", rock: "#8d7f78", wall: "#fff8ec", roof: "#4fa3a5", light: "#ffcf7a", bg: "#2b1f2a" },
];

export function mockScene(prompt: string): SceneSpec {
  const rnd = mulberry32(hashString(prompt || "default"));
  const p = PALETTES[Math.floor(rnd() * PALETTES.length)];
  const objects: SceneObject[] = [];
  const add = (kind: SceneObject["kind"], pos: Vec3, scale = 1, rotY = 0, colors: string[] = []) =>
    objects.push({ kind, pos, scale, rotY, colors });
  const jitter = (v: number) => v + (rnd() - 0.5) * 0.06;

  // 3段の浮島を、少しずつずらしながら積む
  const tiers: { y: number; s: number; x: number; z: number }[] = [
    { y: 0.42, s: 1.55, x: 0, z: 0 },
    { y: 0.98, s: 1.0, x: jitter(0.12), z: jitter(-0.08) },
    { y: 1.42, s: 0.68, x: -0.15, z: jitter(0.1) },
  ];
  for (const t of tiers) add("island", [t.x, t.y, t.z], t.s, rnd() * 360, [p.grass, p.soil, p.rock]);

  // 下段：家2軒・木・岩・柵・街灯
  const b = tiers[0];
  add("house", [b.x - 0.13, b.y, b.z + 0.08], 1.1, 15, [p.wall, p.roof, p.light]);
  add("house", [b.x - 0.2, b.y, b.z - 0.22], 0.9, -30, [p.wall, p.roof, p.light]);
  add("tree", [b.x + 0.2, b.y, b.z + 0.17], 1.2);
  add("pine", [b.x - 0.31, b.y, b.z + 0.05], 1.1);
  add("rock", [b.x + 0.05, b.y, b.z + 0.3], 1.2);
  add("fence", [b.x - 0.02, b.y, b.z + 0.32], 1.0, 8);
  add("lamp", [b.x + 0.03, b.y, b.z + 0.12], 1.1, 0, ["#4b4f63", p.light]);

  // 中段：塔と木、下段へ下りる階段
  const m = tiers[1];
  add("tower", [m.x + 0.07, m.y, m.z - 0.07], 1.0, 20, [p.wall, p.roof, p.light]);
  add("tree", [m.x - 0.13, m.y, m.z + 0.1], 0.9);
  add("lamp", [m.x + 0.02, m.y, m.z + 0.18], 0.9, 0, ["#4b4f63", p.light]);
  add("rock", [m.x + 0.18, m.y, m.z + 0.12], 0.8);

  // 上段：小さな家と松
  const u = tiers[2];
  add("house", [u.x, u.y, u.z], 0.75, -10, [p.wall, p.roof, p.light]);
  add("pine", [u.x + 0.12, u.y, u.z - 0.05], 0.8);

  // 浮島どうしをつなぐ橋と、まわりの雲
  add("bridge", [(b.x + m.x) / 2 - 0.25, m.y - 0.02, m.z + 0.2], 0.7, 60);
  add("cloud", [jitter(0.3), 1.62, jitter(-0.2)], 1.0);
  add("cloud", [jitter(-0.32), 1.15, jitter(0.25)], 0.8);
  add("cloud", [jitter(0.32), 0.62, jitter(0.3)], 0.7);

  return {
    title: prompt ? `Mock: ${prompt.slice(0, 40)}` : "Mock diorama",
    theme: "Three stacked floating islands with a tiny village (mock)",
    mood: { ...DEFAULT_MOOD, background: p.bg, sunAzimuth: 25 + rnd() * 40 },
    objects,
  };
}

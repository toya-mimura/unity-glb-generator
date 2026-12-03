// シーン設計JSON（LLM が出力する「設計図」）の型と検証・正規化。
// LLM の出力は信用しない：ここで型を確認し、範囲外の値は丸め、未知の値は捨てる。

export type Vec3 = [number, number, number];

/** ELF-MN1 の縦長画面に合わせたジオラマの収まる箱（単位はシーン単位。Unity では任意にスケール） */
export const BOUNDS = { width: 1, depth: 1, height: 1.8 } as const;

export const PREFAB_KINDS = [
  "island", // 浮島・地面（pos.y は「上面」の高さ。下に土と岩がぶら下がる）
  "house",
  "tower",
  "tree",
  "pine",
  "rock",
  "cloud",
  "lamp", // 光る街灯（点光源つき）
  "stairs",
  "fence",
  "bridge",
] as const;

export const PRIMITIVE_KINDS = ["block", "cylinder", "cone", "sphere"] as const;

export const KINDS = [...PREFAB_KINDS, ...PRIMITIVE_KINDS] as const;
export type Kind = (typeof KINDS)[number];

export interface SceneObject {
  kind: Kind;
  /** x,z: -0.5〜0.5（中心が0）、y: 0〜1.8（オブジェクトの底面。island のみ上面） */
  pos: Vec3;
  /** 1 = 標準サイズ。0.3〜2.5 */
  scale: number;
  /** Y軸回転（度） */
  rotY: number;
  /** 最大3色（主色・副色・アクセント）。"#rrggbb" */
  colors: string[];
  /** プリミティブ（block/cylinder/cone/sphere）のみ使用。幅・高さ・奥行き */
  size?: Vec3;
  /** 発光させるか（窓・ランタンなど） */
  glow?: boolean;
}

export interface Mood {
  /** 太陽の方位角（度、0=手前(+Z)から、時計回り） */
  sunAzimuth: number;
  /** 太陽の仰角（度、5〜85） */
  sunElevation: number;
  sunColor: string;
  sunIntensity: number;
  ambientColor: string;
  /** ブルームの強さ 0〜1（Unity の URP Volume / ビューアで使う） */
  bloom: number;
  /** 全体の色味 */
  tint: string;
  /** 背景色 */
  background: string;
}

export interface SceneSpec {
  title: string;
  theme: string;
  mood: Mood;
  objects: SceneObject[];
}

export const MAX_OBJECTS = 60;

export const DEFAULT_MOOD: Mood = {
  sunAzimuth: 35,
  sunElevation: 50,
  sunColor: "#fff1d6",
  sunIntensity: 2.6,
  ambientColor: "#b9c8ff",
  bloom: 0.35,
  tint: "#ffffff",
  background: "#1d2236",
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === "number" && Number.isFinite(n) ? n : fallback;
  return Math.min(max, Math.max(min, v));
}

function color(c: unknown, fallback: string): string {
  if (typeof c === "string") {
    const s = c.trim();
    if (HEX.test(s)) return s.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return ("#" + s.slice(1).split("").map((ch) => ch + ch).join("")).toLowerCase();
    }
  }
  return fallback;
}

function vec3(v: unknown, min: Vec3, max: Vec3, fallback: Vec3): Vec3 {
  const a = Array.isArray(v) ? v : [];
  return [
    clamp(a[0], min[0], max[0], fallback[0]),
    clamp(a[1], min[1], max[1], fallback[1]),
    clamp(a[2], min[2], max[2], fallback[2]),
  ];
}

function str(s: unknown, fallback: string, maxLen = 80): string {
  return typeof s === "string" && s.trim() ? s.trim().slice(0, maxLen) : fallback;
}

/** 任意の値を Mood に正規化する（範囲外は丸め、足りない値は DEFAULT_MOOD） */
export function normalizeMood(raw: unknown): Mood {
  const m = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    sunAzimuth: clamp(m.sunAzimuth, -360, 360, DEFAULT_MOOD.sunAzimuth),
    sunElevation: clamp(m.sunElevation, 5, 85, DEFAULT_MOOD.sunElevation),
    sunColor: color(m.sunColor, DEFAULT_MOOD.sunColor),
    sunIntensity: clamp(m.sunIntensity, 0.2, 6, DEFAULT_MOOD.sunIntensity),
    ambientColor: color(m.ambientColor, DEFAULT_MOOD.ambientColor),
    bloom: clamp(m.bloom, 0, 1, DEFAULT_MOOD.bloom),
    tint: color(m.tint, DEFAULT_MOOD.tint),
    background: color(m.background, DEFAULT_MOOD.background),
  };
}

/** 任意の値を SceneSpec に正規化する。使える object が1つもなければ例外。 */
export function normalizeScene(raw: unknown): SceneSpec {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mood = normalizeMood(r.mood);

  const list = Array.isArray(r.objects) ? r.objects : [];
  const objects: SceneObject[] = [];
  for (const item of list) {
    if (objects.length >= MAX_OBJECTS) break;
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const kind = typeof o.kind === "string" ? (o.kind.trim().toLowerCase() as Kind) : null;
    if (!kind || !(KINDS as readonly string[]).includes(kind)) continue;

    const colors = (Array.isArray(o.colors) ? o.colors : [])
      .slice(0, 3)
      .map((c) => color(c, ""))
      .filter((c) => c !== "");

    const obj: SceneObject = {
      kind,
      // 多少はみ出しても後段で箱に収め直すので、ここでは緩めに丸める
      pos: vec3(o.pos, [-1, -0.5, -1], [1, 2.5, 1], [0, 0, 0]),
      scale: clamp(o.scale, 0.3, 2.5, 1),
      rotY: clamp(o.rotY, -360, 360, 0),
      colors,
      glow: o.glow === true,
    };
    if ((PRIMITIVE_KINDS as readonly string[]).includes(kind)) {
      obj.size = vec3(o.size, [0.01, 0.01, 0.01], [1, 1.8, 1], [0.1, 0.1, 0.1]);
    }
    objects.push(obj);
  }

  if (objects.length === 0) throw new Error("scene has no usable objects");

  return {
    title: str(r.title, "Untitled diorama"),
    theme: str(r.theme, "", 200),
    mood,
    objects,
  };
}

/**
 * Gemini の responseSchema（OpenAPI サブセット）。
 * 構造化出力で JSON の形を縛る。値の範囲は normalizeScene で最終的に担保する。
 */
export const GEMINI_MOOD_SCHEMA = {
  type: "OBJECT",
  properties: {
    sunAzimuth: { type: "NUMBER" },
    sunElevation: { type: "NUMBER" },
    sunColor: { type: "STRING" },
    sunIntensity: { type: "NUMBER" },
    ambientColor: { type: "STRING" },
    bloom: { type: "NUMBER" },
    tint: { type: "STRING" },
    background: { type: "STRING" },
  },
  required: ["sunAzimuth", "sunElevation", "sunColor", "ambientColor", "bloom", "background"],
} as const;

export const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    theme: { type: "STRING" },
    mood: GEMINI_MOOD_SCHEMA,
    objects: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          kind: { type: "STRING", enum: [...KINDS] },
          pos: { type: "ARRAY", items: { type: "NUMBER" } },
          scale: { type: "NUMBER" },
          rotY: { type: "NUMBER" },
          colors: { type: "ARRAY", items: { type: "STRING" } },
          size: { type: "ARRAY", items: { type: "NUMBER" } },
          glow: { type: "BOOLEAN" },
        },
        required: ["kind", "pos", "scale", "colors"],
      },
    },
  },
  required: ["title", "mood", "objects"],
} as const;

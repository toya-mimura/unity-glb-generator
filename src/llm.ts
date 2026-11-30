// LLM（Gemini）にシーン設計JSONを書かせる。AI Gateway が設定されていればそこ経由で呼ぶ。
// LLM にはコードを書かせない。出力は JSON のみ、最終的な検証は normalizeScene で行う。

import { BOUNDS, GEMINI_RESPONSE_SCHEMA, KINDS, normalizeScene, type SceneSpec } from "./schema";

export interface LlmEnv {
  /** 有料プランのキー（既定） */
  GEMINI_API_KEY?: string;
  /** 無料枠のキー（任意） */
  GEMINI_API_KEY_FREE?: string;
  GEMINI_MODEL?: string;
  CF_ACCOUNT_ID?: string;
  AI_GATEWAY_ID?: string;
  CF_AIG_TOKEN?: string;
}

export interface LlmInput {
  prompt: string;
  image?: { mimeType: string; base64: string };
  /** 使うモデル。GEMINI_MODELS 以外は無視して既定に戻す */
  model?: string;
  /** どちらのキーで呼ぶか（paid = GEMINI_API_KEY、free = GEMINI_API_KEY_FREE） */
  keyTier?: string;
}

/** キーの種類。値そのものは Secret にだけ置き、画面や R2 では種類名だけを扱う（先頭が既定） */
export const KEY_TIERS = ["paid", "free"] as const;
export type KeyTier = (typeof KEY_TIERS)[number];

export function isKeyTier(v: unknown): v is KeyTier {
  return typeof v === "string" && (KEY_TIERS as readonly string[]).includes(v);
}

export function resolveKeyTier(v: unknown): KeyTier {
  return isKeyTier(v) ? v : KEY_TIERS[0];
}

function apiKeyFor(env: LlmEnv, tier: KeyTier): string | undefined {
  return tier === "free" ? env.GEMINI_API_KEY_FREE : env.GEMINI_API_KEY;
}

/** どのキーが登録されているか（値は返さない） */
export function availableKeys(env: LlmEnv): Record<KeyTier, boolean> {
  return { paid: !!env.GEMINI_API_KEY, free: !!env.GEMINI_API_KEY_FREE };
}

export function hasAnyKey(env: LlmEnv): boolean {
  return KEY_TIERS.some((t) => !!apiKeyFor(env, t));
}

/** ビューア / 定時生成で選べるモデル。増やすときはここに足す（先頭が既定） */
export const GEMINI_MODELS = ["gemini-4-hydrogen", "gemini-4-neon"] as const;
export type GeminiModel = (typeof GEMINI_MODELS)[number];

export function isGeminiModel(v: unknown): v is GeminiModel {
  return typeof v === "string" && (GEMINI_MODELS as readonly string[]).includes(v);
}

/** リクエスト指定 → env.GEMINI_MODEL → GEMINI_MODELS[0] の順で決める */
export function resolveModel(env: LlmEnv, requested?: string): GeminiModel {
  if (isGeminiModel(requested)) return requested;
  if (isGeminiModel(env.GEMINI_MODEL)) return env.GEMINI_MODEL;
  return GEMINI_MODELS[0];
}

export const SYSTEM_PROMPT = `You are a set designer for a tiny glasses-free 3D display (Sony ELF-MN1, portrait 6-inch).
Design ONE cute low-poly diorama as JSON. A program builds the 3D model from your JSON, so follow the rules exactly.

SPACE
- The diorama must fit a tall box: width ${BOUNDS.width} (x: -0.5..0.5), depth ${BOUNDS.depth} (z: -0.5..0.5), height ${BOUNDS.height} (y: 0..${BOUNDS.height}).
- Compose VERTICALLY: use the full height. Stack 2-4 floating islands at different heights, offset slightly so they do not hide each other. Tall towers, stairs, bridges and clouds help.
- +z faces the viewer. Put the most interesting things toward the front and the middle.

OBJECTS (kind)
- island: a floating grass platform. pos.y is its TOP surface. Radius at scale 1 is about 0.3. Objects standing on it use the same y.
- house (0.2 wide), tower (0.65 tall), tree, pine, rock, cloud, lamp (glowing street light), stairs (0.15 tall, climbs toward +z before rotation), fence, bridge (0.3 long, along x).
- block, cylinder, cone, sphere: free primitives; give "size" [w,h,d] in scene units. Use them sparingly for details (flags, signs, wells, mushrooms...).
- pos = [x, y, z] of the object's base center. scale 1 = standard size (0.3..2.5). rotY in degrees.
- colors = up to 3 hex colors: [main, secondary, accent]. house/tower: [wall, roof, window light]. island: [grass, soil, rock]. tree/pine: [leaves, trunk, leaves2]. lamp: [metal, light].
- 12 to 45 objects. Allowed kinds: ${KINDS.join(", ")}.

STYLE
- Soft, harmonious palette (pastels or a cozy dusk), readable silhouettes, a small story (a village, a lighthouse, a tea house...).
- mood: sunAzimuth (deg, 0 = light from the front), sunElevation (5-85), sunColor, sunIntensity (1-4), ambientColor, bloom (0-1, use more at night), tint, background (dark or soft color behind the diorama).
- title: short English title. theme: one sentence.
If an image is given, interpret its mood, palette and motifs (do not copy it literally) and design a diorama inspired by it.`;

function endpoint(env: LlmEnv, model: string): string {
  const path = `v1beta/models/${encodeURIComponent(model)}:generateContent`;
  if (env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID) {
    return `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.AI_GATEWAY_ID}/google-ai-studio/${path}`;
  }
  return `https://generativelanguage.googleapis.com/${path}`;
}

export async function designWithGemini(
  env: LlmEnv,
  input: LlmInput,
): Promise<{ spec: SceneSpec; model: string; via: string; keyTier: KeyTier }> {
  const keyTier = resolveKeyTier(input.keyTier);
  const apiKey = apiKeyFor(env, keyTier);
  if (!apiKey) throw new Error(`${keyTier === "free" ? "GEMINI_API_KEY_FREE" : "GEMINI_API_KEY"} is not set`);
  const model = resolveModel(env, input.model);

  const parts: unknown[] = [{ text: input.prompt || "A cozy floating village at dusk." }];
  if (input.image) parts.push({ inline_data: { mime_type: input.image.mimeType, data: input.image.base64 } });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-goog-api-key": apiKey,
  };
  if (env.CF_AIG_TOKEN) headers["cf-aig-authorization"] = `Bearer ${env.CF_AIG_TOKEN}`;

  const res = await fetch(endpoint(env, model), {
    method: "POST",
    headers,
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: GEMINI_RESPONSE_SCHEMA,
        temperature: 0.9,
      },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini ${res.status}: ${body.slice(0, 500)}`);
  }
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text) throw new Error("Gemini returned no text");

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Gemini returned non-JSON: ${text.slice(0, 200)}`);
  }
  return {
    spec: normalizeScene(raw),
    model,
    via: env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID ? "ai-gateway" : "direct",
    keyTier,
  };
}

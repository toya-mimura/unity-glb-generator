// 【パーツ方式】LLM（Gemini）にシーン設計JSONを書かせる。呼び出し自体は gemini.ts。
// 主役はコード生成方式（codegen.ts）。こちらは軽量版と、コード生成が失敗したときの予備。
// LLM の出力は JSON のみ、最終的な検証は normalizeScene で行う。

import { callGemini, type GeminiChoice, type GeminiEnv, type GeminiImage, type KeyTier } from "./gemini";
import { BOUNDS, GEMINI_RESPONSE_SCHEMA, KINDS, normalizeScene, type SceneSpec } from "./schema";

export type LlmEnv = GeminiEnv;

export interface LlmInput extends GeminiChoice {
  prompt: string;
  image?: GeminiImage;
}

export const SYSTEM_PROMPT = `You are a set designer for a tiny glasses-free 3D display (Sony ELF-MN1, portrait 6-inch).
Design ONE cute low-poly diorama as JSON. A program builds the 3D model from your JSON, so follow the rules exactly.

SPACE
- The diorama must fit a tall box: width ${BOUNDS.width} (x: -0.5..0.5), depth ${BOUNDS.depth} (z: -0.5..0.5), height ${BOUNDS.height} (y: 0..${BOUNDS.height}).
- Use the full height of the portrait frame. Choose whatever composition suits the request.
- +z faces the viewer. Put the most interesting things toward the front and the middle.

OBJECTS (kind)
- island: a floating grass platform. pos.y is its TOP surface. Radius at scale 1 is about 0.3. Objects standing on it use the same y.
- house (0.2 wide), tower (0.65 tall), tree, pine, rock, cloud, lamp (glowing street light), stairs (0.15 tall, climbs toward +z before rotation), fence, bridge (0.3 long, along x).
- block, cylinder, cone, sphere: free primitives; give "size" [w,h,d] in scene units.
- pos = [x, y, z] of the object's base center. scale 1 = standard size (0.3..2.5). rotY in degrees.
- colors = up to 3 hex colors: [main, secondary, accent]. house/tower: [wall, roof, window light]. island: [grass, soil, rock]. tree/pine: [leaves, trunk, leaves2]. lamp: [metal, light].
- 12 to 45 objects. Allowed kinds: ${KINDS.join(", ")}.

STYLE
- Follow the request's mood and palette. Readable silhouettes and a small story.
- mood: sunAzimuth (deg, 0 = light from the front), sunElevation (5-85), sunColor, sunIntensity (1-4), ambientColor, bloom (0-1, use more at night), tint, background (color behind the diorama).
- title: short English title. theme: one sentence.
If an image is given, interpret its mood, palette and motifs (do not copy it literally) and design a diorama inspired by it.`;

export async function designWithGemini(
  env: GeminiEnv,
  input: LlmInput,
): Promise<{ spec: SceneSpec; model: string; via: string; keyTier: KeyTier }> {
  const r = await callGemini(env, {
    system: SYSTEM_PROMPT,
    texts: [input.prompt || "Surprise me: a story-rich tall diorama."],
    image: input.image,
    responseSchema: GEMINI_RESPONSE_SCHEMA,
    temperature: 0.9,
    model: input.model,
    keyTier: input.keyTier,
  });
  let raw: unknown;
  try {
    raw = JSON.parse(r.text);
  } catch {
    throw new Error(`Gemini returned non-JSON: ${r.text.slice(0, 200)}`);
  }
  return { spec: normalizeScene(raw), model: r.model, via: r.via, keyTier: r.keyTier };
}

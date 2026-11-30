// 【コード生成方式】LLM に three.js のシーン生成モジュールを毎回フルスクラッチで書かせる。
// 書かせたコードは Worker では実行しない。Browser Run（隔離されたヘッドレス Chrome）の中の
// ハーネス（public/harness/harness.js）だけで実行する。
// ここで決める「約束」は harness.js の実装と必ずそろえること。

import { callGemini, type GeminiChoice, type GeminiEnv, type GeminiImage, type GeminiResult } from "./gemini";

export const CODE_BUDGET = { maxTriangles: 60000, maxTextures: 12, maxTextureSize: 512, maxPointLights: 6 } as const;

export function codegenSystemPrompt(example: string): string {
  return `You are a senior technical artist who builds hand-crafted 3D dioramas in three.js code.
Write ONE JavaScript ES module that builds a single diorama for Sony's ELF-MN1, a 6-inch PORTRAIT glasses-free 3D display.
Your module runs in a sandboxed browser and is exported to GLB, then shown in a Unity app. Every scene is modeled from scratch.

## Module contract (follow exactly)
export default function build(ctx) { ...; return { root, title, theme, mood }; }
- ctx.THREE   : the three.js namespace (r187). Do NOT write import statements.
- ctx.addons  : { RoundedBoxGeometry, mergeGeometries, mergeVertices, ImprovedNoise, SimplexNoise }
- ctx.helpers :
    rng(seed) -> () => number in [0,1)           // use this, never Math.random
    noise3(x, y, z) -> number                     // smooth 3D noise, about -1..1
    canvas(w, h) -> { canvas, ctx }               // 2D canvas for textures, max 512 px
    texture(canvas, { color = true, repeat = [1,1] }) -> Texture   // color:false for data maps (roughness, normal)
    normalFromHeight(heightCanvas, { strength = 2, repeat = [1,1] }) -> normal map Texture
    displace(geometry, { amount, frequency, seed }) -> new BufferGeometry pushed along normals by noise (organic rocks, snow, foliage)
- ctx.budget  : { maxTriangles: ${CODE_BUDGET.maxTriangles}, maxTextures: ${CODE_BUDGET.maxTextures}, maxTextureSize: ${CODE_BUDGET.maxTextureSize} }
- ctx.bounds  : { width: 1, depth: 1, height: 1.8 }
- root  : a THREE.Group with everything. Lights that should be exported go INSIDE root.
- title : short English title. theme: one sentence.
- mood  : { sunAzimuth (deg, 0 = light from the front +z), sunElevation (5-85), sunColor "#rrggbb", sunIntensity (1-4),
            ambientColor, bloom (0-1), tint, background } — the app recreates sun, ambient light, bloom and background from this.

## The only fixed rule: a tall portrait frame
- The result is automatically scaled to fit a box 1 wide x 1.8 tall x 1 deep (the 9:16 portrait display), grounded at y=0.
  Model in any units, but make the silhouette fill that tall frame; a low, wide scene leaves most of the screen empty.
- Everything else is your choice and should come from the request: subject, composition, setting, scale, style, palette,
  time of day. Do NOT default to floating islands, lighthouses or towers unless the request asks for them; the example below
  is only a reference for code structure and level of craft, so pick a composition that suits THIS request
  (an object study, an interior cut-away, a creature, a vehicle, a terrarium, a street corner, a still life...).
- +z faces the viewer; keep the focal point toward the front-middle.
- Tell a small story with a clear focal point, secondary elements and tiny props.

## Quality bar (this matters most)
- Aim for hand-crafted detail, not generic "AI slop": avoid scenes made of default boxes and spheres in flat colors scattered at random.
- Use expressive geometry: LatheGeometry (vases, towers, lanterns), ExtrudeGeometry from Shapes (roofs, arches, signs),
  TubeGeometry along CatmullRomCurve3 (branches, ropes, water), RoundedBoxGeometry (bevelled edges), helpers.displace for organic forms.
- Paint textures procedurally on canvases (wood grain, stone, roof tiles, plaster, fabric) and give surfaces relief with
  helpers.normalFromHeight. Vary roughness. Use emissive materials (emissiveIntensity 1.5-3) for windows and lamps.
- Cohesive palette chosen for the request (4-6 main colors). Small color accents guide the eye.

## Hard limits (the scene is rejected if broken)
- Triangles <= ${CODE_BUDGET.maxTriangles} in total (aim for 20k-45k). Keep segment counts modest; merge repeated small parts with mergeGeometries.
- Textures <= ${CODE_BUDGET.maxTextures}, each from helpers.canvas (<= ${CODE_BUDGET.maxTextureSize} px). Reuse textures across materials.
- Materials: MeshStandardMaterial or MeshPhysicalMaterial only (MeshBasicMaterial only for unlit glow). No ShaderMaterial,
  no bumpMap / displacementMap / envMap (use normalFromHeight). Keep transparent materials to a minimum.
- Lights: PointLight / SpotLight / DirectionalLight only, at most ${CODE_BUDGET.maxPointLights}. No Ambient/Hemisphere light (use mood.ambientColor).
- No import, no network, no DOM except helpers.canvas, no timers or animation loops, no renderer/camera/scene creation.
- Deterministic: use helpers.rng.

## Output format
Return ONLY the module source in a single \`\`\`js code block. No explanations.

## Example module (study its structure and level of craft; do NOT copy its subject, composition or palette)
\`\`\`js
${example}
\`\`\``;
}

export function extractCode(text: string): string {
  const fenced = [...text.matchAll(/```(?:js|javascript|mjs)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  const code = (fenced.sort((a, b) => b.length - a.length)[0] ?? text).trim();
  if (!/export\s+default/.test(code)) throw new Error("LLM output did not contain `export default function build(ctx)`");
  return code;
}

export interface CodegenResult {
  code: string;
  model: string;
  keyTier: string;
  via: string;
  usage?: GeminiResult["usage"];
}

const MAX_OUTPUT_TOKENS = 60000;

export async function writeSceneCode(
  env: GeminiEnv,
  input: GeminiChoice & { prompt: string; image?: GeminiImage; example: string },
): Promise<CodegenResult> {
  const brief = input.prompt.trim() || "Surprise me: pick any subject you find delightful and build it as a story-rich scene.";
  const r = await callGemini(env, {
    system: codegenSystemPrompt(input.example),
    texts: [
      `Scene request (may be in Japanese):\n${brief}`,
      input.image ? "A reference image is attached. Interpret its mood, palette and motifs; do not copy it literally." : "",
    ].filter(Boolean),
    image: input.image,
    temperature: 0.9,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    model: input.model,
    keyTier: input.keyTier,
  });
  return { code: extractCode(r.text), model: r.model, keyTier: r.keyTier, via: r.via, usage: r.usage };
}

export async function repairSceneCode(
  env: GeminiEnv,
  input: GeminiChoice & { prompt: string; example: string; code: string; error: string; phase: string },
): Promise<CodegenResult> {
  const r = await callGemini(env, {
    system: codegenSystemPrompt(input.example),
    texts: [
      `Scene request:\n${input.prompt || "(none)"}`,
      `Your previous module failed in the "${input.phase}" phase with this error:\n${input.error}`,
      `Previous module:\n\`\`\`js\n${input.code}\n\`\`\``,
      "Fix the problem and return the COMPLETE corrected module (same scene, same quality) in one ```js block.",
    ],
    temperature: 0.4,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    model: input.model,
    keyTier: input.keyTier,
  });
  return { code: extractCode(r.text), model: r.model, keyTier: r.keyTier, via: r.via, usage: r.usage };
}

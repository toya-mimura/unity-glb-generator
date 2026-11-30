// ELF-MN1 ジオラマ生成 PoC：Worker のエントリポイント
//
//   POST /api/generate     プロンプト（＋参照画像）→ 設計JSON → GLB → R2 に保存
//   GET  /api/scenes       生成履歴（新しい順）
//   GET  /api/health       設定状況の確認
//   GET  /api/settings     定時生成の設定と次回予定
//   POST /api/settings     定時生成の設定を保存（一部だけでも可。例：{"enabled": false}）
//   GET  /scenes/latest.json, /scenes/<id>.glb, /scenes/<id>.json   R2 から配信（Unity もここを読む）
//   それ以外               public/ の確認用ビューア
//   scheduled（Cron 毎分） config/settings.json が ON で、間隔が経っていれば1件生成

import { buildGlb } from "./glb";
import {
  availableKeys,
  designWithGemini,
  GEMINI_MODELS,
  hasAnyKey,
  KEY_TIERS,
  resolveKeyTier,
  resolveModel,
  type KeyTier,
  type LlmInput,
} from "./llm";
import { mockScene } from "./mock";
import {
  DEFAULT_SETTINGS,
  INTERVAL_LIMITS,
  isDue,
  mergeSettings,
  nextRunAt,
  parseSettings,
  SETTINGS_KEY,
  STATE_KEY,
  type ScheduleSettings,
  type ScheduleState,
} from "./schedule";
import { normalizeScene, type SceneSpec } from "./schema";

export interface Env {
  ASSETS: Fetcher;
  SCENES: R2Bucket;
  GEMINI_API_KEY?: string;
  GEMINI_API_KEY_FREE?: string;
  GEMINI_MODEL?: string;
  CF_ACCOUNT_ID?: string;
  AI_GATEWAY_ID?: string;
  CF_AIG_TOKEN?: string;
  GENERATE_TOKEN?: string;
}

interface SceneMeta {
  id: string;
  title: string;
  prompt: string;
  hasImage: boolean;
  source: "gemini" | "mock" | "mock-fallback" | "spec";
  /** manual = ビューア / API から、schedule = Cron の定時生成 */
  trigger?: "manual" | "schedule";
  model?: string;
  /** 使ったキーの種類（キーの値は保存しない） */
  keyTier?: KeyTier;
  via?: string;
  error?: string;
  createdAt: string;
  glb: string;
  json: string;
  stats: Record<string, number>;
}

const HISTORY_KEY = "scenes/index.json";
const LATEST_KEY = "scenes/latest.json";
const HISTORY_MAX = 50;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type,authorization",
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS, ...extra },
  });
}

function newId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  const rand = crypto.getRandomValues(new Uint8Array(3));
  return `${stamp}-${Array.from(rand, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function authorized(req: Request, env: Env): boolean {
  if (!env.GENERATE_TOKEN) return true;
  return req.headers.get("authorization") === `Bearer ${env.GENERATE_TOKEN}`;
}

interface GenerateRequest {
  prompt: string;
  image?: LlmInput["image"];
  /** true なら LLM を呼ばずモック生成 */
  mock: boolean;
  /** 使う Gemini モデル（GEMINI_MODELS のどれか。それ以外は既定） */
  model?: string;
  /** 使うキー（paid / free。それ以外は paid） */
  keyTier?: string;
  /** 設計JSONを直接渡してGLB化だけ試す（LLMを使わない） */
  spec?: unknown;
}

async function parseGenerateRequest(req: Request): Promise<GenerateRequest> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const prompt = String(form.get("prompt") ?? "");
    const mock = form.get("mock") === "true" || form.get("mock") === "on";
    const file = form.get("image");
    let image: LlmInput["image"];
    if (file && typeof file === "object" && "arrayBuffer" in file && (file as File).size > 0) {
      const f = file as File;
      if (f.size > MAX_IMAGE_BYTES) throw new Error("image is larger than 4MB");
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) throw new Error("image must be png, jpeg or webp");
      image = { mimeType: f.type, base64: toBase64(await f.arrayBuffer()) };
    }
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return { prompt, image, mock, model: str(form.get("model")), keyTier: str(form.get("keyTier")) };
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    prompt: typeof body.prompt === "string" ? body.prompt : "",
    mock: body.mock === true,
    model: typeof body.model === "string" ? body.model : undefined,
    keyTier: typeof body.keyTier === "string" ? body.keyTier : undefined,
    spec: body.spec,
  };
}

async function readJson<T>(env: Env, key: string): Promise<T | undefined> {
  const obj = await env.SCENES.get(key);
  if (!obj) return undefined;
  try {
    return (await obj.json()) as T;
  } catch {
    return undefined;
  }
}

function putJson(env: Env, key: string, data: unknown): Promise<R2Object> {
  return env.SCENES.put(key, JSON.stringify(data, null, 2), { httpMetadata: { contentType: "application/json" } });
}

async function readSettings(env: Env): Promise<ScheduleSettings> {
  const raw = await readJson<unknown>(env, SETTINGS_KEY);
  // 保存前は wrangler.jsonc の GEMINI_MODEL を既定モデルにする
  return raw === undefined ? { ...DEFAULT_SETTINGS, model: resolveModel(env) } : parseSettings(raw);
}

async function readState(env: Env): Promise<ScheduleState> {
  return (await readJson<ScheduleState>(env, STATE_KEY)) ?? {};
}

function settingsResponse(env: Env, settings: ScheduleSettings, state: ScheduleState, status = 200): Response {
  const next = nextRunAt(settings, state, Date.now());
  return json(
    {
      settings,
      state,
      nextRunAt: next === null ? null : new Date(next).toISOString(),
      models: GEMINI_MODELS,
      keyTiers: KEY_TIERS,
      keys: availableKeys(env),
      limits: INTERVAL_LIMITS,
    },
    status,
  );
}

async function readHistory(env: Env): Promise<SceneMeta[]> {
  const obj = await env.SCENES.get(HISTORY_KEY);
  if (!obj) return [];
  try {
    return (await obj.json()) as SceneMeta[];
  } catch {
    return [];
  }
}

class BadRequest extends Error {}

async function handleGenerate(req: Request, env: Env): Promise<Response> {
  if (!authorized(req, env)) return json({ error: "unauthorized" }, 401);

  let input: GenerateRequest;
  try {
    input = await parseGenerateRequest(req);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
  try {
    return json(await generateScene(env, input, "manual"), 201);
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400);
    throw e;
  }
}

/** 設計JSON → GLB → R2 保存までの本体。手動生成と Cron の両方から使う */
async function generateScene(
  env: Env,
  input: GenerateRequest,
  trigger: NonNullable<SceneMeta["trigger"]>,
): Promise<SceneMeta & { spec: SceneSpec }> {
  const prompt = input.prompt.slice(0, 1000);

  // 1) 設計JSONを用意する
  let spec: SceneSpec;
  let source: SceneMeta["source"];
  let model: string | undefined;
  let via: string | undefined;
  let keyTier: KeyTier | undefined;
  let error: string | undefined;

  if (input.spec !== undefined) {
    try {
      spec = normalizeScene(input.spec);
      source = "spec";
    } catch (e) {
      throw new BadRequest(`invalid spec: ${(e as Error).message}`);
    }
  } else if (input.mock || !hasAnyKey(env)) {
    spec = mockScene(prompt);
    source = "mock";
  } else {
    // 選んだ種類のキーが未登録なら designWithGemini がエラーにし、下の mock-fallback で理由が残る
    keyTier = resolveKeyTier(input.keyTier);
    try {
      const r = await designWithGemini(env, { prompt, image: input.image, model: input.model, keyTier });
      spec = r.spec;
      model = r.model;
      via = r.via;
      source = "gemini";
    } catch (e) {
      // PoC では止めずにモックで続行し、理由を記録する（後で Workers AI フォールバックに差し替える）
      error = (e as Error).message;
      model = resolveModel(env, input.model);
      console.error("LLM failed, falling back to mock:", error);
      spec = mockScene(prompt);
      source = "mock-fallback";
    }
  }

  // 2) GLB を組み立てる
  const id = newId();
  const { glb, stats } = await buildGlb(spec, `${id}:${prompt}`);

  // 3) R2 に保存
  const meta: SceneMeta = {
    id,
    title: spec.title,
    prompt,
    hasImage: !!input.image,
    source,
    trigger,
    model,
    keyTier,
    via,
    error,
    createdAt: new Date().toISOString(),
    glb: `/scenes/${id}.glb`,
    json: `/scenes/${id}.json`,
    stats,
  };

  await Promise.all([
    env.SCENES.put(`scenes/${id}.glb`, glb, { httpMetadata: { contentType: "model/gltf-binary" } }),
    env.SCENES.put(`scenes/${id}.json`, JSON.stringify({ meta, spec }, null, 2), {
      httpMetadata: { contentType: "application/json" },
    }),
  ]);
  const history = [meta, ...(await readHistory(env))].slice(0, HISTORY_MAX);
  await Promise.all([
    env.SCENES.put(HISTORY_KEY, JSON.stringify(history), { httpMetadata: { contentType: "application/json" } }),
    env.SCENES.put(LATEST_KEY, JSON.stringify(meta, null, 2), { httpMetadata: { contentType: "application/json" } }),
  ]);

  return { ...meta, spec };
}

async function handleSettings(req: Request, env: Env): Promise<Response> {
  if (req.method === "GET") return settingsResponse(env, await readSettings(env), await readState(env));
  if (!authorized(req, env)) return json({ error: "unauthorized" }, 401);
  const patch = await req.json().catch(() => undefined);
  if (!patch || typeof patch !== "object") return json({ error: "body must be a JSON object" }, 400);
  const settings = { ...mergeSettings(await readSettings(env), patch), updatedAt: new Date().toISOString() };
  await putJson(env, SETTINGS_KEY, settings);
  return settingsResponse(env, settings, await readState(env));
}

/** Cron（毎分）から呼ばれる。OFF または間隔未到達なら R2 を1回読むだけで終わる */
async function runSchedule(env: Env, now: number): Promise<void> {
  const settings = await readSettings(env);
  if (!settings.enabled) return;
  const state = await readState(env);
  if (!isDue(settings, state, now)) return;

  // 先に実行時刻を書いておく：生成が長引いたり失敗したりしても、毎分やり直して課金が膨らまないように
  const runAt = new Date(now).toISOString();
  await putJson(env, STATE_KEY, { ...state, lastRunAt: runAt, lastError: undefined } satisfies ScheduleState);
  try {
    const meta = await generateScene(
      env,
      { prompt: settings.prompt, mock: settings.mock, model: settings.model, keyTier: settings.keyTier },
      "schedule",
    );
    await putJson(env, STATE_KEY, { lastRunAt: runAt, lastSceneId: meta.id, lastError: meta.error } satisfies ScheduleState);
    console.log(`scheduled generation: ${meta.id} (${meta.source})`);
  } catch (e) {
    const lastError = (e as Error).message;
    console.error("scheduled generation failed:", lastError);
    await putJson(env, STATE_KEY, { lastRunAt: runAt, lastSceneId: state.lastSceneId, lastError } satisfies ScheduleState);
  }
}

async function serveScene(path: string, env: Env): Promise<Response> {
  // /scenes/<id>.glb, /scenes/<id>.json, /scenes/latest.json だけを許可
  const m = path.match(/^\/scenes\/(latest\.json|[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.(glb|json))$/);
  if (!m) return json({ error: "not found" }, 404);
  const obj = await env.SCENES.get(path.slice(1));
  if (!obj) return json({ error: "not found" }, 404);
  const headers = new Headers(CORS);
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", path.endsWith("latest.json") ? "no-store" : "public, max-age=31536000, immutable");
  return new Response(obj.body, { headers });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    try {
      if (url.pathname === "/api/generate" && req.method === "POST") return await handleGenerate(req, env);
      if (url.pathname === "/api/scenes" && req.method === "GET") return json(await readHistory(env));
      if (url.pathname === "/api/settings" && (req.method === "GET" || req.method === "POST")) {
        return await handleSettings(req, env);
      }
      if (url.pathname === "/api/health") {
        return json({
          ok: true,
          llm: hasAnyKey(env) ? "gemini" : "mock-only",
          model: resolveModel(env),
          models: GEMINI_MODELS,
          keyTiers: KEY_TIERS,
          keys: availableKeys(env),
          gateway: env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID ? "ai-gateway" : "direct",
          auth: env.GENERATE_TOKEN ? "token-required" : "open",
        });
      }
      if (url.pathname.startsWith("/scenes/") && req.method === "GET") return await serveScene(url.pathname, env);
      if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: (e as Error).message }, 500);
    }
    return env.ASSETS.fetch(req);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runSchedule(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;

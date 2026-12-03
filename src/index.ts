// ELF-MN1 ジオラマ生成 PoC：Worker のエントリポイント
//
//   POST /api/generate       生成を依頼する（model / keyTier でモデルとキーを選べる）
//                            mode=code（既定）… LLM がコードを書き、Browser Run で GLB 化（ジョブ。202 で jobId を返す）
//                            mode=json        … パーツ方式（LLM は設計JSONだけ。その場で GLB を返す）
//                            mode=mock        … LLM を使わないモック（その場で返す）
//                            mode=tripo       … Tripo の 3D 生成 API で作る（ジョブ。TRIPO_API_KEY が必要。1回 $0.20〜）
//   GET  /api/jobs/<id>      ジョブの状態（進み具合・結果）
//   GET  /api/scenes         生成履歴（新しい順）
//   GET  /api/settings       定時生成の設定と次回予定
//   POST /api/settings       定時生成の設定を保存（一部だけでも可。例：{"enabled": false}）
//   GET  /api/health         設定状況の確認
//   GET  /scenes/latest.json, /scenes/<id>.{glb,json,png,js}   R2 から配信（Unity もここを読む）
//   /harness/                ハーネス（Browser Run にはネット越しでなく直接渡す。手で開いてコードを試すこともできる）
//   それ以外                 public/ の確認用ビューア
//   scheduled（Cron 毎分）   config/settings.json が ON で、間隔が経っていて、前のジョブが終わっていればジョブを作る

import { JOB_METHODS, loadExample, type Env, type GenerateParams } from "./env";
import { availableKeys, GEMINI_MODELS, hasAnyKey, KEY_TIERS, resolveModel } from "./gemini";
import { buildGlb } from "./glb";
import { designWithGemini } from "./llm";
import { mockScene } from "./mock";
import {
  ACTIVE_JOB_STATUSES,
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
import {
  ID_PATTERN,
  newId,
  putJson,
  putUpload,
  readHistory,
  readJob,
  readJson,
  saveScene,
  writeJob,
  type SceneMeta,
} from "./storage";
import { hasTripoKey, TRIPO_KEY_MISSING, TRIPO_OPTIONS } from "./tripo";

export { GenerateWorkflow } from "./workflow";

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

type Mode = "code" | "json" | "mock" | "tripo";

interface GenerateRequest {
  prompt: string;
  mode: Mode;
  image?: { mimeType: string; base64: string };
  /** 使う Gemini モデル（GEMINI_MODELS のどれか。それ以外は既定） */
  model?: string;
  /** 使うキー（paid / free。それ以外は paid） */
  keyTier?: string;
  /** 設計JSONを直接渡してパーツ方式の GLB 化だけ試す */
  spec?: unknown;
}

function parseMode(v: unknown, legacyMock: boolean): Mode {
  if (legacyMock) return "mock";
  return v === "json" || v === "mock" || v === "tripo" ? v : "code";
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

async function parseGenerateRequest(req: Request): Promise<GenerateRequest> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const prompt = String(form.get("prompt") ?? "");
    const mode = parseMode(form.get("mode"), form.get("mock") === "true" || form.get("mock") === "on");
    const file = form.get("image");
    let image: GenerateRequest["image"];
    if (file && typeof file === "object" && "arrayBuffer" in file && (file as File).size > 0) {
      const f = file as File;
      if (f.size > MAX_IMAGE_BYTES) throw new Error("image is larger than 4MB");
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) throw new Error("image must be png, jpeg or webp");
      image = { mimeType: f.type, base64: toBase64(await f.arrayBuffer()) };
    }
    return { prompt, image, mode, model: str(form.get("model")), keyTier: str(form.get("keyTier")) };
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    prompt: typeof body.prompt === "string" ? body.prompt : "",
    mode: parseMode(body.mode, body.mock === true),
    model: str(body.model),
    keyTier: str(body.keyTier),
    spec: body.spec,
  };
}

/** コード生成ジョブを作る。手動生成と Cron の両方から使う */
async function startJob(
  env: Env,
  input: Omit<GenerateParams, "id" | "imageKey"> & { image?: GenerateRequest["image"] },
): Promise<string> {
  const id = newId();
  const imageKey = input.image ? await putUpload(env, id, input.image) : undefined;
  await writeJob(env, { id, phase: "queued", attempt: 0 });
  const { image: _image, ...rest } = input;
  await env.GENERATE.create({ id, params: { ...rest, id, imageKey } });
  return id;
}

async function handleGenerate(req: Request, env: Env): Promise<Response> {
  if (!authorized(req, env)) return json({ error: "unauthorized" }, 401);

  let input: GenerateRequest;
  try {
    input = await parseGenerateRequest(req);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
  const prompt = input.prompt.slice(0, 2000);

  // Tripo 方式：キーが無ければ、ジョブを作らずに理由を返す
  if (input.mode === "tripo") {
    if (!hasTripoKey(env)) return json({ error: TRIPO_KEY_MISSING }, 400);
    if (input.image && !/^image\/(png|jpeg)$/.test(input.image.mimeType)) {
      return json({ error: "Tripo accepts only PNG or JPEG reference images. Convert the image or remove it." }, 400);
    }
    const jobId = await startJob(env, {
      prompt,
      method: "tripo",
      image: input.image,
      model: input.model,
      keyTier: input.keyTier,
      trigger: "manual",
    });
    return json({ jobId, status: "queued", poll: `/api/jobs/${jobId}` }, 202);
  }

  // コード生成方式：ジョブを作ってすぐ返す（生成には数分かかる）
  if (input.mode === "code" && input.spec === undefined) {
    const jobId = await startJob(env, {
      prompt,
      image: input.image,
      model: input.model,
      keyTier: input.keyTier,
      trigger: "manual",
    });
    return json({ jobId, status: "queued", poll: `/api/jobs/${jobId}` }, 202);
  }

  // パーツ方式・モック：その場で作って返す
  const id = newId();
  let spec: SceneSpec;
  let source: string;
  let model: string | undefined;
  let keyTier: string | undefined;
  let via: string | undefined;
  let error: string | undefined;
  if (input.spec !== undefined) {
    try {
      spec = normalizeScene(input.spec);
      source = "spec";
    } catch (e) {
      return json({ error: `invalid spec: ${(e as Error).message}` }, 400);
    }
  } else if (input.mode === "mock" || !hasAnyKey(env)) {
    spec = mockScene(prompt);
    source = "mock";
  } else {
    try {
      const r = await designWithGemini(env, { prompt, image: input.image, model: input.model, keyTier: input.keyTier });
      spec = r.spec;
      model = r.model;
      keyTier = r.keyTier;
      via = r.via;
      source = "gemini";
    } catch (e) {
      // 選んだ種類のキーが未登録の場合もここに来る。理由は error に残る
      error = (e as Error).message;
      model = resolveModel(env, input.model);
      console.error("LLM failed, falling back to mock:", error);
      spec = mockScene(prompt);
      source = "mock-fallback";
    }
  }

  const { glb, stats } = await buildGlb(spec, `${id}:${prompt}`);
  const meta = await saveScene(
    env,
    {
      id,
      title: spec.title,
      theme: spec.theme,
      prompt,
      hasImage: !!input.image,
      mode: source === "gemini" || source === "spec" ? "json" : "mock",
      source,
      trigger: "manual",
      model,
      keyTier,
      via,
      error,
      createdAt: new Date().toISOString(),
      stats,
    },
    { glb, detail: { spec } },
  );
  return json({ ...meta, spec }, 201);
}

async function handleJob(id: string, env: Env): Promise<Response> {
  if (!new RegExp(`^${ID_PATTERN}$`).test(id)) return json({ error: "not found" }, 404);
  const progress = await readJob(env, id);
  let status: string = progress?.phase === "done" ? "complete" : "unknown";
  let output: SceneMeta | undefined;
  let error: unknown;
  try {
    const instance = await env.GENERATE.get(id);
    const s = await instance.status();
    status = s.status;
    output = s.output as SceneMeta | undefined;
    error = s.error;
  } catch (e) {
    if (!progress) return json({ error: "not found" }, 404);
    error = (e as Error).message;
  }
  return json({ id, status, progress, output, error }, 200, { "cache-control": "no-store" });
}

// ---------- 定時生成 ----------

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
      methods: JOB_METHODS,
      tripo: hasTripoKey(env),
      limits: INTERVAL_LIMITS,
    },
    status,
    { "cache-control": "no-store" },
  );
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

/** 前回の定時ジョブがまだ動いているか（確認できなければ「終わった」とみなす） */
async function jobStillRunning(env: Env, jobId: string | undefined): Promise<boolean> {
  if (!jobId) return false;
  try {
    const s = await (await env.GENERATE.get(jobId)).status();
    return (ACTIVE_JOB_STATUSES as readonly string[]).includes(s.status);
  } catch {
    return false;
  }
}

/** Cron（毎分）から呼ばれる。OFF・間隔未到達・前のジョブが実行中なら、何もせずに終わる */
async function runSchedule(env: Env, now: number): Promise<void> {
  const settings = await readSettings(env);
  if (!settings.enabled) return;
  const state = await readState(env);
  if (!isDue(settings, state, now)) return;
  // コード生成は修正込みで 10 分を超えることもある。重ねて走らせない
  if (await jobStillRunning(env, state.lastJobId)) {
    console.log(`scheduled generation skipped: job ${state.lastJobId} is still running`);
    return;
  }

  // 先に実行時刻を書いておく：失敗しても毎分やり直して課金が膨らまないように
  const runAt = new Date(now).toISOString();
  if (settings.method === "tripo" && !hasTripoKey(env)) {
    // キーが無いまま予備の方式のシーンを作り続けないよう、ジョブを作らずに理由だけ残す
    await putJson(env, STATE_KEY, { ...state, lastRunAt: runAt, lastError: TRIPO_KEY_MISSING } satisfies ScheduleState);
    return;
  }
  await putJson(env, STATE_KEY, { ...state, lastRunAt: runAt, lastError: undefined } satisfies ScheduleState);
  try {
    const jobId = await startJob(env, {
      prompt: settings.prompt,
      method: settings.method,
      model: settings.model,
      keyTier: settings.keyTier,
      mock: settings.mock,
      trigger: "schedule",
    });
    await putJson(env, STATE_KEY, { lastRunAt: runAt, lastJobId: jobId, lastSceneId: state.lastSceneId } satisfies ScheduleState);
    console.log(`scheduled generation started: job ${jobId}`);
  } catch (e) {
    const lastError = (e as Error).message;
    console.error("scheduled generation failed to start:", lastError);
    await putJson(env, STATE_KEY, { lastRunAt: runAt, lastSceneId: state.lastSceneId, lastError } satisfies ScheduleState);
  }
}

async function serveScene(path: string, env: Env): Promise<Response> {
  const m = path.match(new RegExp(`^/scenes/(latest\\.json|${ID_PATTERN}\\.(glb|json|png|js))$`));
  if (!m) return json({ error: "not found" }, 404);
  const obj = await env.SCENES.get(path.slice(1));
  if (!obj) return json({ error: "not found" }, 404);
  const headers = new Headers(CORS);
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", path.endsWith("latest.json") ? "no-store" : "public, max-age=31536000, immutable");
  return new Response(obj.body, { headers });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    try {
      if (url.pathname === "/api/generate" && req.method === "POST") return await handleGenerate(req, env);
      if (url.pathname.startsWith("/api/jobs/") && req.method === "GET") return await handleJob(url.pathname.slice(10), env);
      if (url.pathname === "/api/scenes" && req.method === "GET") return json(await readHistory(env));
      if (url.pathname === "/api/settings" && (req.method === "GET" || req.method === "POST")) {
        return await handleSettings(req, env);
      }
      if (url.pathname === "/api/example" && req.method === "GET") {
        return new Response(await loadExample(env), { headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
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
          browser: !!env.BROWSER,
          workflow: !!env.GENERATE,
          methods: JOB_METHODS,
          // Tripo：キーがあるか（値は返さない）、使うモデル、テクスチャを縮める Images バインディングがあるか
          tripo: hasTripoKey(env),
          tripoModel: TRIPO_OPTIONS.model,
          images: !!env.IMAGES,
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

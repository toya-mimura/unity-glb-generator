// ELF-MN1 ジオラマ生成 PoC：Worker のエントリポイント
//
//   POST /api/generate       生成を依頼する
//                            mode=code（既定）… LLM がコードを書き、Browser Run で GLB 化（ジョブ。202 で jobId を返す）
//                            mode=json        … パーツ方式（LLM は設計JSONだけ。その場で GLB を返す）
//                            mode=mock        … LLM を使わないモック（その場で返す）
//   GET  /api/jobs/<id>      ジョブの状態（進み具合・結果）
//   GET  /api/scenes         生成履歴（新しい順）
//   GET  /api/health         設定状況の確認
//   GET  /scenes/latest.json, /scenes/<id>.{glb,json,png,js}   R2 から配信（Unity もここを読む）
//   /harness/                Browser Run が開くハーネス（手で開いてコードを試すこともできる）
//   それ以外                 public/ の確認用ビューア

import { loadExample, type Env } from "./env";
import { buildGlb } from "./glb";
import { designWithGemini } from "./llm";
import { mockScene } from "./mock";
import { normalizeScene, type SceneSpec } from "./schema";
import { ID_PATTERN, newId, putUpload, readHistory, readJob, saveScene, writeJob, type SceneMeta } from "./storage";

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

type Mode = "code" | "json" | "mock";

interface GenerateRequest {
  prompt: string;
  mode: Mode;
  image?: { mimeType: string; base64: string };
  /** 設計JSONを直接渡してパーツ方式の GLB 化だけ試す */
  spec?: unknown;
}

function parseMode(v: unknown, legacyMock: boolean): Mode {
  if (legacyMock) return "mock";
  return v === "json" || v === "mock" ? v : "code";
}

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
    return { prompt, image, mode };
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    prompt: typeof body.prompt === "string" ? body.prompt : "",
    mode: parseMode(body.mode, body.mock === true),
    spec: body.spec,
  };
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
  const id = newId();

  // コード生成方式：ジョブを作ってすぐ返す（生成には1〜数分かかる）
  if (input.mode === "code" && input.spec === undefined) {
    const imageKey = input.image ? await putUpload(env, id, input.image) : undefined;
    const origin = env.PUBLIC_ORIGIN || new URL(req.url).origin;
    await writeJob(env, { id, phase: "queued", attempt: 0 });
    await env.GENERATE.create({ id, params: { id, prompt, imageKey, origin } });
    return json({ jobId: id, status: "queued", poll: `/api/jobs/${id}` }, 202);
  }

  // パーツ方式・モック：その場で作って返す
  let spec: SceneSpec;
  let source: string;
  let model: string | undefined;
  let via: string | undefined;
  let error: string | undefined;
  if (input.spec !== undefined) {
    try {
      spec = normalizeScene(input.spec);
      source = "spec";
    } catch (e) {
      return json({ error: `invalid spec: ${(e as Error).message}` }, 400);
    }
  } else if (input.mode === "mock" || !env.GEMINI_API_KEY) {
    spec = mockScene(prompt);
    source = "mock";
  } else {
    try {
      const r = await designWithGemini(env, { prompt, image: input.image });
      spec = r.spec;
      model = r.model;
      via = r.via;
      source = "gemini";
    } catch (e) {
      error = (e as Error).message;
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
      mode: source === "gemini" ? "json" : source === "spec" ? "json" : "mock",
      source,
      model,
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
      if (url.pathname === "/api/example" && req.method === "GET") {
        return new Response(await loadExample(env), { headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
      }
      if (url.pathname === "/api/health") {
        return json({
          ok: true,
          llm: env.GEMINI_API_KEY ? "gemini" : "mock-only",
          model: env.GEMINI_MODEL,
          gateway: env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID ? "ai-gateway" : "direct",
          auth: env.GENERATE_TOKEN ? "token-required" : "open",
          browser: !!env.BROWSER,
          workflow: !!env.GENERATE,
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
} satisfies ExportedHandler<Env>;

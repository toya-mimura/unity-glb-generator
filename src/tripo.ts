// 【Tripo 方式】3D 生成 API（Tripo）にモデルを1つ作らせる。
//
//   ① Gemini がリクエストから「Tripo 用の英語プロンプト」と mood（太陽・環境光・背景・ブルーム）を決める（planTripo）
//      Gemini が使えないときはプロンプトをそのまま渡し、mood は DEFAULT_MOOD にする
//   ② Tripo にタスクを作る（text-to-model。参照画像があれば image-to-model）
//   ③ GET /v3/tasks/{id} で終わるまで待つ（Workflow の step.sleep で間を空ける。1秒に1回まで）
//   ④ 成功したら output.model_url の GLB をすぐ取りに行く（URL の期限は短い）→ tripo-glb.ts で箱に収める
//
// Tripo が作るのは「物1つ」で、ライトや背景は入っていない。演出は mood として extras に入れ、ビューア / Unity で反映する。
// API の仕様は https://developers.tripo3d.ai/ （2026-12-03 時点の v3）。エンドポイントや引数を変えるときは必ずそこで確かめる。

import { callGemini, hasAnyKey, type GeminiChoice, type GeminiEnv, type GeminiImage } from "./gemini";
import { DEFAULT_MOOD, GEMINI_MOOD_SCHEMA, normalizeMood, type Mood } from "./schema";

export interface TripoEnv {
  /** Tripo の API キー（Secret。tsk_...） */
  TRIPO_API_KEY?: string;
  /** テスト用：Tripo API の代わりに呼ぶ URL（例 http://127.0.0.1:8791/v3）。本番では空にする */
  TRIPO_BASE_URL?: string;
}

const DEFAULT_BASE_URL = "https://openapi.tripo3d.ai/v3";

/**
 * Tripo に渡す設定。料金（2026-12 時点）：text-to-model は標準テクスチャで $0.20、image-to-model は $0.30。
 * texture_quality を "detailed" / "extreme" にしたり、smart_low_poly・quad を使うと追加料金がかかる。
 */
export const TRIPO_OPTIONS = {
  model: "v3.1-20260211",
  // 三角形の上限。コード生成と同じ予算（CODE_BUDGET.maxTriangles = 6万）に余裕を持たせる。超えたら inspectGlb で落とす
  face_limit: 50000,
  texture: true,
  pbr: true,
  // 標準品質（追加料金なし）。どうせ 512px に縮めるので detailed にする意味は薄い
  texture_quality: "standard",
  geometry_quality: "standard",
  // compress（"geometry" = meshopt）は使わない：Worker 側の後処理（gltf-transform）と Unity の glTFast の両方に
  // デコーダーを足す必要がある。GLB は後処理でテクスチャを 512px に縮めるので、圧縮なしでも十分小さい
  // export_orientation も指定しない（向きは Tripo の既定のまま。ドキュメントに正面の向きの説明がない）
} as const;

/** 待つ間隔と回数。生成は 10〜120 秒ほど。混んでいるときのために 6 分まで待つ */
export const TRIPO_POLL = { intervalSeconds: 5, maxPolls: 72 } as const;

export function hasTripoKey(env: TripoEnv): boolean {
  return !!env.TRIPO_API_KEY;
}

export const TRIPO_KEY_MISSING =
  "TRIPO_API_KEY is not set. Register a Tripo API key with `wrangler secret put TRIPO_API_KEY` " +
  "(or put TRIPO_API_KEY=... in .dev.vars for `wrangler dev`) to use mode=tripo.";

export class TripoError extends Error {
  constructor(
    message: string,
    /** HTTP ステータス（ネットワークエラーなら 0） */
    readonly status: number,
    /** Tripo のエラーコード（例 2010 = 残高不足、2000 = 同時実行数の上限、1007 = レート制限） */
    readonly code?: number,
  ) {
    super(message);
    this.name = "TripoError";
  }
  /** 待てば通る可能性があるもの（レート制限・同時実行数・Tripo 側の 5xx） */
  get retryable(): boolean {
    return this.status === 429 || this.status >= 500 || this.status === 0;
  }
}

function baseUrl(env: TripoEnv): string {
  return (env.TRIPO_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
}

function authHeaders(env: TripoEnv): Record<string, string> {
  if (!env.TRIPO_API_KEY) throw new TripoError(TRIPO_KEY_MISSING, 401);
  return { authorization: `Bearer ${env.TRIPO_API_KEY}` };
}

/** Tripo の応答は { code: 0, data } / 失敗は { code, message, suggestion }。data を返すか、理由つきで投げる */
async function readEnvelope<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let body: { code?: number; data?: T; message?: string; suggestion?: string } = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (!res.ok || body.code !== 0 || body.data === undefined) {
    const detail = [body.message, body.suggestion].filter(Boolean).join(" / ") || text.slice(0, 300);
    throw new TripoError(`Tripo ${what} failed (HTTP ${res.status}, code ${body.code ?? "?"}): ${detail}`, res.status, body.code);
  }
  return body.data;
}

async function tripoFetch(url: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    throw new TripoError(`Tripo ${what} failed (network): ${(e as Error).message}`, 0);
  }
}

/** 参照画像を Tripo に上げて file_token をもらう（アップロードは PNG / JPEG のみ） */
async function uploadImage(env: TripoEnv, image: GeminiImage): Promise<string> {
  if (!/^image\/(png|jpeg)$/.test(image.mimeType)) {
    throw new TripoError(`Tripo accepts only PNG or JPEG reference images (got ${image.mimeType})`, 400);
  }
  const bin = atob(image.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const form = new FormData();
  form.set("file", new Blob([bytes], { type: image.mimeType }), image.mimeType === "image/png" ? "reference.png" : "reference.jpg");
  const res = await tripoFetch(`${baseUrl(env)}/files`, { method: "POST", headers: authHeaders(env), body: form }, "upload");
  const data = await readEnvelope<{ file_token?: string }>(res, "upload");
  if (!data.file_token) throw new TripoError("Tripo upload returned no file_token", res.status);
  return data.file_token;
}

export interface TripoTaskInput {
  /** 英語のプロンプト（text-to-model。1024 文字まで） */
  prompt: string;
  negativePrompt?: string;
  /** あれば image-to-model（プロンプトは使われない） */
  image?: GeminiImage;
}

/**
 * タスクを作って task_id を返す。
 * 注意：応答が失われても Tripo 側ではタスクができている（＝課金される）ことがあるので、呼ぶ側で安易にやり直さない
 */
export async function createTripoTask(env: TripoEnv, input: TripoTaskInput): Promise<{ taskId: string; type: string }> {
  let path: string;
  let body: Record<string, unknown>;
  if (input.image) {
    path = "/generation/image-to-model";
    body = { ...TRIPO_OPTIONS, input: await uploadImage(env, input.image) };
  } else {
    path = "/generation/text-to-model";
    body = { ...TRIPO_OPTIONS, prompt: input.prompt.slice(0, 1024) };
    if (input.negativePrompt) body.negative_prompt = input.negativePrompt.slice(0, 255);
  }
  const res = await tripoFetch(
    `${baseUrl(env)}${path}`,
    { method: "POST", headers: { ...authHeaders(env), "content-type": "application/json" }, body: JSON.stringify(body) },
    "create task",
  );
  const data = await readEnvelope<{ task_id?: string }>(res, "create task");
  if (!data.task_id) throw new TripoError("Tripo create task returned no task_id", res.status);
  return { taskId: data.task_id, type: input.image ? "image_to_model" : "text_to_model" };
}

export type TripoStatus = "queued" | "running" | "success" | "failed" | "cancelled" | "banned" | "expired" | "unknown";

export interface TripoTask {
  status: TripoStatus;
  progress: number;
  modelUrl?: string;
  renderedImageUrl?: string;
  error?: string;
  /** 実際にかかった金額（USD の文字列）とクレジット */
  costAmount?: string;
  creditsConsumed?: number;
}

/** 終わった（成功・失敗・取消）かどうか。unknown は「まだ」とみなし、回数の上限で打ち切る */
export function isTerminal(s: TripoStatus): boolean {
  return s !== "queued" && s !== "running" && s !== "unknown";
}

export async function getTripoTask(env: TripoEnv, taskId: string): Promise<TripoTask> {
  const res = await tripoFetch(`${baseUrl(env)}/tasks/${encodeURIComponent(taskId)}`, { headers: authHeaders(env) }, "task query");
  const d = await readEnvelope<{
    status?: string;
    progress?: number;
    output?: { model_url?: string; rendered_image_url?: string };
    error_code?: number;
    error_message?: string;
    cost_amount?: string;
    credits_consumed?: number;
  }>(res, "task query");
  const known: TripoStatus[] = ["queued", "running", "success", "failed", "cancelled", "banned", "expired"];
  const status = (known as string[]).includes(d.status ?? "") ? (d.status as TripoStatus) : "unknown";
  return {
    status,
    progress: typeof d.progress === "number" ? d.progress : 0,
    modelUrl: d.output?.model_url,
    renderedImageUrl: d.output?.rendered_image_url,
    error: d.error_code || d.error_message ? `Tripo task ${status} (error_code ${d.error_code ?? "?"}): ${d.error_message ?? ""}`.trim() : undefined,
    costAmount: d.cost_amount,
    creditsConsumed: d.credits_consumed,
  };
}

/** 出力ファイルを取りに行く（model_url は署名つきで期限が短いので、成功を見たらすぐ呼ぶ。Authorization は付けない） */
export async function downloadTripoFile(url: string, maxBytes = 100 * 1024 * 1024): Promise<Uint8Array> {
  if (!/^https?:\/\//.test(url)) throw new TripoError(`Tripo returned an invalid file URL`, 0);
  const res = await tripoFetch(url, {}, "download");
  if (!res.ok) throw new TripoError(`Tripo download failed (HTTP ${res.status}); the URL may have expired`, res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new TripoError(`Tripo output is too large (${buf.byteLength} bytes)`, 0);
  return buf;
}

// ---------- Gemini：Tripo 用のプロンプトと mood ----------

export interface TripoPlan {
  title: string;
  theme: string;
  /** Tripo に渡す英語のプロンプト */
  tripoPrompt: string;
  negativePrompt?: string;
  mood: Mood;
  /** gemini = Gemini が決めた / default = Gemini を使えなかったので固定の mood */
  plannedBy: "gemini" | "default";
  model?: string;
  keyTier?: string;
  via?: string;
  /** Gemini が失敗したときの理由（生成は続ける） */
  planError?: string;
}

const PLAN_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    theme: { type: "STRING" },
    tripoPrompt: { type: "STRING" },
    negativePrompt: { type: "STRING" },
    mood: GEMINI_MOOD_SCHEMA,
  },
  required: ["title", "theme", "tripoPrompt", "mood"],
} as const;

export const TRIPO_PLAN_SYSTEM = `You art-direct a piece for Sony's ELF-MN1, a 6-inch PORTRAIT glasses-free 3D display.
The 3D model itself is made by Tripo, a text-to-3D service that sculpts ONE textured mesh from an English prompt.
Your job: turn the user's request (it may be in Japanese) into
- tripoPrompt: an English prompt for Tripo, at most 600 characters. Describe ONE cohesive model: its subject, shape, materials,
  colors, style and small details. Tripo cannot place lights, a sky or a background, so do not describe them.
  The model is scaled to fit a box 1 wide x 1.8 tall x 1 deep, so prefer a silhouette that is taller than it is wide.
  Choose the subject and composition from the request; if the request is a whole scene, describe it as one self-contained
  sculpted piece (for example a vignette on a small base, or the single most telling object). Do not add subjects the request does not imply.
- negativePrompt: short English list of things to avoid (at most 200 characters), e.g. "blurry texture, floating parts, text".
- title: short English title. theme: one sentence.
- mood: the lighting the app recreates around the model. sunAzimuth (deg, 0 = light from the front), sunElevation (5-85),
  sunColor, sunIntensity (1-4), ambientColor, bloom (0-1, more at night), tint, background (color behind the model).
  Match the request's time of day and atmosphere.
If an image is given, it is the reference for the model itself; base title, theme and mood on it.`;

/** 既定の Tripo プロンプト（リクエストが空で、Gemini も使えないとき） */
const SURPRISE_PROMPT = "a charming, highly detailed miniature sculpture with a tall silhouette, hand-painted look";

function defaultPlan(prompt: string, planError?: string): TripoPlan {
  const p = prompt.trim();
  return {
    title: p ? p.slice(0, 40) : "Tripo model",
    theme: p.slice(0, 200),
    tripoPrompt: p || SURPRISE_PROMPT,
    mood: { ...DEFAULT_MOOD },
    plannedBy: "default",
    planError,
  };
}

/** Gemini で Tripo 用のプロンプトと mood を決める。失敗しても投げず、固定の mood で続ける */
export async function planTripo(
  env: GeminiEnv,
  input: GeminiChoice & { prompt: string; image?: GeminiImage },
): Promise<TripoPlan> {
  if (!hasAnyKey(env)) return defaultPlan(input.prompt, "no Gemini key; used the request as the Tripo prompt and the default mood");
  try {
    const r = await callGemini(env, {
      system: TRIPO_PLAN_SYSTEM,
      texts: [input.prompt.trim() ? `Request:\n${input.prompt}` : "Request: (none) Surprise me with something delightful."],
      image: input.image,
      responseSchema: PLAN_SCHEMA,
      temperature: 0.8,
      model: input.model,
      keyTier: input.keyTier,
    });
    const raw = JSON.parse(r.text) as Record<string, unknown>;
    const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    const tripoPrompt = s(raw.tripoPrompt, 1000);
    if (!tripoPrompt) throw new Error("Gemini returned an empty tripoPrompt");
    return {
      title: s(raw.title, 80) || "Tripo model",
      theme: s(raw.theme, 200),
      tripoPrompt,
      negativePrompt: s(raw.negativePrompt, 255) || undefined,
      mood: normalizeMood(raw.mood),
      plannedBy: "gemini",
      model: r.model,
      keyTier: r.keyTier,
      via: r.via,
    };
  } catch (e) {
    return defaultPlan(input.prompt, `Gemini planning failed: ${(e as Error).message}`.slice(0, 500));
  }
}

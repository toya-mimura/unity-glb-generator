// Gemini API の呼び出し（AI Gateway が設定されていればそこ経由）。
// コード生成方式（codegen.ts）とパーツ方式（llm.ts）で共通に使う。
// モデルの選択（GEMINI_MODELS）とキーの種類（有料 / 無料）の切り替えもここで決める。

export interface GeminiEnv {
  /** 有料プランのキー（既定） */
  GEMINI_API_KEY?: string;
  /** 無料枠のキー（任意） */
  GEMINI_API_KEY_FREE?: string;
  GEMINI_MODEL?: string;
  CF_ACCOUNT_ID?: string;
  AI_GATEWAY_ID?: string;
  CF_AIG_TOKEN?: string;
  /** テスト用：Gemini API の代わりに呼ぶ URL（例 http://127.0.0.1:8790）。本番では空にする */
  GEMINI_BASE_URL?: string;
}

// ---------- モデル ----------

/** ビューア / 定時生成で選べるモデル。増やすときはここに足す（先頭が既定） */
export const GEMINI_MODELS = ["gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"] as const;
export type GeminiModel = (typeof GEMINI_MODELS)[number];

export function isGeminiModel(v: unknown): v is GeminiModel {
  return typeof v === "string" && (GEMINI_MODELS as readonly string[]).includes(v);
}

/** リクエスト指定 → env.GEMINI_MODEL → GEMINI_MODELS[0] の順で決める。一覧にないモデルは使わない */
export function resolveModel(env: GeminiEnv, requested?: unknown): GeminiModel {
  if (isGeminiModel(requested)) return requested;
  if (isGeminiModel(env.GEMINI_MODEL)) return env.GEMINI_MODEL;
  return GEMINI_MODELS[0];
}

// ---------- キーの種類 ----------

/** キーの種類。値そのものは Secret にだけ置き、画面や R2 では種類名だけを扱う（先頭が既定） */
export const KEY_TIERS = ["paid", "free"] as const;
export type KeyTier = (typeof KEY_TIERS)[number];

export function isKeyTier(v: unknown): v is KeyTier {
  return typeof v === "string" && (KEY_TIERS as readonly string[]).includes(v);
}

export function resolveKeyTier(v: unknown): KeyTier {
  return isKeyTier(v) ? v : KEY_TIERS[0];
}

function apiKeyFor(env: GeminiEnv, tier: KeyTier): string | undefined {
  return tier === "free" ? env.GEMINI_API_KEY_FREE : env.GEMINI_API_KEY;
}

/** どのキーが登録されているか（値は返さない） */
export function availableKeys(env: GeminiEnv): Record<KeyTier, boolean> {
  return { paid: !!env.GEMINI_API_KEY, free: !!env.GEMINI_API_KEY_FREE };
}

export function hasAnyKey(env: GeminiEnv): boolean {
  return KEY_TIERS.some((t) => !!apiKeyFor(env, t));
}

/** 呼び出しごとに選べる項目（ビューア・定時生成の設定から来る） */
export interface GeminiChoice {
  model?: string;
  keyTier?: string;
}

// ---------- 呼び出し ----------

export interface GeminiImage {
  mimeType: string;
  base64: string;
}

export interface GeminiRequest extends GeminiChoice {
  system: string;
  /** user ターンのテキスト（複数可） */
  texts: string[];
  image?: GeminiImage;
  /** 指定すると JSON の構造化出力 */
  responseSchema?: unknown;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface GeminiResult {
  text: string;
  model: GeminiModel;
  keyTier: KeyTier;
  via: "ai-gateway" | "direct";
  usage?: { promptTokens?: number; outputTokens?: number; thoughtsTokens?: number };
  finishReason?: string;
}

// ストリーミング（SSE）で受け取る。非ストリーミングの generateContent は、返事が全部できるまで何も返ってこず、
// 約2分を超えると 524（タイムアウト）で切られる（コード生成は 2〜5 分かかる。特に gemini-4-neon は毎回超える）。
// ストリーミングなら書いた端から少しずつ返ってくるので、途中で切られない
function endpoint(env: GeminiEnv, model: string): string {
  const path = `v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  if (env.GEMINI_BASE_URL) return `${env.GEMINI_BASE_URL.replace(/\/$/, "")}/${path}`;
  if (env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID) {
    return `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.AI_GATEWAY_ID}/google-ai-studio/${path}`;
  }
  return `https://generativelanguage.googleapis.com/${path}`;
}

export async function callGemini(env: GeminiEnv, req: GeminiRequest): Promise<GeminiResult> {
  const keyTier = resolveKeyTier(req.keyTier);
  const apiKey = apiKeyFor(env, keyTier);
  if (!apiKey) throw new Error(`${keyTier === "free" ? "GEMINI_API_KEY_FREE" : "GEMINI_API_KEY"} is not set`);
  const model = resolveModel(env, req.model);

  const parts: unknown[] = req.texts.map((text) => ({ text }));
  if (req.image) parts.push({ inline_data: { mime_type: req.image.mimeType, data: req.image.base64 } });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-goog-api-key": apiKey,
  };
  if (env.CF_AIG_TOKEN) headers["cf-aig-authorization"] = `Bearer ${env.CF_AIG_TOKEN}`;

  const generationConfig: Record<string, unknown> = {
    temperature: req.temperature ?? 0.9,
    // 考えている間も「思考の要約」を流してもらう。最初の1片が約2分出てこないと 524 で切られるため（本文には入れない）
    thinkingConfig: { includeThoughts: true },
  };
  if (req.maxOutputTokens) generationConfig.maxOutputTokens = req.maxOutputTokens;
  if (req.responseSchema) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = req.responseSchema;
  }

  const res = await fetch(endpoint(env, model), {
    method: "POST",
    headers,
    body: JSON.stringify({
      system_instruction: { parts: [{ text: req.system }] },
      contents: [{ role: "user", parts }],
      generationConfig,
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini ${res.status}: ${body.slice(0, 500)}`);
  }

  // SSE の各イベント（data: {...}）をつなぐ。思考（thought）パートは除き、本文だけを集める
  let text = "";
  let finishReason: string | undefined;
  let usage: GeminiChunk["usageMetadata"];
  for await (const chunk of readSse(res)) {
    if (chunk.error) throw new Error(`Gemini stream error: ${JSON.stringify(chunk.error).slice(0, 500)}`);
    const cand = chunk.candidates?.[0];
    text += cand?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
    if (cand?.finishReason) finishReason = cand.finishReason;
    if (chunk.usageMetadata) usage = chunk.usageMetadata;
  }
  if (!text) throw new Error(`Gemini returned no text (finishReason: ${finishReason ?? "unknown"})`);
  if (finishReason && finishReason !== "STOP") {
    // MAX_TOKENS などで途中で止まった。コード生成なら壊れたコードになるので、理由を残して失敗にする
    throw new Error(`Gemini stopped early (finishReason: ${finishReason}, ${text.length} chars)`);
  }

  return {
    text,
    model,
    keyTier,
    via: env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID ? "ai-gateway" : "direct",
    finishReason,
    usage: {
      promptTokens: usage?.promptTokenCount,
      outputTokens: usage?.candidatesTokenCount,
      thoughtsTokens: usage?.thoughtsTokenCount,
    },
  };
}

interface GeminiChunk {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: unknown;
}

/** Server-Sent Events を読み、data: 行の JSON を1つずつ返す */
async function* readSse(res: Response): AsyncGenerator<GeminiChunk> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  const parse = (event: string): GeminiChunk | undefined => {
    const data = event
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") return undefined;
    try {
      return JSON.parse(data) as GeminiChunk;
    } catch {
      return undefined;
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let m: RegExpExecArray | null;
    while ((m = /\r?\n\r?\n/.exec(buf))) {
      const event = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      const chunk = parse(event);
      if (chunk) yield chunk;
    }
  }
  const last = parse(buf);
  if (last) yield last;
}

// Gemini API の呼び出し（AI Gateway が設定されていればそこ経由）。
// JSON 方式（llm.ts）とコード生成方式（codegen.ts）で共通に使う。

export const DEFAULT_MODEL = "gemini-4-hydrogen";

export interface GeminiEnv {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  CF_ACCOUNT_ID?: string;
  AI_GATEWAY_ID?: string;
  CF_AIG_TOKEN?: string;
  /** テスト用：Gemini API の代わりに呼ぶ URL（例 http://127.0.0.1:8790）。本番では空にする */
  GEMINI_BASE_URL?: string;
}

export interface GeminiImage {
  mimeType: string;
  base64: string;
}

export interface GeminiRequest {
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
  model: string;
  via: "ai-gateway" | "direct";
  usage?: { promptTokens?: number; outputTokens?: number; thoughtsTokens?: number };
  finishReason?: string;
}

function endpoint(env: GeminiEnv, model: string): string {
  const path = `v1beta/models/${encodeURIComponent(model)}:generateContent`;
  if (env.GEMINI_BASE_URL) return `${env.GEMINI_BASE_URL.replace(/\/$/, "")}/${path}`;
  if (env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID) {
    return `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.AI_GATEWAY_ID}/google-ai-studio/${path}`;
  }
  return `https://generativelanguage.googleapis.com/${path}`;
}

export async function callGemini(env: GeminiEnv, req: GeminiRequest): Promise<GeminiResult> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;

  const parts: unknown[] = req.texts.map((text) => ({ text }));
  if (req.image) parts.push({ inline_data: { mime_type: req.image.mimeType, data: req.image.base64 } });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-goog-api-key": env.GEMINI_API_KEY,
  };
  if (env.CF_AIG_TOKEN) headers["cf-aig-authorization"] = `Bearer ${env.CF_AIG_TOKEN}`;

  const generationConfig: Record<string, unknown> = { temperature: req.temperature ?? 0.9 };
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

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  };
  const cand = data.candidates?.[0];
  // 思考（thought）パートは除き、本文だけをつなぐ
  const text = cand?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
  if (!text) throw new Error(`Gemini returned no text (finishReason: ${cand?.finishReason ?? "unknown"})`);

  return {
    text,
    model,
    via: env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID ? "ai-gateway" : "direct",
    finishReason: cand?.finishReason,
    usage: {
      promptTokens: data.usageMetadata?.promptTokenCount,
      outputTokens: data.usageMetadata?.candidatesTokenCount,
      thoughtsTokens: data.usageMetadata?.thoughtsTokenCount,
    },
  };
}

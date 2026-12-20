// Worker の環境（バインディングと変数）。index.ts と workflow.ts で共有する。

import type { GeminiEnv } from "./gemini";
import type { TripoEnv } from "./tripo";

/** ジョブで作る方式：code = コード生成（Browser Run）、tripo = Tripo の 3D 生成 API */
export const JOB_METHODS = ["code", "tripo"] as const;
export type JobMethod = (typeof JOB_METHODS)[number];

export function isJobMethod(v: unknown): v is JobMethod {
  return typeof v === "string" && (JOB_METHODS as readonly string[]).includes(v);
}

export interface GenerateParams {
  id: string;
  prompt: string;
  /** 方式（省略時は code） */
  method?: JobMethod;
  /** R2 に一時保存した参照画像のキー */
  imageKey?: string;
  /** 使う Gemini モデル（GEMINI_MODELS 以外は既定に戻す） */
  model?: string;
  /** 使うキー（paid / free） */
  keyTier?: string;
  /** true なら LLM を呼ばず、お手本コードで作る（動作確認用） */
  mock?: boolean;
  /** manual = ビューア / API から、schedule = Cron の定時生成 */
  trigger: "manual" | "schedule";
}

export interface Env extends GeminiEnv, TripoEnv {
  ASSETS: Fetcher;
  SCENES: R2Bucket;
  /** Browser Run */
  BROWSER: Fetcher;
  /** コード生成ジョブ（Workflows） */
  GENERATE: Workflow<GenerateParams>;
  GENERATE_TOKEN?: string;
  /** Cloudflare Images（Tripo の GLB のテクスチャを縮める。無ければ縮めない） */
  IMAGES?: ImagesBinding;
}

/** お手本の生成モジュール（プロンプトの見本・キーが無いときの代わり） */
export async function loadExample(env: Env): Promise<string> {
  const res = await env.ASSETS.fetch(new Request("https://assets.local/harness/example-scene.js"));
  if (!res.ok) throw new Error(`example-scene.js not found (${res.status})`);
  return res.text();
}

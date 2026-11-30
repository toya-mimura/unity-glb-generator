// Worker の環境（バインディングと変数）。index.ts と workflow.ts で共有する。

import type { GeminiEnv } from "./gemini";

export interface GenerateParams {
  id: string;
  prompt: string;
  /** R2 に一時保存した参照画像のキー */
  imageKey?: string;
  /** ハーネス（/harness/）を配信しているこの Worker のオリジン。Browser Run がここを開く */
  origin: string;
}

export interface Env extends GeminiEnv {
  ASSETS: Fetcher;
  SCENES: R2Bucket;
  /** Browser Run */
  BROWSER: Fetcher;
  /** コード生成ジョブ（Workflows） */
  GENERATE: Workflow<GenerateParams>;
  GENERATE_TOKEN?: string;
  /** 定時実行など、リクエストが無いときに使う公開 URL（例 https://elf-diorama-poc.example.workers.dev） */
  PUBLIC_ORIGIN?: string;
}

/** お手本の生成モジュール（プロンプトの見本・キーが無いときの代わり） */
export async function loadExample(env: Env): Promise<string> {
  const res = await env.ASSETS.fetch(new Request("https://assets.local/harness/example-scene.js"));
  if (!res.ok) throw new Error(`example-scene.js not found (${res.status})`);
  return res.text();
}

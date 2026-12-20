// R2 への保存と読み出し（シーン本体・履歴・最新・ジョブの進み具合）。

export interface StorageEnv {
  SCENES: R2Bucket;
}

export type SceneMode = "code" | "json" | "mock" | "tripo";

export interface SceneMeta {
  id: string;
  title: string;
  theme?: string;
  prompt: string;
  hasImage: boolean;
  /** code = LLM がコードを書いた / json = パーツ方式 / mock = お手本・モック / tripo = Tripo の 3D 生成 API */
  mode: SceneMode;
  /** 生成の経路（gemini / mock / mock-fallback / json-fallback / spec / example / tripo） */
  source: string;
  /** manual = ビューア / API から、schedule = Cron の定時生成 */
  trigger?: "manual" | "schedule";
  model?: string;
  /** 使ったキーの種類（paid / free。キーの値は保存しない） */
  keyTier?: string;
  /** false = 予備の方式で作ったので latest.json を更新していない（Unity には出さない） */
  published?: boolean;
  via?: string;
  error?: string;
  attempts?: number;
  warnings?: string[];
  createdAt: string;
  glb: string;
  json: string;
  thumbnail?: string;
  code?: string;
  stats: Record<string, number>;
}

export const HISTORY_KEY = "scenes/index.json";
export const LATEST_KEY = "scenes/latest.json";
const HISTORY_MAX = 50;

export function newId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  const rand = crypto.getRandomValues(new Uint8Array(3));
  return `${stamp}-${Array.from(rand, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const ID_PATTERN = "[0-9]{8}-[0-9]{6}-[0-9a-f]{6}";

export async function readHistory(env: StorageEnv): Promise<SceneMeta[]> {
  const obj = await env.SCENES.get(HISTORY_KEY);
  if (!obj) return [];
  try {
    return (await obj.json()) as SceneMeta[];
  } catch {
    return [];
  }
}

const json = (v: unknown) => JSON.stringify(v, null, 2);

export async function readJson<T>(env: StorageEnv, key: string): Promise<T | undefined> {
  const obj = await env.SCENES.get(key);
  if (!obj) return undefined;
  try {
    return (await obj.json()) as T;
  } catch {
    return undefined;
  }
}

export function putJson(env: StorageEnv, key: string, data: unknown): Promise<R2Object> {
  return env.SCENES.put(key, json(data), { httpMetadata: { contentType: "application/json" } });
}

/**
 * シーンを保存して履歴に足す。publish=false のときは latest.json を更新しない
 * （コード生成が失敗して予備の方式で作ったものを、Unity に「最新」として出さないため）
 */
export async function saveScene(
  env: StorageEnv,
  meta: Omit<SceneMeta, "glb" | "json" | "thumbnail" | "code" | "published">,
  files: { glb: Uint8Array; detail: unknown; thumbnail?: Uint8Array | null; code?: string },
  { publish = true }: { publish?: boolean } = {},
): Promise<SceneMeta> {
  const base = `scenes/${meta.id}`;
  const full: SceneMeta = {
    ...meta,
    published: publish,
    glb: `/${base}.glb`,
    json: `/${base}.json`,
    ...(files.thumbnail ? { thumbnail: `/${base}.png` } : {}),
    ...(files.code ? { code: `/${base}.js` } : {}),
  };
  const puts: Promise<unknown>[] = [
    env.SCENES.put(`${base}.glb`, files.glb, { httpMetadata: { contentType: "model/gltf-binary" } }),
    env.SCENES.put(`${base}.json`, json({ meta: full, detail: files.detail }), { httpMetadata: { contentType: "application/json" } }),
  ];
  if (files.thumbnail) puts.push(env.SCENES.put(`${base}.png`, files.thumbnail, { httpMetadata: { contentType: "image/png" } }));
  // 生成コードは「実行させない」ため text/plain で保存・配信する
  if (files.code) puts.push(env.SCENES.put(`${base}.js`, files.code, { httpMetadata: { contentType: "text/plain; charset=utf-8" } }));
  await Promise.all(puts);

  const history = [full, ...(await readHistory(env)).filter((m) => m.id !== full.id)].slice(0, HISTORY_MAX);
  const writes: Promise<unknown>[] = [
    env.SCENES.put(HISTORY_KEY, JSON.stringify(history), { httpMetadata: { contentType: "application/json" } }),
  ];
  if (publish) writes.push(env.SCENES.put(LATEST_KEY, json(full), { httpMetadata: { contentType: "application/json" } }));
  await Promise.all(writes);
  return full;
}

// ---------- ジョブの進み具合（ビューアの表示用） ----------

export interface JobProgress {
  id: string;
  phase:
    | "queued"
    | "writing-code"
    | "running"
    | "repairing"
    | "fallback"
    | "saving"
    | "done"
    | "failed"
    // Tripo 方式：Gemini がプロンプトと mood を決める → Tripo が作る → 箱に収める
    | "tripo-planning"
    | "tripo-generating"
    | "tripo-processing";
  attempt: number;
  message?: string;
  /** Tripo の進み具合（0〜100） */
  progress?: number;
  lastError?: string;
  updatedAt: string;
}

export async function writeJob(env: StorageEnv, p: Omit<JobProgress, "updatedAt">): Promise<void> {
  await env.SCENES.put(`jobs/${p.id}.json`, json({ ...p, updatedAt: new Date().toISOString() }), {
    httpMetadata: { contentType: "application/json" },
  });
}

export async function readJob(env: StorageEnv, id: string): Promise<JobProgress | null> {
  const obj = await env.SCENES.get(`jobs/${id}.json`);
  return obj ? ((await obj.json()) as JobProgress) : null;
}

// ---------- 参照画像の一時保存（ジョブに渡すため） ----------

export async function putUpload(env: StorageEnv, id: string, image: { mimeType: string; base64: string }): Promise<string> {
  const key = `uploads/${id}`;
  await env.SCENES.put(key, image.base64, { customMetadata: { mimeType: image.mimeType } });
  return key;
}

export async function takeUpload(env: StorageEnv, key: string): Promise<{ mimeType: string; base64: string } | undefined> {
  const obj = await env.SCENES.get(key);
  if (!obj) return undefined;
  return { mimeType: obj.customMetadata?.mimeType ?? "image/png", base64: await obj.text() };
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

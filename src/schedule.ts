// 定時生成の設定と「今回走らせるか」の判定。R2 への読み書きは index.ts / workflow.ts 側で行い、ここは純粋な関数だけ置く。
//
//   config/settings.json        … ビューア / Unity が書き換える設定（ON/OFF・間隔・モデル・プロンプト）
//   config/schedule-state.json  … Cron と Workflow が書き換える実行状態（前回実行時刻・ジョブなど）
// 2つに分けているのは、設定の保存と Cron の実行が同時に起きても互いの値を上書きしないため。

import { isJobMethod, type JobMethod } from "./env";
import { GEMINI_MODELS, isGeminiModel, isKeyTier, KEY_TIERS, type GeminiModel, type KeyTier } from "./gemini";

export const SETTINGS_KEY = "config/settings.json";
export const STATE_KEY = "config/schedule-state.json";

export type IntervalUnit = "minutes" | "hours";

export interface ScheduleSettings {
  /** false なら Cron が起動しても何もしない（Unity アプリ未使用時は OFF にする） */
  enabled: boolean;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  /** 方式（code = コード生成、tripo = Tripo の 3D 生成 API。1回 $0.20〜） */
  method: JobMethod;
  /** 定時生成に使うモデル（tripo のときは、プロンプトと mood を決めるのに使う） */
  model: GeminiModel;
  /** 定時生成に使うキー（paid / free） */
  keyTier: KeyTier;
  /** 定時生成のプロンプト（空なら LLM 側の既定） */
  prompt: string;
  /** true なら LLM を呼ばずモックで生成（動作確認用） */
  mock: boolean;
  updatedAt?: string;
}

export interface ScheduleState {
  lastRunAt?: string;
  /** 前回作ったジョブ（Workflow インスタンス）の ID。終わるまで次の定時生成は始めない */
  lastJobId?: string;
  /** 前回のジョブが作ったシーン（ジョブの終了時に Workflow が書く） */
  lastSceneId?: string;
  lastError?: string;
}

/** Workflow インスタンスの状態のうち「まだ終わっていない」もの */
export const ACTIVE_JOB_STATUSES = ["queued", "running", "waiting", "waitingForPause", "paused"] as const;

/**
 * 間隔の上下限。分は 10〜1440（24時間）、時間は 1〜168（1週間）。
 * コード生成は1件 4 分前後（修正が入るとさらに）かかるので、余裕を見て最短 10 分にする。
 * 前のジョブが終わっていなければその回は飛ばすので、重なることはない
 */
export const INTERVAL_LIMITS: Record<IntervalUnit, { min: number; max: number }> = {
  minutes: { min: 10, max: 1440 },
  hours: { min: 1, max: 168 },
};

export const DEFAULT_SETTINGS: ScheduleSettings = {
  enabled: false,
  intervalValue: 12,
  intervalUnit: "hours",
  method: "code",
  model: GEMINI_MODELS[0],
  keyTier: KEY_TIERS[0],
  prompt: "",
  mock: false,
};

/**
 * 外から来た設定（一部だけでもよい）を、現在の設定に重ねて正規化する。
 * 未知の値は無視し、数値は範囲に丸める。Unity から {"enabled": false} だけ送る使い方を想定。
 */
export function mergeSettings(current: ScheduleSettings, patch: unknown): ScheduleSettings {
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const next: ScheduleSettings = { ...current };

  if (typeof p.enabled === "boolean") next.enabled = p.enabled;
  if (p.intervalUnit === "minutes" || p.intervalUnit === "hours") next.intervalUnit = p.intervalUnit;
  if (p.intervalValue !== undefined) {
    const n = Math.round(Number(p.intervalValue));
    if (Number.isFinite(n)) next.intervalValue = n;
  }
  const lim = INTERVAL_LIMITS[next.intervalUnit];
  next.intervalValue = Math.min(lim.max, Math.max(lim.min, next.intervalValue));

  if (isJobMethod(p.method)) next.method = p.method;
  if (isGeminiModel(p.model)) next.model = p.model;
  if (isKeyTier(p.keyTier)) next.keyTier = p.keyTier;
  if (typeof p.prompt === "string") next.prompt = p.prompt.slice(0, 1000);
  if (typeof p.mock === "boolean") next.mock = p.mock;
  return next;
}

/** R2 から読んだ値（古い形式や壊れた JSON を含む）を安全に設定にする */
export function parseSettings(raw: unknown): ScheduleSettings {
  const s = mergeSettings(DEFAULT_SETTINGS, raw);
  const updatedAt = (raw as { updatedAt?: unknown } | null)?.updatedAt;
  if (typeof updatedAt === "string") s.updatedAt = updatedAt;
  return s;
}

export function intervalMs(s: ScheduleSettings): number {
  return s.intervalValue * (s.intervalUnit === "hours" ? 3_600_000 : 60_000);
}

/** Cron は毎分起動するので、数十秒の揺れで1回飛ばさないよう 30 秒の余裕を見る */
const SLACK_MS = 30_000;

/** 次に実行される予定時刻。OFF なら null。一度も実行していなければ「次の Cron」＝今 */
export function nextRunAt(s: ScheduleSettings, state: ScheduleState, now: number): number | null {
  if (!s.enabled) return null;
  const last = state.lastRunAt ? Date.parse(state.lastRunAt) : NaN;
  if (!Number.isFinite(last)) return now;
  return last + intervalMs(s);
}

export function isDue(s: ScheduleSettings, state: ScheduleState, now: number): boolean {
  const next = nextRunAt(s, state, now);
  return next !== null && now + SLACK_MS >= next;
}

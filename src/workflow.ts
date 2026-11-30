// コード生成ジョブ（Cloudflare Workflows）。
//
//   ① Gemini がシーン生成コードを書く
//   ② Browser Run の中のハーネスで実行 → 検査 → GLB / サムネ / コードを R2 へ（latest.json も更新）
//   ③ 失敗したらエラー内容を Gemini に返して直させる（合計3回まで）
//   ④ それでもだめならパーツ方式（JSON）→ モックで作る。ただし履歴に残すだけで latest.json は更新しない
//      （Unity には前回の成功作が出続ける）
//
// 各段階は step.do に分けてあるので、途中で落ちても成功済みの段階はやり直さない。

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { runInBrowser } from "./browser";
import { repairSceneCode, writeSceneCode } from "./codegen";
import { loadExample, type Env, type GenerateParams } from "./env";
import { hasAnyKey } from "./gemini";
import { buildGlb } from "./glb";
import { inspectGlb } from "./inspect";
import { designWithGemini } from "./llm";
import { mockScene } from "./mock";
import { STATE_KEY, type ScheduleState } from "./schedule";
import { base64ToBytes, putJson, readJson, saveScene, takeUpload, writeJob, type SceneMeta } from "./storage";

const MAX_ATTEMPTS = 3;

type RunOutcome = { ok: true; meta: SceneMeta } | { ok: false; phase: string; error: string };

export class GenerateWorkflow extends WorkflowEntrypoint<Env, GenerateParams> {
  async run(event: WorkflowEvent<GenerateParams>, step: WorkflowStep): Promise<SceneMeta> {
    const { id, prompt, imageKey, trigger } = event.payload;
    const choice = { model: event.payload.model, keyTier: event.payload.keyTier };
    const env = this.env;
    const example = await loadExample(env);
    const image = imageKey ? await takeUpload(env, imageKey) : undefined;
    const useLlm = !event.payload.mock && hasAnyKey(env);

    let code = "";
    let last: { phase: string; error: string } | undefined;
    let model: string | undefined;
    let keyTier: string | undefined;
    let via: string | undefined;

    try {
      for (let i = 0; i < (useLlm ? MAX_ATTEMPTS : 1); i++) {
        // ① / ③ コードを書く（直す）
        let gen: { code: string; model: string; keyTier?: string; via: string };
        try {
          gen = await step.do(
            `code-${i}`,
            { retries: { limit: 2, delay: "10 seconds", backoff: "exponential" }, timeout: "10 minutes" },
            async () => {
              await writeJob(env, { id, phase: i === 0 ? "writing-code" : "repairing", attempt: i + 1, lastError: last?.error });
              if (!useLlm) return { code: example, model: "example", via: "local" };
              const r =
                i === 0
                  ? await writeSceneCode(env, { prompt, image, example, ...choice })
                  : await repairSceneCode(env, { prompt, example, code, error: last!.error, phase: last!.phase, ...choice });
              return { code: r.code, model: r.model, keyTier: r.keyTier, via: r.via };
            },
          );
        } catch (e) {
          // Gemini 自体が使えない（キー未登録・上限・混雑が続く）ならコード生成はあきらめてフォールバックへ
          last = { phase: "llm", error: (e as Error).message };
          break;
        }
        code = gen.code;
        model = gen.model;
        keyTier = gen.keyTier;
        via = gen.via;

        // ② ブラウザで実行して保存
        let outcome: RunOutcome;
        try {
          outcome = await step.do(
            `run-${i}`,
            { retries: { limit: 1, delay: "5 seconds" }, timeout: "5 minutes" },
            async (): Promise<RunOutcome> => {
              await writeJob(env, { id, phase: "running", attempt: i + 1 });
              const r = await runInBrowser(env.BROWSER, env.ASSETS, code);
              if (!r.ok) {
                // ブラウザ自体の不調はリトライ（step の retries）、コードの不具合は LLM に直させる
                if (r.phase === "browser") throw new Error(r.error);
                return { ok: false, phase: r.phase, error: r.error };
              }
              const glb = base64ToBytes(r.glb);
              const check = await inspectGlb(glb);
              if (!check.ok) return { ok: false, phase: "inspect", error: check.problems.join("; ") };

              await writeJob(env, { id, phase: "saving", attempt: i + 1 });
              const meta = await saveScene(
                env,
                {
                  id,
                  title: r.title,
                  theme: r.theme,
                  prompt,
                  hasImage: !!image,
                  mode: useLlm ? "code" : "mock",
                  source: useLlm ? "gemini" : "example",
                  trigger,
                  model,
                  keyTier,
                  via,
                  attempts: i + 1,
                  warnings: r.warnings,
                  createdAt: new Date().toISOString(),
                  stats: { ...r.stats, triangles: check.triangles },
                },
                {
                  glb,
                  detail: { mood: r.mood, theme: r.theme, stats: r.stats, warnings: r.warnings },
                  thumbnail: r.thumbnail ? base64ToBytes(r.thumbnail) : null,
                  code,
                },
              );
              return { ok: true, meta };
            },
          );
        } catch (e) {
          outcome = { ok: false, phase: "browser", error: (e as Error).message };
        }

        if (outcome.ok) {
          await writeJob(env, { id, phase: "done", attempt: i + 1 });
          await this.recordSchedule(trigger, id, outcome.meta.id);
          return outcome.meta;
        }
        last = { phase: outcome.phase, error: outcome.error };
        // ブラウザ自体が動かないなら、コードを直しても意味がないのでフォールバックへ
        if (outcome.phase === "browser") break;
      }

      // ④ フォールバック：パーツ方式（JSON）→ モック。latest.json は更新しない
      const meta = await step.do("fallback", { retries: { limit: 1, delay: "5 seconds" } }, async () => {
        await writeJob(env, { id, phase: "fallback", attempt: MAX_ATTEMPTS, lastError: last?.error });
        let spec;
        let source = "mock-fallback";
        let jsonModel: string | undefined;
        let jsonKeyTier: string | undefined;
        // Gemini 自体が失敗しているときは呼び直さない
        if (useLlm && last?.phase !== "llm") {
          try {
            const r = await designWithGemini(env, { prompt, image, ...choice });
            spec = r.spec;
            source = "json-fallback";
            jsonModel = r.model;
            jsonKeyTier = r.keyTier;
          } catch {}
        }
        spec ??= mockScene(prompt);
        const { glb, stats } = await buildGlb(spec, `${id}:${prompt}`);
        const saved = await saveScene(
          env,
          {
            id,
            title: spec.title,
            theme: spec.theme,
            prompt,
            hasImage: !!image,
            mode: source === "json-fallback" ? "json" : "mock",
            source,
            trigger,
            model: jsonModel ?? model,
            keyTier: jsonKeyTier ?? keyTier,
            error: last ? `[${last.phase}] ${last.error}`.slice(0, 2000) : undefined,
            attempts: MAX_ATTEMPTS,
            createdAt: new Date().toISOString(),
            stats,
          },
          { glb, detail: { spec }, code: code || undefined },
          { publish: false },
        );
        await writeJob(env, { id, phase: "done", attempt: MAX_ATTEMPTS, message: "fallback", lastError: last?.error });
        return saved;
      });
      await this.recordSchedule(trigger, id, meta.id, meta.error);
      return meta;
    } catch (e) {
      await writeJob(env, { id, phase: "failed", attempt: 0, lastError: (e as Error).message });
      await this.recordSchedule(trigger, id, undefined, (e as Error).message);
      throw e;
    }
  }

  /** 定時生成のジョブなら、結果を config/schedule-state.json に書く（ビューアの「前回の結果」） */
  private async recordSchedule(trigger: GenerateParams["trigger"], jobId: string, sceneId?: string, error?: string) {
    if (trigger !== "schedule") return;
    try {
      const state = (await readJson<ScheduleState>(this.env, STATE_KEY)) ?? {};
      // 別のジョブがすでに始まっていたら上書きしない
      if (state.lastJobId && state.lastJobId !== jobId) return;
      await putJson(this.env, STATE_KEY, { ...state, lastJobId: jobId, lastSceneId: sceneId ?? state.lastSceneId, lastError: error });
    } catch (e) {
      console.error("failed to record schedule state:", (e as Error).message);
    }
  }
}

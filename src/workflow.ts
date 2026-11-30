// コード生成ジョブ（Cloudflare Workflows）。
//
//   ① Gemini がシーン生成コードを書く
//   ② Browser Run の中のハーネスで実行 → 検査 → GLB / サムネ / コードを R2 へ
//   ③ 失敗したらエラー内容を Gemini に返して直させる（合計3回まで）
//   ④ それでもだめならパーツ方式（JSON）→ モックの順で必ず何かを返す
//
// 各段階は step.do に分けてあるので、途中で落ちても成功済みの段階はやり直さない。

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { runInBrowser } from "./browser";
import { repairSceneCode, writeSceneCode } from "./codegen";
import { loadExample, type Env, type GenerateParams } from "./env";
import { buildGlb } from "./glb";
import { inspectGlb } from "./inspect";
import { designWithGemini } from "./llm";
import { mockScene } from "./mock";
import { base64ToBytes, saveScene, takeUpload, writeJob, type SceneMeta } from "./storage";

const MAX_ATTEMPTS = 3;

type RunOutcome = { ok: true; meta: SceneMeta } | { ok: false; phase: string; error: string };

export class GenerateWorkflow extends WorkflowEntrypoint<Env, GenerateParams> {
  async run(event: WorkflowEvent<GenerateParams>, step: WorkflowStep): Promise<SceneMeta> {
    const { id, prompt, imageKey, origin } = event.payload;
    const env = this.env;
    const example = await loadExample(env);
    const image = imageKey ? await takeUpload(env, imageKey) : undefined;
    const useLlm = !!env.GEMINI_API_KEY;

    let code = "";
    let last: { phase: string; error: string } | undefined;
    let model: string | undefined;
    let via: string | undefined;

    try {
      for (let i = 0; i < (useLlm ? MAX_ATTEMPTS : 1); i++) {
        // ① / ③ コードを書く（直す）
        const gen = await step.do(
          `code-${i}`,
          { retries: { limit: 2, delay: "10 seconds", backoff: "exponential" }, timeout: "10 minutes" },
          async () => {
            await writeJob(env, { id, phase: i === 0 ? "writing-code" : "repairing", attempt: i + 1, lastError: last?.error });
            if (!useLlm) return { code: example, model: "example", via: "local" };
            const r =
              i === 0
                ? await writeSceneCode(env, { prompt, image, example })
                : await repairSceneCode(env, { prompt, example, code, error: last!.error, phase: last!.phase });
            return { code: r.code, model: r.model, via: r.via };
          },
        );
        code = gen.code;
        model = gen.model;
        via = gen.via;

        // ② ブラウザで実行して保存
        let outcome: RunOutcome;
        try {
          outcome = await step.do(
            `run-${i}`,
            { retries: { limit: 1, delay: "5 seconds" }, timeout: "5 minutes" },
            async (): Promise<RunOutcome> => {
              await writeJob(env, { id, phase: "running", attempt: i + 1 });
              const r = await runInBrowser(env.BROWSER, origin, code);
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
                  model,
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
          return outcome.meta;
        }
        last = { phase: outcome.phase, error: outcome.error };
        // ブラウザ自体が動かないなら、コードを直しても意味がないのでフォールバックへ
        if (outcome.phase === "browser") break;
      }

      // ④ フォールバック：パーツ方式（JSON）→ モック
      return await step.do("fallback", { retries: { limit: 1, delay: "5 seconds" } }, async () => {
        await writeJob(env, { id, phase: "fallback", attempt: MAX_ATTEMPTS, lastError: last?.error });
        let spec;
        let source = "mock-fallback";
        let jsonModel: string | undefined;
        if (useLlm) {
          try {
            const r = await designWithGemini(env, { prompt, image });
            spec = r.spec;
            source = "json-fallback";
            jsonModel = r.model;
          } catch {}
        }
        spec ??= mockScene(prompt);
        const { glb, stats } = await buildGlb(spec, `${id}:${prompt}`);
        const meta = await saveScene(
          env,
          {
            id,
            title: spec.title,
            theme: spec.theme,
            prompt,
            hasImage: !!image,
            mode: source === "json-fallback" ? "json" : "mock",
            source,
            model: jsonModel,
            error: last ? `[${last.phase}] ${last.error}`.slice(0, 2000) : undefined,
            attempts: MAX_ATTEMPTS,
            createdAt: new Date().toISOString(),
            stats,
          },
          { glb, detail: { spec }, code: code || undefined },
        );
        await writeJob(env, { id, phase: "done", attempt: MAX_ATTEMPTS, message: "fallback" });
        return meta;
      });
    } catch (e) {
      await writeJob(env, { id, phase: "failed", attempt: 0, lastError: (e as Error).message });
      throw e;
    }
  }
}

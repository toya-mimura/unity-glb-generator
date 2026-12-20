// コード生成ジョブ（Cloudflare Workflows）。
//
//   ① Gemini がシーン生成コードを書く
//   ② Browser Run の中のハーネスで実行 → 検査 → GLB / サムネ / コードを R2 へ（latest.json も更新）
//   ③ 失敗したらエラー内容を Gemini に返して直させる（合計3回まで）
//   ④ それでもだめならパーツ方式（JSON）→ モックで作る。ただし履歴に残すだけで latest.json は更新しない
//      （Unity には前回の成功作が出続ける）
//
// 各段階は step.do に分けてあるので、途中で落ちても成功済みの段階はやり直さない。
//
// method=tripo のときは runTripo（Tripo の 3D 生成 API）：Gemini がプロンプトと mood を決める → Tripo にタスクを作る
// → step.sleep で間を空けて終わるまで待つ → GLB を取って箱に収める → 保存。失敗したら上の ④ と同じ予備の方式へ。

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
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
import {
  createTripoTask,
  downloadTripoFile,
  getTripoTask,
  hasTripoKey,
  isTerminal,
  planTripo,
  TRIPO_KEY_MISSING,
  TRIPO_OPTIONS,
  TRIPO_POLL,
  TripoError,
  type TripoStatus,
} from "./tripo";
import { fitTripoGlb } from "./tripo-glb";

const MAX_ATTEMPTS = 3;

type RunOutcome = { ok: true; meta: SceneMeta } | { ok: false; phase: string; error: string };
type Failure = { phase: string; error: string };
type Image = { mimeType: string; base64: string } | undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

export class GenerateWorkflow extends WorkflowEntrypoint<Env, GenerateParams> {
  async run(event: WorkflowEvent<GenerateParams>, step: WorkflowStep): Promise<SceneMeta> {
    const { id, prompt, imageKey, trigger } = event.payload;
    const choice = { model: event.payload.model, keyTier: event.payload.keyTier };
    const env = this.env;
    const example = await loadExample(env);
    const image = imageKey ? await takeUpload(env, imageKey) : undefined;
    const useLlm = !event.payload.mock && hasAnyKey(env);

    if (event.payload.method === "tripo") {
      try {
        return await this.runTripo(event.payload, step, image);
      } catch (e) {
        await writeJob(env, { id, phase: "failed", attempt: 0, lastError: (e as Error).message });
        await this.recordSchedule(trigger, id, undefined, (e as Error).message);
        throw e;
      }
    }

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
      const meta = await this.fallback(step, event.payload, {
        image,
        useLlm,
        last,
        attempts: MAX_ATTEMPTS,
        model,
        keyTier,
        code: code || undefined,
      });
      await this.recordSchedule(trigger, id, meta.id, meta.error);
      return meta;
    } catch (e) {
      await writeJob(env, { id, phase: "failed", attempt: 0, lastError: (e as Error).message });
      await this.recordSchedule(trigger, id, undefined, (e as Error).message);
      throw e;
    }
  }

  /**
   * 予備の方式：パーツ方式（JSON）→ モックで作って保存する。latest.json は更新しない（publish: false）。
   * コード生成と Tripo の両方の失敗で使う
   */
  private async fallback(
    step: WorkflowStep,
    p: GenerateParams,
    opts: { image: Image; useLlm: boolean; last?: Failure; attempts: number; model?: string; keyTier?: string; code?: string },
  ): Promise<SceneMeta> {
    const env = this.env;
    const { id, prompt, trigger } = p;
    const { image, useLlm, last } = opts;
    return step.do("fallback", { retries: { limit: 1, delay: "5 seconds" } }, async () => {
      await writeJob(env, { id, phase: "fallback", attempt: opts.attempts, lastError: last?.error });
      let spec;
      let source = "mock-fallback";
      let jsonModel: string | undefined;
      let jsonKeyTier: string | undefined;
      // Gemini 自体が失敗しているときは呼び直さない
      if (useLlm && last?.phase !== "llm") {
        try {
          const r = await designWithGemini(env, { prompt, image, model: p.model, keyTier: p.keyTier });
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
          model: jsonModel ?? opts.model,
          keyTier: jsonKeyTier ?? opts.keyTier,
          error: last ? `[${last.phase}] ${last.error}`.slice(0, 2000) : undefined,
          attempts: opts.attempts,
          createdAt: new Date().toISOString(),
          stats,
        },
        { glb, detail: { spec }, code: opts.code },
        { publish: false },
      );
      await writeJob(env, { id, phase: "done", attempt: opts.attempts, message: "fallback", lastError: last?.error });
      return saved;
    });
  }

  /**
   * Tripo 方式。① Gemini でプロンプトと mood → ② タスク作成 → ③ 待つ（step.sleep）→ ④ GLB を取って箱に収めて保存。
   * どこかで失敗したら予備の方式（fallback）で作り、latest.json は更新しない
   */
  private async runTripo(p: GenerateParams, step: WorkflowStep, image: Image): Promise<SceneMeta> {
    const env = this.env;
    const { id, prompt, trigger } = p;
    const choice = { model: p.model, keyTier: p.keyTier };
    const useLlm = !p.mock && hasAnyKey(env);
    let last: Failure | undefined;
    let planModel: string | undefined;
    let planKeyTier: string | undefined;

    try {
      if (!hasTripoKey(env)) throw new Error(TRIPO_KEY_MISSING);

      // ① Tripo 用の英語プロンプトと mood（Gemini が使えなければ、そのままのプロンプトと既定の mood）
      const plan = await step.do("tripo-plan", { retries: { limit: 1, delay: "10 seconds" }, timeout: "5 minutes" }, async () => {
        await writeJob(env, { id, phase: "tripo-planning", attempt: 1 });
        const r = useLlm
          ? await planTripo(env, { prompt, image, ...choice })
          : await planTripo({}, { prompt, image });
        return { ...r, negativePrompt: r.negativePrompt ?? null, model: r.model ?? null, keyTier: r.keyTier ?? null, via: r.via ?? null, planError: r.planError ?? null };
      });
      planModel = plan.model ?? undefined;
      planKeyTier = plan.keyTier ?? undefined;

      // ② タスクを作る。自動リトライはしない：応答が失われてもタスクができて課金されていることがあるため。
      //    レート制限・同時実行数の上限（429）だけは「作られていない」とわかるので、少し待ってやり直す
      const task = await step.do("tripo-create", { retries: { limit: 0, delay: "1 second" }, timeout: "3 minutes" }, async () => {
        await writeJob(env, { id, phase: "tripo-generating", attempt: 1, progress: 0 });
        for (let i = 0; ; i++) {
          try {
            return await createTripoTask(env, {
              prompt: plan.tripoPrompt,
              negativePrompt: plan.negativePrompt ?? undefined,
              image,
            });
          } catch (e) {
            if (e instanceof TripoError && e.status === 429 && i < 4) {
              await sleep(2000 * 2 ** i);
              continue;
            }
            throw e;
          }
        }
      });

      // ③ 終わるまで待つ（1秒に1回より多くは問い合わせない）
      let final: { status: TripoStatus; error: string | null } | undefined;
      for (let i = 0; i < TRIPO_POLL.maxPolls; i++) {
        await step.sleep(`tripo-wait-${i}`, `${TRIPO_POLL.intervalSeconds} seconds`);
        const t = await step.do(
          `tripo-poll-${i}`,
          { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" },
          async () => {
            const r = await getTripoTask(env, task.taskId);
            await writeJob(env, { id, phase: "tripo-generating", attempt: 1, progress: r.progress, message: r.status });
            return { status: r.status, error: r.error ?? null };
          },
        );
        if (isTerminal(t.status)) {
          final = t;
          break;
        }
      }
      if (!final) {
        throw new Error(`Tripo task ${task.taskId} did not finish within ${(TRIPO_POLL.maxPolls * TRIPO_POLL.intervalSeconds) / 60} minutes`);
      }
      if (final.status !== "success") throw new Error(final.error ?? `Tripo task ended with status "${final.status}"`);

      // ④ 取得 → 箱に収める → 検査 → 保存。GLB は大きくて step の戻り値で渡せず、URL の期限も短いので1つの step で行う
      const meta = await step.do("tripo-save", { retries: { limit: 2, delay: "5 seconds" }, timeout: "5 minutes" }, async () => {
        await writeJob(env, { id, phase: "tripo-processing", attempt: 1, progress: 100 });
        // 期限切れを避けるため、取りに行く直前にタスクを読み直して新しい URL をもらう
        const t = await getTripoTask(env, task.taskId);
        if (t.status !== "success" || !t.modelUrl) throw new Error(`Tripo task has no model_url (status ${t.status})`);
        const raw = await downloadTripoFile(t.modelUrl);
        let fitted;
        try {
          fitted = await fitTripoGlb(raw, { title: plan.title, theme: plan.theme, mood: plan.mood, images: env.IMAGES });
        } catch (e) {
          throw new NonRetryableError((e as Error).message);
        }
        const check = await inspectGlb(fitted.glb);
        if (!check.ok) throw new NonRetryableError(`Tripo GLB failed inspection: ${check.problems.join("; ")}`);

        // Tripo のプレビュー画像は、PNG ならサムネイルに使う（形式が違えば使わない）
        let thumbnail: Uint8Array | null = null;
        if (t.renderedImageUrl) {
          try {
            const img = await downloadTripoFile(t.renderedImageUrl, 4 * 1024 * 1024);
            if (PNG_SIGNATURE.every((b, i) => img[i] === b)) thumbnail = img;
          } catch {}
        }

        const warnings = [...fitted.warnings];
        if (plan.planError) warnings.push(plan.planError);
        await writeJob(env, { id, phase: "saving", attempt: 1, progress: 100 });
        return saveScene(
          env,
          {
            id,
            title: plan.title,
            theme: plan.theme,
            prompt,
            hasImage: !!image,
            mode: "tripo",
            source: "tripo",
            trigger,
            model: plan.model ?? undefined,
            keyTier: plan.keyTier ?? undefined,
            via: plan.via ?? undefined,
            attempts: 1,
            warnings,
            createdAt: new Date().toISOString(),
            stats: { ...fitted.stats, triangles: check.triangles },
          },
          {
            glb: fitted.glb,
            thumbnail,
            detail: {
              mood: plan.mood,
              theme: plan.theme,
              stats: fitted.stats,
              warnings,
              tripo: {
                taskId: task.taskId,
                type: task.type,
                prompt: task.type === "text_to_model" ? plan.tripoPrompt : undefined,
                negativePrompt: task.type === "text_to_model" ? plan.negativePrompt ?? undefined : undefined,
                plannedBy: plan.plannedBy,
                options: TRIPO_OPTIONS,
                costAmount: t.costAmount,
                creditsConsumed: t.creditsConsumed,
              },
            },
          },
        );
      });

      await writeJob(env, { id, phase: "done", attempt: 1, progress: 100 });
      await this.recordSchedule(trigger, id, meta.id);
      return meta;
    } catch (e) {
      last = { phase: "tripo", error: (e as Error).message };
    }

    const meta = await this.fallback(step, p, { image, useLlm, last, attempts: 1, model: planModel, keyTier: planKeyTier });
    await this.recordSchedule(trigger, id, meta.id, meta.error);
    return meta;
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

// Browser Run（Cloudflare のヘッドレス Chrome）でハーネスを開き、生成コードを実行して GLB を受け取る。
// ハーネスと three.js は、この Worker 自身が /harness/ と /vendor/ で配信している。
// ブラウザからの通信はハーネスの配信元（自分の Worker）以外すべて遮断する。

import puppeteer from "@cloudflare/puppeteer";

export interface HarnessSuccess {
  ok: true;
  glb: string; // base64
  thumbnail: string | null; // base64 PNG
  title: string;
  theme: string;
  mood: Record<string, unknown>;
  stats: Record<string, number>;
  warnings: string[];
}
export interface HarnessFailure {
  ok: false;
  phase: string;
  error: string;
  warnings?: string[];
}
export type HarnessResult = HarnessSuccess | HarnessFailure;

const RUN_TIMEOUT_MS = 120_000;

export async function runInBrowser(browserBinding: Fetcher, origin: string, code: string): Promise<HarnessResult> {
  const browser = await puppeteer.launch(browserBinding, { keep_alive: 180_000 });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(RUN_TIMEOUT_MS);
    await page.setViewport({ width: 360, height: 640 });

    const allowed = new URL(origin).origin;
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("blob:") || url.startsWith("data:")) return void req.continue();
      try {
        if (new URL(url).origin === allowed) return void req.continue();
      } catch {}
      void req.abort();
    });

    await page.goto(`${allowed}/harness/`, { waitUntil: "load" });
    await page.waitForFunction("window.__harnessReady === true", { timeout: 30_000 });
    const result = (await page.evaluate(
      // ハーネスの window.__runScene を呼ぶ（文字列で渡すとシリアライズの差を避けられる）
      (src: string) => (globalThis as unknown as { __runScene: (c: string) => Promise<unknown> }).__runScene(src),
      code,
    )) as HarnessResult;
    return result;
  } catch (e) {
    return { ok: false, phase: "browser", error: (e as Error).message };
  } finally {
    await browser.close().catch(() => {});
  }
}

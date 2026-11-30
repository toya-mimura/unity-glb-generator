// Browser Run（Cloudflare のヘッドレス Chrome）でハーネスを開き、生成コードを実行して GLB を受け取る。
//
// ブラウザはネットワークに一切出さない：
// - ハーネス（/harness/）と three.js（/vendor/）は、この Worker が ASSETS から読んでブラウザに直接返す（request.respond）。
//   本番の URL や Cloudflare Access に左右されず、Cron からも同じように動く
// - それ以外のリクエスト（自分の Worker の /api/* を含む）はすべて遮断する。
//   生成コードが sendBeacon や iframe などで抜け道を探しても、生成や設定変更の API には届かない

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

/** ブラウザから見たハーネスのオリジン。実在しないホストなので、遮断し損ねても外には出ない */
export const HARNESS_ORIGIN = "https://harness.invalid";

/** ブラウザに返してよいパス（GET のみ） */
const ALLOWED_PATHS = [/^\/harness\/[\w./-]*$/, /^\/vendor\/three\/[\w./-]+\.js$/];

function isAllowed(url: URL, method: string): boolean {
  return (
    method === "GET" &&
    url.origin === HARNESS_ORIGIN &&
    !url.pathname.includes("..") &&
    ALLOWED_PATHS.some((re) => re.test(url.pathname))
  );
}

export async function runInBrowser(browserBinding: Fetcher, assets: Fetcher, code: string): Promise<HarnessResult> {
  const browser = await puppeteer.launch(browserBinding, { keep_alive: 180_000 });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(RUN_TIMEOUT_MS);
    await page.setViewport({ width: 360, height: 640 });

    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const raw = req.url();
      // 生成コードは blob: URL の ES モジュールとして読み込む。data: はテクスチャなどで使う
      if (raw.startsWith("blob:") || raw.startsWith("data:")) return void req.continue();
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return void req.abort();
      }
      if (!isAllowed(url, req.method())) return void req.abort();

      // ASSETS から読んで返す（ネットワークには出ない）
      const path = url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname;
      assets
        .fetch(new Request(`https://assets.local${path}`))
        .then(async (res) => {
          if (!res.ok) return req.respond({ status: res.status, contentType: "text/plain", body: "not found" });
          const body = Buffer.from(await res.arrayBuffer());
          return req.respond({
            status: 200,
            contentType: res.headers.get("content-type") ?? "application/octet-stream",
            body,
          });
        })
        .catch(() => req.abort());
    });

    await page.goto(`${HARNESS_ORIGIN}/harness/`, { waitUntil: "load" });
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

# CLAUDE.md

このリポジトリで作業するエージェント向けのメモ。会話は日本語で。

## 目的

ソニーの空間再現ディスプレイ ELF-MN1（6インチ、縦長）向けに、AI が毎回フルスクラッチで作り込んだ縦長ジオラマを
**Cloudflare だけで** GLB 化する PoC。最終的に Unity 6 / URP アプリが R2 の GLB を実行時に読み込んで表示する。
詳細な設計はクライアント向け仕様書（Claude Docs「ELF-MN1向け AI生成ジオラマ パイプライン 設計まとめ」）にある。

## コマンド

- `npm run typecheck` … 型チェック
- `npm run smoke` … パーツ方式の GLB を作り、glTF Validator と「1×1×1.8 の箱に収まるか」を検査
- `npm run dev` … three.js を `public/vendor` にコピー（`npm run vendor`）してから `wrangler dev`。R2・Workflows・Browser Run はローカル模擬
- `http://localhost:8787/harness/` … 生成モジュールを手で貼って実行・確認できる
- 変更したら **typecheck と smoke を両方通してから**コミットする。ハーネスや codegen を触ったら、`/harness/` でお手本が通ることも確認する

## 構成

- `src/index.ts` … ルーティング。`mode=code` はジョブ（Workflow）、`json` / `mock` はその場で返す
- `src/workflow.ts` … コード生成ジョブ：書く → ブラウザで実行 → 検査 → 保存、失敗時は修正（計3回）→ パーツ方式 → モック
- `src/codegen.ts` … コード生成のプロンプトと修正プロンプト（**生成モジュールの約束はここ**）
- `src/browser.ts` … Browser Run でハーネスを開いて実行。自分の Worker 以外への通信は遮断
- `public/harness/harness.js` … ブラウザ側：生成コードの実行・箱へのフィット・光の補正・検査・GLB 書き出し・サムネ
- `public/harness/example-scene.js` … お手本の生成モジュール（プロンプトの見本、キーが無いときの代わり）
- `src/gemini.ts` … Gemini 呼び出し（AI Gateway 対応、テスト用の `GEMINI_BASE_URL`）
- `src/inspect.ts` … Worker 側の GLB 検査
- `src/storage.ts` … R2（シーン・履歴・最新・ジョブ進捗・参照画像）
- パーツ方式：`src/llm.ts`（設計JSONのプロンプト）、`src/schema.ts`、`src/prefabs.ts`、`src/geometry.ts`、`src/glb.ts`、`src/mock.ts`

## 設計の約束

- **LLM が書いたコードは Worker では実行しない。** 実行するのは Browser Run の中のハーネスだけ。Worker で `eval` や `new Function` を使わない
- 生成モジュールの約束（`ctx` の中身、制限、戻り値）は `src/codegen.ts` のプロンプトと `public/harness/harness.js` の実装で**必ずそろえる**。
  変えたら `public/harness/example-scene.js` も約束どおりに直す
- 制限値（三角形 6万・テクスチャ 12枚・512px）は `CODE_BUDGET`（codegen.ts）と `BUDGET`（harness.js）の両方にある。変えるときは両方
- ハーネスのエラーメッセージは LLM がコードを直すための説明になる。何がだめで、どう直せばいいかを英語で具体的に書く
- `src/` は Workers と Node の両方で動くこと（DOM / WebGL に依存しない）。ブラウザ専用のものは `public/harness/` に置く
- GLB は最後に必ず `BOUNDS`（1×1×1.8）に収め直す。縮めたぶん、点光源の強さ（×s²）と届く距離（×s）を補正する
- GLB に入らない演出（太陽・環境光・ブルーム・背景）は `mood` として extras に入れ、ビューア / Unity 側で反映する
- パーツ方式のマテリアルの extras の `role`（`toonable` / `glow`）は Unity 側のシェーダー差し替え用。名前を変えない
- 秘密情報（`GEMINI_API_KEY`、`CF_AIG_TOKEN`、`GENERATE_TOKEN`）は `wrangler secret` / `.dev.vars` だけで扱い、コミットしない

## 今後のタスク（優先順）

1. 本物の Gemini（AI Gateway 経由）と本番の Browser Run で生成を確認し、`src/codegen.ts` のプロンプトを調整する
2. Cron Trigger による定時生成（1日1〜2回）＋生成の ON/OFF トグル（アプリ未起動時は止める。KV などにフラグ）。`PUBLIC_ORIGIN` を使う
3. Unity 側：glTFast で `latest.json` → GLB をロード、`mood` から太陽・環境光・URP Volume を作る
4. GLB の軽量化（テクスチャの WebP/KTX2 化、Meshopt）
5. 生成の失敗例を集めて、ハーネスの自動補正とプロンプトに反映する

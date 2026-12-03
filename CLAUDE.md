# CLAUDE.md

このリポジトリで作業するエージェント向けのメモ。会話は日本語で。

## 目的

ソニーの空間再現ディスプレイ ELF-MN1（6インチ、縦長）向けに、AI が毎回フルスクラッチで作り込んだ縦長ジオラマを
**Cloudflare だけで** GLB 化する PoC。最終的に Unity 6 / URP アプリが R2 の GLB を実行時に読み込んで表示する。
設計の詳細は README を参照。

## コマンド

- `npm run typecheck` … 型チェック
- `npm run smoke` … パーツ方式の GLB を作り、glTF Validator と「1×1×1.8 の箱に収まるか」を検査。Tripo の後処理（箱に収める・点光源の補正・テクスチャ縮小）も検査
- `npm run dev` … three.js を `public/vendor` にコピー（`npm run vendor`）してから `wrangler dev`。R2・Workflows・Browser Run はローカル模擬
- `http://localhost:8787/harness/` … 生成モジュールを手で貼って実行・確認できる
- 変更したら **typecheck と smoke を両方通してから**コミットする。ハーネスや codegen を触ったら、`/harness/` でお手本が通ることも確認する

## 構成

- `src/index.ts` … ルーティング。`mode=code` はジョブ（Workflow）、`json` / `mock` はその場で返す
- `src/workflow.ts` … コード生成ジョブ：書く → ブラウザで実行 → 検査 → 保存、失敗時は修正（計3回）→ パーツ方式 → モック。
  `method: "tripo"` のときは `runTripo`（Gemini でプロンプトと mood → Tripo のタスク → `step.sleep` で待つ → 箱に収めて保存）
- `src/tripo.ts` … Tripo の API（タスク作成・問い合わせ・取得）と、Gemini で英語プロンプトと mood を決める `planTripo`
- `src/tripo-glb.ts` … Tripo の GLB の後処理（箱に収める・テクスチャを Images で 512px に縮める・extras に mood）
- `src/codegen.ts` … コード生成のプロンプトと修正プロンプト（**生成モジュールの約束はここ**）
- `src/browser.ts` … Browser Run でハーネスを開いて実行。ハーネスは ASSETS から直接渡し、ほかの通信はすべて遮断
- `public/harness/harness.js` … ブラウザ側：生成コードの実行・箱へのフィット・光の補正・検査・GLB 書き出し・サムネ
- `public/harness/example-scene.js` … お手本の生成モジュール（プロンプトの見本、キーが無いときの代わり）
- `src/gemini.ts` … Gemini 呼び出し（AI Gateway 対応、テスト用の `GEMINI_BASE_URL`）、モデル一覧と有料/無料キーの切り替え
- `src/inspect.ts` … Worker 側の GLB 検査
- `src/storage.ts` … R2（シーン・履歴・最新・ジョブ進捗・参照画像）
- `src/schedule.ts` … 定時生成の設定と判定（Cron は `index.ts` の `runSchedule` がジョブを作る）
- `unity/ElfDiorama/` … Unity 側のスクリプト（Assets にコピーして使う）。API の JSON の形（`DioramaModels.cs`）は `src/storage.ts` の `SceneMeta` と mood に合わせる
- パーツ方式：`src/llm.ts`（設計JSONのプロンプト）、`src/schema.ts`、`src/prefabs.ts`、`src/geometry.ts`、`src/glb.ts`、`src/mock.ts`

## 設計の約束

- **LLM が書いたコードは Worker では実行しない。** 実行するのは Browser Run の中のハーネスだけ。Worker で `eval` や `new Function` を使わない
- **Browser Run のブラウザはネットワークに出さない。** ハーネスと three.js は `src/browser.ts` が ASSETS から `request.respond` で返し、
  それ以外（自分の Worker の `/api/*` を含む）はすべて遮断する。許可するパスを増やすときは `ALLOWED_PATHS` に GET だけで足す
- 生成モジュールの約束（`ctx` の中身、制限、戻り値）は `src/codegen.ts` のプロンプトと `public/harness/harness.js` の実装で**必ずそろえる**。
  変えたら `public/harness/example-scene.js` も約束どおりに直す
- 固定するのは**縦長の枠（9:16、`BOUNDS` 1×1×1.8）だけ**。題材・構図・配色はプロンプトから決めさせ、プロンプトやお手本で浮島などに寄せない
- 制限値（三角形 6万・テクスチャ 12枚・512px）は `CODE_BUDGET`（codegen.ts）と `BUDGET`（harness.js）の両方にある。変えるときは両方
  （Tripo の `face_limit` は `TRIPO_OPTIONS`（tripo.ts）にあり、`CODE_BUDGET.maxTriangles` より小さくしておく）
- ハーネスのエラーメッセージは LLM がコードを直すための説明になる。何がだめで、どう直せばいいかを英語で具体的に書く
- `src/` は Workers と Node の両方で動くこと（DOM / WebGL に依存しない）。ブラウザ専用のものは `public/harness/` に置く
- GLB は最後に必ず `BOUNDS`（1×1×1.8）に収め直す。縮めたぶん、点光源の強さ（×s²）と届く距離（×s）を補正する
- コード生成が失敗して予備の方式（パーツ方式・モック）で作ったものは `saveScene(..., { publish: false })` で保存し、`latest.json` を更新しない
- GLB に入らない演出（太陽・環境光・ブルーム・背景）は `mood` として extras に入れ、ビューア / Unity 側で反映する
- パーツ方式のマテリアルの extras の `role`（`toonable` / `glow`）は Unity 側のシェーダー差し替え用。名前を変えない
- Gemini のモデルは `src/gemini.ts` の `GEMINI_MODELS` だけを許可する（それ以外の指定は既定に戻す）
- Gemini は必ずストリーミング（`streamGenerateContent?alt=sse`）＋`thinkingConfig.includeThoughts` で呼ぶ。返事が約2分途切れると 524 で切られる
  （コード生成は 2〜5 分かかる）。思考パート（`thought: true`）は本文に入れない
- 定時生成の設定（`config/settings.json`）と実行状態（`config/schedule-state.json`）は別キーに分け、互いを上書きしない。
  前のジョブ（`lastJobId`）が終わっていなければ、次の定時生成は始めない
- Tripo 方式：API の仕様は https://developers.tripo3d.ai/ で確かめてから変える（記憶で書かない）。タスク作成は自動でやり直さない
  （応答が失われても課金されていることがある。429 だけは作られていないので待ってやり直す）。`model_url` は期限が短いので、
  取得・後処理・保存を1つの step で行う。失敗したら予備の方式で作り `publish: false`。テスト用に `TRIPO_BASE_URL` で偽のサーバーに向けられる
- 秘密情報（`GEMINI_API_KEY`（有料）、`GEMINI_API_KEY_FREE`（無料枠）、`CF_AIG_TOKEN`、`GENERATE_TOKEN`、`TRIPO_API_KEY`）は `wrangler secret` / ダッシュボードの Secret / `.dev.vars` だけで扱い、コミットしない。
  画面・R2・メタには `keyTier`（`paid` / `free`）という種類名だけを出し、キーの値は返さない
- 本番は Cloudflare Access（Worker 単位）で保護。CLI から叩くときは `.dev.vars` の `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` を
  `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーに付ける。Windows で日本語プロンプトを送るときは `curl -d '日本語'` ではなく
  UTF-8 のファイルを `--data-binary @file` で渡す（コマンドライン引数が CP932 になって文字化けする）

## 今後のタスク（優先順）

1. 本物の Gemini と本番の Browser Run で生成を確認し、`src/codegen.ts` のプロンプトとお手本（`example-scene.js`）を調整する
2. Unity 側：`unity/ElfDiorama`（glTFast で `latest.json` → GLB、`mood` → 太陽・環境光・URP Volume、起動/終了で定時生成 ON/OFF）を実機の Unity で動かして直す。履歴を選ぶ UI は未実装
3. LLM 失敗時の予備を、パーツ方式から Workers AI のモデルに変えるか検討する
4. GLB の軽量化（テクスチャの WebP/KTX2 化、Meshopt）
5. 生成の失敗例を集めて、ハーネスの自動補正とプロンプトに反映する

# ELF-MN1 Diorama PoC（unity-glb-generator）

AI が**毎回フルスクラッチで**作り込んだ縦長ジオラマを、**Cloudflare だけで GLB 化**して R2 に保存する PoC です。
最終的には Unity（Unity 6 / URP）アプリが GLB を実行時に読み込み、ソニーの空間再現ディスプレイ **ELF-MN1** に表示します。

![viewer](docs/viewer.png)

## 生成の方式

| 方式 | しくみ | 向いている用途 |
| --- | --- | --- |
| **コード生成**（既定） | Gemini が three.js のシーン生成コードを毎回書く → Cloudflare のヘッドレス Chrome（Browser Run）で実行 → GLB | 作り込んだ見た目（法線マップ付きテクスチャ、回転体、曲線、発光） |
| パーツ方式 | Gemini は「何をどこに置くか」の設計JSONだけ → Worker 内のパーツ辞書で GLB | 軽くて速い。コード生成が失敗したときの予備 |
| モック | LLM を使わない | 動作確認 |

## コード生成方式の流れ

```
POST /api/generate { prompt, image?, mode: "code" }   → 202 { jobId }
   │
   └─ Workflow（src/workflow.ts）
        ① Gemini がシーン生成モジュールを書く（src/codegen.ts のプロンプト＋お手本）
        ② Browser Run で /harness/ を開き、そのコードを実行（public/harness/harness.js）
             ・縦長の箱 1×1×1.8 に自動で収める（点光源の明るさも補正）
             ・三角形 6万以下 / テクスチャ 12枚・512px 以下 を検査
             ・bumpMap は法線マップに変換、法線マップには接線を付ける
             ・GLTFExporter で GLB に書き出し、サムネイルも撮る
        ③ Worker でも GLB を検査（src/inspect.ts）
        ④ 失敗したらエラー内容を Gemini に返して直させる（合計3回まで）
        ⑤ それでもだめならパーツ方式 → モックで作る。ただし履歴に残すだけで latest.json は更新しない
             （Unity には前回の成功作が出続ける。ビューアでは「最新には出していない」と表示）
        → R2：scenes/<id>.glb / .png（サムネ）/ .js（生成コード）/ .json ＋ latest.json ＋ index.json

GET /api/jobs/<jobId>   → 進み具合（コードを書いている / 組み立て中 / 修正中…）と結果
```

**安全のための約束**：LLM が書いたコードは Worker の中では実行しません。使い捨ての Browser Run のブラウザの中だけで動かします。
そのブラウザはネットワークに出しません。ハーネスと three.js は Worker が ASSETS から直接ブラウザに渡し（`src/browser.ts`）、
それ以外のリクエスト（自分の Worker の `/api/*` も含む）はすべて遮断します。なので Cloudflare Access をかけた本番でも、Cron からでも同じように動き、
生成コードが生成や設定変更の API を叩くこともできません。生成コードは R2 に `text/plain` で保存されます。

### 生成コードの約束（モジュールの形）

```js
export default function build(ctx) {
  const { THREE, addons, helpers } = ctx; // import は書かない
  const root = new THREE.Group();
  // ... 作り込む ...
  return { root, title, theme, mood };
}
```

- `ctx.addons`：`RoundedBoxGeometry` `mergeGeometries` `mergeVertices` `ImprovedNoise` `SimplexNoise`
- `ctx.helpers`：`rng(seed)` `noise3(x,y,z)` `canvas(w,h)` `texture(canvas,{color,repeat})` `normalFromHeight(canvas,{strength,repeat})` `displace(geometry,{amount,frequency,seed})`
- 詳しい制限と品質の指示は `src/codegen.ts` のプロンプト、見本は `public/harness/example-scene.js`

### ハーネスを手で試す

`/harness/` を開くと、生成モジュールを貼り付けて実行し、サムネと GLB をその場で確認できます。
Gemini アプリなどで書かせたコードを、パイプラインに載せる前に試すのに便利です（「お手本を読み込む」で見本が入ります）。

![example](docs/example-thumbnail.png)

## まずローカルで動かす

```bash
npm install
npm run smoke      # パーツ方式の GLB を作って glTF Validator で検証
npm run dev        # three.js を public/vendor にコピーしてから wrangler dev → http://localhost:8787
```

- Gemini のキーが無い状態でも、コード生成方式は「お手本」のコードで最後まで動きます（Workflow → ブラウザ → R2）
- ローカルの Browser Run は、初回に wrangler が Chrome for Testing を自動でダウンロードします
- R2 と Workflows もローカルで模擬されます

## Gemini をつなぐ

1. `.dev.vars.example` を `.dev.vars` にコピーし、`GEMINI_API_KEY` を入れる
2. モデルはビューアの「モデル」欄で `gemini-4-hydrogen`（既定）/ `gemini-4-neon` から選べる。
   既定は `wrangler.jsonc` の `GEMINI_MODEL`、選べる一覧は `src/gemini.ts` の `GEMINI_MODELS`
3. `npm run dev` → 方式「コード生成」で生成

### 有料キーと無料キーの切り替え

`GEMINI_API_KEY`（有料）と `GEMINI_API_KEY_FREE`（無料枠）を両方 Secret に登録しておくと、ビューアの「APIキー」欄
（手動生成・定時生成それぞれ）で切り替えられます。API では `"keyTier": "paid" | "free"`。キーの値は画面にも R2 にも出ません。
未登録のキーは選択肢に「（未登録）」と表示されます。

### AI Gateway 経由にする（推奨）

`wrangler.jsonc` の `CF_ACCOUNT_ID` と `AI_GATEWAY_ID` を設定すると、
`https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/google-ai-studio/...` 経由で呼びます。認証ありのゲートウェイなら `CF_AIG_TOKEN` も設定します。

### テスト用：偽の Gemini を使う

`GEMINI_BASE_URL` に任意の URL を入れると、Gemini API の代わりにそこへ同じ形式でリクエストします（修正ループやフォールバックの確認用）。本番では空のままにします。

## デプロイ

```bash
npx wrangler login
npx wrangler r2 bucket create elf-diorama-scenes
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GEMINI_API_KEY_FREE # 任意：無料枠のキー（画面で切り替え）
npx wrangler secret put GENERATE_TOKEN     # 任意：合言葉（本番は Cloudflare Access で保護している）
npm run deploy                             # Workflow と Browser Run のバインディングも作られる
```

- Workers Paid プランが必要です（Browser Run のセッションと Workflows を使うため）
- R2 には生成ごとに GLB（1MB 前後）・サムネ・コードがたまります。古いものを消すなら、バケットにライフサイクルルール（例：`scenes/` を 90日で削除）を設定してください

## コストの目安

| 項目 | 目安 |
| --- | --- |
| Gemini（コード生成） | 1シーンあたり数万トークンの出力。修正が入るとその分増える |
| Browser Run | Workers Paid に月10時間込み。1回の実行は数十秒 |
| R2 | 1シーン 1MB 前後（テクスチャ込み） |

## 定時生成（Cron）

Cron Trigger が毎分 Worker を起こし、R2 の `config/settings.json` を見て「ON かつ前回から間隔が経っていて、前のジョブが終わっていれば」
コード生成のジョブを1件作ります（前のジョブが実行中なら、その回は飛ばします）。
OFF の間は R2 を1回読むだけで終わるので、LLM の費用はかかりません。

- ビューアの「定時生成」欄で ON/OFF・間隔（10〜1440 分ごと / 1〜168 時間ごと）・モデル・プロンプトを設定して **Save**
- OFF → ON にすると、次の Cron（1分以内）ですぐ1件生成し、そこから間隔を数えます
- 実行状態（前回時刻・ジョブ・結果・エラー）は `config/schedule-state.json`。生成物には `trigger: "schedule"` が付きます
- 「モック」にチェックすると、LLM を呼ばずにお手本コードで作ります（動作確認用・費用なし）
- ローカルで試す：`npx wrangler dev --test-scheduled` → `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`

```bash
curl https://<worker>/api/settings          # 設定・次回予定・前回結果
# 一部だけでも送れる（Unity アプリの起動/終了で ON/OFF する想定）
curl -X POST https://<worker>/api/settings -H 'authorization: Bearer <GENERATE_TOKEN>' \
  -H 'content-type: application/json' -d '{"enabled":false}'
curl -X POST https://<worker>/api/settings -H 'content-type: application/json' \
  -d '{"enabled":true,"intervalValue":30,"intervalUnit":"minutes","model":"gemini-4-neon"}'
```

## 本番の保護（Cloudflare Access）

本番は Worker 単位の Cloudflare Access で保護しています（ブラウザはメールでログイン、Unity は Service Token）。
CLI や Unity からは `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーを付けて呼びます。
Windows の curl で日本語のプロンプトを送るときは、UTF-8 のファイルを `--data-binary @body.json` で渡してください（コマンドライン引数だと文字化けします）。

## API

```bash
# コード生成（ジョブ）
curl -X POST https://<worker>/api/generate -H 'authorization: Bearer <GENERATE_TOKEN>' \
  -H 'content-type: application/json' -d '{"prompt":"雪の夜の露天風呂と温泉宿","mode":"code"}'
# → {"jobId":"20261130-...","status":"queued","poll":"/api/jobs/20261130-..."}
curl https://<worker>/api/jobs/<jobId>

# 参照画像つき（multipart）
curl -X POST https://<worker>/api/generate -H 'authorization: Bearer <GENERATE_TOKEN>' \
  -F prompt="この写真の雰囲気で" -F mode=code -F image=@ref.jpg

# パーツ方式 / モック（その場で返る）
curl -X POST https://<worker>/api/generate -H 'content-type: application/json' -d '{"prompt":"灯台の港町","mode":"json"}'
curl -X POST https://<worker>/api/generate -H 'content-type: application/json' -d '{"prompt":"test","mode":"mock"}'

curl https://<worker>/scenes/latest.json   # 最新のメタ情報（glb / thumbnail / code の URL を含む）
curl https://<worker>/api/scenes           # 履歴（新しい順、最大50件）
```

## Unity 側

読み込み用のスクリプトは [`unity/`](unity/README.md) にあります（`unity/ElfDiorama` を Unity プロジェクトの `Assets/` にコピー）。
最新の GLB の読み込みと差し替え、`mood` の反映、定時生成の ON/OFF 連動ができます。以下はその前提です。


- [glTFast](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@latest) で `latest.json` → `glb` の URL を読んで実行時にロードする
- ルートノード `DioramaRoot` の extras に `mood`（太陽・環境光・ブルーム・背景）が入っている → URP の Directional Light・環境光・Volume に反映する
  - コード生成方式の GLB には**太陽が入っていない**ので、mood から Directional Light を作る（パーツ方式の GLB には入っている）
- 使っている拡張：`KHR_lights_punctual` `KHR_materials_emissive_strength` `KHR_texture_transform`（glTFast は対応）
- 箱は 1×1×1.8 シーン単位。MN1 の表示領域に合わせて、Unity 側で全体をスケールする

## 既知の制限・未確認

- 本番の Browser Run・Workflows での動作は、デプロイ後に確認する（ローカルの wrangler dev と偽の Gemini で、成功・修正・フォールバックの各経路は確認済み）
- 生成コードの品質はモデルとプロンプト次第です。保存された `.js` と `/harness/` を見ながら `src/codegen.ts` のプロンプトを調整してください
- LLM 失敗時の予備は、Workers AI ではなくパーツ方式 → モックです（PoC 用）
- 履歴（`scenes/index.json`）は同時に生成すると取りこぼす可能性があります（PoC では許容）

## ライセンス

未定（クライアント案件の扱いに合わせて決める）

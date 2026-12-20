# ELF-MN1 Diorama PoC（unity-glb-generator）

AI が**毎回フルスクラッチでモデリングした**縦長のジオラマを、**Cloudflare だけで GLB にして** R2 に保存する PoC です。  
Unity 6 / URP のアプリがその GLB を実行時に読み込みます。  
ソニーの空間再現ディスプレイ **ELF-MN1** に表示する想定で作成しました。  

![管理画面](docs/viewer.png)

| 窓辺のテラリウム（neon） | 一輪のバラ（neon） | 路地裏のラーメン屋台（hydrogen） | 真夜中の古書店（お手本コード） |
| --- | --- | --- | --- |
| ![](docs/example-terrarium.png) | ![](docs/example-rose.png) | ![](docs/example-ramen.png) | ![](docs/example-bookshop.png) |

どれも Gemini（またはお手本）が書いた three.js のコードから作られたもので、既存のパーツは使っていません。  
固定しているのは**縦長の枠（9:16、1×1×1.8）だけ**で、題材・構図・配色はプロンプトから決まります。  

## 全体の流れ

```
管理画面 / API / Cron（定時生成）
   │  POST /api/generate → 202 { jobId }
   ▼
Workflow（src/workflow.ts）
   ① Gemini がシーン生成コード（three.js）を書く ……… src/codegen.ts（ストリーミングで受信）
   ② Browser Run（使い捨ての Chrome）でコードを実行し GLB に ……… src/browser.ts → public/harness/
   ③ Worker でも GLB を検査 ……… src/inspect.ts
   ④ 失敗したらエラーを Gemini に返して直させる（合計3回まで）
   ⑤ それでもだめなら予備の方式で作る（履歴にだけ残し、Unity には出さない）
   ※ 方式「Tripo」では ①〜④ の代わりに：Gemini が英語プロンプトと mood を決める → Tripo の API で生成
     → 終わるまで待つ → GLB を箱に収める（src/tripo.ts, src/tripo-glb.ts）
   ▼
R2：scenes/<id>.glb / .png（サムネ）/ .js（生成コード）/ .json（mood など）、latest.json、index.json
   ▼
Unity（unity/ElfDiorama）：latest.json を一定間隔で見て、新しい GLB に差し替える → ELF-MN1
```

## 生成の方式

| 方式 | しくみ | 位置づけ |
| --- | --- | --- |
| **コード生成**（既定） | Gemini が three.js のシーン生成コードを毎回書く → Browser Run で実行 → GLB | 本命。回転体・押し出し・曲線・手描きテクスチャ・法線マップ・発光まで作り込める |
| パーツ方式 | Gemini は「何をどこに置くか」の設計JSONだけ → Worker 内のパーツ辞書で GLB | 軽量版。コード生成が失敗したときの予備 |
| Tripo | Gemini が英語プロンプトと mood を決める → Tripo（3D 生成 API）が物を1つ作る → Worker で箱に収めて GLB | 試験的な追加の方式。1回 $0.20〜。ライトや小物の配置はせず、作るのは「物1つ」 |
| モック | LLM を使わない。方式「モック」はパーツの固定配置をその場で返す。定時生成の「モック」と、キー未設定時のコード生成はお手本コードを Browser Run で組み立てる | 動作確認用。費用なし |

### コード生成のしくみ

生成コードは次の形の ES モジュールです（`import` は書かせず、必要なものは `ctx` で渡す）。

```js
export default function build(ctx) {
  const { THREE, addons, helpers } = ctx;
  const root = new THREE.Group();
  // ... 作り込む ...
  return { root, title, theme, mood };
}
```

- `ctx.addons`：`RoundedBoxGeometry` `mergeGeometries` `mergeVertices` `ImprovedNoise` `SimplexNoise`
- `ctx.helpers`：`rng(seed)` `noise3(x,y,z)` `canvas(w,h)` `texture(canvas,{color,repeat})` `normalFromHeight(canvas,{strength,repeat})` `displace(geometry,{amount,frequency,seed})`
- 制限：三角形 6万・テクスチャ 12枚（各 512px）まで（ハーネスで検査し、超えたら直させる）。ライトは 6 個までとプロンプトで指示している（検査はしていない）
- ハーネス（`public/harness/harness.js`）がやること：縦長の箱 1×1×1.8 に自動で収める（縮めたぶん点光源の明るさも補正）、制限の検査、`bumpMap` を法線マップに変換、法線マップ用の接線の付与、GLB 書き出し、サムネ撮影
- プロンプトは `src/codegen.ts`、お手本は `public/harness/example-scene.js`（「真夜中の古書店」。構図や題材は真似させない）

**ハーネスを手で試す**：`/harness/` を開くと、生成モジュールを貼り付けて実行し、サムネと GLB をその場で確かめられます（「お手本を読み込む」で見本が入ります）。

### Tripo 方式のしくみ

[Tripo](https://developers.tripo3d.ai/) の 3D 生成 API（v3）でモデルを作る方式です（`mode: "tripo"`）。

1. **Gemini** がリクエスト（日本語可）から、Tripo に渡す英語のプロンプトと `mood`（太陽・環境光・背景・ブルーム）、タイトルを決める。
   Gemini のキーが無い・失敗したときは、リクエストをそのまま Tripo に渡し、`mood` は固定の既定値にする
2. **Tripo** にタスクを作る：`POST /v3/generation/text-to-model`（参照画像があれば `/v3/files` に上げてから `image-to-model`。PNG / JPEG のみ）。
   設定は `src/tripo.ts` の `TRIPO_OPTIONS`（モデル `v3.1-20260211`、`face_limit` 5万、標準テクスチャ、PBR）
3. Workflow の `step.sleep` で 5 秒ずつ空けて `GET /v3/tasks/{id}` を見る（最大 6 分）。進み具合（%）は管理画面に出る
4. 成功したら `output.model_url` の GLB をすぐ取りに行き（URL の期限が短い）、`src/tripo-glb.ts` で
   1×1×1.8 の箱に収め（接地 y=0・x=z=0 に中央寄せ）、テクスチャを Cloudflare Images で 512px 以下に縮め、extras に `mood` を入れる
5. Worker の検査（三角形 6万まで・箱に収まるか）を通ったら、ほかの方式と同じ形で R2 に保存（`latest.json` も更新）

失敗（Tripo の失敗・時間切れ・検査落ち）したときは、コード生成と同じく予備の方式で作り、`latest.json` は更新しません。
`TRIPO_API_KEY` が無いときは、`/api/generate` が 400 で理由を返し、定時生成はジョブを作らずに理由を「前回の結果」のエラーに残します。

- Tripo が作るのは**物1つ**です（シーン全体・ライト・小物の配置はしない）。演出は `mood` としてビューア / Unity 側で付けます
- 正面の向き（`export_orientation`）は Tripo の既定のままです。ドキュメントに正面がどちらを向くかの説明がないため、向きの補正はしていません
- `compress`（meshopt）は使っていません（Worker の後処理と Unity の glTFast の両方にデコーダーが要るため）
- 生成物の権利：Tripo の規約では、出力の権利は**有料ユーザー**に帰属します（無料ユーザーの出力は Tripo 側にも権利が残る）。使う前に最新の規約を確認してください

### 安全のための約束

- LLM が書いたコードは **Worker では実行しません**。使い捨ての Browser Run のブラウザの中だけで動かします
- そのブラウザは**ネットワークに出しません**。ハーネスと three.js は Worker が ASSETS から直接ブラウザに渡し（`src/browser.ts`）、それ以外のリクエスト（自分の Worker の `/api/*` も含む）はすべて遮断します。
  そのため Cloudflare Access をかけた本番でも Cron からでも動き、生成コードが生成や設定変更の API を叩くこともできません
- 生成コードは R2 に `text/plain` で保存・配信します（ブラウザで実行されない）

## 使い方（管理画面）

本番の Worker の URL（Cloudflare Access でログイン）を開くと管理画面が出ます。

### 手動で生成する

1. **モデル**を選ぶ：`gemini-4-hydrogen`（既定・1件 約2分）/ `gemini-4-neon`（1件 4〜5分。作り込みが細かい）/ `gemini-helium`（追加したばかりで所要時間は未計測）
2. **APIキー**を選ぶ：有料キー（`GEMINI_API_KEY`）/ 無料キー（`GEMINI_API_KEY_FREE`）。未登録のキーは選べません
3. プロンプト（日本語で OK）と、任意で参照画像（4MB まで）を入れ、方式を選んで「生成する」（Tripo は `TRIPO_API_KEY` が無いと選べません）
4. 進み具合（コードを書いている／組み立て中／修正中…）が表示され、終わると右の履歴と中央のビューアに出ます

右側の「このシーン」に、使ったモデル・キー・何回目で成功したか・生成コードへのリンクが出ます。失敗して予備の方式で作ったものには「失敗の記録」と「最新には出していない」が出ます。

### 定時生成（Cron）

「定時生成」欄で ON/OFF・間隔（10〜1440 分ごと / 1〜168 時間ごと）・方式（コード生成 / Tripo）・モデル・APIキー・プロンプトを設定して **Save** します。

- 方式を「Tripo」にすると、1回ごとに Tripo の料金（$0.20〜）がかかります。間隔に注意してください

- Cron が毎分 Worker を起こし、「ON」「前回から間隔が経った」「前のジョブが終わっている」がそろったらコード生成のジョブを1件作ります。前のジョブが実行中なら、その回は飛ばします
- OFF の間は R2 を1回読むだけで終わるので、LLM の費用はかかりません
- OFF → ON にすると、次の Cron（1分以内）ですぐ1件作り、そこから間隔を数えます
- プロンプトが空なら毎回おまかせ。「モック」にチェックすると LLM を呼ばずにお手本コードで作ります（動作確認用）
- Unity アプリの `DioramaGenerationSwitch` を使うと、アプリの起動で ON、終了で OFF にできます

## セットアップ

### ローカルで動かす

```bash
npm install
npm run smoke      # パーツ方式の GLB を作り、glTF Validator と「1×1×1.8 の箱に収まるか」を検査
npm run dev        # three.js を public/vendor にコピーしてから wrangler dev → http://localhost:8787
```

- Gemini のキーが無くても、コード生成はお手本コードで最後まで動きます（Workflow → ブラウザ → R2）
- R2・Workflows・Browser Run はローカルで模擬されます。Browser Run は初回に Chrome for Testing を自動でダウンロードします
- **Windows では、ローカルの Browser Run が Chrome を起動できないことがあります**（`spawn UNKNOWN`）。その場合、ブラウザを使う確認は本番か `/harness/` を手で開いて行います
- 定時生成を試す：`npx wrangler dev --test-scheduled` → `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`

### Gemini をつなぐ

`.dev.vars.example` を `.dev.vars` にコピーし、`GEMINI_API_KEY`（と任意で `GEMINI_API_KEY_FREE`）を入れます。

- 選べるモデルは `src/gemini.ts` の `GEMINI_MODELS`、既定は `wrangler.jsonc` の `GEMINI_MODEL`
- **Gemini は必ずストリーミングで呼びます**（`streamGenerateContent`＋思考の要約も受け取る）。一括で返事を待つと、約2分なにも届かない時点で 524（タイムアウト）で切られます。
  コード生成は 2〜5 分かかるので、これを外すと neon は毎回失敗します
- **AI Gateway 経由**にするなら、`wrangler.jsonc` の `CF_ACCOUNT_ID` と `AI_GATEWAY_ID` を設定します（認証ありなら `CF_AIG_TOKEN` も）。ログ・費用・上限アラートをまとめて見られます
- テスト用：`GEMINI_BASE_URL` に URL を入れると、Gemini の代わりにそこへ同じ形式で送ります（修正ループの確認用。本番では空）

### デプロイ

```bash
npx wrangler login
npx wrangler r2 bucket create elf-diorama-scenes
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GEMINI_API_KEY_FREE   # 任意：無料枠のキー
npx wrangler secret put GENERATE_TOKEN        # 任意：合言葉（本番は Cloudflare Access で保護しているので無くてもよい）
npx wrangler secret put TRIPO_API_KEY         # 任意：Tripo 方式を使う場合（https://developers.tripo3d.ai/ で発行）
npm run deploy                                # three.js のコピー → デプロイ（Workflow・Browser Run・Cron も設定される）
```

- **Workers Paid プランが必要**です（Browser Run と Workflows を使うため）
- Secret はダッシュボードの「変数とシークレット」から「シークレット」として入れても構いません（「テキスト」だと次のデプロイで消えます）
- Cron は初めてデプロイしたあと、動き出すまで数分かかることがあります
- Tripo 方式のテクスチャ縮小に Cloudflare Images のバインディング（`IMAGES`）を使います。ユニークな変換ごとに課金（月 5,000 件まで無料）。
  `wrangler dev` ではローカルの簡易版が使われます。バインディングが無い環境では縮小せずに保存し、警告を残します

### 本番の保護（Cloudflare Access）

Worker 単位の Cloudflare Access で保護しています。

- ブラウザ：メールアドレスで許可するポリシー（Allow）
- Unity・CLI：Service Token を許可するポリシー（Service Auth）。リクエストに `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーを付ける
- Service Auth のポリシーは Workers の画面では選べないので、Zero Trust → Access → Applications で、自動で作られたアプリを編集して足します

Browser Run はネットワークに出ないので、Access の影響を受けません（上の「安全のための約束」）。

## API

すべて Cloudflare Access のヘッダー（または Access のログイン）が必要です。`GENERATE_TOKEN` を設定した場合、`POST` には `Authorization: Bearer <合言葉>` も必要です。

| メソッド・パス | 内容 |
| --- | --- |
| `POST /api/generate` | 生成を依頼。`mode`（`code` 既定 / `json` / `mock` / `tripo`）、`prompt`、`model`、`keyTier`（`paid` / `free`）、`image`（multipart）。`code` と `tripo` は 202 で `jobId` を返す |
| `GET /api/jobs/<jobId>` | ジョブの進み具合と結果 |
| `GET /api/scenes` | 履歴（新しい順、最大 50 件） |
| `GET /api/settings` | 定時生成の設定・次回予定・前回の結果、選べるモデルとキー |
| `POST /api/settings` | 定時生成の設定を保存。一部だけでも可（例：`{"enabled": false}`、`{"method": "tripo"}`） |
| `GET /api/health` | 設定状況（LLM・モデル・キーの有無・Browser Run・Workflow・Tripo のキーの有無・Images） |
| `GET /api/example` | お手本の生成コード |
| `GET /scenes/latest.json` | 最新のメタ情報（`glb` / `json` / `thumbnail` / `code` の URL を含む）。Unity はここを見る |
| `GET /scenes/<id>.glb` / `.json` / `.png` / `.js` | GLB 本体 / mood などの詳細 / サムネ / 生成コード |

```bash
# コード生成（ジョブ）。日本語のプロンプトは UTF-8 のファイルで渡す（Windows の curl は引数だと文字化けする）
curl -X POST https://<worker>/api/generate \
  -H "CF-Access-Client-Id: <id>" -H "CF-Access-Client-Secret: <secret>" \
  -H "content-type: application/json; charset=utf-8" --data-binary @body.json
#   body.json の例：{"prompt":"雨上がりの路地裏のラーメン屋台","mode":"code","model":"gemini-4-neon","keyTier":"paid"}
curl https://<worker>/api/jobs/<jobId> -H "CF-Access-Client-Id: <id>" -H "CF-Access-Client-Secret: <secret>"

# 定時生成を止める（Unity アプリの終了時と同じ）
curl -X POST https://<worker>/api/settings -H "CF-Access-Client-Id: <id>" -H "CF-Access-Client-Secret: <secret>" \
  -H "content-type: application/json" -d '{"enabled":false}'
```

## Unity 側

読み込み用のスクリプトと手順は [`unity/README.md`](unity/README.md) にあります（`unity/ElfDiorama` を Unity プロジェクトの `Assets/` にコピー）。

- `DioramaLoader`：`latest.json` → GLB を glTFast で読み込み、一定間隔（既定 5 分）で新作に差し替える。履歴から過去のものも読める
- `DioramaMood`：`/scenes/<id>.json` の `mood` を太陽（Directional Light）・環境光・背景色・URP Volume（Bloom / Color Adjustments）に反映。コード生成の GLB には太陽が入っていないので、ここで作る
- `DioramaGenerationSwitch`：アプリの起動で定時生成を ON、終了で OFF
- GLB は 1×1×1.8（シーン単位、接地面 y=0）。ELF-MN1 の表示領域に合わせて Unity 側でスケールする
- 管理画面のブルームや光の強さは目安です。実機での見え方は Unity の URP Volume で決めます

## 運用メモ

### 時間と費用の目安

| 項目 | 目安 |
| --- | --- |
| コード生成（hydrogen） | 1件 約2分。出力は数万トークン |
| コード生成（neon） | 1件 4〜5分。作り込みが細かいぶん出力も多め |
| 修正のやり直し | 失敗するたびに Gemini をもう1回呼ぶ（最大3回）。そのぶん時間と費用が増える |
| Browser Run | 1回 約7秒。Workers Paid に一定時間ぶんが含まれる |
| Tripo | 1件 10〜120 秒ほど（混雑時は長め）。text-to-model は標準テクスチャで $0.20、image-to-model は $0.30（2026-12 時点）。失敗・取消は課金されない |
| R2 | 1シーン 1.5〜4MB（GLB・サムネ・コード）。生成のたびにたまる |

- 定時生成の間隔は、費用と結果を見る余裕を考えて数時間ごとがおすすめです
- 古いシーンを消すなら、R2 のバケットにライフサイクルルール（例：`scenes/` を 90 日で削除）を設定します。参照画像は `uploads/` に残ります

## 既知の制限

- 生成コードの品質はモデルとプロンプト次第です。保存された `.js` と `/harness/` を見ながら `src/codegen.ts` のプロンプトを調整します
- LLM が失敗したときの予備は、Workers AI ではなくパーツ方式 → モックです（PoC 用）
- 履歴（`scenes/index.json`）は、同時に複数生成すると取りこぼすことがあります（PoC では許容）
- Unity 側のスクリプトに、過去のシーンを選ぶ UI はまだありません（読み込む関数まで）
- GLB の軽量化（テクスチャの WebP/KTX2 化、Meshopt）はまだしていません

## ライセンス

[MIT License](LICENSE)

「Sony」「ELF-MN1」は、それぞれの権利者の商標または製品名です。このプロジェクトはソニーとは無関係の非公式なもので、動作確認用の想定ディスプレイとして名前を挙げているだけです。

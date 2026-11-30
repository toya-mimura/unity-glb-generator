# ELF-MN1 Diorama PoC

AI が設計した**縦長のローポリ・ジオラマ**を、**Cloudflare Workers だけで GLB 化**して R2 に保存する PoC です。
最終的には Unity（Unity 6 / URP）アプリが GLB を実行時に読み込み、ソニーの空間再現ディスプレイ **ELF-MN1** に表示します。

![viewer](docs/viewer.png)

## 仕組み

```
POST /api/generate { prompt, image? }
   │
   ├─ LLM（Gemini。AI Gateway 経由も可）→ シーン設計JSON（コードは書かせない）
   │     └ 失敗時・キー未設定時はモック生成（決定的）
   ├─ normalizeScene()：型チェック・範囲の丸め・未知の値を除去
   ├─ buildGlb()：パーツ辞書（プリミティブの組み合わせ）→ GLB
   │     ・1×1×1.8 の縦長の箱にぴったり収める（中心合わせ・接地・一様スケール）
   │     ・フラットシェーディング、PBR マテリアル、発光、ライト（太陽＋街灯）
   │     ・extras に mood（太陽・環境光・ブルーム・背景）→ Unity の URP Volume に反映する想定
   └─ R2：scenes/<id>.glb ・ scenes/<id>.json ・ scenes/latest.json ・ scenes/index.json

GET /scenes/latest.json → GET /scenes/<id>.glb   ← ビューアと Unity はここを読む
```

Blender も外部の 3D 生成 AI も使いません。GLB は Worker 内の TypeScript（[glTF Transform](https://gltf-transform.dev/)）で組み立てます。

| ファイル | 役割 |
| --- | --- |
| `src/index.ts` | ルーティング、R2 への保存と配信 |
| `src/llm.ts` | Gemini 呼び出し（AI Gateway 対応）とシステムプロンプト |
| `src/schema.ts` | シーン設計JSONの型、検証・正規化、Gemini の responseSchema |
| `src/prefabs.ts` | パーツ辞書（island / house / tower / tree …） |
| `src/geometry.ts` | ローポリ形状（箱・円柱・円錐・正二十面体・切妻屋根） |
| `src/glb.ts` | 設計JSON → GLB（箱へのフィット、マテリアル、ライト、extras） |
| `src/mock.ts` | LLM なしで使えるお手本シーン |
| `public/index.html` | 確認用ビューア（three.js。9:16 の枠、ブルーム、履歴） |
| `scripts/smoke.ts` | GLB を生成して glTF Validator と箱の収まりを検査 |

## まずローカルで動かす（Cloudflare アカウント不要）

```bash
npm install
npm run smoke      # out/ に GLB を作り、検証（0 errors で passed になる）
npm run dev        # http://localhost:8787 を開く → 「生成する」（モック）
```

`wrangler dev` では R2 もローカルで模擬されるので、そのまま生成・表示・履歴まで試せます。

## Gemini をつなぐ

1. `.dev.vars.example` を `.dev.vars` にコピーし、`GEMINI_API_KEY` を入れる
2. モデルはビューアの「モデル」欄で `gemini-4-hydrogen`（既定）/ `gemini-4-neon` から選べる。
   既定は `wrangler.jsonc` の `GEMINI_MODEL`、選べる一覧は `src/llm.ts` の `GEMINI_MODELS`
3. `npm run dev` → モックのチェックを外して生成

### 有料キーと無料キーの切り替え

`GEMINI_API_KEY`（有料）と `GEMINI_API_KEY_FREE`（無料枠）を両方 Secret に登録しておくと、ビューアの「APIキー」欄
（手動生成・定時生成それぞれ）で切り替えられます。API では `"keyTier": "paid" | "free"`。キーの値は画面にも R2 にも出ません。
未登録のキーは選択肢に「（未登録）」と表示されます。

ビューア右側の「生成元」が `gemini` になれば成功です。`mock-fallback` になった場合は、同じ欄に LLM のエラーが表示されます。

### AI Gateway 経由にする（推奨）

1. Cloudflare ダッシュボード → AI → AI Gateway でゲートウェイを作成
2. `wrangler.jsonc` の `CF_ACCOUNT_ID` と `AI_GATEWAY_ID` を設定
3. ゲートウェイを「認証あり」にした場合は、`CF_AIG_TOKEN` も設定

両方が設定されていると `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/google-ai-studio/...` 経由で呼びます。ログ、コスト、キャッシュ、レート制限はゲートウェイ側で見られます。

## デプロイ

```bash
npx wrangler login
npx wrangler r2 bucket create elf-diorama-scenes
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GENERATE_TOKEN     # 公開URLで勝手に生成されないための合言葉
npm run deploy
```

`GENERATE_TOKEN` を設定すると、`POST /api/generate` に `Authorization: Bearer <合言葉>` が必要になります（ビューアの「合言葉」欄に入れる）。
閲覧系（`/scenes/*`、`/api/scenes`）は認証なしで読めます。Unity からの取得を簡単にするためです。

## 定時生成（Cron）

Cron Trigger が毎分 Worker を起こし、R2 の `config/settings.json` を見て「ON かつ前回から間隔が経っていれば」1件生成します。
OFF の間は R2 を1回読むだけで終わるので、LLM の費用はかかりません。

- ビューアの「定時生成」欄で ON/OFF・間隔（5〜1440 分ごと / 1〜168 時間ごと）・モデル・プロンプトを設定して **Save**
- OFF → ON にすると、次の Cron（1分以内）ですぐ1件生成し、そこから間隔を数えます
- 実行状態（前回時刻・結果・エラー）は `config/schedule-state.json`。生成物には `trigger: "schedule"` が付きます
- ローカルで試す：`npx wrangler dev --test-scheduled` → `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`

```bash
curl https://<worker>/api/settings          # 設定・次回予定・前回結果
# 一部だけでも送れる（Unity アプリの起動/終了で ON/OFF する想定）
curl -X POST https://<worker>/api/settings -H 'authorization: Bearer <GENERATE_TOKEN>' \
  -H 'content-type: application/json' -d '{"enabled":false}'
curl -X POST https://<worker>/api/settings -H 'content-type: application/json' \
  -d '{"enabled":true,"intervalValue":30,"intervalUnit":"minutes","model":"gemini-4-neon"}'
```

## API

```bash
# プロンプトから生成
curl -X POST https://<worker>/api/generate \
  -H 'authorization: Bearer <GENERATE_TOKEN>' -H 'content-type: application/json' \
  -d '{"prompt":"夕暮れの浮島に小さな灯台と港町"}'

# 参照画像つき（multipart）
curl -X POST https://<worker>/api/generate -H 'authorization: Bearer <GENERATE_TOKEN>' \
  -F prompt="この写真の雰囲気で" -F image=@ref.jpg

# LLM を使わずモック / 設計JSONを直接渡して GLB 化だけ試す
curl -X POST https://<worker>/api/generate -H 'content-type: application/json' -d '{"mock":true,"prompt":"test"}'
curl -X POST https://<worker>/api/generate -H 'content-type: application/json' -d '{"spec":{"title":"Tiny","mood":{},"objects":[{"kind":"island","pos":[0,0.5,0],"scale":1.5,"colors":[]},{"kind":"tower","pos":[0,0.5,0],"scale":1,"colors":[]}]}}'

curl https://<worker>/scenes/latest.json   # 最新のメタ情報（glb の URL を含む）
curl https://<worker>/api/scenes           # 履歴（新しい順、最大50件）
```

## シーン設計JSON（LLM の出力）

```jsonc
{
  "title": "Lighthouse Cove",
  "theme": "A tiny harbor town around a lighthouse at dusk",
  "mood": { "sunAzimuth": 30, "sunElevation": 25, "sunColor": "#ffd6a0", "sunIntensity": 2.2,
            "ambientColor": "#8f9cff", "bloom": 0.6, "tint": "#ffffff", "background": "#1d2236" },
  "objects": [
    { "kind": "island", "pos": [0, 0.4, 0], "scale": 1.5, "rotY": 0, "colors": ["#a6e3c4", "#c08b6a", "#9b93b8"] },
    { "kind": "tower",  "pos": [0.1, 0.4, -0.05], "scale": 1.1, "colors": ["#fff8ec", "#e2675a", "#ffd27a"] },
    { "kind": "sphere", "pos": [-0.2, 0.4, 0.2], "scale": 1, "size": [0.05, 0.05, 0.05], "glow": true, "colors": ["#ffcc66"] }
  ]
}
```

- 箱：x・z は −0.5〜0.5、y は 0〜1.8（+z が見る人の側）。最後に必ず箱へ収め直すので、多少はみ出しても大丈夫です
- `pos` はオブジェクトの底面中心。ただし `island` だけは上面の高さです（上に置く物と同じ y を使う）
- `kind`：`island house tower tree pine rock cloud lamp stairs fence bridge`（プレハブ）＋ `block cylinder cone sphere`（`size` 指定の自由形）
- `colors`：最大3色 [主色, 副色, アクセント]。house/tower は [壁, 屋根, 窓の灯り]

## Unity 側（次のステップのメモ）

- [glTFast](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@latest) で `latest.json` → `glb` の URL を読んで実行時にロードする
- ルートノード `DioramaRoot` とシーンの extras に `mood` が入っている → URP Volume（Bloom・Color Adjustments）と環境光に反映する
- マテリアルの extras の `role`（`toonable` / `glow`）を見て、トゥーンシェーダーなどに差し替えられる
- ライトの明るさの単位は glTF（directional = lux、point = candela）。Unity では glTFast の設定で変換されるので、実機で見ながら調整する
- 箱は 1×1×1.8 シーン単位。MN1 の表示領域に合わせて、Unity 側で全体をスケールする

## 既知の制限・未確認

- 本物の Gemini 呼び出しは、作成環境の都合で未検証です（リクエスト形式は公式ドキュメント準拠）。最初の実行でエラーが出たら、ビューアの「LLMエラー」欄を確認してください
- LLM 失敗時は Workers AI ではなくモックにフォールバックします（PoC 用）
- Workflow によるジョブ化はまだありません（定時生成は Cron の実行時間内で1件ずつ同期的に作ります）
- 履歴（`scenes/index.json`）は同時に生成すると取りこぼす可能性があります（PoC では許容）
- GLB は非インデックスの float 頂点です（1シーン 200KB 前後）。必要なら量子化や Draco/Meshopt で軽くできます
- ビューアの 9:16 は目安です。MN1 の実際の比率は SDK で確認してください

## ライセンス

未定（クライアント案件の扱いに合わせて決める）

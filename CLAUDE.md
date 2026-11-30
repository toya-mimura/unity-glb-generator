# CLAUDE.md

このリポジトリで作業するエージェント向けのメモ。会話は日本語で。

## 目的

ソニーの空間再現ディスプレイ ELF-MN1（6インチ、縦長）向けに、AI が設計したローポリの縦長ジオラマを
**Cloudflare だけで** GLB 化する PoC。最終的に Unity 6 / URP アプリが R2 の GLB を実行時に読み込んで表示する。
詳細な設計はクライアント向け仕様書（Claude Docs「ELF-MN1向け AI生成ジオラマ パイプライン 設計まとめ」）にある。

## コマンド

- `npm run typecheck` … 型チェック
- `npm run smoke` … モックから GLB を作り、glTF Validator と「1×1×1.8 の箱に収まるか」を検査
- `npm run dev` … `wrangler dev`（R2 はローカル模擬）。`http://localhost:8787` に確認用ビューア
- 変更したら **typecheck と smoke を両方通してから**コミットする

## 設計の約束

- **LLM にはコードを書かせない。** 出力はシーン設計JSONのみ。`src/schema.ts` の `normalizeScene` が唯一の入口で、
  型チェック・範囲の丸め・未知の値の除去をする。新しい項目を足すときは、型・`normalizeScene`・`GEMINI_RESPONSE_SCHEMA`・
  `SYSTEM_PROMPT`（`src/llm.ts`）の4か所をそろえる
- **Worker のコードは DOM / WebGL / Node 専用 API に依存しない**（`src/` は Workers と Node の両方で動くこと。`scripts/` は Node 専用で可）
- 形を増やすときは `src/prefabs.ts` に kind を足し、`schema.ts` の `PREFAB_KINDS` と `SYSTEM_PROMPT` の説明も更新する
- GLB は最後に必ず `BOUNDS`（1×1×1.8）に収め直す（`src/glb.ts`）。LLM の座標の多少のズレはここで吸収する
- Gemini のモデルは `src/llm.ts` の `GEMINI_MODELS` だけを許可する（それ以外の指定は既定に戻す）
- 定時生成の設定（`config/settings.json`）と実行状態（`config/schedule-state.json`）は別キーに分け、互いを上書きしない
- GLB に入らない演出（ポストプロセス、環境光、背景）は `mood` として extras に入れ、ビューア / Unity 側で反映する
- マテリアルの extras の `role`（`toonable` / `glow`）は Unity 側のシェーダー差し替え用。名前を変えない
- 秘密情報（`GEMINI_API_KEY`（有料）、`GEMINI_API_KEY_FREE`（無料枠）、`CF_AIG_TOKEN`、`GENERATE_TOKEN`）は `wrangler secret` / ダッシュボードの Secret / `.dev.vars` だけで扱い、コミットしない。
  画面・R2・メタには `keyTier`（`paid` / `free`）という種類名だけを出し、キーの値は返さない
- 本番は Cloudflare Access（Worker 単位）で保護。CLI から叩くときは `.dev.vars` の `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` を
  `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーに付ける。Windows で日本語プロンプトを送るときは `curl -d '日本語'` ではなく
  UTF-8 のファイルを `--data-binary @file` で渡す（コマンドライン引数が CP932 になって文字化けする）

## 今後のタスク（優先順）

1. 本物の Gemini（AI Gateway 経由）で生成を確認し、`SYSTEM_PROMPT` を調整する
2. LLM 失敗時のフォールバックを、モックから Workers AI のモデルに変える
3. ~~Cron Trigger による定時生成＋ON/OFF トグル~~ → 済（`src/schedule.ts`、R2 の `config/settings.json`。Unity から `POST /api/settings {"enabled":…}` で切り替える部分は未実装）
4. 生成を Workflows でジョブ化し、`/api/generate` はジョブIDを返すだけにする
5. Unity 側：glTFast で `latest.json` → GLB をロード、`mood` を URP Volume に反映
6. GLB の軽量化（インデックス化・量子化・Meshopt）

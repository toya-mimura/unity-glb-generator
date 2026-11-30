# Unity 側スクリプト（ELF-MN1 Diorama）

Worker（elf-diorama-poc）が R2 に保存したジオラマ GLB を、Unity 6 / URP のアプリで実行時に読み込んで表示するためのスクリプトです。
`ElfDiorama/` フォルダを、Unity プロジェクトの `Assets/` の下にそのままコピーして使います。

> まだ Unity のエディタでコンパイル・実行していません（このリポジトリの作成環境に Unity が無いため）。
> 最初に読み込んだときのエラーや向きのずれは、下の「確認ポイント」を見ながら直してください。

## 入っているもの

| ファイル | 役割 |
| --- | --- |
| `Scripts/DioramaConfig.cs` | 接続設定（Worker の URL、Cloudflare Access の Service Token）。ScriptableObject |
| `Scripts/DioramaApi.cs` | API 呼び出し。毎回 `CF-Access-Client-Id` / `CF-Access-Client-Secret` を付ける |
| `Scripts/DioramaModels.cs` | API の JSON の形（`SceneMeta`、`Mood` など） |
| `Scripts/DioramaLoader.cs` | 最新の GLB を glTFast で読み込んで表示。一定間隔で更新を確認、履歴からも選べる |
| `Scripts/DioramaMood.cs` | `mood` を太陽（Directional Light）・環境光・背景色・URP Volume（Bloom、Color Adjustments）に反映 |
| `Scripts/DioramaGenerationSwitch.cs` | アプリの起動で定時生成を ON、終了で OFF にする |

## 準備

1. **パッケージ**：Package Manager で `com.unity.cloud.gltfast`（glTFast）を入れる。URP は Unity 6 の URP テンプレートのままで OK
2. **設定ファイル**：Project ウィンドウで右クリック → **Create > ELF Diorama > Config**
   - `baseUrl`：`https://elf-diorama-poc.<アカウント>.workers.dev`（末尾の `/` なし）
   - `accessClientId` / `accessClientSecret`：Zero Trust で作った Service Token の値
   - `generateToken`：Worker に `GENERATE_TOKEN` を設定した場合だけ
3. **シーンの組み立て**
   - 空の GameObject `Diorama` を作り、`DioramaLoader` を付けて `config` を指定する
   - `DioramaMood` を付けて、`sun`（Directional Light）、`targetCamera`（ELF-MN1 SDK のカメラ）、`volume`（Global Volume）を指定する。
     Volume のプロファイルに **Bloom** と **Color Adjustments** を足しておく（無ければその項目は反映しない）
   - `DioramaLoader.mood` に、その `DioramaMood` を指定する
   - 定時生成をアプリの起動・終了と連動させるなら、`DioramaGenerationSwitch` を付けて `config` を指定する
4. **大きさ**：GLB は 1×1×1.8（シーン単位、接地面 y=0、中心 x=z=0）に収まっている。ELF-MN1 の表示領域に合わせて `Diorama` の Scale と位置を調整する

## ビルドするとき

- **シェーダー**：glTFast のマテリアルは、ビルドに必要なシェーダーバリアントが入っていないと表示が崩れる。
  エディタで数シーン読み込んだあと、**Edit > Project Settings > Graphics** の「Shader Preloading」で使ったバリアントを
  ShaderVariantCollection に保存し、**Preloaded Shaders** に入れる（glTFast のドキュメント「Project Setup」参照）
- **テクスチャ**：PNG のテクスチャを読むので、Built-in パッケージの **Unity Web Request Texture** と **Image Conversion** を有効のままにする
- **Service Token の扱い**：`DioramaConfig` の Secret はアプリに埋め込まれ、APK や exe から取り出せる。
  デモ・検証用の端末にだけ入れ、Zero Trust でトークンに期限を付ける。`DioramaConfig.asset` は公開リポジトリにコミットしない

## 動き

- 起動時に `/scenes/latest.json` を読み、`glb` をダウンロードして glTFast で組み立てる
- `/scenes/<id>.json` の `mood` を `DioramaMood` に渡す（コード生成の GLB には太陽が入っていないので、ここで作る）
- `pollMinutes`（既定 5 分）ごとに `latest.json` を見て、`id` が変わっていたら差し替える。新しいものを組み立ててから古いものを消すので、表示は途切れない
- 予備の方式（パーツ方式・モック）で作られたものは `latest.json` に出ないので、Unity には出ない（履歴からは選べる）
- `LoadHistory()` で履歴（新しい順、最大 50 件）を取り、`LoadScene(meta)` で過去のものを表示できる。UI は未実装
- `DioramaGenerationSwitch` は、起動で `POST /api/settings {"enabled": true}`、終了で `{"enabled": false}` を送る。
  終了時は数秒だけ待って送るので、強制終了やクラッシュでは OFF にならない。そのときは管理画面から OFF にする。
  エディタでの再生中は、既定では送らない（`sendInEditor`）

## 確認ポイント（最初に動かしたとき）

1. **ジオラマの正面がカメラを向いているか**：
   ジオラマは glTF の +Z（three.js のビューアで手前）を正面に作られている。Unity に読み込んだあとの正面の向きが、
   カメラから見て奥や横になっていたら、`Diorama` を回すか、`DioramaMood.dioramaFront` を実際の正面の向きに合わせる
   （太陽の方位角は、この「正面」を基準に計算している）
2. **太陽の当たり方**：管理画面（three.js）と比べて、明るさは `sunIntensityScale`、環境光は `ambientIntensity`、ブルームは `bloomScale` で合わせる
3. **提灯や窓の灯り（点光源）**：GLB の点光源は glTF の単位（カンデラ）で入っている。明るすぎ・暗すぎなら `DioramaLoader.pointLightScale` で調整する
4. **HTML が返ってきました**というエラー：Service Token が違うか、Access のポリシーに Service Auth が入っていない

## API の早見

| 呼び出し | 用途 |
| --- | --- |
| `GET /scenes/latest.json` | 最新のメタ情報（`glb`、`json`、`thumbnail` の URL を含む） |
| `GET /scenes/<id>.glb` | GLB 本体 |
| `GET /scenes/<id>.json` | 詳細。`detail.mood`（コード生成）または `detail.spec.mood`（パーツ方式） |
| `GET /api/scenes` | 履歴（配列） |
| `POST /api/settings` | 定時生成の設定。`{"enabled": true}` のように一部だけ送れる |

すべて `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーが必要です（Cloudflare Access）。

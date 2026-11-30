// 接続設定（ScriptableObject）。Project ウィンドウで Create > ELF Diorama > Config から作る。
//
// 注意：Service Token の Secret はアプリに埋め込まれる（APK や exe から取り出せる）。
// デモ・検証用の端末に限って配る前提。トークンは Zero Trust で期限を付け、漏れたらすぐ失効させる。
// この .asset ファイルは公開リポジトリにコミットしない（.gitignore に入れる）。

using UnityEngine;

namespace ElfDiorama
{
    [CreateAssetMenu(menuName = "ELF Diorama/Config", fileName = "DioramaConfig")]
    public class DioramaConfig : ScriptableObject
    {
        [Tooltip("Worker の URL（末尾の / なし）。例：https://elf-diorama-poc.xxxx.workers.dev")]
        public string baseUrl = "https://elf-diorama-poc.example.workers.dev";

        [Header("Cloudflare Access（Service Token）")]
        [Tooltip("CF-Access-Client-Id に入れる値")]
        public string accessClientId = "";

        [Tooltip("CF-Access-Client-Secret に入れる値")]
        public string accessClientSecret = "";

        [Header("任意")]
        [Tooltip("Worker に GENERATE_TOKEN を設定している場合だけ入れる（/api/settings の変更に必要）")]
        public string generateToken = "";

        [Tooltip("1回のリクエストのタイムアウト（秒）。GLB は 1〜2MB 程度")]
        public int timeoutSeconds = 60;
    }
}

// アプリを使っている間だけ、Worker の定時生成を ON にする。
//
//   起動時   → POST /api/settings {"enabled": true}
//   終了時   → POST /api/settings {"enabled": false}（数秒だけ待つ。強制終了やクラッシュでは送れない）
//   一時停止 → offWhenPaused なら OFF、復帰で ON（Android でホームに戻ったときなど）
//
// 間隔・モデル・プロンプトは変えない（管理画面で決めたものを使う）。
// 送れなかった場合に備えて、管理画面からも OFF にできる。

using System;
using UnityEngine;

namespace ElfDiorama
{
    public class DioramaGenerationSwitch : MonoBehaviour
    {
        public DioramaConfig config;

        [Tooltip("起動時に定時生成を ON にする")]
        public bool enableOnStart = true;

        [Tooltip("終了時に定時生成を OFF にする")]
        public bool disableOnQuit = true;

        [Tooltip("アプリが一時停止（バックグラウンド）したら OFF、復帰したら ON")]
        public bool offWhenPaused = false;

        [Tooltip("エディタの再生でも送る（オフにすると、エディタでの確認中に本番の設定を変えない）")]
        public bool sendInEditor = false;

        DioramaApi api;

        bool Active => api != null && (!Application.isEditor || sendInEditor);

        void Start()
        {
            if (!config)
            {
                Debug.LogError("[Diorama] DioramaConfig が設定されていません");
                return;
            }
            api = new DioramaApi(config);
            if (enableOnStart) SetEnabled(true);
        }

        void OnApplicationPause(bool paused)
        {
            if (!offWhenPaused) return;
            SetEnabled(!paused);
        }

        void OnApplicationQuit()
        {
            if (!disableOnQuit || !Active) return;
            // 終了処理の中では await できないので、短時間だけ待って送る
            var ok = api.PostJsonBlocking("/api/settings", JsonUtility.ToJson(new EnabledPatch { enabled = false }));
            Debug.Log(ok ? "[Diorama] 定時生成を OFF にしました" : "[Diorama] 定時生成を OFF にできませんでした（管理画面で確認してください）");
        }

        /// <summary>UI のトグルなどから呼ぶ</summary>
        public async void SetEnabled(bool enabled)
        {
            if (!Active) return;
            try
            {
                await api.SetGenerationEnabled(enabled);
                Debug.Log($"[Diorama] 定時生成を {(enabled ? "ON" : "OFF")} にしました");
            }
            catch (Exception e)
            {
                Debug.LogWarning($"[Diorama] 定時生成の切り替えに失敗しました: {e.Message}");
            }
        }
    }
}

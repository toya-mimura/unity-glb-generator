// R2（Worker 経由）の最新ジオラマを glTFast で実行時に読み込んで表示する。
//
//   起動時：/scenes/latest.json → GLB を読み込み、/scenes/<id>.json の mood を DioramaMood に渡す
//   以後：pollMinutes ごとに latest.json を見て、id が変わっていたら差し替える
//   履歴：LoadHistory() で一覧を取り、LoadScene(meta) で過去のものも表示できる（UI から呼ぶ想定）
//
// GLB は 1×1×1.8（シーン単位、接地面 y=0）の箱に収まっている。ELF-MN1 の表示領域に合わせて、このオブジェクトの Scale で調整する。

using System;
using System.Threading;
using System.Threading.Tasks;
using GLTFast;
using UnityEngine;
using UnityEngine.Events;

namespace ElfDiorama
{
    public class DioramaLoader : MonoBehaviour
    {
        public DioramaConfig config;

        [Tooltip("mood を反映するコンポーネント（任意）")]
        public DioramaMood mood;

        [Tooltip("起動時に最新を読み込む")]
        public bool loadOnStart = true;

        [Tooltip("最新を確認する間隔（分）。0 なら確認しない")]
        public float pollMinutes = 5f;

        [Tooltip("GLB に入っている点光源・スポットライトの強さに掛ける（glTF の単位から URP 向けに調整）")]
        public float pointLightScale = 1f;

        [Header("イベント（UI 表示などに）")]
        public UnityEvent<SceneMeta> onSceneLoaded;
        public UnityEvent<string> onError;

        /// <summary>今表示しているシーン</summary>
        public SceneMeta Current { get; private set; }

        public bool IsLoading { get; private set; }

        DioramaApi api;
        GltfImport currentImport;
        GameObject currentRoot;
        CancellationTokenSource lifetime;
        float nextPoll;

        void Awake()
        {
            lifetime = new CancellationTokenSource();
        }

        async void Start()
        {
            if (!config)
            {
                Fail("DioramaConfig が設定されていません");
                return;
            }
            api = new DioramaApi(config);
            nextPoll = Time.unscaledTime + pollMinutes * 60f;
            if (loadOnStart) await LoadLatest();
        }

        async void Update()
        {
            if (api == null || pollMinutes <= 0 || IsLoading || Time.unscaledTime < nextPoll) return;
            nextPoll = Time.unscaledTime + pollMinutes * 60f;
            await LoadLatest(onlyIfChanged: true);
        }

        void OnDestroy()
        {
            lifetime?.Cancel();
            Unload();
        }

        /// <summary>最新を読み込む。onlyIfChanged なら、今表示しているものと同じ id のときは何もしない</summary>
        public async Task LoadLatest(bool onlyIfChanged = false)
        {
            try
            {
                var latest = await api.GetLatest(lifetime.Token);
                if (latest == null || string.IsNullOrEmpty(latest.glb)) return;
                if (onlyIfChanged && Current != null && Current.id == latest.id) return;
                await LoadScene(latest);
            }
            catch (OperationCanceledException) { }
            catch (Exception e)
            {
                Fail("最新の取得に失敗しました: " + e.Message);
            }
        }

        /// <summary>履歴（新しい順、最大50件）</summary>
        public async Task<SceneMeta[]> LoadHistory()
        {
            try
            {
                return await api.GetHistory(lifetime.Token);
            }
            catch (Exception e)
            {
                Fail("履歴の取得に失敗しました: " + e.Message);
                return Array.Empty<SceneMeta>();
            }
        }

        /// <summary>指定のシーンを読み込んで、今のものと差し替える</summary>
        public async Task LoadScene(SceneMeta meta)
        {
            if (meta == null || IsLoading) return;
            IsLoading = true;
            var import = new GltfImport();
            GameObject root = null;
            try
            {
                var bytes = await api.GetBytes(meta.glb, lifetime.Token);
                var ok = await import.LoadGltfBinary(bytes, new Uri(api.Url(meta.glb)), null, lifetime.Token);
                if (!ok) throw new Exception("GLB を読み込めませんでした");

                // 新しいものを組み立ててから古いものを消す（表示が途切れないように）
                root = new GameObject($"Diorama_{meta.id}");
                root.transform.SetParent(transform, false);
                root.SetActive(false);
                ok = await import.InstantiateMainSceneAsync(root.transform, lifetime.Token);
                if (!ok) throw new Exception("GLB のシーンを作れませんでした");

                foreach (var l in root.GetComponentsInChildren<Light>(true))
                {
                    if (l.type != LightType.Directional) l.intensity *= pointLightScale;
                }

                Mood m = null;
                try { m = await api.GetMood(meta, lifetime.Token); }
                catch (Exception e) { Debug.LogWarning("[Diorama] mood の取得に失敗（既定のまま）: " + e.Message); }

                Unload();
                currentImport = import;
                currentRoot = root;
                root.SetActive(true);
                Current = meta;
                if (mood && m != null) mood.Apply(m);
                Debug.Log($"[Diorama] {meta.title} ({meta.id}, {meta.mode})");
                onSceneLoaded?.Invoke(meta);
            }
            catch (OperationCanceledException)
            {
                if (root) Destroy(root);
                import.Dispose();
            }
            catch (Exception e)
            {
                if (root) Destroy(root);
                import.Dispose();
                Fail($"{meta.title} の読み込みに失敗しました: {e.Message}");
            }
            finally
            {
                IsLoading = false;
            }
        }

        void Unload()
        {
            if (currentRoot) Destroy(currentRoot);
            currentRoot = null;
            // Dispose は読み込んだメッシュ・マテリアル・テクスチャを破棄する。インスタンスを消してから呼ぶ
            currentImport?.Dispose();
            currentImport = null;
        }

        void Fail(string message)
        {
            Debug.LogError("[Diorama] " + message);
            onError?.Invoke(message);
        }
    }
}

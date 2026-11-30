// Worker の API を呼ぶ。Cloudflare Access の Service Token ヘッダーを毎回付ける。
// UnityWebRequest は Task.Yield で1フレームずつ待つ（Unity のメインスレッドで続きが動く）。

using System;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Networking;

namespace ElfDiorama
{
    public class DioramaApi
    {
        readonly DioramaConfig config;

        public DioramaApi(DioramaConfig config)
        {
            this.config = config ? config : throw new ArgumentNullException(nameof(config));
        }

        /// <summary>"/scenes/x.glb" のような相対パスを完全な URL にする</summary>
        public string Url(string path)
        {
            if (string.IsNullOrEmpty(path)) return config.baseUrl;
            if (path.StartsWith("http://") || path.StartsWith("https://")) return path;
            return config.baseUrl.TrimEnd('/') + (path.StartsWith("/") ? path : "/" + path);
        }

        void AddHeaders(UnityWebRequest req)
        {
            if (!string.IsNullOrEmpty(config.accessClientId)) req.SetRequestHeader("CF-Access-Client-Id", config.accessClientId);
            if (!string.IsNullOrEmpty(config.accessClientSecret)) req.SetRequestHeader("CF-Access-Client-Secret", config.accessClientSecret);
            if (!string.IsNullOrEmpty(config.generateToken)) req.SetRequestHeader("Authorization", "Bearer " + config.generateToken);
            req.timeout = Mathf.Max(5, config.timeoutSeconds);
        }

        static async Task Send(UnityWebRequest req, CancellationToken ct)
        {
            var op = req.SendWebRequest();
            while (!op.isDone)
            {
                if (ct.IsCancellationRequested)
                {
                    req.Abort();
                    ct.ThrowIfCancellationRequested();
                }
                await Task.Yield();
            }
            if (req.result != UnityWebRequest.Result.Success)
            {
                throw new DioramaApiException(req.url, req.responseCode, req.error);
            }
            // Access のトークンが無効だと、ログイン画面（HTML）へのリダイレクトが 200 で返ることがある
            var type = req.GetResponseHeader("Content-Type") ?? "";
            if (type.StartsWith("text/html") && !req.url.EndsWith(".html"))
            {
                throw new DioramaApiException(req.url, req.responseCode,
                    "HTML が返ってきました。Cloudflare Access の Service Token（Client Id / Secret）を確認してください");
            }
        }

        public async Task<string> GetText(string path, CancellationToken ct = default)
        {
            using var req = UnityWebRequest.Get(Url(path));
            req.SetRequestHeader("Cache-Control", "no-cache");
            AddHeaders(req);
            await Send(req, ct);
            return req.downloadHandler.text;
        }

        public async Task<byte[]> GetBytes(string path, CancellationToken ct = default)
        {
            using var req = UnityWebRequest.Get(Url(path));
            AddHeaders(req);
            await Send(req, ct);
            return req.downloadHandler.data;
        }

        public async Task<string> PostJson(string path, string json, CancellationToken ct = default)
        {
            using var req = new UnityWebRequest(Url(path), UnityWebRequest.kHttpVerbPOST);
            req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json));
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json; charset=utf-8");
            AddHeaders(req);
            await Send(req, ct);
            return req.downloadHandler.text;
        }

        /// <summary>
        /// アプリ終了時など、await できない場面用。最大 timeoutMs だけ待って結果を返す（届いたかどうかは保証しない）。
        /// </summary>
        public bool PostJsonBlocking(string path, string json, int timeoutMs = 2000)
        {
            using var req = new UnityWebRequest(Url(path), UnityWebRequest.kHttpVerbPOST);
            req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json));
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json; charset=utf-8");
            AddHeaders(req);
            var op = req.SendWebRequest();
            var start = DateTime.UtcNow;
            while (!op.isDone && (DateTime.UtcNow - start).TotalMilliseconds < timeoutMs) Thread.Sleep(10);
            return op.isDone && req.result == UnityWebRequest.Result.Success;
        }

        // ---------- よく使う呼び出し ----------

        public async Task<SceneMeta> GetLatest(CancellationToken ct = default)
        {
            return JsonUtility.FromJson<SceneMeta>(await GetText("/scenes/latest.json", ct));
        }

        public async Task<SceneMeta[]> GetHistory(CancellationToken ct = default)
        {
            var text = await GetText("/api/scenes", ct);
            return JsonUtility.FromJson<SceneList>("{\"items\":" + text + "}").items ?? Array.Empty<SceneMeta>();
        }

        public async Task<Mood> GetMood(SceneMeta meta, CancellationToken ct = default)
        {
            if (meta == null || string.IsNullOrEmpty(meta.json)) return null;
            return JsonUtility.FromJson<SceneDetailFile>(await GetText(meta.json, ct)).GetMood();
        }

        public Task<string> SetGenerationEnabled(bool enabled, CancellationToken ct = default)
        {
            return PostJson("/api/settings", JsonUtility.ToJson(new EnabledPatch { enabled = enabled }), ct);
        }
    }

    public class DioramaApiException : Exception
    {
        public readonly long StatusCode;

        public DioramaApiException(string url, long status, string message)
            : base($"{message} ({status}) {url}")
        {
            StatusCode = status;
        }
    }
}

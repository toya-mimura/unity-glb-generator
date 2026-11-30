// Worker（elf-diorama-poc）の API が返す JSON の形。JsonUtility で読めるように [Serializable] のクラスで持つ。
// 項目は Worker 側の src/storage.ts（SceneMeta）と src/schema.ts（Mood）に合わせている。

using System;

namespace ElfDiorama
{
    /// <summary>/scenes/latest.json と /api/scenes の1件</summary>
    [Serializable]
    public class SceneMeta
    {
        public string id;
        public string title;
        public string theme;
        public string prompt;
        /// <summary>code = Gemini がコードを書いた / json = パーツ方式 / mock = お手本・モック</summary>
        public string mode;
        public string source;
        /// <summary>manual / schedule</summary>
        public string trigger;
        public string model;
        public string createdAt;
        /// <summary>"/scenes/&lt;id&gt;.glb"（baseUrl からの相対パス）</summary>
        public string glb;
        /// <summary>"/scenes/&lt;id&gt;.json"（mood などの詳細）</summary>
        public string json;
        public string thumbnail;
        /// <summary>false = 予備の方式で作ったもの（latest には出ない。履歴にだけある）</summary>
        public bool published = true;
    }

    /// <summary>
    /// GLB に入らない演出。Unity 側で太陽・環境光・背景・ブルームに反映する。
    /// 初期値は入れない（JsonUtility は JSON に無い入れ子のオブジェクトも空で作るので、「無い」を background が空かどうかで見分ける）
    /// </summary>
    [Serializable]
    public class Mood
    {
        /// <summary>太陽の方位角（度）。0 = 見る人の側（ジオラマの正面）から照らす</summary>
        public float sunAzimuth;
        /// <summary>太陽の仰角（度、5〜85）</summary>
        public float sunElevation;
        public string sunColor;
        /// <summary>three.js のビューアでの強さ（1〜4 くらい）。Unity では DioramaMood の係数を掛ける</summary>
        public float sunIntensity;
        public string ambientColor;
        /// <summary>0〜1</summary>
        public float bloom;
        public string tint;
        public string background;

        public bool IsEmpty => string.IsNullOrEmpty(background) && string.IsNullOrEmpty(sunColor);
    }

    /// <summary>/scenes/&lt;id&gt;.json の中身。コード生成は detail.mood、パーツ方式は detail.spec.mood に入っている</summary>
    [Serializable]
    public class SceneDetailFile
    {
        public SceneMeta meta;
        public SceneDetail detail;
        /// <summary>2026-11-30 の統合より前に作ったシーンは、spec が一番上にある</summary>
        public SceneSpecMood spec;

        public Mood GetMood()
        {
            if (detail?.mood != null && !detail.mood.IsEmpty) return detail.mood;
            if (detail?.spec?.mood != null && !detail.spec.mood.IsEmpty) return detail.spec.mood;
            if (spec?.mood != null && !spec.mood.IsEmpty) return spec.mood;
            return null;
        }
    }

    [Serializable]
    public class SceneDetail
    {
        public Mood mood;
        public SceneSpecMood spec;
    }

    [Serializable]
    public class SceneSpecMood
    {
        public Mood mood;
    }

    /// <summary>/api/scenes は配列なので、{"items": [...]} に包んでから読む</summary>
    [Serializable]
    public class SceneList
    {
        public SceneMeta[] items;
    }

    /// <summary>POST /api/settings に送る（ON/OFF だけ）</summary>
    [Serializable]
    public class EnabledPatch
    {
        public bool enabled;
    }
}

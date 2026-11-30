// mood（太陽・環境光・背景・ブルーム・色味）を Unity のシーンに反映する。
// コード生成方式の GLB には太陽（Directional Light）が入っていないので、ここで用意したライトを動かす。
// ライティングは実機で詰める前提なので、係数（〜Scale）はインスペクターで調整できるようにしてある。

using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace ElfDiorama
{
    public class DioramaMood : MonoBehaviour
    {
        [Header("反映先（空なら反映しない）")]
        [Tooltip("太陽にする Directional Light")]
        public Light sun;

        [Tooltip("背景色を変えるカメラ（ELF-MN1 の SDK のカメラ）")]
        public Camera targetCamera;

        [Tooltip("Bloom と Color Adjustments を持つ URP の Volume（Global）")]
        public Volume volume;

        [Header("向き")]
        [Tooltip("ジオラマの正面（見る人の側）の向き。読み込んだ GLB の正面がカメラを向いていなければ、ここを (0,0,-1) などに変える")]
        public Vector3 dioramaFront = Vector3.forward;

        [Tooltip("ジオラマのルート（向きの基準）。空ならワールド座標")]
        public Transform dioramaRoot;

        [Header("強さの係数（実機を見ながら調整）")]
        [Tooltip("mood.sunIntensity（1〜4）に掛ける")]
        public float sunIntensityScale = 0.5f;

        [Tooltip("環境光の強さ")]
        public float ambientIntensity = 1.0f;

        [Tooltip("mood.bloom（0〜1）に掛けて Bloom.intensity にする")]
        public float bloomScale = 1.0f;

        [Tooltip("背景色をカメラに反映するか")]
        public bool applyBackground = true;

        [Tooltip("mood.tint を Color Adjustments の Color Filter に反映するか")]
        public bool applyTint = true;

        /// <summary>直近に反映した mood（デバッグ表示用）</summary>
        public Mood Current { get; private set; }

        public void Apply(Mood mood)
        {
            if (mood == null) return;
            Current = mood;

            if (sun)
            {
                sun.type = LightType.Directional;
                sun.color = ParseColor(mood.sunColor, Color.white);
                sun.intensity = mood.sunIntensity * sunIntensityScale;
                // three.js のビューアと同じ考え方：方位角 0 = 正面（見る人の側）から、仰角 = 地面からの高さ
                var front = (dioramaRoot ? dioramaRoot.TransformDirection(dioramaFront) : dioramaFront).normalized;
                var viewer = Quaternion.LookRotation(-front, Vector3.up); // 正面に立ってジオラマを見る人の向き
                var right = viewer * Vector3.right;
                float az = mood.sunAzimuth * Mathf.Deg2Rad, el = mood.sunElevation * Mathf.Deg2Rad;
                var toSun = right * (Mathf.Sin(az) * Mathf.Cos(el)) + Vector3.up * Mathf.Sin(el) + front * (Mathf.Cos(az) * Mathf.Cos(el));
                sun.transform.rotation = Quaternion.LookRotation(-toSun.normalized, Vector3.up);
            }

            RenderSettings.ambientMode = AmbientMode.Flat;
            RenderSettings.ambientLight = ParseColor(mood.ambientColor, Color.gray) * ambientIntensity;

            if (applyBackground && targetCamera)
            {
                targetCamera.clearFlags = CameraClearFlags.SolidColor;
                targetCamera.backgroundColor = ParseColor(mood.background, Color.black);
            }

            if (volume && volume.profile)
            {
                if (volume.profile.TryGet(out Bloom bloom))
                {
                    bloom.active = true;
                    bloom.intensity.Override(Mathf.Clamp01(mood.bloom) * bloomScale);
                }
                if (applyTint && volume.profile.TryGet(out ColorAdjustments adjust))
                {
                    adjust.active = true;
                    adjust.colorFilter.Override(ParseColor(mood.tint, Color.white));
                }
            }
        }

        static Color ParseColor(string hex, Color fallback)
        {
            return !string.IsNullOrEmpty(hex) && ColorUtility.TryParseHtmlString(hex, out var c) ? c : fallback;
        }
    }
}

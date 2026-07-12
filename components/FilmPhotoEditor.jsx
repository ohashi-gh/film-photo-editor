"use client";

/**
 * FilmPhotoEditor
 * -----------------------------------------------------------------------
 * フィルムをスキャンした写真データに対して
 *   - 撮影日時
 *   - カメラメーカー / 機種
 *   - フィルム種類 / ISO
 *   - 位置情報(地図クリック or 住所入力)
 * を編集し、EXIFとして書き込んだJPEGを出力するコンポーネント。
 *
 * 事前準備 (Next.jsプロジェクト側):
 *   npm install piexifjs leaflet
 *
 * 使い方:
 *   import FilmPhotoEditor from "@/components/FilmPhotoEditor";
 *   export default function Page() { return <FilmPhotoEditor />; }
 *
 * 注意:
 *   - piexifjs は JPEG のみ対応。PNG/HEIC/TIFF はcanvas経由でJPEGに変換してから書き込む。
 *   - 住所検索は Nominatim (OpenStreetMap) の無料APIを利用。個人利用の範囲を想定。
 *     本番運用で大量アクセスする場合は利用ポリシーを確認し、必要なら有料の
 *     ジオコーディングサービスに切り替えること。
 *   - iOSアプリ(WKWebView)から呼ぶ場合、保存時に
 *     window.webkit.messageHandlers.savePhoto.postMessage({ base64, fileName })
 *     のようなブリッジを用意しておくと、写真ライブラリへの保存が可能。
 *     未対応環境ではブラウザのダウンロードにフォールバックする。
 * -----------------------------------------------------------------------
 */

import { useState, useRef, useEffect, useCallback } from "react";

// ---- 定数 ------------------------------------------------------------

const CAMERA_PRESETS = [
  "Nikon FM2",
  "Canon AE-1",
  "OLYMPUS OM-1",
  "PENTAX K1000",
  "Contax T2",
  "その他(手入力)",
];

const FILM_PRESETS = [
  "Kodak Portra 400",
  "Kodak Gold 200",
  "Kodak ColorPlus 200",
  "Fujifilm Superia 400",
  "Fujifilm C200",
  "Ilford HP5 Plus 400",
  "Kodak Tri-X 400",
  "その他(手入力)",
];

// ---- ユーティリティ ----------------------------------------------------

// 10進の緯度経度 -> EXIF用のDMS(度分秒)有理数配列に変換
function toDMSRational(decimal) {
  const abs = Math.abs(decimal);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = Math.round((minFloat - min) * 60 * 100);
  return [
    [deg, 1],
    [min, 1],
    [sec, 100],
  ];
}

// "YYYY-MM-DD" + "HH:MM" -> EXIF DateTime形式 "YYYY:MM:DD HH:MM:SS"
function toExifDateTime(dateStr, timeStr) {
  if (!dateStr) return null;
  const datePart = dateStr.replace(/-/g, ":");
  const timePart = timeStr ? `${timeStr}:00` : "00:00:00";
  return `${datePart} ${timePart}`;
}

// 任意画像ファイル -> JPEG base64 (data URL) に正規化
function normalizeToJpegDataUrl(file, quality = 0.92) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function FilmPhotoEditor() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [jpegDataUrl, setJpegDataUrl] = useState(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [resultUrl, setResultUrl] = useState(null);

  // フォーム状態
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [cameraMake, setCameraMake] = useState("");
  const [cameraModel, setCameraModel] = useState("");
  const [cameraPreset, setCameraPreset] = useState(CAMERA_PRESETS[0]);
  const [filmPreset, setFilmPreset] = useState(FILM_PRESETS[0]);
  const [filmType, setFilmType] = useState(FILM_PRESETS[0]);
  const [filmIso, setFilmIso] = useState("");
  const [address, setAddress] = useState("");
  const [lat, setLat] = useState(null);
  const [lng, setLng] = useState(null);
  const [geoStatus, setGeoStatus] = useState("");

  const mapRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerRef = useRef(null);
  const leafletRef = useRef(null);

  // ---- Leaflet地図の初期化(クライアントのみ) ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = await import("leaflet");
      if (cancelled || !mapRef.current || mapInstanceRef.current) return;
      leafletRef.current = L;

      const map = L.map(mapRef.current).setView([35.681236, 139.767125], 12); // 東京駅初期値
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      map.on("click", (e) => {
        setLat(e.latlng.lat);
        setLng(e.latlng.lng);
        placeMarker(e.latlng.lat, e.latlng.lng);
        reverseGeocode(e.latlng.lat, e.latlng.lng);
      });

      mapInstanceRef.current = map;
    })();
    return () => {
      cancelled = true;
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const placeMarker = useCallback((latVal, lngVal) => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map) return;
    if (markerRef.current) {
      markerRef.current.setLatLng([latVal, lngVal]);
    } else {
      markerRef.current = L.marker([latVal, lngVal]).addTo(map);
    }
    map.setView([latVal, lngVal], map.getZoom() < 14 ? 15 : map.getZoom());
  }, []);

  // ---- 住所 -> 座標(順ジオコーディング) ----
  const handleAddressSearch = async () => {
    if (!address.trim()) return;
    setGeoStatus("検索中...");
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
          address
        )}`,
        { headers: { Accept: "application/json" } }
      );
      const data = await res.json();
      if (data && data[0]) {
        const latVal = parseFloat(data[0].lat);
        const lngVal = parseFloat(data[0].lon);
        setLat(latVal);
        setLng(lngVal);
        placeMarker(latVal, lngVal);
        setGeoStatus("");
      } else {
        setGeoStatus("見つかりませんでした");
      }
    } catch (e) {
      setGeoStatus("検索エラー");
    }
  };

  // ---- 座標 -> 住所(逆ジオコーディング) ----
  const reverseGeocode = async (latVal, lngVal) => {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latVal}&lon=${lngVal}`,
        { headers: { Accept: "application/json" } }
      );
      const data = await res.json();
      if (data && data.display_name) {
        setAddress(data.display_name);
      }
    } catch (e) {
      // 逆ジオコーディング失敗時は無視(座標は既に保持済み)
    }
  };

  // ---- ファイル選択 ----
  const handleFileChange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setError(null);
    setResultUrl(null);
    setFile(f);
    setLoadingImage(true);
    try {
      const dataUrl = await normalizeToJpegDataUrl(f);
      setJpegDataUrl(dataUrl);
      setPreviewUrl(dataUrl);
    } catch (e) {
      setError("画像の読み込みに失敗しました");
    } finally {
      setLoadingImage(false);
    }
  };

  const effectiveCameraModel =
    cameraPreset === "その他(手入力)" ? cameraModel : cameraPreset;
  const effectiveFilmType =
    filmPreset === "その他(手入力)" ? filmType : filmPreset;

  // ---- 保存(EXIF書き込み) ----
  const handleSave = async () => {
    if (!jpegDataUrl) {
      setError("先に写真を選択してください");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const piexif = (await import("piexifjs")).default;

      const zeroth = {};
      const exif = {};
      const gps = {};

      if (effectiveCameraModel) {
        zeroth[piexif.ImageIFD.Make] = cameraMake || "";
        zeroth[piexif.ImageIFD.Model] = effectiveCameraModel;
      }

      const exifDateTime = toExifDateTime(date, time);
      if (exifDateTime) {
        exif[piexif.ExifIFD.DateTimeOriginal] = exifDateTime;
        exif[piexif.ExifIFD.DateTimeDigitized] = exifDateTime;
        zeroth[piexif.ImageIFD.DateTime] = exifDateTime;
      }

      // フィルム種類・ISOは標準EXIFに項目がないため ImageDescription に格納
      const descParts = [];
      if (effectiveFilmType) descParts.push(`Film: ${effectiveFilmType}`);
      if (filmIso) descParts.push(`ISO: ${filmIso}`);
      if (descParts.length > 0) {
        zeroth[piexif.ImageIFD.ImageDescription] = descParts.join(" / ");
      }

      if (lat != null && lng != null) {
        gps[piexif.GPSIFD.GPSLatitudeRef] = lat >= 0 ? "N" : "S";
        gps[piexif.GPSIFD.GPSLatitude] = toDMSRational(lat);
        gps[piexif.GPSIFD.GPSLongitudeRef] = lng >= 0 ? "E" : "W";
        gps[piexif.GPSIFD.GPSLongitude] = toDMSRational(lng);
      }

      const exifObj = { "0th": zeroth, Exif: exif, GPS: gps };
      const exifBytes = piexif.dump(exifObj);
      const newJpeg = piexif.insert(exifBytes, jpegDataUrl);

      setResultUrl(newJpeg);

      // iOSネイティブブリッジがあれば写真ライブラリに保存を依頼
      const bridge = window?.webkit?.messageHandlers?.savePhoto;
      if (bridge) {
        const base64 = newJpeg.split(",")[1];
        bridge.postMessage({
          base64,
          fileName: `film_${Date.now()}.jpg`,
        });
      }
    } catch (e) {
      console.error(e);
      setError("EXIFの書き込みに失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={styles.page}>
      <link
        rel="stylesheet"
        href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css"
      />
      <h1 style={styles.title}>フィルム写真メタデータ編集</h1>

      <section style={styles.section}>
        <label style={styles.uploadLabel}>
          {previewUrl ? "写真を変更" : "写真を選択"}
          <input
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            style={{ display: "none" }}
          />
        </label>
        {loadingImage && <p style={styles.hint}>読み込み中...</p>}
        {previewUrl && (
          <img src={previewUrl} alt="preview" style={styles.preview} />
        )}
      </section>

      <section style={styles.section}>
        <h2 style={styles.h2}>撮影日時</h2>
        <div style={styles.row}>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            style={styles.input}
          />
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            style={styles.input}
          />
        </div>
      </section>

      <section style={styles.section}>
        <h2 style={styles.h2}>カメラ</h2>
        <select
          value={cameraPreset}
          onChange={(e) => setCameraPreset(e.target.value)}
          style={styles.select}
        >
          {CAMERA_PRESETS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        {cameraPreset === "その他(手入力)" && (
          <div style={styles.row}>
            <input
              type="text"
              placeholder="メーカー(例: Nikon)"
              value={cameraMake}
              onChange={(e) => setCameraMake(e.target.value)}
              style={styles.input}
            />
            <input
              type="text"
              placeholder="機種名(例: FM2)"
              value={cameraModel}
              onChange={(e) => setCameraModel(e.target.value)}
              style={styles.input}
            />
          </div>
        )}
      </section>

      <section style={styles.section}>
        <h2 style={styles.h2}>フィルム</h2>
        <select
          value={filmPreset}
          onChange={(e) => setFilmPreset(e.target.value)}
          style={styles.select}
        >
          {FILM_PRESETS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <div style={styles.row}>
          {filmPreset === "その他(手入力)" && (
            <input
              type="text"
              placeholder="フィルム名(例: CineStill 800T)"
              value={filmType}
              onChange={(e) => setFilmType(e.target.value)}
              style={styles.input}
            />
          )}
          <input
            type="text"
            placeholder="ISO(例: 400)"
            value={filmIso}
            onChange={(e) => setFilmIso(e.target.value)}
            style={styles.input}
          />
        </div>
      </section>

      <section style={styles.section}>
        <h2 style={styles.h2}>位置情報</h2>
        <div style={styles.row}>
          <input
            type="text"
            placeholder="住所・地名を入力"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            style={{ ...styles.input, flex: 1 }}
          />
          <button onClick={handleAddressSearch} style={styles.smallButton}>
            検索
          </button>
        </div>
        {geoStatus && <p style={styles.hint}>{geoStatus}</p>}
        <div ref={mapRef} style={styles.map} />
        {lat != null && lng != null && (
          <p style={styles.hint}>
            緯度: {lat.toFixed(6)} / 経度: {lng.toFixed(6)}
          </p>
        )}
      </section>

      {error && <p style={styles.error}>{error}</p>}

      <button
        onClick={handleSave}
        disabled={saving || !jpegDataUrl}
        style={styles.saveButton}
      >
        {saving ? "保存中..." : "EXIFを書き込んで保存"}
      </button>

      {resultUrl && (
        <div style={styles.resultBox}>
          <img src={resultUrl} alt="result" style={styles.preview} />

          <button onClick={() => handleShareOrDownload(resultUrl)} style={styles.saveButton}>
            写真アプリに保存する
          </button>

          <p style={styles.hint}>
            共有シートが開かない場合は、上の画像を長押しして「写真に追加」を
            選んでください。
          </p>
        </div>
      )}
    </div>
  );
}

// ---- 保存結果の共有/ダウンロード処理 ----
// iOS Safari は <a download> がdata URLに対して効かないことが多いため、
// Web Share API (navigator.share) で共有シートを開き、そこから
// 「画像を保存」させるのが最も確実。対応していない場合は
// 新しいタブで画像を開き、長押し保存を案内する。
async function handleShareOrDownload(dataUrl) {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const fileName = `film_${Date.now()}.jpg`;
    const file = new File([blob], fileName, { type: "image/jpeg" });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: "フィルム写真",
      });
      return;
    }
  } catch (e) {
    // share自体が失敗/キャンセルされた場合は下のフォールバックへ
  }

  // フォールバック: 新しいタブで画像を開き、長押し保存を促す
  const win = window.open();
  if (win) {
    win.document.write(
      `<img src="${dataUrl}" style="max-width:100%" />
       <p style="font-family:sans-serif;color:#555">
         この画像を長押しして「写真に追加」を選んでください
       </p>`
    );
  }
}

// ---- スタイル(ひとあし系のフラットデザインに寄せたシンプルな配色) ----
const styles = {
  page: {
    maxWidth: 480,
    margin: "0 auto",
    padding: "20px 16px 60px",
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', sans-serif",
    color: "#222",
  },
  title: { fontSize: 20, fontWeight: 700, marginBottom: 20 },
  section: {
    marginBottom: 24,
    paddingBottom: 20,
    borderBottom: "1px solid #eee",
  },
  h2: { fontSize: 14, fontWeight: 600, marginBottom: 10, color: "#555" },
  uploadLabel: {
    display: "inline-block",
    padding: "10px 18px",
    background: "#222",
    color: "#fff",
    borderRadius: 8,
    fontSize: 14,
    cursor: "pointer",
  },
  preview: {
    display: "block",
    marginTop: 14,
    width: "100%",
    borderRadius: 8,
    objectFit: "cover",
  },
  row: { display: "flex", gap: 8, marginBottom: 8 },
  input: {
    flex: 1,
    padding: "10px 12px",
    border: "1px solid #ddd",
    borderRadius: 8,
    fontSize: 14,
  },
  select: {
    width: "100%",
    padding: "10px 12px",
    border: "1px solid #ddd",
    borderRadius: 8,
    fontSize: 14,
    marginBottom: 8,
  },
  map: {
    height: 260,
    borderRadius: 8,
    overflow: "hidden",
    marginTop: 8,
  },
  hint: { fontSize: 12, color: "#888", marginTop: 4 },
  error: { color: "#c0392b", fontSize: 13, marginBottom: 12 },
  smallButton: {
    padding: "0 16px",
    background: "#222",
    color: "#fff",
    border: "none",
    borderRadius: 8,
    fontSize: 14,
  },
  saveButton: {
    width: "100%",
    padding: "14px 0",
    background: "#222",
    color: "#fff",
    border: "none",
    borderRadius: 10,
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
  },
  downloadLink: {
    display: "block",
    textAlign: "center",
    marginTop: 14,
    fontSize: 14,
    color: "#2266cc",
  },
  resultBox: {
    marginTop: 20,
    paddingTop: 20,
    borderTop: "1px solid #eee",
  },
};

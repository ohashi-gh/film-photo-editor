"use client";

/**
 * FilmPhotoEditor (複数写真対応版)
 * -----------------------------------------------------------------------
 * フィルムをスキャンした複数の写真データに対して
 *   - カメラ / レンズ / フィルム種類 / ISO  … 全写真共通の設定として一括適用
 *   - 撮影日時                              … 写真ごとに個別入力
 *   - 位置情報                              … 写真ごとに地図/住所で設定、
 *                                              一括コピーも可能
 * を編集し、EXIFを書き込んだJPEGを出力するコンポーネント。
 *
 * 事前準備 (Next.jsプロジェクト側):
 *   npm install piexifjs leaflet
 *
 * プリセット(カメラ・レンズ・フィルムの手動入力値)はブラウザの
 * localStorageに保存され、次回アクセス時も選択肢として残る。
 * -----------------------------------------------------------------------
 */

import { useState, useRef, useEffect, useCallback } from "react";

// ---- デフォルトプリセット ---------------------------------------------

const DEFAULT_CAMERA_PRESETS = [
  "Nikon FM2",
  "Canon AE-1",
  "OLYMPUS OM-1",
  "PENTAX K1000",
  "Contax T2",
];

const DEFAULT_LENS_PRESETS = [
  "50mm F1.4",
  "35mm F2",
  "28mm F2.8",
  "85mm F1.8",
];

const DEFAULT_FILM_PRESETS = [
  "Kodak Portra 400",
  "Kodak Gold 200",
  "Kodak ColorPlus 200",
  "Fujifilm Superia 400",
  "Fujifilm C200",
  "Fujicolor 100",
  "Ilford HP5 Plus 400",
  "Kodak Tri-X 400",
];

const CUSTOM_OPTION = "その他(手動入力)";
const STORAGE_KEY = "filmPhotoEditor:presets";

// ---- ユーティリティ ----------------------------------------------------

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

function toExifDateTime(dateStr, timeStr) {
  if (!dateStr) return null;
  const datePart = dateStr.replace(/-/g, ":");
  const timePart = timeStr ? `${timeStr}:00` : "00:00:00";
  return `${datePart} ${timePart}`;
}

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

function loadCustomPresets() {
  if (typeof window === "undefined") return { cameras: [], lenses: [], films: [] };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { cameras: [], lenses: [], films: [] };
    const parsed = JSON.parse(raw);
    return {
      cameras: parsed.cameras || [],
      lenses: parsed.lenses || [],
      films: parsed.films || [],
    };
  } catch (e) {
    return { cameras: [], lenses: [], films: [] };
  }
}

function saveCustomPresets(presets) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
}

let photoIdCounter = 0;
function nextPhotoId() {
  photoIdCounter += 1;
  return `photo-${Date.now()}-${photoIdCounter}`;
}

// ---- 共通プリセット選択コンポーネント(プリセット登録ボタン付き) ----
function PresetField({ label, options, value, onChange, customValue, onCustomChange, onRegister }) {
  const isCustom = value === CUSTOM_OPTION;
  return (
    <div style={styles.presetField}>
      <label style={styles.smallLabel}>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={styles.select}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
        <option value={CUSTOM_OPTION}>{CUSTOM_OPTION}</option>
      </select>
      {isCustom && (
        <div style={styles.row}>
          <input
            type="text"
            placeholder={`${label}を入力`}
            value={customValue}
            onChange={(e) => onCustomChange(e.target.value)}
            style={styles.input}
          />
          <button
            type="button"
            onClick={() => onRegister(customValue)}
            disabled={!customValue.trim()}
            style={styles.smallButton}
          >
            プリセットに登録
          </button>
        </div>
      )}
    </div>
  );
}

export default function FilmPhotoEditor() {
  // ---- 共通設定(カメラ・レンズ・フィルム) ----
  const [customPresets, setCustomPresets] = useState({ cameras: [], lenses: [], films: [] });

  const [cameraPreset, setCameraPreset] = useState(DEFAULT_CAMERA_PRESETS[0]);
  const [cameraCustom, setCameraCustom] = useState("");
  const [lensPreset, setLensPreset] = useState(DEFAULT_LENS_PRESETS[0]);
  const [lensCustom, setLensCustom] = useState("");
  const [filmPreset, setFilmPreset] = useState(DEFAULT_FILM_PRESETS[0]);
  const [filmCustom, setFilmCustom] = useState("");
  const [filmIso, setFilmIso] = useState("");

  // ---- 写真リスト ----
  const [photos, setPhotos] = useState([]);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [activePhotoId, setActivePhotoId] = useState(null);
  const [geoStatus, setGeoStatus] = useState("");
  const [addressInput, setAddressInput] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [results, setResults] = useState([]);

  const mapRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerRef = useRef(null);
  const leafletRef = useRef(null);
  const activePhotoIdRef = useRef(null);

  useEffect(() => {
    activePhotoIdRef.current = activePhotoId;
  }, [activePhotoId]);

  useEffect(() => {
    setCustomPresets(loadCustomPresets());
  }, []);

  const registerPreset = (type, value) => {
    if (!value || !value.trim()) return;
    setCustomPresets((prev) => {
      const key = type;
      if (prev[key].includes(value)) return prev;
      const updated = { ...prev, [key]: [...prev[key], value] };
      saveCustomPresets(updated);
      return updated;
    });
  };

  const cameraOptions = [...DEFAULT_CAMERA_PRESETS, ...customPresets.cameras];
  const lensOptions = [...DEFAULT_LENS_PRESETS, ...customPresets.lenses];
  const filmOptions = [...DEFAULT_FILM_PRESETS, ...customPresets.films];

  const effectiveCamera = cameraPreset === CUSTOM_OPTION ? cameraCustom : cameraPreset;
  const effectiveLens = lensPreset === CUSTOM_OPTION ? lensCustom : lensPreset;
  const effectiveFilm = filmPreset === CUSTOM_OPTION ? filmCustom : filmPreset;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = await import("leaflet");
      if (cancelled || !mapRef.current || mapInstanceRef.current) return;
      leafletRef.current = L;

      const map = L.map(mapRef.current).setView([35.681236, 139.767125], 12);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      map.on("click", (e) => {
        const id = activePhotoIdRef.current;
        if (!id) {
          setError("先に写真を選択してください(サムネイルをタップ)");
          return;
        }
        applyLocationToActive(e.latlng.lat, e.latlng.lng, id);
        reverseGeocode(e.latlng.lat, e.latlng.lng, id);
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
      markerRef.current = L.marker([latVal, lngVal], { draggable: true }).addTo(map);
      markerRef.current.on("dragend", (e) => {
        const { lat, lng } = e.target.getLatLng();
        const id = activePhotoIdRef.current;
        if (!id) return;
        setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, lat, lng } : p)));
        reverseGeocode(lat, lng, id);
      });
    }
    map.setView([latVal, lngVal], map.getZoom() < 14 ? 15 : map.getZoom());
  }, []);

  const applyLocationToActive = (latVal, lngVal, idOverride) => {
    const id = idOverride || activePhotoId;
    if (!id) return;
    setPhotos((prev) =>
      prev.map((p) => (p.id === id ? { ...p, lat: latVal, lng: lngVal } : p))
    );
    placeMarker(latVal, lngVal);
  };

  const handleAddressSearch = async () => {
    const id = activePhotoId;
    if (!addressInput.trim() || !id) return;
    setGeoStatus("検索中...");
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(addressInput)}`,
        { headers: { Accept: "application/json" } }
      );
      const data = await res.json();
      if (data && data[0]) {
        const latVal = parseFloat(data[0].lat);
        const lngVal = parseFloat(data[0].lon);
        applyLocationToActive(latVal, lngVal, id);
        setPhotos((prev) =>
          prev.map((p) => (p.id === id ? { ...p, address: addressInput } : p))
        );
        setGeoStatus("");
      } else {
        setGeoStatus("見つかりませんでした");
      }
    } catch (e) {
      setGeoStatus("検索エラー");
    }
  };

  const reverseGeocode = async (latVal, lngVal, idOverride) => {
    const id = idOverride || activePhotoId;
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latVal}&lon=${lngVal}`,
        { headers: { Accept: "application/json" } }
      );
      const data = await res.json();
      if (data && data.display_name && id) {
        setAddressInput(data.display_name);
        setPhotos((prev) =>
          prev.map((p) => (p.id === id ? { ...p, address: data.display_name } : p))
        );
      }
    } catch (e) {
      // 無視
    }
  };

  const copyActiveLocationToAll = () => {
    const active = photos.find((p) => p.id === activePhotoId);
    if (!active || active.lat == null) return;
    setPhotos((prev) =>
      prev.map((p) => ({ ...p, lat: active.lat, lng: active.lng, address: active.address }))
    );
  };

  const handleFilesChange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setError(null);
    setResults([]);
    setLoadingPhotos(true);
    try {
      const newPhotos = await Promise.all(
        files.map(async (file) => {
          const dataUrl = await normalizeToJpegDataUrl(file);
          return {
            id: nextPhotoId(),
            file,
            previewUrl: dataUrl,
            jpegDataUrl: dataUrl,
            date: "",
            time: "",
            lat: null,
            lng: null,
            address: "",
          };
        })
      );
      setPhotos((prev) => [...prev, ...newPhotos]);
      if (!activePhotoId && newPhotos.length > 0) {
        setActivePhotoId(newPhotos[0].id);
      }
    } catch (e) {
      setError("画像の読み込みに失敗しました");
    } finally {
      setLoadingPhotos(false);
    }
  };

  const updatePhotoField = (id, field, value) => {
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, [field]: value } : p)));
  };

  const removePhoto = (id) => {
    setPhotos((prev) => prev.filter((p) => p.id !== id));
    if (activePhotoId === id) {
      setActivePhotoId(null);
    }
  };

  const selectActivePhoto = (id) => {
    setActivePhotoId(id);
    const p = photos.find((ph) => ph.id === id);
    setAddressInput(p?.address || "");
    if (p?.lat != null) {
      placeMarker(p.lat, p.lng);
    }
  };

  const handleSaveAll = async () => {
    if (photos.length === 0) {
      setError("写真を読み込んでください");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const piexif = (await import("piexifjs")).default;
      const outputs = [];

      for (const photo of photos) {
        const zeroth = {};
        const exif = {};
        const gps = {};

        if (effectiveCamera) {
          zeroth[piexif.ImageIFD.Model] = effectiveCamera;
        }
        if (effectiveLens) {
          exif[piexif.ExifIFD.LensModel] = effectiveLens;
        }

        const exifDateTime = toExifDateTime(photo.date, photo.time);
        if (exifDateTime) {
          exif[piexif.ExifIFD.DateTimeOriginal] = exifDateTime;
          exif[piexif.ExifIFD.DateTimeDigitized] = exifDateTime;
          zeroth[piexif.ImageIFD.DateTime] = exifDateTime;
        }

        const descParts = [];
        if (effectiveFilm) descParts.push(`Film: ${effectiveFilm}`);
        if (filmIso) descParts.push(`ISO: ${filmIso}`);
        if (descParts.length > 0) {
          zeroth[piexif.ImageIFD.ImageDescription] = descParts.join(" / ");
        }

        if (photo.lat != null && photo.lng != null) {
          gps[piexif.GPSIFD.GPSLatitudeRef] = photo.lat >= 0 ? "N" : "S";
          gps[piexif.GPSIFD.GPSLatitude] = toDMSRational(photo.lat);
          gps[piexif.GPSIFD.GPSLongitudeRef] = photo.lng >= 0 ? "E" : "W";
          gps[piexif.GPSIFD.GPSLongitude] = toDMSRational(photo.lng);
        }

        const exifObj = { "0th": zeroth, Exif: exif, GPS: gps };
        const exifBytes = piexif.dump(exifObj);
        const newJpeg = piexif.insert(exifBytes, photo.jpegDataUrl);

        outputs.push({ id: photo.id, name: `film_${photo.id}.jpg`, dataUrl: newJpeg });
      }

      setResults(outputs);

      const bridge = window?.webkit?.messageHandlers?.savePhoto;
      if (bridge) {
        outputs.forEach((o) => {
          bridge.postMessage({ base64: o.dataUrl.split(",")[1], fileName: o.name });
        });
      }
    } catch (e) {
      console.error(e);
      setError("EXIFの書き込みに失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const handleShareAll = async () => {
    try {
      const files = await Promise.all(
        results.map(async (r) => {
          const res = await fetch(r.dataUrl);
          const blob = await res.blob();
          return new File([blob], r.name, { type: "image/jpeg" });
        })
      );
      if (navigator.canShare && navigator.canShare({ files })) {
        await navigator.share({ files, title: "フィルム写真" });
        return;
      }
    } catch (e) {
      // フォールバックへ
    }
    setError("一括共有に対応していません。各写真ごとの保存ボタンを使ってください");
  };

  const handleShareOne = async (result) => {
    try {
      const res = await fetch(result.dataUrl);
      const blob = await res.blob();
      const file = new File([blob], result.name, { type: "image/jpeg" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: "フィルム写真" });
        return;
      }
    } catch (e) {
      // フォールバックへ
    }
    const win = window.open();
    if (win) {
      win.document.write(
        `<img src="${result.dataUrl}" style="max-width:100%" />
         <p style="font-family:sans-serif;color:#555">この画像を長押しして「写真に追加」を選んでください</p>`
      );
    }
  };

  return (
    <div style={styles.page}>
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css" />
      <h1 style={styles.title}>フィルム写真メタデータ編集</h1>

      <section style={styles.section}>
        <h2 style={styles.h2}>共通設定(全写真に適用)</h2>
        <PresetField
          label="カメラ"
          options={cameraOptions}
          value={cameraPreset}
          onChange={setCameraPreset}
          customValue={cameraCustom}
          onCustomChange={setCameraCustom}
          onRegister={(v) => registerPreset("cameras", v)}
        />
        <PresetField
          label="レンズ"
          options={lensOptions}
          value={lensPreset}
          onChange={setLensPreset}
          customValue={lensCustom}
          onCustomChange={setLensCustom}
          onRegister={(v) => registerPreset("lenses", v)}
        />
        <PresetField
          label="フィルム"
          options={filmOptions}
          value={filmPreset}
          onChange={setFilmPreset}
          customValue={filmCustom}
          onCustomChange={setFilmCustom}
          onRegister={(v) => registerPreset("films", v)}
        />
        <div style={styles.presetField}>
          <label style={styles.smallLabel}>ISO</label>
          <input
            type="text"
            placeholder="例: 400"
            value={filmIso}
            onChange={(e) => setFilmIso(e.target.value)}
            style={styles.input}
          />
        </div>
      </section>

      <section style={styles.section}>
        <h2 style={styles.h2}>写真(複数選択可)</h2>
        <label style={styles.uploadLabel}>
          写真を選択(複数可)
          <input type="file" accept="image/*" multiple onChange={handleFilesChange} style={{ display: "none" }} />
        </label>
        {loadingPhotos && <p style={styles.hint}>読み込み中...</p>}

        <div style={styles.photoGrid}>
          {photos.map((p) => (
            <div
              key={p.id}
              style={{
                ...styles.photoCard,
                outline: p.id === activePhotoId ? "2px solid #222" : "1px solid #ddd",
              }}
            >
              <img src={p.previewUrl} alt="thumb" style={styles.thumb} onClick={() => selectActivePhoto(p.id)} />
              <div style={styles.row}>
                <input
                  type="date"
                  value={p.date}
                  onChange={(e) => updatePhotoField(p.id, "date", e.target.value)}
                  style={styles.inputSmall}
                />
                <input
                  type="time"
                  value={p.time}
                  onChange={(e) => updatePhotoField(p.id, "time", e.target.value)}
                  style={styles.inputSmall}
                />
              </div>
              <button type="button" onClick={() => selectActivePhoto(p.id)} style={styles.tinyButton}>
                {p.id === activePhotoId ? "位置情報 編集中" : "位置情報を設定"}
              </button>
              {p.lat != null && (
                <p style={styles.hintTiny}>
                  {p.lat.toFixed(4)}, {p.lng.toFixed(4)}
                </p>
              )}
              <button type="button" onClick={() => removePhoto(p.id)} style={styles.removeButton}>
                削除
              </button>
            </div>
          ))}
        </div>
      </section>

      {photos.length > 0 && (
        <section style={styles.section}>
          <h2 style={styles.h2}>
            位置情報(選択中: {photos.findIndex((p) => p.id === activePhotoId) + 1 || "-"} 枚目)
          </h2>
          <div style={styles.row}>
            <input
              type="text"
              placeholder="住所・地名を入力"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              style={{ ...styles.input, flex: 1 }}
            />
            <button onClick={handleAddressSearch} style={styles.smallButton}>
              検索
            </button>
          </div>
          {geoStatus && <p style={styles.hint}>{geoStatus}</p>}
          <p style={styles.hint}>
            地図をタップしてピンを設置、またはピンをドラッグして位置を調整できます。
          </p>
          <div ref={mapRef} style={styles.map} />
          <button type="button" onClick={copyActiveLocationToAll} style={styles.smallButtonFull}>
            この位置情報を全ての写真に適用
          </button>
        </section>
      )}

      {error && <p style={styles.error}>{error}</p>}

      <button onClick={handleSaveAll} disabled={saving || photos.length === 0} style={styles.saveButton}>
        {saving ? "保存中..." : `全${photos.length}枚にEXIFを書き込んで保存`}
      </button>

      {results.length > 0 && (
        <div style={styles.resultBox}>
          {results.length > 1 && (
            <button onClick={handleShareAll} style={styles.saveButton}>
              まとめて写真アプリに保存する({results.length}枚)
            </button>
          )}
          <div style={styles.photoGrid}>
            {results.map((r) => (
              <div key={r.id} style={styles.photoCard}>
                <img src={r.dataUrl} alt="result" style={styles.thumb} />
                <button onClick={() => handleShareOne(r)} style={styles.tinyButton}>
                  この写真を保存
                </button>
              </div>
            ))}
          </div>
          <p style={styles.hint}>共有シートが開かない場合は、画像を長押しして「写真に追加」を選んでください。</p>
        </div>
      )}
    </div>
  );
}

const styles = {
  page: {
    maxWidth: 520,
    margin: "0 auto",
    padding: "20px 16px 60px",
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', sans-serif",
    color: "#222",
  },
  title: { fontSize: 20, fontWeight: 700, marginBottom: 20 },
  section: { marginBottom: 24, paddingBottom: 20, borderBottom: "1px solid #eee" },
  h2: { fontSize: 14, fontWeight: 600, marginBottom: 10, color: "#555" },
  presetField: { marginBottom: 14 },
  smallLabel: { display: "block", fontSize: 12, color: "#888", marginBottom: 4 },
  uploadLabel: {
    display: "inline-block",
    padding: "10px 18px",
    background: "#222",
    color: "#fff",
    borderRadius: 8,
    fontSize: 14,
    cursor: "pointer",
  },
  row: { display: "flex", gap: 8, marginBottom: 8 },
  input: { flex: 1, padding: "10px 12px", border: "1px solid #ddd", borderRadius: 8, fontSize: 14 },
  inputSmall: { flex: 1, padding: "6px 8px", border: "1px solid #ddd", borderRadius: 6, fontSize: 12 },
  select: { width: "100%", padding: "10px 12px", border: "1px solid #ddd", borderRadius: 8, fontSize: 14, marginBottom: 6 },
  map: { height: 260, borderRadius: 8, overflow: "hidden", marginTop: 8, marginBottom: 10 },
  hint: { fontSize: 12, color: "#888", marginTop: 4 },
  hintTiny: { fontSize: 10, color: "#999", margin: "4px 0" },
  error: { color: "#c0392b", fontSize: 13, marginBottom: 12 },
  smallButton: { padding: "0 16px", background: "#222", color: "#fff", border: "none", borderRadius: 8, fontSize: 14 },
  smallButtonFull: {
    width: "100%",
    padding: "10px 0",
    background: "#eee",
    color: "#222",
    border: "none",
    borderRadius: 8,
    fontSize: 13,
    marginTop: 4,
  },
  tinyButton: {
    width: "100%",
    padding: "6px 0",
    background: "#f2f2f2",
    color: "#222",
    border: "1px solid #ddd",
    borderRadius: 6,
    fontSize: 11,
    marginTop: 6,
  },
  removeButton: {
    width: "100%",
    padding: "4px 0",
    background: "transparent",
    color: "#c0392b",
    border: "none",
    fontSize: 11,
    marginTop: 4,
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
    marginBottom: 10,
  },
  resultBox: { marginTop: 20, paddingTop: 20, borderTop: "1px solid #eee" },
  photoGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))",
    gap: 10,
    marginTop: 12,
  },
  photoCard: { borderRadius: 8, padding: 8, background: "#fafafa" },
  thumb: { width: "100%", height: 100, objectFit: "cover", borderRadius: 6, cursor: "pointer" },
};

"use client";

/**
 * FilmPhotoEditor (複数写真対応版)
 * -----------------------------------------------------------------------
 * 事前準備 (Next.jsプロジェクト側):
 *   npm install piexifjs leaflet
 *
 * 主な仕様:
 *   - カメラ / レンズ / フィルム / ISO / (詳細設定: 露出補正・F値・
 *     シャッタースピード・焦点距離) は全写真共通の設定として一括適用
 *   - 撮影日時は写真ごとに個別入力
 *   - 位置情報は「地図タップ / ピンのドラッグ」で即時反映、
 *     「住所検索」は結果をプレビュー表示してから「適用」ボタンで確定
 *   - 日付と位置情報の両方が揃うと、自動的に次の写真にフォーカスが移り
 *     枠がアニメーションで強調される
 *   - プリセット(カメラ・レンズ・フィルムの手動入力値)はブラウザの
 *     localStorageに保存され、次回アクセス時も選択肢として残る
 *
 * 重要な実装メモ:
 *   地図初期化のuseEffectはマウント時に1回だけ実行されるため、
 *   地図を置く<div>は常にDOM上に存在させておく必要がある
 *   (条件付きレンダリングの中に入れると、divが無い状態で
 *   初期化が走って失敗し、以後二度と初期化されない)。
 * -----------------------------------------------------------------------
 */

import { useState, useRef, useEffect, useCallback } from "react";
import "leaflet/dist/leaflet.css";

// ---- デフォルトプリセット ---------------------------------------------

const DEFAULT_CAMERA_PRESETS = ["Nikon FM2", "Canon AE-1", "OLYMPUS OM-1", "PENTAX K1000", "Contax T2"];
const DEFAULT_LENS_PRESETS = ["50mm F1.4", "35mm F2", "28mm F2.8", "85mm F1.8"];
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
  return [[deg, 1], [min, 1], [sec, 100]];
}

function toExifDateTime(dateStr, timeStr) {
  if (!dateStr) return null;
  const datePart = dateStr.replace(/-/g, ":");
  const timePart = timeStr ? `${timeStr}:00` : "00:00:00";
  return `${datePart} ${timePart}`;
}

function parseDecimalToRational(str, precision = 100) {
  if (str === null || str === undefined || String(str).trim() === "") return null;
  const num = parseFloat(str);
  if (isNaN(num)) return null;
  return [Math.round(num * precision), precision];
}

function parseSignedDecimalToRational(str, precision = 100) {
  if (str === null || str === undefined || String(str).trim() === "") return null;
  const num = parseFloat(str);
  if (isNaN(num)) return null;
  return [Math.round(num * precision), precision];
}

function parseShutterSpeedToRational(str) {
  if (!str || !str.trim()) return null;
  const trimmed = str.trim();
  if (trimmed.includes("/")) {
    const [n, d] = trimmed.split("/").map((v) => parseFloat(v));
    if (isNaN(n) || isNaN(d) || d === 0) return null;
    return [Math.round(n), Math.round(d)];
  }
  const num = parseFloat(trimmed);
  if (isNaN(num)) return null;
  return [Math.round(num * 1000), 1000];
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
    return { cameras: parsed.cameras || [], lenses: parsed.lenses || [], films: parsed.films || [] };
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

// ---- 共通プリセット選択コンポーネント ----
function PresetField({ label, options, value, onChange, customValue, onCustomChange, onRegister }) {
  const isCustom = value === CUSTOM_OPTION;
  return (
    <div style={styles.presetField}>
      <label style={styles.smallLabel}>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={styles.select}>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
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
          <button type="button" onClick={() => onRegister(customValue)} disabled={!customValue.trim()} style={styles.smallButton}>
            プリセットに登録
          </button>
        </div>
      )}
    </div>
  );
}

export default function FilmPhotoEditor() {
  const [customPresets, setCustomPresets] = useState({ cameras: [], lenses: [], films: [] });

  const [cameraPreset, setCameraPreset] = useState(DEFAULT_CAMERA_PRESETS[0]);
  const [cameraCustom, setCameraCustom] = useState("");
  const [lensPreset, setLensPreset] = useState(DEFAULT_LENS_PRESETS[0]);
  const [lensCustom, setLensCustom] = useState("");
  const [filmPreset, setFilmPreset] = useState(DEFAULT_FILM_PRESETS[0]);
  const [filmCustom, setFilmCustom] = useState("");
  const [filmIso, setFilmIso] = useState("");

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [exposureComp, setExposureComp] = useState("");
  const [aperture, setAperture] = useState("");
  const [shutterSpeed, setShutterSpeed] = useState("");
  const [focalLength, setFocalLength] = useState("");

  const [photos, setPhotos] = useState([]);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [activePhotoId, setActivePhotoId] = useState(null);
  const [highlightId, setHighlightId] = useState(null);
  const [geoStatus, setGeoStatus] = useState("");
  const [addressInput, setAddressInput] = useState("");
  const [pendingSearch, setPendingSearch] = useState(null);
  const [mapError, setMapError] = useState(null);
  const [mapReady, setMapReady] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [results, setResults] = useState([]);

  const mapRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerRef = useRef(null);
  const previewMarkerRef = useRef(null);
  const leafletRef = useRef(null);
  const activePhotoIdRef = useRef(null);
  const advancedIdsRef = useRef(new Set());

  useEffect(() => {
    activePhotoIdRef.current = activePhotoId;
  }, [activePhotoId]);

  useEffect(() => {
    setCustomPresets(loadCustomPresets());
  }, []);

  const registerPreset = (type, value) => {
    if (!value || !value.trim()) return;
    setCustomPresets((prev) => {
      if (prev[type].includes(value)) return prev;
      const updated = { ...prev, [type]: [...prev[type], value] };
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

  // ---- Leaflet地図の初期化 ----
  // mapRefの<div>は常にDOM上に存在させているので、マウント時に確実に初期化される。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const leafletMod = await import("leaflet");
        const L = leafletMod.default || leafletMod;
        if (cancelled || !mapRef.current || mapInstanceRef.current) return;
        leafletRef.current = L;

        delete L.Icon.Default.prototype._getIconUrl;
        L.Icon.Default.mergeOptions({
          iconRetinaUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png",
          iconUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png",
          shadowUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png",
        });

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
          clearPreviewMarker();
          setPendingSearch(null);
          applyLocationToActive(e.latlng.lat, e.latlng.lng, id);
          reverseGeocode(e.latlng.lat, e.latlng.lng, id);
        });

        mapInstanceRef.current = map;
        setMapReady(true);
        setTimeout(() => map.invalidateSize(), 200);
      } catch (e) {
        console.error("Leaflet init error:", e);
        setMapError("地図の読み込みに失敗しました。ページを再読み込みしてください。");
      }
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
        applyLocationToActive(lat, lng, id);
        reverseGeocode(lat, lng, id);
      });
    }
    map.setView([latVal, lngVal], map.getZoom() < 14 ? 15 : map.getZoom());
  }, []);

  const clearMarker = useCallback(() => {
    if (markerRef.current && mapInstanceRef.current) {
      mapInstanceRef.current.removeLayer(markerRef.current);
      markerRef.current = null;
    }
  }, []);

  const placePreviewMarker = useCallback((latVal, lngVal) => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map) return;
    if (previewMarkerRef.current) {
      previewMarkerRef.current.setLatLng([latVal, lngVal]);
    } else {
      previewMarkerRef.current = L.circleMarker([latVal, lngVal], {
        radius: 10,
        color: "#333",
        weight: 2,
        fillColor: "#999",
        fillOpacity: 0.4,
        dashArray: "4,3",
      }).addTo(map);
    }
    map.setView([latVal, lngVal], map.getZoom() < 14 ? 14 : map.getZoom());
  }, []);

  const clearPreviewMarker = useCallback(() => {
    if (previewMarkerRef.current && mapInstanceRef.current) {
      mapInstanceRef.current.removeLayer(previewMarkerRef.current);
      previewMarkerRef.current = null;
    }
  }, []);

  const checkAutoAdvance = (photoId, updatedFields) => {
    setPhotos((prev) => {
      const updated = prev.map((p) => (p.id === photoId ? { ...p, ...updatedFields } : p));
      const target = updated.find((x) => x.id === photoId);
      if (target && target.date && target.lat != null && !advancedIdsRef.current.has(photoId)) {
        const idx = updated.findIndex((x) => x.id === photoId);
        const next = updated[idx + 1];
        if (next) {
          advancedIdsRef.current.add(photoId);
          setTimeout(() => {
            setActivePhotoId(next.id);
            setAddressInput(next.address || "");
            setPendingSearch(null);
            clearPreviewMarker();
            setHighlightId(next.id);
            setTimeout(() => setHighlightId(null), 700);
            if (next.lat != null) {
              placeMarker(next.lat, next.lng);
            } else {
              clearMarker();
            }
          }, 250);
        }
      }
      return updated;
    });
  };

  const applyLocationToActive = (latVal, lngVal, idOverride) => {
    const id = idOverride || activePhotoId;
    if (!id) return;
    checkAutoAdvance(id, { lat: latVal, lng: lngVal });
    placeMarker(latVal, lngVal);
  };

  const handleAddressSearch = async () => {
    const id = activePhotoId;
    if (!addressInput.trim() || !id) return;
    setGeoStatus("検索中...");
    setPendingSearch(null);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(addressInput)}`,
        { headers: { Accept: "application/json" } }
      );
      const data = await res.json();
      if (data && data[0]) {
        const latVal = parseFloat(data[0].lat);
        const lngVal = parseFloat(data[0].lon);
        setPendingSearch({ lat: latVal, lng: lngVal, displayName: data[0].display_name || addressInput });
        placePreviewMarker(latVal, lngVal);
        setGeoStatus("検索結果をプレビュー表示中。問題なければ「この位置を適用」を押してください。");
      } else {
        setGeoStatus("見つかりませんでした");
      }
    } catch (e) {
      setGeoStatus("検索エラー");
    }
  };

  const applyPendingSearch = () => {
    if (!pendingSearch || !activePhotoId) return;
    const id = activePhotoId;
    applyLocationToActive(pendingSearch.lat, pendingSearch.lng, id);
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, address: pendingSearch.displayName } : p)));
    setAddressInput(pendingSearch.displayName);
    clearPreviewMarker();
    setPendingSearch(null);
    setGeoStatus("");
  };

  const discardPendingSearch = () => {
    clearPreviewMarker();
    setPendingSearch(null);
    setGeoStatus("");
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
        setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, address: data.display_name } : p)));
      }
    } catch (e) {
      // 無視
    }
  };

  const copyActiveLocationToAll = () => {
    const active = photos.find((p) => p.id === activePhotoId);
    if (!active || active.lat == null) return;
    setPhotos((prev) => prev.map((p) => ({ ...p, lat: active.lat, lng: active.lng, address: active.address })));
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

  const updateDateField = (id, field, value) => {
    checkAutoAdvance(id, { [field]: value });
  };

  const removePhoto = (id, e) => {
    e.stopPropagation();
    setPhotos((prev) => prev.filter((p) => p.id !== id));
    if (activePhotoId === id) {
      setActivePhotoId(null);
      clearMarker();
    }
  };

  const selectActivePhoto = (id) => {
    setActivePhotoId(id);
    const p = photos.find((ph) => ph.id === id);
    setAddressInput(p?.address || "");
    setPendingSearch(null);
    clearPreviewMarker();
    if (p?.lat != null) {
      placeMarker(p.lat, p.lng);
    } else {
      clearMarker();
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

      const isoNum = filmIso ? parseInt(filmIso, 10) : null;
      const exposureRational = parseSignedDecimalToRational(exposureComp, 100);
      const apertureRational = parseDecimalToRational(aperture, 10);
      const shutterRational = parseShutterSpeedToRational(shutterSpeed);
      const focalRational = parseDecimalToRational(focalLength, 10);

      for (const photo of photos) {
        const zeroth = {};
        const exif = {};
        const gps = {};

        if (effectiveCamera) zeroth[piexif.ImageIFD.Model] = effectiveCamera;
        if (effectiveLens) exif[piexif.ExifIFD.LensModel] = effectiveLens;

        const exifDateTime = toExifDateTime(photo.date, photo.time);
        if (exifDateTime) {
          exif[piexif.ExifIFD.DateTimeOriginal] = exifDateTime;
          exif[piexif.ExifIFD.DateTimeDigitized] = exifDateTime;
          zeroth[piexif.ImageIFD.DateTime] = exifDateTime;
        }

        if (isoNum && !isNaN(isoNum)) {
          exif[piexif.ExifIFD.ISOSpeedRatings] = isoNum;
        }
        if (exposureRational) exif[piexif.ExifIFD.ExposureBiasValue] = exposureRational;
        if (apertureRational) exif[piexif.ExifIFD.FNumber] = apertureRational;
        if (shutterRational) exif[piexif.ExifIFD.ExposureTime] = shutterRational;
        if (focalRational) exif[piexif.ExifIFD.FocalLength] = focalRational;

        if (effectiveFilm) {
          zeroth[piexif.ImageIFD.ImageDescription] = `Film: ${effectiveFilm}`;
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
        outputs.forEach((o) => bridge.postMessage({ base64: o.dataUrl.split(",")[1], fileName: o.name }));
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
        `<img src="${result.dataUrl}" style="max-width:100%" /><p style="font-family:sans-serif;color:#555">この画像を長押しして「写真に追加」を選んでください</p>`
      );
    }
  };

  return (
    <div style={styles.page}>
      <style>{`
        @keyframes photoHighlight {
          0% { box-shadow: 0 0 0 0 rgba(34,34,34,0.4); }
          50% { box-shadow: 0 0 0 8px rgba(34,34,34,0.15); }
          100% { box-shadow: 0 0 0 0 rgba(34,34,34,0); }
        }
      `}</style>

      <h1 style={styles.title}>フィルム写真メタデータ編集</h1>

      <section style={styles.section}>
        <h2 style={styles.h2}>共通設定(全写真に適用)</h2>
        <PresetField label="カメラ" options={cameraOptions} value={cameraPreset} onChange={setCameraPreset}
          customValue={cameraCustom} onCustomChange={setCameraCustom} onRegister={(v) => registerPreset("cameras", v)} />
        <PresetField label="レンズ" options={lensOptions} value={lensPreset} onChange={setLensPreset}
          customValue={lensCustom} onCustomChange={setLensCustom} onRegister={(v) => registerPreset("lenses", v)} />
        <PresetField label="フィルム" options={filmOptions} value={filmPreset} onChange={setFilmPreset}
          customValue={filmCustom} onCustomChange={setFilmCustom} onRegister={(v) => registerPreset("films", v)} />
        <div style={styles.presetField}>
          <label style={styles.smallLabel}>ISO</label>
          <input type="text" placeholder="例: 400" value={filmIso} onChange={(e) => setFilmIso(e.target.value)} style={styles.input} />
        </div>

        <button type="button" onClick={() => setShowAdvanced((v) => !v)} style={styles.smallButtonFull}>
          {showAdvanced ? "詳細設定を隠す" : "詳細設定を表示(露出・F値・シャッタースピード・焦点距離)"}
        </button>

        {showAdvanced && (
          <div style={styles.advancedBox}>
            <div style={styles.presetField}>
              <label style={styles.smallLabel}>露出補正 (EV)</label>
              <input type="text" placeholder="例: +1 / -0.5" value={exposureComp} onChange={(e) => setExposureComp(e.target.value)} style={styles.input} />
            </div>
            <div style={styles.presetField}>
              <label style={styles.smallLabel}>F値</label>
              <input type="text" placeholder="例: 2.8" value={aperture} onChange={(e) => setAperture(e.target.value)} style={styles.input} />
            </div>
            <div style={styles.presetField}>
              <label style={styles.smallLabel}>シャッタースピード</label>
              <input type="text" placeholder="例: 1/125 または 2" value={shutterSpeed} onChange={(e) => setShutterSpeed(e.target.value)} style={styles.input} />
            </div>
            <div style={styles.presetField}>
              <label style={styles.smallLabel}>焦点距離 (mm)</label>
              <input type="text" placeholder="例: 50" value={focalLength} onChange={(e) => setFocalLength(e.target.value)} style={styles.input} />
            </div>
          </div>
        )}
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
              onClick={() => selectActivePhoto(p.id)}
              style={{
                ...styles.photoCard,
                outline: p.id === activePhotoId ? "2px solid #222" : "1px solid #ddd",
                animation: p.id === highlightId ? "photoHighlight 0.7s ease-out" : "none",
              }}
            >
              <div style={styles.thumbWrap}>
                <img src={p.previewUrl} alt="thumb" style={styles.thumb} />
                <button type="button" onClick={(e) => removePhoto(p.id, e)} style={styles.deleteBadge} aria-label="削除">
                  ×
                </button>
              </div>
              <div style={styles.row} onClick={(e) => e.stopPropagation()}>
                <input type="date" value={p.date} onChange={(e) => updateDateField(p.id, "date", e.target.value)} style={styles.inputSmall} />
                <input type="time" value={p.time} onChange={(e) => updateDateField(p.id, "time", e.target.value)} style={styles.inputSmall} />
              </div>
              {p.lat != null ? (
                <p style={styles.hintTiny}>緯度経度: {p.lat.toFixed(4)}, {p.lng.toFixed(4)}</p>
              ) : (
                <p style={styles.hintTiny}>位置情報未設定</p>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 位置情報セクションは常に表示(mapRefのdivを常にマウントしておくため) */}
      <section style={styles.section}>
        <h2 style={styles.h2}>
          位置情報{photos.length > 0 ? `(選択中: ${photos.findIndex((p) => p.id === activePhotoId) + 1 || "-"} 枚目)` : ""}
        </h2>
        {photos.length === 0 && <p style={styles.hint}>写真を読み込むと、ここで位置情報を設定できます。</p>}

        <div style={styles.row}>
          <input
            type="text"
            placeholder="住所・地名を入力"
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            disabled={!activePhotoId}
            style={{ ...styles.input, flex: 1 }}
          />
          <button onClick={handleAddressSearch} disabled={!activePhotoId} style={styles.smallButton}>
            検索
          </button>
        </div>

        {geoStatus && <p style={styles.hint}>{geoStatus}</p>}

        {pendingSearch && (
          <div style={styles.pendingBox}>
            <p style={styles.hintStrong}>候補: {pendingSearch.displayName}</p>
            <div style={styles.row}>
              <button onClick={applyPendingSearch} style={styles.smallButton}>この位置を適用</button>
              <button onClick={discardPendingSearch} style={styles.smallButtonGhost}>取り消し</button>
            </div>
          </div>
        )}

        <p style={styles.hint}>地図をタップしてピンを設置、またはピンをドラッグして調整できます。</p>
        {mapError && <p style={styles.error}>{mapError}</p>}
        {!mapReady && !mapError && <p style={styles.hint}>地図を読み込み中...</p>}
        <div ref={mapRef} style={styles.map} />
        <button type="button" onClick={copyActiveLocationToAll} disabled={!activePhotoId} style={styles.smallButtonFull}>
          この位置情報を全ての写真に適用
        </button>
      </section>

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
                <button onClick={() => handleShareOne(r)} style={styles.smallButtonFull}>この写真を保存</button>
              </div>
            ))}
          </div>
          <p style={styles.hint}>共有シートが開かない場合は、画像を長押しして「写真に追加」を選んでください。</p>
        </div>
      )}
    </div>
  );
}

// ---- スタイル(以前のシンプルな黒白フラットデザイン) ----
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
  advancedBox: { marginTop: 14, paddingTop: 14, borderTop: "1px dashed #ddd" },
  map: { height: 260, borderRadius: 8, overflow: "hidden", marginTop: 8, marginBottom: 10, border: "1px solid #ddd" },
  hint: { fontSize: 12, color: "#888", marginTop: 4 },
  hintStrong: { fontSize: 12, color: "#222", fontWeight: 600, marginBottom: 6 },
  hintTiny: { fontSize: 10, color: "#999", margin: "4px 0" },
  error: { color: "#c0392b", fontSize: 13, marginBottom: 12 },
  smallButton: { padding: "0 16px", background: "#222", color: "#fff", border: "none", borderRadius: 8, fontSize: 14 },
  smallButtonGhost: { padding: "0 16px", background: "#fff", color: "#222", border: "1px solid #ddd", borderRadius: 8, fontSize: 14 },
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
  pendingBox: { background: "#f7f7f7", border: "1px solid #ddd", borderRadius: 8, padding: 10, marginBottom: 10 },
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
  photoGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 10, marginTop: 12 },
  photoCard: { borderRadius: 8, padding: 8, background: "#fafafa", cursor: "pointer" },
  thumbWrap: { position: "relative" },
  thumb: { width: "100%", height: 100, objectFit: "cover", borderRadius: 6, display: "block" },
  deleteBadge: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: "50%",
    background: "rgba(0,0,0,0.55)",
    color: "#fff",
    border: "none",
    fontSize: 14,
    lineHeight: "22px",
    padding: 0,
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
};

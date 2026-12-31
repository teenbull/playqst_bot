/**
 * Единый резолвер медиа-ресурсов и шрифтов Mini App (zero-deps).
 * Приоритет:
 *   1) inline SVG ("svg:<svg ...>") -> XSS-safe Blob URL (image/svg+xml)
 *   2) память загруженного .qsz (sess.extractQszAsset) -> кэшированный Blob URL
 *   3) внешний HTTP fallback: ./api/asset/:id/<rel> (VPS) или ../games/<dir>/<rel> (XAMPP)
 *
 * Жизненный цикл Blob URL привязан к текущей игровой сессии (revokeAll при смене игры),
 * чтобы фоновая музыка из .qsz не обрывалась на cls.
 */

export const ASSET_MIME_MAP = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".xml": "application/xml; charset=utf-8",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
});

export function normalizeAssetPath(raw) {
  const s = String(raw || "").trim().replace(/\\/g, "/");
  if (!s || s.includes("\0") || /[\x00-\x1f\x7f]/.test(s)) return "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return "";
  const parts = [];
  for (const seg of s.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return "";
    parts.push(seg);
  }
  return parts.join("/");
}

export function mimeForAsset(relPath) {
  const s = String(relPath || "").toLowerCase();
  const dot = s.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  return ASSET_MIME_MAP[s.slice(dot)] || "application/octet-stream";
}

export function createAssetResolver({
  getGame,
  getSession,
  getQuestBytes,
  isApiMode,
  createObjectURL = (blob) => URL.createObjectURL(blob),
  revokeObjectURL = (url) => URL.revokeObjectURL(url),
} = {}) {
  const blobCache = new Map();

  function cacheBlob(key, blob) {
    if (blobCache.has(key)) return blobCache.get(key);
    const url = createObjectURL(blob);
    blobCache.set(key, url);
    return url;
  }

  function resolveUrl(rawRel) {
    const raw = String(rawRel || "").trim();
    if (!raw) return "";

    /* 1. Inline SVG — строго через Blob URL для <img src="blob:..."> (без innerHTML) */
    if (/^svg:/i.test(raw)) {
      const svgBody = raw.slice(4).trim();
      if (!svgBody) return "";
      const key = `svg:${svgBody}`;
      if (blobCache.has(key)) return blobCache.get(key);
      return cacheBlob(key, new Blob([svgBody], { type: "image/svg+xml;charset=utf-8" }));
    }

    const norm = normalizeAssetPath(raw);
    if (!norm) return "";
    const key = `file:${norm.toLowerCase()}`;
    if (blobCache.has(key)) return blobCache.get(key);

    /* 2. Извлечение из уже загруженного .qsz в памяти */
    const sess = getSession?.();
    const bytes = getQuestBytes?.();
    if (sess && typeof sess.extractQszAsset === "function" && bytes && bytes.length > 0) {
      try {
        const data = sess.extractQszAsset(bytes, norm);
        if (data && data.length > 0) {
          return cacheBlob(key, new Blob([data], { type: mimeForAsset(norm) }));
        }
      } catch {
        /* fallback to HTTP */
      }
    }

    /* 3. Внешний HTTP fallback (VPS /api/asset/:id/... с Range 206 или локальный XAMPP) */
    const game = getGame?.();
    if (!game) return "";
    const encoded = norm.split("/").map(encodeURIComponent).join("/");
    if (isApiMode?.()) {
      if (game.isUserUpload || !game.id) return "";
      return `./api/asset/${encodeURIComponent(game.id)}/${encoded}`;
    }
    if (game.isLocal || !game.file) return "";
    const fileStr = String(game.file || "").replace(/\\/g, "/");
    const slash = fileStr.lastIndexOf("/");
    const dir = slash >= 0 ? fileStr.slice(0, slash) : "";
    return dir ? `../games/${dir}/${encoded}` : `../games/${encoded}`;
  }

  function resolveAudioUrl(rawRel) {
    const norm = normalizeAssetPath(rawRel);
    if (!norm) return "";
    if (!/\.midi?$/i.test(norm)) {
      return resolveUrl(norm);
    }

    const stem = norm.replace(/\.midi?$/i, "");
    const sess = getSession?.();
    const bytes = getQuestBytes?.();
    if (sess && typeof sess.extractQszAsset === "function" && bytes && bytes.length > 0) {
      for (const altExt of [".mp3", ".ogg", ".wav"]) {
        const cand = stem + altExt;
        const key = `file:${cand.toLowerCase()}`;
        if (blobCache.has(key)) return blobCache.get(key);
        try {
          const data = sess.extractQszAsset(bytes, cand);
          if (data && data.length > 0) {
            return cacheBlob(key, new Blob([data], { type: mimeForAsset(cand) }));
          }
        } catch {
          /* try next ext */
        }
      }
    }

    const game = getGame?.();
    if (!game) return "";
    if (isApiMode?.()) {
      if (game.isUserUpload || !game.id) return "";
      const encoded = norm.split("/").map(encodeURIComponent).join("/");
      return `./api/asset/${encodeURIComponent(game.id)}/${encoded}`;
    }
    if (game.isLocal || !game.file) return "";
    const mp3Rel = `${stem}.mp3`;
    const encoded = mp3Rel.split("/").map(encodeURIComponent).join("/");
    const fileStr = String(game.file || "").replace(/\\/g, "/");
    const slash = fileStr.lastIndexOf("/");
    const dir = slash >= 0 ? fileStr.slice(0, slash) : "";
    return dir ? `../games/${dir}/${encoded}` : `../games/${encoded}`;
  }

  function revokeAll() {
    for (const url of blobCache.values()) {
      try {
        revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }
    blobCache.clear();
  }

  function size() {
    return blobCache.size;
  }

  return {
    resolveUrl,
    resolveAudioUrl,
    revokeAll,
    size,
  };
}

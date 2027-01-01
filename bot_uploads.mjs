/**
 * Конфигурация playqst_bot (config.json с hot-reload по mtimeMs)
 * и менеджер пользовательских файлов квестов (SQLite + SHA-256 кэш на диске + tg_file_id).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DEFAULT_CONFIG = Object.freeze({
  uploads: {
    enabled: true,
    maxFileBytes: 20 * 1024 * 1024,
    maxFilesPerUser: 15,
    maxTotalBytesPerUser: 50 * 1024 * 1024,
    maxCacheBytesGlobal: 512 * 1024 * 1024,
    allowedExtensions: [".qst", ".qs1", ".qs2", ".qsz", ".zip", ".rar", ".7z"],
  },
  urlImport: {
    enabled: true,
    maxFileBytes: 20 * 1024 * 1024,
    maxHtmlBytes: 2 * 1024 * 1024,
    maxRedirects: 5,
    timeoutMs: 30000,
    maxPageChoices: 10,
  },
  deepLinks: {
    enabled: true,
    defaultSiteBaseUrl: "https://textgames.top/",
    allowedSites: {
      s: "https://textgames.top/",
    },
    aliases: {},
  },
  archives: {
    maxUnpackedBytes: 50 * 1024 * 1024,
    maxFiles: 500,
    timeoutMs: 15000,
  },
  engine: {
    maxSteps: 100000,
    autoSkipPause: false,
  },
  pause: {
    enabled: true,
    minPauseMs: 1500,
    maxPauseMs: 15000,
    maxAutoPausesPerTurn: 3,
    animateClock: true,
    animIntervalMs: 1500,
  },
  ui: {
    maxMessageChars: 3850,
    maxMessagesPerTurn: 3,
    editMode: "off",
    minActionIntervalMs: 350,
    sendImagesFromQsz: true,
    maxImagesPerTurn: 3,
    maxPhotoBytes: 10 * 1024 * 1024,
    showTitleMode: "start",
    useEmoji: false,
    endingCard: true,
    endingCardDelayMs: 1000,
  },
  audit: {
    enabled: true,
    flushIntervalMs: 2500,
    flushBatchSize: 50,
    maxOpenDbs: 20,
    saveQuestBlobs: true,
    maxBlobBytes: 2 * 1024 * 1024,
    logUserUploads: true,
    logInputText: true,
    postEndCommentWindowMs: 15 * 60 * 1000,
    admins: [],
  },
  miniApp: {
    enabled: true,
    baseUrl: "https://textgames.top/playqst/",
    menuButtonText: "Играть",
    pageSize: 100,
  },
  texts: {
    btnContinue: "Продолжить: {title}",
    btnNextInCycle: "Далее: {title}",
    btnMyGames: "Мои игры ({count})",
    btnOpenMiniApp: "Веб-плеер",
    openMiniAppPrompt: "Открыть в веб-плеере:",
    btnSettings: "Настройки",
    btnInventory: "Инвентарь",
    btnRestart: "Заново",
    btnGames: "Игры",
    btnBackToCategories: "К разделам",
    btnBackToGame: "Вернуться в игру",
    btnCancel: "Отмена",
    btnDelete: "Удалить",
    btnAnykey: "Продолжить",
    btnPause: "Подождите...",
    btnContinueSave: "Продолжить с сохранения",
    btnStartOver: "Начать заново",
    catPlayedTitle: "Недавние",
    catPlayedDesc: "Игры, в которые вы недавно играли.",
    catPlayedEmpty: "Вы ещё не запускали ни одной игры.",
    gameFinishedMark: "завершена",
    commentSaved: "Заметка записана.",
    adminPrompt: "Напишите сообщение для администратора после команды, например:\n/bug Нашёл ошибку в игре",
    adminSaved: "Сообщение отправлено администратору.",
    settingsTitle: "Настройки",
    settingsDesc: "Нажмите на параметр, чтобы переключить его.",
    optOn: "Вкл",
    optOff: "Выкл",
    optEmoji: "Эмодзи",
    optTitleMode: "Название игры",
    optTitleStart: "При старте",
    optTitleAlways: "Всегда",
    optTitleNever: "Выкл",
    optEditMode: "Обновлять экран",
    optEditCls: "По cls",
    optEditAlways: "По переходу",
    optEditOff: "Выкл",
    optLivePause: "Паузы по таймеру",
    optSendImages: "Картинки",
    optEndingCard: "Сообщение о конце игры",
    emptyScreen: "(пустой экран)",
    inputPrompt: "Введите ответ сообщением в чат{hint}",
    questFinished: "История завершена.",
    endingFeedbackHint: "Если хотите оставить отзыв или заметили ошибку — просто напишите сообщение в чат.",
    textTruncated: "(Текст хода сокращён из-за большого объёма.)",
    chatMessagesTruncated: "(Показана часть текста — полный экран доступен в веб-плеере.)",
    catalogLinksLabel: "Архивы квестов:",
    defaultFooter: "Можно отправить файл квеста (.qst, .qsz, .zip, .rar) или ссылку прямо в чат.",
    categoryEmpty: "В этом разделе пока нет игр.",
    inventoryTitle: "Инвентарь — {title}",
    inventoryTitlePlain: "Инвентарь",
    inventoryEmpty: "Рюкзак пуст.",
    myGamesTitle: "Мои игры ({count}/{max})",
    myGamesEmpty: "У вас пока нет добавленных игр. Отправьте файл квеста (.qst, .qsz, .zip, .rar) или ссылку прямо в чат.",
    myGamesFooter: "Чтобы добавить новую игру или обновить существующую, отправьте файл или ссылку в чат.",
    gameUpdated: "Игра {title} обновлена ({size}).\nПродолжить с текущего сохранения или начать заново?",
    staleButton: "Эта кнопка уже устарела",
    staleLink: "Эта ссылка уже неактивна",
    staleMenuItem: "Этот пункт меню уже устарел",
    actionUnavailable: "Это действие сейчас недоступно",
    menuItemUnavailable: "Этот пункт меню сейчас недоступен",
    pauseFinished: "Пауза уже завершилась",
    invUnavailable: "Действие инвентаря сейчас недоступно",
    rateLimited: "Подождите пару секунд...",
    tooFast: "Не так быстро",
    uploadsDisabled: "Загрузка собственных файлов сейчас отключена.",
    urlImportDisabled: "Загрузка игр по ссылке сейчас отключена.",
    urlPrompt: "Отправьте ссылку на файл квеста или страницу игры (например, с rilarhiv.ru или urq.plut.info).",
    unsupportedFormat: "Формат «{ext}» не поддерживается. Отправьте файл квеста: {allowed}.",
    unsupportedUrlFormat: "Файл по ссылке имеет неподдерживаемый формат «{ext}». Поддерживаются: {allowed}.",
    fileTooLarge: "Файл слишком большой ({size}). Максимальный размер: {max}.",
    fileExceedsLimit: "Файл превышает лимит {max}.",
    fileEmpty: "Файл пуст.",
    emptyUrlResponse: "По этой ссылке пришёл пустой ответ.",
    htmlInsteadOfFile: "По выбранной ссылке открылась веб-страница вместо файла квеста.",
    noLinksOnPage: "На этой странице не найдено ссылок на файлы квестов (.qst, .qsz, .zip, .rar). Пришлите прямую ссылку на файл или сам файл в чат.",
    foundFilesOnHost: "Найдено файлов на {host}: {count}",
    chooseFileToRun: "Выберите файл для запуска:",
    urlChoicesExpired: "Список ссылок устарел — отправьте ссылку ещё раз",
    loadingFile: "Загружаю {name}...",
    deletedQuest: "Удалён: {title}",
    alreadyDeleted: "Файл уже удалён",
    maxFilesReached: "Достигнут лимит ваших игр ({max}). Удалите ненужную в «Моих играх» и попробуйте снова.",
    maxTotalBytesReached: "Превышен общий лимит ваших игр ({max}). Удалите старую игру в «Моих играх».",
    questUnreadable: "Не удалось прочитать квест «{name}»: {error}.",
    uploadError: "Не удалось загрузить файл. Попробуйте ещё раз или откройте меню /start.",
    genericError: "Произошла ошибка. Попробуйте открыть меню игр командой /start.",
    callbackError: "Не удалось выполнить действие. Нажмите /start, чтобы вернуться к списку игр.",
  },
});

let cachedCfg = null;
let cachedCfgSig = "";
let cachedCfgPath = "";

function positiveNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function nonNegNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function loadBotConfig(configPath) {
  if (!configPath || !fs.existsSync(configPath)) {
    return DEFAULT_CONFIG;
  }
  try {
    const st = fs.statSync(configPath);
    const cfgSig = `${st.ino}:${st.size}:${st.mtimeMs}`;
    if (cachedCfg && cachedCfgPath === configPath && cfgSig === cachedCfgSig) {
      return cachedCfg;
    }
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const u = raw?.uploads || {};
    const urlCfg = raw?.urlImport || {};
    const dlCfg = raw?.deepLinks || {};
    const arcCfg = raw?.archives || {};
    const e = raw?.engine || {};
    const p = raw?.pause || {};
    const ui = raw?.ui || {};
    const aud = raw?.audit || {};
    const ma = raw?.miniApp || {};
    const rawTexts = raw?.texts && typeof raw.texts === "object" && !Array.isArray(raw.texts) ? raw.texts : {};
    const showModeRaw = String(ui.showTitleMode || "").trim().toLowerCase();
    const showTitleMode = (showModeRaw === "always" || showModeRaw === "never" || showModeRaw === "start")
      ? showModeRaw
      : DEFAULT_CONFIG.ui.showTitleMode;
    const editModeRaw = String(ui.editMode || "").trim().toLowerCase();
    const editMode = (editModeRaw === "cls" || editModeRaw === "always" || editModeRaw === "off")
      ? editModeRaw
      : (ui.editOnCls !== undefined ? (ui.editOnCls ? "cls" : "off") : DEFAULT_CONFIG.ui.editMode);
    const mergedTexts = { ...DEFAULT_CONFIG.texts };
    for (const [k, v] of Object.entries(rawTexts)) {
      if (typeof v === "string") mergedTexts[k] = v;
    }
    const exts = Array.isArray(u.allowedExtensions) && u.allowedExtensions.length > 0
      ? u.allowedExtensions.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean)
      : DEFAULT_CONFIG.uploads.allowedExtensions;

    cachedCfg = {
      uploads: {
        enabled: u.enabled !== undefined ? Boolean(u.enabled) : DEFAULT_CONFIG.uploads.enabled,
        maxFileBytes: positiveNum(u.maxFileBytes, DEFAULT_CONFIG.uploads.maxFileBytes),
        maxFilesPerUser: positiveNum(u.maxFilesPerUser, DEFAULT_CONFIG.uploads.maxFilesPerUser),
        maxTotalBytesPerUser: nonNegNum(u.maxTotalBytesPerUser, DEFAULT_CONFIG.uploads.maxTotalBytesPerUser),
        maxCacheBytesGlobal: nonNegNum(u.maxCacheBytesGlobal, DEFAULT_CONFIG.uploads.maxCacheBytesGlobal),
        allowedExtensions: exts,
      },
      urlImport: {
        enabled: urlCfg.enabled !== undefined ? Boolean(urlCfg.enabled) : DEFAULT_CONFIG.urlImport.enabled,
        maxFileBytes: positiveNum(urlCfg.maxFileBytes, DEFAULT_CONFIG.urlImport.maxFileBytes),
        maxHtmlBytes: positiveNum(urlCfg.maxHtmlBytes, DEFAULT_CONFIG.urlImport.maxHtmlBytes),
        maxRedirects: nonNegNum(urlCfg.maxRedirects, DEFAULT_CONFIG.urlImport.maxRedirects),
        timeoutMs: positiveNum(urlCfg.timeoutMs, DEFAULT_CONFIG.urlImport.timeoutMs),
        maxPageChoices: positiveNum(urlCfg.maxPageChoices, DEFAULT_CONFIG.urlImport.maxPageChoices),
      },
      deepLinks: {
        enabled: dlCfg.enabled !== undefined ? Boolean(dlCfg.enabled) : DEFAULT_CONFIG.deepLinks.enabled,
        defaultSiteBaseUrl:
          typeof dlCfg.defaultSiteBaseUrl === "string" && dlCfg.defaultSiteBaseUrl.trim()
            ? dlCfg.defaultSiteBaseUrl.trim()
            : DEFAULT_CONFIG.deepLinks.defaultSiteBaseUrl,
        allowedSites:
          dlCfg.allowedSites && typeof dlCfg.allowedSites === "object" && !Array.isArray(dlCfg.allowedSites)
            ? Object.fromEntries(
                Object.entries(dlCfg.allowedSites)
                  .filter(([k, v]) => typeof k === "string" && k.trim() && typeof v === "string" && v.trim())
                  .map(([k, v]) => [k.trim(), v.trim()])
              )
            : { ...DEFAULT_CONFIG.deepLinks.allowedSites },
        aliases:
          dlCfg.aliases && typeof dlCfg.aliases === "object" && !Array.isArray(dlCfg.aliases)
            ? Object.fromEntries(
                Object.entries(dlCfg.aliases)
                  .filter(([k, v]) => typeof k === "string" && k.trim() && typeof v === "string" && v.trim())
                  .map(([k, v]) => [k.trim(), v.trim()])
              )
            : {},
      },
      archives: {
        maxUnpackedBytes: positiveNum(arcCfg.maxUnpackedBytes, DEFAULT_CONFIG.archives.maxUnpackedBytes),
        maxFiles: positiveNum(arcCfg.maxFiles, DEFAULT_CONFIG.archives.maxFiles),
        timeoutMs: positiveNum(arcCfg.timeoutMs, DEFAULT_CONFIG.archives.timeoutMs),
      },
      engine: {
        maxSteps: positiveNum(e.maxSteps, DEFAULT_CONFIG.engine.maxSteps),
        autoSkipPause: e.autoSkipPause !== undefined ? Boolean(e.autoSkipPause) : DEFAULT_CONFIG.engine.autoSkipPause,
      },
      pause: {
        enabled: p.enabled !== undefined ? Boolean(p.enabled) : DEFAULT_CONFIG.pause.enabled,
        minPauseMs: nonNegNum(p.minPauseMs, DEFAULT_CONFIG.pause.minPauseMs),
        maxPauseMs: positiveNum(p.maxPauseMs, DEFAULT_CONFIG.pause.maxPauseMs),
        maxAutoPausesPerTurn: nonNegNum(p.maxAutoPausesPerTurn, DEFAULT_CONFIG.pause.maxAutoPausesPerTurn),
        animateClock: p.animateClock !== undefined ? Boolean(p.animateClock) : DEFAULT_CONFIG.pause.animateClock,
        animIntervalMs: Math.max(1000, positiveNum(p.animIntervalMs, DEFAULT_CONFIG.pause.animIntervalMs)),
      },
      ui: {
        maxMessageChars: positiveNum(ui.maxMessageChars, DEFAULT_CONFIG.ui.maxMessageChars),
        maxMessagesPerTurn: nonNegNum(ui.maxMessagesPerTurn, DEFAULT_CONFIG.ui.maxMessagesPerTurn),
        editMode,
        minActionIntervalMs: nonNegNum(ui.minActionIntervalMs, DEFAULT_CONFIG.ui.minActionIntervalMs),
        sendImagesFromQsz: ui.sendImagesFromQsz !== undefined ? Boolean(ui.sendImagesFromQsz) : DEFAULT_CONFIG.ui.sendImagesFromQsz,
        maxImagesPerTurn: nonNegNum(ui.maxImagesPerTurn, DEFAULT_CONFIG.ui.maxImagesPerTurn),
        maxPhotoBytes: positiveNum(ui.maxPhotoBytes, DEFAULT_CONFIG.ui.maxPhotoBytes),
        showTitleMode,
        useEmoji: ui.useEmoji !== undefined ? Boolean(ui.useEmoji) : DEFAULT_CONFIG.ui.useEmoji,
        endingCard: ui.endingCard !== undefined ? Boolean(ui.endingCard) : DEFAULT_CONFIG.ui.endingCard,
        endingCardDelayMs: nonNegNum(ui.endingCardDelayMs, DEFAULT_CONFIG.ui.endingCardDelayMs),
      },
      audit: {
        enabled: aud.enabled !== undefined ? Boolean(aud.enabled) : DEFAULT_CONFIG.audit.enabled,
        flushIntervalMs: positiveNum(aud.flushIntervalMs, DEFAULT_CONFIG.audit.flushIntervalMs),
        flushBatchSize: positiveNum(aud.flushBatchSize, DEFAULT_CONFIG.audit.flushBatchSize),
        maxOpenDbs: positiveNum(aud.maxOpenDbs, DEFAULT_CONFIG.audit.maxOpenDbs),
        saveQuestBlobs: aud.saveQuestBlobs !== undefined ? Boolean(aud.saveQuestBlobs) : DEFAULT_CONFIG.audit.saveQuestBlobs,
        maxBlobBytes: nonNegNum(aud.maxBlobBytes, DEFAULT_CONFIG.audit.maxBlobBytes),
        logUserUploads: aud.logUserUploads !== undefined ? Boolean(aud.logUserUploads) : DEFAULT_CONFIG.audit.logUserUploads,
        logInputText: aud.logInputText !== undefined ? Boolean(aud.logInputText) : DEFAULT_CONFIG.audit.logInputText,
        postEndCommentWindowMs: nonNegNum(aud.postEndCommentWindowMs, DEFAULT_CONFIG.audit.postEndCommentWindowMs),
        admins: Array.isArray(aud.admins) ? aud.admins : [],
      },
      miniApp: {
        enabled: ma.enabled !== undefined ? Boolean(ma.enabled) : DEFAULT_CONFIG.miniApp.enabled,
        baseUrl: typeof ma.baseUrl === "string" && /^https:\/\//i.test(ma.baseUrl.trim())
          ? ma.baseUrl.trim()
          : DEFAULT_CONFIG.miniApp.baseUrl,
        menuButtonText: typeof ma.menuButtonText === "string" && ma.menuButtonText.trim()
          ? ma.menuButtonText.trim().slice(0, 32)
          : DEFAULT_CONFIG.miniApp.menuButtonText,
        pageSize: positiveNum(ma.pageSize, DEFAULT_CONFIG.miniApp.pageSize),
      },
      texts: mergedTexts,
    };
    cachedCfgPath = configPath;
    cachedCfgSig = cfgSig;
    return cachedCfg;
  } catch (err) {
    console.error("[playqst-bot] config.json load error, using defaults:", err?.message || err);
    return cachedCfg || DEFAULT_CONFIG;
  }
}

export function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / (1024 * 1024)).toFixed(1)} МБ`;
}

export function toVirtualQuestName(origName, ext) {
  const base = path.basename(String(origName || "quest.qst"));
  const lowExt = String(ext || path.extname(base)).toLowerCase();
  if (lowExt === ".zip") {
    return base.slice(0, -4) + ".qsz";
  }
  return base;
}

export function isArchiveExt(ext) {
  const low = String(ext || "").toLowerCase();
  return low === ".qsz" || low === ".zip";
}

function rowToGame(row) {
  if (!row) return null;
  const metaTitle = String(row.title || "").trim();
  return {
    id: row.quest_id,
    title: metaTitle,
    displayName: metaTitle || row.orig_name,
    origName: row.orig_name,
    file: toVirtualQuestName(row.orig_name, row.ext),
    sha256: row.sha256,
    ext: row.ext,
    sizeBytes: row.size_bytes,
    tgFileId: row.tg_file_id || "",
    sourceUrl: row.source_url || "",
    createdAt: row.created_at,
    lastPlayedAt: row.last_played_at,
    isUserUpload: true,
  };
}

export function createUploadManager(db, uploadsDir) {
  fs.mkdirSync(uploadsDir, { recursive: true });

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_quests (
      chat_id INTEGER NOT NULL,
      quest_id TEXT NOT NULL,
      orig_name TEXT NOT NULL,
      title TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      ext TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      tg_file_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_played_at INTEGER NOT NULL,
      PRIMARY KEY (chat_id, quest_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_quests_sha ON user_quests(sha256);
    CREATE INDEX IF NOT EXISTS idx_user_quests_chat ON user_quests(chat_id, last_played_at DESC);
  `);

  const stList = db.prepare(
    "SELECT * FROM user_quests WHERE chat_id = ? ORDER BY last_played_at DESC, created_at DESC"
  );
  const stGet = db.prepare(
    "SELECT * FROM user_quests WHERE chat_id = ? AND quest_id = ?"
  );
  try {
    db.exec("ALTER TABLE user_quests ADD COLUMN source_url TEXT NOT NULL DEFAULT ''");
  } catch {
    /* column already exists */
  }

  const stInsert = db.prepare(
    "INSERT INTO user_quests (chat_id, quest_id, orig_name, title, sha256, ext, size_bytes, tg_file_id, source_url, created_at, last_played_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const stUpdate = db.prepare(
    "UPDATE user_quests SET orig_name = ?, title = ?, sha256 = ?, ext = ?, size_bytes = ?, tg_file_id = ?, source_url = ?, last_played_at = ? " +
    "WHERE chat_id = ? AND quest_id = ?"
  );
  const stTouch = db.prepare(
    "UPDATE user_quests SET last_played_at = ? WHERE chat_id = ? AND quest_id = ?"
  );
  const stDelete = db.prepare(
    "DELETE FROM user_quests WHERE chat_id = ? AND quest_id = ?"
  );
  const stCountSha = db.prepare(
    "SELECT COUNT(*) AS cnt FROM user_quests WHERE sha256 = ?"
  );

  // Лёгкий RAM-кэш на 8 последних файлов (ключ = sha256)
  const memCache = new Map();
  const MAX_MEM_ITEMS = 8;

  function memGet(sha) {
    if (!memCache.has(sha)) return null;
    const val = memCache.get(sha);
    memCache.delete(sha);
    memCache.set(sha, val);
    return val;
  }

  function memPut(sha, bytes) {
    if (memCache.has(sha)) memCache.delete(sha);
    memCache.set(sha, bytes);
    while (memCache.size > MAX_MEM_ITEMS) {
      const oldest = memCache.keys().next().value;
      memCache.delete(oldest);
    }
  }

  function diskPathFor(sha256, ext) {
    const safeExt = /^[a-z0-9.]+$/i.test(ext || "") ? ext.toLowerCase() : ".bin";
    return path.join(uploadsDir, `${sha256}${safeExt}`);
  }

  function writeToDisk(sha256, ext, bytes) {
    const dst = diskPathFor(sha256, ext);
    if (fs.existsSync(dst)) {
      try {
        const now = new Date();
        fs.utimesSync(dst, now, now);
      } catch {
        /* ignore */
      }
      return dst;
    }
    const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, dst);
    return dst;
  }

  function gcOrphanSha(sha256, ext) {
    if (!sha256) return;
    const row = stCountSha.get(sha256);
    if ((row?.cnt || 0) > 0) return;
    memCache.delete(sha256);
    const dst = diskPathFor(sha256, ext);
    try {
      if (fs.existsSync(dst)) fs.unlinkSync(dst);
    } catch {
      /* ignore */
    }
  }

  function pruneDiskCache(cfg, protectSha = "") {
    const limit = cfg?.uploads?.maxCacheBytesGlobal || 0;
    if (limit <= 0) return;
    let entries;
    try {
      entries = fs.readdirSync(uploadsDir)
        .filter((fn) => !fn.endsWith(".tmp"))
        .map((fn) => {
          const full = path.join(uploadsDir, fn);
          try {
            const st = fs.statSync(full);
            return st.isFile() ? { fn, full, size: st.size, mtimeMs: st.mtimeMs } : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return;
    }
    let total = entries.reduce((acc, e) => acc + e.size, 0);
    if (total <= limit) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const e of entries) {
      if (total <= limit) break;
      if (protectSha && e.fn.startsWith(protectSha)) continue;
      try {
        fs.unlinkSync(e.full);
        total -= e.size;
      } catch {
        /* ignore */
      }
    }
  }

  function listUserQuests(chatId) {
    return stList.all(chatId).map(rowToGame);
  }

  function getUserQuest(chatId, questId) {
    return rowToGame(stGet.get(chatId, questId));
  }

  function findUserQuestByName(chatId, origName) {
    const target = String(origName || "").trim().toLowerCase();
    if (!target) return null;
    const all = stList.all(chatId);
    const hit = all.find((r) => String(r.orig_name || "").trim().toLowerCase() === target);
    return rowToGame(hit);
  }

  function getUserQuotaStats(chatId, excludeQuestId = null) {
    const all = stList.all(chatId);
    let count = 0;
    let totalBytes = 0;
    for (const r of all) {
      if (excludeQuestId && r.quest_id === excludeQuestId) continue;
      count++;
      totalBytes += Number(r.size_bytes) || 0;
    }
    return { count, totalBytes };
  }

  async function loadUserQuestBytes(api, game, cfg, refetchUrlFn = null) {
    const hit = memGet(game.sha256);
    if (hit) return hit;

    const dst = diskPathFor(game.sha256, game.ext);
    if (fs.existsSync(dst)) {
      const bytes = new Uint8Array(fs.readFileSync(dst));
      try {
        const now = new Date();
        fs.utimesSync(dst, now, now);
      } catch {
        /* ignore */
      }
      memPut(game.sha256, bytes);
      return bytes;
    }

    if (game.tgFileId && typeof api?.downloadFile === "function") {
      const maxBytes = cfg?.uploads?.maxFileBytes || DEFAULT_CONFIG.uploads.maxFileBytes;
      const dl = await api.downloadFile(game.tgFileId, maxBytes);
      writeToDisk(game.sha256, game.ext, dl.bytes);
      pruneDiskCache(cfg, game.sha256);
      memPut(game.sha256, dl.bytes);
      return dl.bytes;
    }

    if (game.sourceUrl && typeof refetchUrlFn === "function") {
      const bytes = await refetchUrlFn(game.sourceUrl, game, cfg);
      if (bytes && bytes.length > 0) {
        writeToDisk(game.sha256, game.ext, bytes);
        pruneDiskCache(cfg, game.sha256);
        memPut(game.sha256, bytes);
        return bytes;
      }
    }

    throw new Error("Файл квеста недоступен в кэше. Отправьте файл или ссылку в чат ещё раз.");
  }

  function saveUploadedQuest({ chatId, origName, title, ext, bytes, tgFileId = "", sourceUrl = "", existingQuest, cfg }) {
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const now = Date.now();
    const cleanExt = String(ext || ".qst").toLowerCase();
    const cleanTitle = String(title || "").trim().slice(0, 120);
    const cleanTgId = String(tgFileId || "");
    const cleanUrl = String(sourceUrl || "");

    writeToDisk(sha256, cleanExt, bytes);
    memPut(sha256, bytes);

    let questId;
    if (existingQuest) {
      questId = existingQuest.id;
      stUpdate.run(origName, cleanTitle, sha256, cleanExt, bytes.length, cleanTgId, cleanUrl, now, chatId, questId);
      if (existingQuest.sha256 && existingQuest.sha256 !== sha256) {
        gcOrphanSha(existingQuest.sha256, existingQuest.ext);
      }
    } else {
      do {
        questId = `u:${crypto.randomBytes(4).toString("hex")}`;
      } while (stGet.get(chatId, questId));
      stInsert.run(chatId, questId, origName, cleanTitle, sha256, cleanExt, bytes.length, cleanTgId, cleanUrl, now, now);
    }

    pruneDiskCache(cfg, sha256);
    return getUserQuest(chatId, questId);
  }

  function touchUserQuest(chatId, questId) {
    stTouch.run(Date.now(), chatId, questId);
  }

  function deleteUserQuest(chatId, questId) {
    const existing = stGet.get(chatId, questId);
    if (!existing) return null;
    stDelete.run(chatId, questId);
    gcOrphanSha(existing.sha256, existing.ext);
    return rowToGame(existing);
  }

  return {
    listUserQuests,
    getUserQuest,
    findUserQuestByName,
    getUserQuotaStats,
    loadUserQuestBytes,
    saveUploadedQuest,
    touchUserQuest,
    deleteUserQuest,
    pruneDiskCache,
  };
}

export function createCatalogCache(cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const cdb = new DatabaseSync(path.join(cacheDir, "index.sqlite"));
  cdb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS catalog_cache (
      quest_id TEXT PRIMARY KEY,
      source_url TEXT NOT NULL,
      entry_name TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      ext TEXT NOT NULL,
      virtual_file TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      fetched_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_cache_sha ON catalog_cache(sha256);
  `);

  const stGet = cdb.prepare("SELECT * FROM catalog_cache WHERE quest_id = ?");
  const stUpsert = cdb.prepare(
    "INSERT INTO catalog_cache (quest_id, source_url, entry_name, sha256, ext, virtual_file, size_bytes, fetched_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(quest_id) DO UPDATE SET " +
    "source_url = excluded.source_url, entry_name = excluded.entry_name, sha256 = excluded.sha256, " +
    "ext = excluded.ext, virtual_file = excluded.virtual_file, size_bytes = excluded.size_bytes, fetched_at = excluded.fetched_at"
  );
  const stCountSha = cdb.prepare("SELECT COUNT(*) AS cnt FROM catalog_cache WHERE sha256 = ?");

  const mem = new Map();
  const MAX_MEM = 32;

  function filePathFor(sha, ext) {
    const safeExt = /^[a-z0-9.]+$/i.test(ext || "") ? ext.toLowerCase() : ".bin";
    return path.join(cacheDir, `${sha}${safeExt}`);
  }

  function memPut(key, val) {
    if (mem.has(key)) mem.delete(key);
    mem.set(key, val);
    while (mem.size > MAX_MEM) {
      const oldest = mem.keys().next().value;
      mem.delete(oldest);
    }
  }

  function gcSha(sha, ext) {
    if (!sha) return;
    const row = stCountSha.get(sha);
    if ((row?.cnt || 0) > 0) return;
    const p = filePathFor(sha, ext);
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      /* ignore */
    }
  }

  function get(questId, sourceUrl, entryName = "", expectedSha = "") {
    const row = stGet.get(questId);
    if (!row) return null;
    if (row.source_url !== sourceUrl || row.entry_name !== (entryName || "")) return null;
    const wantSha = String(expectedSha || "").trim().toLowerCase();
    if (wantSha && row.sha256 !== wantSha) return null;

    const memKey = `${questId}|${row.sha256}`;
    if (mem.has(memKey)) {
      const hit = mem.get(memKey);
      mem.delete(memKey);
      mem.set(memKey, hit);
      return hit;
    }

    const dst = filePathFor(row.sha256, row.ext);
    if (!fs.existsSync(dst)) return null;
    const bytes = new Uint8Array(fs.readFileSync(dst));
    const actualSha = sha256Hex(bytes);
    if (actualSha !== row.sha256 || (wantSha && actualSha !== wantSha)) {
      try { fs.unlinkSync(dst); } catch { /* ignore */ }
      return null;
    }
    const res = {
      bytes,
      virtualFile: row.virtual_file,
      sha256: row.sha256,
      ext: row.ext,
      fromCache: true,
    };
    memPut(memKey, res);
    return res;
  }

  function put({ questId, sourceUrl, entryName = "", bytes, ext, virtualFile }) {
    const sha = sha256Hex(bytes);
    const cleanExt = String(ext || ".qst").toLowerCase();
    const prev = stGet.get(questId);
    const dst = filePathFor(sha, cleanExt);
    if (!fs.existsSync(dst)) {
      const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, dst);
    }
    stUpsert.run(
      questId,
      String(sourceUrl || ""),
      String(entryName || ""),
      sha,
      cleanExt,
      String(virtualFile || "quest.qst"),
      bytes.length,
      Date.now()
    );
    if (prev && prev.sha256 && prev.sha256 !== sha) {
      gcSha(prev.sha256, prev.ext);
    }
    const res = {
      bytes,
      virtualFile: String(virtualFile || "quest.qst"),
      sha256: sha,
      ext: cleanExt,
      fromCache: false,
    };
    memPut(`${questId}|${sha}`, res);
    return res;
  }

  function close() {
    mem.clear();
    try {
      cdb.close();
    } catch {
      /* ignore */
    }
  }

  return { get, put, close };
}

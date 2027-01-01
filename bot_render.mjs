/**
 * Чистый слой форматирования и Telegram HTML-рендера для playqst_bot.
 * Без БД, ФС и WASM — только детерминированные функции.
 */

export const CLOCK_FRAMES = Object.freeze([
  "\u{1F55B}",
  "\u{1F551}",
  "\u{1F553}",
  "\u{1F555}",
  "\u{1F557}",
  "\u{1F559}",
]);

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeHtmlAttr(str) {
  return escapeHtml(str).replace(/"/g, "&quot;");
}

export function fmtText(tpl, vars = {}) {
  return String(tpl || "").replace(/\{(\w+)\}/g, (_m, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
}

export function withIcon(icon, text, cfg) {
  const cleanText = String(text || "").trim();
  if (cfg?.ui?.useEmoji && icon) {
    return cleanText ? `${icon} ${cleanText}` : icon;
  }
  return cleanText;
}

export function sysBtnText(icon, text, cfg) {
  const cleanText = String(text || "").trim();
  if (cfg?.ui?.useEmoji && icon) {
    return cleanText ? `${icon} ${cleanText}` : icon;
  }
  return cleanText ? `[${cleanText}]` : "";
}

export const FMT_BITS = Object.freeze({
  BOLD: 1,
  ITALIC: 2,
  UNDERLINE: 4,
  STRIKE: 8,
  CODE: 16,
  SUP: 32,
  SUB: 64,
});

const SUP_MAP = {
  "0": "\u2070", "1": "\u00B9", "2": "\u00B2", "3": "\u00B3", "4": "\u2074",
  "5": "\u2075", "6": "\u2076", "7": "\u2077", "8": "\u2078", "9": "\u2079",
  "+": "\u207A", "-": "\u207B", "=": "\u207C", "(": "\u207D", ")": "\u207E",
  "n": "\u207F", "i": "\u2071",
};

const SUB_MAP = {
  "0": "\u2080", "1": "\u2081", "2": "\u2082", "3": "\u2083", "4": "\u2084",
  "5": "\u2085", "6": "\u2086", "7": "\u2087", "8": "\u2088", "9": "\u2089",
  "+": "\u208A", "-": "\u208B", "=": "\u208C", "(": "\u208D", ")": "\u208E",
};

function mapScriptChars(str, tbl) {
  let out = "";
  for (const ch of String(str || "")) {
    out += tbl[ch] || ch;
  }
  return out;
}

function formatSegmentInnerHtml(sg, skipUnderline = false) {
  const fmt = Number(sg?.fmt) || 0;
  let raw = String(sg?.text || "");
  if (fmt & FMT_BITS.SUP) raw = mapScriptChars(raw, SUP_MAP);
  else if (fmt & FMT_BITS.SUB) raw = mapScriptChars(raw, SUB_MAP);
  let html = escapeHtml(raw);
  if (!html) return "";
  if (fmt & FMT_BITS.CODE) html = `<code>${html}</code>`;
  if ((fmt & FMT_BITS.UNDERLINE) && !skipUnderline) html = `<u>${html}</u>`;
  if (fmt & FMT_BITS.STRIKE) html = `<s>${html}</s>`;
  if (fmt & FMT_BITS.ITALIC) html = `<i>${html}</i>`;
  if (fmt & FMT_BITS.BOLD) html = `<b>${html}</b>`;
  if (sg?.url && /^https?:\/\//i.test(String(sg.url))) {
    html = `<a href="${escapeHtmlAttr(sg.url)}">${html}</a>`;
  }
  return html;
}

export function getGameDisplayName(game) {
  return String(game?.displayName || game?.title || game?.origName || game?.id || "Квест").trim();
}

export function getGameMetaTitle(game, screen) {
  if (game && !game.isUserUpload && game.title) {
    return String(game.title).trim();
  }
  const scrTitle = String(screen?.title || "").trim();
  if (scrTitle) return scrTitle;
  return String(game?.title || "").trim();
}

export function primaryScreenLoc(screen) {
  if (!screen) return "";
  const v = Array.isArray(screen.visited_locs) ? screen.visited_locs : [];
  if (v.length > 0 && v[v.length - 1]) return String(v[v.length - 1]);
  return String(screen.current_loc || "");
}

export function renderScreenHtml(metaTitle, screen, cfg, showTitle = true, opts = {}) {
  const t = cfg?.texts || {};
  const cleanTitle = showTitle ? String(metaTitle || "").trim() : "";
  const heading = cleanTitle ? `<b>${escapeHtml(cleanTitle)}</b>` : "";
  if (!screen) {
    const empty = `<i>${escapeHtml(t.emptyScreen || "(пустой экран)")}</i>`;
    return heading ? `${heading}\n\n${empty}` : empty;
  }

  const segs = Array.isArray(screen.segments) ? screen.segments : [];
  const isOverflow = Boolean(opts?.overflow);
  let body = "";
  if (isOverflow) {
    let rawPlain = "";
    if (segs.length > 0) {
      let i = 0;
      while (i < segs.length) {
        const sg = segs[i];
        if (sg.is_link && sg.link_index >= 0) {
          const lidx = sg.link_index;
          let inner = "";
          while (i < segs.length && segs[i].is_link && segs[i].link_index === lidx) {
            inner += String(segs[i].text || "");
            i++;
          }
          rawPlain += `${inner} [${lidx + 1}]`;
        } else {
          rawPlain += String(sg.text || "");
          i++;
        }
      }
    } else {
      rawPlain = String(screen.text || screen.location_text || "");
    }
    const cleanPre = rawPlain.replace(/^\r?\n+|\r?\n+$/g, "");
    body = cleanPre ? `<pre>${escapeHtml(cleanPre)}</pre>` : "";
  } else if (segs.length > 0) {
    let i = 0;
    while (i < segs.length) {
      const sg = segs[i];
      if (sg.is_link && sg.link_index >= 0) {
        const lidx = sg.link_index;
        let inner = "";
        while (i < segs.length && segs[i].is_link && segs[i].link_index === lidx) {
          inner += formatSegmentInnerHtml(segs[i], true);
          i++;
        }
        body += `<u>${inner}</u> <b>[${lidx + 1}]</b>`;
      } else {
        body += formatSegmentInnerHtml(sg, false);
        i++;
      }
    }
    body = body.trim();
  } else {
    body = escapeHtml((screen.text || screen.location_text || "").trim());
  }

  let suffix = "";
  if (screen.state === "input") {
    const hint = screen.input_hint ? ` (${escapeHtml(screen.input_hint)})` : "";
    const promptText = fmtText(t.inputPrompt || "Введите ответ сообщением в чат{hint}", { hint });
    const prefix = cfg?.ui?.useEmoji ? "\u270F\uFE0F " : "";
    suffix = `\n\n${prefix}<i>${promptText}</i>`;
  } else if (screen.state === "quit" && !body) {
    const prefix = cfg?.ui?.useEmoji ? "\u{1F3C1} " : "";
    suffix = `\n\n${prefix}<i>${escapeHtml(t.questFinished || "История завершена.")}</i>`;
  }

  if (screen.truncated) {
    suffix += `\n\n<i>${escapeHtml(t.textTruncated || "(Текст хода сокращён из-за большого объёма.)")}</i>`;
  }

  const parts = [];
  if (heading) parts.push(heading);
  if (body) parts.push(body);
  let out = parts.join("\n\n");
  if (suffix) {
    out = out ? `${out}${suffix}` : suffix.replace(/^\n+/, "");
  }
  return out || "…";
}

export function restartCallbackFor(gameId) {
  return gameId && `g:urest:${gameId}`.length <= 64 ? `g:urest:${gameId}` : "g:restart";
}

export function buildNextCycleRow(nextGame, cfg) {
  if (!nextGame) return null;
  const t = cfg?.texts || {};
  const nextTitle = getGameDisplayName(nextGame).slice(0, 48);
  const nextLabel = fmtText(t.btnNextInCycle || "Далее: {title}", { title: nextTitle });
  return [{ text: sysBtnText("\u27A1", nextLabel, cfg), callback_data: `g:play:${nextGame.id}` }];
}

export function buildGameKeyboard(screen, hasInventory, turn = 0, clockFrame = CLOCK_FRAMES[0], cfg = null, nextGame = null, opts = {}) {
  const t = cfg?.texts || {};
  const useEmoji = Boolean(cfg?.ui?.useEmoji);
  const rows = [];
  const state = screen?.state || "end";

  if (state === "menu") {
    const items = Array.isArray(screen.menu_items) ? screen.menu_items : [];
    for (let i = 0; i < items.length; ++i) {
      if (items[i].is_phantom) continue;
      rows.push([{ text: String(items[i].text), callback_data: `g:m:${turn}:${i}` }]);
    }
    rows.push([{ text: sysBtnText("\u21A9", t.btnCancel || "Отмена", cfg), callback_data: `g:mc:${turn}` }]);
  } else if (state === "anykey") {
    const anykeyLabel = useEmoji ? "\u2328\uFE0F" : sysBtnText("", t.btnAnykey || "Продолжить", cfg);
    rows.push([{ text: anykeyLabel, callback_data: `g:ak:${turn}` }]);
  } else if (state === "input") {
    if (screen.input_default) {
      const defLabel = String(screen.input_default).slice(0, 32);
      rows.push([{ text: withIcon("\u2714", defLabel, cfg), callback_data: `g:id:${turn}` }]);
    }
  } else if (state !== "quit") {
    const links = Array.isArray(screen?.links) ? screen.links : [];
    if (links.length > 0) {
      let row = [];
      for (let i = 0; i < links.length; ++i) {
        if (links[i].is_phantom) continue;
        const aid = String(links[i].action_id || "");
        const cb = aid && aid.length <= 56 ? `g:a:${aid}` : `g:l:${turn}:${i}`;
        row.push({ text: `[${i + 1}] ${links[i].text}`, callback_data: cb });
        if (row.length === 2) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length > 0) rows.push(row);
    }

    const btns = Array.isArray(screen?.buttons) ? screen.buttons : [];
    for (let i = 0; i < btns.length; ++i) {
      if (btns[i].is_phantom) continue;
      rows.push([{ text: btns[i].text, callback_data: `g:b:${turn}:${i}` }]);
    }

    if (state === "pause") {
      const pauseLabel = useEmoji ? (clockFrame || "\u{1F55B}") : sysBtnText("", t.btnPause || "Подождите...", cfg);
      rows.push([{ text: pauseLabel, callback_data: `g:p:${turn}` }]);
    }
  }

  if (opts?.omitNav) {
    return rows.length > 0 ? { inline_keyboard: rows } : undefined;
  }

  const navRow = [];
  if (hasInventory && state !== "quit" && state !== "menu") {
    const invLabel = String(screen?.ui?.inv_name || "").trim() || t.btnInventory || "Инвентарь";
    navRow.push({ text: sysBtnText("\u{1F392}", invLabel, cfg), callback_data: "g:inv" });
  }
  navRow.push({ text: sysBtnText("\u{1F504}", t.btnRestart || "Заново", cfg), callback_data: restartCallbackFor(opts?.restartGameId) });
  navRow.push({ text: sysBtnText("\u{1F4DA}", t.btnGames || "Игры", cfg), callback_data: "g:menu" });
  rows.push(navRow);

  const nextRow = buildNextCycleRow(nextGame, cfg);
  if (nextRow) rows.push(nextRow);

  return { inline_keyboard: rows };
}

export function buildEndingCard(game, ending, nextGame, cfg) {
  const t = cfg?.texts || {};
  const titleText = ending?.hook?.message || t.questFinished || "История завершена.";
  const prefix = cfg?.ui?.useEmoji ? "\u{1F3C1} " : "";
  const lines = [`${prefix}<b>${escapeHtml(titleText)}</b>`];
  if (t.endingFeedbackHint) {
    lines.push("", `<i>${escapeHtml(t.endingFeedbackHint)}</i>`);
  }
  const rows = [
    [
      { text: sysBtnText("\u{1F504}", t.btnRestart || "Заново", cfg), callback_data: restartCallbackFor(game?.id) },
      { text: sysBtnText("\u{1F4DA}", t.btnGames || "Игры", cfg), callback_data: "g:menu" },
    ],
  ];
  const nextRow = buildNextCycleRow(nextGame, cfg);
  if (nextRow) rows.push(nextRow);
  return { html: lines.join("\n"), replyMarkup: { inline_keyboard: rows } };
}

export function cutHtmlSafeIndex(str, maxLen) {
  if (str.length <= maxLen) return str.length;
  let cut = maxLen;
  const sp = str.lastIndexOf(" ", cut);
  if (sp > Math.floor(maxLen * 0.5)) cut = sp;
  const openLt = str.lastIndexOf("<", cut - 1);
  const closeGt = str.lastIndexOf(">", cut - 1);
  if (openLt > closeGt && openLt > 0) cut = openLt;
  const openAmp = str.lastIndexOf("&", cut - 1);
  const closeSemi = str.lastIndexOf(";", cut - 1);
  if (openAmp > closeSemi && openAmp >= cut - 8 && openAmp > 0) cut = openAmp;
  return cut > 0 ? cut : maxLen;
}

export function splitLongLineSafe(line, maxLen) {
  if (line.length <= maxLen) return [line];
  const out = [];
  let rest = line;
  while (rest.length > maxLen) {
    const idx = cutHtmlSafeIndex(rest, maxLen);
    out.push(rest.slice(0, idx).trimEnd());
    rest = rest.slice(idx).trimStart();
  }
  if (rest.length > 0) out.push(rest);
  return out;
}

const HTML_TAG_RE = /<(\/?)(b|i|u|s|code|pre|a)\b[^>]*>/gi;

function updateHtmlTagStack(str, stack) {
  HTML_TAG_RE.lastIndex = 0;
  let m;
  while ((m = HTML_TAG_RE.exec(str)) !== null) {
    const isClose = m[1] === "/";
    const name = m[2].toLowerCase();
    if (!isClose) {
      stack.push({ name, openTag: m[0] });
    } else {
      for (let i = stack.length - 1; i >= 0; --i) {
        if (stack[i].name === name) {
          stack.splice(i, 1);
          break;
        }
      }
    }
  }
}

export function splitHtmlChunks(html, maxLen = 3850, maxChunks = 0, truncatedSuffix = "") {
  const src = String(html || "");
  if (src.length <= maxLen) return { chunks: [src], clamped: false };
  const sliceMax = maxLen > 320 ? maxLen - 120 : maxLen;
  const rawParts = [];
  const paragraphs = src.split("\n\n");
  let current = "";
  for (const para of paragraphs) {
    if (current.length === 0) {
      if (para.length <= sliceMax) {
        current = para;
      } else {
        for (const rawLn of para.split("\n")) {
          for (const ln of splitLongLineSafe(rawLn, sliceMax)) {
            if (current.length + ln.length + 1 > sliceMax && current.length > 0) {
              rawParts.push(current);
              current = ln;
            } else {
              current = current ? `${current}\n${ln}` : ln;
            }
          }
        }
      }
    } else if (current.length + para.length + 2 <= sliceMax) {
      current = `${current}\n\n${para}`;
    } else {
      rawParts.push(current);
      if (para.length <= sliceMax) {
        current = para;
      } else {
        current = "";
        for (const rawLn of para.split("\n")) {
          for (const ln of splitLongLineSafe(rawLn, sliceMax)) {
            if (current.length + ln.length + 1 > sliceMax && current.length > 0) {
              rawParts.push(current);
              current = ln;
            } else {
              current = current ? `${current}\n${ln}` : ln;
            }
          }
        }
      }
    }
  }
  if (current.length > 0) rawParts.push(current);
  if (rawParts.length === 0) rawParts.push(src.slice(0, sliceMax));

  const limit = Number.isInteger(maxChunks) && maxChunks > 0 ? maxChunks : 0;
  const clamped = limit > 0 && rawParts.length > limit;
  const kept = clamped ? rawParts.slice(0, limit) : rawParts;

  const stack = [];
  const chunks = [];
  for (let i = 0; i < kept.length; ++i) {
    const prefix = stack.map((t) => t.openTag).join("");
    let body = kept[i];
    if (clamped && i === kept.length - 1) {
      const suffixBlock = truncatedSuffix ? `\n\n${truncatedSuffix}` : "";
      const closeReserve = stack.length * 8 + 64;
      const room = Math.max(64, maxLen - prefix.length - suffixBlock.length - closeReserve);
      if (body.length > room) {
        body = body.slice(0, cutHtmlSafeIndex(body, room)).trimEnd() + "…";
      }
    }
    updateHtmlTagStack(body, stack);
    const closing = [...stack].reverse().map((t) => `</${t.name}>`).join("");
    let chunk = prefix + body + closing;
    if (clamped && i === kept.length - 1 && truncatedSuffix) {
      chunk += `\n\n${truncatedSuffix}`;
    }
    chunks.push(chunk);
  }
  return { chunks, clamped };
}

export function splitHtmlSafely(html, maxLen = 3850, maxChunks = 0, truncatedSuffix = "") {
  return splitHtmlChunks(html, maxLen, maxChunks, truncatedSuffix).chunks;
}

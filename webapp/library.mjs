/**
 * Библиотека игр Mini App: вкладки (Недавние / Каталог / Избранное / Пройденное / Мои),
 * поиск, органичное облако тегов с галочками пройденных разделов и карточки игр.
 */

import { buildOrganicCloudOrder, shortCatLabel } from "./logic.mjs";
import { SAVE_PREFIX } from "./storage.mjs";



const SVG_NS = "http://www.w3.org/2000/svg";

function makeSvgIcon(paths, { size = 18, filled = false } = {}) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

const ICON_BOOKMARK = ["M6 4h12v17l-6-4-6 4V4z"];
const ICON_SEARCH = ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-3.5-3.5"];
const ICON_FOLDER = ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"];
const ICON_LINK = ["M10 13a5 5 0 0 0 7.54.54l2.5-2.5a5 5 0 0 0-7.07-7.07l-1.5 1.5", "M14 11a5 5 0 0 0-7.54-.54l-2.5 2.5a5 5 0 0 0 7.07 7.07l1.5-1.5"];
const ICON_TG = ["M21 5L2 12.5l7 2.5M21 5l-2.5 15L9 15M21 5L9 15m0 0v5l3.5-3.5"];
const ICON_USER = ["M20 21a8 8 0 0 0-16 0", "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"];

export function createLibraryController({
  elLibrary,
  elStage,
  getCatalog,
  isApiMode,
  isTelegram = () => false,
  getAuthUser = () => null,
  onOpenAuth = null,
  getCurGame,
  hasSession,
  getGameDoneState,
  isGameFav,
  toggleGameDone,
  toggleGameFav,
  onHideLibrary,
  onStartGame,
  onPickFile = null,
  onOpenUrl = null,
}) {
  let libTab = "catalog";
  let libCat = "all";
  let libQuery = "";
  let drawerMode = ""; // "" | "search" | "url"
  let openUrlValue = "";
  let openStatusText = "";
  let openStatusIsErr = false;
  let openBusy = false;
  let statusElRef = null;
  let urlSubmitBtnRef = null;
  let urlInputRef = null;

  function setOpenStatus(text = "", { isErr = false, busy = false } = {}) {
    openStatusText = String(text || "");
    openStatusIsErr = Boolean(isErr);
    openBusy = Boolean(busy);
    if (statusElRef) {
      statusElRef.textContent = openStatusText;
      statusElRef.classList.toggle("is-err", openStatusIsErr);
      statusElRef.classList.toggle("hidden", !openStatusText);
    }
    if (urlSubmitBtnRef) urlSubmitBtnRef.disabled = openBusy;
    if (urlInputRef) urlInputRef.disabled = openBusy;
  }

  function listRecentGames() {
    const catalog = getCatalog();
    const games = (catalog?.games || []).filter((g) => !g.disabled);
    const userGames = Array.isArray(catalog?.userQuests) ? catalog.userQuests : [];
    const byId = new Map();
    for (const g of games) byId.set(g.id, g);
    for (const u of userGames) byId.set(u.id, u);

    const out = [];
    const seen = new Set();
    if (Array.isArray(catalog?.played) && catalog.played.length) {
      for (const p of catalog.played) {
        const g = byId.get(p.id);
        if (g && !seen.has(g.id)) {
          seen.add(g.id);
          out.push({ game: g, ts: Number(p.updatedAt) || 0, finished: Boolean(p.finished) });
        }
      }
    }
    try {
      for (let i = 0; i < localStorage.length; ++i) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(SAVE_PREFIX)) continue;
        const gid = k.slice(SAVE_PREFIX.length);
        if (seen.has(gid)) continue;
        const g = byId.get(gid);
        if (!g) continue;
        const raw = JSON.parse(localStorage.getItem(k) || "null");
        seen.add(gid);
        out.push({ game: g, ts: Number(raw?.ts) || 0, finished: false });
      }
    } catch {
      /* ignore */
    }
    out.sort((a, b) => b.ts - a.ts);
    return out;
  }

  function filterByQuery(q) {
    libTab = "catalog";
    libCat = "all";
    libQuery = String(q || "").trim();
    render();
    const bar = elLibrary.querySelector(".lib-search-bar");
    if (bar && typeof bar.scrollIntoView === "function") {
      bar.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } else {
      elStage.scrollTop = 0;
    }
  }

  function filterByCat(cid) {
    const same = libTab === "catalog" && libCat === cid && !libQuery.trim();
    libTab = "catalog";
    libQuery = "";
    libCat = same ? "all" : cid;
    render();
    elStage.scrollTop = 0;
  }

  function makeGameRow(g, extraSub = "", catMap = null) {
    const playable = isApiMode() || Boolean(g.file || g.hasFile);
    const row = document.createElement("div");
    row.className = "game-row" + (playable ? "" : " is-disabled");

    const launch = () => {
      if (!playable) return;
      onStartGame(g);
    };

    const main = document.createElement("div");
    main.className = "game-row-main";
    if (playable) {
      main.addEventListener("click", (ev) => {
        if (ev.target.closest("button")) return;
        launch();
      });
    }

    const titleBtn = document.createElement("button");
    titleBtn.className = "game-title-btn";
    titleBtn.type = "button";
    titleBtn.disabled = !playable;
    titleBtn.textContent = g.title;
    titleBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      launch();
    });

    const sub = document.createElement("div");
    sub.className = "game-row-sub";
    const addSep = () => {
      if (!sub.childNodes.length) return;
      const sep = document.createElement("span");
      sep.className = "game-sub-sep";
      sep.textContent = "·";
      sub.appendChild(sep);
    };

    if (g.isUserUpload) {
      sub.textContent = g.origName || "Загруженная игра";
    } else {
      if (g.author) {
        const aBtn = document.createElement("button");
        aBtn.type = "button";
        aBtn.className = "row-chip game-author-btn";
        aBtn.textContent = g.author;
        aBtn.title = `Все игры автора: ${g.author}`;
        aBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          filterByQuery(g.author);
        });
        sub.appendChild(aBtn);
      }
      if (g.year) {
        addSep();
        const yBtn = document.createElement("button");
        yBtn.type = "button";
        yBtn.className = "row-chip game-year-btn";
        yBtn.textContent = String(g.year);
        yBtn.title = `Игры ${g.year} года`;
        yBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          filterByQuery(String(g.year));
        });
        sub.appendChild(yBtn);
      }
      if (extraSub) {
        addSep();
        const ex = document.createElement("span");
        ex.textContent = extraSub;
        sub.appendChild(ex);
      } else if (!playable) {
        addSep();
        const ex = document.createElement("span");
        ex.textContent = "через API VPS";
        sub.appendChild(ex);
      } else if (!sub.childNodes.length && g.description) {
        sub.textContent = g.description;
      }
    }
    main.append(titleBtn, sub);

    if (catMap && Array.isArray(g.categories) && g.categories.length) {
      const tags = document.createElement("div");
      tags.className = "game-row-tags";
      for (const cid of g.categories) {
        const c = catMap.get(cid);
        if (!c) continue;
        const tb = document.createElement("button");
        tb.type = "button";
        const isCur = libTab === "catalog" && libCat === cid;
        tb.className = "row-chip game-tag" + (c.cycle ? " is-cycle" : "") + (isCur ? " is-active" : "");
        tb.textContent = "#" + shortCatLabel(c);
        tb.title = `Показать: ${c.title}`;
        tb.addEventListener("click", (ev) => {
          ev.stopPropagation();
          filterByCat(cid);
        });
        tags.appendChild(tb);
      }
      if (tags.childElementCount) main.appendChild(tags);
    }

    row.appendChild(main);

    if (!g.isUserUpload) {
      const acts = document.createElement("div");
      acts.className = "game-row-acts";

      const doneState = getGameDoneState(g);
      const bDone = document.createElement("button");
      bDone.type = "button";
      bDone.className = "row-act act-done" + (doneState === "user" ? " is-done" : doneState === "auto" ? " is-auto" : "");
      bDone.textContent = "\u2713";
      bDone.title = doneState === "user"
        ? "Снять отметку «Пройдено»"
        : doneState === "auto"
          ? "Найдена концовка — нажми, чтобы отметить пройденной"
          : "Отметить пройденной";
      bDone.setAttribute("aria-label", bDone.title);
      bDone.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleGameDone(g);
        render();
      });

      const fav = isGameFav(g);
      const bFav = document.createElement("button");
      bFav.type = "button";
      bFav.className = "row-act act-fav" + (fav ? " is-fav" : "");
      bFav.title = fav ? "Убрать из избранного" : "В избранное";
      bFav.setAttribute("aria-label", bFav.title);
      bFav.appendChild(makeSvgIcon(ICON_BOOKMARK, { size: 16, filled: fav }));
      bFav.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleGameFav(g);
        render();
      });

      acts.append(bDone, bFav);
      row.appendChild(acts);
    }
    return row;
  }

  function render() {
    const catalog = getCatalog();
    const curGame = getCurGame();
    const prevSearch = elLibrary.querySelector(".lib-search");
    const keepSearchFocus = document.activeElement === prevSearch;
    const selPos = keepSearchFocus ? prevSearch.selectionStart : null;

    elLibrary.innerHTML = "";
    const frag = document.createDocumentFragment();
    const recent = listRecentGames();
    const userList = Array.isArray(catalog?.userQuests) ? catalog.userQuests : [];
    const games = (catalog?.games || []).filter((g) => !g.disabled);
    const cats = Array.isArray(catalog?.categories) ? catalog.categories : [];
    const catMap = new Map(cats.map((c) => [c.id, c]));
    const favGames = games.filter((g) => isGameFav(g));
    const doneGames = games.filter((g) => getGameDoneState(g) !== "none");

    if (libTab === "recent" && !recent.length) libTab = "catalog";
    if (libTab === "uploads" && !userList.length) libTab = "catalog";

    const hero = document.createElement("header");
    hero.className = "lib-hero";

    const headRow = document.createElement("div");
    headRow.className = "lib-head-row";

    const hTitle = document.createElement("h1");
    hTitle.className = "lib-title";
    hTitle.textContent = "Каталог URQ";

    const actions = document.createElement("div");
    actions.className = "lib-actions";

    const searchBtn = document.createElement("button");
    searchBtn.type = "button";
    searchBtn.className = "lib-icon-btn" + (drawerMode === "search" || libQuery.trim() ? " is-active" : "");
    searchBtn.title = "Поиск по каталогу";
    searchBtn.setAttribute("aria-label", "Поиск по каталогу");
    searchBtn.appendChild(makeSvgIcon(ICON_SEARCH));
    searchBtn.addEventListener("click", () => {
      if (drawerMode === "search" || libQuery.trim()) {
        drawerMode = "";
        libQuery = "";
        render();
        return;
      }
      drawerMode = "search";
      libTab = "catalog";
      render();
      const inp = elLibrary.querySelector(".lib-search");
      inp?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      inp?.focus();
    });
    actions.appendChild(searchBtn);

    if (onPickFile) {
      const fileBtn = document.createElement("button");
      fileBtn.type = "button";
      fileBtn.className = "lib-icon-btn";
      fileBtn.title = "Открыть файл (.qst, .qs1, .qs2, .qsz, .zip, .rar, .7z)";
      fileBtn.setAttribute("aria-label", "Открыть файл квеста");
      fileBtn.appendChild(makeSvgIcon(ICON_FOLDER));
      fileBtn.addEventListener("click", () => onPickFile());
      actions.appendChild(fileBtn);
    }

    if (onOpenUrl && isApiMode()) {
      const urlBtn = document.createElement("button");
      urlBtn.type = "button";
      urlBtn.className = "lib-icon-btn" + (drawerMode === "url" ? " is-active" : "");
      urlBtn.title = "Открыть квест по ссылке";
      urlBtn.setAttribute("aria-label", "Открыть квест по ссылке");
      urlBtn.appendChild(makeSvgIcon(ICON_LINK));
      urlBtn.addEventListener("click", () => {
        drawerMode = drawerMode === "url" ? "" : "url";
        render();
        if (drawerMode === "url") elLibrary.querySelector(".lib-drawer-input")?.focus();
      });
      actions.appendChild(urlBtn);
    }

    if (!isTelegram() && isApiMode() && onOpenAuth) {
      const authUser = getAuthUser?.() || null;
      const authBtn = document.createElement("button");
      authBtn.type = "button";
      authBtn.className = "lib-icon-btn" + (authUser ? " is-authed" : "");
      const who = authUser
        ? (authUser.username ? `@${authUser.username}` : (authUser.first_name || "Telegram"))
        : "";
      authBtn.title = authUser ? `Аккаунт: ${who}` : "Войти через Telegram";
      authBtn.setAttribute("aria-label", authBtn.title);
      authBtn.appendChild(makeSvgIcon(ICON_USER, { filled: Boolean(authUser) }));
      authBtn.addEventListener("click", () => onOpenAuth());
      actions.appendChild(authBtn);
    }

    if (!isTelegram()) {
      const tgLink = document.createElement("a");
      tgLink.className = "lib-icon-btn";
      tgLink.href = "https://t.me/playqst_bot";
      tgLink.target = "_blank";
      tgLink.rel = "noopener noreferrer";
      tgLink.title = "Открыть в Telegram-боте";
      tgLink.setAttribute("aria-label", "Открыть в Telegram-боте");
      tgLink.appendChild(makeSvgIcon(ICON_TG));
      actions.appendChild(tgLink);
    }

    headRow.append(hTitle, actions);

    const hDesc = document.createElement("p");
    hDesc.className = "lib-desc";
    hDesc.textContent = "Текстовые квесты · Поддержка .qst, .qs1, .qs2, .qsz и архивов .zip, .rar, .7z";
    hero.append(headRow, hDesc);
    frag.appendChild(hero);

    let searchEl = null;
    urlInputRef = null;
    urlSubmitBtnRef = null;

    if (drawerMode === "url" && onOpenUrl && isApiMode()) {
      const form = document.createElement("form");
      form.className = "lib-drawer-row";
      const inp = document.createElement("input");
      inp.type = "url";
      inp.className = "lib-drawer-input";
      inp.placeholder = "Вставьте ссылку на квест (https://…)";
      inp.autocomplete = "off";
      inp.spellcheck = false;
      inp.value = openUrlValue;
      inp.disabled = openBusy;
      inp.addEventListener("input", () => {
        openUrlValue = inp.value;
        if (openStatusIsErr) setOpenStatus("");
      });
      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          drawerMode = "";
          render();
        }
      });
      urlInputRef = inp;

      const goBtn = document.createElement("button");
      goBtn.type = "submit";
      goBtn.className = "u-btn u-btn-sm lib-drawer-go";
      goBtn.textContent = "→";
      goBtn.title = "Открыть";
      goBtn.disabled = openBusy;
      urlSubmitBtnRef = goBtn;

      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const u = inp.value.trim();
        if (!u) {
          inp.focus();
          return;
        }
        openUrlValue = u;
        onOpenUrl(u);
      });
      form.append(inp, goBtn);
      frag.appendChild(form);
    }

    const stEl = document.createElement("div");
    stEl.className = "lib-open-status" + (openStatusIsErr ? " is-err" : "") + (openStatusText ? "" : " hidden");
    stEl.textContent = openStatusText;
    statusElRef = stEl;
    frag.appendChild(stEl);

    if (cats.length) {
      const counts = cats
        .map((c) => {
          const catGames = games.filter((g) => Array.isArray(g.categories) && g.categories.includes(c.id));
          return {
            cat: c,
            count: catGames.length,
            allDone: catGames.length > 0 && catGames.every((g) => getGameDoneState(g) !== "none"),
          };
        })
        .filter((x) => x.count > 0 || x.cat.id === libCat);

      if (counts.length) {
        const cloud = document.createElement("div");
        cloud.className = "tag-cloud";
        for (const item of buildOrganicCloudOrder(counts)) {
          const c = item.cat;
          const p = document.createElement("button");
          p.type = "button";
          p.className = "cloud-tag" + (libTab === "catalog" && libCat === c.id ? " active" : "");
          const lbl = document.createElement("span");
          lbl.textContent = shortCatLabel(c);
          const cnt = document.createElement("span");
          cnt.className = "cloud-cnt";
          cnt.textContent = String(item.count);
          p.append(lbl, cnt);
          if (item.allDone) {
            const mark = document.createElement("span");
            mark.className = "cloud-done";
            mark.textContent = "✓";
            mark.setAttribute("aria-hidden", "true");
            p.appendChild(mark);
          }
          p.title = item.allDone ? `${c.title} (${item.count} · все пройдены)` : `${c.title} (${item.count})`;
          p.addEventListener("click", () => {
            libTab = "catalog";
            libCat = libCat === c.id ? "all" : c.id;
            render();
          });
          cloud.appendChild(p);
        }
        frag.appendChild(cloud);
      }
    }

    if (curGame && hasSession()) {
      const back = document.createElement("button");
      back.className = "lib-resume";
      back.type = "button";
      const lbl = document.createElement("span");
      lbl.className = "lib-resume-lbl";
      lbl.textContent = "Продолжить";
      const ttl = document.createElement("span");
      ttl.className = "lib-resume-title";
      ttl.textContent = curGame.title || "Текущая игра";
      const meta = [curGame.author, curGame.year ? String(curGame.year) : ""].filter(Boolean).join(" · ");
      back.append(lbl, ttl);
      if (meta) {
        const sub = document.createElement("span");
        sub.className = "lib-resume-sub";
        sub.textContent = meta;
        back.appendChild(sub);
      }
      back.addEventListener("click", () => onHideLibrary());
      frag.appendChild(back);
    }

    const tabs = document.createElement("div");
    tabs.className = "lib-tabs";
    const tabDefs = [{ id: "catalog", label: "Каталог" }];
    if (recent.length) tabDefs.push({ id: "recent", label: "Недавние" });
    if (favGames.length || libTab === "fav") tabDefs.push({ id: "fav", label: "Избранное" });
    if (doneGames.length || libTab === "done") tabDefs.push({ id: "done", label: "Пройденное" });
    if (userList.length) tabDefs.push({ id: "uploads", label: "Мои" });

    for (const td of tabDefs) {
      const b = document.createElement("button");
      b.className = "lib-tab" + (libTab === td.id ? " active" : "");
      b.type = "button";
      b.textContent = td.label;
      b.addEventListener("click", () => {
        libTab = td.id;
        render();
      });
      tabs.appendChild(b);
    }
    frag.appendChild(tabs);

    if (libTab === "catalog" && (drawerMode === "search" || libQuery.trim())) {
      const bar = document.createElement("div");
      bar.className = "lib-search-bar";
      const icon = makeSvgIcon(ICON_SEARCH, { size: 16 });
      icon.classList.add("lib-search-ico");

      searchEl = document.createElement("input");
      searchEl.className = "lib-search";
      searchEl.type = "text";
      searchEl.autocomplete = "off";
      searchEl.spellcheck = false;
      searchEl.placeholder = "Поиск по названию, автору или году…";
      searchEl.value = libQuery;
      searchEl.addEventListener("input", () => {
        libQuery = searchEl.value;
        libTab = "catalog";
        searchBtn.classList.toggle("is-active", drawerMode === "search" || Boolean(libQuery.trim()));
        fillList();
      });
      searchEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          drawerMode = "";
          libQuery = "";
          render();
        }
      });

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "lib-search-clear";
      clearBtn.textContent = "×";
      clearBtn.title = "Сбросить поиск";
      clearBtn.setAttribute("aria-label", "Сбросить поиск");
      clearBtn.addEventListener("click", () => {
        drawerMode = "";
        libQuery = "";
        render();
      });

      bar.append(icon, searchEl, clearBtn);
      frag.appendChild(bar);
    }

    const list = document.createElement("div");
    list.className = "lib-list";

    function fillList() {
      list.innerHTML = "";
      if (libTab === "recent") {
        for (const item of recent) {
          list.appendChild(makeGameRow(item.game, item.finished ? "завершена" : "", catMap));
        }
      } else if (libTab === "fav") {
        if (!favGames.length) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = "В избранном пока пусто — нажмите на закладку справа от игры.";
          list.appendChild(empty);
        } else {
          for (const g of favGames) list.appendChild(makeGameRow(g, "", catMap));
        }
      } else if (libTab === "done") {
        if (!doneGames.length) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = "Пройденных игр пока нет — нажмите на галочку справа от игры.";
          list.appendChild(empty);
        } else {
          for (const g of doneGames) list.appendChild(makeGameRow(g, "", catMap));
        }
      } else if (libTab === "uploads") {
        for (const g of userList) list.appendChild(makeGameRow(g));
      } else {
        const q = libQuery.trim().toLowerCase();
        let filtered = libCat === "all"
          ? games
          : games.filter((g) => Array.isArray(g.categories) && g.categories.includes(libCat));
        if (q) {
          filtered = filtered.filter((g) => {
            const hay = [
              g.title,
              g.author,
              g.year ? String(g.year) : "",
              g.description,
              ...(g.categories || []).map((id) => shortCatLabel(catMap.get(id))),
            ].join(" ").toLowerCase();
            return hay.includes(q);
          });
        }
        const ordered = isApiMode()
          ? filtered
          : [...filtered].sort((a, b) => Number(Boolean(b.file)) - Number(Boolean(a.file)));
        if (!ordered.length) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = q ? "По запросу ничего не нашлось." : "В этом разделе пока нет игр.";
          list.appendChild(empty);
        } else {
          for (const g of ordered) list.appendChild(makeGameRow(g, "", catMap));
        }
      }
    }

    fillList();
    frag.appendChild(list);
    elLibrary.appendChild(frag);
    if (keepSearchFocus && searchEl) {
      searchEl.focus();
      if (typeof selPos === "number") {
        try { searchEl.setSelectionRange(selPos, selPos); } catch { /* ignore */ }
      }
    }
  }

  return { render, listRecentGames, filterByQuery, filterByCat, setOpenStatus };
}

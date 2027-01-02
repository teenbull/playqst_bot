/**
 * Библиотека игр Mini App: вкладки (Недавние / Каталог / Избранное / Пройденное / Мои),
 * поиск, органичное облако тегов с галочками пройденных разделов и карточки игр.
 */

import { TAG_CLOUD_MODES, buildTagCloudOrder, calcCloudTagScale, shortCatLabel, sliceCatalogPage } from "./logic.mjs";
import { SAVE_PREFIX } from "./storage.mjs";



const SVG_NS = "http://www.w3.org/2000/svg";

function makeSvgIcon(paths, { size = 18, filled = false, viewBox = "0 0 24 24", strokeWidth = "1.8" } = {}) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  if (strokeWidth !== "0") {
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", strokeWidth);
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
  }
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
const ICON_TG = ["M21 5L2 12.5l7 2.5M21 5l-2.5 15L9 15M21 5L9 15m0 0v5l3.5-3.5"];
const ICON_USER = ["M20 21a8 8 0 0 0-16 0", "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"];
const ICON_STAR = ["M6 0.8L7.45 4.55L11.2 6L7.45 7.45L6 11.2L4.55 7.45L0.8 6L4.55 4.55Z"];
const ICON_DOWNLOAD = ["M12 3v12", "M7 10l5 5 5-5", "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"];
const CLOUD_MODE_ICONS = Object.freeze({
  hill: ["M7 7h10", "M3 12h18", "M7 17h10"],
  scale: ["M5 7h14", "M2 12h20", "M8 17h8"],
  count: ["M3 7h18", "M3 12h12", "M3 17h6"],
  alpha: ["M4 7h16", "M4 12h16", "M4 17h16"],
});

export function createLibraryController({
  elLibrary,
  elStage,
  getCatalog,
  isApiMode,
  isTelegram = () => false,
  getAuthUser = () => null,
  onOpenAuth = null,
  onPrefetchAuth = null,
  getCurGame,
  hasSession,
  getGameDoneState,
  isGameFav,
  toggleGameDone,
  toggleGameFav,
  onHideLibrary,
  onStartGame,
  onOpenImport = null,
  getCloudMode = () => "hill",
  onCycleCloudMode = null,
}) {
  let libTab = "catalog";
  let libCat = "all";
  let libQuery = "";
  let drawerMode = ""; // "" | "search"
  let openStatusText = "";
  let openStatusIsErr = false;
  let statusElRef = null;
  let pendingCloudFlip = null;
  let visibleLimit = 0;
  let lastListKey = "";

  function setOpenStatus(text = "", { isErr = false } = {}) {
    openStatusText = String(text || "");
    openStatusIsErr = Boolean(isErr);
    if (statusElRef) {
      statusElRef.textContent = openStatusText;
      statusElRef.classList.toggle("is-err", openStatusIsErr);
      statusElRef.classList.toggle("hidden", !openStatusText);
    }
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

    const syncDoneBtn = (btn) => {
      const doneState = getGameDoneState(g);
      btn.className = "row-act act-done" + (doneState === "user" ? " is-done" : doneState === "auto" ? " is-auto" : "");
      btn.title = doneState === "user"
        ? "Снять отметку «Пройдено»"
        : doneState === "auto"
          ? "Найдена концовка — нажми, чтобы отметить пройденной"
          : "Отметить пройденной";
      btn.setAttribute("aria-label", btn.title);
      return doneState;
    };

    const syncFavBtn = (btn) => {
      const fav = isGameFav(g);
      btn.className = "row-act act-fav" + (fav ? " is-fav" : "");
      btn.title = fav ? "Убрать из избранного" : "В избранное";
      btn.setAttribute("aria-label", btn.title);
      btn.innerHTML = "";
      btn.appendChild(makeSvgIcon(ICON_BOOKMARK, { size: 16, filled: fav }));
      return fav;
    };

    const patchAfterMarkToggle = (kind, btn) => {
      const nextVal = kind === "done" ? syncDoneBtn(btn) : syncFavBtn(btn);
      const catalog = getCatalog();
      const activeGames = (catalog?.games || []).filter((x) => !x.disabled);

      const hasDoneTab = Boolean(elLibrary.querySelector?.('.lib-tab[data-tab="done"]'));
      const wantDoneTab = libTab === "done" || activeGames.some((x) => getGameDoneState(x) !== "none");
      const hasFavTab = Boolean(elLibrary.querySelector?.('.lib-tab[data-tab="fav"]'));
      const wantFavTab = libTab === "fav" || activeGames.some((x) => isGameFav(x));
      if (hasDoneTab !== wantDoneTab || hasFavTab !== wantFavTab) {
        render();
        return;
      }

      if (kind === "done" && Array.isArray(g.categories) && g.categories.length && elLibrary.querySelectorAll) {
        const tagEls = Array.from(elLibrary.querySelectorAll(".cloud-tag[data-cat]"));
        for (const cid of g.categories) {
          const tagEl = tagEls.find((el) => el.dataset?.cat === cid);
          if (!tagEl) continue;
          const catGames = activeGames.filter((x) => Array.isArray(x.categories) && x.categories.includes(cid));
          const allDone = catGames.length > 0 && catGames.every((x) => getGameDoneState(x) !== "none");
          const existingMark = tagEl.querySelector?.(".cloud-done") || null;
          if (allDone && !existingMark) {
            const mark = document.createElement("span");
            mark.className = "cloud-done";
            mark.textContent = "✓";
            mark.setAttribute("aria-hidden", "true");
            tagEl.appendChild(mark);
          } else if (!allDone && existingMark) {
            existingMark.remove();
          }
          const cObj = catMap?.get?.(cid);
          if (cObj) {
            tagEl.title = allDone ? `${cObj.title} (${catGames.length} · все пройдены)` : `${cObj.title} (${catGames.length})`;
          }
        }
      }

      if ((kind === "done" && libTab === "done" && nextVal === "none") ||
          (kind === "fav" && libTab === "fav" && !nextVal)) {
        const listEl = row.parentNode;
        row.remove();
        if (listEl && !listEl.querySelector?.(".game-row") && !listEl.querySelector?.(".lib-pager")) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = libTab === "fav"
            ? "В избранном пока пусто — нажмите на закладку справа от игры."
            : "Пройденных игр пока нет — нажмите на галочку справа от игры.";
          listEl.appendChild(empty);
        }
      }
    };

    if (!g.isUserUpload) {
      const acts = document.createElement("div");
      acts.className = "game-row-acts";

      const bDone = document.createElement("button");
      bDone.type = "button";
      bDone.textContent = "\u2713";
      syncDoneBtn(bDone);
      bDone.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleGameDone(g);
        patchAfterMarkToggle("done", bDone);
      });

      const bFav = document.createElement("button");
      bFav.type = "button";
      syncFavBtn(bFav);
      bFav.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleGameFav(g);
        patchAfterMarkToggle("fav", bFav);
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
    const keepSearchFocus = Boolean(prevSearch && document.activeElement === prevSearch);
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
    hTitle.textContent = "Текстовые игры";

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

    if (onOpenImport) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "lib-icon-btn";
      openBtn.title = "Открыть файл или ссылку";
      openBtn.setAttribute("aria-label", "Открыть файл или ссылку");
      openBtn.appendChild(makeSvgIcon(ICON_FOLDER));
      openBtn.addEventListener("click", () => onOpenImport());
      actions.appendChild(openBtn);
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

    if (!isTelegram() && isApiMode() && onOpenAuth) {
      const authUser = getAuthUser?.() || null;
      const authBtn = document.createElement("button");
      authBtn.type = "button";
      authBtn.className = "lib-icon-btn lib-icon-auth" + (authUser ? " is-authed" : "");
      const who = authUser
        ? (authUser.username ? `@${authUser.username}` : (authUser.first_name || "Telegram"))
        : "";
      authBtn.title = authUser ? `Аккаунт: ${who}` : "Войти через Telegram";
      authBtn.setAttribute("aria-label", authBtn.title);
      authBtn.appendChild(makeSvgIcon(ICON_USER, { filled: Boolean(authUser) }));
      if (!authUser && typeof onPrefetchAuth === "function") {
        const warm = () => onPrefetchAuth();
        authBtn.addEventListener("pointerenter", warm, { passive: true });
        authBtn.addEventListener("pointerdown", warm, { passive: true });
        authBtn.addEventListener("focus", warm, { passive: true });
      }
      authBtn.addEventListener("click", () => onOpenAuth());
      actions.appendChild(authBtn);
    }

    headRow.append(hTitle, actions);

    const hDesc = document.createElement("p");
    hDesc.className = "lib-desc";
    hDesc.textContent = "Библиотека urq-игр. Поддержка .qst, .qs1, .qs2, .qsz и архивов .zip, .rar, .7z";
    hero.append(headRow, hDesc);
    frag.appendChild(hero);

    let searchEl = null;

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
        const cloudMode = String(getCloudMode?.() || "hill");
        const isCentered = cloudMode === "hill" || cloudMode === "scale";
        const isScaled = cloudMode === "scale";
        let minCnt = Infinity;
        let maxCnt = 0;
        for (const x of counts) {
          if (x.count < minCnt) minCnt = x.count;
          if (x.count > maxCnt) maxCnt = x.count;
        }
        const cloudWrap = document.createElement("div");
        cloudWrap.className = "tag-cloud-wrap" + (isCentered ? " is-centered" : "");
        const cloud = document.createElement("div");
        cloud.className = "tag-cloud" + (isCentered ? " is-centered" : "") + (isScaled ? " is-scaled" : "");
        for (const item of buildTagCloudOrder(counts, cloudMode)) {
          const c = item.cat;
          const p = document.createElement("button");
          p.type = "button";
          p.dataset.cat = c.id;
          p.className = "cloud-tag" + (c.cycle ? " is-cycle" : "") + (libTab === "catalog" && libCat === c.id ? " active" : "");
          if (isScaled) {
            const sc = calcCloudTagScale(item.count, minCnt, maxCnt);
            p.style.setProperty("--tag-scale", String(sc));
            if (sc >= 1.25) p.classList.add("is-heavy");
          }
          if (c.cycle) {
            const star = makeSvgIcon(ICON_STAR, { size: 10, filled: true, viewBox: "0 0 12 12", strokeWidth: "0" });
            star.classList.add("cycle-star");
            p.appendChild(star);
          }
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
        cloudWrap.appendChild(cloud);
        if (onCycleCloudMode) {
          const modeInfo = TAG_CLOUD_MODES.find((m) => m.id === cloudMode) || TAG_CLOUD_MODES[0];
          const mBtn = document.createElement("button");
          mBtn.type = "button";
          mBtn.className = "cloud-mode-btn";
          mBtn.title = `Вид тегов: ${modeInfo.label}`;
          mBtn.setAttribute("aria-label", `Вид тегов: ${modeInfo.label}. Нажмите, чтобы переключить`);
          mBtn.appendChild(makeSvgIcon(CLOUD_MODE_ICONS[modeInfo.id] || CLOUD_MODE_ICONS.hill, { size: 14 }));
          mBtn.addEventListener("click", () => {
            const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
            if (!reduce) {
              const rects = new Map();
              for (const el of cloud.querySelectorAll(".cloud-tag[data-cat]")) {
                rects.set(el.dataset.cat, el.getBoundingClientRect());
              }
              pendingCloudFlip = rects;
            }
            onCycleCloudMode();
          });
          cloudWrap.appendChild(mBtn);
        }
        frag.appendChild(cloudWrap);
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
    if (doneGames.length || libTab === "done") tabDefs.push({ id: "done", label: "Пройдено" });
    if (favGames.length || libTab === "fav") {
      tabDefs.push({ id: "fav", label: "Избранное", icon: ICON_BOOKMARK, filled: libTab === "fav" });
    }
    if (userList.length) {
      tabDefs.push({ id: "uploads", label: "Мои игры", icon: ICON_DOWNLOAD });
    }

    for (const td of tabDefs) {
      const b = document.createElement("button");
      b.className = "lib-tab" + (td.icon ? " lib-tab-icon" : "") + (libTab === td.id ? " active" : "");
      b.dataset.tab = td.id;
      b.type = "button";
      if (td.icon) {
        b.title = td.label;
        b.setAttribute("aria-label", td.label);
        b.appendChild(makeSvgIcon(td.icon, { size: 16, filled: Boolean(td.filled) }));
      } else {
        b.textContent = td.label;
      }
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
          ev.stopPropagation();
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
    const pageSize = Math.max(1, Number(catalog?.pageSize) || 100);

    function renderPagedRows(allItems, buildRow) {
      const page = sliceCatalogPage(allItems, visibleLimit);
      let rendered = page.shown;
      for (const item of page.items) list.appendChild(buildRow(item));
      if (page.remaining <= 0) return;

      const pager = document.createElement("div");
      pager.className = "lib-pager";
      const meta = document.createElement("span");
      meta.className = "lib-pager-meta";
      const btns = document.createElement("div");
      btns.className = "lib-pager-btns";

      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "u-btn u-btn-sm";

      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = "u-btn u-btn-sm";

      const syncPager = () => {
        const rem = allItems.length - rendered;
        if (rem <= 0) {
          pager.remove();
          return;
        }
        meta.textContent = `Показано ${rendered} из ${allItems.length}`;
        const step = Math.min(pageSize, rem);
        moreBtn.textContent = `Показать ещё ${step}`;
        allBtn.textContent = `Показать все (${allItems.length})`;
        allBtn.classList.toggle("hidden", rem <= pageSize);
      };

      const appendUntil = (nextLimit) => {
        const target = Math.min(allItems.length, nextLimit);
        const batch = document.createDocumentFragment();
        for (let i = rendered; i < target; ++i) batch.appendChild(buildRow(allItems[i]));
        list.insertBefore(batch, pager);
        rendered = target;
        visibleLimit = Math.max(visibleLimit, rendered);
        syncPager();
      };

      moreBtn.addEventListener("click", () => appendUntil(rendered + pageSize));
      allBtn.addEventListener("click", () => appendUntil(allItems.length));

      btns.append(moreBtn, allBtn);
      pager.append(meta, btns);
      syncPager();
      list.appendChild(pager);
    }

    function fillList() {
      list.innerHTML = "";
      const listKey = `${libTab}|${libCat}|${libQuery.trim().toLowerCase()}`;
      if (listKey !== lastListKey || visibleLimit < pageSize) {
        lastListKey = listKey;
        visibleLimit = pageSize;
      }
      if (libTab === "recent") {
        renderPagedRows(recent, (item) => makeGameRow(item.game, item.finished ? "завершена" : "", catMap));
      } else if (libTab === "fav") {
        if (!favGames.length) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = "В избранном пока пусто — нажмите на закладку справа от игры.";
          list.appendChild(empty);
        } else {
          renderPagedRows(favGames, (g) => makeGameRow(g, "", catMap));
        }
      } else if (libTab === "done") {
        if (!doneGames.length) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = "Пройденных игр пока нет — нажмите на галочку справа от игры.";
          list.appendChild(empty);
        } else {
          renderPagedRows(doneGames, (g) => makeGameRow(g, "", catMap));
        }
      } else if (libTab === "uploads") {
        renderPagedRows(userList, (g) => makeGameRow(g));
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
          renderPagedRows(ordered, (g) => makeGameRow(g, "", catMap));
        }
      }
    }

    fillList();
    frag.appendChild(list);
    elLibrary.appendChild(frag);
    if (pendingCloudFlip) {
      const prevRects = pendingCloudFlip;
      pendingCloudFlip = null;
      for (const el of elLibrary.querySelectorAll(".cloud-tag[data-cat]")) {
        const oldR = prevRects.get(el.dataset.cat);
        if (!oldR || typeof el.animate !== "function") continue;
        const newR = el.getBoundingClientRect();
        const dx = oldR.left - newR.left;
        const dy = oldR.top - newR.top;
        const sx = newR.width > 0 ? oldR.width / newR.width : 1;
        const sy = newR.height > 0 ? oldR.height / newR.height : 1;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(sx - 1) > 0.03) {
          el.animate(
            [
              { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
              { transform: "translate(0, 0) scale(1, 1)" },
            ],
            { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
          );
        }
      }
    }
    if (keepSearchFocus && searchEl) {
      searchEl.focus();
      if (typeof selPos === "number") {
        try { searchEl.setSelectionRange(selPos, selPos); } catch { /* ignore */ }
      }
    }
  }

  return { render, listRecentGames, filterByQuery, filterByCat, setOpenStatus };
}

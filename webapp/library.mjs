/**
 * Библиотека игр Mini App: вкладки (Недавние / Каталог / Избранное / Пройденное / Мои),
 * поиск, органичное облако тегов с галочками пройденных разделов и карточки игр.
 */

import { buildOrganicCloudOrder, shortCatLabel } from "./logic.mjs";
import { SAVE_PREFIX } from "./storage.mjs";



function makeBookmarkSvg(filled) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", "M6 4h12v17l-6-4-6 4V4z");
  svg.appendChild(p);
  return svg;
}

function makeFolderSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z");
  svg.appendChild(p);
  return svg;
}

export function createLibraryController({
  elLibrary,
  elStage,
  getCatalog,
  isApiMode,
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
  let libTab = "recent";
  let libCat = "all";
  let libQuery = "";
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
    elStage.scrollTop = 0;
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
    const curGame = getCurGame();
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
    titleBtn.textContent = g.title + (curGame?.id === g.id ? " •" : "");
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
      bFav.appendChild(makeBookmarkSvg(fav));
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

    if (curGame && hasSession()) {
      const back = document.createElement("button");
      back.className = "lib-resume";
      back.type = "button";
      back.textContent = `← ${curGame.title || "Вернуться в игру"}`;
      back.addEventListener("click", () => onHideLibrary());
      frag.appendChild(back);
    } else {
      const hero = document.createElement("header");
      hero.className = "lib-hero";
      const hTitle = document.createElement("h1");
      hTitle.className = "lib-title";
      hTitle.textContent = catalog?.title || "Текстовые квесты";
      const hDesc = document.createElement("p");
      hDesc.className = "lib-desc";
      const rawGreet = String(catalog?.webGreeting || catalog?.greeting || "").trim();
      hDesc.textContent = rawGreet && !/прямо в чате/i.test(rawGreet)
        ? rawGreet
        : "Интерактивные текстовые квесты URQ. Откройте игру из каталога, перетащите свой файл в окно или вставьте ссылку.";
      hero.append(hTitle, hDesc);
      frag.appendChild(hero);
    }

    if (onPickFile || (onOpenUrl && isApiMode())) {
      const openWrap = document.createElement("div");
      openWrap.className = "lib-open-wrap";

      const openBar = document.createElement("div");
      openBar.className = "lib-open-bar";

      if (onPickFile) {
        const fileBtn = document.createElement("button");
        fileBtn.type = "button";
        fileBtn.className = "lib-open-file-btn";
        fileBtn.title = "Открыть файл с устройства или перетащить в окно (.qst, .qsz, .zip, .rar, .7z)";
        fileBtn.setAttribute("aria-label", "Открыть файл квеста");
        fileBtn.appendChild(makeFolderSvg());
        const lbl = document.createElement("span");
        lbl.textContent = "Файл";
        fileBtn.appendChild(lbl);
        fileBtn.addEventListener("click", () => onPickFile());
        openBar.appendChild(fileBtn);
      }

      if (onOpenUrl && isApiMode()) {
        const form = document.createElement("form");
        form.className = "lib-open-url-form";

        const inp = document.createElement("input");
        inp.type = "url";
        inp.className = "lib-open-url-input";
        inp.placeholder = "Ссылка на квест (https://…)";
        inp.autocomplete = "off";
        inp.spellcheck = false;
        inp.value = openUrlValue;
        inp.disabled = openBusy;
        inp.addEventListener("input", () => {
          openUrlValue = inp.value;
          if (openStatusIsErr) setOpenStatus("");
        });
        urlInputRef = inp;

        const goBtn = document.createElement("button");
        goBtn.type = "submit";
        goBtn.className = "lib-open-url-btn";
        goBtn.textContent = "→";
        goBtn.title = "Открыть квест по ссылке";
        goBtn.setAttribute("aria-label", "Открыть квест по ссылке");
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
        openBar.appendChild(form);
      } else {
        urlInputRef = null;
        urlSubmitBtnRef = null;
      }

      openWrap.appendChild(openBar);

      const stEl = document.createElement("div");
      stEl.className = "lib-open-status" + (openStatusIsErr ? " is-err" : "") + (openStatusText ? "" : " hidden");
      stEl.textContent = openStatusText;
      statusElRef = stEl;
      openWrap.appendChild(stEl);

      frag.appendChild(openWrap);
    } else {
      statusElRef = null;
      urlInputRef = null;
      urlSubmitBtnRef = null;
    }

    const tabs = document.createElement("div");
    tabs.className = "lib-tabs";
    const tabDefs = [];
    if (recent.length) tabDefs.push({ id: "recent", label: `Недавние (${recent.length})` });
    tabDefs.push({ id: "catalog", label: `Каталог (${games.length})` });
    if (favGames.length || libTab === "fav") tabDefs.push({ id: "fav", label: `Избранное (${favGames.length})` });
    if (doneGames.length || libTab === "done") tabDefs.push({ id: "done", label: `Пройденное (${doneGames.length})` });
    if (userList.length) tabDefs.push({ id: "uploads", label: `Мои (${userList.length})` });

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
          empty.textContent = "В избранном пока пусто — нажми на закладку справа от игры.";
          list.appendChild(empty);
        } else {
          for (const g of favGames) list.appendChild(makeGameRow(g, "", catMap));
        }
      } else if (libTab === "done") {
        if (!doneGames.length) {
          const empty = document.createElement("div");
          empty.className = "lib-empty";
          empty.textContent = "Пройденных игр пока нет — нажми на галочку справа от игры.";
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

    let searchEl = null;
    let allBtnEl = null;
    if (libTab === "catalog") {
      searchEl = document.createElement("input");
      searchEl.className = "lib-search";
      searchEl.type = "search";
      searchEl.placeholder = "Поиск по названию, автору или году…";
      searchEl.value = libQuery;
      searchEl.addEventListener("input", () => {
        libQuery = searchEl.value;
        if (allBtnEl) {
          allBtnEl.classList.toggle("active", libCat === "all" && !libQuery.trim());
        }
        fillList();
      });
      frag.appendChild(searchEl);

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
          const minC = Math.min(...counts.map((x) => x.count));
          const maxC = Math.max(...counts.map((x) => x.count));
          const spanC = Math.max(1, maxC - minC);

          const cloudWrap = document.createElement("div");
          cloudWrap.className = "cloud-wrap";

          const cloudHead = document.createElement("div");
          cloudHead.className = "cloud-head";

          const allBtn = document.createElement("button");
          allBtnEl = allBtn;
          allBtn.type = "button";
          allBtn.className = "cloud-all" + (libCat === "all" && !libQuery.trim() ? " active" : "");
          allBtn.textContent = libCat === "all" ? `Все разделы (${games.length})` : "← Все разделы";
          allBtn.addEventListener("click", () => {
            libCat = "all";
            libQuery = "";
            render();
          });
          cloudHead.appendChild(allBtn);
          cloudWrap.appendChild(cloudHead);

          const cloud = document.createElement("div");
          cloud.className = "tag-cloud is-pills";

          const orderedItems = buildOrganicCloudOrder(counts);

          for (let i = 0; i < orderedItems.length; ++i) {
            const item = orderedItems[i];
            const c = item.cat;
            const norm = (item.count - minC) / spanC;
            const w = Math.sqrt(norm);
            const p = document.createElement("button");
            p.type = "button";
            p.className = "cloud-tag" + (c.cycle ? " is-cycle" : "") + (libCat === c.id ? " active" : "");
            p.style.fontSize = `${(0.82 + w * 0.32).toFixed(2)}em`;
            p.style.fontWeight = w > 0.55 ? "600" : "500";
            if (libCat !== c.id) p.style.opacity = `${(0.78 + w * 0.22).toFixed(2)}`;

            const lbl = document.createElement("span");
            lbl.textContent = shortCatLabel(c);
            const cnt = document.createElement("span");
            cnt.className = "cloud-cnt";
            cnt.textContent = String(item.count);
            p.append(lbl, cnt);
            p.title = item.allDone ? `${c.title} (${item.count} · все пройдены)` : `${c.title} (${item.count})`;
            p.addEventListener("click", () => {
              libCat = libCat === c.id ? "all" : c.id;
              render();
            });

            if (item.allDone) {
              const wrap = document.createElement("span");
              wrap.className = "cloud-item";
              const mark = document.createElement("span");
              mark.className = "cloud-done";
              mark.textContent = "✓";
              mark.setAttribute("aria-hidden", "true");
              wrap.append(p, mark);
              cloud.appendChild(wrap);
            } else {
              cloud.appendChild(p);
            }
          }
          cloudWrap.appendChild(cloud);
          frag.appendChild(cloudWrap);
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

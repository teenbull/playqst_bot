/**
 * Библиотека игр Mini App: вкладки (Недавние / Каталог / Избранное / Пройденное / Мои),
 * поиск, органичное облако тегов с галочками пройденных разделов и карточки игр.
 */

import { buildOrganicCloudOrder, shortCatLabel } from "./logic.mjs";
import { SAVE_PREFIX } from "./storage.mjs";

const CLOUD_STYLE_KEY = "playqst_cloud_style_v1";
const CLOUD_STYLES = Object.freeze([
  { id: "silhouette", short: "1", title: "Облако: типографический силуэт" },
  { id: "spiral", short: "2", title: "Облако: 2D-спираль (Wordle)" },
  { id: "pills", short: "3", title: "Облако: тактильные острова" },
]);

function loadCloudStyle() {
  try {
    const v = localStorage.getItem(CLOUD_STYLE_KEY);
    if (CLOUD_STYLES.some((s) => s.id === v)) return v;
  } catch {
    /* ignore */
  }
  return "silhouette";
}

function saveCloudStyle(id) {
  try {
    localStorage.setItem(CLOUD_STYLE_KEY, id);
  } catch {
    /* ignore */
  }
}

function layoutSpiralCloud(cloudEl) {
  if (!cloudEl || !cloudEl.isConnected) return;
  const W = cloudEl.clientWidth;
  if (W < 140) return;
  const nodes = Array.from(cloudEl.children);
  if (!nodes.length) return;

  const padX = 7;
  const padY = 5;
  const items = nodes.map((el) => ({
    el,
    w: Math.ceil(el.offsetWidth) + padX,
    h: Math.ceil(el.offsetHeight) + padY,
    x: 0,
    y: 0,
  }));

  const placed = [];
  const cx = W / 2;
  const aspectX = Math.min(1.85, Math.max(1.25, W / 220));
  const collides = (x, y, w, h) => {
    for (const p of placed) {
      if (x < p.x + p.w && x + w > p.x && y < p.y + p.h && y + h > p.y) return true;
    }
    return false;
  };

  for (let idx = 0; idx < items.length; ++idx) {
    const it = items[idx];
    let ok = false;
    const startAngle = (idx * 2.39996) % (Math.PI * 2);
    for (let step = 0; step < 900; ++step) {
      const a = startAngle + step * 0.24;
      const r = step === 0 && idx === 0 ? 0 : 2.6 * Math.sqrt(step * 4.5);
      const tx = cx + Math.cos(a) * r * aspectX - it.w / 2;
      const ty = Math.sin(a) * r * 0.78 - it.h / 2;
      if (tx < 0 || tx + it.w > W) continue;
      if (!collides(tx, ty, it.w, it.h)) {
        it.x = tx;
        it.y = ty;
        ok = true;
        break;
      }
    }
    if (!ok) {
      const maxY = placed.reduce((m, p) => Math.max(m, p.y + p.h), 0);
      it.x = Math.max(0, (W - it.w) / 2);
      it.y = maxY + 4;
    }
    placed.push(it);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of placed) {
    if (p.x < minX) minX = p.x;
    if (p.x + p.w > maxX) maxX = p.x + p.w;
    if (p.y < minY) minY = p.y;
    if (p.y + p.h > maxY) maxY = p.y + p.h;
  }
  const usedW = maxX - minX;
  const shiftX = Math.max(0, Math.floor((W - usedW) / 2) - minX);
  const shiftY = -minY + 4;
  for (const p of placed) {
    p.el.style.left = `${Math.round(p.x + shiftX + padX / 2)}px`;
    p.el.style.top = `${Math.round(p.y + shiftY + padY / 2)}px`;
  }
  cloudEl.style.height = `${Math.ceil(maxY - minY + 12)}px`;
  cloudEl.classList.add("is-ready");
}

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
}) {
  let libTab = "recent";
  let libCat = "all";
  let libQuery = "";
  let cloudStyle = loadCloudStyle();
  let spiralRaf = 0;

  function scheduleSpiralLayout() {
    if (cloudStyle !== "spiral") return;
    if (spiralRaf) cancelAnimationFrame(spiralRaf);
    spiralRaf = requestAnimationFrame(() => {
      spiralRaf = 0;
      const cloudEl = elLibrary.querySelector(".tag-cloud.is-spiral");
      if (cloudEl) layoutSpiralCloud(cloudEl);
    });
  }
  window.addEventListener("resize", scheduleSpiralLayout);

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
      onHideLibrary();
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
        : "Интерактивные текстовые квесты URQ. Прогресс сохраняется автоматически и синхронизируется с чат-ботом. Свой файл (.qst, .qsz, .zip, .rar) можно прислать боту в чат.";
      hero.append(hTitle, hDesc);
      frag.appendChild(hero);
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

          const modeBar = document.createElement("div");
          modeBar.className = "cloud-modes";
          modeBar.setAttribute("aria-label", "Вид облака тегов");
          for (const st of CLOUD_STYLES) {
            const mb = document.createElement("button");
            mb.type = "button";
            mb.className = "cloud-mode-btn" + (cloudStyle === st.id ? " active" : "");
            mb.textContent = st.short;
            mb.title = st.title;
            mb.setAttribute("aria-pressed", String(cloudStyle === st.id));
            mb.addEventListener("click", () => {
              if (cloudStyle === st.id) return;
              cloudStyle = st.id;
              saveCloudStyle(st.id);
              render();
            });
            modeBar.appendChild(mb);
          }
          cloudHead.appendChild(modeBar);
          cloudWrap.appendChild(cloudHead);

          const cloud = document.createElement("div");
          cloud.className = `tag-cloud is-${cloudStyle}`;

          const orderedItems = cloudStyle === "spiral"
            ? [...counts].sort((a, b) => b.count - a.count)
            : buildOrganicCloudOrder(counts);

          for (let i = 0; i < orderedItems.length; ++i) {
            const item = orderedItems[i];
            const c = item.cat;
            const norm = (item.count - minC) / spanC;
            const w = Math.sqrt(norm);
            const p = document.createElement("button");
            p.type = "button";
            p.className = "cloud-tag" + (c.cycle ? " is-cycle" : "") + (libCat === c.id ? " active" : "");

            if (cloudStyle === "silhouette") {
              p.style.fontSize = `${(0.8 + w * 0.78).toFixed(2)}em`;
              p.style.fontWeight = w > 0.65 ? "700" : w > 0.35 ? "600" : "400";
              if (libCat !== c.id) p.style.opacity = `${(0.64 + w * 0.36).toFixed(2)}`;
              const jitter = ((i % 3) - 1) * 2;
              if (jitter) p.style.transform = `translateY(${jitter}px)`;
            } else if (cloudStyle === "spiral") {
              p.style.fontSize = `${(0.82 + w * 0.76).toFixed(2)}em`;
              p.style.fontWeight = w > 0.6 ? "700" : w > 0.3 ? "600" : "400";
              if (libCat !== c.id) p.style.opacity = `${(0.66 + w * 0.34).toFixed(2)}`;
            } else {
              p.style.fontSize = `${(0.82 + w * 0.38).toFixed(2)}em`;
              p.style.fontWeight = w > 0.55 ? "600" : "500";
              if (libCat !== c.id) p.style.opacity = `${(0.76 + w * 0.24).toFixed(2)}`;
            }

            const lbl = document.createElement("span");
            lbl.textContent = shortCatLabel(c);
            const cnt = document.createElement(cloudStyle === "pills" ? "span" : "sup");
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
    if (cloudStyle === "spiral") {
      scheduleSpiralLayout();
    }
    if (keepSearchFocus && searchEl) {
      searchEl.focus();
      if (typeof selPos === "number") {
        try { searchEl.setSelectionRange(selPos, selPos); } catch { /* ignore */ }
      }
    }
  }

  return { render, listRecentGames, filterByQuery, filterByCat };
}

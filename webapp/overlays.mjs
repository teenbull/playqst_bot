/**
 * Оверлеи и элементы управления Mini App:
 * модальные окна (%-меню, инвентарь, меню игры/финала с отзывом),
 * центральная пилюля (тап = модалка, длинное нажатие = скрытые иконки) и меню ≡.
 */

import { primaryScreenLoc, resolveFontFamilyCss } from "./logic.mjs";

const LONG_PRESS_MS = 440;
const LONG_PRESS_MOVE_PX = 10;

export function createOverlaysController({
  elTopBar,
  elStage,
  elLog,
  elBackdrop,
  elSheet,
  elSheetTitle,
  elSheetSub,
  elSheetBody,
  elSheetClose,
  elFab,
  elFabMenu,
  elMiClip,
  elEndBtn,
  elInvBtn,
  tg,
  tgInitData,
  isApiMode,
  isAuthed = null,
  apiHeaders,
  getCurGame,
  getCurScreen,
  getCurInv,
  getCurEnding,
  getCurTurn,
  getCurQuestSha,
  getClientRunKey = null,
  onEnsureCustomFont = null,
  hasSession,
  isLibraryOpen,
  getScrollTarget = null,
  getPrefs,
  onThemeCycle,
  onFontDelta,
  onFontReset = null,
  onToggleTopBar,
  onToggleBottomBar = null,
  onToggleAutofit,
  onToggleFitScale = null,
  onToggleResetView = null,
  onToggleIndent,
  onToggleHotkeys = null,
  onToggleFocusFirst = null,
  onToggleJoin = null,
  onCycleDecorMode,
  onSetSkinScale = null,
  onCycleBtnLayout = null,
  onToggleClip,
  onToggleFullscreen = null,
  onOpenSlots = null,
  onOpenAuth = null,
  onRestart,
  onShowLibrary,
  onStartGame,
  onPrepareGameSwitch,
  resolveNextGame,
  getGameDoneState,
  toggleGameDone,
  doStep,
  onSyncBackButton,
  onToolsChange,
}) {
  let sheetKind = "";
  let endingAwake = false;
  let endingNudgeDismissed = false;
  let endingNudgeTimer = null;
  let endingNudgeClearTimer = null;
  let endingCheckTimer = null;
  let pillTapTimer = null;
  let pendingQuoteText = "";
  let toolsOpen = false;

  function flashPillTap() {
    if (!elEndBtn) return;
    elEndBtn.classList.remove("is-tapped");
    void elEndBtn.offsetWidth;
    elEndBtn.classList.add("is-tapped");
    if (pillTapTimer) clearTimeout(pillTapTimer);
    pillTapTimer = setTimeout(() => {
      pillTapTimer = null;
      elEndBtn?.classList.remove("is-tapped");
    }, 320);
  }

  let longPressTimer = null;
  let longPressFired = false;
  let pressStartX = 0;
  let pressStartY = 0;

  function getSheetKind() {
    return sheetKind;
  }

  function isToolsOpen() {
    return toolsOpen;
  }

  function setToolsOpen(next) {
    const val = Boolean(next);
    if (toolsOpen === val) {
      elEndBtn?.classList.toggle("is-tools-open", toolsOpen);
      return;
    }
    toolsOpen = val;
    elEndBtn?.classList.toggle("is-tools-open", toolsOpen);
    onToolsChange?.(toolsOpen);
  }

  function toggleTools() {
    setToolsOpen(!toolsOpen);
  }

  let fabReturnFocusEl = null;

  function getFabMenuButtons() {
    if (!elFabMenu) return [];
    return Array.from(elFabMenu.querySelectorAll("button[data-act]")).filter(
      (b) => !b.disabled && !b.classList.contains("hidden") && !b.closest(".hidden")
    );
  }

  function closeFabMenu(restoreFocus = false) {
    const prevEl = fabReturnFocusEl;
    fabReturnFocusEl = null;
    const wasInside = Boolean(elFabMenu && document.activeElement && elFabMenu.contains(document.activeElement));
    elFabMenu?.classList.add("hidden");
    elFab?.setAttribute("aria-expanded", "false");
    if (restoreFocus && wasInside && prevEl && prevEl.isConnected && !prevEl.closest?.(".hidden")) {
      try {
        prevEl.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }

  function toggleFabMenu(fromKeyboard = false) {
    if (!elFabMenu) return false;
    const willOpen = elFabMenu.classList.contains("hidden");
    if (!willOpen) {
      closeFabMenu(true);
      return false;
    }
    const ae = document.activeElement;
    fabReturnFocusEl = (ae && typeof ae.focus === "function" && !elFabMenu.contains(ae)) ? ae : null;
    elFabMenu.classList.remove("hidden");
    syncClipMenuItem();
    elFab?.setAttribute("aria-expanded", "true");
    const target = fromKeyboard ? (getFabMenuButtons()[0] || elFabMenu) : elFabMenu;
    if (target) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  function moveFabMenuFocus(dir) {
    const btns = getFabMenuButtons();
    if (!btns.length) return;
    const curIdx = btns.indexOf(document.activeElement);
    if (curIdx < 0) {
      const startLast = dir === "up" || dir === "left" || dir === "end";
      btns[startLast ? btns.length - 1 : 0].focus({ preventScroll: true });
      return;
    }
    if (dir === "home") {
      btns[0].focus({ preventScroll: true });
      return;
    }
    if (dir === "end") {
      btns[btns.length - 1].focus({ preventScroll: true });
      return;
    }
    if (dir === "left" || dir === "right") {
      const step = dir === "right" ? 1 : -1;
      btns[(curIdx + step + btns.length) % btns.length].focus({ preventScroll: true });
      return;
    }
    const rects = btns.map((b) => b.getBoundingClientRect());
    const hasLayout = rects.some((r) => r.width > 0 || r.height > 0);
    if (!hasLayout) {
      const step = dir === "down" ? 1 : -1;
      btns[(curIdx + step + btns.length) % btns.length].focus({ preventScroll: true });
      return;
    }
    const rows = [];
    for (let i = 0; i < btns.length; ++i) {
      const top = rects[i].top;
      let row = rows.find((r) => Math.abs(r.top - top) <= 8);
      if (!row) {
        row = { top, items: [] };
        rows.push(row);
      }
      row.items.push({ btn: btns[i], cx: rects[i].left + rects[i].width / 2 });
    }
    const curRowIdx = rows.findIndex((r) => r.items.some((it) => it.btn === btns[curIdx]));
    if (curRowIdx < 0) return;
    const curCx = rects[curIdx].left + rects[curIdx].width / 2;
    const targetRow = rows[(curRowIdx + (dir === "down" ? 1 : -1) + rows.length) % rows.length];
    let best = targetRow.items[0];
    let bestDist = Math.abs(best.cx - curCx);
    for (const it of targetRow.items) {
      const d = Math.abs(it.cx - curCx);
      if (d < bestDist) {
        best = it;
        bestDist = d;
      }
    }
    best.btn.focus({ preventScroll: true });
  }

  function stopEndingNudge() {
    if (endingNudgeTimer) {
      clearInterval(endingNudgeTimer);
      endingNudgeTimer = null;
    }
    if (endingNudgeClearTimer) {
      clearTimeout(endingNudgeClearTimer);
      endingNudgeClearTimer = null;
    }
    if (endingCheckTimer) {
      clearTimeout(endingCheckTimer);
      endingCheckTimer = null;
    }
    elEndBtn?.classList.remove("is-nudging");
  }

  function resetEndingNotice() {
    endingAwake = false;
    endingNudgeDismissed = false;
    stopEndingNudge();
    elEndBtn?.classList.remove("is-ending-awake");
  }

  function resetPill() {
    resetEndingNotice();
    if (elEndBtn) {
      elEndBtn.classList.remove("is-shown", "is-nudging", "is-tools-open");
      elEndBtn.setAttribute("aria-hidden", "true");
      elEndBtn.tabIndex = -1;
    }
  }

  function isStageAtBottom() {
    const scroller = typeof getScrollTarget === "function" ? getScrollTarget() : elStage;
    if (!scroller) return true;
    return (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) <= 48;
  }

  function triggerEndingNudgeOnce() {
    if (!elEndBtn || !getCurEnding() || isLibraryOpen() || sheetKind || endingNudgeDismissed || !isStageAtBottom()) {
      return;
    }
    elEndBtn.classList.remove("is-nudging");
    void elEndBtn.offsetWidth;
    elEndBtn.classList.add("is-nudging");
    if (endingNudgeClearTimer) clearTimeout(endingNudgeClearTimer);
    endingNudgeClearTimer = setTimeout(() => {
      endingNudgeClearTimer = null;
      elEndBtn?.classList.remove("is-nudging");
    }, 550);
  }

  function startEndingNudgeLoop() {
    if (endingNudgeTimer || endingNudgeDismissed) return;
    endingNudgeTimer = setInterval(() => {
      if (!getCurEnding() || isLibraryOpen() || endingNudgeDismissed || !endingAwake) {
        stopEndingNudge();
        return;
      }
      if (!sheetKind && isStageAtBottom()) {
        triggerEndingNudgeOnce();
      }
    }, 5600);
  }

  function syncGamePillUI() {
    if (!elEndBtn) return;
    const visible = !isLibraryOpen() && hasSession() && Boolean(getCurGame());
    elEndBtn.classList.toggle("is-shown", visible);
    elEndBtn.classList.toggle("is-tools-open", visible && toolsOpen);
    elEndBtn.setAttribute("aria-hidden", visible ? "false" : "true");
    elEndBtn.tabIndex = visible ? 0 : -1;

    if (!visible) {
      endingAwake = false;
      elEndBtn.classList.remove("is-ending-awake", "is-nudging");
      stopEndingNudge();
      return;
    }

    const shouldAwake = Boolean(getCurEnding()) && isStageAtBottom();
    if (shouldAwake) {
      if (!endingAwake) {
        endingAwake = true;
        elEndBtn.classList.add("is-ending-awake");
      }
      elEndBtn.title = "Конец игры — тап: меню, удержание: панель иконок";
      elEndBtn.setAttribute("aria-label", "Конец игры — открыть действия и отзыв");
      if (!endingNudgeDismissed && !sheetKind) {
        startEndingNudgeLoop();
      }
    } else {
      if (endingAwake) {
        endingAwake = false;
        elEndBtn.classList.remove("is-ending-awake");
      }
      stopEndingNudge();
      elEndBtn.title = "Тап: меню игры · удержание: скрытые иконки";
      elEndBtn.setAttribute("aria-label", "Меню игры: статус, отзыв, действия");
    }
  }

  function onEndingTransition(prevEnd, isEnd) {
    if (isEnd && !prevEnd) {
      endingAwake = false;
      endingNudgeDismissed = false;
      if (endingCheckTimer) clearTimeout(endingCheckTimer);
      endingCheckTimer = setTimeout(() => {
        endingCheckTimer = null;
        syncGamePillUI();
      }, 320);
    } else if (!isEnd && prevEnd) {
      endingAwake = false;
      endingNudgeDismissed = false;
      stopEndingNudge();
    }
  }

  function readLogSelection() {
    try {
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return "";
      const inLog =
        (sel.anchorNode && elLog.contains(sel.anchorNode)) ||
        (sel.focusNode && elLog.contains(sel.focusNode));
      if (!inLog) return "";
      const raw = String(sel.toString() || "")
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
      return raw.slice(0, 600);
    } catch {
      return "";
    }
  }

  function openSheet(title, contentEl, onClose = null, kind = "sys", subtitle = "") {
    closeFabMenu();
    sheetKind = kind;
    elSheet.classList.toggle("is-game-sheet", kind === "menu" || kind === "inv");
    elSheetTitle.textContent = title;
    if (elSheetSub) {
      const curGame = getCurGame();
      const autoSub = (kind === "endmenu" && curGame)
        ? (curGame.author || (curGame.isUserUpload ? (curGame.origName || "") : ""))
        : "";
      const subText = String(subtitle || autoSub || "").trim();
      elSheetSub.textContent = subText;
      elSheetSub.classList.toggle("hidden", !subText);
    }
    elSheetBody.innerHTML = "";
    elSheetBody.appendChild(contentEl);
    elSheet._onClose = onClose;
    elBackdrop.classList.remove("hidden");
    elSheet.classList.remove("hidden");
    onSyncBackButton?.();
  }

  function closeSheet(invokeHook = false) {
    const cb = elSheet._onClose;
    elSheet._onClose = null;
    sheetKind = "";
    elBackdrop.classList.add("hidden");
    elSheet.classList.add("hidden");
    onSyncBackButton?.();
    if (invokeHook && typeof cb === "function") cb();
  }

  function openChoiceMenu(screen) {
    const frag = document.createDocumentFragment();
    const items = (screen.menu_items || []).filter((m) => !m.is_phantom);
    const mAlign = screen?.ui?.bmenu_align || screen?.ui?.lmenu_align || "";
    const mFont = screen?.ui?.menu_font ? resolveFontFamilyCss(screen.ui.menu_font) : null;
    if (mFont?.loadFile && mFont?.familyId) {
      onEnsureCustomFont?.(mFont.familyId, mFont.loadFile);
    }
    for (const it of items) {
      const btn = document.createElement("button");
      btn.className = "u-btn";
      btn.type = "button";
      btn.textContent = it.text;
      if (mAlign === "center" || mAlign === "right" || mAlign === "left") {
        btn.style.justifyContent = mAlign === "center" ? "center" : (mAlign === "right" ? "flex-end" : "flex-start");
        btn.style.textAlign = mAlign;
      }
      if (mFont?.cssFamily) {
        btn.style.fontFamily = mFont.cssFamily;
      }
      const isSub = Boolean(it.is_menu);
      btn.addEventListener("click", () =>
        doStep((s) => s.action(it.action_id, it.text), {
          echoText: isSub ? "" : it.text,
          isUserMove: !isSub,
          isMenuOp: isSub,
          auditType: "menu",
          actionText: it.text || "",
          actionArg: it.action_id || "",
        })
      );
      frag.appendChild(btn);
    }
    openSheet(
      screen.menu_title || "Выбор",
      frag,
      () => {
        if (getCurScreen()?.state === "menu") {
          doStep((s) => s.cancelMenu(), { isMenuOp: true, auditType: "mcancel" });
        }
      },
      "menu"
    );
  }

  function openInventory() {
    const curInv = getCurInv() || { items: [], global_actions: [] };
    const frag = document.createDocumentFragment();
    const items = curInv.items || [];
    const globals = curInv.global_actions || [];
    if (!items.length && !globals.length) {
      const p = document.createElement("div");
      p.textContent = "Инвентарь пуст.";
      frag.appendChild(p);
    } else {
      for (const ga of globals) {
        const btn = document.createElement("button");
        btn.className = "u-btn";
        btn.type = "button";
        btn.textContent = ga.name || "Действие";
        btn.addEventListener("click", () =>
          doStep((s) => s.invUse(ga.label_idx), {
            echoText: ga.name || "",
            isUserMove: true,
            auditType: "inv",
            actionText: ga.name || "",
            actionArg: String(ga.label_idx),
          })
        );
        frag.appendChild(btn);
      }
      for (const it of items) {
        const card = document.createElement("div");
        card.className = "inv-item";
        const name = document.createElement("div");
        name.className = "inv-name";
        const disp = it.display_name || it.name || "Предмет";
        const qty = Number(it.amount ?? 1);
        name.textContent = qty > 1 && !disp.includes(`(${qty})`) ? `${disp} ×${qty}` : disp;
        card.appendChild(name);
        if (it.actions && it.actions.length) {
          const acts = document.createElement("div");
          acts.className = "inv-acts";
          for (const a of it.actions) {
            const btn = document.createElement("button");
            btn.className = "u-btn";
            btn.type = "button";
            btn.textContent = a.name || "Использовать";
            btn.addEventListener("click", () =>
              doStep((s) => s.invUse(a.label_idx), {
                echoText: `${disp}: ${a.name || ""}`,
                isUserMove: true,
                auditType: "inv",
                actionText: `${disp}: ${a.name || ""}`,
                actionArg: String(a.label_idx),
              })
            );
            acts.appendChild(btn);
          }
          card.appendChild(acts);
        }
        frag.appendChild(card);
      }
    }
    const invTitle = String(getCurScreen()?.ui?.inv_name || "").trim() || "Инвентарь";
    openSheet(invTitle, frag, null, "inv");
  }

  function openEndingMenu(ending, { quote = "" } = {}) {
    const curGame = getCurGame();
    if (!curGame) return;
    const cleanQuote = String(quote || "").trim();
    const frag = document.createDocumentFragment();

    if (ending?.hook?.message) {
      const p = document.createElement("p");
      p.className = "u-end-msg";
      p.textContent = ending.hook.message;
      frag.appendChild(p);
    }

    if (!curGame.isUserUpload) {
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "done-toggle";

      const left = document.createElement("span");
      left.className = "done-toggle-left";
      const badge = document.createElement("span");
      badge.className = "done-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.textContent = "✓";
      const lbl = document.createElement("span");
      left.append(badge, lbl);

      const hint = document.createElement("span");
      hint.className = "done-toggle-hint";
      doneBtn.append(left, hint);

      const syncDoneRow = () => {
        const st = getGameDoneState(curGame);
        doneBtn.classList.toggle("is-done", st === "user");
        doneBtn.classList.toggle("is-auto", st === "auto");
        doneBtn.setAttribute("aria-pressed", st === "user" ? "true" : "false");
        lbl.textContent = st === "user" ? "Игра пройдена" : "Отметить пройденной";
        hint.textContent = st === "user" ? "снять" : (st === "auto" ? "авто" : "");
      };
      syncDoneRow();
      doneBtn.addEventListener("click", () => {
        toggleGameDone(curGame);
        syncDoneRow();
      });
      frag.appendChild(doneBtn);
    }

    const navRow = document.createElement("div");
    navRow.className = "sheet-row-2";

    const bRest = document.createElement("button");
    bRest.className = "u-btn u-btn-block";
    bRest.type = "button";
    bRest.textContent = "Заново";
    bRest.addEventListener("click", () => {
      closeSheet();
      onRestart?.();
    });

    const bLib = document.createElement("button");
    bLib.className = "u-btn u-btn-block";
    bLib.type = "button";
    bLib.textContent = "Игры";
    bLib.addEventListener("click", () => {
      closeSheet();
      onShowLibrary?.();
    });

    navRow.append(bRest, bLib);
    frag.appendChild(navRow);

    const nextGame = ending ? resolveNextGame(curGame, ending) : null;
    if (nextGame && (isApiMode() || nextGame.file)) {
      const bNext = document.createElement("button");
      bNext.className = "u-btn u-btn-block u-btn-primary";
      bNext.type = "button";
      bNext.textContent = `Далее: «${nextGame.title}» →`;
      bNext.addEventListener("click", () => {
        closeSheet();
        onPrepareGameSwitch?.();
        onStartGame(nextGame);
      });
      frag.appendChild(bNext);
    }

    const fbBox = document.createElement("div");
    fbBox.className = "fb-box";

    const fbToggle = document.createElement("button");
    fbToggle.type = "button";
    fbToggle.className = "fb-toggle";
    fbToggle.setAttribute("aria-expanded", "false");
    const fbTglLbl = document.createElement("span");
    fbTglLbl.textContent = "Отзыв автору / опечатка или баг";
    const fbChev = document.createElement("span");
    fbChev.className = "fb-chev";
    fbChev.textContent = "▾";
    fbToggle.append(fbTglLbl, fbChev);

    const fbDrawer = document.createElement("div");
    fbDrawer.className = "fb-drawer";
    const fbInner = document.createElement("form");
    fbInner.className = "fb-drawer-inner";

    const kindDefs = [
      { id: "comment", label: "Отзыв", ph: "Поделитесь впечатлениями — автор увидит заметку…" },
      { id: "typo", label: "Опечатка", ph: "Укажите фразу с опечаткой или неточностью…" },
      { id: "bug", label: "Баг", ph: "Опишите, что пошло не так — локация приложится автоматически…" },
    ];
    let curKind = cleanQuote ? "typo" : (ending ? "comment" : "bug");

    const kindsRow = document.createElement("div");
    kindsRow.className = "fb-kinds";
    const kindBtns = [];

    const ta = document.createElement("textarea");
    ta.className = "fb-input";
    ta.rows = 3;
    ta.maxLength = 2000;

    const syncKinds = () => {
      for (const kb of kindBtns) {
        kb.el.classList.toggle("is-active", kb.def.id === curKind);
      }
      const activeDef = kindDefs.find((d) => d.id === curKind) || kindDefs[0];
      ta.placeholder = activeDef.ph;
    };

    for (const kd of kindDefs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "fb-kind";
      b.textContent = kd.label;
      b.addEventListener("click", () => {
        curKind = kd.id;
        syncKinds();
        ta.focus();
      });
      kindsRow.appendChild(b);
      kindBtns.push({ def: kd, el: b });
    }
    syncKinds();

    const curScreen = getCurScreen();
    const curTurn = getCurTurn();
    const fbFoot = document.createElement("div");
    fbFoot.className = "fb-foot";
    const locName = primaryScreenLoc(curScreen);
    const fbMeta = document.createElement("span");
    fbMeta.className = "fb-meta";
    fbMeta.textContent = [locName ? `:${locName}` : "", curTurn ? `ход ${curTurn}` : ""].filter(Boolean).join(" · ");

    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "u-btn u-btn-sm u-btn-primary";
    sendBtn.textContent = "Отправить";
    sendBtn.disabled = true;

    fbFoot.append(fbMeta, sendBtn);

    const fbStatus = document.createElement("div");
    fbStatus.className = "fb-status";

    ta.addEventListener("input", () => {
      sendBtn.disabled = !ta.value.trim();
      if (fbStatus.classList.contains("is-err")) {
        fbStatus.textContent = "";
        fbStatus.className = "fb-status";
      }
    });
    ta.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") return;
      ev.stopPropagation();
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter" && !sendBtn.disabled) {
        ev.preventDefault();
        fbInner.requestSubmit();
      }
    });

    const canSendFeedback = () =>
      isApiMode() && (typeof isAuthed === "function" ? Boolean(isAuthed()) : Boolean(tgInitData));

    if (isApiMode() && !canSendFeedback() && onOpenAuth) {
      const authRow = document.createElement("div");
      authRow.className = "fb-auth-row";
      const note = document.createElement("span");
      note.textContent = "Войдите через Telegram, чтобы отправить отзыв.";
      const loginBtn = document.createElement("button");
      loginBtn.type = "button";
      loginBtn.className = "u-btn u-btn-sm";
      loginBtn.textContent = "Войти";
      loginBtn.addEventListener("click", () => {
        closeSheet();
        onOpenAuth();
      });
      authRow.append(note, loginBtn);
      fbInner.appendChild(authRow);
    }

    fbInner.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const txt = ta.value.trim();
      if (!txt) return;
      if (!canSendFeedback()) {
        if (isApiMode() && onOpenAuth) {
          fbStatus.textContent = "Чтобы отправить отзыв, войдите через Telegram.";
          fbStatus.className = "fb-status is-err";
        } else {
          fbStatus.textContent = "Отправка отзывов работает при подключении к серверу.";
          fbStatus.className = "fb-status is-err";
        }
        return;
      }
      sendBtn.disabled = true;
      fbStatus.textContent = "Отправляю…";
      fbStatus.className = "fb-status";
      try {
        const snapScreen = getCurScreen();
        const res = await fetch("./api/feedback", {
          method: "POST",
          headers: apiHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            questId: curGame.id,
            kind: curKind,
            text: txt,
            loc: locName,
            turn: getCurTurn(),
            visitedLocs: Array.isArray(snapScreen?.visited_locs) ? snapScreen.visited_locs : [],
            quest_sha256: getCurQuestSha(),
            client_run_key: typeof getClientRunKey === "function" ? String(getClientRunKey() || "") : "",
            screen_json: JSON.stringify(snapScreen || null),
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        ta.value = "";
        sendBtn.disabled = true;
        fbStatus.textContent = curKind === "bug"
          ? "✓ Багрепорт отправлен, спасибо!"
          : "✓ Заметка записана, спасибо!";
        fbStatus.className = "fb-status is-ok";
      } catch (err) {
        sendBtn.disabled = !ta.value.trim();
        fbStatus.textContent = `Не удалось отправить: ${err?.message || "ошибка сети"}`;
        fbStatus.className = "fb-status is-err";
      }
    });

    fbInner.append(kindsRow, ta, fbFoot, fbStatus);
    fbDrawer.appendChild(fbInner);

    fbToggle.addEventListener("click", () => {
      const open = fbBox.classList.toggle("is-open");
      fbToggle.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        setTimeout(() => ta.focus(), 140);
      }
    });

    if (cleanQuote) {
      const quoted = cleanQuote.split("\n").map((line) => `> ${line}`).join("\n");
      ta.value = `${quoted}\n\n`;
      sendBtn.disabled = false;
      fbBox.classList.add("is-open");
      fbToggle.setAttribute("aria-expanded", "true");
    }

    fbBox.append(fbToggle, fbDrawer);
    frag.appendChild(fbBox);

    const sheetTitle = curGame.title || "Игра";
    openSheet(sheetTitle, frag, null, "endmenu");

    if (cleanQuote) {
      requestAnimationFrame(() => {
        ta.focus();
        try {
          const endPos = ta.value.length;
          ta.setSelectionRange(endPos, endPos);
        } catch {
          /* ignore */
        }
      });
    }
  }

  function openSlotsSheet({ listSlots, onSaveSlot, onLoadSlot }) {
    const curGame = getCurGame();
    if (!curGame || !hasSession()) return;
    const frag = document.createDocumentFragment();
    const list = document.createElement("div");
    list.className = "slot-list";
    const rows = typeof listSlots === "function" ? listSlots() : [];
    for (const item of rows) {
      const row = document.createElement("div");
      row.className = "slot-row";

      const info = document.createElement("div");
      info.className = "slot-info";
      const num = document.createElement("div");
      num.className = "slot-num";
      num.textContent = `Слот ${item.slot}`;
      const desc = document.createElement("div");
      desc.className = "slot-desc" + (item.occupied ? "" : " is-empty");
      desc.textContent = item.occupied ? (item.desc || "Сохранено") : "Пусто";
      info.append(num, desc);

      const acts = document.createElement("div");
      acts.className = "slot-acts";

      const bSave = document.createElement("button");
      bSave.type = "button";
      bSave.className = "u-btn u-btn-sm";
      bSave.textContent = "Сохр.";
      bSave.addEventListener("click", () => {
        if (onSaveSlot?.(item.slot)) {
          openSlotsSheet({ listSlots, onSaveSlot, onLoadSlot });
        }
      });
      acts.appendChild(bSave);

      if (item.occupied) {
        const bLoad = document.createElement("button");
        bLoad.type = "button";
        bLoad.className = "u-btn u-btn-sm u-btn-primary";
        bLoad.textContent = "Загр.";
        bLoad.addEventListener("click", () => {
          closeSheet();
          onLoadSlot?.(item.slot);
        });
        acts.appendChild(bLoad);
      }

      row.append(info, acts);
      list.appendChild(row);
    }
    frag.appendChild(list);
    openSheet("Сохранения", frag, null, "slots", curGame.title || "");
  }

  function hasOverflowingUnbrokenLines() {
    if (isLibraryOpen() || !elLog) return false;
    const lines = elLog.querySelectorAll(".u-line:not(.u-has-links)");
    if (!lines.length) return false;
    const candidates = [];
    for (const ln of lines) {
      if (ln.closest(".u-overflow-wrap.is-overflow")) continue;
      if (/\S{16,}/.test(ln.textContent || "")) candidates.push(ln);
    }
    if (!candidates.length) return false;
    const htmlEl = document.documentElement;
    const wasClipped = htmlEl.classList.contains("clip-long");
    if (!wasClipped) htmlEl.classList.add("clip-long");
    let found = false;
    for (const ln of candidates) {
      if (ln.scrollWidth > ln.clientWidth + 2) {
        found = true;
        break;
      }
    }
    if (!wasClipped) htmlEl.classList.remove("clip-long");
    return found;
  }

  function syncClipMenuItem() {
    if (!elMiClip) return;
    const show = hasOverflowingUnbrokenLines();
    elMiClip.classList.toggle("hidden", !show);
    const on = Boolean(getPrefs()?.clipLong);
    elMiClip.classList.toggle("is-on", on);
    elMiClip.setAttribute("aria-pressed", on ? "true" : "false");
  }

  function cancelLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  elEndBtn?.addEventListener("contextmenu", (ev) => ev.preventDefault());

  elEndBtn?.addEventListener("pointerdown", (ev) => {
    if (ev.button && ev.button !== 0) return;
    pendingQuoteText = readLogSelection();
    longPressFired = false;
    pressStartX = ev.clientX || 0;
    pressStartY = ev.clientY || 0;
    cancelLongPress();
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!getCurGame() || !hasSession() || isLibraryOpen()) return;
      longPressFired = true;
      pendingQuoteText = "";
      toggleTools();
      flashPillTap();
      elEndBtn?.blur?.();
      try {
        tg?.HapticFeedback?.impactOccurred?.("light");
      } catch {
        /* ignore */
      }
    }, LONG_PRESS_MS);
  });

  elEndBtn?.addEventListener("pointermove", (ev) => {
    if (!longPressTimer) return;
    const dx = (ev.clientX || 0) - pressStartX;
    const dy = (ev.clientY || 0) - pressStartY;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) {
      cancelLongPress();
    }
  });

  elEndBtn?.addEventListener("pointerup", cancelLongPress);
  elEndBtn?.addEventListener("pointercancel", cancelLongPress);
  elEndBtn?.addEventListener("pointerleave", cancelLongPress);

  function openGameModalFromTrigger() {
    if (!getCurGame() || !hasSession() || isLibraryOpen()) return;
    const quote = pendingQuoteText || readLogSelection();
    pendingQuoteText = "";
    if (quote) {
      try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* ignore */ }
    }
    if (getCurEnding()) {
      endingNudgeDismissed = true;
      stopEndingNudge();
    }
    closeFabMenu();
    openEndingMenu(getCurEnding(), { quote });
  }

  elEndBtn?.addEventListener("click", () => {
    cancelLongPress();
    elEndBtn?.blur?.();
    if (longPressFired) {
      longPressFired = false;
      return;
    }
    flashPillTap();
    openGameModalFromTrigger();
  });

  elTopBar?.addEventListener("pointerdown", () => {
    pendingQuoteText = readLogSelection();
  });

  elTopBar?.addEventListener("click", () => {
    openGameModalFromTrigger();
  });

  const onScrollCheckEnding = () => {
    if (getCurEnding() && !isLibraryOpen()) {
      syncGamePillUI();
    }
  };
  elStage?.addEventListener("scroll", onScrollCheckEnding, { passive: true });
  elLog?.addEventListener("scroll", onScrollCheckEnding, { passive: true });

  elFab?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleFabMenu(false);
  });

  document.addEventListener("click", (ev) => {
    if (elFabMenu && !elFabMenu.classList.contains("hidden") && !elFabMenu.contains(ev.target) && ev.target !== elFab) {
      closeFabMenu();
    }
  });

  elInvBtn?.addEventListener("click", () => {
    closeFabMenu();
    openInventory();
  });

  elFabMenu?.addEventListener("keydown", (ev) => {
    if (elFabMenu.classList.contains("hidden")) return;
    if (ev.key === "ArrowRight") {
      ev.preventDefault();
      moveFabMenuFocus("right");
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      moveFabMenuFocus("left");
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      moveFabMenuFocus("down");
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      moveFabMenuFocus("up");
    } else if (ev.key === "Home") {
      ev.preventDefault();
      moveFabMenuFocus("home");
    } else if (ev.key === "End") {
      ev.preventDefault();
      moveFabMenuFocus("end");
    } else if (ev.key === "Tab") {
      ev.preventDefault();
      moveFabMenuFocus(ev.shiftKey ? "left" : "right");
    }
  });

  elFabMenu?.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    if (act === "theme") {
      onThemeCycle?.();
    } else if (act === "font-dec") {
      onFontDelta?.(-0.1);
    } else if (act === "font-reset") {
      onFontReset?.();
    } else if (act === "font-inc") {
      onFontDelta?.(0.1);
    } else if (act === "topbar") {
      onToggleTopBar?.();
    } else if (act === "bar") {
      onToggleBottomBar?.();
    } else if (act === "autofit") {
      onToggleAutofit?.();
    } else if (act === "fit11") {
      onToggleFitScale?.();
    } else if (act === "reset-view") {
      onToggleResetView?.();
    } else if (act === "indent") {
      onToggleIndent?.();
    } else if (act === "hotkeys") {
      onToggleHotkeys?.();
    } else if (act === "focus-first") {
      onToggleFocusFirst?.();
    } else if (act === "join") {
      onToggleJoin?.();
    } else if (act === "decor") {
      onCycleDecorMode?.();
    } else if (act === "scale-fit") {
      onSetSkinScale?.("fit");
    } else if (act === "scale-fit-w") {
      onSetSkinScale?.("fit-w");
    } else if (act === "scale-fit-h") {
      onSetSkinScale?.("fit-h");
    } else if (act === "scale-canvas") {
      onSetSkinScale?.("canvas");
    } else if (act === "btnlayout") {
      onCycleBtnLayout?.();
    } else if (act === "clip") {
      onToggleClip?.();
    } else if (act === "fullscreen") {
      onToggleFullscreen?.();
    } else if (act === "slots") {
      closeFabMenu();
      onOpenSlots?.();
    } else if (act === "restart") {
      closeFabMenu();
      onRestart?.();
    } else if (act === "games") {
      onShowLibrary?.();
    }
  });

  elBackdrop?.addEventListener("click", () => closeSheet(true));
  elSheetClose?.addEventListener("click", () => closeSheet(true));

  return {
    getSheetKind,
    isToolsOpen,
    setToolsOpen,
    toggleTools,
    closeFabMenu,
    toggleFabMenu,
    openSheet,
    closeSheet,
    openChoiceMenu,
    openInventory,
    openEndingMenu,
    openSlotsSheet,
    syncGamePillUI,
    onEndingTransition,
    stopEndingNudge,
    resetEndingNotice,
    resetPill,
    syncClipMenuItem,
  };
}

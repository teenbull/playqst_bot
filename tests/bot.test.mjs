import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = process.env.BOT_ROOT_DIR || path.resolve(__dirname, "..");
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "playqst_unit_"));

process.env.BOT_ROOT_DIR = ROOT_DIR;
process.env.DATA_DIR = TMP_DATA;
process.env.GAMES_DIR = path.join(ROOT_DIR, "games");
process.env.BOT_CONFIG_PATH = path.join(ROOT_DIR, "config.json");

const botApp = await import(pathToFileURL(path.join(ROOT_DIR, "bot_app.mjs")).href);
const botRender = await import(pathToFileURL(path.join(ROOT_DIR, "bot_render.mjs")).href);
const botCatalog = await import(pathToFileURL(path.join(ROOT_DIR, "bot_catalog.mjs")).href);
const botUploads = await import(pathToFileURL(path.join(ROOT_DIR, "bot_uploads.mjs")).href);
const botImport = await import(pathToFileURL(path.join(ROOT_DIR, "bot_import.mjs")).href);
const botAudit = await import(pathToFileURL(path.join(ROOT_DIR, "bot_audit.mjs")).href);
const botMiniApp = await import(pathToFileURL(path.join(ROOT_DIR, "bot_miniapp.mjs")).href);
const webappLogic = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "logic.mjs")).href);
const webappStorage = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "storage.mjs")).href);

after(() => {
  try {
    botApp.closeAll();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("renderScreenHtml", () => {
  it("renders textmarkup=1 segments, groups inline links, and escapes attributes", () => {
    const cfg = botUploads.DEFAULT_CONFIG;
    const screen = {
      state: "end",
      segments: [
        { text: "Привет ", fmt: 1 },
        { text: "мир", fmt: 2 },
        { text: " x", fmt: 0 },
        { text: "2", fmt: 32 },
        { text: " ", fmt: 0 },
        { text: "нажми ", fmt: 1, is_link: true, link_index: 0 },
        { text: "сюда", fmt: 2, is_link: true, link_index: 0 },
        { text: " ", fmt: 0 },
        { text: "сайт", fmt: 0, url: 'https://example.com/?a="1"&b=2' },
      ],
    };
    const html = botApp.renderScreenHtml("Тест <1>", screen, cfg, true);
    assert.match(html, /^<b>Тест &lt;1&gt;<\/b>\n\n/);
    assert.ok(html.includes("<b>Привет </b><i>мир</i> x² "));
    assert.ok(html.includes("<u><b>нажми </b><i>сюда</i></u> <b>[1]</b>"));
    assert.ok(html.includes('<a href="https://example.com/?a=&quot;1&quot;&amp;b=2">сайт</a>'));
  });

  it("hides title when showTitle=false and appends input prompt", () => {
    const html = botApp.renderScreenHtml(
      "Игра",
      { state: "input", text: "Как зовут?", input_hint: "имя" },
      botUploads.DEFAULT_CONFIG,
      false
    );
    assert.ok(!html.includes("<b>Игра</b>"));
    assert.ok(html.includes("Как зовут?"));
    assert.ok(html.includes("(имя)"));
  });

  it("balances nested HTML tags across split chunks and clamps to maxChunks", () => {
    const longHtml =
      '<b><i><a href="https://example.org">' +
      "Очень длинный абзац текста ".repeat(20) +
      "</a></i></b>";
    const chunks = botApp.splitHtmlSafely(longHtml, 120);
    assert.ok(chunks.length >= 3);
    assert.ok(chunks[0].endsWith("</a></i></b>"));
    assert.ok(chunks[1].startsWith('<b><i><a href="https://example.org">'));
    assert.ok(chunks[chunks.length - 1].endsWith("</a></i></b>"));

    const huge = Array.from({ length: 17 }, (_, i) => `<b>Абзац ${i + 1}:</b> ${"текст ".repeat(600)}`).join("\n\n");
    const notice = "<i>(обрезано)</i>";
    const clamped = botApp.splitHtmlSafely(huge, 3850, 3, notice);
    assert.equal(clamped.length, 3);
    assert.ok(clamped[2].endsWith("\n\n" + notice));
    for (const c of clamped) {
      assert.ok(c.length <= 4096, `chunk too long: ${c.length}`);
    }
  });

  it("keeps action buttons and inventory button visible during pause state", () => {
    const kb = botApp.buildGameKeyboard(
      {
        state: "pause",
        buttons: [{ text: "Начать", is_phantom: false }],
        links: [],
      },
      true,
      5,
      undefined,
      botUploads.DEFAULT_CONFIG
    );
    const flat = kb.inline_keyboard.flat().map((b) => b.text);
    assert.ok(flat.includes("Начать"));
    assert.ok(flat.some((x) => x.includes("Подождите")));
    assert.ok(flat.some((x) => x.includes("Инвентарь")));
  });
});

describe("detectScreenEnding & resolveNextCycleGame", () => {
  it("detects hook ending from visited_locs even when current_loc is empty", () => {
    const cat = botApp.loadCatalog();
    const h5 = cat.games.find((g) => g.id === "hamster5");
    assert.ok(h5, "hamster5 must exist in catalog");
    const end = botApp.detectScreenEnding(h5, {
      state: "end",
      current_loc: "",
      visited_locs: ["intro", "FINAL"],
      buttons: [{ text: "dummy", is_phantom: false }],
      links: [],
    });
    assert.equal(end?.source, "hook");
    assert.equal(end?.label, "final");
  });

  it("distinguishes deadend vs passive inventory vs active inventory actions", () => {
    const base = { state: "end", buttons: [{ text: "x", is_phantom: true }], links: [] };
    const dead = botApp.detectScreenEnding(null, {
      ...base,
      has_inventory: true,
      has_inventory_actions: false,
    });
    assert.equal(dead?.source, "deadend");

    const alive = botApp.detectScreenEnding(null, {
      ...base,
      has_inventory: true,
      has_inventory_actions: true,
    });
    assert.equal(alive, null);

    const quit = botApp.detectScreenEnding(null, { state: "quit" });
    assert.equal(quit?.source, "quit");
  });

  it("resolves next game in cycle and stops on next: null", () => {
    const cat = botApp.loadCatalog();
    const h1 = cat.games.find((g) => g.id === "hamster1");
    const h6 = cat.games.find((g) => g.id === "hamster6");
    const fakeEnd = { source: "deadend", label: "", hook: null };
    assert.equal(botApp.resolveNextCycleGame(h1, fakeEnd)?.id, "hamster2");
    assert.equal(botApp.resolveNextCycleGame(h6, fakeEnd), null);
  });
});

describe("resolveDeepLink", () => {
  it("resolves catalog game, category, and safe relative site url", () => {
    const cfg = botUploads.DEFAULT_CONFIG;
    assert.equal(botApp.resolveDeepLink("play_hamster1", cfg)?.game?.id, "hamster1");
    assert.equal(botApp.resolveDeepLink("cat_classic", cfg)?.catId, "classic");

    const tokOk = Buffer.from("urq/test.qst", "utf8").toString("base64url");
    assert.equal(
      botApp.resolveDeepLink(`u_${tokOk}`, cfg)?.url,
      "https://textgames.top/urq/test.qst"
    );

    const tokTrav = Buffer.from("../etc/passwd", "utf8").toString("base64url");
    assert.equal(botApp.resolveDeepLink(`u_${tokTrav}`, cfg), null);

    const tokExt = Buffer.from("https://evil.example/a.qst", "utf8").toString("base64url");
    assert.equal(botApp.resolveDeepLink(`u_${tokExt}`, cfg), null);
  });
});

describe("bot_import & bot_uploads", () => {
  it("extracts quest links from HTML and skips unsafe schemes", () => {
    const html = Buffer.from(
      '<a href="javascript:void(0)">bad.qst</a>' +
      '<a href="/files/a.qst">Quest A</a>' +
      '<a href="b.rar">Archive B</a>' +
      '<a href="readme.txt">Readme</a>',
      "utf8"
    );
    const links = botImport.extractQuestLinksFromHtml(
      html,
      "https://example.org/page/",
      [".qst", ".rar"],
      10
    );
    assert.equal(links.length, 2);
    assert.equal(links[0].url, "https://example.org/files/a.qst");
    assert.equal(links[1].url, "https://example.org/page/b.rar");
  });

  it("builds valid ZIP archive for .qsz", () => {
    const zip = botImport.buildQszZip([
      { name: "main.qst", data: Buffer.from(":start\npln Hello\nend\n", "utf8") },
    ]);
    assert.ok(zip.length > 60);
    assert.equal(zip[0], 0x50);
    assert.equal(zip[1], 0x4b);
    assert.equal(zip[2], 0x03);
    assert.equal(zip[3], 0x04);
  });

  it("maps .zip to .qsz virtual name and keeps legacy editOnCls fallback", () => {
    assert.equal(botUploads.toVirtualQuestName("game.zip", ".zip"), "game.qsz");
    assert.equal(botUploads.toVirtualQuestName("game.qst", ".qst"), "game.qst");

    const cfgFile = path.join(TMP_DATA, "legacy_cfg.json");
    fs.writeFileSync(cfgFile, JSON.stringify({ ui: { editOnCls: true } }), "utf8");
    const loaded = botUploads.loadBotConfig(cfgFile);
    assert.equal(loaded.ui.editMode, "cls");
    assert.equal("editOnCls" in loaded.ui, false);
  });
});

describe("bot_audit", () => {
  it("writes runs, events, comments and snapshots into isolated per-game sqlite", () => {
    const auditDir = path.join(TMP_DATA, "audit_unit");
    const mgr = botAudit.createAuditManager(auditDir, () => botUploads.DEFAULT_CONFIG);
    const game = { id: "unit_game", title: "Unit" };
    const bytes = Buffer.from(":start\nend\n", "utf8");
    const sha = botUploads.sha256Hex(bytes);

    const runId = mgr.startRun({
      chatId: 12345,
      user: { username: "tester", first_name: "Test" },
      game,
      questSha256: sha,
      virtualFile: "unit.qst",
      bytes,
      seed: 42,
    });
    assert.ok(runId > 0);

    mgr.recordStep({
      chatId: 12345,
      game,
      runId,
      questSha256: sha,
      turn: 1,
      eventType: "start",
      locTo: "start",
      vmState: "end",
    });

    const c = mgr.recordComment({
      chatId: 12345,
      game,
      runId,
      questSha256: sha,
      turn: 1,
      loc: "start",
      text: "Отличный тест",
      screenJson: '{"state":"end"}',
    });
    assert.equal(c.ok, true);
    assert.ok(c.id > 0);

    mgr.close();
    assert.ok(fs.existsSync(path.join(auditDir, "global.sqlite")));
    assert.ok(fs.existsSync(path.join(auditDir, "games", "unit_game.sqlite")));
    assert.ok(fs.existsSync(path.join(auditDir, "blobs", `${sha}.gz`)));
  });
});

describe("modular boundaries (bot_render & bot_catalog)", () => {
  it("re-exports pure render/catalog functions cleanly from bot_app", () => {
    assert.equal(botApp.renderScreenHtml, botRender.renderScreenHtml);
    assert.equal(botApp.buildGameKeyboard, botRender.buildGameKeyboard);
    assert.equal(botApp.buildEndingCard, botRender.buildEndingCard);
    assert.equal(botApp.splitHtmlSafely, botRender.splitHtmlSafely);
    assert.equal(botApp.detectScreenEnding, botCatalog.detectScreenEnding);
  });

  it("normalizes hooks case-insensitively and preserves next: null", () => {
    const { hooks, hooksByLower } = botCatalog.normalizeGameHooks({
      FinalLoc: { ending: true, message: "Победа!", next: null, effects: [{ type: "fx", name: "firework" }] },
      ShortBool: true,
    });
    assert.equal(hooks.FinalLoc.next, null);
    assert.equal(hooksByLower.get("finalloc")?.message, "Победа!");
    assert.equal(hooksByLower.get("shortbool")?.ending, true);
  });

  it("bounds local questBytesCache via LRU without breaking repeated reads", async () => {
    const cacheDir = path.join(TMP_DATA, "cat_cache_lru");
    const cCache = botUploads.createCatalogCache(cacheDir);
    const mgr = botCatalog.createCatalogManager({
      gamesDir: path.join(ROOT_DIR, "games"),
      catalogCache: cCache,
      uploads: null,
      getBotConfig: () => botUploads.DEFAULT_CONFIG,
      maxQuestCache: 4,
    });
    const cat = mgr.loadCatalog();
    const locals = cat.games.filter((g) => g.file).slice(0, 6);
    assert.ok(locals.length >= 5, "need at least 5 local games");
    for (const g of locals) {
      const pkg = await mgr.loadQuestPackageForGame(null, g, botUploads.DEFAULT_CONFIG);
      assert.ok(pkg.bytes.length > 0 && pkg.sha256.length === 64);
    }
    const pkgAgain = await mgr.loadQuestPackageForGame(null, locals[0], botUploads.DEFAULT_CONFIG);
    assert.ok(pkgAgain.bytes.length > 0);
    cCache.close();
  });
});

describe("bot_miniapp API (catalog, quest bytes, saves/slots, feedback)", () => {
  it("loads local quest bytes and enforces 401/404 guards", async () => {
    const pkg = await botApp.getMiniAppQuestBytes(null, 0, "hamster1");
    assert.ok(pkg.bytes.length > 500);
    assert.equal(pkg.sha256.length, 64);
    assert.equal(pkg.game.id, "hamster1");

    await assert.rejects(
      () => botApp.getMiniAppQuestBytes(null, 0, "u:abc"),
      (err) => err?.statusCode === 401
    );
    await assert.rejects(
      () => botApp.getMiniAppQuestBytes(null, 777001, "no_such_quest_42"),
      (err) => err?.statusCode === 404
    );
  });

  it("roundtrips Mini App saves, gss, slots, resetSlots and completed persistence", () => {
    const cid = 777002;
    const state1 = Buffer.from("FURQSF_TEST_STATE_1", "utf8").toString("base64");
    const gss1 = Buffer.from("GSS_DATA_1", "utf8").toString("base64");
    const slot2 = Buffer.from("SLOT2_BLOB", "utf8").toString("base64");

    const r1 = botApp.putMiniAppSave(cid, "hamster1", {
      state_b64: state1,
      gss_b64: gss1,
      screen_json: JSON.stringify({ state: "end", current_loc: "start", buttons: [{ text: "Идти" }] }),
      turn: 3,
      completed: false,
      slots: { "2": slot2, "999": slot2, "bad": slot2 },
    });
    assert.deepEqual(r1, { ok: true, turn: 3, completed: false });

    const loaded1 = botApp.getMiniAppSave(cid, "hamster1");
    assert.equal(loaded1.state_b64, state1);
    assert.equal(loaded1.gss_b64, gss1);
    assert.equal(loaded1.turn, 3);
    assert.equal(loaded1.completed, false);
    assert.deepEqual(Object.keys(loaded1.slots), ["2"]);
    assert.equal(loaded1.slots["2"], slot2);

    botApp.putMiniAppSave(cid, "hamster1", {
      state_b64: state1,
      turn: 4,
      completed: true,
      finished: true,
      resetSlots: true,
    });
    const loaded2 = botApp.getMiniAppSave(cid, "hamster1");
    assert.equal(loaded2.completed, true);
    assert.deepEqual(loaded2.slots, {});

    /* Повторный старт (completed: false) не затирает накопленный флаг completed */
    botApp.putMiniAppSave(cid, "hamster1", { state_b64: state1, turn: 1, completed: false });
    const loaded3 = botApp.getMiniAppSave(cid, "hamster1");
    assert.equal(loaded3.completed, true);

    const cat = botApp.getMiniAppCatalog(cid);
    const h1 = cat.games.find((g) => g.id === "hamster1");
    assert.equal(h1?.completed, true);
    assert.ok(cat.played.some((p) => p.id === "hamster1" && p.completed === true));

    assert.throws(
      () => botApp.putMiniAppSave(cid, "hamster1", { state_b64: "" }),
      (err) => err?.statusCode === 400
    );
  });

  it("saves Mini App feedback (comment/typo/bug) and rejects empty or unauthorized requests", async () => {
    const cid = 777003;
    const sentMsgs = [];
    const fakeApi = {
      async sendMessage(params) {
        sentMsgs.push(params);
        return { message_id: sentMsgs.length };
      },
    };
    const res1 = await botApp.postMiniAppFeedback(fakeApi, cid, {
      questId: "hamster1",
      kind: "typo",
      text: "Опечатка в слове",
      loc: "start",
      turn: 2,
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.kind, "typo");
    assert.ok(res1.id > 0);

    const res2 = await botApp.postMiniAppFeedback(fakeApi, cid, {
      questId: "hamster1",
      kind: "bug",
      text: "Тестовый баг",
      loc: "start",
      turn: 2,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.kind, "bug");

    await assert.rejects(
      () => botApp.postMiniAppFeedback(fakeApi, 0, { questId: "hamster1", text: "hi" }),
      (err) => err?.statusCode === 401
    );
    await assert.rejects(
      () => botApp.postMiniAppFeedback(fakeApi, cid, { questId: "hamster1", text: "   " }),
      (err) => err?.statusCode === 400
    );
  });
});

describe("webapp/logic.mjs (pure Mini App logic)", () => {
  it("roundtrips binary bytes through base64 and clamps numbers", () => {
    const src = new Uint8Array(256);
    for (let i = 0; i < 256; ++i) src[i] = i;
    const b64 = webappLogic.bytesToB64(src);
    const dst = webappLogic.b64ToBytes(b64);
    assert.deepEqual(dst, src);
    assert.equal(webappLogic.bytesToB64(new Uint8Array(0)), "");
    assert.equal(webappLogic.b64ToBytes(""), null);
    assert.equal(webappLogic.clamp(0.1, 0.75, 1.6), 0.75);
    assert.equal(webappLogic.clamp(2.5, 0.75, 1.6), 1.6);
    assert.equal(webappLogic.shortCatLabel({ title: "Цикл: Хомяк Семён" }), "Хомяк Семён");
    const cloud = webappLogic.buildOrganicCloudOrder([
      { id: "a", count: 1 },
      { id: "b", count: 5 },
      { id: "c", count: 3 },
      { id: "d", count: 2 },
    ]);
    assert.deepEqual(cloud.map((x) => x.id), ["a", "c", "b", "d"]);
  });

  it("checks overflow across boolean, current_loc and visited_locs case-insensitively", () => {
    assert.equal(webappLogic.matchGameLocRule(true, {}), true);
    assert.equal(webappLogic.matchGameLocRule(false, { current_loc: "begin" }), false);
    assert.equal(
      webappLogic.matchGameLocRule(["begin", "dom"], { current_loc: "", visited_locs: ["intro", "BEGIN"] }),
      true
    );
    assert.equal(
      webappLogic.matchGameLocRule(["begin"], { current_loc: "forest", visited_locs: ["road"] }),
      false
    );
  });

  it("detects hook/quit/deadend endings and resolves cycle next games", () => {
    const g1 = { id: "g1", categories: ["c1"], hooks: { Final: { ending: true, message: "Ура" } } };
    const g2 = { id: "g2", categories: ["c1"], next: null };
    const cat = { categories: [{ id: "c1", cycle: true }], games: [g1, g2] };

    const hEnd = webappLogic.detectEnding(g1, { state: "end", visited_locs: ["a", "final"], buttons: [{ text: "x" }] });
    assert.equal(hEnd?.source, "hook");
    assert.equal(webappLogic.resolveNextGame(g1, hEnd, cat)?.id, "g2");
    assert.equal(webappLogic.resolveNextGame(g2, { source: "quit", hook: null }, cat), null);

    assert.equal(
      webappLogic.detectEnding({}, { state: "end", buttons: [], links: [], has_inventory_actions: false })?.source,
      "deadend"
    );
    assert.equal(
      webappLogic.detectEnding({}, { state: "end", buttons: [], links: [], has_inventory_actions: true }),
      null
    );
  });
});

describe("webapp/storage.mjs (prefs, marks, local/remote saves)", () => {
  function makeMockStorage() {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      _map: map,
    };
  }

  it("loads/clamps prefs and toggles marks with user override over auto-completed", () => {
    const st = makeMockStorage();
    assert.deepEqual(
      webappLogic.THEMES.map((t) => t.id),
      ["jurq", "paper", "fireurq", "urq_dos", "high_contrast"]
    );
    assert.equal(webappLogic.THEMES[0].label, "jURQ");
    /* Удалённая тема darkblue безопасно откатывается к urq_dos */
    st.setItem(webappStorage.PREFS_KEY, JSON.stringify({ theme: "darkblue", fontScale: 1.1 }));
    assert.equal(webappStorage.loadPrefs(st).theme, "urq_dos");
    st.setItem(webappStorage.PREFS_KEY, JSON.stringify({ theme: "high_contrast", fontScale: 1.2 }));
    assert.equal(webappStorage.loadPrefs(st).theme, "high_contrast");

    st.setItem(webappStorage.PREFS_KEY, JSON.stringify({ theme: "paper", fontScale: 9, clipLong: true, autofit: true, indent: true, showTopBar: false, showBottomBar: false, muted: true, hotkeys: true, focusFirstBtn: true, resetView: false, cloudMode: "alpha" }));
    assert.deepEqual(webappStorage.loadPrefs(st), { theme: "paper", fontScale: 3, clipLong: true, autofit: true, indent: true, showTopBar: false, showBottomBar: false, muted: true, hotkeys: true, focusFirstBtn: true, resetView: false, cloudMode: "alpha" });

    st.setItem(webappStorage.PREFS_KEY, "{broken");
    assert.deepEqual(webappStorage.loadPrefs(st), { theme: "urq_dos", fontScale: 1, clipLong: false, autofit: false, indent: false, showTopBar: true, showBottomBar: true, muted: false, hotkeys: false, focusFirstBtn: false, resetView: true, cloudMode: "hill" });

    const marks = webappStorage.createMarksStore(st);
    const game = { id: "hamster1", completed: true };
    assert.equal(marks.getDoneState(game), "auto");
    assert.equal(marks.toggleDone(game), true);
    assert.equal(marks.getDoneState(game), "user");
    assert.equal(marks.toggleDone(game), false);
    assert.equal(marks.getDoneState(game), "none");
    assert.equal(marks.toggleFav(game), true);
    assert.equal(marks.isFav(game), true);

    const reloaded = webappStorage.createMarksStore(st);
    assert.equal(reloaded.getDoneState(game), "none");
    assert.equal(reloaded.isFav(game), true);
  });

  it("roundtrips local saves and flushes remote saves with dirty slots merging", async () => {
    const st = makeMockStorage();
    const fakeSession = {
      _dirty: [{ slot: 1, data: new Uint8Array([1, 2, 3]) }],
      saveState: () => new Uint8Array([10, 20, 30, 40]),
      saveGss: () => new Uint8Array([5, 6]),
      getDirtySlots() { return this._dirty; },
      clearDirtySlots() { this._dirty = []; },
    };

    webappStorage.persistLocalSave("hamster1", fakeSession, st);
    const local = webappStorage.readLocalSave("hamster1", st);
    assert.deepEqual(local.state, new Uint8Array([10, 20, 30, 40]));
    assert.deepEqual(local.gss, new Uint8Array([5, 6]));
    webappStorage.clearLocalSave("hamster1", st);
    assert.equal(webappStorage.readLocalSave("hamster1", st), null);

    const calls = [];
    const saver = webappStorage.createRemoteSaver({
      isApiMode: () => true,
      getInitData: () => "init_ok",
      getTurn: () => 7,
      getQuestSha: () => "abc123",
      apiHeaders: (x) => ({ "x-telegram-init-data": "init_ok", ...x }),
      fetchFn: async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return { ok: true };
      },
      debounceMs: 5000,
    });

    /* С dirtySlots сохранение сбрасывается немедленно */
    saver.schedule({ id: "hamster1" }, fakeSession, { state: "end" }, null);
    await saver.flush();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "./api/save/hamster1");
    assert.equal(calls[0].body.turn, 7);
    assert.ok(calls[0].body.slots["1"]);

    /* Обычный ход буферизуется, затем уходит с keepalive на flush */
    saver.schedule({ id: "hamster1" }, fakeSession, { state: "end" }, null);
    assert.equal(calls.length, 1);
    await saver.flush({ keepalive: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].init.keepalive, true);
  });
});

describe("Stage 3.3A (user_marks sync, save timestamps & Mini App playlog batches)", () => {
  it("persists 3-state user_marks with timestamps and exposes them in Mini App catalog", () => {
    const cid = 777010;
    const m1 = botApp.putMiniAppMark(cid, "hamster1", { done: true, fav: true });
    assert.equal(m1.ok, true);
    assert.equal(m1.done, true);
    assert.equal(m1.fav, true);
    assert.ok(m1.doneAt > 0 && m1.favAt > 0 && m1.updatedAt > 0);

    const cat1 = botApp.getMiniAppCatalog(cid);
    const g1 = cat1.games.find((g) => g.id === "hamster1");
    assert.equal(g1?.doneOverride, true);
    assert.equal(g1?.fav, true);
    assert.equal(cat1.marks.hamster1?.done, true);
    assert.equal(cat1.marks.hamster1?.fav, true);

    /* Ручное снятие (false) не сбрасывает fav и очищает doneAt */
    const m2 = botApp.putMiniAppMark(cid, "hamster1", { done: false });
    assert.equal(m2.done, false);
    assert.equal(m2.doneAt, 0);
    assert.equal(m2.fav, true);
    assert.ok(m2.favAt > 0);

    /* Возврат в авторежим (null) и снятие fav */
    const m3 = botApp.putMiniAppMark(cid, "hamster1", { done: null, fav: false });
    assert.equal(m3.done, null);
    assert.equal(m3.fav, false);
    assert.equal(m3.favAt, 0);

    assert.throws(() => botApp.putMiniAppMark(0, "hamster1", { done: true }), (e) => e?.statusCode === 401);
    assert.throws(() => botApp.putMiniAppMark(cid, "no_such_99", { done: true }), (e) => e?.statusCode === 404);
    assert.throws(() => botApp.putMiniAppMark(cid, "hamster1", { done: "yes" }), (e) => e?.statusCode === 400);
  });

  it("tracks createdAt, completedAt (immutable once set) and accumulates playMs in user_saves", () => {
    const cid = 777011;
    const st = Buffer.from("STATE_TIME_TEST", "utf8").toString("base64");

    botApp.putMiniAppSave(cid, "hamster2", { state_b64: st, turn: 1, delta_play_ms: 12000, completed: false });
    const s1 = botApp.getMiniAppSave(cid, "hamster2");
    assert.ok(s1.createdAt > 0 && s1.updatedAt >= s1.createdAt);
    assert.equal(s1.completedAt, 0);
    assert.equal(s1.playMs, 12000);

    botApp.putMiniAppSave(cid, "hamster2", { state_b64: st, turn: 2, delta_play_ms: 8500, completed: true, finished: true });
    const s2 = botApp.getMiniAppSave(cid, "hamster2");
    assert.equal(s2.createdAt, s1.createdAt);
    assert.ok(s2.completedAt > 0);
    assert.equal(s2.playMs, 20500);

    /* Повторная запись не перезатирает completedAt и продолжает копить playMs */
    botApp.putMiniAppSave(cid, "hamster2", { state_b64: st, turn: 3, delta_play_ms: 5000, completed: false });
    const s3 = botApp.getMiniAppSave(cid, "hamster2");
    assert.equal(s3.completedAt, s2.completedAt);
    assert.equal(s3.playMs, 25500);
  });

  it("glues Mini App playlog batches by clientRunKey, tracks think_ms/active_ms/sessions_count and masks input when disabled", () => {
    const auditDir = path.join(TMP_DATA, "audit_batch_test");
    let logInputText = false;
    const mgr = botAudit.createAuditManager(auditDir, () => ({
      audit: { ...botUploads.DEFAULT_CONFIG.audit, logInputText },
    }));
    const game = { id: "batch_game", title: "Batch Test" };
    const t0 = 1700000000000;

    /* Батч 1: старт + 2 хода в рамках одного присеста */
    const b1 = mgr.recordBatch({
      chatId: 55501,
      user: { username: "mini_tester" },
      game,
      client: "mini_app",
      clientRunKey: "run-key-A",
      questSha256: "sha_v1",
      engineVer: "0.2.111",
      seed: 12345,
      events: [
        { ts: t0, turn: 1, eventType: "start", locTo: "intro", vmState: "end", thinkMs: 0 },
        { ts: t0 + 15000, turn: 2, eventType: "btn", locFrom: "intro", locTo: "hall", actionText: "Войти", thinkMs: 14200, latencyMs: 3 },
        { ts: t0 + 45000, turn: 3, eventType: "input", locFrom: "hall", locTo: "door", actionText: "секретный пароль", actionArg: "секретный пароль", thinkMs: 28000 },
      ],
    });
    assert.equal(b1.ok, true);
    assert.equal(b1.accepted, 3);
    assert.ok(b1.runId > 0);
    mgr.flush();

    /* Батч 2 той же партии спустя 20 минут -> тот же runId, sessions_count увеличивается до 2 */
    const b2 = mgr.recordBatch({
      chatId: 55501,
      game,
      client: "mini_app",
      clientRunKey: "run-key-A",
      questSha256: "sha_v1",
      events: [
        { ts: t0 + 20 * 60 * 1000, turn: 4, eventType: "btn", locFrom: "door", locTo: "win", actionText: "Открыть", endingKind: "hook", endingLoc: "win", thinkMs: 9000 },
      ],
    });
    assert.equal(b2.runId, b1.runId);
    assert.equal(b2.accepted, 1);

    /* Рестарт с новым clientRunKey -> новый run_id + лимит 50 событий */
    const many = Array.from({ length: 65 }, (_, i) => ({
      ts: t0 + 30 * 60 * 1000 + i * 1000,
      turn: i + 1,
      eventType: "btn",
      locFrom: "a",
      locTo: "b",
      thinkMs: 1000,
    }));
    const b3 = mgr.recordBatch({
      chatId: 55501,
      game,
      client: "mini_app",
      clientRunKey: "run-key-B",
      events: many,
    });
    assert.notEqual(b3.runId, b1.runId);
    assert.equal(b3.accepted, 50);
    mgr.close();

    /* Проверяем фактические значения в SQLite */
    const gdb = new DatabaseSync(path.join(auditDir, "games", "batch_game.sqlite"));
    const runA = gdb.prepare("SELECT * FROM runs WHERE run_id = ?").get(b1.runId);
    assert.equal(runA.client, "mini_app");
    assert.equal(runA.seed, 12345);
    assert.equal(runA.turns, 4);
    assert.equal(runA.active_ms, 14200 + 28000 + 9000);
    assert.equal(runA.sessions_count, 2);
    assert.equal(runA.ending_kind, "hook");
    assert.equal(runA.ending_loc, "win");

    const evsA = gdb.prepare("SELECT event_type, action_text, action_arg, think_ms FROM events WHERE run_id = ? ORDER BY id").all(b1.runId);
    assert.equal(evsA.length, 4);
    assert.equal(evsA[1].think_ms, 14200);
    assert.equal(evsA[2].event_type, "input");
    assert.equal(evsA[2].action_text, "");
    assert.equal(evsA[2].action_arg, "[len:16]");
    gdb.close();

    /* Guard-проверки через botApp.postMiniAppAudit */
    const apiRes = botApp.postMiniAppAudit(777012, {
      questId: "hamster1",
      clientRunKey: "mini-api-run-1",
      seed: 77,
      events: [{ ts: Date.now(), turn: 1, eventType: "start", locTo: "start", thinkMs: 500 }],
    });
    assert.equal(apiRes.ok, true);
    assert.equal(apiRes.accepted, 1);
    assert.ok(apiRes.runId > 0);
    assert.throws(() => botApp.postMiniAppAudit(0, { questId: "hamster1", events: [{}] }), (e) => e?.statusCode === 401);
    assert.throws(() => botApp.postMiniAppAudit(777012, { questId: "hamster1", events: [] }), (e) => e?.statusCode === 400);
    assert.throws(() => botApp.postMiniAppAudit(777012, { questId: "no_such_99", events: [{}] }), (e) => e?.statusCode === 404);
  });
});

describe("Stage 3.3B (client marks sync, delta_play_ms & createPlaylogClient)", () => {
  function makeMockStorage() {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      _map: map,
    };
  }

  it("syncs marks from server, migrates local-only marks and pushes toggles via PUT /api/mark/:id", async () => {
    const st = makeMockStorage();
    st.setItem(
      webappStorage.MARKS_KEY,
      JSON.stringify({
        hamster1: { done: true },
        dagger1: { done: false, fav: true },
      })
    );
    const reqs = [];
    const marks = webappStorage.createMarksStore(st, {
      isApiMode: () => true,
      getInitData: () => "init_ok",
      apiHeaders: (x) => ({ "x-telegram-init-data": "init_ok", ...x }),
      fetchFn: async (url, init) => {
        reqs.push({ url, method: init.method, body: JSON.parse(init.body) });
        return { ok: true };
      },
    });

    /* Сервер знает про dagger1 (done=true, fav=false), но не знает про hamster1 -> hamster1 мигрирует */
    const migrated = marks.syncFromCatalog({
      dagger1: { done: true, fav: false },
    });
    await marks.flush();
    assert.deepEqual(migrated, ["hamster1"]);
    assert.equal(marks.getDoneState({ id: "dagger1", completed: false }), "user");
    assert.equal(marks.isFav({ id: "dagger1" }), false);
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].url, "./api/mark/hamster1");
    assert.deepEqual(reqs[0].body, { done: true });

    marks.toggleFav({ id: "dagger1" });
    await marks.flush();
    assert.equal(reqs.length, 2);
    assert.equal(reqs[1].url, "./api/mark/dagger1");
    assert.deepEqual(reqs[1].body, { fav: true });
  });

  it("accumulates delta_play_ms across debounced saves and passes audit_run_id", async () => {
    const calls = [];
    const fakeSession = {
      saveState: () => new Uint8Array([1, 2, 3]),
      saveGss: () => new Uint8Array(0),
      getDirtySlots: () => [],
      clearDirtySlots() {},
    };
    const saver = webappStorage.createRemoteSaver({
      isApiMode: () => true,
      getInitData: () => "init_ok",
      getTurn: () => 5,
      getQuestSha: () => "sha_x",
      getAuditRunId: () => 42,
      apiHeaders: (x) => x,
      fetchFn: async (_url, init) => {
        calls.push(JSON.parse(init.body));
        return { ok: true };
      },
      debounceMs: 5000,
    });
    saver.schedule({ id: "hamster1" }, fakeSession, { state: "end" }, null, { deltaPlayMs: 3200 });
    saver.schedule({ id: "hamster1" }, fakeSession, { state: "end" }, null, { deltaPlayMs: 4800 });
    await saver.flush();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].delta_play_ms, 8000);
    assert.equal(calls[0].audit_run_id, 42);
  });

  it("tracks honest visible think_ms excluding hidden time, preserves clientRunKey on resume and flushes leave", async () => {
    const st = makeMockStorage();
    let now = 1_700_000_000_000;
    let visible = true;
    const batches = [];

    const pl = webappStorage.createPlaylogClient({
      isApiMode: () => true,
      getInitData: () => "init_ok",
      apiHeaders: (x) => x,
      storage: st,
      nowFn: () => now,
      isVisibleFn: () => visible,
      fetchFn: async (url, init) => {
        batches.push({ url, keepalive: Boolean(init.keepalive), body: JSON.parse(init.body) });
        return { ok: true, async json() { return { ok: true, runId: 99 }; } };
      },
      flushIntervalMs: 60_000,
      maxBatchSize: 10,
    });

    const key1 = pl.startRun({ gameId: "hamster1", questSha256: "sha1", seed: 101, fresh: true });
    const tStart = pl.recordEvent({ eventType: "start", turn: 1, locTo: "cell" });
    assert.equal(tStart, 0);

    /* Читает 4 сек -> сворачивает на 10 мин -> возвращается и читает ещё 3 сек -> кликает */
    now += 4000;
    visible = false;
    pl.onVisibilityChange(false);
    now += 600_000;
    visible = true;
    pl.onVisibilityChange(true);
    now += 3000;

    const think1 = pl.recordEvent({
      eventType: "btn",
      turn: 2,
      locFrom: "cell",
      locTo: "floor",
      actionText: "Выйти",
    });
    assert.equal(think1, 7000);

    /* Прочитал 2.5 сек и закрыл приложение -> recordLeave с keepalive */
    now += 2500;
    const leaveMs = pl.recordLeave({ keepalive: true });
    assert.equal(leaveMs, 2500);
    await pl.flush();

    assert.equal(batches.length, 1);
    assert.equal(batches[0].url, "./api/audit");
    assert.equal(batches[0].keepalive, true);
    assert.equal(batches[0].body.clientRunKey, key1);
    assert.equal(batches[0].body.events.length, 3);
    assert.equal(batches[0].body.events[1].thinkMs, 7000);
    assert.equal(batches[0].body.events[2].eventType, "leave");
    assert.equal(batches[0].body.events[2].thinkMs, 2500);
    assert.equal(pl.getRunId(), 99);

    /* Повторный запуск без fresh сохраняет тот же clientRunKey, а с fresh генерирует новый */
    const keyResume = pl.startRun({ gameId: "hamster1", questSha256: "sha1", seed: 102, fresh: false });
    assert.equal(keyResume, key1);
    const keyFresh = pl.startRun({ gameId: "hamster1", questSha256: "sha1", seed: 103, fresh: true });
    assert.notEqual(keyFresh, key1);
    assert.equal(webappLogic.primaryScreenLoc({ current_loc: "a", visited_locs: ["b", "c"] }), "c");
  });
});

describe("Audit fixes (contract, initData HMAC, SSRF/encoding, toggleDone & pauseRun)", () => {
  it("keeps detectScreenEnding and webapp/logic detectEnding strictly aligned and ignores legacy string hooks", () => {
    const { hooks, hooksByLower } = botCatalog.normalizeGameHooks({
      final: { ending: true, message: "Конец" },
      legacyStr: "good",
      legacyObj: { ending: "bad" },
      boolHook: true,
    });
    assert.equal(hooks.legacyStr, undefined);
    assert.equal(hooksByLower.has("legacystr"), false);
    assert.equal(hooks.boolHook?.ending, true);

    const serverGame = { id: "g1", hooks, hooksByLower };
    const clientGame = { id: "g1", hooks };
    const cases = [
      { state: "quit" },
      { state: "end", buttons: [], links: [], has_inventory: false },
      { state: "end", buttons: [], links: [], has_inventory: true },
      { state: "end", buttons: [], links: [], has_inventory: true, has_inventory_actions: false },
      { state: "end", buttons: [{ text: "x" }], links: [], visited_locs: ["a", "FINAL"] },
    ];
    for (const scr of cases) {
      const a = botCatalog.detectScreenEnding(serverGame, scr);
      const b = webappLogic.detectEnding(clientGame, scr);
      assert.equal(a?.source ?? null, b?.source ?? null);
      assert.equal(Boolean(a), Boolean(b));
    }

    const selfLoop = { id: "g1", next: "g1" };
    assert.equal(webappLogic.resolveNextGame(selfLoop, { source: "quit", hook: null }, { games: [selfLoop] }), null);
  });

  it("verifies Telegram.WebApp.initData HMAC-SHA256 signature and TTL", async () => {
    const cryptoMod = await import("node:crypto");
    const token = "123456:TEST_BOT_TOKEN_XYZ";
    const now = 1_700_000_000;
    const makeInitData = (fields) => {
      const pairs = Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const checkStr = pairs.map(([k, v]) => `${k}=${v}`).join("\n");
      const secret = cryptoMod.createHmac("sha256", "WebAppData").update(token).digest();
      const hash = cryptoMod.createHmac("sha256", secret).update(checkStr).digest("hex");
      const p = new URLSearchParams({ ...fields, hash });
      return p.toString();
    };

    const valid = makeInitData({
      auth_date: String(now - 60),
      query_id: "AAHdF6IQAAAAAN0XohDhrOrc",
      user: JSON.stringify({ id: 987654, first_name: "Evg", username: "evg" }),
    });
    const ok = botMiniApp.verifyTelegramInitData(valid, token, now);
    assert.equal(ok?.chatId, 987654);
    assert.equal(ok?.user?.username, "evg");

    assert.equal(botMiniApp.verifyTelegramInitData(valid.replace("Evg", "Bad"), token, now), null);
    assert.equal(botMiniApp.verifyTelegramInitData(valid, "wrong:token", now), null);

    const expired = makeInitData({
      auth_date: String(now - 200000),
      user: JSON.stringify({ id: 987654 }),
    });
    assert.equal(botMiniApp.verifyTelegramInitData(expired, token, now), null);
  });

  it("blocks private IPs for SSRF and decodes CP866 archive names and Win1251 HTML links", () => {
    for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.5.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "224.0.0.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1"]) {
      assert.equal(botImport.isPrivateIp(ip), true, `expected private: ${ip}`);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
      assert.equal(botImport.isPrivateIp(ip), false, `expected public: ${ip}`);
    }

    // CP866 "Привет.qst"
    const cp866 = Buffer.from([0x8f, 0xe0, 0xa8, 0xa2, 0xa5, 0xe2, 0x2e, 0x71, 0x73, 0x74]);
    assert.equal(botImport.decodeArchiveEntryName(cp866), "Привет.qst");

    // Windows-1251 HTML: <a href="test.qst">Квест</a>
    const win1251 = Buffer.concat([
      Buffer.from('<a href="test.qst">', "ascii"),
      Buffer.from([0xca, 0xe2, 0xe5, 0xf1, 0xf2]),
      Buffer.from("</a>", "ascii"),
    ]);
    const links = botImport.extractQuestLinksFromHtml(win1251, "http://rilarhiv.ru/urq.htm", [".qst"], 5);
    assert.equal(links.length, 1);
    assert.equal(links[0].label, "Квест");
  });

  it("resets toggleDone to null on uncompleted games (does not block future auto-detect) and pauses playlog in library", async () => {
    const map = new Map();
    const st = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
    const sent = [];
    const marks = webappStorage.createMarksStore(st, {
      isApiMode: () => true,
      getInitData: () => "init",
      apiHeaders: (x) => x,
      fetchFn: async (_url, init) => {
        sent.push(JSON.parse(init.body));
        return { ok: true };
      },
    });

    const gNotDone = { id: "new_q", completed: false };
    assert.equal(marks.toggleDone(gNotDone), true);
    assert.equal(marks.getDoneState(gNotDone), "user");
    assert.equal(marks.toggleDone(gNotDone), false);
    assert.equal(marks.getDoneState(gNotDone), "none");
    await marks.flush();
    assert.deepEqual(sent, [{ done: true }, { done: null }]);
    // Позже автодетект концовки должен свободно сработать:
    assert.equal(marks.getDoneState({ id: "new_q", completed: true }), "auto");

    // Проверяем pauseRun/resumeRun против утечки таймера в библиотеке
    let now = 1_700_000_000_000;
    const batches = [];
    const pl = webappStorage.createPlaylogClient({
      isApiMode: () => true,
      getInitData: () => "init",
      apiHeaders: (x) => x,
      storage: st,
      nowFn: () => now,
      isVisibleFn: () => true,
      fetchFn: async (_url, init) => {
        batches.push(JSON.parse(init.body));
        return { ok: true, async json() { return { ok: true, runId: 5 }; } };
      },
      flushIntervalMs: 60_000,
    });
    pl.startRun({ gameId: "hamster1", fresh: true });
    now += 2000;
    pl.pauseRun({ keepalive: false });
    // В библиотеке свернули и развернули Telegram на 5 минут — время не должно попасть в thinkMs:
    pl.onVisibilityChange(false);
    now += 100_000;
    pl.onVisibilityChange(true);
    now += 200_000;
    pl.resumeRun();
    now += 3000;
    const think = pl.recordEvent({ eventType: "btn", turn: 2, locFrom: "a", locTo: "b" });
    assert.equal(think, 3000);
    await pl.flush();
  });

  it("manages bounded undo snapshots with isolated Uint8Array copies", () => {
    const u = webappStorage.createUndoStack(3);
    assert.equal(u.canUndo(), false);
    assert.equal(u.pop(), null);

    const b1 = new Uint8Array([1, 2, 3]);
    assert.equal(u.push({ state: b1, turn: 1, loc: "start" }), true);
    b1[0] = 99; // мутация исходного буфера не должна менять снимок в стеке
    assert.equal(u.push({ state: new Uint8Array([4, 5]), turn: 2, loc: "hall" }), true);
    assert.equal(u.push({ state: new Uint8Array([6, 7]), turn: 3, loc: "room" }), true);
    assert.equal(u.push({ state: new Uint8Array([8, 9]), turn: 4, loc: "exit" }), true);
    assert.equal(u.size(), 3); // самый старый (turn 1) вытеснен

    const s4 = u.pop();
    assert.equal(s4.turn, 4);
    assert.deepEqual(s4.state, new Uint8Array([8, 9]));
    assert.equal(u.pop().turn, 3);
    assert.equal(u.pop().turn, 2);
    assert.equal(u.canUndo(), false);

    assert.equal(u.push({ state: new Uint8Array(0), turn: 5 }), false);
    const b2 = new Uint8Array([10, 20]);
    u.push({ state: b2, turn: 5, loc: "a" });
    b2[0] = 77;
    assert.deepEqual(u.pop().state, new Uint8Array([10, 20]));
  });

  it("keeps webapp/app.mjs free of bare references to symbols moved into webapp/overlays.mjs", async () => {
    const overlaysMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "overlays.mjs")).href);
    assert.equal(typeof overlaysMod.createOverlaysController, "function");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    const movedPrivate = [
      "endingAwake",
      "endingNudgeDismissed",
      "endingNudgeTimer",
      "endingNudgeClearTimer",
      "endingCheckTimer",
      "stopEndingNudge",
      "isStageAtBottom",
      "triggerEndingNudgeOnce",
      "startEndingNudgeLoop",
      "sheetKind",
      "pendingQuoteText",
      "readLogSelection",
    ];
    for (const sym of movedPrivate) {
      const re = new RegExp(`(?<!\\.)\\b${sym}\\b`);
      assert.equal(re.test(appSrc), false, `webapp/app.mjs still has bare reference to ${sym}`);
    }
  });

  it("evaluates matchGameLocRule (overflow/autofit/clipLong) and exposes rules in getMiniAppCatalog", () => {
    assert.equal(webappLogic.matchGameLocRule(true, null), true);
    assert.equal(webappLogic.matchGameLocRule(false, { current_loc: "begin" }), false);
    assert.equal(webappLogic.matchGameLocRule(["begin"], { visited_locs: ["BEGIN"] }), true);
    assert.equal(webappLogic.matchGameLocRule(["begin"], { current_loc: "begin" }), true);
    assert.equal(webappLogic.matchGameLocRule(["begin"], { current_loc: "other" }), false);

    const cat = botApp.getMiniAppCatalog(0);
    const geroj = cat.games.find((g) => g.id === "geroj");
    const murq = cat.games.find((g) => g.id === "murq_team");
    const mines = cat.games.find((g) => g.id === "mines");
    assert.deepEqual(geroj?.overflow, ["begin"]);
    assert.deepEqual(geroj?.autofit, ["begin"]);
    assert.equal(murq?.clipLong, true);
    assert.deepEqual(murq?.joinLines, { default: 65, value: false, locs: ["выход", "отрисовать_карту", "автор"] });
    assert.equal(mines?.overflow, false);
  });

  it("imports every exported logic/storage function called directly by webapp/app.mjs and webapp/overlays.mjs", () => {
    const checkModule = (relName) => {
      const src = fs.readFileSync(path.join(ROOT_DIR, "webapp", relName), "utf8");
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      const defined = new Set();
      for (const m of stripped.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*["'][^"']+["']\s*;/g)) {
        for (const part of m[1].split(",")) {
          const clean = part.trim();
          if (!clean) continue;
          const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(clean);
          defined.add(asMatch ? asMatch[1] : clean);
        }
      }
      for (const m of stripped.matchAll(/\b(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)\b/g)) {
        defined.add(m[1]);
      }
      for (const m of stripped.matchAll(/function\s+[A-Za-z_$][\w$]*\s*\(\s*\{([\s\S]*?)\}\s*\)/g)) {
        for (const part of m[1].split(",")) {
          const clean = part.trim().split("=")[0].trim();
          if (!clean) continue;
          const alias = clean.includes(":") ? clean.split(":").pop().trim() : clean;
          if (/^[A-Za-z_$][\w$]*$/.test(alias)) defined.add(alias);
        }
      }
      const body = stripped.replace(/import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["']\s*;/g, "");
      for (const mod of [webappLogic, webappStorage]) {
        for (const [sym, val] of Object.entries(mod)) {
          if (typeof val !== "function") continue;
          const callRe = new RegExp(`(?<![.\\w$])${sym}\\s*\\(`);
          if (callRe.test(body)) {
            assert.ok(defined.has(sym), `webapp/${relName} calls ${sym}() without importing or declaring it`);
          }
        }
      }
      return defined;
    };
    const appDef = checkModule("app.mjs");
    const ovDef = checkModule("overlays.mjs");
    assert.ok(appDef.has("resolveSettingRule"), "webapp/app.mjs must import resolveSettingRule");
    assert.ok(appDef.has("resolveEffectiveGameSettings"), "webapp/app.mjs must import resolveEffectiveGameSettings");
    assert.ok(appDef.has("extractScreenEffects"), "webapp/app.mjs must import extractScreenEffects");
    assert.ok(ovDef.has("primaryScreenLoc"), "webapp/overlays.mjs must import primaryScreenLoc");
  });

  it("extracts valid hook effects with params, lazy-loads fx.mjs and validates witch/murq catalog metadata", async () => {
    const game = {
      hooks: {
        "Уровень3": {
          effects: [
            { type: "fx", name: "firework", count: 60 },
            { type: "fx", name: "unknown_fx" },
            { type: "other", name: "flash" },
          ],
        },
        "BoomLoc": {
          effects: [{ type: "fx", name: "boom", intensity: 1.4 }],
        },
      },
    };
    const found = webappLogic.extractScreenEffects(game, {
      current_loc: "уровень3",
      visited_locs: ["boomloc", "уровень3"],
    });
    assert.deepEqual(found, [
      { name: "firework", count: 60 },
      { name: "boom", intensity: 1.4 },
    ]);

    const fxMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "fx.mjs")).href);
    assert.equal(typeof fxMod.createFxController, "function");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    assert.equal(/import\s+[\s\S]*?from\s+["']\.\/fx\.mjs["']/.test(appSrc), false, "app.mjs must lazy-load fx.mjs");
    assert.ok(appSrc.includes('import("./fx.mjs")'), "app.mjs must dynamically import ./fx.mjs");

    const cat = botApp.loadCatalog();
    const murqCat = cat.categories.find((c) => c.id === "murq");
    assert.equal(murqCat?.cycle, true, "murq groups contest games as a cycle");
    const witch = cat.games.find((g) => g.id === "witch");
    assert.equal(witch?.file, "witch/witch.qsz");
    assert.equal(witch?.year, 2011);
    const teenbull = cat.games.find((g) => g.id === "teenbull");
    assert.equal(teenbull?.year, 2002);
    const activeGames = cat.games.filter((g) => !g.disabled);
    const missingYears = activeGames.filter((g) => !Number.isInteger(g.year) || g.year < 1995);
    assert.deepEqual(
      missingYears.map((g) => g.id),
      [],
      "every active catalog game must declare a valid release year"
    );
  });
});

describe("Stage B (HTTP Range 206, getMiniAppAsset, AssetResolver & lazy audio.mjs)", () => {
  it("parses valid and invalid HTTP Range headers accurately", () => {
    assert.deepEqual(botMiniApp.parseByteRange("bytes=0-99", 500), { start: 0, end: 99, invalid: false });
    assert.deepEqual(botMiniApp.parseByteRange("bytes=450-", 500), { start: 450, end: 499, invalid: false });
    assert.deepEqual(botMiniApp.parseByteRange("bytes=-50", 500), { start: 450, end: 499, invalid: false });
    assert.deepEqual(botMiniApp.parseByteRange("bytes=0-9999", 500), { start: 0, end: 499, invalid: false });
    assert.equal(botMiniApp.parseByteRange("bytes=500-600", 500)?.invalid, true);
    assert.equal(botMiniApp.parseByteRange("bytes=200-100", 500)?.invalid, true);
    assert.equal(botMiniApp.parseByteRange("items=0-10", 500)?.invalid, true);
    assert.equal(botMiniApp.parseByteRange("", 500), null);
  });

  it("enforces asset allowlist, case-insensitive resolution and traversal guards", () => {
    const tmpGameDir = path.join(TMP_DATA, "asset_game_dir");
    fs.mkdirSync(path.join(tmpGameDir, "Audio"), { recursive: true });
    fs.writeFileSync(path.join(tmpGameDir, "Audio", "Theme.MP3"), Buffer.from("FAKE_MP3_BYTES"));
    fs.writeFileSync(path.join(tmpGameDir, "secret.qst"), Buffer.from(":start\nend\n"));

    const ok = botMiniApp.resolveSafeAssetPath(tmpGameDir, "audio\\theme.mp3");
    assert.equal(ok.mime, "audio/mpeg");
    assert.equal(ok.size, 14);
    assert.ok(ok.etag.startsWith('W/"14-'));

    assert.throws(() => botMiniApp.resolveSafeAssetPath(tmpGameDir, "secret.qst"), (e) => e?.statusCode === 403);
    assert.throws(() => botMiniApp.resolveSafeAssetPath(tmpGameDir, "../catalog.json"), (e) => e?.statusCode === 403);
    assert.throws(() => botMiniApp.resolveSafeAssetPath(tmpGameDir, "missing.png"), (e) => e?.statusCode === 404);

    /* Проверка через botApp.getMiniAppAsset на реальном каталоге */
    assert.throws(() => botApp.getMiniAppAsset(0, "dvl", "dvl.qst"), (e) => e?.statusCode === 403);
    assert.throws(() => botApp.getMiniAppAsset(0, "dvl", "../catalog.json"), (e) => e?.statusCode === 403);
    assert.throws(() => botApp.getMiniAppAsset(0, "u:abc", "a.png"), (e) => e?.statusCode === 404);
    assert.throws(() => botApp.getMiniAppAsset(0, "no_such_game", "a.png"), (e) => e?.statusCode === 404);
  });

  it("resolves inline SVG, in-memory .qsz assets and HTTP fallbacks cleanly in webapp/assets.mjs", async () => {
    const assetsMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "assets.mjs")).href);
    assert.equal(assetsMod.normalizeAssetPath("sub\\pic.PNG"), "sub/pic.PNG");
    assert.equal(assetsMod.normalizeAssetPath("../evil.png"), "");
    assert.equal(assetsMod.normalizeAssetPath("javascript:alert(1)"), "");

    const created = [];
    const revoked = [];
    let apiModeFlag = true;
    const fakeGame = { id: "dvl", file: "dvl/dvl.qst" };
    const fakeSess = {
      extractQszAsset(_bytes, rel) {
        if (rel === "img/hero.png") return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
        return null;
      },
    };
    const resolver = assetsMod.createAssetResolver({
      getGame: () => fakeGame,
      getSession: () => fakeSess,
      getQuestBytes: () => new Uint8Array([1, 2, 3]),
      isApiMode: () => apiModeFlag,
      createObjectURL: (blob) => {
        const u = `blob:mock-${created.length + 1}:${blob.type}`;
        created.push(u);
        return u;
      },
      revokeObjectURL: (u) => revoked.push(u),
    });

    /* 1. Inline SVG -> Blob URL (image/svg+xml) + дедупликация кэша */
    const svg1 = resolver.resolveUrl('svg:<svg width="10" height="10"></svg>');
    const svg2 = resolver.resolveUrl('svg:<svg width="10" height="10"></svg>');
    assert.equal(svg1, svg2);
    assert.ok(svg1.startsWith("blob:mock-1:image/svg+xml"));

    /* 2. Извлечение из .qsz в памяти */
    const png1 = resolver.resolveUrl("img/hero.png");
    assert.ok(png1.startsWith("blob:mock-2:image/png"));
    assert.equal(resolver.resolveUrl("IMG\\HERO.PNG"), png1);

    /* 3. HTTP fallback: API vs XAMPP */
    assert.equal(resolver.resolveUrl("snd/door.mp3"), "./api/asset/dvl/snd/door.mp3");
    apiModeFlag = false;
    assert.equal(resolver.resolveUrl("snd/door.mp3"), "../games/dvl/snd/door.mp3");

    /* 4. Симметричный revokeAll() */
    assert.equal(resolver.size(), 2);
    resolver.revokeAll();
    assert.equal(resolver.size(), 0);
    assert.deepEqual(revoked, created);
  });

  it("replays audio[] queue, cur_music restore, mute, pause/resume and lazy-loads audio.mjs", async () => {
    const audioMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "audio.mjs")).href);
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    assert.equal(/import\s+[\s\S]*?from\s+["']\.\/audio\.mjs["']/.test(appSrc), false, "app.mjs must lazy-load audio.mjs");
    assert.ok(appSrc.includes('import("./audio.mjs")'), "app.mjs must dynamically import ./audio.mjs");

    const instances = [];
    let blockNextPlay = false;
    class MockAudio {
      constructor(src) {
        this.src = src;
        this.loop = false;
        this.muted = false;
        this.volume = 1;
        this.paused = true;
        this.playCalls = 0;
        this.listeners = new Map();
        instances.push(this);
      }
      addEventListener(ev, fn) {
        this.listeners.set(ev, fn);
      }
      play() {
        this.playCalls++;
        if (blockNextPlay) {
          blockNextPlay = false;
          return Promise.reject(new Error("NotAllowedError"));
        }
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
    }

    let muted = false;
    const ctrl = audioMod.createAudioController({
      resolveUrl: (f) => `./api/asset/dvl/${f}`,
      isMuted: () => muted,
      AudioCtor: MockAudio,
      maxSfx: 2,
    });

    /* Очередь хода: music + play + voice + fademusic */
    ctrl.applyScreenAudio({
      audio: [
        { op: "music", file: "theme.mp3", volume: 200, fade_ms: 0, looped: true },
        { op: "play", file: "step.wav", volume: 128, fade_ms: 0, looped: false },
        { op: "voice", file: "hero.ogg", volume: 255, fade_ms: 0, looped: false },
        { op: "fademusic", file: "", volume: 100, fade_ms: 0, looped: false },
      ],
      cur_music: "theme.mp3",
      cur_music_looped: true,
    });
    assert.equal(ctrl.getState().musicFile, "theme.mp3");
    assert.equal(ctrl.getState().musicVol, 100);
    assert.equal(ctrl.getState().sfxCount, 1);
    assert.equal(ctrl.getState().hasVoice, true);

    /* Ограничение пула SFX (maxSfx = 2) и play_stop */
    ctrl.applyScreenAudio({
      audio: [
        { op: "play", file: "s2.wav", volume: 255 },
        { op: "play", file: "s3.wav", volume: 255 },
      ],
    });
    assert.equal(ctrl.getState().sfxCount, 2);
    ctrl.applyScreenAudio({ audio: [{ op: "play_stop", file: "s2.wav" }] });
    assert.equal(ctrl.getState().sfxCount, 1);

    /* Mute, pauseAll/resumeAll и остановка voice/music */
    muted = true;
    ctrl.setMuted(true);
    assert.equal(instances[0].muted, true);
    assert.equal(instances[0].volume, 0);
    muted = false;
    ctrl.setMuted(false);
    ctrl.pauseAll();
    assert.equal(ctrl.getState().musicPausedByBg, true);
    ctrl.resumeAll();
    assert.equal(ctrl.getState().musicPausedByBg, false);

    /* Восстановление cur_music на isInitial (F5 / Undo) + unlock после NotAllowedError */
    ctrl.stopAll();
    blockNextPlay = true;
    ctrl.applyScreenAudio({ audio: [], cur_music: "forest.mp3", cur_music_looped: true }, { isInitial: true });
    await Promise.resolve();
    assert.equal(ctrl.getState().musicFile, "forest.mp3");
    assert.equal(ctrl.getState().pendingUnlockMusic, true);
    ctrl.unlock();
    assert.equal(ctrl.getState().pendingUnlockMusic, false);

    /* Undo в точку без музыки останавливает трек */
    ctrl.applyScreenAudio({ audio: [], cur_music: "", cur_music_looped: false }, { isInitial: true });
    assert.equal(ctrl.getState().musicFile, "");
    ctrl.stopAll();
  });
});

describe("Stage C (GAME_SETTING_RULES, URQL style delta CSS mapping & FontFace resolver)", () => {
  it("resolves effective game settings with deterministic priorities and keeps catalog API aligned", () => {
    const keys = webappLogic.GAME_SETTING_RULES.map((r) => r.key);
    for (const req of ["theme", "monospace", "cols", "fontScale", "overflow", "autofit", "clipLong", "noecho", "indent", "decorMode"]) {
      assert.ok(keys.includes(req), `GAME_SETTING_RULES missing '${req}'`);
    }

    const cat = botApp.getMiniAppCatalog(0);
    const sample = cat.games[0];
    assert.ok("cols" in sample && "fontScale" in sample && "decorMode" in sample && "noecho" in sample && "indent" in sample);

    const game = {
      id: "t1",
      theme: "paper",
      cols: 64,
      fontScale: 0.9,
      overflow: ["intro"],
      autofit: ["intro"],
      clipLong: ["art"],
      noecho: true,
      indent: true,
      decorMode: "adaptive",
    };
    const prefs = { theme: "urq_dos", fontScale: 1.2, clipLong: false, autofit: false, indent: false };
    const effIntro = webappLogic.resolveEffectiveGameSettings({
      game,
      screen: { current_loc: "intro", visited_locs: ["intro"] },
      prefs,
      userPickedTheme: false,
      inLibrary: false,
    });
    assert.equal(effIntro.theme, "paper");
    assert.equal(effIntro.cols, 64);
    assert.equal(effIntro.fontScale, 1.08);
    assert.equal(effIntro.overflow, true);
    assert.equal(effIntro.autofit, true);
    assert.equal(effIntro.clipLong, false);
    assert.equal(effIntro.noecho, true);
    assert.equal(effIntro.indent, true);
    assert.equal(effIntro.decorMode, "adaptive");

    /* В библиотеке игровые cols/indent/theme не протекают */
    const effLib = webappLogic.resolveEffectiveGameSettings({
      game,
      screen: { current_loc: "intro" },
      prefs,
      userPickedTheme: false,
      inLibrary: true,
    });
    assert.equal(effLib.theme, "urq_dos");
    assert.equal(effLib.cols, null);
    assert.equal(effLib.indent, false);

    /* Ручной выбор темы пользователем перебивает тему игры */
    const effPicked = webappLogic.resolveEffectiveGameSettings({
      game,
      screen: { current_loc: "art" },
      prefs,
      userPickedTheme: true,
      inLibrary: false,
    });
    assert.equal(effPicked.theme, "urq_dos");
    assert.equal(effPicked.clipLong, true);
  });

  it("evaluates shouldShowEcho across game.noecho and screen.ui.hide_*_echo flags", () => {
    assert.equal(webappLogic.shouldShowEcho({}, {}, "btn"), true);
    assert.equal(webappLogic.shouldShowEcho({ noecho: true }, {}, "btn"), false);
    assert.equal(webappLogic.shouldShowEcho({}, { ui: { hide_btn_echo: true } }, "btn"), false);
    assert.equal(webappLogic.shouldShowEcho({}, { ui: { hide_btn_echo: true } }, "link"), true);
    assert.equal(webappLogic.shouldShowEcho({}, { ui: { hide_link_echo: true } }, "link"), false);
    assert.equal(webappLogic.shouldShowEcho({}, { ui: { hide_local_echo: true } }, "input"), false);
  });

  it("maps URQL style_* delta safely to CSS vars/attrs and rejects invalid colors", () => {
    const mapped = webappLogic.mapUrqlStyleToCss(
      {
        style_colors_bgcolor: "#102030",
        style_colors_textcolor: "javascript:alert(1)",
        style_buttons_radius: -1,
        style_linespacing: 6,
        style_colors_linkunderline: 2,
        style_btnlayout: "tiles",
        style_dos_btn_hl_bg: "#abcdef",
      },
      "urq_dos"
    );
    assert.equal(mapped.bg, "#102030");
    assert.equal(mapped.vars["--bg"], "#102030");
    assert.equal(mapped.vars["--fg"], undefined, "invalid hex must be rejected");
    assert.equal(mapped.vars["--radius"], "999px");
    assert.equal(mapped.vars["--urq-line-gap"], "6px");
    assert.equal(mapped.vars["--btn-h-bg"], "#abcdef");
    assert.equal(mapped.attrs["data-urq-underline"], "2");
    assert.equal(mapped.attrs["data-urq-btnlayout"], "tiles");
    assert.equal(webappLogic.mapUrqlStyleToCss({ style_btnlayout: "grid3", style_buttons_hotkey_pos: "inside" }, "urq_dos").attrs["data-urq-btnlayout"], "grid3");
    assert.equal(webappLogic.mapUrqlStyleToCss({ style_buttons_hotkey_pos: "inside" }, "urq_dos").attrs["data-urq-hotkeys"], "inside");
    assert.equal(webappLogic.normalizeBtnLayout("jurq"), "");
    assert.equal(webappLogic.normalizeBtnLayout("fireurq"), "");
    assert.equal(webappLogic.normalizeBtnLayout("ripurq"), "");
    assert.equal(webappLogic.normalizeBtnLayout("urq_dos"), "");

    /* style_dos_* не применяются в светлой теме jurq */
    const mappedLight = webappLogic.mapUrqlStyleToCss({ style_dos_btn_hl_bg: "#abcdef" }, "jurq");
    assert.equal(mappedLight.vars["--btn-h-bg"], undefined);

    /* Непарные светлые цвета кнопок из тёмного skin.xml (witch) отсекаются на светлых темах, но работают на fireurq и при парном фоне */
    const witchSkinBtns = {
      style_buttons_text_normal: "#bbbbbb",
      style_buttons_text_focused: "#ffffff",
    };
    const onJurq = webappLogic.mapUrqlStyleToCss(witchSkinBtns, "jurq");
    assert.equal(onJurq.vars["--btn-fg"], undefined);
    assert.equal(onJurq.vars["--btn-h-fg"], undefined);
    const onDos = webappLogic.mapUrqlStyleToCss(witchSkinBtns, "urq_dos");
    assert.equal(onDos.vars["--btn-fg"], "#bbbbbb");
    assert.equal(onDos.vars["--btn-h-fg"], undefined);
    const onFire = webappLogic.mapUrqlStyleToCss(witchSkinBtns, "fireurq");
    assert.equal(onFire.vars["--btn-fg"], "#bbbbbb");
    assert.equal(onFire.vars["--btn-h-fg"], "#ffffff");
    const pairedOnJurq = webappLogic.mapUrqlStyleToCss(
      { ...witchSkinBtns, style_buttons_bg_focused: "#243c66" },
      "jurq"
    );
    assert.equal(pairedOnJurq.vars["--btn-h-fg"], "#ffffff");
    assert.equal(botApp.loadCatalog().games.find((g) => g.id === "witch")?.theme, "fireurq");

    /* Пустой style (после perkill style_*) даёт пустую дельту */
    assert.deepEqual(webappLogic.mapUrqlStyleToCss(null, "urq_dos"), { vars: {}, attrs: {}, bg: "" });
  });

  it("resolves built-in font aliases and custom font files for FontFace loading", () => {
    assert.equal(webappLogic.resolveFontFamilyCss("PT Mono").cssFamily, "var(--font-mono)");
    assert.equal(webappLogic.resolveFontFamilyCss("PT Mono").loadFile, "");
    assert.match(webappLogic.resolveFontFamilyCss("PT Serif").cssFamily, /Georgia/);
    const custom = webappLogic.resolveFontFamilyCss("fonts/Rune_Old.ttf");
    assert.equal(custom.loadFile, "fonts/Rune_Old.ttf");
    assert.ok(custom.familyId.startsWith("urq-font-"));
    assert.ok(custom.cssFamily.includes(custom.familyId));
  });

  it("skips paragraph indent strictly on blank/ASCII/divider lines (author spaces are eaten by .u-lead-ws) and protects high_contrast colors", () => {
    assert.equal(webappLogic.shouldSkipParagraphIndent("Обычный абзац."), false);
    assert.equal(webappLogic.shouldSkipParagraphIndent("  С ведущими пробелами."), false);
    assert.equal(webappLogic.shouldSkipParagraphIndent("\tС табом."), false);
    assert.equal(webappLogic.shouldSkipParagraphIndent("   "), true);
    assert.equal(webappLogic.shouldSkipParagraphIndent("----------"), true);
    assert.equal(webappLogic.shouldSkipParagraphIndent("=========="), true);
    assert.equal(webappLogic.shouldSkipParagraphIndent("  ( o.o )(m * '"), true);
    assert.equal(webappLogic.shouldSkipParagraphIndent("1 | 0 | 2 | 0 | 0 |"), true);

    const hc = webappLogic.mapUrqlStyleToCss(
      {
        style_colors_bgcolor: "#112233",
        style_colors_textcolor: "#445566",
        style_linespacing: 5,
        style_btnlayout: "tiles",
      },
      "high_contrast"
    );
    assert.equal(hc.bg, "");
    assert.equal(hc.vars["--bg"], undefined);
    assert.equal(hc.vars["--fg"], undefined);
    assert.equal(hc.vars["--urq-line-gap"], "5px");
    assert.equal(hc.attrs["data-urq-btnlayout"], "tiles");
  });

  it("resolves .mid/.midi audio to sibling .mp3/.ogg/.wav on server and client and streams dvl audio outside .qsz", async () => {
    const dvlAsset = botApp.getMiniAppAsset(0, "dvl", "SH_True.mid");
    assert.equal(dvlAsset.mime, "audio/mpeg");
    assert.ok(dvlAsset.size > 1_000_000);

    const dvlPkg = await botApp.getMiniAppQuestBytes(null, 0, "dvl");
    assert.equal(dvlPkg.virtualFile, "dvl.qst");
    assert.ok(dvlPkg.bytes.length < 300_000, `dvl quest package should exclude MP3 audio, got ${dvlPkg.bytes.length}`);

    const assetsMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "assets.mjs")).href);
    let apiFlag = true;
    const resolver = assetsMod.createAssetResolver({
      getGame: () => ({ id: "dvl", file: "dvl/dvl.qst" }),
      getSession: () => null,
      getQuestBytes: () => null,
      isApiMode: () => apiFlag,
    });
    assert.equal(resolver.resolveAudioUrl("SH_True.mid"), "./api/asset/dvl/SH_True.mid");
    apiFlag = false;
    assert.equal(resolver.resolveAudioUrl("SH_True.mid"), "../games/dvl/SH_True.mp3");
  });

  it("unlocks blocked SFX playback, resumes looped SFX/voice after pauseAll and uses ui.inv_name in chat keyboard", async () => {
    const audioMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "audio.mjs")).href);
    let blockNext = true;
    const created = [];
    class MockAudio2 {
      constructor(src) {
        this.src = src;
        this.loop = false;
        this.muted = false;
        this.volume = 1;
        this.paused = true;
        this.playCalls = 0;
        created.push(this);
      }
      addEventListener() {}
      play() {
        this.playCalls++;
        if (blockNext) {
          blockNext = false;
          return Promise.reject(new Error("NotAllowedError"));
        }
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
    }
    const ctrl = audioMod.createAudioController({
      resolveUrl: (f) => `./api/asset/dvl/${f}`,
      isMuted: () => false,
      AudioCtor: MockAudio2,
    });
    ctrl.applyScreenAudio({ audio: [{ op: "play", file: "SH_True.mid", volume: 255, looped: true }] });
    await Promise.resolve();
    assert.equal(created[0].paused, true);
    ctrl.unlock();
    await Promise.resolve();
    assert.equal(created[0].paused, false);
    ctrl.pauseAll();
    assert.equal(created[0].paused, true);
    ctrl.resumeAll();
    await Promise.resolve();
    assert.equal(created[0].paused, false);
    ctrl.stopAll();

    const kb = botApp.buildGameKeyboard(
      { state: "end", buttons: [], links: [], ui: { inv_name: "Карманы" } },
      true,
      1,
      undefined,
      botUploads.DEFAULT_CONFIG
    );
    const flat = kb.inline_keyboard.flat().map((b) => b.text);
    assert.ok(flat.some((x) => x.includes("Карманы")));
  });

  it("resolves decor render modes (auto/canvas/adaptive/off) and lazy-loads webapp/decor.mjs", async () => {
    assert.equal(webappLogic.resolveDecorRenderMode({ screen: {} }), "off");
    assert.equal(
      webappLogic.resolveDecorRenderMode({
        gameDecorMode: "auto",
        screen: { scene: { w: 1000, h: 700 }, decors: [{ name: "w", type: "IMAGE" }] },
      }),
      "fit"
    );
    assert.equal(
      webappLogic.resolveDecorRenderMode({
        gameDecorMode: "adaptive",
        manualDecorMode: "auto",
        screen: { scene: { w: 1000, h: 700 }, decors: [{ name: "w", type: "IMAGE" }] },
      }),
      "adaptive"
    );
    assert.equal(
      webappLogic.resolveDecorRenderMode({
        gameDecorMode: "auto",
        screen: { decors: [{ name: "hud", type: "TEXT" }] },
      }),
      "adaptive"
    );
    assert.equal(
      webappLogic.resolveDecorRenderMode({
        gameDecorMode: "auto",
        manualDecorMode: "off",
        screen: { scene: { w: 1000, h: 700 } },
      }),
      "off"
    );
    assert.equal(
      webappLogic.resolveDecorRenderMode({
        gameDecorMode: "off",
        manualDecorMode: "canvas",
        screen: { scene: { w: 1000, h: 700 } },
      }),
      "canvas"
    );

    const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);
    assert.equal(typeof decorMod.createDecorController, "function");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    assert.equal(/import\s+[\s\S]*?from\s+["']\.\/decor\.mjs["']/.test(appSrc), false, "app.mjs must lazy-load decor.mjs");
    assert.ok(appSrc.includes('import("./decor.mjs")'), "app.mjs must dynamically import ./decor.mjs");
  });

  it("keeps shared backend/frontend constants and helpers in parity (ASSET_MIME, primaryScreenLoc, FMT)", async () => {
    const assetsMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "assets.mjs")).href);
    assert.deepEqual(botMiniApp.ASSET_MIME, assetsMod.ASSET_MIME_MAP);

    for (const scr of [
      null,
      {},
      { current_loc: "start" },
      { current_loc: "start", visited_locs: ["intro", "hall"] },
      { current_loc: "start", visited_locs: ["intro", ""] },
    ]) {
      assert.equal(botRender.primaryScreenLoc(scr), webappLogic.primaryScreenLoc(scr));
    }

    assert.deepEqual(botRender.FMT_BITS, webappLogic.FMT);
});

it("enforces UI/CSS refactor invariants (unified .u-btn, lowercase urq_dos, theme echo-prefix, no dead markup)", () => {
    const dosTheme = webappLogic.THEMES.find((t) => t.id === "urq_dos");
    assert.equal(dosTheme?.label, "urq_dos");

    const html = fs.readFileSync(path.join(ROOT_DIR, "webapp", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    const ovSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "overlays.mjs"), "utf8");

    assert.equal(html.includes("data-game-only"), false, "dead data-game-only must be removed");
    assert.equal(css.includes(".sys-btn"), false, "modals must reuse .u-btn instead of .sys-btn");
    assert.equal(css.includes("--cycle:"), false, "unused --cycle token must be removed");
    assert.equal(ovSrc.includes("sys-btn"), false, "overlays.mjs must reuse .u-btn");
    assert.equal(appSrc.includes("style.cssText"), false, "app.mjs must not use inline style.cssText");
    assert.ok(css.includes('--echo-prefix: "> ";'), "urq_dos must define > echo prefix");
    assert.ok(css.includes("width: fit-content;"), "fireurq choices must size to widest button");
});

it("reconciles keyed DOM nodes in-place and runs lazy rAF -> onTick strictly while decor_anim === true", async () => {
    const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);

    function makeMockEl(tag) {
      const classes = new Set();
      const el = {
        tagName: String(tag).toUpperCase(),
        style: {},
        dataset: {},
        attrs: {},
        children: [],
        parentNode: null,
        _text: "",
        _srcSets: 0,
        _src: "",
        clientWidth: 800,
        clientHeight: 600,
        get src() { return this._src; },
        set src(v) { this._src = v; this._srcSets++; },
        get className() { return Array.from(classes).join(" "); },
        set className(v) {
          classes.clear();
          for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
        },
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
          toggle: (x, force) => {
            const on = force === undefined ? !classes.has(x) : Boolean(force);
            if (on) classes.add(x); else classes.delete(x);
            return on;
          },
        },
        get textContent() { return this._text; },
        set textContent(v) { this._text = String(v || ""); this.children = []; },
        set innerHTML(_v) { this.children = []; this._text = ""; },
        get nextElementSibling() {
          if (!this.parentNode) return null;
          const idx = this.parentNode.children.indexOf(this);
          return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
        addEventListener() {},
        appendChild(ch) {
          if (ch.parentNode) ch.remove();
          ch.parentNode = this;
          this.children.push(ch);
          return ch;
        },
        append(...list) { for (const c of list) this.appendChild(c); },
        insertBefore(ch, ref) {
          if (ch.parentNode) ch.remove();
          ch.parentNode = this;
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx >= 0) this.children.splice(idx, 0, ch);
          else this.children.push(ch);
          return ch;
        },
        remove() {
          if (!this.parentNode) return;
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        },
      };
      return el;
    }

    const mockBody = makeMockEl("body");
    const mockDoc = {
      body: mockBody,
      visibilityState: "visible",
      createElement: (t) => makeMockEl(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), parentNode: null, remove() {} }),
    };
    const stage = makeMockEl("main");
    const log = makeMockEl("div");
    stage.appendChild(log);

    const rafQueue = new Map();
    let nextRafId = 1;
    let nowMs = 1000;
    const ticks = [];
    let tickStep = 0;

    const ctrl = decorMod.createDecorController({
      elStage: stage,
      elLog: log,
      elLibrary: null,
      assetResolver: { resolveUrl: (x) => `blob:${x}` },
      onTick: (dt) => {
        ticks.push(dt);
        tickStep++;
        return {
          decor_anim: tickStep < 2,
          decors: [
            { name: "hero", type: "IMAGE", tex: "hero.png", x: 10 + tickStep * 25, y: 20, w: 64, h: 64, z: 10, alpha: 255 },
          ],
        };
      },
      isVisible: () => true,
      doc: mockDoc,
      raf: (fn) => { const id = nextRafId++; rafQueue.set(id, fn); return id; },
      caf: (id) => { rafQueue.delete(id); },
      nowFn: () => nowMs,
    });

    ctrl.render({
      decor_anim: true,
      decors: [
        { name: "hero", type: "IMAGE", tex: "hero.png", x: 10, y: 20, w: 64, h: 64, z: 10, alpha: 128, angle: 30 },
      ],
    }, "adaptive");

    const bgLayer = stage.children.find((c) => c.classList.contains("u-decor-adaptive-bg"));
    assert.equal(bgLayer.children.length, 1);
    const heroEl = bgLayer.children[0];
    const heroImg = heroEl.children[0];
    assert.equal(heroEl.style.opacity, "0.502");
    assert.equal(heroEl.style.transformOrigin, "0 0");
    assert.equal(heroEl.style.transform, "translate3d(10px, 20px, 0) rotate(30deg)");
    assert.equal(heroImg._srcSets, 1);
    assert.equal(ctrl.isAnimating(), true);
    assert.equal(bgLayer.classList.contains("is-animating"), true);

    /* Кадр 1: элемент переиспользуется, позиция идёт через GPU translate3d, opacity/rotate очищаются, img.src не сбрасывается */
    const cb1 = Array.from(rafQueue.values())[0];
    rafQueue.clear();
    nowMs = 1020;
    cb1(nowMs);
    assert.equal(bgLayer.children[0], heroEl, "keyed decor DOM node must be reused");
    assert.equal(heroEl.style.opacity, "");
    assert.equal(heroEl.style.transform, "translate3d(35px, 20px, 0)");
    assert.equal(heroImg._srcSets, 1, "unchanged tex URL must not reset img.src");
    assert.equal(ctrl.isAnimating(), true);

    /* Пауза и возобновление симметрично останавливают и запускают rAF + класс is-animating */
    ctrl.setPaused(true);
    assert.equal(ctrl.isAnimating(), false);
    assert.equal(bgLayer.classList.contains("is-animating"), false);
    assert.equal(rafQueue.size, 0);
    ctrl.setPaused(false);
    assert.equal(ctrl.isAnimating(), true);
    assert.equal(bgLayer.classList.contains("is-animating"), true);

    /* Кадр 2: decor_anim -> false останавливает цикл и снимает is-animating автоматически */
    const cb2 = Array.from(rafQueue.values())[0];
    rafQueue.clear();
    nowMs = 1040;
    cb2(nowMs);
    assert.equal(heroEl.style.transform, "translate3d(60px, 20px, 0)");
    assert.equal(ctrl.isAnimating(), false);
    assert.equal(bgLayer.classList.contains("is-animating"), false);
    assert.equal(ticks.length, 2);

    ctrl.clear();
    assert.equal(ctrl.getMode(), "off");
    assert.equal(ctrl.isAnimating(), false);
});

it("validates postMiniAppImportFile & postMiniAppImportUrl guards and converts valid .qst", async () => {
    await assert.rejects(
      () => botApp.postMiniAppImportFile(new Uint8Array(0), "empty.qst"),
      (e) => e?.statusCode === 400
    );
    await assert.rejects(
      () => botApp.postMiniAppImportFile(new Uint8Array([1, 2, 3]), "malware.exe"),
      (e) => e?.statusCode === 400
    );
    const qst = Buffer.from(":start\npln Привет\nend\n", "utf8");
    const ok = await botApp.postMiniAppImportFile(new Uint8Array(qst), "MyQuest.qst");
    assert.equal(ok.kind, "quest");
    assert.equal(ok.virtualFile, "MyQuest.qst");
    assert.equal(ok.title, "MyQuest");
    assert.equal(ok.sha256.length, 64);

    await assert.rejects(
      () => botApp.postMiniAppImportUrl(""),
      (e) => e?.statusCode === 400
    );
    await assert.rejects(
      () => botApp.postMiniAppImportUrl("http://127.0.0.1/secret.qst"),
      (e) => e?.userError === true
    );
    await assert.rejects(
      () => botApp.postMiniAppImportUrl("file:///etc/passwd"),
      (e) => e?.userError === true
    );
});

it("enforces Stage 4a hygiene (rightmost XFF, streaming statics, playlog local pause, inverted search bar, clean resume bar)", () => {
    const srvSrc = fs.readFileSync(path.join(ROOT_DIR, "server.mjs"), "utf8");
    assert.equal(srvSrc.includes("fs.readFileSync(fullResolved)"), false, "serveStaticFile must stream via createReadStream");
    assert.ok(srvSrc.includes("parts[parts.length - 1]"), "getClientIp must take rightmost XFF entry from loopback proxy");

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    assert.ok(appSrc.includes("playlog.pauseRun({ keepalive: false })"), "local file launch must pause prior catalog playlog");

    const libSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "library.mjs"), "utf8");
    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
    assert.equal(libSrc.includes('" •"'), false, "catalog row must not append stray bullet to current game");
    assert.ok(libSrc.includes("lib-search-bar") && libSrc.includes("lib-search-clear"), "search bar must include explicit clear button");
    assert.ok(
      libSrc.indexOf('tabs.className = "lib-tabs"') < libSrc.indexOf('bar.className = "lib-search-bar"'),
      "search bar must render below tabs directly above list"
    );
    assert.ok(libSrc.includes("lib-resume-lbl"), "resume card must keep green uppercase label");
    assert.equal(css.includes("border-left: 3px solid var(--ok)"), false, "resume card must not have curved green side border");
    assert.equal(css.includes(".lib-search-bar.is-active"), false, "search bar must be consistently inverted-white without dark/light split");
    assert.match(css, /\.lib-search-bar\s*\{[^}]*background:\s*var\(--fg\);/, "search bar must always have inverted-white background");
});

it("enforces P1 stability (archive extractor semaphore, SQLite busy_timeout, pre-start viewport & single 2px .lib-tabs baseline)", async () => {
    let cur = 0;
    let maxSeen = 0;
    const job = () => botImport.withArchiveSlot(async () => {
      cur++;
      if (cur > maxSeen) maxSeen = cur;
      await new Promise((r) => setTimeout(r, 15));
      cur--;
      return true;
    }, 2);
    const res = await Promise.all([job(), job(), job(), job(), job()]);
    assert.equal(res.length, 5);
    assert.equal(maxSeen, 2, "withArchiveSlot must cap concurrent extractors at 2");

    const botAppSrc = fs.readFileSync(path.join(ROOT_DIR, "bot_app.mjs"), "utf8");
    const botUpSrc = fs.readFileSync(path.join(ROOT_DIR, "bot_uploads.mjs"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");

    assert.ok(botAppSrc.includes("PRAGMA busy_timeout = 3000;"), "sessions.sqlite must configure busy_timeout");
    assert.ok(botUpSrc.includes("PRAGMA busy_timeout = 3000;"), "catalog_cache sqlite must configure busy_timeout");
    assert.ok(appSrc.includes("syncAdaptiveViewport(false, preSnap)"), "startGame must sync adaptive viewport before sess.start()");
    assert.ok(css.includes("border-bottom: 2px solid var(--btn-h-border);") && css.includes("margin-bottom: -2px;"), ".lib-tabs must use single 2px grey baseline overlaid by active white tab");
    assert.equal(css.includes("pill-sheen"), false, "bloated pill-sheen animation must be removed");
    assert.equal(css.includes("pill-lbl-follow"), false, "bloated pill-lbl-follow animation must be removed");
    assert.ok(css.includes("@keyframes pill-wiggle"), "simple pill-wiggle animation must be present");

    const cat = botApp.loadCatalog();
    const mines = cat.games.find((g) => g.id === "mines");
    const dvl = cat.games.find((g) => g.id === "dvl");
    assert.deepEqual(
      webappLogic.extractScreenHookSfx(mines, { current_loc: "win" }),
      [{ op: "play", file: "win.mp3", volume: 255, looped: false }]
    );
    assert.deepEqual(
      webappLogic.extractScreenHookSfx(mines, { current_loc: "fail" }),
      [{ op: "play", file: "explosion.mp3", volume: 255, looped: false }]
    );
    assert.deepEqual(
      webappLogic.extractScreenEffects(dvl, { current_loc: "startFank" }),
      [{ name: "firework" }]
    );
    assert.equal(botApp.getMiniAppAsset(0, "mines", "win.mp3").mime, "audio/mpeg");
    assert.equal(botApp.getMiniAppAsset(0, "mines", "explosion.mp3").mime, "audio/mpeg");
});

it("verifies Telegram Login Widget HMAC-SHA256, signed web session cookies and manual slots 1..7", async () => {
    const cryptoMod = await import("node:crypto");
    const token = "987654:TEST_LOGIN_WIDGET_TOKEN";
    const now = 1_750_000_000;
    const makeLoginPayload = (fields) => {
      const pairs = Object.entries(fields)
        .filter(([, v]) => v !== undefined && v !== null)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const checkStr = pairs.map(([k, v]) => `${k}=${String(v)}`).join("\n");
      const secret = cryptoMod.createHash("sha256").update(token).digest();
      const hash = cryptoMod.createHmac("sha256", secret).update(checkStr).digest("hex");
      return { ...fields, hash };
    };

    const validLogin = makeLoginPayload({
      id: 424242,
      first_name: "Evg",
      username: "evg_if",
      auth_date: now - 30,
    });
    const verified = botMiniApp.verifyTelegramLoginData(validLogin, token, now);
    assert.equal(verified?.chatId, 424242);
    assert.equal(verified?.user?.username, "evg_if");

    assert.equal(botMiniApp.verifyTelegramLoginData({ ...validLogin, first_name: "Evil" }, token, now), null);
    assert.equal(botMiniApp.verifyTelegramLoginData(validLogin, "wrong:token", now), null);
    const expiredLogin = makeLoginPayload({ id: 424242, auth_date: now - 100000 });
    assert.equal(botMiniApp.verifyTelegramLoginData(expiredLogin, token, now), null);

    const sessTok = botMiniApp.createWebSessionToken(verified, token, now, 3600);
    assert.ok(sessTok.includes("."));
    const parsedSess = botMiniApp.verifyWebSessionToken(sessTok, token, now + 100);
    assert.equal(parsedSess?.chatId, 424242);
    assert.equal(parsedSess?.user?.username, "evg_if");
    assert.equal(botMiniApp.verifyWebSessionToken(sessTok + "x", token, now + 100), null);
    assert.equal(botMiniApp.verifyWebSessionToken(sessTok, token, now + 4000), null);

    const parsedCookies = botMiniApp.parseCookieHeader(`foo=1; playqst_sess=${encodeURIComponent(sessTok)}; bar=2`);
    assert.equal(parsedCookies.playqst_sess, sessTok);

    /* Локальные слоты 1..7 + remoteSaver с isAuthed (cookie-авторизация без initData) и extraSlots */
    const map = new Map();
    const st = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
    const fakeSess = {
      _slots: new Map([[3, new Uint8Array([7, 8, 9])]]),
      saveState: () => new Uint8Array([1, 2, 3]),
      saveGss: () => new Uint8Array(0),
      getSlot(n) { return this._slots.get(n) || null; },
      getDirtySlots: () => [],
      clearDirtySlots() {},
    };
    webappStorage.persistLocalSave("hamster1", fakeSess, st);
    const loadedLocal = webappStorage.readLocalSave("hamster1", st);
    assert.ok(loadedLocal.slots["3"]);
    assert.deepEqual(webappLogic.b64ToBytes(loadedLocal.slots["3"]), new Uint8Array([7, 8, 9]));

    const sentSaves = [];
    const saver = webappStorage.createRemoteSaver({
      isApiMode: () => true,
      getInitData: () => "",
      isAuthed: () => true,
      getTurn: () => 5,
      getQuestSha: () => "sha",
      apiHeaders: (x) => x,
      fetchFn: async (_u, init) => {
        sentSaves.push(JSON.parse(init.body));
        return { ok: true };
      },
    });
    saver.schedule({ id: "hamster1" }, fakeSess, { state: "end" }, null, {
      immediate: true,
      extraSlots: { 3: new Uint8Array([7, 8, 9]) },
    });
    await saver.flush();
    assert.equal(sentSaves.length, 1);
    assert.ok(sentSaves[0].slots["3"]);

    const html = fs.readFileSync(path.join(ROOT_DIR, "webapp", "index.html"), "utf8");
    const libSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "library.mjs"), "utf8");
    const ovSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "overlays.mjs"), "utf8");
    assert.ok(html.includes('data-act="slots"'), "index.html must expose Сохранения in ≡ menu");
    assert.ok(libSrc.includes("onOpenAuth") && libSrc.includes("ICON_USER"), "library.mjs must include Telegram login button");
    assert.ok(ovSrc.includes("openSlotsSheet") && ovSrc.includes("fb-auth-row"), "overlays.mjs must support slots sheet & auth prompt");
    const srvSrc = fs.readFileSync(path.join(ROOT_DIR, "server.mjs"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    assert.ok(srvSrc.includes('subPath === "api/auth/telegram-callback"'), "server.mjs must expose GET redirect auth callback");
    assert.ok(srvSrc.includes('subPath === "api/auth/bot-start"') && srvSrc.includes('subPath === "api/auth/bot-poll"'), "server.mjs must expose phone-free bot login endpoints");
    assert.ok(appSrc.includes('setAttribute("data-auth-url"') && appSrc.includes("./api/auth/bot-start"), "app.mjs must support bot deep-link login & widget fallback");

    let fakeNow = 1_750_000_000_000;
    const store = botMiniApp.createBotLoginStore({ ttlMs: 60_000, nowFn: () => fakeNow });
    const started = store.start();
    assert.ok(started.token.length >= 16 && started.pollSecret.length >= 16);
    assert.deepEqual(store.poll(started.token, started.pollSecret), { status: "pending" });
    assert.deepEqual(store.poll(started.token, "wrong_secret"), { status: "invalid" });
    assert.equal(store.approve(started.token, 777001, { first_name: "Evg", username: "evg" }), true);
    assert.equal(store.approve(started.token, 777002, { first_name: "Other" }), false, "approved token cannot be overwritten");
    const done = store.poll(started.token, started.pollSecret);
    assert.equal(done.status, "ok");
    assert.equal(done.auth.chatId, 777001);
    assert.equal(done.auth.user.username, "evg");
    assert.deepEqual(store.poll(started.token, started.pollSecret), { status: "expired" }, "token must be single-use");

    const started2 = store.start();
    fakeNow += 65_000;
    assert.equal(store.approve(started2.token, 777001), false, "expired token must reject approve");
    assert.deepEqual(store.poll(started2.token, started2.pollSecret), { status: "expired" });
});

it("reflows hard-wrapped murq_team prose via reflowSegments(joinLines) while preserving dividers, ASCII, tables, headings, speakers and lists", () => {
    const keys = webappLogic.GAME_SETTING_RULES.map((r) => r.key);
    assert.ok(keys.includes("joinLines"), "GAME_SETTING_RULES must declare joinLines");

    const flatText = (segs) => segs.map((s) => s.text || "").join("");

    /* 1. Проза из :пролог + :идея1_сред (склеивается абзац, но «Объект — ...» остаётся с новой строки) */
    const prose = webappLogic.reflowSegments([
      {
        text:
          "Мечта моя о славе в игрострое тускнеет, как фонарик \n" +
          "«Космос» на пятом часу работы. Заветный проект лежит \n" +
          "былинным богатырём на печи без движения.\n\n" +
          "Игрок должен выбраться из дома ведьмы, к которой попал в беспамятстве\n" +
          "после падения в реку во время грозы.\n" +
          "и телесные повреждения.\n" +
          "Объект — жизнь и здоровье.\n",
        fmt: 0,
      },
    ], 65);
    const pt = flatText(prose);
    assert.ok(pt.includes("как фонарик «Космос» на пятом часу работы. Заветный проект лежит былинным богатырём на печи без движения.\n\n"));
    assert.ok(pt.includes("беспамятстве после падения в реку во время грозы.\n"), "short sentence (<47) must not merge into next line");
    assert.ok(pt.includes("телесные повреждения.\nОбъект — жизнь и здоровье."), "short line before Объект must stay separate");

    /* 2. Многоцветная строка p/pln из :автор сохраняет цвета сегментов */
    const colored = webappLogic.reflowSegments([
      { text: "Игра написана специально на ", color: "#aaaaaa", fmt: 0 },
      { text: "МурКон 0.7 ", color: "#ff55ff", fmt: 0 },
      { text: "— конкурс\nинтерактивной литературы на платформе MURQ.\n", color: "#aaaaaa", fmt: 0 },
    ], 65);
    assert.equal(flatText(colored), "Игра написана специально на МурКон 0.7 — конкурс интерактивной литературы на платформе MURQ.\n");
    assert.ok(colored.some((s) => s.text === "МурКон 0.7 " && s.color === "#ff55ff"), "segment colors preserved across join");

    /* 3. Простые правила: сохраняются разделители, списки, ASCII-арт, таблица и короткие фразы/спикеры, а перенос середины фразы и длинный абзац клеятся */
    const mixed = webappLogic.reflowSegments([
      {
        text:
          "══════════════════════════════════════════════════\n" +
          "Вы пробудили древнюю силу Повелительной Строки\n" +
          "══════════════════════════════════════════════════\n\n" +
          "ПЛН:\n" +
          "Вот так. А теперь мне нужен кофе.\n" +
          "Без кофе у меня буквы трясутся.\n\n" +
          "* Медленная — как толстый лори\n" +
          "* Средняя — как бег трусцой\n\n" +
          "      /\\_/\\ * | *\n" +
          "     ( o.o )(m * '\n" +
          "1 | 0 | 2 | 0 | 0 |\n" +
          "Герой приезжает к брату, а тот беседует с пустотой. Слуги шепчут:\n" +
          "скорбит по невесте, утонула в пруду.\n" +
          "Очень уж она петляет! На раздумья времени нет\n" +
          "— бросайся за ней или выбирай другую.\n",
        fmt: 0,
      },
    ], 65);
    const mt = flatText(mixed);
    assert.ok(mt.includes("═══\nВы пробудили древнюю силу Повелительной Строки\n═══"), "dividers never join");
    assert.ok(mt.includes("ПЛН:\nВот так. А теперь мне нужен кофе.\nБез кофе"), "speakers and short sentences stay separate");
    assert.ok(mt.includes("* Медленная — как толстый лори\n* Средняя"), "bullet lists never join");
    assert.match(mt, /\/\\\_\/\\\s+\*\s\|\s\*\n\s*\(\so\.o\s\)/, "ASCII art never joins");
    assert.ok(mt.includes("1 | 0 | 2 | 0 | 0 |\nГерой"), "table grid rows never join");
    assert.ok(mt.includes("Слуги шепчут: скорбит по невесте"), "long colon line joins with continuation");
    assert.ok(mt.includes("времени нет — бросайся за ней"), "mid-sentence em-dash continuation joins");

    /* 4. Универсальные per-loc правила настроек ({ default, value, locs }) в catalog.json и resolveSettingRule */
    const cat = botApp.loadCatalog();
    const turnir = cat.games.find((g) => g.id === "turnir");
    assert.deepEqual(turnir?.joinLines, { default: 55, value: false, locs: ["1", "4", "282"] });
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: turnir, screen: { current_loc: "230" } }).joinLines, 55);
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: turnir, screen: { current_loc: "4" } }).joinLines, null);

    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
    const ovSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "overlays.mjs"), "utf8");
    const libSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "library.mjs"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    assert.ok(ovSrc.includes('kind === "endmenu" && curGame'), "auto author subtitle must be restricted to endmenu only");
    assert.match(css, /\.sheet-head\s*\{[^}]*margin:\s*0 1rem;/, "modal header divider must be inset from inner margins");
    assert.ok(css.includes(".u-btn.tg-login-btn") && css.includes("#54a9eb"), "bot login button must have theme-proof Telegram blue styling");
  assert.match(css, /\.tg-login-box\s+iframe\s*\{[^}]*color-scheme:\s*light;[^}]*border-radius:\s*8px;/, "Telegram widget iframe must match light color-scheme and 8px clip to prevent Chromium white corners");
  assert.equal(css.includes('html[data-theme="jurq"] .fb-kind.is-active'), false, "obsolete jurq .fb-kind override must be removed");
    assert.ok(css.includes(".lib-icon-auth") && css.includes(".cycle-star") && css.includes("#f5b942"), "corner login spacing and amber cycle star must be styled");
    assert.equal(css.includes(".lib-drawer-row"), false, "obsolete inline URL drawer CSS must be removed");
    assert.ok(libSrc.includes("onOpenImport") && libSrc.includes("ICON_STAR") && libSrc.includes("lib-icon-auth"), "library.mjs must merge import modal, place auth icon in corner, and render cycle star");
    assert.ok(libSrc.includes("ICON_DOWNLOAD") && libSrc.includes("lib-tab-icon") && libSrc.includes('label: "Пройдено"'), "library.mjs must render compact single-row tabs with right-aligned icon tabs");
    assert.ok(css.includes("flex-wrap: nowrap;") && css.includes(".lib-tab:not(.lib-tab-icon) + .lib-tab-icon"), "lib-tabs must stay single-row with icon tabs pushed right");
    assert.ok(css.includes('html[data-theme="urq_dos"] .log .u-input'), "urq_dos input styles must be scoped to .log");
    assert.ok(appSrc.includes("function openImportSheet()") && appSrc.includes("tg-login-btn") && appSrc.includes("form.noValidate = true") && appSrc.includes('urlBtn.textContent = "OK"'), "app.mjs must provide unified import modal with dynamic OK button and blue bot login button");

    assert.equal(webappLogic.isValidQuestUrl("http://rilarhiv.ru/urq/TURNIR.rar"), true);
    assert.equal(webappLogic.isValidQuestUrl("https://urq.plut.info/games"), true);
    assert.equal(webappLogic.isValidQuestUrl(""), false);
    assert.equal(webappLogic.isValidQuestUrl("https://"), false);
    assert.equal(webappLogic.isValidQuestUrl("https://localhost"), false);
    assert.equal(webappLogic.isValidQuestUrl("ftp://example.com/a.qst"), false);
    assert.equal(webappLogic.isValidQuestUrl("javascript:alert(1)"), false);

    assert.equal(cat.games.find((g) => g.id === "murq_team")?.indent, false);
    const effMurqDef = webappLogic.resolveEffectiveGameSettings({
      game: { id: "murq_team", indent: false },
      prefs: { indent: true },
      userPickedIndent: false,
      inLibrary: false,
    });
    assert.equal(effMurqDef.indent, false, "game.indent=false must disable indent by default even when prefs.indent=true");
    const effMurqPicked = webappLogic.resolveEffectiveGameSettings({
      game: { id: "murq_team", indent: false },
      prefs: { indent: true },
      userPickedIndent: true,
      inLibrary: false,
    });
    assert.equal(effMurqPicked.indent, true, "explicit user toggle must override game.indent=false");

    /* 5. Простой рефлоу диалога и защита ASCII-арта без эвристик по пробелам */
    const catLine1 = "  ( o.o )(m * '";
    const catLine2 = "   > ^ < )) *";
    const indentedDialogue = webappLogic.reflowSegments([{
      text:
        " ЧУБЗИК:\n" +
        "   Ты?! …Мне Мурка сказала, что есть работёнка и надо \n" +
        "   тебя подождать.\n\n" +
        `${catLine1}\n${catLine2}\n`,
      fmt: 0,
    }], 65);
    const idTxt = flatText(indentedDialogue);
    assert.ok(idTxt.includes(" ЧУБЗИК:\n   Ты?!"), "short speaker label ending in : must stay separate");
    assert.ok(idTxt.includes("работёнка и надо тебя подождать."), "mid-sentence dialogue line must join cleanly");
    assert.ok(idTxt.includes(`${catLine1}\n${catLine2}`), `ASCII art must never join: got ${JSON.stringify(idTxt)}`);

    /* 6. Изоляция URQL style_* внутри #log, универсальные правила vinnypuh/murq_team, .u-lead-ws и .fb-box без линии */
    assert.ok(appSrc.includes("function urqlVarTarget(vname)") && appSrc.includes('vname === "--bg"'), "URQL style vars except --bg must target elLog so ≡ menu never tints");
    assert.ok(appSrc.includes('ws.className = "u-lead-ws"'), "renderSegmentsInto must wrap leading whitespace in .u-lead-ws");
    assert.match(css, /\.log\s*\{[^}]*color:\s*var\(--fg\);/, ".log must declare color: var(--fg) for scoped URQL textcolor");
    assert.ok(css.includes("> .u-lead-ws {\n  display: none;\n}") || css.includes("> .u-lead-ws"), "CSS must hide .u-lead-ws under html.text-indent");
    assert.doesNotMatch(css, /\.fb-box\s*\{[^}]*border-top:/, ".fb-box must not draw a divider line above feedback");

    const vinny = cat.games.find((g) => g.id === "vinnypuh");
    assert.equal(vinny?.theme, "urq_dos");
    assert.deepEqual(vinny?.overflow, ["0"]);
    assert.deepEqual(vinny?.autofit, ["0"]);
    assert.deepEqual(vinny?.indent, { value: false, locs: ["stih1", "stih2", "stih3"] });
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: vinny, screen: { current_loc: "stih1" }, prefs: { indent: true } }).indent, false);
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: vinny, screen: { current_loc: "6" }, prefs: { indent: true } }).indent, true);

    const murqGame = cat.games.find((g) => g.id === "murq_team");
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: murqGame, screen: { current_loc: "пролог" } }).joinLines, 65);
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: murqGame, screen: { current_loc: "выход" } }).joinLines, null);
    assert.equal(webappLogic.resolveEffectiveGameSettings({ game: murqGame, screen: { current_loc: "отрисовать_карту" } }).joinLines, null);

    const tagItems = [
      { cat: { id: "a", title: "Классика" }, count: 20 },
      { cat: { id: "b", title: "2000-е" }, count: 24 },
      { cat: { id: "c", title: "Цикл: Лифт" }, count: 4 },
      { cat: { id: "d", title: "Переводы" }, count: 1 },
    ];
    assert.deepEqual(webappLogic.buildTagCloudOrder(tagItems, "count").map((x) => x.cat.id), ["b", "a", "c", "d"]);
    assert.deepEqual(webappLogic.buildTagCloudOrder(tagItems, "alpha").map((x) => x.cat.id), ["b", "a", "c", "d"]);
    assert.deepEqual(webappLogic.buildTagCloudOrder(tagItems, "hill").map((x) => x.cat.id), ["d", "a", "b", "c"]);
    assert.equal(webappLogic.calcCloudTagScale(1, 1, 24), 0.76);
    assert.equal(webappLogic.calcCloudTagScale(24, 1, 24), 1.7);
    assert.ok(webappLogic.calcCloudTagScale(24, 1, 24) / webappLogic.calcCloudTagScale(1, 1, 24) >= 2.1, "tag cloud scale mode must provide strong >=2.1x visual size contrast");
    const pg1 = webappLogic.sliceCatalogPage([1, 2, 3, 4, 5], 2);
    assert.deepEqual(pg1, { items: [1, 2], total: 5, shown: 2, remaining: 3 });
    assert.deepEqual(webappLogic.sliceCatalogPage([1, 2], 100), { items: [1, 2], total: 2, shown: 2, remaining: 0 });
    assert.equal(botUploads.DEFAULT_CONFIG.miniApp.pageSize, 100);
    assert.equal(botApp.getMiniAppCatalog(0).pageSize, 100);
    assert.ok(libSrc.includes("tag-cloud-wrap") && libSrc.includes("pendingCloudFlip") && libSrc.includes("el.animate(") && libSrc.includes("renderPagedRows") && libSrc.includes("onPrefetchAuth"), "library.mjs must support corner FLIP cloud, incremental pagination and auth prefetch");

    /* 7. Telegram chat <pre> overflow + web header/gametitle + unified system modals & redesigned ≡ menu */
    assert.deepEqual(murqGame?.overflow, ["выход", "отрисовать_карту"]);
    assert.equal(botCatalog.matchGameOverflowLoc(murqGame, { current_loc: "отрисовать_карту" }), true);
    assert.equal(botCatalog.matchGameOverflowLoc(murqGame, { current_loc: "пролог" }), false);
    assert.equal(botCatalog.matchGameOverflowLoc({ overflow: { default: true, value: false, locs: ["intro"] } }, { current_loc: "intro" }), false);
    const preHtml = botRender.renderScreenHtml(
      "Карта",
      { state: "end", segments: [{ text: "  1 | 0 | 2 |\n  ---------\n", fmt: 1 }] },
      botUploads.DEFAULT_CONFIG,
      true,
      { overflow: true }
    );
    assert.ok(preHtml.includes("<pre>  1 | 0 | 2 |\n  ---------</pre>"), "overflow chat screen must render inside <pre> preserving leading spaces without nested tags");
    const preChunks = botRender.splitHtmlSafely("<pre>" + "1234567890 ".repeat(40) + "</pre>", 140);
    assert.ok(preChunks.length >= 3 && preChunks[0].endsWith("</pre>") && preChunks[1].startsWith("<pre>"), "splitHtmlSafely must balance <pre> across chunks");

    const htmlSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "index.html"), "utf8");
    assert.ok(htmlSrc.includes("<title>Текстовые игры</title>"), "index.html title must be Текстовые игры");
    assert.ok(htmlSrc.includes('class="fab-toggles"') && htmlSrc.includes('data-act="join"') && htmlSrc.includes('data-act="fullscreen"') && htmlSrc.includes('class="fab-tgl"'), "index.html must expose compact label-only toggle tray with lazy joinLines and Fullscreen");
    assert.ok(css.includes("html.in-tg .safe-top-mask") && css.includes(".sheet:not(.is-game-sheet)") && css.includes(".fab-tgl.is-on") && css.includes(".tag-cloud-wrap"), "style.css must scope TG header padding to in-tg, unify system modals/menu, style flat/filled toggles and corner cloud button");
    assert.match(css, /\.u-btn\.tg-login-btn\s*\{[^}]*width:\s*fit-content;/, "custom Telegram login button must size naturally to fit content");
    assert.equal(appSrc.includes("u-btn-block tg-login-btn"), false, "custom Telegram login button must not use u-btn-block");
    assert.ok(libSrc.includes('hTitle.textContent = "Текстовые игры"') && libSrc.includes("Библиотека urq-игр. Поддержка .qst, .qs1, .qs2, .qsz и архивов .zip, .rar, .7z"), "library.mjs must render updated title and subtitle");
    assert.ok(htmlSrc.includes('class="fab-row"') && htmlSrc.includes('id="mi-theme" class="fab-chip"'), "index.html must preserve label/button separation in ≡ menu rows");
    assert.match(css, /\.fab-chip::after\s*\{[^}]*color:\s*inherit;/, ".fab-chip chevron must inherit button color for high_contrast readability");
    assert.match(css, /\.fab-tgl,\s*\.fab-act\s*\{[^}]*flex:\s*1 1 auto;/, "toggles and action buttons must stretch evenly across row width");
    assert.ok(css.includes(".tg-widget-cache") && css.includes(".lib-pager"), "style.css must style offscreen TG widget cache and library pager");
    assert.equal(htmlSrc.includes('class="fab-sep"'), false, "≡ menu must separate sections with whitespace instead of .fab-sep line");
    assert.ok(htmlSrc.includes('class="fab-act fab-act-full" data-act="slots"') && htmlSrc.includes('id="mi-fit"') && htmlSrc.includes('data-act="fit11"'), "≡ menu must give Сохранения its own row and expose Масштаб 1:1 toggle");
    assert.ok(htmlSrc.includes('id="mi-btnlayout-btn"') && htmlSrc.includes('id="mi-hotkeys"') && htmlSrc.includes("Размер экрана"), "≡ menu must expose Размер экрана, lazy Кнопки layout row and Цифры 1–9 toggle");
    assert.match(css, /\.fab-toggles\s*\{[^}]*margin:\s*0\.42rem 0;\s*border:\s*0;\s*background:\s*transparent;/, ".fab-toggles container must have vertical air margin and no border/background");
    assert.match(css, /html\[data-theme="fireurq"\] \.log \.u-btn,\s*html\[data-theme="fireurq"\] \.sheet\.is-game-sheet \.u-btn\s*\{[^}]*border-radius:\s*9px;\s*corner-shape:\s*squircle;/, "FireURQ buttons must use rounded rectangle with progressive squircle corner-shape");
    assert.match(css, /\.fit-btn\.is-active\s*\{\s*color:\s*var\(--fg\);/, "active 1:1 fit icon must highlight white (var(--fg)), not green");
    assert.ok(appSrc.includes("const showBtn = available && overlays.isToolsOpen();") && ovSrc.includes('act === "fit11"'), "#fit-btn must live in hidden pill tools and mirror ≡ Масштаб 1:1 toggle");
    assert.match(css, /\.lib-search-clear\s*\{[^}]*background:\s*transparent;/, "search clear × must render as plain transparent link without box");
    assert.match(css, /\.fab-menu\s*\{[^}]*border-radius:\s*var\(--radius\);/, "≡ menu must use exact var(--radius) matching modal sheets");
    assert.match(css, /\.fab-tgl\s*\{[^}]*border:\s*1px solid var\(--btn-border\);[^}]*background:\s*transparent;/, "OFF toggles must keep button border with transparent background");
    assert.doesNotMatch(css, /^\.inv-item\s*\{[^}]*border:/m, "inventory items must not have box borders");
    assert.ok(css.includes('html[data-urq-btnlayout="column"]') && css.includes('html[data-urq-btnlayout="tiles"]') && css.includes('html[data-urq-btnlayout="grid3"]') && css.includes('html[data-urq-btnlayout="list"]'), "style.css must define all 4 theme-neutral button layouts");
    assert.ok(css.indexOf('html .u-choices[data-txt-align="center"] .u-btn') > css.indexOf('html[data-urq-btnlayout="column"]'), "explicit [data-txt-align] must come after theme and btnlayout rules so btntxtalign=3 centers witch buttons");
    assert.ok(css.includes('html[data-theme="jurq"] .log .u-btn .u-btn-key') && css.includes("is-menu-btn"), "jURQ theme must reproduce original jurq button, hotkey keycap and menu-trigger styles");
    assert.ok(ovSrc.includes('is-game-sheet", kind === "menu" || kind === "inv"') && ovSrc.includes("function toggleFabMenu(") && ovSrc.includes("function moveFabMenuFocus("), "overlays.mjs must keep %-menu/inv in game theme, move focus into menu and support arrow navigation");
    assert.ok(appSrc.includes('classList.toggle("in-tg"') && appSrc.includes("curScreen?.title") && appSrc.includes("onToggleJoin") && appSrc.includes("onToggleFullscreen") && appSrc.includes("overlays.toggleFabMenu(true)") && appSrc.includes('!elFabMenu.classList.contains("hidden")') && appSrc.includes("function prefetchTelegramAuth()"), "app.mjs must wire in-tg, gametitle header, joinLines, Fullscreen, Escape toggle, menu hotkey guard and TG auth prefetch");
});

it("wires Stage E2.2 pointer events (draggable, drag scaling, touch hover skip, click suppression & cancel on clear) in webapp/decor.mjs", async () => {
    const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);

    function makeEl(tag) {
      const classes = new Set();
      const listeners = new Map();
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        dataset: {},
        attrs: {},
        children: [],
        parentNode: null,
        clientWidth: 400,
        clientHeight: 300,
        get className() { return Array.from(classes).join(" "); },
        set className(v) {
          classes.clear();
          for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
        },
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
          toggle: (x, f) => {
            const on = f === undefined ? !classes.has(x) : Boolean(f);
            if (on) classes.add(x); else classes.delete(x);
            return on;
          },
        },
        get nextElementSibling() {
          if (!this.parentNode) return null;
          const idx = this.parentNode.children.indexOf(this);
          return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
        getBoundingClientRect() { return { left: 10, top: 20, width: 400, height: 300 }; },
        closest(sel) { return sel === ".u-decor-item" && classes.has("u-decor-item") ? this : null; },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
          const arr = listeners.get(type);
          if (!arr) return;
          const i = arr.indexOf(fn);
          if (i >= 0) arr.splice(i, 1);
        },
        dispatch(type, ev) {
          for (const fn of [...(listeners.get(type) || [])]) fn(ev);
        },
        appendChild(ch) {
          if (ch.parentNode) ch.remove();
          ch.parentNode = this;
          this.children.push(ch);
          return ch;
        },
        append(...list) { for (const c of list) this.appendChild(c); },
        insertBefore(ch, ref) {
          if (ch.parentNode) ch.remove();
          ch.parentNode = this;
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx >= 0) this.children.splice(idx, 0, ch);
          else this.children.push(ch);
          return ch;
        },
        remove() {
          if (!this.parentNode) return;
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        },
      };
    }

    const winListeners = new Map();
    const mockWin = {
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = winListeners.get(type);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      emit(type, ev) {
        for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
      },
    };
    const mockDoc = {
      body: makeEl("body"),
      documentElement: makeEl("html"),
      visibilityState: "visible",
      createElement: (t) => makeEl(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), parentNode: null, remove() {} }),
    };
    const stage = makeEl("main");
    const log = makeEl("div");
    stage.appendChild(log);

    const ptrCalls = [];
    const domClicks = [];
    let nowMs = 5000;

    const ctrl = decorMod.createDecorController({
      elStage: stage,
      elLog: log,
      elLibrary: null,
      assetResolver: { resolveUrl: (x) => `blob:${x}` },
      onAction: (aid) => domClicks.push(aid),
      onPointerEvent: (kind, x, y, btn) => {
        ptrCalls.push({ kind, x, y, btn });
        if (kind === 1) {
          return {
            ok: true,
            consumed: true,
            actionFired: false,
            screen: {
              scene: { w: 800, h: 600, textpane: [20, 20, 760, 560] },
              decors: [{ name: "card", type: "CLICKAREA", x: 100, y: 100, w: 100, h: 120, z: -5, action_id: "flip", draggable: true, dragging: true, has_hover: true }],
            },
          };
        }
        return { ok: true, consumed: true, actionFired: kind === 2, screen: null };
      },
      doc: mockDoc,
      win: mockWin,
      nowFn: () => nowMs,
    });

    ctrl.render({
      scene: { w: 800, h: 600, textpane: [20, 20, 760, 560] },
      decors: [{ name: "card", type: "CLICKAREA", x: 100, y: 100, w: 100, h: 120, z: -5, action_id: "flip", draggable: true, has_hover: true }],
    }, "canvas");

    const fgLayer = stage.children[0].children[0].children[0].children[2];
    const cardEl = fgLayer.children[0];
    assert.equal(cardEl.classList.contains("is-draggable"), true);
    assert.equal(cardEl.classList.contains("is-dragging"), false);

    /* Touch hover не должен отправляться в WASM */
    mockWin.emit("pointermove", { type: "pointermove", pointerType: "touch", clientX: 80, clientY: 90 });
    assert.equal(ptrCalls.length, 0, "touch move without active drag must not emulate onhover");

    /* Mouse hover пересчитывает координаты холста 800x600 из rect 400x300 (x2) */
    mockWin.emit("pointermove", { type: "pointermove", pointerType: "mouse", clientX: 60, clientY: 70 });
    assert.deepEqual(ptrCalls[0], { kind: 0, x: 100, y: 100, btn: 0 });

    /* Drag DOWN -> is-dragging=true + подавление двойного DOM click */
    mockWin.emit("pointerdown", { type: "pointerdown", pointerType: "mouse", pointerId: 7, button: 0, clientX: 60, clientY: 70, target: cardEl, preventDefault() {} });
    assert.equal(ptrCalls[1].kind, 1);
    assert.equal(cardEl.classList.contains("is-dragging"), true);
    cardEl.dispatch("click", { preventDefault() {}, stopPropagation() {} });
    assert.equal(domClicks.length, 0, "DOM click must be suppressed right after C11 consumed pointerdown");

    /* clear() отменяет активный drag через PTR.CANCEL (kind=4) и снимает слушатели */
    ctrl.clear();
    assert.equal(ptrCalls[ptrCalls.length - 1].kind, 4, "clear() must send PTR.CANCEL for active drag");
    assert.equal((winListeners.get("pointermove") || []).length, 0, "clear() must remove window pointer listeners");
});

it("clamps overflowing skin textpane to canvas bounds and skips duplicate auto mode in screen/layout cycles", async () => {
    const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);
    function makeMockNode(tag) {
      const classes = new Set();
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        dataset: {},
        children: [],
        parentNode: null,
        clientWidth: 1000,
        clientHeight: 700,
        get className() { return Array.from(classes).join(" "); },
        set className(v) {
          classes.clear();
          for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
        },
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
          toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); if (on) classes.add(x); else classes.delete(x); return on; },
        },
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        appendChild(ch) { if (ch.parentNode) ch.remove(); ch.parentNode = this; this.children.push(ch); return ch; },
        append(...list) { for (const c of list) this.appendChild(c); },
        insertBefore(ch, ref) { if (ch.parentNode) ch.remove(); ch.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, ch); else this.children.push(ch); return ch; },
        remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; },
      };
    }
    const mockDoc = {
      body: makeMockNode("body"),
      createElement: (t) => makeMockNode(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), remove() {} }),
    };
    const stage = makeMockNode("main");
    const log = makeMockNode("div");
    stage.appendChild(log);
    const ctrl = decorMod.createDecorController({
      elStage: stage,
      elLog: log,
      elLibrary: null,
      assetResolver: { resolveUrl: () => "" },
      doc: mockDoc,
    });
    ctrl.render({ scene: { w: 1000, h: 700, textpane: [520, 90, 500, 620] }, decors: [] }, "fit");
    assert.equal(log.style.width, "480px", "textpane width must clamp to canvasW - left");
    assert.equal(log.style.height, "610px", "textpane height must clamp to canvasH - top");
    ctrl.clear();

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
    assert.ok(appSrc.includes('.filter((c) => !c || c !== autoCat)'), "onCycleDecorMode must skip duplicate autoCat step");
    assert.ok(appSrc.includes('.filter((m) => !m || m !== autoLayout)'), "onCycleBtnLayout must skip duplicate autoLayout step");
    assert.match(css, /\.log\.u-canvas-textpane\s*\{[^}]*line-height:\s*1\.22;/, "canvas textpane must use compact desktop-faithful line-height");
});

it("slices 3-slice skin.xml <buttonframe> states in webapp/decor.mjs, unlocks button text contrast and respects high_contrast", async () => {
    const bfStyle = {
      style_buttons_text_normal: "#bbbbbb",
      style_buttons_text_focused: "#ffffff",
      style_buttons_text_disabled: "#606060",
      style_buttons_text_pressed: "#ffeeaa",
    };
    const onJurqWithBf = webappLogic.mapUrqlStyleToCss(bfStyle, "jurq", { hasButtonFrame: true });
    assert.equal(onJurqWithBf.vars["--btn-fg"], "#bbbbbb");
    assert.equal(onJurqWithBf.vars["--btn-h-fg"], "#ffffff");
    assert.equal(onJurqWithBf.vars["--btn-d-fg"], "#606060");
    assert.equal(onJurqWithBf.vars["--btn-p-fg"], "#ffeeaa");
    const onHcWithBf = webappLogic.mapUrqlStyleToCss(bfStyle, "high_contrast", { hasButtonFrame: true });
    assert.equal(onHcWithBf.vars["--btn-fg"], undefined);

    assert.match(webappLogic.resolveFontFamilyCss("PT Serif[20]").cssFamily, /Georgia/);
    const georgia = webappLogic.resolveFontFamilyCss("georgia.ttf[17]");
    assert.equal(georgia.loadFile, "georgia.ttf");
    assert.match(georgia.cssFamily, /Georgia/);

    const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);
    function makeMockNode(tag) {
      const classes = new Set();
      const cssVars = new Map();
      const styleObj = {
        setProperty: (k, v) => cssVars.set(k, String(v)),
        removeProperty: (k) => cssVars.delete(k),
        getPropertyValue: (k) => cssVars.get(k) || "",
      };
      return {
        tagName: String(tag).toUpperCase(),
        style: styleObj,
        _vars: cssVars,
        dataset: {},
        children: [],
        parentNode: null,
        clientWidth: 1000,
        clientHeight: 700,
        get className() { return Array.from(classes).join(" "); },
        set className(v) {
          classes.clear();
          for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
        },
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
          toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); if (on) classes.add(x); else classes.delete(x); return on; },
        },
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        appendChild(ch) { if (ch.parentNode) ch.remove(); ch.parentNode = this; this.children.push(ch); return ch; },
        append(...list) { for (const c of list) this.appendChild(c); },
        insertBefore(ch, ref) { if (ch.parentNode) ch.remove(); ch.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, ch); else this.children.push(ch); return ch; },
        remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; },
      };
    }

    const slices = [];
    const docEl = makeMockNode("html");
    docEl.dataset.theme = "fireurq";
    const mockDoc = {
      body: makeMockNode("body"),
      documentElement: docEl,
      createElement: (t) => {
        if (t === "canvas") {
          const c = {
            width: 0,
            height: 0,
            _lastDraw: null,
            getContext() {
              return {
                clearRect() {},
                drawImage(_img, sx, sy, sw, sh) {
                  c._lastDraw = { sx, sy, sw, sh };
                  slices.push({ sx, sy, sw, sh });
                },
              };
            },
            toDataURL() {
              return `data:image/png;base64,MOCK_${c._lastDraw?.sx}_${c._lastDraw?.sy}`;
            },
          };
          return c;
        }
        return makeMockNode(t);
      },
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), remove() {} }),
    };

    class MockImage {
      constructor() {
        this.naturalWidth = 800;
        this.naturalHeight = 200;
        this.onload = null;
        this.onerror = null;
      }
      set src(v) {
        this._src = v;
        if (this.onload) this.onload();
      }
    }

    const stage = makeMockNode("main");
    const log = makeMockNode("div");
    stage.appendChild(log);
    const bfEvents = [];
    const fontLoads = [];

    const ctrl = decorMod.createDecorController({
      elStage: stage,
      elLog: log,
      elLibrary: null,
      assetResolver: { resolveUrl: (f) => `blob:${f}` },
      onEnsureCustomFont: (id, file) => fontLoads.push({ id, file }),
      onButtonFrameChange: (on) => bfEvents.push(on),
      doc: mockDoc,
      win: { Image: MockImage },
    });

    ctrl.render({
      scene: {
        w: 1000,
        h: 700,
        textpane: [520, 90, 480, 600],
        buttonframe: { file: "furq_texture3.png", tx: 566, ty: 49, w: 45, h: 40, lw: 17, mw: 8, font: "georgia.ttf[17]" },
      },
      decors: [],
    }, "fit");

    assert.equal(ctrl.hasButtonFrame(), true);
    assert.equal(log.classList.contains("u-has-bframe"), true);
    assert.deepEqual(
      slices.map((s) => [s.sx, s.sw]),
      [
        [566, 17], [583, 8], [591, 20],
        [611, 17], [628, 8], [636, 20],
        [656, 17], [673, 8], [681, 20],
      ],
      "must slice only 3 canonical FireURQ textpane states (0/1/2, never pressed st=3 at 701) into left/mid/right parts"
    );
    assert.equal(log._vars.get("--u-bf-lw"), "17px");
    assert.equal(log._vars.get("--u-bf-rw"), "20px");
    assert.equal(log._vars.get("--u-bf-h"), "40px");
    assert.match(log._vars.get("--u-bf-l-focused"), /MOCK_656_49/);
    assert.match(log._vars.get("--u-bf-m-focused"), /MOCK_673_49/);
    assert.match(log._vars.get("--u-bf-r-focused"), /MOCK_681_49/);
    assert.equal(fontLoads[0]?.file, "georgia.ttf");
    assert.deepEqual(bfEvents, [true]);

    docEl.dataset.theme = "high_contrast";
    ctrl.syncTheme();
    assert.equal(ctrl.hasButtonFrame(), false);
    assert.equal(log.classList.contains("u-has-bframe"), false);
    assert.deepEqual(bfEvents, [true, false]);

    docEl.dataset.theme = "fireurq";
    ctrl.syncTheme();
    assert.equal(ctrl.hasButtonFrame(), true);
    ctrl.clear();
    assert.equal(ctrl.hasButtonFrame(), false);
    assert.equal(log.classList.contains("u-has-bframe"), false);

    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
    assert.ok(
      css.includes(".log.u-has-bframe") &&
      css.includes("var(--u-bf-l-normal), var(--u-bf-r-normal), var(--u-bf-m-normal)") &&
      css.includes("calc(var(--u-bf-lw, 16px) - 1px)"),
      "style.css must render seamless 3-layer background-image .u-has-bframe buttons with 1px middle overlap"
    );
    assert.equal(css.includes("border-image-slice:"), false, "must not use seam-prone border-image-slice for <buttonframe>");
});

it("enforces P1 audit fixes (resetScriptSlots symmetry, single preSaved, assertSameOrigin on import, zero JSON.stringify in decor.mjs & config parity)", async () => {
    /* 1. resetScriptSlots удаляет скриптовые слоты (0, 12), но сохраняет ручные (1..7) */
    const cid = 777055;
    const stB64 = Buffer.from("STATE_SLOTS_SYM", "utf8").toString("base64");
    const blob0 = Buffer.from("SLOT_0", "utf8").toString("base64");
    const blob3 = Buffer.from("SLOT_3", "utf8").toString("base64");
    const blob12 = Buffer.from("SLOT_12", "utf8").toString("base64");
    botApp.putMiniAppSave(cid, "hamster1", {
      state_b64: stB64,
      turn: 2,
      slots: { "0": blob0, "3": blob3, "12": blob12 },
    });
    botApp.putMiniAppSave(cid, "hamster1", {
      state_b64: stB64,
      turn: 1,
      resetScriptSlots: true,
    });
    const afterReset = botApp.getMiniAppSave(cid, "hamster1");
    assert.deepEqual(Object.keys(afterReset.slots), ["3"]);
    assert.equal(afterReset.slots["3"], blob3);

    /* 2. preSaved позволяет избежать повторного вызова saveState()/saveGss() */
    let saveCalls = 0;
    const mockStMap = new Map();
    const mockSt = {
      getItem: (k) => (mockStMap.has(k) ? mockStMap.get(k) : null),
      setItem: (k, v) => mockStMap.set(k, String(v)),
      removeItem: (k) => mockStMap.delete(k),
    };
    const mockSess = {
      saveState() { saveCalls++; return new Uint8Array([1, 2, 3]); },
      saveGss() { saveCalls++; return new Uint8Array([4]); },
      getDirtySlots: () => [],
      clearDirtySlots() {},
    };
    const pre = { state: new Uint8Array([9, 8]), gss: new Uint8Array([7]) };
    webappStorage.persistLocalSave("hamster1", mockSess, mockSt, pre);
    const remotePayloads = [];
    const saver = webappStorage.createRemoteSaver({
      isApiMode: () => true,
      getInitData: () => "ok",
      getTurn: () => 2,
      getQuestSha: () => "sha",
      apiHeaders: (x) => x,
      fetchFn: async (_u, init) => { remotePayloads.push(JSON.parse(init.body)); return { ok: true }; },
    });
    saver.schedule({ id: "hamster1" }, mockSess, { state: "end" }, null, {
      immediate: true,
      resetScriptSlots: true,
      preSaved: pre,
    });
    await saver.flush();
    assert.equal(saveCalls, 0, "preSaved must avoid extra saveState/saveGss calls");
    assert.equal(remotePayloads[0]?.resetScriptSlots, true);

    /* 3. Паритет ключей config.json и DEFAULT_CONFIG + assertSameOrigin + отсутствие JSON.stringify в decor.mjs */
    const cfgDisk = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "config.json"), "utf8"));
    assert.deepEqual(Object.keys(cfgDisk).sort(), Object.keys(botUploads.DEFAULT_CONFIG).sort());
    assert.deepEqual(Object.keys(cfgDisk.texts).sort(), Object.keys(botUploads.DEFAULT_CONFIG.texts).sort());

    const srvSrc = fs.readFileSync(path.join(ROOT_DIR, "server.mjs"), "utf8");
    const decorSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "decor.mjs"), "utf8");
    assert.match(srvSrc, /subPath === "api\/import-url"[\s\S]{0,80}assertSameOrigin\(req\)/);
    assert.match(srvSrc, /subPath === "api\/import-file"[\s\S]{0,80}assertSameOrigin\(req\)/);
    assert.equal(decorSrc.includes("JSON.stringify("), false, "decor.mjs must not call JSON.stringify inside 60 FPS render loop");
});

it("supports fit/fit-w/fit-h skin modes, resetView on transitions and perceptual WCAG auto-contrast for inline colors", async () => {
    /* 1. Автоконтраст инлайн-цветов (Команда MURQ синий на urq_dos и светлые цвета на jURQ) */
    const adjBlueDos = webappLogic.adjustTextColorForBg("#0000ff", "#22252a", 4.8);
    assert.notEqual(adjBlueDos.toLowerCase(), "#0000ff", "pure blue on urq_dos must be lightened for readability");
    const parseRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    const relLum = (rgb) => {
      const lin = rgb.map((c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const ratio = (a, b) => {
      const l1 = relLum(parseRgb(a));
      const l2 = relLum(parseRgb(b));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const blueRgb = parseRgb(adjBlueDos);
    assert.ok(ratio(adjBlueDos, "#22252a") >= 4.75, `expected readable contrast >= 4.75, got ${ratio(adjBlueDos, "#22252a")}`);
    assert.ok(blueRgb[2] > blueRgb[1] && blueRgb[1] > blueRgb[0], `adjusted blue must stay sky-blue, got ${adjBlueDos}`);

    /* Уже читаемые цвета не трогаем */
    assert.equal(webappLogic.adjustTextColorForBg("#00ffff", "#22252a", 4.8), "#00ffff");
    assert.equal(webappLogic.adjustTextColorForBg("#0000ff", "#ffffff", 4.8), "#0000ff");

    /* Светлая тема (jURQ): жёлтый и циан затемняются до читаемого контраста */
    const adjYellowLight = webappLogic.adjustTextColorForBg("#ffff00", "#ffffff", 4.8);
    const adjCyanLight = webappLogic.adjustTextColorForBg("#00ffff", "#ffffff", 4.8);
    assert.ok(ratio(adjYellowLight, "#ffffff") >= 4.75);
    assert.ok(ratio(adjCyanLight, "#ffffff") >= 4.75);

    /* high_contrast (AAA 7.0) */
    const adjBlueHc = webappLogic.adjustTextColorForBg("#0000ff", "#000000", 7.0);
    assert.ok(ratio(adjBlueHc, "#000000") >= 6.95);

    /* 2. Режимы fit / fit-w / fit-h в logic.mjs и decor.mjs + resetView() */
    assert.equal(
      webappLogic.resolveDecorRenderMode({ manualDecorMode: "fit-w", screen: { scene: { w: 1000, h: 700 } } }),
      "fit-w"
    );
    assert.equal(
      webappLogic.resolveDecorRenderMode({ manualDecorMode: "fit-h", screen: { scene: { w: 1000, h: 700 } } }),
      "fit-h"
    );

    const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);
    function makeMockNode(tag, cw = 400, ch = 800) {
      const classes = new Set();
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        dataset: {},
        children: [],
        parentNode: null,
        clientWidth: cw,
        clientHeight: ch,
        scrollLeft: 0,
        scrollTop: 0,
        get className() { return Array.from(classes).join(" "); },
        set className(v) {
          classes.clear();
          for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
        },
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
          toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); if (on) classes.add(x); else classes.delete(x); return on; },
        },
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        appendChild(chNode) { if (chNode.parentNode) chNode.remove(); chNode.parentNode = this; this.children.push(chNode); return chNode; },
        append(...list) { for (const c of list) this.appendChild(c); },
        insertBefore(chNode, ref) { if (chNode.parentNode) chNode.remove(); chNode.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, chNode); else this.children.push(chNode); return chNode; },
        remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; },
      };
    }
    const mockDoc = {
      body: makeMockNode("body"),
      createElement: (t) => makeMockNode(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), remove() {} }),
    };
    /* Портретный экран 400×800 и альбомный скин 1000×700 */
    const stage = makeMockNode("main", 400, 800);
    const log = makeMockNode("div");
    stage.appendChild(log);
    const ctrl = decorMod.createDecorController({
      elStage: stage,
      elLog: log,
      elLibrary: null,
      assetResolver: { resolveUrl: () => "" },
      doc: mockDoc,
    });
    const scr = { scene: { w: 1000, h: 700, textpane: [20, 55, 760, 525] }, decors: [] };

    ctrl.render(scr, "fit");
    const scrollEl = stage.children[0];
    const worldEl = scrollEl.children[0].children[0];
    assert.equal(worldEl.style.transform, "scale(0.4)", "fit on 400x800 for 1000x700 must scale to 0.4");

    ctrl.render(scr, "fit-h");
    assert.equal(worldEl.style.transform, `scale(${800 / 700})`, "fit-h must fill viewport height");

    ctrl.render(scr, "fit-w");
    assert.equal(worldEl.style.transform, "scale(0.4)", "fit-w must fill viewport width");

    /* toggleFit в fit-h переключает 1:1 и возвращает обратно в fit-h */
    ctrl.render(scr, "fit-h");
    ctrl.toggleFit();
    assert.equal(ctrl.getMode(), "canvas");
    assert.equal(worldEl.style.transform, "scale(1)");
    ctrl.toggleFit();
    assert.equal(ctrl.getMode(), "fit-h");

    /* resetView() сбрасывает прокрутку и заново вписывает активный режим */
    scrollEl.scrollLeft = 240;
    scrollEl.scrollTop = 180;
    ctrl.resetView();
    assert.equal(scrollEl.scrollLeft, 0);
    assert.equal(scrollEl.scrollTop, 0);
    assert.equal(worldEl.style.transform, `scale(${800 / 700})`);
    ctrl.clear();

    const html = fs.readFileSync(path.join(ROOT_DIR, "webapp", "index.html"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
    const ovSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "overlays.mjs"), "utf8");
    assert.ok(html.includes('id="mi-reset-view"') && html.includes('data-act="reset-view"'), "≡ menu must expose Сброс вида toggle");
    assert.ok(html.includes('id="mi-font-reset"') && html.includes('data-act="font-reset"'), "≡ menu must expose 100% font reset button");
    assert.ok(
      html.includes('id="mi-scale-row"') &&
      html.includes('data-act="scale-fit"') &&
      html.includes('data-act="scale-fit-w"') &&
      html.includes('data-act="scale-fit-h"') &&
      html.includes('data-act="scale-canvas"'),
      "≡ menu must expose 4 direct Вписывание icon buttons (whole/width/height/1:1)"
    );
    assert.equal(html.includes("Холст"), false, "≡ menu must use clear user-facing labels instead of 'Холст'");
    assert.ok(ovSrc.includes('act === "reset-view"') && ovSrc.includes('act === "font-reset"') && ovSrc.includes('act === "scale-fit-h"'), "overlays.mjs must dispatch reset-view, font-reset and scale icons");
    assert.ok(appSrc.includes("decorCtrl.resetView()") && appSrc.includes("refreshInlineTextColors()") && appSrc.includes("const showToggle = available && !canvasFitState.active;"), "app.mjs must wire resetView, inline auto-contrast and avoid duplicate 1:1 toggle in skin mode");

    /* 3. Снятие лимита 20 МБ и прозрачные плавающие шапка/пилюля поверх 100% экрана */
    const cfgDisk = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "config.json"), "utf8"));
    const srvSrc = fs.readFileSync(path.join(ROOT_DIR, "server.mjs"), "utf8");
    const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
    assert.equal(cfgDisk.uploads.maxFileBytes, 0, "config.json uploads.maxFileBytes must be 0 (no 20 MB cap)");
    assert.equal(cfgDisk.urlImport.maxFileBytes, 0, "config.json urlImport.maxFileBytes must be 0 (no 20 MB cap)");
    assert.equal(botUploads.DEFAULT_CONFIG.uploads.maxFileBytes, 0, "DEFAULT_CONFIG uploads.maxFileBytes must be 0");
    assert.equal(appSrc.includes("Файл больше 20 МБ"), false, "webapp/app.mjs must not enforce 20 MB cap on local files");
    assert.ok(srvSrc.includes("const MAX_IMPORT_BODY_BYTES = 0;"), "server.mjs must not hardcode 20 MB import cap");
    assert.match(css, /\.bottombar\s*\{[^}]*position:\s*fixed;[^}]*background:\s*transparent;[^}]*pointer-events:\s*none;/, ".bottombar must float transparently with click-through empty space");
    assert.match(css, /\.safe-top-mask\s*\{[^}]*position:\s*fixed;[^}]*pointer-events:\s*none;/, ".safe-top-mask must float with click-through sides");
    assert.ok(css.includes("calc(3.2rem + var(--safe-bottom))") && css.includes(".log.u-canvas-textpane .u-turn:last-child"), "text log and skin textpane must reserve bottom scroll clearance so choices never sit under floating controls");

    /* 4. Регрессии скина «Игра»: точные цвета, кегль TEXT-декораторов, paraspacing=28, запрет text-indent на холсте и нет ложного Финала при IMGBUTTON */
    const gf46 = webappLogic.resolveFontFamilyCss("georgia.ttf[46,1,0,0xffefcf8f]");
    assert.equal(gf46.size, 46);
    assert.equal(gf46.bold, false);
    const gfSty = webappLogic.resolveFontFamilyCss("serif[22, bold, italic, u=1]");
    assert.equal(gfSty.size, 22);
    assert.equal(gfSty.bold, true);
    assert.equal(gfSty.italic, true);
    assert.equal(gfSty.underline, true);

    const skinMap = webappLogic.mapUrqlStyleToCss(
      { style_colors_textcolor: "#2a1b10", style_paraspacing: 28, style_linespacing: 8 },
      "urq_dos",
      { hasSkinCanvas: true }
    );
    assert.equal(skinMap.vars["--fg"], "#2a1b10", "explicit author textcolor on skin canvas must never be dropped");
    assert.equal(skinMap.vars["--urq-para-gap"], "28px", "paraspacing=28 must not be clamped to 24px");
    assert.equal(skinMap.vars["--urq-line-gap"], "8px");

    assert.equal(
      webappLogic.detectEnding({}, {
        state: "end",
        buttons: [],
        links: [],
        decors: [{ name: "btn", type: "imgbutton", action_id: "4", enabled: true }],
      }),
      null,
      "interactive decorator buttons must prevent false deadend ending"
    );

    assert.ok(css.includes("html.text-indent .log:not(.u-canvas-textpane)"), "text-indent must not strip author drop-cap spaces on skin canvases");
    assert.ok(appSrc.includes("if (inSkinCanvas)") && appSrc.includes("enabled: false"), "auto-contrast must never mutate explicit author colors on skin canvases");

    /* Проверка размера шрифта и auto_w у TEXT-декоратора в decor.mjs */
    const stage2 = makeMockNode("main", 1280, 800);
    const log2 = makeMockNode("div");
    stage2.appendChild(log2);
    const ctrl2 = decorMod.createDecorController({
      elStage: stage2,
      elLog: log2,
      elLibrary: null,
      assetResolver: { resolveUrl: () => "" },
      doc: mockDoc,
    });
    ctrl2.render({
      scene: { w: 1280, h: 800, textpane: [400, 170, 525, 600] },
      decors: [{
        name: "t",
        type: "text",
        x: 521,
        y: 603,
        z: 0,
        w: 117,
        h: 18,
        color: "#3c2e1a",
        text: "Выбрать героя",
        font: "georgia.ttf[46,1,0,0xffefcf8f]",
        auto_w: true,
      }],
    }, "fit");
    const bg2 = stage2.children[0].children[0].children[0].children[0];
    const txtEl = bg2.children[0];
    assert.equal(txtEl.style.fontSize, "46px", "TEXT decor must apply exact font size from font spec");
    assert.equal(txtEl.style.width, "", "auto_w TEXT decor must not clamp to narrow headless width estimate");
    assert.equal(txtEl.style.whiteSpace, "pre");
    ctrl2.clear();

    assert.match(css, /\.u-canvas-world\s*\{[^}]*--font-scale:\s*1;/, "fixed skin canvas must lock --font-scale to 1 so user font % does not break skin layout");
    assert.ok(!css.includes("top: -2px;"), "jurq .u-link must not shift top:-2px on hover (causes hover jitter and missed clicks)");
  assert.ok(css.includes("html[data-theme] .log.u-canvas-textpane .u-link:hover") && css.includes("background: transparent;"), "skin canvas links must stay clean without hover highlight box");
    assert.ok(css.includes(".log.u-canvas-textpane.u-tp-passthrough") && css.includes("var(--u-ib-x2,") && css.includes("var(--u-ib-x3,"), "CSS must support textpane passthrough and 4-state IMGBUTTON hover/active/disabled sprites");
    assert.ok(appSrc.includes('ws.appendChild(buildStyledSpan(wsMatch[0], Number(sg.fmt) || 0, "", sg, { autoContrast: false }))'), "leading whitespace must inherit segment font/size for accurate drop-cap alignment");

    /* 5. IMGBUTTON 4-state hover/active/disabled + passthrough пустого #log к декораторам z=0 + многострочная ANIMATION */
    function makeVarNode(tag, cw = 1280, ch = 800) {
      const classes = new Set();
      const cssVars = new Map();
      const styleObj = {
        setProperty: (k, v) => cssVars.set(k, String(v)),
        removeProperty: (k) => cssVars.delete(k),
        getPropertyValue: (k) => cssVars.get(k) || "",
      };
      return {
        tagName: String(tag).toUpperCase(),
        style: styleObj,
        _vars: cssVars,
        dataset: {},
        children: [],
        parentNode: null,
        clientWidth: cw,
        clientHeight: ch,
        scrollHeight: 0,
        textContent: "",
        naturalWidth: 0,
        naturalHeight: 0,
        get className() { return Array.from(classes).join(" "); },
        set className(v) {
          classes.clear();
          for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
        },
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
          toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); if (on) classes.add(x); else classes.delete(x); return on; },
        },
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        querySelector() { return null; },
        appendChild(chNode) { if (chNode.parentNode) chNode.remove(); chNode.parentNode = this; this.children.push(chNode); return chNode; },
        append(...list) { for (const c of list) this.appendChild(c); },
        insertBefore(chNode, ref) { if (chNode.parentNode) chNode.remove(); chNode.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, chNode); else this.children.push(chNode); return chNode; },
        remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; },
      };
    }
    const vDoc = {
      body: makeVarNode("body"),
      createElement: (t) => makeVarNode(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), remove() {} }),
    };
    const st3 = makeVarNode("main", 1280, 800);
    const log3 = makeVarNode("div", 525, 600);
    st3.appendChild(log3);
    const ctrl3 = decorMod.createDecorController({
      elStage: st3,
      elLog: log3,
      elLibrary: null,
      assetResolver: { resolveUrl: (x) => `blob:${x}` },
      doc: vDoc,
    });
    ctrl3.render({
      scene: { w: 1280, h: 800, textpane: [400, 170, 525, 600] },
      decors: [
        { name: "c1", type: "imgbutton", x: 133, y: 105, z: 0, w: 459, h: 163, tex: "c0.png", rect: [0, 0, 459, 163], action_id: "a1", enabled: true },
        { name: "ani", type: "animation", x: 93, y: 47, z: -1, w: 690, h: 31, tex: "header_l.png", rect: [0, 0, 690, 31], frame: 2, frames: 77 },
      ],
    }, "fit");
    assert.equal(log3.classList.contains("u-tp-passthrough"), true, "empty skin textpane must pass pointer events through to z=0 background decorators");
    const bg3 = st3.children[0].children[0].children[0].children[0];
    const fg3 = st3.children[0].children[0].children[0].children[2];
    const ibEl = bg3.children[0];
    assert.equal(ibEl._vars.get("--u-ib-x0"), "0px");
    assert.equal(ibEl._vars.get("--u-ib-x1"), "-459px");
    assert.equal(ibEl._vars.get("--u-ib-x2"), "-918px");
    assert.equal(ibEl._vars.get("--u-ib-x3"), "-1377px");
    const aniImg = fg3.children[0].children[0];
    aniImg.naturalWidth = 1380; // 2 колонки по 690 -> frame 2 переносится на строку 1 (y=-31px, x=0px)
    aniImg.onload();
    assert.equal(aniImg.style.left, "0px");
    assert.equal(aniImg.style.top, "-31px");

    log3.textContent = "Длинный прокручиваемый текст";
    log3.scrollHeight = 900;
    ctrl3.render({ scene: { w: 1280, h: 800, textpane: [400, 170, 525, 600] }, decors: [] }, "fit");
    assert.equal(log3.classList.contains("u-tp-passthrough"), false, "scrollable textpane must keep pointer events for scrolling");
    ctrl3.clear();

    /* 6. Центрирование пилюли, простой bar_color = 0xAARRGGBB и bar_hide = 1 с рабочим Esc */
    assert.equal(webappLogic.parseUrqColorCss("0x602a1b10"), "#2a1b1060");
    assert.equal(webappLogic.parseUrqColorCss("0x00000000"), "#00000000");
    assert.equal(webappLogic.parseUrqColorCss(0), "#00000000");
    assert.equal(webappLogic.parseUrqColorCss("0xff2a1b10"), "#2a1b10");
    assert.equal(webappLogic.parseUrqColorCss("#2a1b1060"), "#2a1b1060");
    const effBar = webappLogic.resolveEffectiveGameSettings({
      game: { id: "g", bar_color: "0x552a1b10", bar_hide: true },
      screen: { ui: { bar_color: "#ffffff40", bar_hide: false } },
      prefs: { showBottomBar: true },
    });
    assert.equal(effBar.barColor, "#ffffff40", "URQL screen.ui.bar_color overrides catalog bar_color");
    assert.equal(effBar.barHide, false, "URQL screen.ui.bar_hide overrides catalog bar_hide");
    const effBarCat = webappLogic.resolveEffectiveGameSettings({
      game: { id: "g", bar_color: "0x552a1b10", bar_hide: true },
      prefs: { showBottomBar: true },
    });
    assert.equal(effBarCat.barColor, "#2a1b1055");
    assert.equal(effBarCat.barHide, true);
    assert.ok("bar_color" in botApp.getMiniAppCatalog(0).games[0] && "bar_hide" in botApp.getMiniAppCatalog(0).games[0]);

    assert.ok(css.includes("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);"), "bottombar must use symmetric 1fr auto 1fr grid so pill is dead-centered");
    assert.ok(css.includes("grid-template-rows: minmax(0, 1fr) auto minmax(0, 1fr);"), "landscape bottombar must center pill symmetrically");
    assert.ok(css.includes("html.has-bar-color") && css.includes("html.hide-bottombar:not(.in-library) .fab-menu"), "style.css must support --bar-color and hide-bottombar with Esc menu");
    assert.ok(!css.includes("data-bar-style") && !css.includes("pointer: coarse"), "no overengineered barStyle presets or mobile touch hacks");
    assert.ok(!html.includes("mi-barstyle") && html.includes('id="mi-bar"') && html.includes('data-act="bar"'), "index.html keeps only simple Панель toggle");
    assert.ok(ovSrc.includes('act === "bar"') && !ovSrc.includes("barstyle"), "overlays.mjs dispatches only simple bar toggle");

  /* 7. Локальные (!) клики по декораторам без текста не дублируют/не скроллят #log и не гасят активные ссылки; пилюля видна без теней */
  const prevLocScr = {
    location_text: "Дорога привела героя в Каменный Брод.",
    text: "Дорога привела героя в Каменный Брод.",
    segments: [{ text: "Дорога привела героя в Каменный Брод." }],
  };
  const localNoText = webappLogic.classifyScreenUpdate(prevLocScr, {
    cleared: false,
    text: "",
    location_text: "Дорога привела героя в Каменный Брод.",
    segments: [{ text: "Дорога привела героя в Каменный Брод." }],
  });
  assert.equal(localNoText.isNoTextLocal, true, "local ! action with backfilled segments must not re-render or scroll #log");
  assert.equal(localNoText.keepActiveLinks, true, "local ! action must keep active links clickable");

  const localWithText = webappLogic.classifyScreenUpdate(prevLocScr, {
    cleared: false,
    text: "\nВы осмотрелись.",
    location_text: "Дорога привела героя в Каменный Брод.\nВы осмотрелись.",
    segments: [{ text: "\nВы осмотрелись." }],
  });
  assert.equal(localWithText.isNoTextLocal, false);
  assert.equal(localWithText.isLocalAppend, true);
  assert.equal(localWithText.sameLocation, true, "local ! action with text must append in place without freezing links or scrolling");
  assert.equal(localWithText.hasNewText, true);
  assert.equal(localWithText.keepActiveLinks, true);

  const finalNoCls = webappLogic.classifyScreenUpdate(prevLocScr, {
    cleared: false,
    text: "\nСтароста кивнул.",
    location_text: "\nСтароста кивнул.",
    segments: [{ text: "\nСтароста кивнул." }],
  });
  assert.equal(finalNoCls.isNoTextLocal, false);
  assert.equal(finalNoCls.sameLocation, false);
  assert.equal(finalNoCls.keepActiveLinks, false, "final action without cls must freeze old links");

  /* 8. Автоконтраст строго для DOS-цветов 0-15; явный linkhcolor убирает серую/жёлтую плашку --link-h-bg; --link/--link-h доступны TEXT-декораторам */
  assert.equal(webappLogic.isDosPaletteHex("#0000ff"), true);
  assert.equal(webappLogic.isDosPaletteHex("#ffff00"), true);
  assert.equal(webappLogic.isDosPaletteHex("#008000"), true);
  assert.equal(webappLogic.isDosPaletteHex("#478030"), false, "explicit author hex must never be treated as DOS palette");
  assert.equal(webappLogic.isDosPaletteHex("#2a1b10"), false);

  const customLinksDos = webappLogic.mapUrqlStyleToCss(
    { style_colors_linkcolor: "#478030", style_colors_linkhcolor: "#07d30b" },
    "urq_dos"
  );
  assert.equal(customLinksDos.vars["--link"], "#478030");
  assert.equal(customLinksDos.vars["--link-h"], "#07d30b");
  assert.equal(customLinksDos.vars["--link-h-bg"], "transparent", "explicit linkhcolor must clear urq_dos gray hover box");

  const explicitDosBg = webappLogic.mapUrqlStyleToCss(
    { style_colors_linkhcolor: "#07d30b", style_dos_link_hl_bg: "#334455" },
    "urq_dos"
  );
  assert.equal(explicitDosBg.vars["--link-h-bg"], "#334455", "explicit style_dos_link_hl_bg must still win");

  assert.ok(appSrc.includes('vname === "--link" || vname === "--link-h" || vname === "--link-h-bg"'), "urqlVarTarget must expose --link/--link-h/--link-h-bg to TEXT decorators outside #log");
  assert.ok(appSrc.includes("dosOnly && !isDosPaletteHex(rawFg)"), "inline auto-contrast must only adjust DOS colors 0-15");
  assert.match(css, /\.pill-body\s*\{[^}]*background:\s*var\(--muted\);/, "center pill must use solid var(--muted) without double-transparency dilution");
  assert.match(css, /\.center-pill\.is-shown\s*\{[^}]*opacity:\s*0\.28;/, "resting center pill must stay subtle during gameplay");
  assert.match(css, /\.center-pill\.is-shown\.is-ending-awake\s*\{[^}]*opacity:\s*0\.96;/, "ending-awake center pill must become clearly visible");

  /* 9. Одиночные .qst без %include/ресурсов отдаются напрямую (без лишней упаковки в .qsz), явный x-quest-entry, диалог выбора .qst и тоггл «Фокус 1-й кнопки» */
  const minesPkg = await botApp.getMiniAppQuestBytes(null, 0, "mines");
  assert.equal(minesPkg.virtualFile, "mines3.qst", "standalone mines3.qst without %include/images must be served directly without ZIP repacking");
  assert.equal(minesPkg.entry, "");
  const grunkPkg = await botApp.getMiniAppQuestBytes(null, 0, "grunk_eng");
  assert.equal(grunkPkg.virtualFile, "grunk_eng.qst", "standalone grunk_eng.qst must not be repacked with sibling grunk_rus.qst");

  assert.deepEqual(webappLogic.VALID_FX_NAMES, ["confetti", "firework", "boom", "sparks"], "VALID_FX_NAMES must keep only actively used FX without dead bloat");
  const minesGame = botApp.loadCatalog().games.find((g) => g.id === "mines");
  assert.deepEqual(
    webappLogic.extractScreenEffects(minesGame, { current_loc: "win" }),
    [{ name: "confetti", options: { particleCount: 150, spread: 100, origin: { y: 0.6 } } }],
    "mines win hook must pass declarative confetti options from catalog.json"
  );
  const fxSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "fx.mjs"), "utf8");
  assert.ok(
    fxSrc.includes("./lib/confetti.browser.min.js") &&
    fxSrc.includes("runConfettiCustom") &&
    fxSrc.includes("runConfettiFirework") &&
    fxSrc.includes("runJurqBoom") &&
    fxSrc.includes("invert(1) contrast(2)") &&
    fxSrc.includes('name === "sparks"'),
    "fx.mjs must implement declarative confetti, jurq firework, jurq boom and brightened sparks"
  );
  assert.equal(fxSrc.includes("runConfettiBlast"), false, "unused hardcoded blast helper must be removed");
  assert.equal(fxSrc.includes("runConfettiWave"), false, "unused wave helper must be removed");
  assert.equal(fxSrc.includes("runConfettiCelebration"), false, "unused celebration helper must be removed");
  assert.ok(fs.existsSync(path.join(ROOT_DIR, "webapp", "lib", "confetti.browser.min.js")), "webapp/lib/confetti.browser.min.js must exist");
  assert.ok(css.includes("@media (max-width: 600px)") && css.includes("min-height: 2.48rem;"), "style.css must scale up .fab-menu comfortably on phones while keeping desktop compact");

  assert.ok(srvSrc.includes('"x-quest-entry"'), "server.mjs must transmit explicit x-quest-entry header");
  assert.ok(html.includes('id="mi-focus-first"') && html.includes('data-act="focus-first"'), "index.html must expose Фокус 1-й кнопки toggle");
  assert.ok(ovSrc.includes('act === "focus-first"') && ovSrc.includes("onToggleFocusFirst"), "overlays.mjs must dispatch focus-first toggle");
  assert.ok(appSrc.includes("openArchiveEntriesSheet") && appSrc.includes("listQszEntries") && appSrc.includes("prefs.focusFirstBtn"), "app.mjs must support multi-quest archive picker and focusFirstBtn toggle");
});

it("enforces landscape safe-area fit-w subtraction, responsive grid3/pill cap, compact modals, and Packet 2 dead-code/URL-import SSOT cleanup", async () => {
  const decorMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "decor.mjs")).href);
  function makeMockEl(tag, cw = 900, ch = 400) {
    const classes = new Set();
    return {
      tagName: String(tag).toUpperCase(),
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      clientWidth: cw,
      clientHeight: ch,
      scrollLeft: 0,
      scrollTop: 0,
      get className() { return Array.from(classes).join(" "); },
      set className(v) {
        classes.clear();
        for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...xs) => xs.forEach((x) => classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
        toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); if (on) classes.add(x); else classes.delete(x); return on; },
      },
      setAttribute() {},
      removeAttribute() {},
      addEventListener() {},
      appendChild(chNode) { if (chNode.parentNode) chNode.remove(); chNode.parentNode = this; this.children.push(chNode); return chNode; },
      append(...list) { for (const c of list) this.appendChild(c); },
      insertBefore(chNode, ref) { if (chNode.parentNode) chNode.remove(); chNode.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i >= 0) this.children.splice(i, 0, chNode); else this.children.push(chNode); return chNode; },
      remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; },
    };
  }
  const mockDoc = {
    body: makeMockEl("body"),
    createElement: (t) => makeMockEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ""), remove() {} }),
  };
  const stagePad = makeMockEl("main", 900, 400);
  const logPad = makeMockEl("div");
  stagePad.appendChild(logPad);
  const ctrlPad = decorMod.createDecorController({
    elStage: stagePad,
    elLog: logPad,
    elLibrary: null,
    assetResolver: { resolveUrl: () => "" },
    doc: mockDoc,
    win: {
      innerWidth: 900,
      innerHeight: 400,
      getComputedStyle: () => ({ paddingLeft: "44px", paddingRight: "56px", paddingTop: "0px", paddingBottom: "0px" }),
    },
  });
  ctrlPad.render({ scene: { w: 1000, h: 700, textpane: [60, 40, 880, 620] }, decors: [] }, "fit-w");
  const sizerPad = stagePad.children[0].children[0];
  const worldPad = sizerPad.children[0];
  assert.equal(worldPad.style.transform, "scale(0.8)", "fit-w must subtract elStage safe-area & toolbar horizontal padding");
  assert.equal(sizerPad.style.width, "800px");
  ctrlPad.clear();

  const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "app.mjs"), "utf8");
  const logicSrc = fs.readFileSync(path.join(ROOT_DIR, "webapp", "logic.mjs"), "utf8");
  const srvSrc = fs.readFileSync(path.join(ROOT_DIR, "server.mjs"), "utf8");
  const botAppSrc = fs.readFileSync(path.join(ROOT_DIR, "bot_app.mjs"), "utf8");
  const botMiniSrc = fs.readFileSync(path.join(ROOT_DIR, "bot_miniapp.mjs"), "utf8");

  assert.ok(css.includes("border-radius: min(var(--radius), 1.35em);"), ".u-btn must cap pill border-radius on multiline buttons");
  assert.ok(css.includes("repeat(auto-fill, minmax(min(100%, max(calc(8.5rem * var(--font-scale))"), "grid3 must collapse gracefully on narrow screens and large font scales");
  assert.match(css, /\.sheet\s*\{[^}]*--font-scale:\s*1;/, ".sheet must isolate modal font scale from game zoom");
  assert.ok(css.includes(".sheet:not(.is-game-sheet) .u-btn:not(.u-btn-sm):not(.tg-login-btn)"), "system modal buttons must stay compact");
  assert.match(css, /\.fb-kind\.is-active\s*\{[^}]*border-color:\s*var\(--tgl-on-bg,\s*var\(--accent\)\);/, "active feedback toggle must use calm accent with high_contrast fallback");
  assert.match(css, /\.fb-input:focus\s*\{[^}]*border-color:\s*var\(--tgl-on-bg,\s*var\(--accent\)\);/, ".fb-input:focus must avoid harsh white outline");
  assert.ok(appSrc.includes('max(${left}px, env(safe-area-inset-left, 0px))') && appSrc.includes('max(${right}px, env(safe-area-inset-right, 0px))'), "syncTelegramSafeArea must preserve env(safe-area-inset-*) fallback");
  assert.ok(appSrc.includes("handleViewportResize"), "app.mjs must refit canvas/overflow on orientationchange");

  assert.equal("isOverflowLoc" in webappLogic, false, "dead wrapper isOverflowLoc must be removed");
  assert.equal("isAutofitLoc" in webappLogic, false, "dead wrapper isAutofitLoc must be removed");
  assert.equal("isClipLongLoc" in webappLogic, false, "dead wrapper isClipLongLoc must be removed");
  assert.equal(logicSrc.includes('spec.kind === "enum"'), false, "dead enum branch in mapUrqlStyleToCss must be removed");
  assert.equal(srvSrc.includes('subPath === "api/auth/telegram"'), false, "unused legacy POST /api/auth/telegram must be removed");
  assert.equal(typeof botImport.resolveQuestFromUrl, "function", "bot_import.mjs must export shared resolveQuestFromUrl()");
  assert.ok(botAppSrc.includes("resolveQuestFromUrl(") && botMiniSrc.includes("resolveQuestFromUrl("), "bot_app.mjs and bot_miniapp.mjs must share resolveQuestFromUrl()");

  assert.ok(
    appSrc.includes("(!libraryOpen && Boolean(curGame))") &&
    appSrc.includes("else if (!libraryOpen) showLibrary();") &&
    appSrc.includes('window.addEventListener("popstate"') &&
    appSrc.includes("function syncBrowserHistory("),
    "Back button in Telegram Mini App and browser must return from game to catalog"
  );
  assert.match(
    css,
    /html\[data-theme="jurq"\] \.log \.u-btn,\s*html\[data-theme="jurq"\] \.sheet\.is-game-sheet \.u-btn\s*\{[^}]*filter:\s*drop-shadow\(0 1px 2px rgba\(0, 0, 0, 0\.06\)\);/,
    "jURQ default buttons (enabled & disabled) must have subtle resting drop-shadow smaller than hover"
  );
});

it("unifies 66ch column & urq_dos typography, caches hot WASM chat sessions with LRU/TTL, and patches library marks in-place", async () => {
  /* 1. Единая типографика 66ch и одинаковый размер шрифта urq_dos с остальными темами */
  const css = fs.readFileSync(path.join(ROOT_DIR, "webapp", "style.css"), "utf8");
  assert.match(css, /:root\s*\{[^}]*--col-max:\s*66ch;/, ":root must define uniform --col-max: 66ch");
  assert.equal(css.includes("--col-max: 80ch;"), false, "urq_dos must inherit uniform 66ch instead of overriding to 80ch");
  assert.equal(css.includes("0.92rem * var(--font-scale)"), false, "urq_dos must not shrink desktop font-size to 0.92rem");
  assert.equal(css.includes("0.8rem * var(--font-scale)"), false, "urq_dos must not shrink mobile font-size to 0.8rem");

  /* 2. Горячий LRU/TTL кэш WASM-сессий в bot_app.mjs */
  let now = 1_000_000;
  const destroyed = [];
  const mkSess = (id) => ({ id, destroy() { destroyed.push(id); } });
  const cache = botApp.createHotSessionCache({ maxEntries: 2, ttlMs: 60_000, nowFn: () => now });
  cache.put(1, { sess: mkSess("s1"), questId: "h1", turn: 1 });
  cache.put(2, { sess: mkSess("s2"), questId: "h2", turn: 1 });
  cache.put(3, { sess: mkSess("s3"), questId: "h3", turn: 1 }); // вытесняет chat 1 по LRU
  assert.deepEqual(destroyed, ["s1"]);
  assert.equal(cache.stats().size, 2);

  const hit = cache.takeMatching(2, (e) => e.questId === "h2" && e.turn === 1);
  assert.equal(hit?.sess?.id, "s2");
  assert.equal(cache.stats().hits, 1);
  cache.put(2, { sess: hit.sess, questId: "h2", turn: 2 });

  const mismatch = cache.takeMatching(2, (e) => e.turn === 99);
  assert.equal(mismatch, null);
  assert.ok(destroyed.includes("s2"), "mismatched hot session must be destroyed immediately");

  now += 65_000;
  assert.equal(cache.takeMatching(3, () => true), null, "expired hot session must be evicted");
  assert.ok(destroyed.includes("s3"));
  cache.clear();

  const botAppSrc = fs.readFileSync(path.join(ROOT_DIR, "bot_app.mjs"), "utf8");
  const botMiniSrc = fs.readFileSync(path.join(ROOT_DIR, "bot_miniapp.mjs"), "utf8");
  assert.ok(botAppSrc.includes("sess.clearDirtySlots()"), "reused hot WASM session must clear dirty slots after saving");
  assert.ok(botAppSrc.includes("onSaveMutated: (cid) => hotSessions.evict(cid)") && botMiniSrc.includes("onSaveMutated?.(chatId, questId)"), "Mini App save must invalidate chat bot hot session");

  /* Живой smoke-тест кэша на реальном WASM, если deploy/wasm присутствует (на VPS) */
  if (fs.existsSync(path.join(ROOT_DIR, "deploy", "wasm", "fireurq_core_tgcloud.js"))) {
    const cid = 777099;
    const fakeApi = {
      async sendMessage() { return { message_id: 1 }; },
      async editMessageText() { return { message_id: 1 }; },
      async answerCallbackQuery() { return true; },
    };
    const before = botApp.getHotSessionStats();
    await botApp.handleCallback(fakeApi, { id: "cb1", data: "g:play:hamster1", message: { message_id: 1, chat: { id: cid } } });
    await botApp.handleCallback(fakeApi, { id: "cb2", data: "g:inv", message: { message_id: 1, chat: { id: cid } } });
    const after = botApp.getHotSessionStats();
    assert.ok(after.hits > before.hits, `expected hot WASM cache hit on g:inv, got before=${before.hits} after=${after.hits}`);
    const saved = botApp.getMiniAppSave(cid, "hamster1");
    botApp.putMiniAppSave(cid, "hamster1", { state_b64: saved.state_b64, turn: saved.turn + 1 });
    assert.equal(botApp.getHotSessionStats().size, 0, "putMiniAppSave must evict hot chat session");
  }

  /* 3. Точечное обновление отметок в webapp/library.mjs без полного перерендера #library */
  const libMod = await import(pathToFileURL(path.join(ROOT_DIR, "webapp", "library.mjs")).href);
  function makeDomEl(tag) {
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      style: { setProperty() {} },
      dataset: {},
      attrs: {},
      children: [],
      parentNode: null,
      title: "",
      _innerHtmlClears: 0,
      _text: "",
      get className() { return Array.from(classes).join(" "); },
      set className(v) {
        classes.clear();
        for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...xs) => xs.forEach((x) => classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
        toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); if (on) classes.add(x); else classes.delete(x); return on; },
      },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v || ""); this.children = []; },
      set innerHTML(_v) { this._innerHtmlClears++; this.children = []; this._text = ""; },
      get childElementCount() { return this.children.length; },
      get childNodes() { return this.children; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatch(t, ev) { for (const fn of [...(listeners.get(t) || [])]) fn(ev); },
      appendChild(ch) {
        if (ch._isFrag) {
          for (const c of [...ch.children]) this.appendChild(c);
          ch.children = [];
          return ch;
        }
        if (ch.parentNode) ch.remove();
        ch.parentNode = this;
        this.children.push(ch);
        return ch;
      },
      append(...xs) { for (const x of xs) this.appendChild(x); },
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (sel === ".cloud-tag[data-cat]") return n.classList.contains("cloud-tag") && Boolean(n.dataset.cat);
          if (sel === ".lib-tab[data-tab=\"done\"]") return n.classList.contains("lib-tab") && n.dataset.tab === "done";
          if (sel === ".lib-tab[data-tab=\"fav\"]") return n.classList.contains("lib-tab") && n.dataset.tab === "fav";
          if (sel === ".cloud-done") return n.classList.contains("cloud-done");
          if (sel === ".game-row") return n.classList.contains("game-row");
          if (sel === ".lib-pager") return n.classList.contains("lib-pager");
          if (sel === ".act-done") return n.classList.contains("act-done");
          if (sel === ".act-fav") return n.classList.contains("act-fav");
          return false;
        };
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (match(ch)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    return el;
  }
  const prevDoc = globalThis.document;
  globalThis.document = {
    activeElement: null,
    createElement: (t) => makeDomEl(t),
    createElementNS: (_ns, t) => makeDomEl(t),
    createDocumentFragment: () => ({ _isFrag: true, children: [], appendChild(c) { this.children.push(c); return c; }, append(...xs) { xs.forEach((c) => this.appendChild(c)); } }),
  };
  try {
    const elLib = makeDomEl("section");
    const elStg = makeDomEl("main");
    const doneSet = new Set(["g1"]);
    const favSet = new Set(["g1"]);
    const fakeCat = {
      categories: [{ id: "c1", title: "Классика" }],
      games: [
        { id: "g1", title: "Game 1", file: "g1.qst", categories: ["c1"] },
        { id: "g2", title: "Game 2", file: "g2.qst", categories: ["c1"] },
      ],
    };
    const ctrl = libMod.createLibraryController({
      elLibrary: elLib,
      elStage: elStg,
      getCatalog: () => fakeCat,
      isApiMode: () => false,
      getCurGame: () => null,
      hasSession: () => false,
      getGameDoneState: (g) => (doneSet.has(g.id) ? "user" : "none"),
      isGameFav: (g) => favSet.has(g.id),
      toggleGameDone: (g) => (doneSet.has(g.id) ? doneSet.delete(g.id) : doneSet.add(g.id)),
      toggleGameFav: (g) => (favSet.has(g.id) ? favSet.delete(g.id) : favSet.add(g.id)),
      onHideLibrary: () => {},
      onStartGame: () => {},
    });
    ctrl.render();
    assert.equal(elLib._innerHtmlClears, 1);
    const rowsBefore = elLib.querySelectorAll(".game-row");
    const g2DoneBtn = rowsBefore[1].querySelector(".act-done");
    const g2FavBtn = rowsBefore[1].querySelector(".act-fav");
    const c1Tag = elLib.querySelector(".cloud-tag[data-cat]");
    assert.equal(c1Tag.querySelector(".cloud-done"), null);

    /* Отмечаем вторую игру пройденной: вкладка Пройдено уже есть -> 0 полных перерендеров, но .cloud-done на c1 появляется! */
    g2DoneBtn.dispatch("click", { stopPropagation() {} });
    assert.equal(elLib._innerHtmlClears, 1, "toggling done must patch DOM in-place without rebuilding #library");
    assert.equal(g2DoneBtn.classList.contains("is-done"), true);
    assert.ok(c1Tag.querySelector(".cloud-done"), "category cloud tag must get ✓ in-place when all games are done");

    /* Добавляем вторую игру в избранное: 0 полных перерендеров */
    g2FavBtn.dispatch("click", { stopPropagation() {} });
    assert.equal(elLib._innerHtmlClears, 1, "toggling fav must patch DOM in-place without rebuilding #library");
    assert.equal(g2FavBtn.classList.contains("is-fav"), true);
  } finally {
    globalThis.document = prevDoc;
  }
});

it("excludes non-game files (.md, .bat, .txt, .exe) from .qsz packaging in both local catalog dirs and imported archives", async () => {
  /* 1. Прямой тест SSOT-фильтра selectQuestPackageFiles() */
  const files = [
    { rel: "quest.qst" },
    { rel: "README.md" },
    { rel: "play.bat" },
    { rel: "notes.txt" },
    { rel: "urq_dos.exe" },
    { rel: "other.qst" },
    { rel: "extra.inc" },
    { rel: "skin.xml" },
    { rel: "img/bg.png" },
    { rel: "snd/theme.mp3" },
  ];
  const plainQst = Buffer.from(":start\npln Привет\nend\n", "utf8");
  const incQst = Buffer.from(":start\n%include extra.inc\npln Привет\nend\n", "utf8");

  const localSel = botImport.selectQuestPackageFiles(files, {
    entryRel: "quest.qst",
    entryBytes: plainQst,
    excludeAudio: true,
  });
  assert.deepEqual(
    localSel.map((f) => f.rel),
    ["quest.qst", "skin.xml", "img/bg.png"],
    "local catalog allowlist must keep only entry, skin.xml and non-audio game assets"
  );

  const incSel = botImport.selectQuestPackageFiles(files, {
    entryRel: "quest.qst",
    entryBytes: incQst,
    excludeAudio: false,
  });
  assert.deepEqual(
    incSel.map((f) => f.rel),
    ["quest.qst", "other.qst", "extra.inc", "skin.xml", "img/bg.png", "snd/theme.mp3"],
    "%include must pull sibling scripts and explicitly referenced files while still excluding .md/.bat/.txt/.exe"
  );

  /* 2. Локальная папка игры с README.md / play.bat / notes.txt не должна паковаться в .qsz */
  const tmpGamesDir = path.join(TMP_DATA, "allowlist_games");
  const soloDir = path.join(tmpGamesDir, "solo");
  fs.mkdirSync(soloDir, { recursive: true });
  fs.writeFileSync(path.join(soloDir, "solo.qst"), plainQst);
  fs.writeFileSync(path.join(soloDir, "README.md"), "# Doc\n", "utf8");
  fs.writeFileSync(path.join(soloDir, "run.bat"), "@echo off\n", "utf8");
  fs.writeFileSync(path.join(soloDir, "info.txt"), "text\n", "utf8");
  fs.writeFileSync(
    path.join(tmpGamesDir, "catalog.json"),
    JSON.stringify({ games: [{ id: "solo", title: "Solo", file: "solo/solo.qst" }] }),
    "utf8"
  );
  const cCache = botUploads.createCatalogCache(path.join(TMP_DATA, "allowlist_cat_cache"));
  const catMgr = botCatalog.createCatalogManager({
    gamesDir: tmpGamesDir,
    catalogCache: cCache,
    uploads: null,
    getBotConfig: () => botUploads.DEFAULT_CONFIG,
  });
  const soloGame = catMgr.findGame("solo");
  const soloPkg = await catMgr.loadQuestPackageForGame(null, soloGame, botUploads.DEFAULT_CONFIG);
  assert.equal(soloPkg.virtualFile, "solo.qst", "standalone local .qst next to .md/.bat/.txt must not be repacked into .qsz");
  assert.equal(soloPkg.entry, "");
  assert.deepEqual(Buffer.from(soloPkg.bytes), plainQst);
  cCache.close();

  /* 3. Распаковка архива (.zip) с .qst + .md/.bat/.exe отдаёт чистый .qst без сборки .qsz (если на хосте есть 7z/unzip) */
  const tools = botImport.detectArchiverTools();
  if (tools.sevenZip || tools.unzip || tools.bsdtar) {
    const junkZip = botImport.buildQszZip([
      { name: "quest.qst", data: plainQst },
      { name: "README.md", data: Buffer.from("# readme", "utf8") },
      { name: "play.bat", data: Buffer.from("@echo off", "utf8") },
      { name: "urq.exe", data: Buffer.from("MZ_FAKE", "utf8") },
    ]);
    const convPlain = await botImport.convertArchiveToQuestBytes(junkZip, "pack.zip", ".zip", botUploads.DEFAULT_CONFIG);
    assert.equal(convPlain.ext, ".qst", "archive with single .qst and non-game junk must return raw .qst");
    assert.equal(convPlain.virtualName, "quest.qst");
    assert.deepEqual(Buffer.from(convPlain.bytes), plainQst);

    const mediaZip = botImport.buildQszZip([
      { name: "quest.qst", data: plainQst },
      { name: "bg.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
      { name: "README.md", data: Buffer.from("# readme", "utf8") },
      { name: "play.bat", data: Buffer.from("@echo off", "utf8") },
    ]);
    const convMedia = await botImport.convertArchiveToQuestBytes(mediaZip, "pack_img.zip", ".zip", botUploads.DEFAULT_CONFIG);
    assert.equal(convMedia.ext, ".qsz", "archive with real media asset must still build clean .qsz");
    const zipStr = Buffer.from(convMedia.bytes).toString("latin1");
    assert.ok(zipStr.includes("quest.qst") && zipStr.includes("bg.png"));
    assert.equal(zipStr.includes("README.md"), false, "clean .qsz must exclude README.md");
    assert.equal(zipStr.includes("play.bat"), false, "clean .qsz must exclude play.bat");
  }
});
});

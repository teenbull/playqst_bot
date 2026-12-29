import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

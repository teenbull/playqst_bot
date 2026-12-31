# Паспорт проекта: playqst_bot

Telegram-бот и встроенный **Telegram Mini App** (клиентский веб-плеер) для запуска текстовых квестов URQL (`.qst`, `.qs1`, `.qs2`, `.qsz`, `.zip`, `.rar`, `.7z`) на базе headless WASM-ядра **FireURQ-SDL**.

> Живое состояние, список задач, история изменений и актуальные настройки всегда читаются из файлов репозитория: `README.md`, `TODO.md`, `CHANGELOG.md`, `config.json`, `games/catalog.json` и `Z:\vps\STATE.md`.

---

## 1. Архитектура и границы ответственности

- **Слой бота и API (`Z:\vps\playqst_bot\`):** Node.js 22+ без `npm`-зависимостей (`node:http`, `node:sqlite`, `node:crypto`, `fetch`, `FormData`, `zlib`).
  - `server.mjs` — HTTP webhook-раннер (`127.0.0.1:8081`, `/webhook/playqst`, `/healthz`), статика Mini App (`/playqst/`, `/playqst/wasm/`) с `ETag`/`304 Not Modified`, REST API (`/playqst/api/*`) с HMAC-проверкой `Telegram.WebApp.initData` и симметричным закрытием ресурсов `closeAll()`.
  - `bot_app.mjs` — оркестратор чат-бота: маршрутизация команд и callback-ов, выполнение ходов в WASM, общие сохранения и настройки в `sessions.sqlite`, обработка `cls` / `anykey` / `pause`, загрузки и заметки игроков.
  - `bot_render.mjs` — чистый слой форматирования и Telegram HTML-рендера (`textmarkup = 1`, клавиатуры, карточка концовки, балансировка HTML-чанков).
  - `bot_catalog.mjs` — каталог с hot-reload, `hooks`, автодетект концовок, циклы, deep links (`?start=...`) и загрузка пакетов игр с LRU-кэшем.
  - `bot_miniapp.mjs` — REST API-хелперы Mini App (`catalog`, `quest`, `save`, `mark`, `audit`, `feedback`, `syncMiniAppMenuButton`).
  - `bot_uploads.mjs` — `config.json` (hot-reload по `mtime`), кэш пользовательских файлов (`data/uploads/`) и content-addressed кэш каталога (`data/catalog_cache/` с проверкой SHA-256).
  - `bot_import.mjs` — импорт по HTTP/HTTPS (SSRF-защита, парсинг ссылок с HTML-страниц) и безопасная перепаковка `.rar` / `.7z` / `.zip` в `.qsz` (с выбором `entry` и поддержкой CP866-имён).
  - `bot_audit.mjs` — изолированный журнал прохождений (схема v2: `data/audit/global.sqlite`, отдельные базы на каждую игру `data/audit/games/<id>.sqlite` с `think_ms`/`active_ms`/`sessions_count`/`client_run_key` и пакетным `recordBatch()`, gzip-версии квестов в `blobs/`, заметки `✍` и `/admin` / `/bug`).
  - `tests/bot.test.mjs` — zero-deps unit-тесты на `node:test` (49 тестов: бэкенд-модули, Mini App API, `/api/asset/` с `Range 206` и `.mid -> .mp3`, синхронизация `user_marks`, журнал прохождений, SSRF/HMAC, `webapp/logic.mjs`, `storage.mjs`, `overlays.mjs`, `assets.mjs`, `audio.mjs` и `fx.mjs`).
- **Слой Mini App (`Z:\vps\playqst_bot\webapp\`):** чистые HTML/CSS/ESM без сборщиков (`index.html`, `style.css`, `app.mjs`, `logic.mjs`, `storage.mjs`, `library.mjs`, `overlays.mjs`, `assets.mjs`, ленивые `audio.mjs` и `fx.mjs`, `fonts/JetBrainsMono-*.woff2`), запускает клиентский `fireurq_core_wasm.wasm` и делит сохранения, отметки `user_marks` и журнал прохождений с чат-ботом через `/playqst/api/*`.
- **Слой движка (`Z:\fireurq-sdl\`):** ядро URQL на C11 и headless WASM-сборка. Артефакты WASM выгружаются CI (`deploy-vps.yml`) отдельно в `/srv/bots/playqst_bot/deploy/wasm/`. Баги парсера/ВМ/разметки исправляются в `fireurq-sdl`, а не костылями в боте.
- **Среда выполнения на VPS (`/srv/bots/playqst_bot`):**
  - Сервис: `systemd` (`playqst-bot`) за `Caddy` (`/webhook/playqst` и `/playqst/*`).
  - Runtime-данные (вне Git): `deploy/wasm/`, `data/sessions.sqlite`, `data/uploads/`, `data/catalog_cache/`, `data/audit/`.
  - Секреты (вне Git и вне Диска): `/etc/bots/playqst_bot.env` (`TG_BOT_TOKEN`, `TG_WEBHOOK_SECRET`, опционально `TG_ADMIN_IDS`).
- **Единый каталог (`games/catalog.json`):** хранит категории (с `cycle: true` и `chat: false` для второстепенных тегов Mini App), метаданные игр (`year`, `chat`, `theme`, `monospace`, `overflow`, `features`, `next`, `hooks`) и локальные папки игр в нижнем регистре.

---

## 2. Карта папок на Google Диске (`Z:`) и инструментов

### Основные рабочие папки
- `Z:\vps\playqst_bot\` — основной Git-репозиторий бота.
- `Z:\fireurq-sdl\` — исходники движка FireURQ-SDL и WASM-сборки.
- `Z:\vps\` — общие материалы VPS (`STATE.md`, `.bridge/`, `backups/`).

### Справочные папки (по запросу, без лишних правок)
- `Z:\jurq\` — исходники веб-реализации jURQ (идеи UX, стилей, настроек и каталога для Mini App).
- `Z:\MURQ\` — репозиторий Modern URQ (сверка диалектных нюансов и тестов).
- `Z:\urq_docs\` — локальная документация и спецификации URQL.
- `Z:\rilarhiv.ru\` — локальный архив русской интерактивной литературы (проверка точных путей, имён файлов и подбор тестовых игр).

### Локальные инструменты на ПК (через `.bridge/cmd.md`)
- `7z` — просмотр содержимого и распаковка `.rar` / `.7z` / `.zip` (проверка `entry`, кодировок CP866/CP1251, вложенных ресурсов).
- `Python 3` — скрипты валидации, `sync_vps.py`, SSH-мост `Z:\bridge\vps.py`.

### Внешние справочные сайты
- `http://rilarhiv.ru/urq.htm` — каталог URQ на Рилархиве.
- `db.crem.xyz` — база русской ИЛ (авторы, годы, версии).
- `ifwiki.ru` — энциклопедия русской ИЛ.
- `urq.plut.info` — каталог и материалы сообщества URQ.
- `http://ripsoft.narod.ru/` — классический сайт и архивы URQ.

---

## 3. Рабочий процесс: Bridge, Git и деплой

- **Bridge (`.bridge/`):**
  - Создана отдельная папка `Z:\vps\playqst_bot\.bridge\`. Чтобы Watchie подхватил её напрямую (отдельно от `Z:\vps\.bridge\`), в локальный `config.ini` Watchie на `C:` добавляется секция `[project:playqst_bot]` с `path=Z:\vps\playqst_bot`.
  - Пока секция не добавлена, патчи и команды проходят через `Z:\vps\.bridge\` (пути с префиксом `playqst_bot/`).
- **Локальный Git-индекс (обязательно для `Z:`):** `GIT_INDEX_FILE=C:/tmp/git-index/playqst_bot/index` — staging, `commit`, `status` и `log` идут через локальный NTFS-индекс, затем индекс копируется в `.git/index` одним шагом.
- **Деплой и проверка:**
  - Только контент/конфиг/Mini App (без рестарта): `python sync_vps.py --content` (`sync_content.bat`) или `git push` изменений в `games/**`, `webapp/**`, `config.json`.
  - Код + контент + smoke-тест + рестарт: `python sync_vps.py` или `git push` изменений `*.mjs` (`.github/workflows/deploy.yml`).
  - Обязательная проверка: `smokeTestAllGames()`, `systemctl is-active playqst-bot`, `http://127.0.0.1:8081/healthz`.
- **Гигиена:** устаревшие файлы переносятся в `_archive/` без деструктивного удаления; после завершённых изменений обновляются `CHANGELOG.md` и `TODO.md`.

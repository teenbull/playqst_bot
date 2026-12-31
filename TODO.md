# План и роудмап playqst_bot

## Этап 1 — Мелкие правки, гигиена и полировка UI

- [x] **Светлая тема, контраст модалки и базовый воздух в библиотеке (`webapp/style.css`):** убран синий фокус кнопок в `jurq` (#182), исправлен каскад `.done-toggle.is-done:hover` (текст «Игра пройдена» больше не пропадает на тёмном фоне, #177/#178), добавлены отступы между блоками библиотеки (#185), удалён мёртвый CSS (`--btn-layout`, `.lib-cats`) и мёртвые поля бэкенда (`editOnCls`, `btnBackToGames`), добавлен `node --check webapp/app.js` в деплой.
- [x] **Библиотека, `overflow` (`geroj`) и защита от гонки (`webapp/app.js`, `games/catalog.json`):** убран значок цикла `↻` в облаке тегов и метках строк (#185), в `isOverflowLoc()` добавлена проверка `visited_locs` (кнопка `⤢` теперь корректно появляется на старте `geroj`, #179/#180), добавлен `startGameSeq` против гонки в `startGame()`, прописан финальный хук `:final` для `hamster5`.
- [x] **Зелёная галочка у полностью пройденных категорий/циклов в Mini App:** если все игры внутри категории или цикла пройдены, снаружи тега в облаке рисуется зелёная галочка `✓`.
- [x] **Проверка `overflow` (`dvl`), финалов `hamster1`/`hamster2`, `STATE.md` и unit-тесты:** прописан `overflow` для заставки с домиком в `dvl` (`intro1*`, `dom`, `start`); проверены `hamster1` (`:richag`, при `strong=0` не финал, при `strong=1` срабатывает автодетект) и `hamster2` (`:escape`, автодетект срабатывает); актуализирован `Z:\vps\STATE.md`; добавлены zero-deps unit-тесты `tests/bot.test.mjs` (`node --test`) и подключены в `deploy.yml`.
*(Оставшиеся UI-задачи и наполнение метаданных каталога перенесены в актуальный **Этап 4** ниже.)*

## Этап 2 — Критичные баги движка и чат-бота

- [x] **Движок `fireurq-sdl` (`v0.2.111`):** классификация имён переменных переведена на единый UTF-8 чёрный список (`urq_str.h/.c`, `urq_expr.c`, `urq_vm.c`, с защитой `[ ] :` под будущие таблицы и поддержкой `` ` ``, внутреннего `'` и ведущих цифр из `geroj.qst`, #181); 26/26 тестов, 322/322 `check-docs`, 6/6 CLI E2E, запушено в `main`.
- [x] **Защита чата от спама и битого HTML (`bot_app.mjs`, `config.json`, `tests/bot.test.mjs`):** добавлен лимит `ui.maxMessagesPerTurn` (`3` по умолчанию, фикс 17 сообщений подряд в «Самом наглом квесте» `20.qst`, #183/#184) с пометкой и кнопкой `[Веб-плеер]`; `splitHtmlSafely()` корректно закрывает и переоткрывает парные HTML-теги (`b/i/u/s/code/a`) на границах чанков; покрыто unit-тестами.
- [x] **Паузы в чат-боте (`bot_app.mjs`, `config.json`):** порог склейки `pause.minPauseMs` поднят до `1500 мс`, в `buildGameKeyboard()` на `state === "pause"` сохраняются доступные кнопки/ссылки, а при анимации часов не пропадает `[Инвентарь]`.

## Этап 3 — Архитектура, синхронизация и рефакторинг (Вариант B)

- [x] **Этап 3.1 — Декомпозиция бэкенда, ETag и гигиена жизненного цикла (`bot_render.mjs`, `bot_catalog.mjs`, `bot_app.mjs`, `server.mjs`):** из `bot_app.mjs` выделены чистые модули `bot_render.mjs` и `bot_catalog.mjs` (с LRU для `questBytesCache`), ограничены `userPrefsCache`/`chatLastActionAt`/`pendingUrlChoices`, в `server.mjs` добавлены `ETag`/`304 Not Modified`, 7-дневный кэш шрифтов и симметричный `closeAll()` на shutdown, деплой (`sync_vps.py`/`deploy.yml`) переведён на glob `bot_*.mjs`.
- [x] **Этап 3.2A — Вынесение `bot_miniapp.mjs`:** все REST API-хелперы Mini App (`catalog`, `quest`, `save`, `feedback`, `syncMiniAppMenuButton`) вынесены из `bot_app.mjs` в отдельный модуль `bot_miniapp.mjs` и покрыты unit-тестами.
- [x] **Этап 3.2B-1 — Выделение `webapp/logic.mjs` и `webapp/storage.mjs`:** чистые функции (`FMT`, `THEMES`, `b64`, `isOverflowLoc`, `detectEnding`, `resolveNextGame`, `shortCatLabel`) и слой хранилища (`loadPrefs`/`savePrefs`, `createMarksStore`, локальные сейвы, `createRemoteSaver`) вынесены в отдельные ESM-модули, подключена проверка `webapp/*.{js,mjs}` в деплой и добавлены прямые unit-тесты в `tests/bot.test.mjs`.
- [x] **Этап 3.2B-2 — Выделение `webapp/library.mjs`:** рендер библиотеки (вкладки, поиск, облако тегов, строки игр) вынесен из `webapp/app.js` в `webapp/library.mjs`, `buildOrganicCloudOrder()` перенесён в `webapp/logic.mjs` и покрыт тестами — структурный рефакторинг полностью завершён.
- [x] **Этап 3.3A — Серверный слой синхронизации статусов и временного журнала прохождений (`bot_app.mjs`, `bot_miniapp.mjs`, `bot_audit.mjs`, `server.mjs`):**
  - В `sessions.sqlite` добавлена таблица `user_marks` (`done_override`, `favorite`, `done_at`, `fav_at`, `updated_at`) и поля `created_at`/`completed_at`/`play_ms` в `user_saves`; чат-бот и Mini App используют единый источник истины для `✓`, добавлен `PUT /playqst/api/mark/:id`.
  - В `bot_audit.mjs` (схема v2 с автомиграцией) добавлены `think_ms` на событиях, `active_ms`, `sessions_count` (пауза > 15 мин = новый присест), `client_run_key` (склейка батчей одной партии) и `recordBatch()`; подключён `POST /playqst/api/audit` (`client = 'mini_app'`), закрыто unit-тестами.
- [x] **Этап 3.3B — Клиентская интеграция в Mini App (`webapp/storage.mjs`, `webapp/app.js`, `webapp/logic.mjs`):** подключена двусторонняя синхронизация `user_marks` с сервером (`PUT /playqst/api/mark/:id` + мягкая миграция из `localStorage`), накопление `delta_play_ms` в сохранениях и пакетная отправка лога прохождений (`createPlaylogClient` → `POST /playqst/api/audit`) с честным подсчётом видимого `think_ms` по `visibilityState`, склейкой по `clientRunKey` и `leave`/`keepalive` при уходе; покрыто unit-тестами (`29/29`). Весь Этап 3 завершён.

## Этап 4 — Фиксы и полировка UI Mini App и каталога

- [x] **Ориентация экрана на мобильном (портрет ↔ альбомная) и `safe-area` (4.1 / 4.3 / landscape fix):** вертикальная панель справа в landscape (сверху инвентарь и скрытые иконки, по центру пилюля, снизу `≡`), сброс `--safe-bottom`, безопасный левый отступ `--safe-left` под кнопки телефона и вывод инсетов в `?bench=1`.
- [x] **Обрезка неразрывных длинных строк (`clipLong`), `autofit` и `overflow` в «Сапёре» (4.1 / 4.2B):** чистый CSS-режим `html.clip-long` (по умолчанию **выкл**, `prefs.clipLong = false`, ленивый пункт в `≡`), единый матчер правил по игре/локациям `matchGameLocRule` (`overflow` / `autofit` / `clipLong`), `"overflow": true` для `mines`, `"autofit": ["begin"]` для `geroj`, `"clipLong": ["begin"]` для `murq_team`.
- [x] **Библиотека с вводной шапкой и воздухом (4.1 / 4.2B):** шапка `.lib-hero`, чистые текстовые вкладки, увеличенные зоны касания и клик по свободной зоне строки, `prepareGameSwitch()` против мелькания старой игры.
- [x] **Откат хода (`Ctrl+Z`), скрытая панель инструментов, `webapp/overlays.mjs` и `::selection` (4.3 / 4.4):** вынесен `webapp/overlays.mjs`, `app.js` → `app.mjs`, добавлен стек Undo (40 ходов), длинное нажатие на пилюлю, опциональная шапка и монохромное выделение в `urq_dos`.
- [x] **Пакет UI-полировки Mini App, облако тегов и фиксы (Этап 4.5):**
  - Универсальный `--stage-pad-x` (фикс левого отступа в landscape во всех темах), пересчёт автофита при изменении шрифта/темы и загрузке веб-шрифтов (`document.fonts.ready`), `primaryScreenLoc()` в форме отзыва/бага, `immediate: true` для `start`/`restart` в `playlog`, прогон `node --test` и в `sync_vps.py --content`.
  - Темы и кнопки: убрана `darkblue` (осталось 5 тем, светлая переименована в `jURQ` без чёрных рамок и с мягким затемнением активной кнопки + свежим `--ok`), в `fireurq` — кнопки-пилюли (`999px`), аккуратная моноширинная галочка `✓` (в стиле `urq_dos`) во всех темах.
  - Модалка, шапка и пилюля: «Игра пройдена» — чистый чекбокс без заливки и рамок; «Далее / Заново / Игры» — отчётливые кнопки во всех темах; шапка включена по умолчанию (`showTopBar: true`) и открывает модалку по клику; пилюля нейтрально-серая без залипания на таче и с плавным маячком «нового сообщения» вместо дёргания.
  - Меню `≡` и библиотека: масштабирование меню от `--font-scale`, глобальный переключатель **«Автоподгон»** (`autofit`, точечно на `overflow`-локациях без порчи обычных абзацев, рядом с «Обрезать строки», которая по умолчанию `Выкл`); убран переключатель `1·2·3` и спираль в библиотеке — оставлен чистый стиль круглых пилюль с фоном во всех темах.
- [x] **Визуальные эффекты `effects` из `hooks` (`webapp/fx.mjs`, `webapp/logic.mjs`, `webapp/app.mjs`):** лениво подгружаемый zero-deps модуль `fx.mjs` (Canvas 2D частицы/волны + Web Animations API тряска/вспышка + Telegram `HapticFeedback`, 0 строк в `style.css`, поддержка `firework`, `blast`, `boom`, `earthquake`, `flash` и `prefers-reduced-motion`).
- [x] **Последовательный вывод `image` и очередь `audio[]` в ядре (`fireurq-sdl` `v0.2.115` + `webapp/app.mjs`):** оператор `image` в `f2_headless.c` вставляет инлайн-сегменты (`image`, `img_rect`) прямо в поток `segments[]` с сохранением в `F2HL v5`; добавлена упорядоченная очередь `audio[]` (`play`/`music`/`fademusic`/`voice`/`is_music`) и поддержка `sg.image` в `webapp/app.mjs`.
- [x] **Наполнение метаданных каталога (#186):** годы выхода (`year`) и теги десятилетий заполнены для всех **37/37** активных игр каталога (включая `hamster5` 2014) и закреплены контрактным тестом в `tests/bot.test.mjs`.
- [ ] **Разбор багов `witch.qst`:** проверить `games/witch/witch/witch.qst` (лишнее `:` в строке 905 и др.) после подключения декораторов (Этап D/E).

## Архитектурный роадмап WASM ↔ Mini App (подробно в [`ROADMAP_ARCHITECTURE.md`](ROADMAP_ARCHITECTURE.md))

> Единый SSOT-план без дублирования логики между десктопом (`fireurq-sdl.exe`), чат-ботом и Mini App (полная таблица всех 322 символов URQL, ролей C11-модулей, мобильных режимов и инвариантов — в `ROADMAP_ARCHITECTURE.md`).

- [x] **Этап A (`fireurq-sdl` `v0.2.116–v0.2.118` — SSOT-хост, полный поток стилей и GPU-независимый `skin.xml`):**
  - Единый `f2_host_common.h/.c` (`k_dos_colors`, `ARGB`, парсеры `IMAGE`/`FADEMUSIC`/`VOICE`, 43 `host_vars`) + `urq_img_probe_mem()` в Слое 0 (`v0.2.116`).
  - Подключены `urq_xml.c`, `f2_config.c` (93 `style_*` + `f2_style_resolve_masked`), `f2_font_spec.c` в `F2HeadlessSession` (`F2HL v6`), полный `F2MarkupStyle`, потоковые стили, дельта `style` и блок `ui` (`v0.2.117`).
  - Выделен GPU-независимый `f2_skin_parse_xml_mem()` и экспорт блока `scene` (`v0.2.118`).
- [x] **Этап B (`AssetResolver` + HTTP `Range` + звук в Mini App):**
  - `GET/HEAD /playqst/api/asset/:id/<rel>` (allowlist `ASSET_MIME`, `ETag`, `Range 206`), клиентский `webapp/assets.mjs` (XSS-safe `svg:` → `.qsz` → API/XAMPP + обрезка `img_rect`) и ленивый `webapp/audio.mjs` поверх очереди `audio[]` (`v0.2.115`) с автопоказом `🔊/🔇`, паузой в фоне и синхронизацией `cur_music` на `F5`/Undo; закрыто unit-тестами (`42/42`).
- [x] **Этап C (Применение стилей URQL + единый реестр настроек `GAME_SETTING_RULES`):**
  - Внедрены `GAME_SETTING_RULES` + `resolveEffectiveGameSettings()`, `shouldShowEcho()`, `mapUrqlStyleToCss()` и `resolveFontFamilyCss()` с `FontFace` API; полный рендер `segments[]`, `ui` и дельты `style` (со сбросом на `perkill style_*` и в библиотеке), тоггл **«Красная строка»** и опциональные `cols`; закрыто unit-тестами (`46/46`).
- [x] **Этап D (`fireurq-sdl` `v0.2.119` — C11-декораторы в WASM без JS-дубля):**
  - Выделен `src/f2_decor_render.c` + `#ifndef F2_HL_NO_WIDGETS`; два профиля в `build_wasm.py` (`tgcloud` без декораторов; `wasm` с полным `F2DecorManager`, `F2Decor v9` в `F2HL v7`, `host.on_find_action`, `sess.tick(dtMs)` и `sess.setViewport(w, h)`).
- [ ] **Этап E (Ленивый `webapp/decor.mjs` — честный рендер декораторов и `skin.xml`):**
  - **Адаптивный режим:** передача реальных `screen_width`/`screen_height` и `safe_*` (с фильтром экранной клавиатуры при `resize`) для новых/кроссплатформенных квестов с `anchor` и `:on_resize`.
  - **Фиксированный холст (`skin.xml` / `800×600`):** честный рендер декораторов и `textpane` по координатам 1-в-1 (`fit ↔ 1:1` прокрутка + pinch-zoom), клики `CLICKAREA`/`IMGBUTTON`/`TEXTBUTTON`, ленивый `rAF` → `sess.tick(dt)` строго при `decor_anim === true`, `draggable`/`dropzone` и XSS-safe `<img src="blob:...">` для SVG.

## Среднесрочный роудмап (механики и масштаб каталога)

- [ ] **Условные `hooks` в `catalog.json`:** кроме имени метки поддержать условия по значениям переменных и наличию предметов в инвентаре (без правки исходника `.qst`, идея Михаила Баланова).
- [ ] **Ручные слоты сохранения/загрузки** в системном меню Mini App.
- [ ] **Масштабирование каталога под весь Рилархив:** опциональное сворачивание циклов (`cycle: true`) в сводную строку с прогрессом (`✓ 2/9`) и витрина `featured: true` при росте числа игр свыше 100+.

## Долгосрочный роудмап (аналитика и экосистема)

- [ ] **Визуальный реплеер и аналитика для авторов (отдельная утилита, не внутри Mini App):**
  - **Минимум записываемых данных → максимум аналитики (все даты/время в UTC unix ms):**
    - На каждом событии (`events`): точный `ts` + `think_ms` (чистое видимое время на экране `loc_from` до клика: в Mini App/десктопе строго при видимом/активном окне, в чате с капом 5 мин от ухода в другие диалоги; финальный `leave`/`dwell_ms` на закрытии или концовке для учёта чтения последнего экрана).
    - На партии (`runs`): `started_at`, `updated_at`, `ended_at`, `active_ms` (суммарное чистое время в игре без свёрнутого окна) и `sessions_count` (число «присестов», пауза > 15 мин = новый присест).
    - В `sessions.sqlite`: `created_at` / `updated_at` / `completed_at` / `play_ms` в `user_saves` и `done_at` / `fav_at` / `updated_at` в `user_marks`.
    - **Что из этого строится для автора:** чистое время прохождения (медиана / p90 отдельно для прошедших и бросивших), карта «залипания» по локациям (`think_ms` по `loc_from` — где читают, а где застряли и ушли), число присестов и возвращаемость, воронка локаций, точки отвала и ошибок ВМ, хронология всплесков и сравнение ревизий (`versions.rev` + `first_seen_at`), детерминированное воспроизведение партии по `seed` + `events` с переключением на ход тестера и обезличенной выгрузкой без `players`.
  - **Единый кроссплатформенный формат лога прохождений `URQ Playlog v1` (общий с десктопным `fireurq-sdl`):**
    - Не тащить SQLite в десктопный `fireurq-sdl.exe` (сохраняем чистые 4 DLL Win7 SP1), а зафиксировать один компактный формат лога событий **`.urqlog` (NDJSON, ~200 Б/ход, опционально `.gz`)**: строка 0 `type: "run"` (`schema: 1`, `client: "desktop"|"cli"|"tg_bot"|"mini_app"`, `engine_ver`, `quest_sha256`, `seed`, `started_at`) + строки `type: "step"` (`ts`, `turn`, `event_type`, `loc_from`, `loc_to`, `visited_locs`, `action_text`, `action_arg`, `vm_state`, `vm_error`, `ending_kind`, `think_ms`, `latency_ms`) + опциональные `type: "note"` (заметка тестера) и `type: "snapshot"` (редкий `FURQSF` на ошибке).
    - В `fireurq-sdl` (Слой 4, без `<SDL3>`/`<windows.h>`, расширение `F2PlayLog` или тонкий `f2_playlog_trace.h/.c`): строго opt-in (галочка в «Для разработчиков» / `--record-trace`), локальная потоковая запись `.urqlog` + учёт активного времени по фокусу окна + хоткей быстрой заметки тестера; работает одинаково в GUI и `fireurq_cli.exe`.
    - Аналитический инструмент и реплеер принимают **и** `data/audit/games/*.sqlite` с VPS, **и** локальные `.urqlog` от десктопных тестеров (единый импортёр в ту же схему SQLite с `client = 'desktop'` + обратный экспорт в `.urqlog` для воспроизведения в `fireurq-sdl`).
- [ ] **Обратная связь по заметкам тестеров:** когда автор помечает заметку как исправленную (`fixed`), отправлять игроку одно благодарственное уведомление (с переключателем отключения в `/settings`).
- [ ] **Личная статистика игрока** по всем играм (на базе единого `player_id`).
- [ ] **Абстракция `AuditSink` и переносимость:** единый интерфейс сброса аудита для возможного запуска в бессерверных средах без локальной ФС (`tgcloud`).

## Выполнено

- [x] **Чат-бот и каталог:** теги категорий (`categories`), фильтрация основных разделов в чате (`chat: false` у второстепенных тегов), внешние архивы (`url` / `entry` / `sha256`) с content-addressed кэшем `data/catalog_cache/`, локальные игры в нижнем регистре (37 активных игр), ссылки на Рилархив и `urq.plut.info` без превью.
- [x] **Настройки и рендер чата:** `config.json` с hot-reload и текстами, `/settings` (эмодзи выкл. по умолчанию + `[системные кнопки]`, `showTitleMode: start/always/never`, 3 режима `editMode: cls/always/off`, живые паузы, картинки, карточка концовки), нативный `textmarkup = 1` в Telegram HTML.
- [x] **Концовки, циклы и аудит:** автодетект `quit`/тупикового `end` (с учётом `has_inventory_actions` из WASM `v0.2.107`) + `hooks` по `visited_locs`/`current_loc`, кнопка `[Далее: ...]` в циклах (`cycle: true`, `next`), отдельная карточка концовки, флаг `completed`, `bot_audit.mjs` (отдельные БД по играм + `global.sqlite` + gzip `blobs/` + заметки `✍` + `/admin` и `/bug`).
- [x] **Telegram Mini App (база + UX):** клиентский WASM (`v0.2.111` — UTF-8 чёрный список имён переменных, действия во время `pause`, `input_text` alias, точные метки `:rnd()`), REST API (`/playqst/api/catalog`, `/quest/:id`, `/save/:id`, `/feedback`), общие сохранения с дебаунсом (`1.8 с` + `keepalive`), fullscreen + `setChatMenuButton` + `BackButton`, 4 темы (`urq_dos`, `jurq`, `paper`, `fireurq`), локальный `JetBrains Mono` без лигатур (фикс «Сапёра»), режим `overflow` + иконка `⤢` справа, выделение `input_default`/`input_text`.
- [x] **Постоянная центральная пилюля и модалка игры/финала:** еле заметная нейтральная пилюля всю игру (без цветной подсветки во время чтения), пробуждение и мягкое потряхивание раз в 5 с на концовке **только после прокрутки текста до низа**, единое модальное окно (`Далее` / `Заново` / `Игры`, тумблер «Игра пройдена» с постановкой и снятием галочки, встроенная форма «Отзыв / Опечатка / Баг» в `bot_audit.mjs`).
- [x] **Библиотека Mini App:** вкладки в духе десктопа (Недавние / Каталог / Избранное / Пройденное / Мои), органичное облако тегов (цветовое выделение циклов и зелёная галочка `✓` у полностью пройденных категорий/циклов), быстрый поиск, кликабельные автор/год/теги и ручные иконки `✓` / закладки.
- [x] **Гигиена и деплой:** `CHANGELOG.md`, `README.md`, `PROJECT.md`, `sync_vps.py` (`--content` и полный деплой с `smokeTestAllGames()`), GitHub Actions `.github/workflows/deploy.yml`, уборка дубля `TODO.md` в `_archive/`.

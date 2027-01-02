# playqst_bot

Игровой Telegram-бот и встроенный **Telegram Mini App** (веб-плеер) для запуска текстовых квестов URQL (`.qst`, `.qs1`, `.qs2`, `.qsz`, `.zip`, `.rar`, `.7z`) на Node.js 22+ без `npm`-зависимостей.

## Структура репозитория

- `server.mjs` — HTTP webhook-раннер (`127.0.0.1:8081`, `/webhook/playqst`, `/healthz`), потоковая раздача статики веб-плеера / Mini App (`/` и `/playqst/`, `/playqst/wasm/`) с `ETag`/`304 Not Modified` и 7-дневным кэшем шрифтов, REST API (`/playqst/api/*`) с HMAC-проверкой `Telegram.WebApp.initData` + веб-авторизацией через Telegram (deep-link бота и Login Widget) и симметричный `shutdownClean()` с `closeAll()`.
- `bot_app.mjs` — оркестратор чат-бота: маршрутизация команд и callback-ов, выполнение ходов в WASM, общие сохранения и настройки в `sessions.sqlite`, обработка `cls` / `anykey` / `pause`, загрузки и заметки игроков.
- `bot_render.mjs` — чистый слой форматирования и Telegram HTML-рендера (`textmarkup = 1`, клавиатуры, карточка концовки, безопасное разбиение чанков с балансировкой HTML-тегов).
- `bot_catalog.mjs` — загрузка `games/catalog.json` (hot-reload по `mtime`), нормализация `hooks`, автодетект концовок, циклы, deep-ссылки `?start=...` и сборка пакетов игр с LRU-кэшем.
- `bot_miniapp.mjs` — обработчики REST API Mini App (`catalog`, `quest`, `save`, `mark`, `audit`, `feedback`, синхронизация кнопки меню).
- `bot_uploads.mjs` — чтение `config.json` (hot-reload по `mtime`), content-addressed кэш каталога (`data/catalog_cache/`) и менеджер пользовательских игр (`data/uploads/<sha256>` + `tg_file_id` / `source_url`).
- `bot_import.mjs` — безопасная загрузка квестов по HTTP/HTTPS (SSRF-защита, поиск файлов на HTML-страницах) и перепаковка `.rar`/`.7z`/`.zip` в `.qsz`.
- `bot_audit.mjs` — изолированный журнал прохождений (схема v2: единый `player_id` в `data/audit/global.sqlite`, отдельная SQLite-база на каждую игру `data/audit/games/<id>.sqlite` с `think_ms`/`active_ms`/`sessions_count`/`client_run_key` и пакетным `recordBatch()`, сжатые версии квестов в `blobs/`, заметки игроков и `/admin` / `/bug`).
- `webapp/` — единый клиентский веб-плеер (сайт `/` и Telegram Mini App `/playqst/`) без сборщиков поверх `fireurq_core_wasm.wasm`: `index.html`, `style.css`, `app.mjs`, чистая логика и реестр `GAME_SETTING_RULES` `logic.mjs`, слой хранилища/Undo/журнала прохождений `storage.mjs`, библиотека `library.mjs`, оверлеи и меню `overlays.mjs`, `AssetResolver` `assets.mjs`, ленивые `audio.mjs`, `fx.mjs` (+ `lib/confetti.browser.min.js`) и `decor.mjs` (сцены `skin.xml`, keyed DOM, `rAF` анимации и Drag-and-Drop), и локальный шрифт `fonts/JetBrainsMono-*.woff2`.
- `tests/bot.test.mjs` — zero-deps unit-тесты на встроенном `node:test` (63 теста: бэкенд-модули, Mini App API, веб-авторизация, слоты 1–7, импорт файлов/URL и `x-quest-entry`, `/api/asset/` с `Range 206` и `.mid -> .mp3`, синхронизация `user_marks`, журнал прохождений, безопасность SSRF/HMAC, `webapp/logic.mjs`, `storage.mjs`, `overlays.mjs`, `assets.mjs`, `audio.mjs`, `fx.mjs` и `decor.mjs`).
- `config.json` — все лимиты, настройки UI/Mini App/аудита и тексты бота (перечитывается автоматически без рестарта).
- `games/` — каталог встроенных игр (`catalog.json` и локальные папки квестов в нижнем регистре).
- `PROJECT.md`, `TODO.md`, `CHANGELOG.md` — паспорт проекта, актуальный роудмап и история изменений.
- `sync_vps.py` и `sync_content.bat` — быстрая ручная синхронизация с ПК на VPS.
- `.github/workflows/deploy.yml` — автодеплой на VPS по `git push`.

Что **не хранится** в этом репозитории:
- `/srv/bots/playqst_bot/deploy/wasm/` — WASM-ядро движка.
- `/srv/bots/playqst_bot/data/` — сохранения игроков (`sessions.sqlite`), кэш загрузок (`uploads/`), кэш каталога (`catalog_cache/`) и базы аудита (`audit/`).
- `/etc/bots/playqst_bot.env` — секреты (`TG_BOT_TOKEN`, `TG_WEBHOOK_SECRET`, опционально `TG_ADMIN_IDS`).

---

## Редактирование каталога (`games/catalog.json`)

Бот автоматически перечитывает `games/catalog.json` при изменении файла — перезапуск сервиса не требуется.

### Плоский список (по умолчанию, пока категорий < 2)

```json
{
  "title": "Текстовые квесты",
  "greeting": "Выбирай историю и играй прямо в чате.",
  "footer": "Можно отправить файл квеста (.qst, .qsz, .zip, .rar) или ссылку прямо в чат.",
  "games": [
    {
      "id": "hamster",
      "title": "Похождения хомяка Семёна",
      "author": "Triangle",
      "description": "Короткий юмористический квест про побег отважного хомяка из клетки.",
      "file": "hamster/hamster1.qst"
    }
  ]
}
```

### Режим категорий (включается автоматически при >= 2 категориях)

```json
{
  "title": "Текстовые квесты",
  "greeting": "Выбирай раздел и играй прямо в чате.",
  "footer": "Также можно прислать свой файл (.qst, .qsz, .zip, .rar) или ссылку.",
  "categories": [
    {
      "id": "classic",
      "title": "Классика",
      "icon": "📚",
      "description": "Проверенные временем текстовые квесты."
    },
    {
      "id": "lok2026",
      "title": "ЛОК 2026",
      "icon": "🏆",
      "description": "Игры Летней Олимпиады Квестов 2026.",
      "emptyText": "Игры конкурса появятся здесь после старта приёма работ.",
      "footer": "Отправьте /start чтобы вернуться в главное меню."
    }
  ],
  "links": [
    { "title": "Рилархив", "url": "http://rilarhiv.ru/urq.htm" },
    { "title": "Каталог urq.plut.info", "url": "https://urq.plut.info/games" }
  ],
  "games": [
    {
      "id": "hamster1",
      "categories": ["classic", "hamster"],
      "title": "1. Хомяк Семён: Побег",
      "author": "Triangle",
      "description": "Короткий юмористический квест.",
      "file": "hamster/hamster1.qst"
    },
    {
      "id": "hamster2",
      "categories": ["classic", "hamster"],
      "title": "2. Хомяк Семён: Крутой спуск",
      "author": "Triangle",
      "description": "Продолжение побега.",
      "url": "http://rilarhiv.ru/urq/Semen.rar",
      "entry": "hamster2.qst"
    }
  ]
}
```

Поля каталога, циклов и хуков:
- `footer` на корневом уровне и в категории: `""` скрывает подпись внизу; если поле опущено на главной — показывается стандартная подсказка про отправку файла/ссылки.
- `emptyText` в категории — текст, если в разделе пока нет игр.
- `cycle: true` у категории — помечает серию игр: по достижении концовки бот предлагает внешнюю системную кнопку `[Далее: <Название>]` на следующую `chat`-совместимую игру серии. У конкретной игры можно переопределить переход через `"next": "<id>"` или остановить цепочку через `"next": null`.
- `hooks` у игры — декларативные хуки по имени URQL-метки (регистронезависимо, проверяются по `visited_locs` и `current_loc`):
  - `"ending": true` — помечает локацию как концовку (даже если на экране остались кнопки);
  - опциональные `"message"`, `"next"` и `"effects"` для Mini App: поддерживаются `sfx` (`{ "type": "sfx", "src": "win.mp3" }`) и `fx` (`"firework"`, `"boom"`, `"sparks"` или декларативный `"confetti"` с произвольными `options`, например `{ "type": "fx", "name": "confetti", "options": { "particleCount": 150, "spread": 100, "origin": { "y": 0.6 } } }`).
- `chat: false` у категории — скрывает второстепенный тег (например, десятилетия `2000-е`/`2010-е`/`2020-е` или `Головоломки`) из главного меню чат-бота, оставляя его в облаке тегов и фильтрах Mini App.
- `disabled: true` у игры — временно скрывает игру из каталога без комментариев в JSON.
- `year` — год выхода игры (отображается рядом с автором в Mini App и участвует в поиске/фильтрации).
- `chat: false`, `theme`, `monospace`, `overflow`, `autofit`, `clipLong`, `joinLines`, `indent`, `decorMode`, `btnLayout`, `btnAlign`, `btnTxtAlign`, `hotkeys`, `features` — метаданные совместимости и оформления (многие поддерживают правила по локациям `{ default, value, locs }`):
  - `chat: false` — игра открывается из чата напрямую в Mini App (например, «Дверь в лето», «Сапёр»);
  - `overflow: true` или `overflow: ["begin"]` — не ломает широкий ASCII-арт переносами (в чат-боте выводится в `<pre>`, в вебе включает прокрутку и кнопку `⤢`);
  - `decorMode`: `"auto"` | `"fit"` | `"canvas"` | `"adaptive"` | `"off"` — режим отображения сцен `skin.xml` и декораторов;
  - `btnLayout`: `"column"` | `"tiles"` | `"grid3"` | `"list"` — тематически независимое расположение кнопок; `btnAlign` / `btnTxtAlign` (`"left"` | `"center"` | `"right"`) и `hotkeys` (`true` | `"off"` | `"left"` | `"right"` | `"inside"`).
- Файлы игр хранятся в подпапках внутри `games/` строго в нижнем регистре (для надёжной работы на Linux), в `"file"` указывается относительный путь.

---

## Настройки и лимиты (`config.json`)

Все ограничения вынесены в `config.json` (перечитывается на лету без рестарта):
- `uploads` — лимит одного файла (`maxFileBytes`, до 20 МБ по Bot API), число игр на игрока (`maxFilesPerUser`), суммарная квота игрока (`maxTotalBytesPerUser`), глобальный кэш диска (`maxCacheBytesGlobal`), разрешённые расширения.
- `urlImport` — лимиты загрузки по HTTP/HTTPS, число редиректов, таймаут, максимум ссылок на выбор со страницы.
- `deepLinks` — базовый URL сайта (`defaultSiteBaseUrl`), белый список доменов (`allowedSites`) и ручные алиасы (`aliases`).
- `archives` — лимиты распаковки `.rar` / `.7z` / `.zip` (`maxUnpackedBytes`, `maxFiles`, `timeoutMs`).
- `engine` / `pause` — лимит шагов ВМ (`maxSteps`), режим живых пауз (`pause.enabled`, `minPauseMs`, `maxPauseMs`, `maxAutoPausesPerTurn`, `animateClock`, `animIntervalMs`).
- `ui` — длина сообщения (`maxMessageChars`), лимит сообщений за один ход (`maxMessagesPerTurn`, по умолчанию `3` — с пометкой и кнопкой `[Веб-плеер]` при обрезке), режим обновления экрана (`editMode`: `"cls"` / `"always"` / `"off"`, по умолчанию `"off"`), антифлуд кликов (`minActionIntervalMs`), отправка фото из `.qsz` (`sendImagesFromQsz`), режим заголовка (`showTitleMode`: `"start"` / `"always"` / `"never"`, только при наличии метаданных), переключатель эмодзи (`useEmoji`, по умолчанию `false`), отдельная системная карточка о конце игры (`endingCard`, задержка `endingCardDelayMs`). Игрок может переопределять эти флаги индивидуально через кнопку «Настройки» (`/settings`).
- `miniApp` — включение веб-плеера (`enabled`), публичный URL (`baseUrl`, например `https://textgames.top/playqst/`) и подпись кнопки меню слева от поля ввода (`menuButtonText`, синхронизируется при старте через `setChatMenuButton`).
- `audit` — изолированная аналитика по играм (`enabled`, `flushIntervalMs`, `flushBatchSize`, `maxOpenDbs`, `saveQuestBlobs`, `maxBlobBytes`, `logUserUploads`, `logInputText`, `postEndCommentWindowMs`, `admins`). Обычный текст в чате во время игры (или сразу после концовки) тихо сохраняется в `comments` + `snapshots` текущей игры с реакцией `✍`; команды `/admin <текст>` и `/bug <текст>` пишутся в `global.sqlite` и дополнительно пересылаются ID из `TG_ADMIN_IDS` (env) и `audit.admins`.
- `texts` — все системные фразы, подписи кнопок и тексты ошибок бота.

---

## Telegram Mini App (`webapp/`)

Лёгкий клиентский веб-плеер без сборщиков и внешних зависимостей — запускает WASM-ядро FireURQ-SDL прямо в браузере/WebView с нулевой задержкой ходов и общими сохранениями с чат-ботом.

- **Маршруты в `server.mjs`:**
  - `/playqst/` — статика `webapp/` (`index.html`, `style.css`, `app.mjs`, `logic.mjs`, `storage.mjs`, `library.mjs`, `overlays.mjs`, `fonts/*.woff2`) с `ETag`/`304 Not Modified` и 7-дневным кэшем шрифтов;
  - `/playqst/wasm/` — WASM-ядро из `deploy/wasm/` (отдаётся с `no-cache`, `ETag` и версионированием `?v=<wasmRev>`);
  - `GET /playqst/api/catalog`, `GET /playqst/api/quest/:id` (с `ETag`/`304`), `GET|HEAD /playqst/api/asset/:id/<rel>` (потоковая отдача медиа с `Range 206` и `.mid -> .mp3`), `GET|PUT /playqst/api/save/:id`, `PUT /playqst/api/mark/:id`, `POST /playqst/api/audit`, `POST /playqst/api/feedback` — каталог, байты квеста, медиа, общие сохранения/слоты и синхронизируемые отметки `user_marks` (`✓` и избранное, единые с чат-ботом) в `sessions.sqlite`, пакетный журнал прохождений (`client = 'mini_app'`, видимый `think_ms`) и отправка отзывов/багрепортов (авторизация по HMAC-SHA256 подписи `X-Telegram-Init-Data`).
- **Возможности плеера:**
  - 5 тем оформления (`jURQ`, `Бумага`, `FireURQ`, `urq_dos`, `Контраст`), масштаб шрифта `50%–300%`, 4 независимых расположения кнопок (`column` / `tiles` / `grid3` / `list`), переключатели «Цифры 1–9» и «Фокус 1-й кнопки» (выкл. по умолчанию), нативный `textmarkup = 1` (все 19 токенов + потоковые стили + `FontFace` + дельта `screen.style`), инлайн-картинки `sg.image` с `img_rect`, ленивое аудио (`audio.mjs`), визуальные эффекты (`fx.mjs`: `confetti`, `firework`, `boom`, `sparks`) и декораторы (`decor.mjs`: 4 режима вписывания, 3-slice `<buttonframe>`, анимации `tick` и Drag-and-Drop), «Красная строка», умная склейка строк (`joinLines`), ручные слоты сохранений `1–7`, Undo (`Ctrl+Z`, 40 ходов) и вход через Telegram на веб-сайте;
  - прозрачная плавающая нижняя панель под большой палец (управляется `bar_color` / `bar_hide` и тогглом «Панель»): системное меню `≡` (компактное на ПК, увеличенное под палец на телефоне), деликатная центральная пилюля (пробуждается на концовке после прокрутки до низа) и инвентарь `📦`;
  - единая тёмно-графитовая библиотека «Текстовые игры» со вкладками **Каталог / Недавние / Пройдено / Избранное / Мои**, облаком тегов с 4 режимами и FLIP-анимацией, поиском, импортом файла / перетаскиванием / загрузкой по URL (с диалогом выбора `.qst` в многоквестовых архивах) и постраничным выводом (`pageSize`).
- **Локальная отладка:** при открытии `webapp/` как статики (например, через XAMPP) плеер автоматически переходит в автономный режим и читает локальные игры из `games/catalog.json` с сохранениями в `localStorage`.

---

## Запуск игр с сайта (Deep Links `?start=...`)

- **Игра с сайта по относительному пути:** `https://t.me/<имя_бота>?start=u_<base64url>`
  ```js
  const token = btoa(unescape(encodeURIComponent("q/lok2026/game.qst")))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // -> https://t.me/<имя_бота>?start=u_${token}
  ```
- **Игра с другого домена из `deepLinks.allowedSites`:** `?start=s_<ключ>_<base64url>`
- **Короткий алиас из `deepLinks.aliases`:** `?start=<алиас>`
- **Встроенная игра или раздел из `catalog.json`:** `?start=play_<id>` или `?start=cat_<id>`

Если файл на сайте не менялся (совпал SHA-256), повторный переход по ссылке сразу продолжает сохранение игрока.

---

## Деплой на VPS

### Автоматически через GitHub Actions (`.github/workflows/deploy.yml`)
При `git push` в `main`:
- Если менялись только `games/**` или `config.json` — файлы атомарно зеркалируются на VPS **без перезапуска бота** (~15 с).
- Если менялись `*.mjs` — выполняется проверка синтаксиса, `smokeTestAllGames()` и мягкий `systemctl restart playqst-bot`.

### Вручную с ПК (запасной вариант)
- `sync_content.bat` (или `python sync_vps.py --content`) — мгновенно зеркалирует `games/` и `config.json` на VPS без рестарта.
- `python sync_vps.py` — полная синхронизация кода + `games/` + smoke-тест + перезапуск.

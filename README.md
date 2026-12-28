# playqst_bot

Игровой Telegram-бот для запуска текстовых квестов URQL (`.qst`, `.qs1`, `.qs2`, `.qsz`, `.zip`, `.rar`, `.7z`) на Node.js 22+ без `npm`-зависимостей.

## Структура репозитория

- `server.mjs` — HTTP webhook-раннер (`127.0.0.1:8081`, `/webhook/playqst`, `/healthz`, загрузка/отправка файлов Telegram API).
- `bot_app.mjs` — основная логика бота, каталог и категории, сохранения в SQLite, обработка `cls` / `anykey` / `pause`, deep-ссылки `?start=...`.
- `bot_uploads.mjs` — чтение `config.json` (hot-reload по `mtime`) и менеджер пользовательских игр (`data/uploads/<sha256>` + `tg_file_id` / `source_url`).
- `bot_import.mjs` — безопасная загрузка квестов по HTTP/HTTPS (SSRF-защита, поиск файлов на HTML-страницах) и перепаковка `.rar`/`.7z`/`.zip` в `.qsz`.
- `bot_audit.mjs` — изолированный аудит прохождений (единый `player_id` в `data/audit/global.sqlite`, отдельная SQLite-база на каждую игру `data/audit/games/<id>.sqlite`, сжатые версии квестов в `blobs/`, заметки игроков и `/admin` / `/bug`).
- `config.json` — все лимиты, настройки UI/аудита и тексты бота (перечитывается автоматически без рестарта).
- `games/` — каталог встроенных игр (`catalog.json` и файлы квестов; можно раскладывать по подпапкам категорий).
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
  - опциональные `"message"`, `"next"` и `"effects"` (например, `[{ "type": "fx", "name": "firework" }]` для будущего Mini App).
- `disabled: true` у игры — временно скрывает игру из каталога без комментариев в JSON.
- `chat: false`, `theme`, `monospace`, `features` — метаданные совместимости и оформления для будущего Mini App.
- Файлы игр можно хранить в подпапках внутри `games/` (например, `games/lok2026/game.qst`), указывая относительный путь в `"file"`.

---

## Настройки и лимиты (`config.json`)

Все ограничения вынесены в `config.json` (перечитывается на лету без рестарта):
- `uploads` — лимит одного файла (`maxFileBytes`, до 20 МБ по Bot API), число игр на игрока (`maxFilesPerUser`), суммарная квота игрока (`maxTotalBytesPerUser`), глобальный кэш диска (`maxCacheBytesGlobal`), разрешённые расширения.
- `urlImport` — лимиты загрузки по HTTP/HTTPS, число редиректов, таймаут, максимум ссылок на выбор со страницы.
- `deepLinks` — базовый URL сайта (`defaultSiteBaseUrl`), белый список доменов (`allowedSites`) и ручные алиасы (`aliases`).
- `archives` — лимиты распаковки `.rar` / `.7z` / `.zip` (`maxUnpackedBytes`, `maxFiles`, `timeoutMs`).
- `engine` / `pause` — лимит шагов ВМ (`maxSteps`), режим живых пауз (`pause.enabled`, `minPauseMs`, `maxPauseMs`, `maxAutoPausesPerTurn`, `animateClock`, `animIntervalMs`).
- `ui` — длина сообщения (`maxMessageChars`), редактирование на `cls` (`editOnCls`), антифлуд кликов (`minActionIntervalMs`), отправка фото из `.qsz` (`sendImagesFromQsz`), режим заголовка (`showTitleMode`: `"start"` / `"always"` / `"never"`, только при наличии метаданных), переключатель эмодзи (`useEmoji`, по умолчанию `false`), отдельная системная карточка о конце игры (`endingCard`, задержка `endingCardDelayMs`). Игрок может переопределять эти флаги индивидуально через кнопку «Настройки» (`/settings`).
- `audit` — изолированная аналитика по играм (`enabled`, `flushIntervalMs`, `flushBatchSize`, `maxOpenDbs`, `saveQuestBlobs`, `maxBlobBytes`, `logUserUploads`, `logInputText`, `postEndCommentWindowMs`, `admins`). Обычный текст в чате во время игры (или сразу после концовки) тихо сохраняется в `comments` + `snapshots` текущей игры с реакцией `✍`; команды `/admin <текст>` и `/bug <текст>` пишутся в `global.sqlite` и дополнительно пересылаются ID из `TG_ADMIN_IDS` (env) и `audit.admins`.
- `texts` — все системные фразы, подписи кнопок и тексты ошибок бота.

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

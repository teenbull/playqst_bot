# История изменений playqst_bot

## 2027-01-02 (белый список ассетов для .qsz без лишней упаковки)
- **Единый белый список игровых ресурсов (`bot_import.mjs`, `bot_catalog.mjs`, `tests/bot.test.mjs`):**
  - Вынесены `GAME_ASSET_EXTS`, `isGameAssetFile()` и `selectQuestPackageFiles()` в `bot_import.mjs` и подключены в `convertArchiveToQuestBytes()` (обе ветки: с `entry` и без `entry`) и `bot_catalog.mjs:loadQuestPackage()`.
  - Посторонние файлы (`.md`, `.bat`, `.txt`, `.exe`, `.yaml`, `.json` и т. д.) больше не провоцируют сборку виртуального `.qsz` для одиночных `.qst` и не попадают внутрь собираемых `.qsz`; при наличии `%include` автоматически подхватываются соседние скрипты и явно упомянутые файлы.
  - Автотесты расширены до **66/66**.

## 2027-01-02 (единая типографика 66ch, кэш WASM-сессий и точечный рендер каталога)
- **Единая типографика и ширина колонки (`webapp/style.css`):**
  - Во всех темах задана единая ширина колонки `--col-max: 66ch` (растёт пропорционально `--font-scale` на широких экранах и зажимается в `width: 100%` на узких; фиксированные скины `.u-canvas-textpane` не задеты).
  - В теме `urq_dos` убраны искусственные уменьшения шрифта `0.92rem` и мобильные `0.8rem` — размер текста и кнопок теперь совпадает с остальными темами (отключение лигатур сохранено).
- **Горячий LRU/TTL-кэш WASM-сессий в чат-боте (`bot_app.mjs`, `bot_miniapp.mjs`):**
  - Добавлен `createHotSessionCache` (до 24 сессий, TTL 10 мин, фоновая чистка `unref()`, симметричное уничтожение в `closeAll()`): последовательные клики и `/inv` переиспользуют уже распарсенную WASM-сессию без повторного `loadQuest`/`loadState`, сбрасывая `clearDirtySlots()` после записи и автоматически инвалидируя кэш при `putMiniAppSave`, рестарте, обновлении/удалении загрузок, смене настроек/SHA или концовке.
- **Точечное обновление DOM в библиотеке (`webapp/library.mjs`):**
  - Клики по галочке `✓` и закладке теперь обновляют только саму кнопку, значок `✓` у затронутых категорий в облаке тегов и (при нахождении на вкладках «Пройдено»/«Избранное») удаляют строку без полного сброса `elLibrary.innerHTML = ""` (полный рендер вызывается только при первом появлении/исчезновении самих вкладок).
- **Тесты (`tests/bot.test.mjs`, `STATE.md`):** автотесты расширены до **65/65** (включая поведенческий тест `library.mjs`, LRU/TTL-кэш и живой WASM hit/evict-тест на VPS).

## 2027-01-02 (фикс мобильной раскладки и гигиена кода)
- **Альбомный режим, `fit-w`, пилюли и модалки (`webapp/decor.mjs`, `webapp/app.mjs`, `webapp/style.css`):**
  - В `decor.mjs` (`getAvailCanvasBox()`) при расчёте масштаба `fit` / `fit-w` / `fit-h` вычитаются фактические безопасные поля `elStage` (вырез камеры + боковая панель кнопок), а `canvasSizerEl` округляется вниз (`Math.floor`), убирая вылет текста на кнопки справа.
  - В `app.mjs` (`syncTelegramSafeArea()`, `readCurrentSafeInsets()`, `handleViewportResize()`) сохранён CSS-фоллбэк `env(safe-area-inset-*)`, учтены `contentSafeAreaInset.left/right` и добавлен автопересчёт масштаба при смене ориентации и инсетов.
  - В `style.css` зафиксирован `--font-scale: 1` на `.sheet` (модалки и инвентарь больше не раздуваются при зуме игры), системные кнопки модалок стали компактнее, ограничен радиус пилюль `min(var(--radius), 1.35em)`, `grid3` сделан адаптивным по ширине/масштабу шрифта, а фокус `.fb-input` и активный переключатель отзыва используют единый акцент `--tgl-on-bg` (с сохранением fallback в `high_contrast`).
- **Гигиена, SSOT и документация (`bot_import.mjs`, `bot_app.mjs`, `bot_miniapp.mjs`, `server.mjs`, `webapp/logic.mjs`, `tests/bot.test.mjs`, `ROADMAP_ARCHITECTURE.md`, `STATE.md`):**
  - Дублированный пайплайн загрузки URL/HTML-сканирования из `bot_app.mjs` и `bot_miniapp.mjs` объединён в единую функцию `resolveQuestFromUrl()` в `bot_import.mjs`.
  - Удалены неиспользуемые обёртки `isOverflowLoc`/`isAutofitLoc`/`isClipLongLoc`, мёртвая ветка `enum` в `webapp/logic.mjs` и устаревший маршрут `POST /api/auth/telegram` в `server.mjs`.
  - Автотесты расширены до **64/64**; синхронизированы `ROADMAP_ARCHITECTURE.md` и `Z:\vps\STATE.md`, убраны служебные остатки (`I4s'`).

## 2027-01-02 — Явный `entry` и выбор `.qst` в архивах, тоггл фокуса, шрифт до 300%, меню на мобильном и оригинальные эффекты jURQ
- **Прямая отдача одиночных `.qst`, явный `x-quest-entry` и диалог выбора файла в архиве (`bot_catalog.mjs`, `bot_import.mjs`, `bot_miniapp.mjs`, `bot_app.mjs`, `server.mjs`, `webapp/app.mjs`):**
  - В `loadQuestPackage()` исключены лишняя упаковка одиночных `.qst` без `%include`/ресурсов и служебные файлы (`config.yaml`/`config.yml`/`*.lint.md`): `mines3.qst` и `grunk_eng.qst` отдаются с диска напрямую без виртуального `.qsz`.
  - Проброшен явный заголовок `x-quest-entry` и параметр `entry` в `sess.loadQuest(vname, bytes, entry)` (в паре с `fireurq-sdl` `v0.2.125`).
  - Добавлен диалог выбора стартового файла `openArchiveEntriesSheet()` для многоквестовых `.qsz`/`.zip`/`.rar`/`.7z` (через WASM `sess.listQszEntries()` с отсеиванием `%include`-файлов и отдельной выдачей нескольких вложенных `.qsz` при импорте).
- **Интерфейс веб-плеера (`webapp/index.html`, `webapp/style.css`, `webapp/storage.mjs`, `webapp/overlays.mjs`, `webapp/app.mjs`):**
  - Добавлен тоггл **«Фокус 1-й кнопки»** в меню `≡` (по умолчанию **Выкл** — первая кнопка не подсвечивается заранее, hover не залипает после ухода курсора, `Enter` срабатывает только по явно выделенной кнопке).
  - Снято искусственное ограничение масштаба шрифта `160%` — диапазон расширен до **50%–300%** (`0.5..3.0`) во всём стеке.
  - На телефонах (`<= 600px`) меню `≡` увеличено под палец с аккуратными боковыми полями и прокруткой по высоте; на ПК меню осталось компактным.
  - Центральная пилюля в покое сделана деликатной (`opacity: 0.28`, высота `0.30rem`), раскрываясь на наведении, открытии инструментов и финале.
- **Эффекты `hooks` и гигиена (`games/catalog.json`, `webapp/fx.mjs`, `webapp/logic.mjs`, `webapp/lib/confetti.browser.min.js`, `tests/bot.test.mjs`):**
  - Подключён оригинальный `confetti.browser.min.js` из `Z:\jurq\libs\`; удалены неиспользуемые хардкод-эффекты (`blast`, `celebration`, `colorburst`, `wave`, `pulse`, `earthquake`, `flash`).
  - Оставлены только 4 реально используемых эффекта: декларативный **`confetti`** с произвольными `options` из `catalog.json` (на победе в «Сапёре»: `particleCount: 150, spread: 100, origin: { y: 0.6 }`), оригинальный **`firework`**, оригинальный **`boom`** из jURQ (короткая мощная тряска + `invert(1) contrast(2)` + 8 чёрно-красных лучей через Web Animations API без GSAP + 2 залпа `confetti`) и сохранённый яркий канвасный **`sparks`**.
  - Автотесты расширены до **63/63**; актуализированы `README.md`, `PROJECT.md`, `TODO.md` и `Z:\vps\STATE.md`.

## 2027-01-01 — Этап E2 (анимации/Drag-and-Drop), веб-авторизация, слоты 1–7, раскладки кнопок и режим «Вписать»
- **3-slice текстурированные кнопки `<buttonframe>` из `skin.xml` и P1-исправления аудита (`server.mjs`, `bot_app.mjs`, `bot_miniapp.mjs`, `webapp/decor.mjs`, `webapp/app.mjs`, `webapp/logic.mjs`, `webapp/storage.mjs`, `webapp/audio.mjs`, `webapp/style.css`, `tests/bot.test.mjs`):**
  - В `webapp/decor.mjs` реализована нарезка 4 состояний (`normal` / `disabled` / `focused` / `pressed`) из `scene.buttonframe` (`fireurq-sdl` `v0.2.123`) через offscreen `<canvas>` и CSS `border-image` с автоотключением в `high_contrast`, раскладке «Списком» и режиме «Без скина»; в `webapp/logic.mjs` добавлены `style_buttons_text_disabled`/`pressed`, снятие отсечки контраста при активном `buttonframe` и очистка `[params]` в `resolveFontFamilyCss()`.
  - Устранены основные инженерные проблемы аудита: симметричный рестарт слотов (`resetScriptSlots`: ручные слоты `1–7` сохраняются в чате и Mini App, скриптовые `0, 8..99` очищаются), однократная сериализация `saveState`/`saveGss` за ход (`preSaved`), удаление `JSON.stringify` и добавление diff-кэша геометрии в 60 FPS цикле `decor.mjs` + `PTR.CANCEL` при исчезновении `draggable`, сброс `userPickedTheme` при переходе на другую игру, остановка фейд-таймеров в `audio.mjs:pauseAll()` и `assertSameOrigin` на `POST /api/import-url` и `/api/import-file`.
  - Автотесты расширены до **61/61** (добавлены тесты `<buttonframe>`, `resetScriptSlots`, `preSaved`, `assertSameOrigin` и паритета `config.json` ↔ `DEFAULT_CONFIG`); актуализированы `STATE.md`, `ROADMAP_ARCHITECTURE.md` и `TODO.md`.
- **Декораторы и «Размер экрана» (`webapp/decor.mjs`, `webapp/app.mjs`, `webapp/logic.mjs`, `webapp/style.css`, `games/catalog.json`):**
  - Завершён Этап E2: keyed DOM-реконсиляция по `d.name` без пересборки `innerHTML`, ленивый цикл `rAF → sess.tick(dt)` строго при `decor_anim === true`, и нативный Drag-and-Drop / `dropzone` / `onhover` через WASM ABI `f2w_pointer_event` (`fireurq-sdl` `v0.2.121+`).
  - Строка в меню `≡` переименована в **«Размер экрана»** с понятными режимами: **Вписать** (`fit`, пропорциональное масштабирование `0.2×..3×` по минимальной доступной стороне экрана), **`W×H`** (`canvas` `1:1` со скроллом и pinch-zoom), **Адаптивный** (`adaptive`) и **Без скина** (`off`); убран дублирующий шаг при переключении из `Авто (...)`, добавлен кламп `textpane` внутри `W×H` и компактный вертикальный ритм `.log.u-canvas-textpane` (исправлен срез нижней кнопки в «В тени Сумрачного леса»).
- **Тематически независимые раскладки кнопок, выравнивание и «Цифры 1–9» (`bot_catalog.mjs`, `bot_miniapp.mjs`, `webapp/logic.mjs`, `webapp/storage.mjs`, `webapp/app.mjs`, `webapp/style.css`):**
  - Реализованы 4 независимые раскладки кнопок (`column`, `tiles`, `grid3`, `list`) и поля каталога `btnLayout`, `btnAlign`, `btnTxtAlign`, `hotkeys` (плюс `style_buttons_hotkey_pos` из URQL); удалены старые названия-дубли тем.
  - Правила `[data-align]` / `[data-txt-align]` вынесены ниже всех тем и раскладок (исправлена центровка кнопок в `witch`), добавлены ленивый переключатель **«Кнопки»** и тоггл **«Цифры 1–9»** в меню `≡`.
- **Веб-авторизация, ручные слоты 1–7, умная склейка строк и редизайн главной / меню `≡` (`server.mjs`, `bot_miniapp.mjs`, `bot_render.mjs`, `webapp/library.mjs`, `webapp/overlays.mjs`, `webapp/index.html`, `webapp/style.css`):**
  - Веб-плеер подключён на корень `/` (`https://textgames.top/`) наряду с `/playqst/`, добавлена авторизация через Telegram (deep-link бота без номера телефона + Login Widget + подписанные cookie-сессии) и UI ручных слотов сохранения **1–7** («Сохранения» вынесены на отдельную полную строку в меню `≡`).
  - Добавлены импорт файлов (выбор, перетаскивание в окно, вставка URL из буфера), постраничный вывод каталога (`pageSize`), 4 режима облака тегов с FLIP-анимацией, умная склейка жёстких переносов (`joinLines` / `reflowSegments`), вывод `overflow` в `<pre>` в чат-боте, единый системный стиль меню `≡` и модалок, безрамочная секция тогглов с разделителем перед действиями и прозрачный крестик очистки поиска.
  - Автотесты `tests/bot.test.mjs` расширены до **59/59**; актуализированы `README.md`, `PROJECT.md`, `ROADMAP_ARCHITECTURE.md` и `TODO.md`.

## 2026-12-31 — Этап E1: ленивый `webapp/decor.mjs`, защита контраста `skin.xml` и гигиена
- **Декораторы и сцена (`webapp/decor.mjs`, `webapp/app.mjs`, `webapp/logic.mjs`, `webapp/overlays.mjs`, `webapp/style.css`, `webapp/index.html`):**
  - Добавлен ленивый модуль `webapp/decor.mjs` с двумя честными режимами (`canvas` 1:1 ↔ fit + 2-пальцевый pinch-zoom и `adaptive` с `setSafeArea` + фильтром экранной клавиатуры `kb-open`) и переключателем `≡ → Сцена` (появляется только в играх со `skin.xml` или декораторами).
  - Исправлено чтение массивов `scene.textpane` (`[left, top, w, h]`) и `scene.textpane_pad` (`[px, py]`) из JSON WASM, убраны мёртвые ветки и унифицирован сброс `border`.
- **Контраст и каталог (`webapp/logic.mjs`, `games/catalog.json`, `bot_catalog.mjs`):**
  - Вычищен неиспользуемый режим `banner` из кода и документации.
  - В `mapUrqlStyleToCss()` добавлена WCAG-проверка контраста (`>= 3.0`) для непарных цветов текста/кнопок из `skin.xml` (исправлен белый шрифт на светлой кнопке в теме `jURQ`).
  - Для `witch` («В тени Сумрачного леса») заданы `theme: "fireurq"` и `decorMode: "adaptive"`.

## 2026-12-31 — Пред-D фикс-пакет: аудио `dvl` (.mid -> .mp3 + стриминг), «Красная строка», симметрия и атомарный деплой
- **Аудио и потоковые медиа (`bot_catalog.mjs`, `bot_import.mjs`, `bot_miniapp.mjs`, `server.mjs`, `webapp/assets.mjs`, `webapp/audio.mjs`, `webapp/app.mjs`):**
  - В `loadQuestPackage()` аудиофайлы (`.mp3`/`.ogg`/`.wav`/`.mid`) исключены из виртуальной упаковки `.qsz` (`dvl` сжался с 3.91 МБ до 133 КБ и стримит музыку через `/playqst/api/asset/dvl/...` с `Range 206`), в `buildQszZip()` отключено повторное сжатие несжимаемых медиа, а `MEDIA_ASSET_EXTS` расширен аудио и шрифтами.
  - Реализован прозрачный fallback `.mid`/`.midi` → `.mp3`/`.ogg`/`.wav` на сервере (`resolveSafeAssetPath`) и клиенте (`resolveAudioUrl`); в `audio.mjs` добавлен `unlock()` после блокировки автоплея для `play`/`voice` и симметричный `pauseAll()`/`resumeAll()` для зацикленных SFX и голоса; для игр с `features: ["music"|"audio"]` выполняется фоновая предзагрузка `audio.mjs`; исправлено залипание `body.kb-open` после удаления активного `<input>`, из-за которого скрывалась нижняя панель и иконка звука.
  - Добавлен `ETag` / `304 Not Modified` на `GET /playqst/api/quest/:id`.
- **«Красная строка», CSS-специфичность и A11Y (`webapp/logic.mjs`, `webapp/app.mjs`, `webapp/overlays.mjs`, `webapp/style.css`, `bot_render.mjs`):**
  - Добавлен `shouldSkipParagraphIndent()`: «Красная строка» больше не добавляет двойной отступ к строкам, уже начинающимся с пробелов/табов, и к декоративным разделителям (`---`/`===`).
  - Правила `[data-urq-underline]` и `[data-urq-btnlayout]` перенесены ниже всех тем, кнопки `jurq` переведены на CSS-переменные, цвета `high_contrast` защищены от перезаписи `style_*` (`URQL < A11Y`), подключён `screen.ui.menu_font` в `%-меню` и `screen.ui.inv_name` в чат-боте.
- **Симметрия жизненного цикла и деплой (`webapp/app.mjs`, `webapp/storage.mjs`, `bot_audit.mjs`, `bot_miniapp.mjs`, `sync_vps.py`, `.github/workflows/deploy.yml`, `tests/bot.test.mjs`):**
  - В `showLibrary()`/`hideLibrary()` симметрично останавливаются и возобновляются таймеры `pause`/`anykey`, `ensureCustomFont()` защищён по `startGameSeq`, в `startGame()` убран ложный вызов `hideLibrary()`, а в `PUT /api/save/:id` и `POST /api/feedback` передаётся `client_run_key` против гонки `audit_run_id`.
  - В `sync_vps.py` и `deploy.yml` прогон `smokeTestAllGames()` перенесён на стейджинг `$TMP` строго **до** перезаписи боевых файлов.
  - Добавлено 3 новых набора unit-тестов (итого **49/49**), синхронизированы `TODO.md`, `ROADMAP_ARCHITECTURE.md`, `README.md`, `PROJECT.md` и `Z:\vps\STATE.md`.

## 2026-12-31 — Этап C: Применение стилей URQL (v0.2.117), FontFace, GAME_SETTING_RULES и «Красная строка»
- **Единый реестр настроек (`bot_catalog.mjs`, `bot_miniapp.mjs`, `webapp/logic.mjs`, `webapp/storage.mjs`):**
  - Добавлена декларативная таблица `GAME_SETTING_RULES` и `resolveEffectiveGameSettings()` (`theme`, `monospace`, `cols`, `fontScale`, `overflow`, `autofit`, `clipLong`, `noecho`, `indent`, `decorMode`) с изоляцией библиотеки от игровых переопределений.
  - В меню `≡` добавлен переключатель **«Красная строка»** (`prefs.indent`, выкл. по умолчанию; не затрагивает пустые, центрированные и `overflow`/ASCII-строки).
- **Полный рендер данных ядра (`webapp/app.mjs`, `webapp/overlays.mjs`, `webapp/style.css`, `webapp/index.html`):**
  - Отрисовка всех полей `segments[]` (`color`/`color_token`, `bg`, `size`/`size_rel`, `font` со встроенными алиасами и динамической загрузкой/выгрузкой `FontFace`, `outline`, `shadow`, `align`/`alpha` картинок).
  - Поддержка блока `ui` (`hide_local_echo`/`hide_btn_echo`/`hide_link_echo` + `game.noecho`, `btn_align`, `btn_txt_align`, `num_buttons`, `inv_name`, `b/lmenu_align`).
  - Применение дельты `screen.style` через валидированный маппинг `mapUrqlStyleToCss()` → CSS custom properties с чистым сбросом на `perkill style_*`, в библиотеке и при смене игры.
- **Тесты (`tests/bot.test.mjs`):** добавлено 4 новых теста (итого **46/46**).

## 2026-12-31 — Этап B: AssetResolver, HTTP Range 206 и звук/музыка в Mini App
- **Сервер (`server.mjs`, `bot_miniapp.mjs`, `bot_app.mjs`):** добавлен потоковый эндпоинт `GET/HEAD /playqst/api/asset/:id/<rel_path>` со строгим allowlist расширений `ASSET_MIME`, регистронезависимым поиском (без симлинков и `..`), `ETag`/`304` и поддержкой HTTP `Range` (`206 Partial Content` / `416`) для перемотки и стриминга аудио.
- **Клиент (`webapp/assets.mjs`, `webapp/audio.mjs`, `webapp/app.mjs`):**
  - Внедрён единый `AssetResolver` (`svg:` через XSS-safe `Blob URL` → память `.qsz` → API/XAMPP fallback) с кэшем на время игровой сессии (музыка не рвётся на `cls`) и поддержкой обрезки `img_rect` у инлайн-картинок.
  - Добавлен лениво подгружаемый `webapp/audio.mjs` (`import("./audio.mjs")` только при появлении `screen.audio` / `screen.cur_music`): `music`, `music_stop`, `fademusic`, `play` (`loop`), `play_stop`, `voice`, `voice_stop`, разблокировка autoplay по первому жесту, автопоказ кнопки `🔊/🔇` для озвученных игр, пауза в фоне/библиотеке и синхронизация `cur_music` на `F5`/Undo.
- **Тесты (`tests/bot.test.mjs`):** добавлено 4 новых теста (итого **42/42**): `parseByteRange`, `resolveSafeAssetPath`/`getMiniAppAsset`, `AssetResolver` и `createAudioController`.

## 2026-12-31 — Завершены годы выхода каталога (37/37, hamster5 = 2014) и роадмап SSOT
- **Каталог (`games/catalog.json`, `tests/bot.test.mjs`, `TODO.md`):** по дате `hamster5.qst` в архиве `rilarhiv.ru/urq/hamster5.rar` проставлены `"year": 2014` и тег `"2010s"` — заполнены все **37/37** игр (#186 закрыт и защищён автотестом в `tests/bot.test.mjs`).
- **Архитектура (`ROADMAP_ARCHITECTURE.md`):** зафиксирован единый SSOT-роадмап WASM ↔ Mini App (Этапы A–E).

## 2026-12-31 — Годы выхода и десятилетия по архивам rilarhiv.ru (36/37 игр каталога)
- **Каталог (`games/catalog.json`, `TODO.md`):** по датам оригинальных `.qst`/`.qsz` внутри архивов `rilarhiv.ru` проставлены годы (`year`) и теги десятилетий ещё для 8 игр: `hamster2` (`2001`), `hamster3` (`2002`), `hamster4` (`2006`), `hamster_twilight` (`2004`), `hamster6` (`2012`), `ayk` (`2008`), `turnir` (`2002`), `vzh8` (`2011`) — всего заполнено 36/37 игр.

## 2026-12-30 — Возврат цикла murq, игнор отладочной witch/, год teenbull и фикс вывода image в Mini App
- **Каталог и деплой (`games/catalog.json`, `.gitignore`, `sync_vps.py`, `tests/bot.test.mjs`):**
  - Возвращён `"cycle": true` для категории `murq` (игры одного конкурса МурКон).
  - Проставлен год `2002` и тег `2000s` для `teenbull` («Про белого бычка»).
  - Отладочная распаковка `games/witch/witch/` добавлена в `.gitignore`, а `sync_vps.py` теперь автоматически пропускает локальные распакованные подпапки рядом с одноимённым `.qsz` (не раздувая архив деплоя на VPS).
- **Вывод картинок (`webapp/app.mjs`, `TODO.md`):**
  - Исправлен баг DOM-порядка в `renderScreen()` (ранее `renderImagesInto(turnEl, screen)` вставлял `<img>` в конец локации после `.u-overflow-wrap` с текстом; теперь фолбэк-картинки вставляются перед текстом).
  - В `renderSegmentsInto()` добавлена поддержка инлайн-сегментов `sg.image` под предстоящую доработку `fireurq-sdl/src/f2_headless.c` (строго последовательный вывод `image` в потоке `segments[]` + сохранение в `F2HL`).

## 2026-12-30 — «Автоподгон», ленивые эффекты hooks (Canvas 2D + Haptic) и обновление каталога (witch + годы)
- **Меню Mini App (`webapp/index.html`):** пункт «Автофит» переименован в «Автоподгон».
- **Визуальные и тактильные эффекты `hooks` (`webapp/logic.mjs`, `webapp/fx.mjs`, `webapp/app.mjs`):**
  - Чистый `extractScreenEffects(game, screen)` вынесен в `webapp/logic.mjs`, а сам движок `webapp/fx.mjs` подгружается лениво (`import("./fx.mjs")`) только при первом срабатывании эффекта (0 КБ на старте и 0 лишних правил в `style.css`).
  - Реализованы `firework` (3 залпа частиц с гравитацией, шлейфами и цветами активной темы), `blast` (ударная волна + искры), `boom` (двойная волна + осколки + тряска + вспышка), `earthquake` (затухающая тряска через Web Animations API) и `flash`, плюс нативный `Telegram.WebApp.HapticFeedback`, дедупликация по локации/ходу (без повторного срабатывания на F5/Undo) и уважение `prefers-reduced-motion`.
- **Каталог (`games/catalog.json`, `tests/bot.test.mjs`, `TODO.md`):**
  - «В тени Сумрачного леса» (`witch`) переведена на локальный `witch/witch.qsz` (`year: 2011`, `2010s`).
  - У категории `murq` убран ошибочный флаг `cycle: true` (конкурсные игры разных авторов больше не склеиваются в цикл).
  - Проставлены подтверждённые по IFWiki годы выхода (`year`) и десятилетия для 19 игр каталога (`megaquest`, `dagger1..25`, `hamster1`, `hamster_sam`, `hamster_return`, `grunk_eng`, `qquest`, `vinnypuh`, `surrealizm`, `monkey_ship`, `witch`, `lift1..4`, `themagicrill`, `nagly`); добавлен автотест (**38/38**).

## 2026-12-30 — Точечный автофит: изоляция обычной прозы и приоритет правил из catalog.json
- **Автофит (`webapp/app.mjs`):**
  - Удалён глобальный `userFitOverride`, который перебивал `"autofit"` из `catalog.json` при возврате на локацию и мешал обычной прозе.
  - Глобальный «Автофит» в меню `≡` больше не включает `white-space: pre` на обычных абзацах текста без `overflow` и при выключении (`Выкл`) сохраняет автофит на локациях, где `"autofit"` явно прописан в `catalog.json` (`locAutofit === "1"`).

## 2026-12-30 — Фикс автофита: сохранение выбора ⤢ между ходами и стабильная лента без скачков
- **Автофит (`webapp/app.mjs`):**
  - Заменена сбрасывавшаяся на каждом ходе `overflowFitted` на 3-значный `userFitOverride` (`null | true | false`, сбрасывается только при смене/перезапуске игры или явном переключении «Автофит» в меню `≡`): включённый кнопкой `⤢` масштаб больше не слетает после каждого хода (например, в «Сапёре»).
  - В `renderScreen()` масштабируется синхронно до перерисовки и `scrollIntoView` **только текущий ход** (`syncOverflowFitUI({ all: false })`) — старые ходы в ленте `#log` больше не сбрасываются и не меняют размер туда-сюда, а полный пересчёт `{ all: true }` запускается только при ресайзе, смене шрифта/темы, загрузке шрифтов и ручном переключении `⤢` / `Автофит` / `⇔`.

## 2026-12-30 — Живая анимация пилюли «Финал» и стрелочка эха → из jURQ
- **Анимация финальной пилюли (`webapp/style.css`, `webapp/overlays.mjs`):**
  - Устранён конфликт CSS-анимаций, из-за которого снятие `.is-nudging` перезапускало `pill-awake` с нуля (давая резкий двойной рывок каждые 5 с): пробуждение переведено на пружинный `transition`, а `animation` оставлена строго на `.is-nudging`.
  - Построен живой ритм с принципами анимации (1350 мс, цикл 5.6 с): *anticipation* (лёгкое приседание + squash) → мягкий подъём с вертикальным stretch без растягивания по ширине → касание → вторичный малый отклик → спокойное затухание; добавлены запаздывающий *follow-through* подписи «Финал», мягкий нейтральный световой блик `.pill-body::after` и горизонтальный вариант для альбомной панели.
- **Стрелочка эха (`webapp/app.mjs`):** префикс эха выбранного действия заменён с `▸` на оригинальную `→` из `Z:\jurq\src\ui\render.js`.

## 2026-12-30 — Светлая тема jURQ по оригинальным стилям Z:\jurq\styles\
- **Тема `jURQ` (`webapp/style.css`, `webapp/logic.mjs`):**
  - Чисто белый фон рабочей области (`#ffffff`, как `.game-log` в оригинале `jURQ`), плоские белые кнопки без тени в покое (`#ffffff`, `1px solid #e5e7eb`, `0.75rem`, `0.75rem 1rem`, `gap: 0.75rem`).
  - Активная кнопка под `Enter` (`.is-focused`) и `:hover` используют оригинальный стиль `jURQ`: мягкий фон `#f9fafb`, светло-серая рамка `#d1d5db` и мягкая нижняя тень `filter: drop-shadow(0 4px 6px rgba(0, 0, 0, 0.1))` (плюс подъём `-2px` при наведении), чтобы выделенная кнопка чётко читалась на телефоне.
  - Игровые ссылки `.u-link` в `jURQ` переведены на стиль оригинала (`color: inherit`, пунктир `#9ca3af`, маркер `#FFE288` при наведении/фокусе), зелёный чекбокс — на `#48B758` / `#dcfce7` / `#1C9A4C`, а активные вкладка и фильтры очищены от лишнего синего.

## 2026-12-30 — Хотфикс: возврат палитры jURQ, ширина меню ≡ без переноса и симметричный Автофит (Вкл/Выкл)
- **Тема `jURQ` (`webapp/style.css`):** возвращены исходные рамки кнопок (`--btn-border: #dce1e8`, `--panel-border: #d0d6df`), убрана синева у фона активной и наведённой кнопки — заменено на чистый нейтральный светло-серый (`#ededed` / `#f3f3f3`) со спокойной светло-серой рамкой (`#cfd3d9`) вместо тёмной.
- **Меню `≡` (`webapp/style.css`):** задан `width: max-content` и `white-space: nowrap` на пунктах — подпись «Обрезать строки» больше не переносится на вторую строку.
- **Автофит (`webapp/app.mjs`, `webapp/style.css`, `webapp/overlays.mjs`):** переключение «Автофит» (Вкл ↔ Выкл) и ручной кнопки `⇔` переведено на живой класс `.u-overflow-wrap.is-overflow` + `resetOverflowScale()` без перерисовки `#log` и без блокировки выключения на `autofit`-локациях.

## 2026-12-30 — Этап 4.5: UI-полировка Mini App, фикс автофита при смене шрифта, универсальный landscape и облако тегов пилюлями
- **Технические фиксы (`webapp/style.css`, `webapp/app.mjs`, `webapp/overlays.mjs`, `sync_vps.py`):**
  - Введён `--stage-pad-x` вместо переопределения `padding-left` по теме — левый безопасный отступ в альбомной ориентации теперь одинаково работает во всех темах, включая `urq_dos`.
  - Починено зависание автофита при изменении шрифта (`A−`/`A+`), смене темы и загрузке шрифта: `applyPrefs()` и `document.fonts.ready` запускают пересчёт всех `.u-overflow-wrap` со сбросом `scrollLeft`.
  - В форме отзыва/бага (`webapp/overlays.mjs`) используется `primaryScreenLoc(curScreen)` (локация больше не теряется на стартовых экранах вроде `geroj`); стартовые события `start`/`restart` в `playlog` отправляются с `immediate: true` для мгновенной привязки `audit_run_id`.
  - В `sync_vps.py --content` добавлен pre-deploy прогон всех 37 unit-тестов (`node --test`) на staged-копии до подмены файлов на VPS.
- **Темы, модалка, шапка, пилюля и меню (`webapp/logic.mjs`, `webapp/storage.mjs`, `webapp/index.html`, `webapp/style.css`, `webapp/overlays.mjs`, `webapp/app.mjs`):**
  - Удалена лишняя тема `darkblue` (осталось 5 тем, старые настройки безопасно откатываются к `urq_dos`), светлая тема получила имя `jURQ` (убраны тёмные рамки, активная кнопка выделена мягким затемнением фона, `--ok` стал светлее и чище); в теме `fireurq` кнопки скруглены до пилюль (`999px`).
  - Галочки `✓` в модалке, списке и облаке тегов переведены на аккуратный моноширинный глиф (в стиле `urq_dos`); пункт «Игра пройдена» оформлен как чистый чекбокс без заливки фона и рамок вокруг, а «Далее / Заново / Игры» читаются как явные кнопки во всех темах (включая `urq_dos`).
  - Шапка включена по умолчанию (`showTopBar: true`), клик по ней в игре сразу открывает модалку; центральная пилюля остаётся нейтрально-серой (без залипания на таче, с `.blur()` и кратким откликом `is-tapped`), а дёргание на финале заменено на плавный маячок «пришедшего сообщения».
  - Размеры меню `≡` масштабируются от `--font-scale`, добавлен глобальный переключатель `Автофит` (`prefs.autofit`, по умолчанию `false`; `clipLong` остаётся `false`).
- **Облако тегов (`webapp/library.mjs`, `webapp/style.css`, `tests/bot.test.mjs`):**
  - Удалён экспериментальный переключатель `1 · 2 · 3` и 2D-спираль — оставлен единый чистый стиль круглых пилюль с мягким фоном (работает и в `urq_dos`); обновлены unit-тесты (`THEMES`, `loadPrefs`, проверка импортов `webapp/overlays.mjs`).

## 2026-12-30 — Фикс отступа слева в landscape, clipLong/autofit по локациям, импорты app.mjs и тест-барьер деплоя
- **Безопасный левый отступ в landscape (`webapp/style.css`):**
  - В `html[data-theme="urq_dos"] .stage` добавлен учёт `var(--safe-left)` / `var(--safe-right)`, а в альбомной ориентации (`max-height: 540px`) задан минимум `max(2.85rem, var(--safe-left))`, чтобы системные кнопки телефона слева не налезали на текст и кнопки игры.
- **Правила по игре или списку локаций (`games/catalog.json`, `bot_catalog.mjs`, `bot_miniapp.mjs`, `webapp/logic.mjs`, `webapp/app.mjs`):**
  - В `bot_catalog.mjs` введена единая нормализация `normalizeLocRule()` для `overflow`, `autofit` и `clipLong`; поля прокинуты в `bot_miniapp.mjs` (плюс применены `user_marks` для `userQuests`).
  - В `webapp/logic.mjs` введён единый хелпер `matchGameLocRule(rule, screen)`, на котором построены `isOverflowLoc`, `isAutofitLoc` и `isClipLongLoc`; в `games/catalog.json` добавлены `"clipLong": ["begin"]` у `murq_team` и `"autofit": ["begin"]` у `geroj`.
  - В `webapp/app.mjs` добавлены импорты `isAutofitLoc` и `isClipLongLoc`, вынесен единый `syncClipLongClass()` (не перетирается в `applyPrefs()` и не утекает в библиотеку), `autofit` применяется только при входе на новую локацию (`!sameFlow`, не перебивая ручной клик `⤢`), удалены неиспользуемые `userMarks`/`saveMarks`/`listRecentGames`.
- **Тесты, деплой и план (`tests/bot.test.mjs`, `sync_vps.py`, `TODO.md`):**
  - В `tests/bot.test.mjs` добавлены тесты `matchGameLocRule` + `getMiniAppCatalog()` и автопроверка, что все вызываемые в `webapp/app.mjs` экспорты `logic.mjs`/`storage.mjs` реально импортированы (**37/37**).
  - В полный деплой `sync_vps.py` добавлен прогон `node --test tests/bot.test.mjs` внутри `$TMP` до перезаписи файлов на VPS; в `TODO.md` синхронизирован Этап 4 и зафиксированы все свежие UI-заметки.

## 2026-12-30 — Возврат графики модального окна и автор над названием
- **Модальное окно (`webapp/style.css`, `webapp/index.html`):**
  - Откачены лишние правки дизайна модалки из Этапа 4.2B: возвращены исходные рамки и разделители `.sheet`, `.sheet-head`, `.sys-btn`, `.fb-box`, `.fb-kind`, `.fb-input`, `.fb-send` и `.inv-item`.
  - Без внешней обводки оставлен только чекбокс «Отметить пройденной / Игра пройдена» (`.done-toggle`).
  - Имя автора (`#sheet-sub`) перенесено **над** названием произведения (`#sheet-title`) в шапке модального окна.

## 2026-12-30 — Переименование `webapp/app.js` → `webapp/app.mjs` и инверсия альбомной панели
- **Альбомная панель (`webapp/style.css`):**
  - В альбомной ориентации порядок иконок на правой вертикальной панели инвертирован: **инвентарь (`📦`) и иконки инструментов перенесены наверх** (`grid-row: 1`, `column-reverse` — скрытые иконки раскрываются вниз к пилюле), пилюля осталась по центру, а **меню `≡` перенесено вниз** (`grid-row: 3`, выпадающее меню `.fab-menu` раскрывается влево и вверх от нижнего края с защитой по высоте `max-height`).
- **Унификация модулей (`webapp/app.mjs`, `webapp/index.html`, `tests/bot.test.mjs`, `README.md`, `PROJECT.md`, `STATE.md`):**
  - Точка входа Mini App переименована из `webapp/app.js` в `webapp/app.mjs` — все 5 клиентских ES-модулей (`app.mjs`, `logic.mjs`, `storage.mjs`, `library.mjs`, `overlays.mjs`) теперь единого формата `.mjs` и напрямую читаются с Google Диска без обходных скриптов.

## 2026-12-30 — Фикс регрессии пустого экрана после выноса `webapp/overlays.mjs`
- **Mini App (`webapp/app.js`, `webapp/overlays.mjs`, `tests/bot.test.mjs`):**
  - В `renderScreen()` заменены оставшиеся после выноса `overlays.mjs` ссылки на `endingAwake`/`endingNudgeDismissed`/`stopEndingNudge` на `overlays.resetEndingNotice()` (устраняет `ReferenceError` и пустой экран при запуске любой игры).
  - В `launchGameFromLibrary()` добавлен `.catch(...)` с выводом ошибки в `.u-error` вместо молчаливого пустого экрана.
  - В `tests/bot.test.mjs` добавлен регрессионный тест проверки импорта `webapp/overlays.mjs` и отсутствия «оторванных» ссылок на его приватные символы в `webapp/app.js` (**35/35**).

## 2026-12-30 — Этап 4.4: монохромное выделение в `urq_dos`, `::selection` по темам и темы `Тёмно-синяя` / `Контраст`
- **Выделение текста и каретка (`webapp/style.css`):**
  - Добавлены переменные `--sel-bg`, `--sel-fg`, `--caret` и глобальный `::selection` для всех тем (больше нет системного синего выделения в `urq_dos` и `paper`):
    - в `urq_dos` — строго монохромное выделение `#495057` / `#e6eaee` и каретка `#c8cdd2` (как в `jurq/ascii.css`), плюс DOS-приглашение `>` в строке ввода `.u-input-row`;
    - в `jurq` — спокойный серый `#dce3ec`, в `paper` — тёплый пергамент `#e3c8a0`, в `fireurq` — `#243c66`.
- **Полный набор тем FireURQ-SDL (`webapp/logic.mjs`, `webapp/style.css`, `tests/bot.test.mjs`):**
  - Добавлены 2 оставшиеся темы из `fireurq-sdl/themes/`: **`Тёмно-синяя`** (`darkblue`, золотистый фокус `#ffd866`) и **`Контраст`** (`high_contrast`, чёрный/белый/жёлтый `#ffee00`).

## 2026-12-30 — Этап 4.3: вынос `webapp/overlays.mjs`, опциональная шапка, Undo (`Ctrl+Z`) и длинное нажатие на пилюлю
- **Декомпозиция (`webapp/overlays.mjs`, `webapp/app.js`):**
  - Модальные окна (`openSheet`/`closeSheet`, инвентарь, `%-меню`, меню игры/финала с формой отзыва), логика центральной пилюли и выпадающее меню `≡` вынесены из `webapp/app.js` в отдельный ES-модуль `webapp/overlays.mjs`.
- **Опциональная шапка с названием (`webapp/index.html`, `webapp/style.css`, `webapp/storage.mjs`, `webapp/app.js`):**
  - По умолчанию верхняя маска скрыта (`prefs.showTopBar = false`), и при прокрутке текст свободно уходит за системные кнопки Telegram.
  - В меню `≡` добавлен переключатель **«Шапка: Скрыта / Название»**: при включении появляется непрозрачная верхняя полоса с названием текущей игры по центру между кнопками Telegram (`text-overflow: ellipsis`, с учётом `--safe-status-top`).
- **Откат хода (Undo) и скрытая панель иконок (`webapp/storage.mjs`, `webapp/overlays.mjs`, `webapp/app.js`, `webapp/style.css`, `tests/bot.test.mjs`):**
  - Добавлен чистый стек снимков состояния `createUndoStack(40)` в `webapp/storage.mjs` (покрыт unit-тестом, всего **34/34**): откат хода работает по `Ctrl+Z` / `Cmd+Z` (включая русскую раскладку) с записью события `undo` в журнал прохождений.
  - Длинное нажатие на центральную пилюлю (~440 мс, с лёгким хаптиком) переключает видимость скрытых иконок на панели: **Откат (`↶`)**, ручной режим **`overflow` (`⇔`)** и **Звук (`🔊/🔇`)**.

## 2026-12-30 — Этап 4.2B: цитата `>`, без обрезки по умолчанию, фикс мелькания старой игры и модалка без рамок
- **Обрезка строк и цитирование (`webapp/storage.mjs`, `webapp/app.js`, `tests/bot.test.mjs`):**
  - `prefs.clipLong` переведён в `false` по умолчанию, а принудительная JS-обрезка свыше 500 символов удалена — веб-плеер по умолчанию никак не ограничивает длину строк; опция «Обрезать строки» остаётся ленивым переключателем в `≡` (чистый CSS по желанию игрока).
  - Цитирование выделенного текста в «Опечатку» переведено с кавычек `«...»` на префикс цитирования `> ` в начале каждой строки.
- **Фикс мелькания старой игры (`webapp/library.mjs`, `webapp/app.js`, `webapp/style.css`):**
  - При выборе новой игры из библиотеки (или перехода «Далее» в цикле) `prepareGameSwitch()` мгновенно останавливает таймеры старой игры и очищает `#log` с тихой заглушкой `Загрузка…` до сетевого `fetch`; при клике по уже открытой игре происходит мгновенный возврат без перезагрузки.
- **Чистая модалка без лишних рамок и полосок (`webapp/style.css`):**
  - Убраны рамка вокруг «Отметить пройденной» (`.done-toggle` стал чистой строкой-переключателем), горизонтальные полоски у `.sheet-head` и `.fb-box`, а также обводки у `.sys-btn`, `.fb-kind`, `.fb-input` и `.inv-item`.

## 2026-12-30 — Этап 4.2A: растянутая тонкая пилюля, автор в модалке, ленивая обрезка длинных строк и диагностика safe-area
- **Пилюля и модальное окно (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`):**
  - Из центральной пилюли убрана точка `.end-btn-dot`; `.bottombar-row` переведена на `auto minmax(0, 1fr) auto`, а сама пилюля растянута на всё свободное пространство и сделана тонкой по высоте (`0.48rem` в покое с полной зоной касания `2.15rem`, плавное раскрытие до `1.44rem` на финале; аналогично вертикальной полосой в альбомном режиме).
  - В шапке модального окна игры (`#sheet-sub`) под названием теперь выводится имя автора (или имя загруженного файла).
- **Обрезка неразрывных строк и защита DOM (`webapp/index.html`, `webapp/storage.mjs`, `webapp/app.js`):**
  - Подключён переключатель **«Обрезать строки»** (`prefs.clipLong`, по умолчанию `Вкл`) в меню `≡`: отображается лениво (только если на текущем экране реально есть вылезающие неразрывные строки вроде `========` или `РРРРРРР`), не затрагивает строки со ссылками (`.u-has-links`) и `overflow`-локации, и усекает в DOM аномальные неразрывные последовательности свыше 500 символов.
- **Журнал прохождений и диагностика (`webapp/app.js`, `tests/bot.test.mjs`):**
  - `showLibrary()` / `hideLibrary()` переведены на `playlog.pauseRun()` / `playlog.resumeRun()` (время в библиотеке не утекает в `think_ms`).
  - В `?bench=1` добавлен вывод сырых `safeAreaInset` / `contentSafeAreaInset`; обновлены unit-тесты `loadPrefs`.

## 2026-12-30 — Этап 4.1: мобильная ориентация панели, safe-area, mines overflow, шапка библиотеки и 3 облака тегов
- **Ориентация экрана и `safe-area` (`webapp/style.css`, `webapp/app.js`):**
  - В альбомном режиме на телефоне (`@media (orientation: landscape) and (max-height: 540px)`) `.bottombar` переходит в вертикальную полосу справа строго ниже `--safe-top` (под системной кнопкой Telegram `v :`): сверху `≡` (меню раскрывается влево), по центру компактная вертикальная пилюля игры/финала, снизу `⤢` и `📦` со счётчиком под иконкой.
  - В `syncTelegramSafeArea()` починен явный сброс `--safe-bottom` (убирает залипание и двойной отступ), добавлены `--safe-left` / `--safe-right` и пересчёт на `orientationchange`/`resize`.
- **«Сапёр» и библиотека (`games/catalog.json`, `webapp/library.mjs`, `webapp/style.css`):**
  - Для `mines` («Сапёр») прописано `"overflow": true` (поле из кликабельных ссылок скроллится и вписывается кнопкой `⤢`).
  - В библиотеке добавлена вводная шапка `.lib-hero` с заголовком и пояснением, текстовые вкладки без коробок, увеличен воздух между блоками/строками и зоны касания чипов и кнопок `✓`/закладки.
  - Добавлены **3 режима облака тегов** с живым переключателем `1 · 2 · 3` для сравнения на устройстве: `1` типографический силуэт, `2` настоящая 2D-упаковка по спирали (Wordle на чистом JS), `3` тактильные острова-пилюли (зелёная `✓` у полностью пройденных категорий/циклов сохранена во всех трёх).
  - Подготовлен CSS-режим `html.clip-long` (для ленивого переключателя обрезки неразрывных строк в Пакете 4.2); в `tests/bot.test.mjs` добавлен `await pl.flush()` для мгновенного прогона тестов.

## 2026-12-30 — Аудит, исправление багов P1 и гигиена перед Этапом 4
- **Mini App (`webapp/library.mjs`, `webapp/storage.mjs`, `webapp/logic.mjs`):**
  - Вкладка «Пройденное» теперь включает автопройденные игры (`"auto"` и `"user"` — единая правда с облаком тегов и чат-ботом), а `toggleDone()` на непройденной автодетектом игре сбрасывает отметку в `null`, не блокируя будущий автодетект.
  - Поиск в библиотеке обновляет только `.lib-list` без пересоздания `<input>` (исправляет сбой мобильной клавиатуры и IME при наборе).
  - В `createPlaylogClient` добавлены `pauseRun()`/`resumeRun()` против утечки `think_ms` при нахождении в библиотеке; `detectEnding`/`resolveNextGame` синхронизированы с `bot_catalog.mjs`.
- **Бэкенд и безопасность (`server.mjs`, `bot_app.mjs`, `bot_catalog.mjs`, `bot_miniapp.mjs`, `bot_audit.mjs`, `bot_import.mjs`):**
  - В `bot_catalog.mjs` убраны легаси-строки для `ending` в `normalizeGameHooks` (все концовки булевы) и добавлено кэширование `sha256` локальных квестов в `questBytesCache`.
  - В `bot_app.mjs` склейка коротких пауз теперь работает и при первом старте игры из каталога (`isFreshStart`); ограничены `chatRateLimitUntil` и `chatInMenu`, `closeAll()` очищает кэши.
  - В `server.mjs` вынесен и переиспользован `verifyTelegramInitData` из `bot_miniapp.mjs`, добавлен безопасный `decodeUriSegment` (`400` вместо `500`) и `Cache-Control: no-store` на приватных API.
  - В `bot_audit.mjs` ограничен `playerCache` (LRU 1000) и добавлен лимит `vm_error`-снапшотов (5 на партию); в `bot_import.mjs` добавлен фолбэк `Windows-1251` для HTML-страниц.
- **Деплой, документация и тесты (`sync_vps.py`, `sync_content.bat`, `deploy.yml`, `STATE.md`, `tests/bot.test.mjs`):**
  - В `sync_vps.py` проставляется реальный `mtime` в `TarInfo` (исправляет баг `Jan 1 1970`, из-за которого hot-reload `catalog.json`/`config.json` на `--content` не срабатывал, а `ETag` `webapp/` имел `-0`), а `bot_catalog.mjs`/`bot_uploads.mjs` сверяют `(ino, size, mtimeMs)`.
  - В `sync_vps.py --content` проверка `node --check webapp/` перенесена до подмены `games/`; в `deploy.yml` сужена регулярка рестарта (правка `webapp/*.mjs` и `tests/` больше не перезапускает сервис).
  - Обновлён `Z:\vps\STATE.md` (WASM `v0.2.111` и модульная структура), добавлены 4 новых unit-теста (всего **33/33**: контракт концовок, HMAC `initData`, SSRF/CP866/Win1251, `toggleDone` и `pauseRun`).

## 2026-12-30 — Клиентская синхронизация статусов и журнал прохождений Mini App (Этап 3.3B — завершение Этапа 3)
- **Синхронизация `user_marks` и сохранения (`webapp/storage.mjs`, `webapp/app.js`):**
  - `createMarksStore` переведён на двустороннюю синхронизацию с сервером (`PUT /playqst/api/mark/:id`): при загрузке каталога серверные отметки синхронизируются в клиент, а локальные отметки из `localStorage`, которых ещё нет на сервере, однократно мигрируют на VPS.
  - `createRemoteSaver` накапливает `delta_play_ms` между дебаунсированными сохранениями и передаёт `audit_run_id`.
- **Пакетный журнал прохождений Mini App (`webapp/storage.mjs`, `webapp/logic.mjs`, `webapp/app.js`):**
  - Добавлен `createPlaylogClient` (`POST /playqst/api/audit`): честный учёт видимого времени чтения `think_ms` с остановкой таймера при скрытии вкладки/окна (`visibilitychange`), сохранение `clientRunKey` при продолжении партии и генерация нового при рестарте, фиксация события `leave` с `keepalive` при сворачивании/закрытии/переходе в библиотеку.
  - В `webapp/logic.mjs` добавлена `primaryScreenLoc()` и сохранение `label` в `detectEnding()`; из `webapp/app.js` удалены оставшиеся неиспользуемые переменные `libTab`/`libCat`.
- **Тесты и документация (`tests/bot.test.mjs`, `README.md`, `PROJECT.md`, `TODO.md`):**
  - Добавлен сьют `Stage 3.3B` (+3 теста, всего **29/29**): двусторонняя синхронизация `user_marks`, накопление `delta_play_ms` и видимый `think_ms` / `leave` / `clientRunKey` в `createPlaylogClient`.
  - Актуализированы `README.md`, `PROJECT.md` и `TODO.md` — **Этап 3 полностью закрыт**.

## 2026-12-30 — Серверная синхронизация статусов (`user_marks`) и временной журнал прохождений (Этап 3.3A)
- **Синхронизация статусов и даты в `sessions.sqlite` (`bot_app.mjs`, `bot_miniapp.mjs`, `server.mjs`):**
  - Добавлена таблица `user_marks` (`done_override`, `favorite`, `done_at`, `fav_at`, `updated_at`) и REST-эндпоинт `PUT /playqst/api/mark/:id` (3-значное состояние «Пройдено»: авто / отмечено / снято + «Избранное»).
  - Чат-бот (`sendMainMenu`, `sendCategoryMenu`, `listPlayedGames`) переведён на единый расчёт `✓` с учётом `user_marks`.
  - В `user_saves` добавлены `created_at`, `completed_at` (фиксируется при первом завершении) и `play_ms` (накопленное активное время игры).
- **Журнал прохождений и учёт активного времени (`bot_audit.mjs`, `server.mjs`):**
  - Схема per-game SQLite обновлена до v2 с мягкой автомиграцией: добавлены `think_ms` в `events`, `active_ms`, `sessions_count` (пауза > 15 мин = новый присест) и `client_run_key` в `runs`.
  - Добавлены `recordBatch()` и `POST /playqst/api/audit` (`client = 'mini_app'`) с лимитом 50 событий, склейкой батчей по `clientRunKey` и уважением флага `audit.logInputText`; в чат-боте на каждом ходе пишется `think_ms` (с капом 5 мин).
- **Тесты (`tests/bot.test.mjs`):** добавлены 3 объёмных unit-теста на `user_marks`, временные поля `user_saves` и пакетный журнал прохождений (`active_ms`, `sessions_count`, `clientRunKey`, маскирование `input` и `401`/`400`/`404`).

## 2026-12-30 — Завершение рефакторинга Mini App (`webapp/library.mjs`)
- **Клиентские ES-модули (`webapp/library.mjs`, `webapp/logic.mjs`, `webapp/app.js`):**
  - Вся библиотека (вкладки Недавние / Каталог / Избранное / Пройденное / Мои, живой поиск, облако тегов и строки игр) вынесена из `webapp/app.js` в отдельный модуль `webapp/library.mjs` (`createLibraryController`), а `buildOrganicCloudOrder()` перенесён в чистый `webapp/logic.mjs` и покрыт unit-тестом.
  - Структурная декомпозиция бэкенда (`bot_render.mjs`, `bot_catalog.mjs`, `bot_miniapp.mjs`) и Mini App (`webapp/logic.mjs`, `webapp/storage.mjs`, `webapp/library.mjs`) завершена без регрессий.

## 2026-12-30 — Декомпозиция Mini App (`webapp/logic.mjs`, `webapp/storage.mjs`) и unit-тесты клиента
- **Клиентские ES-модули (`webapp/logic.mjs`, `webapp/storage.mjs`, `webapp/app.js`):**
  - Без сборщиков и зависимостей из `webapp/app.js` выделены чистый модуль `webapp/logic.mjs` (`FMT`, `THEMES`, `clamp`, `bytesToB64`/`b64ToBytes`, `isOverflowLoc`, `detectEnding`, `resolveNextGame`, `shortCatLabel`) и модуль хранилища `webapp/storage.mjs` (настройки, `createMarksStore`, локальные сейвы и `createRemoteSaver` с очередью/дебаунсом).
- **Тесты и деплой (`tests/bot.test.mjs`, `sync_vps.py`, `.github/workflows/deploy.yml`):**
  - Проверки `node --check` в `sync_vps.py` и `deploy.yml` расширены на все `webapp/*.js` и `webapp/*.mjs`.
  - В `tests/bot.test.mjs` добавлены 5 прямых unit-тестов на `webapp/logic.mjs` и `webapp/storage.mjs` (base64, `overflow`, концовки/циклы, `prefs`, 3-значные отметки `done`/`fav`, локальные сейвы и `createRemoteSaver`).

## 2026-12-30 — Выделение `bot_miniapp.mjs` и unit-тесты Mini App API
- **Архитектура бэкенда (`bot_miniapp.mjs`, `bot_app.mjs`):**
  - Все REST API-хелперы Mini App (`syncMiniAppMenuButton`, `getMiniAppCatalog`, `getMiniAppQuestBytes`, `getMiniAppSave`, `putMiniAppSave`, `postMiniAppFeedback`) вынесены из `bot_app.mjs` в отдельный модуль `bot_miniapp.mjs` с сохранением всех публичных экспортов.
- **Автотесты (`tests/bot.test.mjs`):**
  - Добавлен отдельный набор тестов `bot_miniapp API`: выдача байтов квеста + проверки `401`/`404`, полный цикл `putMiniAppSave`/`getMiniAppSave` (слоты `0..99`, `resetSlots`, сохранность `completed`, валидация `400`) и `postMiniAppFeedback` (`typo`/`bug`, `401`/`400`).

## 2026-12-30 — Декомпозиция бэкенда (`bot_render.mjs`, `bot_catalog.mjs`), `ETag`/`304` и симметрия shutdown
- **Архитектура бэкенда (`bot_render.mjs`, `bot_catalog.mjs`, `bot_app.mjs`, `bot_uploads.mjs`):**
  - Из `bot_app.mjs` выделены два чистых модуля: `bot_render.mjs` (Telegram HTML-рендер, `textmarkup = 1`, клавиатуры, карточка концовки, балансировка HTML-чанков) и `bot_catalog.mjs` (hot-reload `catalog.json`, `hooks`, `detectScreenEnding`, циклы, deep links и загрузка пакетов игр с LRU-кэшем).
  - Убран хардкод `ROOT_DIR`, ограничены in-memory кэши (`userPrefsCache` LRU 500, очистка `pendingUrlChoices` и `chatLastActionAt`), добавлен симметричный `closeAll()` (таймеры, `audit.close()`, `catalogCache.close()`, `sessions.sqlite`).
- **HTTP и деплой (`server.mjs`, `sync_vps.py`, `.github/workflows/deploy.yml`, `tests/bot.test.mjs`):**
  - В `server.mjs` добавлены `ETag` + `304 Not Modified` для всей статики Mini App, 7-дневный `cache-control` для `/playqst/fonts/*` и единый `shutdownClean()` с вызовом `closeAll()`.
  - `sync_vps.py` и `deploy.yml` переведены на автоматический glob `bot_*.mjs` вместо ручного перечисления файлов; `tests/bot.test.mjs` дополнен тестами модульных границ, `normalizeGameHooks` и LRU-кэша.

## 2026-12-30 — Защита чата от спама (лимит чанков + балансировка HTML) и правки пауз
- **Чат-бот (`bot_app.mjs`, `bot_uploads.mjs`, `config.json`):**
  - Добавлен лимит `ui.maxMessagesPerTurn` (`3` по умолчанию): квесты с гигантскими простынями текста (например, «Самый наглый квест» `20.qst`) больше не отправляют десятки сообщений подряд в чат — бот обрезает хвост с пометкой `texts.chatMessagesTruncated` и добавляет кнопку `[Веб-плеер]` для чтения целиком в Mini App.
  - В `splitHtmlSafely()` добавлен стек парных HTML-тегов (`<b>`, `<i>`, `<u>`, `<s>`, `<code>`, `<a>`): теги корректно закрываются в конце каждого чанка и переоткрываются в следующем (исключает `400 can't parse entities`).
  - Порог автоматической склейки коротких пауз `pause.minPauseMs` поднят до `1500 мс`; в `buildGameKeyboard()` на `state === "pause"` теперь выводятся доступные кнопки и ссылки, а при анимации часов в `schedulePauseIfNeeded()` больше не пропадает `[Инвентарь]`.
- **Тесты и репозиторий (`tests/bot.test.mjs`, `.gitattributes`):**
  - Добавлены unit-тесты на балансировку HTML, лимит `maxChunks` и клавиатуру в состоянии `pause`.
  - В `.gitattributes` добавлено `eol=lf` для `*.css` и `*.html`.

## 2026-12-29 — `overflow` для «Двери в лето», базовые unit-тесты (`tests/bot.test.mjs`) и актуализация `STATE.md`
- **Каталог (`games/catalog.json`):**
  - Для `dvl` («Дверь в лето») задан `overflow` на локациях стартовой ASCII-заставки с домиком (`intro1`, `intro1a..e`, `dom`, `start`).
  - Проверены финальные локации `hamster1` (`:richag` — условный финал по `strong=1`, автодетект работает) и `hamster2` (`:escape` — автодетект работает).
- **Тесты и инфраструктура (`tests/bot.test.mjs`, `.github/workflows/deploy.yml`, `Z:\vps\STATE.md`):**
  - Добавлен базовый набор zero-deps unit-тестов на встроенном `node:test` (`renderScreenHtml`, `detectScreenEnding`, `resolveNextCycleGame`, `resolveDeepLink`, `bot_import`, `bot_uploads`, `bot_audit`) и подключён в CI `deploy.yml`.
  - Актуализирован `Z:\vps\STATE.md` по фактическому состоянию VPS.

## 2026-12-29 — Зелёная галочка у полностью пройденных категорий и циклов в Mini App
- **Mini App (`webapp/app.js`, `webapp/style.css`):**
  - В облаке тегов каталога у категорий и циклов, в которых пройдены все игры (включая автодетект и ручные отметки), снаружи кнопки тега отображается зелёная галочка `✓` (`.cloud-item` + `.cloud-done`).

## 2026-12-29 — Фикс overflow по visited_locs (Герой), чистка значка цикла, защита startGameSeq и хук hamster5
- **Mini App (`webapp/app.js`):**
  - В `isOverflowLoc()` добавлена проверка `screen.visited_locs` наряду с `screen.current_loc`: на стартовых локациях (где `current_loc` пустой, а реальная метка лежит в `visited_locs`, как `:begin` в «Герое») теперь корректно включается режим `overflow` и кнопка автофита `⤢`.
  - Убран значок цикла `↻` из облака тегов и меток категорий в строках библиотеки (цветовое выделение циклов сохранено).
  - Добавлен счётчик `startGameSeq` в `startGame()` и `showLibrary()` для защиты от гонки и утечки WASM-сессии при быстром переключении игр.
- **Каталог (`games/catalog.json`):**
  - Прописан явный финальный хук `:final` (`ending: true`) для `hamster5`.

## 2026-12-29 — Правки UI Mini App (нейтральный фокус jurq, контраст модалки, воздух в библиотеке) и гигиена
- **Mini App (`webapp/style.css`):**
  - В светлой теме (`jurq`) убран синий оттенок активной кнопки `.u-btn.is-focused` — возвращена нейтральная палитра в стиле `jurq`.
  - Исправлен CSS-каскад `.done-toggle.is-done:hover` / `:focus-visible`: текст «Игра пройдена» и подсказка «снять» больше не пропадают при включённой зелёной галочке (в т.ч. в `urq_dos`), улучшен контраст галочки `.done-badge`.
  - Увеличены вертикальные отступы между блоками библиотеки (текущая игра, вкладки, поиск, облако тегов, список игр) в обычных темах и `urq_dos`.
  - Удалён неиспользуемый CSS (`--btn-layout`, селектор `.lib-cats`).
- **Бэкенд и сборка (`bot_app.mjs`, `bot_uploads.mjs`, `config.json`, `sync_vps.py`, `.github/workflows/deploy.yml`, `TODO.md`):**
  - Исправлено экранирование атрибута `href` (`escapeHtmlAttr`) для внешних ссылок на главном экране чат-бота.
  - Удалены неиспользуемые ключи `ui.editOnCls` (из выходного объекта и `DEFAULT_CONFIG`, с сохранением обратной совместимости при чтении старых настроек) и `texts.btnBackToGames`.
  - Добавлена синтаксическая проверка `node --check webapp/app.js` в `sync_vps.py` и GitHub Actions `deploy.yml`.
  - `TODO.md` обновлён поэтапным роудмапом с учётом аудита и входящих депеш (`#177–#186`).

## 2026-12-29 — Светлая тема (фон, мягкая тень кнопок), активная кнопка под Enter и цитата в «Опечатку» по пилюле
- **Mini App (`webapp/style.css`, `webapp/app.js`):**
  - В светлой теме (`jurq`) фон страницы сделан слегка серым (`#f4f5f7`, как в `jurq`), у кнопок в обычном состоянии добавлена мягкая размытая тень снизу (меньше, чем при наведении/подъёме), а активная кнопка `.u-btn.is-focused` теперь всегда визуально выделена во всех темах оформления.
  - Синхронизирована навигация `ArrowUp`/`ArrowDown` с `.is-focused` и добавлен запуск активной кнопки по `Enter` даже без предварительного фокуса клавиатурой.
  - Добавлена быстрая отправка опечатки по выделению: если выделить фрагмент текста в игре и нажать центральную пилюлю, модалка сразу открывает форму «Опечатка» с цитатой `«...»` и курсором в поле ввода.

## 2026-12-29 — Постоянная центральная пилюля, модалка со статусом и отзывом/багом (POST /playqst/api/feedback), Вариант A
- **Бэкенд (`server.mjs`, `bot_app.mjs`):**
  - Добавлен эндпоинт `POST /playqst/api/feedback` (с проверкой `X-Telegram-Init-Data`) и `postMiniAppFeedback()`: отзывы и опечатки сохраняются в `comments` + `snapshots` текущей игры (`bot_audit.mjs`), а баги дополнительно пишутся в `admin_messages` и уведомляют администраторов.
- **Mini App (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`):**
  - Разведены роли нижней панели (**Вариант A**): иконка `⤢` («Вписать в экран») перенесена в правый блок `.bottombar-right` рядом с инвентарём, а центр полностью закреплён за одной пилюлей игры.
  - Центральная пилюля присутствует всю игру в деликатном нейтральном полупрозрачном состоянии (без цветных индикаторов и галочек во время чтения); при срабатывании концовки она пробуждается с подписью `Финал` и мягко потряхивается раз в 5 секунд **только после того, как текст долистан до низа** (не мешает дочитывать).
  - Модальное окно пилюли переработано: `Далее` (для циклов), `Заново` | `Игры` в один ряд, переключатель **«Игра пройдена»** (можно ставить и снимать галочку в любой момент) и встроенная плавно раскрывающаяся форма **«Отзыв / Опечатка / Баг»** с автоподстановкой текущей локации и хода.

## 2026-12-29 — Актуализация документации, структурированный роудмап в TODO.md и гигиена
- **Документация (`TODO.md`, `README.md`, `PROJECT.md`):**
  - `TODO.md` перестроен в структурированный роудмап (**Ближайшие задачи / Среднесрочный / Долгосрочный / Выполнено**) со всеми проговорёнными планами, включая постоянную деликатную пилюлю финала с модалкой отзыва/багрепорта, `/playqst/api/feedback` + `/playqst/api/audit`, серверную синхронизацию ручных статусов, условные `hooks`, аудио и декораторы в WASM, а также отдельный визуальный реплеер.
  - В `README.md` и `PROJECT.md` описан работающий Telegram Mini App (`webapp/`, маршруты `/playqst/*`, локальный `JetBrains Mono`, поля `year`, `overflow`, `chat: false` у категорий, `ui.editMode`, `miniApp` и `bot_audit.mjs`).
  - Старый дубль `TODO.md` на Google Диске перенесён в `_archive/TODO_dup_20261229.md`.

## 2026-12-29 — Основные категории в чате, кликабельные авторы/теги и анимация центральной пилюли
- **Чат-бот и API (`bot_app.mjs`, `games/catalog.json`):**
  - Поддержано поле `"chat": false` у второстепенных категорий-тегов (`2000-е`, `2010-е`, `2020-е`, `Головоломки`): главное меню чат-бота показывает только 7 основных разделов, а все теги доступны в Mini App.
  - В `loadCatalog()` и `getMiniAppCatalog()` добавлена передача полей `year` и `overflow` (теперь годы и режим широких заставок работают в реальном Telegram Mini App через API VPS).
- **Mini App (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`):**
  - В строках библиотеки сделаны отдельно кликабельными название игры (запуск), имя автора и год (фильтрация каталога) и каждый тег/цикл (`#...` / `↻ ...`).
  - Контекстные кнопки в центре нижней панели (`Финал` и `Вписать` / `1:1`) оформлены как двухфазная анимированная пилюля: плавное появление и раскрытие капсулы из прозрачности с мягким overshoot (`380 мс`) → проявление иконки и подписи (`150 мс` follow-through) и плавное сворачивание при скрытии (с поддержкой `prefers-reduced-motion`).

## 2026-12-29 — Локальный JetBrainsMono, overflow + «Вписать в экран», облако тегов и ручные отметки в Mini App
- **Mini App (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`, `webapp/fonts/`):**
  - Подключён локальный шрифт `JetBrains Mono` (`Regular`/`Bold`/`Italic`, `.woff2`) с отключёнными лигатурами в `urq_dos` — исправлено выравнивание поля в «Сапёре» (`·`/`▼`) и псевдографики.
  - Исправлено выделение предзаполненного `input_default` / `input_text` при входе и фокусе в поле ввода.
  - Поддержано поле `"overflow"` в `catalog.json` (`true` или список меток, например `["begin"]` у «Героя»): широкие ASCII-заставки не ломаются переносами, а при выходе за ширину экрана по центру нижней панели появляется кнопка «Вписать в экран» (`#fit-btn`, переключение 1:1 ↔ вписать).
  - Библиотека переведена на вкладки в духе десктопного FireURQ-SDL (**Недавние / Каталог / Избранное / Пройденное / Мои**), добавлено органичное **облако тегов** с размером шрифта от числа игр и цветовым/иконковым выделением циклов (`↻`), быстрый поиск, метки категорий/циклов у каждой игры и ненавязчивые ручные кнопки галочки (`✓`: серая автодетект → зелёная «Пройдено») и закладки («Избранное»).
- **Каталог и план (`games/catalog.json`, `TODO.md`):**
  - Прописаны явные финальные `hooks` (`ending: true`) для `hamster3` (`:end`), `hamster4` (`:lezt`) и `hamster6` (`:final`), а также `"overflow": ["begin"]` для `geroj`.
  - В `TODO.md` добавлены условные `hooks` по переменным/инвентарю и серверная синхронизация ручных статусов игрока.

## 2026-12-29 — Новые локальные игры, категории МурКон/Головоломки/Юмор и зелёная галочка в Mini App
- **Каталог и файлы игр (`games/catalog.json`, `games/`):**
  - Добавлены новые разделы: **«MURQ»** (работы МурКон 2025–2026), **«2000-е»**, **«Головоломки»** и **«Юмор и миниатюры»**.
  - Переведены на локальные пропатченные файлы **«Дверь в лето»** (`dvl/dvl.qst`) и **Mega Quest** (`megaquest/megaquest.qst`).
  - Добавлены 8 локальных игр: **«Герой»**, **«Магический родник: Становление»**, **«В зловещем подземелье...»**, **«Команда MURQ: Последний шанс прокрастинатора»**, **«Лампы Палладина»**, **«Сапёр»** (`chat: false`, `urq_dos`), **«Самый наглый квест»** и **«Про белого бычка»**.
  - Все имена файлов и папок в `games/` приведены к нижнему регистру для надёжной работы на Linux; шрифты `dungeon/fonts/` и файлы `.svg`/`.puml` перенесены в `_archive/` (звуки и `.md`/`.sol`/`.txt` сохранены).
- **Mini App (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`):**
  - Системная иконка концовки (`Заново` / `Далее` / `Игры`) перенесена из потока текста строго по центру нижней панели `.bottombar-row` (`grid 1fr auto 1fr`), высота панели сжата до `2.35rem`.
  - Галочка `✓` у пройденных игр выделена отдельным зелёным цветом (`--ok`) во всех темах оформления с сохранением контраста при наведении в `urq_dos`; в строках библиотеки отображается `year` рядом с автором.
  - В каталоге добавлен полный ряд десятилетий (`2000-е` / `2010-е` / `2020-е`) с полем `year`, а «Юмор и миниатюры» переименованы в «Другое» (`other`).

## 2026-12-29 — Фикс кэша WASM v0.2.108, плоский DOS-стиль без рамок и повтор fetch в Bot API
- **WASM и сеть (`server.mjs`, `webapp/app.js`):**
  - В `/playqst/wasm/` убран часовой `max-age=3600` (заменён на `no-cache`), а в `/playqst/api/catalog` добавлен `wasmRev` (`mtime` `.wasm`) с передачей `?v=<wasmRev>` в импорт и `locateFile`, чтобы Telegram WebView больше не держал устаревший `v0.2.107` (исправляет `Actions are not available in current state` на «Двери в лето»).
  - В `callBotApi()` добавлен 1 автоматический повтор (через 350 мс) при временном сетевом сбое `TypeError: fetch failed`.
  - Отклонённый шаг ВМ (`res.ok === false`) больше не дублирует экран и не пишет ложное эхо.
- **DOS-стиль (`webapp/style.css`):**
  - Игровые кнопки в `urq_dos` приведены к `jurq/ascii.css`: наследуют кегль и межстрочный интервал текста (`font-size: inherit`, `line-height: var(--line-h)`), без рамок и лишних отступов.
  - Убраны рамки и обводки-карточки в библиотеке (`.game-row`, `.lib-resume`, `.lib-tabs`, `.cat-pill`), инвентаре и системном меню в теме `urq_dos`.

## 2026-12-29 — Потоковый вывод на pause, стартовая библиотека, дебаунс сохранений и правки UX
- **Mini App (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`):**
  - Исправлен потоковый вывод текста: тики `pause` без `cls` дописываются в текущий поток без разрывов и лишних пустых строк, а кнопки и инвентарь отображаются и работают прямо во время `pause` (для «Двери в лето» и др. с WASM `v0.2.108`).
  - Системные меню и оверлеи изолированы от игровых `pause` и `cls` — фоновые тики паузы больше не закрывают открытые меню.
  - Введён дебаунс серверных сохранений (`1.8 с`) с фильтрацией только осмысленных действий игрока (тики `pause`, `anykey` и `%-меню` не спамят БД) и гарантированным сбросом (`keepalive`) на концовке, рестарте, `dirtySlots`, смене игры и закрытии/сворачивании окна.
  - Вместо обычных кнопок на концовке добавлена неброская системная точка по центру с редким мягким покачиванием, открывающая системное меню действий (`Заново`, `Далее`, `Игры`).
  - Добавлен полноценный стартовый экран библиотеки с вкладками **Недавние / Каталог** (с фильтром категорий) / **Мои игры** — при запуске без `?game=` открывается библиотека вместо автозапуска последней игры.
  - Скрыты видимые скроллбары в игре, исправлен контраст вторичного текста при выделении в `urq_dos`, убран навязанный `JetBrains Mono` из стека `--font-mono`.
- **Чат-бот (`config.json`, `bot_uploads.mjs`):**
  - Режим обновления экрана по умолчанию установлен в `"off"` (**«Выкл»**).

## 2026-12-29 — Нижняя панель Mini App и 3-режимное обновление экрана в чат-боте
- **Mini App (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`):**
  - Плоские кнопки меню (`≡` слева) и инвентаря (`📦` справа) перенесены в компактную нижнюю панель `.bottombar` (под большой палец); выпадающее меню раскрывается вверх, панель автоматически скрывается при фокусе в поле `input`.
  - Сверху оставлена только непрозрачная защитная маска `.safe-top-mask` ровно под статус-бар и системные пилюли Telegram (плюс добавлена окраска системной нижней панели через `tg.setBottomBarColor`).
- **Чат-бот (`bot_app.mjs`, `bot_uploads.mjs`, `config.json`):**
  - Настройка обновления экрана расширена до 3 режимов `ui.editMode` с переключением в `/settings`: **«По cls»** (`cls`), **«По переходу»** (`always` — вся игра и инвентарь обновляются в одном сообщении) и **«Выкл»** (`off` — лента новых сообщений), с обратной совместимостью по `editOnCls`.

## 2026-12-29 — Telegram Mini App: fullscreen, кнопка меню слева от ввода и раздельные плоские иконки
- **Нативный запуск и fullscreen (`server.mjs`, `bot_app.mjs`, `webapp/app.js`, `webapp/style.css`):**
  - При старте бота автоматически вызывается `setChatMenuButton` (`type: "web_app"`, текст из `miniApp.menuButtonText`), поэтому кнопка запуска Mini App появляется слева от поля ввода в чате.
  - Подключён полноэкранный режим Telegram (`requestFullscreen`, `disableVerticalSwipes`, `safeAreaInset` + `contentSafeAreaInset`) и убран лишний заголовок-шапка страницы `.u-title` внутри игрового текста.
  - В `server.mjs` поддержаны `HEAD`-запросы для статики `/playqst/` и `/playqst/wasm/` (устранён `HTTP 405` при `curl -I`).
- **Компоновка и UX плеера (`webapp/index.html`, `webapp/style.css`, `webapp/app.js`, `config.json`, `bot_uploads.mjs`):**
  - Плоский гамбургер меню перенесён влево, а Инвентарь вынесен отдельной плоской иконкой со счётчиком справа (скрыт, когда рюкзак пуст или игра завершена).
  - Верхняя зона (статус-бар, кнопки Telegram и плоские иконки меню/инвентаря) вынесена в непрозрачную flex-шапку `.topbar` в цвет темы, чтобы прокручиваемый текст никогда не залезал под кнопки.
  - Тема по умолчанию изменена на `urq_dos`; убраны видимые цифры на кнопках (горячие клавиши `1–9` работают тихо); эхо выбора теперь крепится к предыдущему ходу с чётким отступом перед следующей локацией; в темах `jurq` и `paper` кнопки растягиваются по ширине строки.
  - В чат-боте подпись `optEditOnCls` сокращена до «Обновлять при очистке», чтобы целиком помещаться на кнопке `/settings`.

## 2026-12-29 — Telegram Mini App v0.1 (веб-плеер на WASM, API и общие сохранения)
- **Веб-плеер `webapp/` (`index.html`, `style.css`, `app.js`):**
  - Создан легковесный zero-deps клиентский плеер на базе `fireurq_core_wasm.wasm` (микс тем FireURQ-SDL `Светлая`, `Бумага`, `FireURQ`, `URQ_DOS` и чистого экрана с плоским плавающим меню из `jurq`), с поддержкой `textmarkup = 1`, инлайн-ссылок `[[...]]`, `%-меню`, `input`, `anykey`, живых `pause`, картинок из `.qsz`, клавиатурной навигации (стрелки + `1–9` + `I` + `Esc`) и встроенных замеров скорости (`?bench=1`).
  - Подключён Telegram WebApp SDK (`ready`, `expand`, окраска верхней шторки под активную тему, системная `BackButton`, `start_param`) и двойной режим работы: VPS API (`/playqst/api/*`) в Telegram/браузере и автономный статический режим в локальном XAMPP.
- **Серверный API и интеграция с ботом (`server.mjs`, `bot_app.mjs`, `config.json`, `bot_uploads.mjs`, `sync_vps.py`, `deploy.yml`):**
  - В `server.mjs` добавлены раздача `/playqst/` и `/playqst/wasm/`, проверка подписи `Telegram.WebApp.initData` (HMAC-SHA256) и эндпоинты `/playqst/api/catalog`, `/playqst/api/quest/:id`, `/playqst/api/save/:id` с общими сохранениями и слотами в `sessions.sqlite` (работают все 29 игр каталога, включая `url`/`.rar` и `chat: false` вроде «Двери в лето», а также пользовательские загрузки).
  - В боте добавлены кнопка `[Веб-плеер]` в главном меню, команда `/app` и прямой запуск `chat: false` игр через `web_app`-кнопки; `webapp/` включена в `sync_vps.py` и GitHub Actions `deploy.yml`.

## 2026-12-29 — Отдельная карточка концовки (с настройкой) и упрощение хуков
- **Отдельное системное сообщение о конце игры (`bot_app.mjs`, `config.json`, `bot_uploads.mjs`):**
  - Финальный текст игры больше не смешивается с системной припиской «История завершена.».
  - Добавлена настройка `ui.endingCard` (по умолчанию `true`) + `ui.endingCardDelayMs` (`1000` мс) в `config.json` и переключатель «Сообщение о конце игры» в `/settings`:
    - при `Вкл` игровое сообщение остаётся чистым, а через 1 секунду приходит отдельная карточка бота с предложением оставить отзыв прямо в чат и кнопками `[Заново]`, `[Игры]` и `[Далее: ...]` (для циклов); таймер безопасно отменяется при любом новом действии игрока;
    - при `Выкл` отдельное сообщение не шлётся — кнопки (включая `[Далее: ...]`) выводятся сразу под последним экраном игры.
  - Исправлен баг кнопки `[Заново]` на экране завершённой игры: теперь используется явный `g:urest:<quest_id>`, поэтому перезапуск работает даже после снятия `user_active`.
  - Кнопка `[Инвентарь]` больше не выводится на экране концовки (включая режим `ui.endingCard: false`, когда в рюкзаке остались пассивные предметы).
  - В `user_saves` добавлен постоянный флаг `completed` (`MAX`, сохраняется даже после перезапуска игры); галочка `✓` теперь отображается и в разделе «Недавние» (на названии и на кнопке), и в остальных категориях — строго у игр, где игрок дошёл до концовки.
- **Исправления краевых случаев, рефакторинг и документация (`bot_app.mjs`, `README.md`, `TODO.md`):**
  - В `importQuestBytes` в `audit.startRun` передаётся ровно тот же `seed`, что использовался в `tryDryRun` (детерминированный реплей загруженных квестов).
  - Быстрый комментарий игрока или `/admin`/`/bug` сразу после финала больше не отменяет таймер карточки концовки; команда `/restart` на экране концовки корректно перезапускает только что завершённую игру.
  - При редактировании сообщения на `cls` без клавиатуры (`omitNav: true`) передаётся `{ inline_keyboard: [] }`, чтобы Telegram гарантированно очищал старые кнопки.
  - Устранено дублирование в `bot_app.mjs`: вынесены `restartCallbackFor`, `buildNextCycleRow`, `sendMenuHtml`, `appendCatalogGamesList` и убран повторный вызов `detectScreenEnding` в `sendScreenOutput`.
  - Актуализированы `README.md` и `TODO.md` (дубль `TODO.md` перенесён в `_archive/`).
- **Упрощение хуков (`bot_app.mjs`, `games/catalog.json`):**
  - Убрана лишняя классификация концовок на `good`/`bad`/`neutral` и флаг `nextOnAutoEnd`: в хуке достаточно `"ending": true` (плюс опциональные `effects`, `message`, `next`).

## 2026-12-28 — Изолированный аудит по играм (`bot_audit.mjs`), заметки игроков, `/admin`/`/bug` и мгновенный отклик кнопок
- **Изолированная система аудита и аналитики (`bot_audit.mjs`, `bot_app.mjs`, `server.mjs`):**
  - Создана модульная подсистема аудита отдельно от `sessions.sqlite` и `games/`: `data/audit/global.sqlite` (`players` с единым числовым `player_id`, `admin_messages`, `bot_errors`), автономная БД на каждую игру `data/audit/games/<quest_id>.sqlite` (и `uploads/<id>.sqlite` для авторских прогонов загруженных файлов) без персональных данных (`versions`, `runs`, `events`, `comments`, `snapshots`), плюс дедуплицированные gzip-версии квестов в `data/audit/blobs/<sha256>.gz` для точного реплея после правок автора.
  - Реализованы WAL-режим, LRU-пул открытых соединений (до `maxOpenDbs`), RAM-буферизация с пакетной записью одной транзакцией и гарантированный сброс `flushAudit()` при `SIGINT`/`SIGTERM`/`SIGUSR1` (fail-open: ошибки аудита никогда не влияют на игру).
- **Тихие комментарии игроков и `/admin` / `/bug` (`bot_app.mjs`, `config.json`):**
  - Обычный текст в чате во время игры (или сразу после завершения в пределах `postEndCommentWindowMs`, пока не открыто меню) записывается в `comments` + `snapshots` текущей игры и подтверждается тихой реакцией `✍` (`setMessageReaction`), не сбивая игровой процесс.
  - Добавлены команды `/admin <текст>` и `/bug <текст>`: сохраняют обращение в `global.sqlite` (`admin_messages`) с контекстом игры/хода/локации и, если заданы ID в `TG_ADMIN_IDS` (env) или `audit.admins` (`config.json`), дополнительно пересылают уведомление администраторам.
- **UX и отклик интерфейса (`bot_app.mjs`, `config.json`, `bot_uploads.mjs`):**
  - Устранена «думающая» анимация на нажатой inline-кнопке: `answerCallbackQuery` вызывается сразу после шага ВМ параллельно с отправкой/обновлением сообщения.
  - Раздел «Пройденное» переименован в «Недавние» (`catPlayedTitle` / `catPlayedDesc`).

## 2026-12-28 — Определение концовок, хуки локаций (как в jURQ) и кнопка следующей игры цикла
- **Определение концовок (`bot_app.mjs`):**
  - Добавлена `detectScreenEnding(game, screen)`: сначала проверяет декларативные `game.hooks` (регистронезависимо по `visited_locs` и `current_loc` из WASM-ядра `v0.2.107`), затем срабатывает автодетект (`state === "quit"` или тупиковый `state === "end"` без рабочих кнопок, ссылок и исполняемых действий инвентаря `has_inventory_actions` — пассивные предметы в рюкзаке больше не мешают определению финала).
  - Поддержана схема `hooks` в `games/catalog.json` с заделом под Mini App (`ending`: `"good"` / `"bad"` / `"neutral"`, опциональные `message`, `next`, `effects`: `[{ type: "fx", name: "firework" }]`), а также флаг `disabled: true` для временного скрытия игр без невалидных комментариев в JSON.
- **Переход к следующей игре цикла (`bot_app.mjs`, `config.json`, `bot_uploads.mjs`, `games/catalog.json`):**
  - Категориям циклов (`hamster`, `dagger`, `lift`) добавлен флаг `"cycle": true`; для `hamster6` и ответвлений проставлено `"next": null`, чтобы цепочка шла ровно по основным частям.
  - На экране концовки в циклической серии самой последней строкой клавиатуры (ниже `[Заново]` / `[Игры]`) выводится внешняя системная кнопка `[Далее: <Название>]` (шаблон `texts.btnNextInCycle` в `config.json`).

## 2026-12-28 — Инлайн-разметка textmarkup = 1, Грунк и сыр, [системные кнопки] и галочка ✓
- **Поддержка инлайн-разметки `textmarkup = 1` (`bot_app.mjs`):**
  - В `renderScreenHtml()` поддержаны поля сегментов `fmt` (`<b>`, `<i>`, `<u>`, `<s>`, `<code>`, юникодные верхние/нижние индексы `sup`/`sub`) и внешние ссылки `url` (`<a href="...">...</a>` с отключением превью-карточки сайта), а `align` (`left`/`center`/`right`) тихо игнорируется.
  - Смежные сегменты одной инлайн-ссылки `[[...]]` с разным внутренним форматированием группируются под единой сноской `[N]`.
- **Квест «Грунк и сыр» (`games/grunk/grunk_rus.qst`, `games/grunk/grunk_eng.qst`, `games/catalog.json`):**
  - Русская и английская версии переведены с HTML-тегов jURQ (`<center>`, `<h2>`, `<i>`, `<b>`, `<a href>`) на нативную разметку FireURQ-SDL (`textmarkup = 1`, вкл. вложенное форматирование внутри `[[...]]` и внешнюю ссылку `url=http://grunk.org`) и добавлены в категорию «Переводы».
- **Улучшения UI в режиме без эмодзи и в категориях (`bot_app.mjs`):**
  - В режиме без эмодзи все системные кнопки управления (`[Инвентарь]`, `[Заново]`, `[Игры]`, `[К разделам]`, `[Настройки]`, `[Отмена]` и др.) визуально выделяются квадратными скобками.
  - Игры, уже присутствующие в «Пройденное», отмечаются монохромной UTF-галочкой `✓` после названия в остальных категориях и на кнопках.

## 2026-12-28 — Каталог по ссылкам, теги категорий, кэш SHA-256 и настраиваемые тексты
- **Каталог и метаданные игр (`games/catalog.json`, `bot_app.mjs`):**
  - Категории переведены на теги (`categories: [...]`) — одна игра может входить сразу в «Классику» и в свой цикл при общем сохранении прогресса.
  - Добавлена поддержка игр по внешним ссылкам (`url` + опциональные `entry` для выбора файла внутри архива-сборника и `sha256` для проверки целостности) наряду с локальными файлами `file`.
  - Добавлены метаданные совместимости и отображения для чат-бота и будущего Mini App (`chat`, `theme`, `monospace`, `features`).
  - На главную страницу добавлены ссылки на внешние каталоги (Рилархив и каталог urq.plut.info) с отключённым предпросмотром ссылок в Telegram.
  - Каталог пополнен классикой и циклами («Хомяк Семён», «Лифт», «Древний кинжал», «Рыцарский турнир», *Mega Quest*, *Q-Quest*, «Пирамида», «Винни-Пух и другие звери», «Сюрреализм», «Тень над Риверкроссом», *The Secret Of Monkey Ship*, «В тени Сумрачного леса», «ВЖЖ!-8», а также «Дверь в лето» с флагом `chat: false` под Mini App).
- **Content-addressed кэш каталога (`bot_uploads.mjs`, `bot_import.mjs`):**
  - Введён изолированный кэш `data/catalog_cache/<sha256>.<ext>` с собственным индексом `index.sqlite` (отдельно от `sessions.sqlite` и `data/uploads/`) и обязательной проверкой SHA-256 при чтении.
  - В `convertArchiveToQuestBytes()` добавлен выбор конкретного `entry` внутри сборников `.rar` / `.zip` / `.7z` с умной упаковкой только ресурсов выбранной игры.
- **Настройки интерфейса, категория «Пройденное» и тексты (`config.json`, `bot_app.mjs`, `bot_import.mjs`):**
  - Эмодзи отключены по умолчанию (`ui.useEmoji: false`), а на главной добавлена кнопка **«Настройки»** (`/settings`) с персональными переключателями в SQLite (`user_settings`): эмодзи, режим названия игры (`При старте` / `Всегда` / `Выкл`), обновление экрана при очистке, паузы по таймеру и картинки.
  - Добавлена динамическая категория **«Пройденное»** со всеми запускавшимися играми (с пометкой завершённых); верхняя кнопка **«Продолжить»** автоматически снимается после достижения концовки (`quit` или тупикового `end` без доступных действий).
  - Убрана лишняя нумерация из кнопок и названий игр в циклах; ссылки на внешние архивы вынесены в самый конец стартового экрана без превью-карточки.
  - Для `Сюрреализм` выбрана расширенная версия (`unreal2.qst`), для `Тень над Риверкроссом` — версия 2014 года под FireURQ (`Riverkross_2014.zip`), добавлена поддержка масок `*` в `entry` и чтение CP866-имён файлов через Buffer-пути при распаковке старых архивов.
  - Все основные тексты, кнопки и сообщения об ошибках вынесены в секцию `texts` файла `config.json`; расширен `smokeTestAllGames()` с прогревом кэша и проверкой SHA-256.

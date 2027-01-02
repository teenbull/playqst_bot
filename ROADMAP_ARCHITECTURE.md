# Архитектурный роадмап: FireURQ-SDL (WASM) ↔ playqst_bot (Чат-бот + Mini App)

> **Статус на 2027-01-02:**
> - **Ядро `Z:\fireurq-sdl\`:** `v0.2.125` (Этапы A, D, E2.2 ABI, экспорт 3-slice `<buttonframe>`, нативный `.zip`, `auto_w` и явный `entry` / `listQszEntries` завершены: `f2_host_common`, `urq_img_probe_mem()`, 93 `style_*` из `f2_config`, `F2SkinButtonFrame` в `scene.buttonframe`, чистые раскладки кнопок `column`/`tiles`/`grid3`/`list`, `f2_font_spec`, `F2HL v7`, `F2DecorManager` без виджетов в WASM, 2 профиля `tgcloud`/`wasm`, `tick`, `pointerEvent`/`f2w_pointer_event`, `setViewport`/`:on_resize`, `safe_top/bottom/left/right`).
> - **Бот и Mini App `Z:\vps\playqst_bot\`:** Этапы B, C и E (E1 + E2.1 + E2.2 + `<buttonframe>` + архивный выбор `.qst` + мобильный UX) полностью завершены (**64/64** unit-теста, 37/37 игр в `smokeTestAllGames()`, потоковый `/api/asset/` с `Range 206` и `.mid -> .mp3` fallback, `AssetResolver`, ленивые `audio.mjs`, `fx.mjs` и `decor.mjs` с keyed DOM, 3-slice `<buttonframe>`, GPU `translate3d`, `rAF → sess.tick(dt)`, `draggable`/`dropzone`/`onhover` через `f2w_pointer_event`, режимами «Размер экрана» `fit`/`fit-w`/`fit-h`/`canvas`/`adaptive`/`off` с вычетом safe-area и клампом `textpane`, тематически независимыми раскладками кнопок `column`/`tiles`/`grid3`/`list`, `Цифры 1–9`, `Фокус 1-й кнопки`, `GAME_SETTING_RULES` + `joinLines`, ручными слотами 1–7, веб-авторизацией через Telegram, WCAG-защитой контраста, `FontFace` и дельтой `screen.style`).
> - **Главный принцип:** **0% дублирования логики (SSOT)** между десктопом (`fireurq-sdl.exe`), консолью (`fireurq_cli.exe`), чат-ботом (`fireurq_core_tgcloud.js`) и Mini App (`fireurq_core_wasm.wasm`). Все правила языка URQL, стилей `style_*`, `skin.xml` и декораторов живут ровно в одном месте — на чистом C11 в `Z:\fireurq-sdl\`, а браузерный JS отвечает только за DOM/CSS/Audio/Canvas-отображение.

---

## 1. Роль готовых слоёв и модулей `fireurq-sdl` (повторное использование без велосипедов)

Платформенный код (`<SDL3/SDL.h>`, `<windows.h>`, FreeType) в `fireurq-sdl` уже строго изолирован в Слое 1 (`d2d_*_sdl3.c`, `d2d_font_ft.c`, `d2d_a11y.c`). Проверка графа зависимостей по `Makefile` подтверждает:

| Слой / Модуль в `Z:\fireurq-sdl\` | Текущий статус в WASM | Реальные зависимости (проверено по `Makefile`) | Роль в общей архитектуре | Что дорабатываем (без дублей) |
| :--- | :---: | :--- | :--- | :--- |
| **Слой 0:** `urq_str`, `urq_fs`, `urq_md5`, `urq_filer`, `urq_zip`, `urq_map`, `urq_xml` | В WASM (все) | Только libc (`-DF2_NO_DISK_IO` в WASM) | UTF-8, автодетект кодировок, `.qsz`/`.zip`, `urq_img_probe_mem()`, `UrqIndexMap`, `FURQSF`, XML DOM | Готово (`v0.2.116–v0.2.125`) |
| **Слой 2:** `urq_loader`, `urq_expr`, `urq_context`, `urq_vm` | В WASM | Слой 0 + `-lm` | Единый парсер, 26 `vm_ops`, 38 `sys_funcs`, `urq_loader_list_qsz_mem()`, явный `entry`, `touch_gen` / `var_del_gen` | Готово — 100% SSOT (`v0.2.125`) |
| **Слой 4:** `f2_links`, `f2_markup`, `f2_storage` | В WASM | Слой 0 + Слой 2 | `[[ссылки]]`, 19 токенов `textmarkup = 1`, `.gss`, `fileout` | Готово: полный `F2MarkupStyle` в `F2HeadlessSegment` (`v0.2.117`) |
| **Слой 4:** `f2_font_spec.c` | В WASM | Только `urq_str.h` | Единый парсер `"font.ttf[size, g=..., w=..., bold, italic, underline]"` | Готово (`v0.2.117`) |
| **Слой 4:** `f2_config.c` (`k_style_fields[93]`, `f2_style_resolve_masked()`, `f2_theme_parse_sections()`, `f2_skin_parse_xml_mem()`) | В WASM | Только `f2_storage`, `urq_xml`, `urql_core` (**0 зависимостей от SDL3 и Layer 3!**) | Единый реестр **93** `style_*`, XML-темы, GPU-независимый разбор `skin.xml` (+ `F2SkinButtonFrame`) и `O(0)` кэш `active_style_mask[2]` | Готово (`v0.2.117–v0.2.123`) |
| **Слой 4:** `f2_host_common.c` | В WASM | Слой 0 + Слой 2 + `f2_storage` | Общая хост-логика для `f2_vm_bridge.c`, `fireurq_cli.c` и `f2_headless.c` (`k_dos_colors`, `ARGB`, парсеры `IMAGE`/`FADEMUSIC`/`VOICE`, **47** `host_vars`) | Готово — дубли удалены (`v0.2.116`) |
| **Слой 4:** `f2_skin.c` | Десктоп (GPU-биндинг) + мета в `f2_config.c` | `f2_config`, `f2_font_spec`, `urq_xml`, опционально `D2DCore` | Загрузка `skin.xml`: `<screen>`, `<main>`, `<textpane>`, `<buttonframe>`, `<resources>`, `<decorations>` | Готово: единый `f2_skin_parse_xml_mem()` (`v0.2.118–v0.2.123`) |
| **Слой 4:** `f2_decor.c`, `f2_decor_ops.c`, `f2_decor_io.c`, `f2_decor_drag.c`, `f2_decor_script.c` | В WASM (`wasm`-профиль) | Десктопный рендер вынесен в `f2_decor_render.c`; виджеты под `#ifndef F2_HL_NO_WIDGETS` | 9 типов декораторов, 7 `DECOR*`, **62** свойства `decor_*_*`, 15 `DECORSCR`, `parent`, `anchor`, `clip`, Drag-and-Drop, `F2Decor v9` | Готово (`v0.2.119–v0.2.124`, 2 профиля `tgcloud`/`wasm`) |
| **Слой 3:** `d2d_doc`, `d2d_buttons`, `d2d_menu`, `d2d_textpane`, `d2d_textedit` | Только десктоп | Слой 1 (`D2DCore`) | Пиксельная вёрстка и виджеты SDL3 | В WASM **не тащим** — в браузере вёрстку и ввод нативно делает DOM/CSS (для `TEXT`-декораторов в headless используем уже готовые `f2_markup` + `f2_links` → `segments[]`) |

> **Инвариант сборки `fireurq-sdl`:** любое добавление/разделение `.c`-файлов синхронно отражается в `Makefile`, `CMakeLists.txt` и `tools/build_wasm.py` и проверяется `make check` (28/28) + `make check-docs` (326/326 + проверка списков сборки) + `make check-deps` + Linux ASan/LSan/UBSan CI.

---

## 2. Единая таблица всех данных URQ (ничего не теряется)

Все 326 символов языка из `check_docs_coverage.py` (26 `vm_ops`, 10 `extra_ops`, 38 `sys_funcs`, 15 `ds_cmds`, 7 `decor_ops`, 9 `decor_types`, 62 `decor_props`, 47 `host_vars`, 93 `style_vars`, 19 `markup_toks`) разложены по единому сквозному контракту:

| № | Категория данных URQ | Переменные / операторы / теги | Единый источник истины (C11) | Текущий статус в `f2_headless` | Контракт WASM → JSON (`screen`) | Поведение в Mini App (`webapp/`) | Поведение в Чат-боте |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **Поток текста и ссылок** | `p`, `pln`, `[[текст\|цель]]`, `!нефинал`, `%меню`, `cls`/`clst`, `clsl`, `style_keeplinks` | `urq_vm`, `f2_links`, `f2_host_common` | **Готово** (`segments[]`) | `segments[]`: `{ text, is_link, is_menu, action_id, link_index }` | Линейный цикл `renderSegmentsInto()` | `bot_render.mjs` → Telegram HTML |
| 2 | **Потоковые стили текста (и при `textmarkup=0`)** | `textcolor`, `style_colors_textcolor`, `style_dos_textcolor` (`0..15`), `textalign` (`1..4`), `textfont` (`F2FontSpec`), `textoutlinewidth/color`, `textshadowx/y/color/blur`, `linkcolor`, `linkhcolor` | `f2_config.c` (`F2ResolvedStyle`), `f2_font_spec.c`, `f2_host_common.c` | **Готово (`v0.2.117`)** | Опциональные поля на `segment` (пишутся в JSON **только при отличии от дефолта темы**): `color`, `align`, `font`, `outline`, `shadow`, `link_color`, `link_hcolor` | Inline CSS на `<span>`/`.u-line` (`color`, `text-align`, `font`, `text-shadow`, `-webkit-text-stroke`) | Игнорирует цвета/шрифты (ограничение TG HTML) |
| 3 | **Инлайн-разметка (`textmarkup = 1`, 19 токенов)** | `b`, `i`, `u`, `s`, `code`, `sup`, `sub`, `l`/`c`/`r`, `url=...`, **`#RRGGBB` / `accent` / `muted` / `error`**, **`bg=#...`**, **`size` (`22`, `+4`, `-2`)**, **`f=шрифт`** | `f2_markup.c` (`F2MarkupStyle`) | **Готово (`v0.2.117`, `F2HL v6`)** | `F2HeadlessSegment`: `fmt`, `align`, `url`, `color`/`color_token`, `bg`, `size`/`size_rel`, `font` (только ненулевые) | Классы `.u-tok-accent/.u-tok-muted/.u-tok-error` + inline `color`, `background`, `font-size`, `font-family` | `b/i/u/s/code/a`; цвета и размеры пропускаются |
| 4 | **Инлайн-картинки** | `image <файл\|svg:...>, x, y, w, h` + `textalign` + альфа `textcolor` | `f2_host_common.c` → `f2_headless.c` | **Готово (`v0.2.115–v0.2.117`)** | Сегмент `segments[]`: `{ image, img_rect?, align?, alpha? }` + legacy `images[]` | `<img>` строго в точке вызова через `AssetResolver`; `img_rect` через обрезку; `svg:` строго в `<img src="blob:">` (XSS-safe) | `sendPhoto` по `screen.images[]` |
| 5 | **Кнопки, ввод, ожидание, `%`-меню** | `btn` (`!`, `%`, фантом), `clsb`, `btnalign`, `btntxtalign`, `numbuttons`, `hide_local_echo`, `hide_btn_echo`, `hide_link_echo`, `input`, `input_default`/`input_text`/`input_hint`, `anykey`, `pause`, `bmenualign`, `lmenualign`, `menu_textfont`, `bar_color`, `bar_hide` | `urq_vm`, `f2_host_common.c` | **Готово (`v0.2.117–v0.2.123`)** | Компактный объект `ui` (только отличающиеся от дефолта ключи): `btn_align`, `btn_txt_align`, `num_buttons`, `hide_*_echo`, `inv_name`, `bmenu_align`, `lmenu_align`, `menu_font`, `bar_color`, `bar_hide` | Управляет выравниванием, нумерацией, эхом `→`, названием инвентаря, панелью и шрифтом `%`-меню | Использует `inv_name` и `hide_*_echo` |
| 6 | **Инвентарь** | `inv+`, `inv-`, `invkill`, `idisp_*`, `use_*`, `use_*_hide`, `inventory_enabled`, `invname` | `urq_context`, `f2_host_common.c` | **Готово (`v0.2.117`)** | `inventory()` + `ui.inv_name` | Кнопка инвентаря и заголовок листа с `inv_name` | Кнопка с `inv_name` |
| 7 | **Аудио** | `music` (`fade_ms`, `stop`, `music_looped`, `music_volume`, `is_music`), `fademusic`, `play` (`loop`, `stop`, `volume`), `voice` (`stop`, `voice_volume`, авто-стоп на финале) | `urq_vm` → `f2_host_common.c` → `f2_headless.c` | **Готово (`v0.2.115`, `F2HL v5`)** | Одноразовая очередь хода `audio[]` + персистентные `cur_music`, `cur_music_looped` | Ленивый `webapp/audio.mjs` поверх `AssetResolver` + HTTP `Range 206` и `.mid -> .mp3` (Этап B) | Игнорируется |
| 8 | **Единая система стилей (93 поля `style_*`)** | Все **93** поля `k_style_fields[]`: `<colors>`, `<input>`, `<buttons>`, `<dos>`, `<menu>`, `<scrollbar>`, `<toast>`, `<indicator>`, `style_btnlayout`, `style_doslinks`, `style_linespacing`, `style_paraspacing`, `style_focus_ring`, `style_keeplinks`, `perkill style_*` | `f2_config.c` (`k_style_fields[]`, `f2_style_resolve_masked()`) | **Готово (`v0.2.117–v0.2.122`)** | Дельта `style: { ... }` — **только поля с `src >= F2_SSRC_SKIN`** (по `active_style_mask[2]`). Для обычных квестов ключа `style` нет (`0 байт`) | Таблица `STYLE_VAR_CSS_MAP` → CSS custom properties с защитой контраста и сбросом при `perkill style_*` (Этап C) | Читает только `style_keeplinks` |
| 9 | **Скин `skin.xml`, `<buttonframe>` и `textpane_*`** | `skin.xml` (`<screen w/h>`, `<main bgcolor>`, `<textpane>`, `<buttonframe>`, `<resources>`, `<decorations><image/>`); URQL: `textpane_*`, `screen_width`, `screen_height`, `safe_*`, `:on_resize` | `f2_config.c` (`f2_skin_parse_xml_mem`) + `f2_host_common.c` | **Готово (`v0.2.118–v0.2.123`)** | Блок `scene: { w, h, has_skin, decors[], textpane, buttonframe }` (только при наличии скина/изменений) | Фиксированный холст `fit`/`fit-w`/`fit-h`/`canvas` с вычетом safe-area, 3-slice `<buttonframe>`, `setViewport`/`:on_resize` | Игнорируется |
| 10 | **Декораторы (9 типов, 7 `DECOR*`, 62 `decor_*_*`, 15 `DECORSCR`)** | `TEXT`, `RECT` (+ градиент), `IMAGE`, `ANIMATION`, `GIF`, `CLICKAREA`, `IMGBUTTON`, `TEXTBUTTON`, `SVG`; `parent`, `anchor`, `clip`, `DECORSCR`, `draggable`/`dropzone`/`dragtilt`/`ondrag`/`ondrop`/`onhover`, `alt` | `f2_decor.c`, `f2_decor_ops.c`, `f2_decor_io.c`, `f2_decor_drag.c`, `f2_decor_script.c` | **Готово (`v0.2.119–v0.2.124`, профиль `wasm`)** | Только в профиле `wasm`: Z-отсортированный `decors[]` (`x,y,z,w,h,angle,sx,sy,flip,alpha,clip,color,color2,grad,tex,rect,text_segs,auto_w,action_id,draggable,dragging,has_hover,alt`) + `decor_anim` + `F2Decor v9` в `F2HL v7` | Ленивый `webapp/decor.mjs`: keyed DOM, GPU `translate3d`, `rAF → sess.tick(dt)`, `pointerEvent` (Этап E) | Профиль `tgcloud` собирается с `-DF2_HL_NO_DECORS` (`0` оверхеда) |
| 11 | **Хранилище, сейвы, трекинг** | `gametitle`, `savenamebase`, `gss_*`/`gsskill`, `save`/`load` `0..99`, `newfile`/`fp`/`fpln`, `current_loc`, `visited_locs`, `errors`, `last_error` | `urq_context`, `f2_storage`, `f2_headless` | **Готово** | `title`, `current_loc`, `visited_locs`, `errors`, `gss_dirty`, `FURQSF + F2HL v7` | Общие сейвы + ручные слоты 1–7 (`sessions.sqlite`), Undo (40 ходов), `bot_audit.mjs` | Общие сейвы `sessions.sqlite`, `bot_audit.mjs` |
| 12 | **Метаданные каталога и настройки плеера** | `theme`, `monospace`, `overflow`, `autofit`, `clipLong`, `cols`, `joinLines`, `fontScale`, `decorMode`, `btnLayout`, `btnAlign`, `btnTxtAlign`, `hotkeys`, `bar_color`, `bar_hide`, `noecho`, `indent`, `hooks` | `playqst_bot` (`webapp/logic.mjs` + `bot_catalog.mjs`) | **Готово (Этап C1)** | Контракт `/api/catalog` | Единый реестр `GAME_SETTING_RULES` (`default < theme < game < loc < user_pref`) + контрактный тест | Использует `chat`, `hooks`, `categories`, `cycle` |

---

## 3. Отображение декораторов и сцен («Размер экрана»: `fit` / `canvas` / `adaptive` / `off`)

Без выдуманных эвристик перекомпоновки авторской сцены — честная модель `fireurq-sdl` с отдельным пропорциональным масштабированием:

| Режим («Размер экрана») | Когда применяется | Как отображается в браузере / на телефоне |
| :--- | :--- | :--- |
| **`fit` (Вписать)** | Дефолт для квестов со `skin.xml` (например `witch.qst` `1000×700`) | Фиксированный логический холст `W×H` пропорционально вписывается по минимальной доступной стороне экрана (`Math.min(availW/W, availH/H)`, `0.2×..3×`), `textpane` зажат внутри `W×H`, клики и drag пересчитываются в мировые координаты |
| **`canvas` (`W×H`, 1:1)** | Оригинальный размер из `skin.xml` (переключается в меню `≡` или кнопкой `⤢`) | Честный рендер сцены `1:1` по пикселям со скроллом и 2-пальцевым pinch-zoom |
| **`adaptive` (Адаптивный)** | Дефолт для кроссплатформенных квестов без фиксированного `skin.xml` (`screen_width`/`screen_height`, `safe_*`, `decor_*_anchor`, `:on_resize`) | Плеер передаёт реальные CSS-размеры рабочей области и `safe_*` отступы через `sess.setViewport(w, h, true)` (игнорируя схлопывание высоты от экранной клавиатуры `kb-open`) |
| **`off` (Без скина)** | Принудительно в `catalog.json` или в меню `≡` (пункт виден лениво, только если в квесте есть скин или декораторы) | Скин и декораторы скрыты, рендерится чистый текст и кнопки |

**Ограничения мобильного ввода и безопасности (обязательны к соблюдению):**
- **XSS-изоляция SVG:** любые `image "svg:..."` и `DECORADD ... SVG` рендерятся строго через `<img src="blob:...">` (`image/svg+xml`), **никогда** через `innerHTML`.
- **Ассеты на сервере (`GET /playqst/api/asset/:id/<rel>`):** строгий allowlist расширений (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.mp3`, `.ogg`, `.wav`, `.xml`, `.ttf`, `.otf`, `.woff2`), защита от `..` / симлинков вне папки игры, `ETag` и HTTP `Range` `206` для аудио.
- **Кастомные шрифты (`textfont` / `skin.xml`):** загрузка через `FontFace` API по требованию и симметричное удаление из `document.fonts` при смене игры.
- **Тач-ввод:** `touch-action: none` вешается строго на `draggable`-декораторы (не на всю сцену, чтобы не сломать скролл текста пальцем); на тачскрине `onhover` не эмулируется, а тап-зонам даётся комфортный отклик `:active`.

---

## 4. Инварианты производительности и памяти

1. **Парсинг `.qst`:** 0% изменений в `urq_loader.c`, `urq_expr.c`, `urq_vm.c`.
2. **Горячий цикл ВМ для обычных квестов:** `active_style_mask[2] == 0` и `decor.count == 0` отсекаются за `O(1)` (`0` аллокаций); `F2HeadlessSegment` использует `UrqStr` для редких строк (`font`, `url`, `image` — `NULL` при пустом значении, без фиксированных буферов `char[64]` на каждый сегмент при `INITIAL_MEMORY=2MB`).
3. **Компактный JSON (дельта-сериализация):** ключи `style`, `ui`, `scene`, `decors` и стилевые поля сегментов не пишутся в JSON, если они пустые или равны дефолту.
4. **Ленивая загрузка и 0% CPU в простое:** `webapp/fx.mjs`, `webapp/audio.mjs`, `webapp/decor.mjs` загружаются через динамический `import()` только при реальном появлении эффекта / аудио / декоратора; цикл `requestAnimationFrame` → `sess.tick(dt)` крутится строго при `screen.decor_anim === true`.
5. **Два профиля WASM:** `fireurq_core_tgcloud.js` (чат-бот) собирается с `-DF2_HL_NO_DECORS` (без роста веса); `fireurq_core_wasm.wasm` (Mini App) включает полный headless `F2DecorManager` (~+25–35 КБ gzip, кэшируется браузером по `ETag`).

---

## 5. Пошаговый план внедрения (Этапы A–E)

### Этап A — Ликвидация дублей и полный поток стилей в `Z:\fireurq-sdl\` (`v0.2.116–v0.2.118`)
- [x] **A1 — Единый `f2_host_common.h/.c` + Слой 0 `urq_img_probe_mem()` (`v0.2.116`):**
  - Вынесены `f2_host_dos_color()`, `f2_host_parse_argb()`, общие парсеры `IMAGE`/`FADEMUSIC`/`VOICE` и чтение контекстных флагов; добавлен `urq_img_probe_mem()` (PNG/JPEG/GIF/WebP/BMP) в Слой 0.
- [x] **A2 — Единая система стилей `f2_config.c` + полный `F2MarkupStyle` + `f2_font_spec.c` в `F2HeadlessSession` (`v0.2.117`, `F2HL v6`):**
  - Подключены `urq_xml.c`, `f2_config.c` (93 `style_*` + `active_style_mask[2]`) и `f2_font_spec.c`; перенесены все 19 токенов `F2MarkupStyle`, потоковые стили, дельта `style` и блок `ui`.
- [x] **A3 — Единый парсер `skin.xml` (`v0.2.118`, `f2_skin_parse_xml_mem`):**
  - Выделен GPU-независимый разбор `skin.xml` с `urq_img_probe_mem()`; `F2HeadlessSession` экспортирует блок `scene`.
- *Критерий готовности Этапа A:* `27+/27+` тестов, `check-docs` 100%, `check-deps` 4 DLL, `test-cli-e2e` 6/6, зелёный Linux ASan/UBSan + WASM smoke-тест, 0 дублей между `f2_vm_bridge.c` и `f2_headless.c`.

### Этап B — `AssetResolver`, HTTP `Range` и звук в `Z:\vps\playqst_bot\`
- [x] **B1 — Сервер (`server.mjs`, `bot_miniapp.mjs`, `bot_app.mjs`, `tests/bot.test.mjs`):**
  - Добавлен `GET/HEAD /playqst/api/asset/:id/<rel_path>` с allowlist `ASSET_MIME`, регистронезависимым поиском без симлинков, `ETag`/`304` и потоковым HTTP `Range` `206`/`416`.
- [x] **B2 — Клиентский `webapp/assets.mjs`:**
  - Единый резолвер ресурсов (XSS-safe `svg:` → память `.qsz` → `/api/asset/:id/...` или `../games/<dir>/...` в XAMPP) с кэшем `Blob URL` на время игровой сессии и симметричным `revokeAll()`.
  - Рендер картинок в `webapp/app.mjs` переведён на `AssetResolver` с поддержкой обрезки `img_rect`.
- [x] **B3 — Ленивый `webapp/audio.mjs`:**
  - Динамический `import("./audio.mjs")` строго при первом `screen.audio` / `screen.cur_music`; воспроизведение `music`/`music_stop`/`fademusic`/`play`/`play_stop`/`voice`/`voice_stop`, разблокировка по первому жесту, автопоказ `🔊/🔇` при наличии звука, пауза в библиотеке/фоне и синхронизация `cur_music` на `F5`/Undo.

### Этап C — Применение всех стилей/данных URQL и единый реестр настроек в Mini App
- [x] **C1 — Единый реестр `GAME_SETTING_RULES` (`webapp/logic.mjs`, `bot_catalog.mjs`, `bot_miniapp.mjs`, `tests/bot.test.mjs`):**
  - Сведены `theme`, `monospace`, `overflow`, `autofit`, `clipLong`, `cols`, `fontScale`, `decorMode`, `noecho`, `indent` («Красная строка») в единую декларативную таблицу и `resolveEffectiveGameSettings()` с контрактным тестом.
- [x] **C2 — Полный рендер данных Этапа A (`webapp/app.mjs`, `webapp/overlays.mjs`, `webapp/storage.mjs`, `webapp/style.css`, `webapp/index.html`):**
  - Поддержаны все поля `segments[]` (`color`/`color_token`, `bg`, `size`/`size_rel`, `font` через `FontFace` с очисткой при смене игры, `outline`, `shadow`, `align`/`alpha` картинок), блок `ui` (`hide_*_echo`, `btn_align`, `btn_txt_align`, `num_buttons`, `inv_name`, `b/lmenu_align`) и дельта `style` (`mapUrqlStyleToCss` → CSS-переменные со сбросом на `perkill style_*`, в библиотеке и при смене игры).
  - Добавлен тоггл **«Красная строка»** (`indent`), опциональные `cols` и центрирование колонки `urq_dos`.

### Этап D — Декораторы C11 в WASM (`Z:\fireurq-sdl\`, `v0.2.119`, ГОТОВО)
- [x] **D1–D2 (`71f558d`, `22864cc`):** выделен `src/f2_decor_render.c`, виджетные поля изолированы под `#ifndef F2_HL_NO_WIDGETS` (100% сохранность `F2Decor v9`), промер размеров через `urq_img_probe_mem()`, добавлен `test_f2_decor_hl` (28/28).
- [x] **D3 (`bbc3d35`, `v0.2.119`):** два профиля в `tools/build_wasm.py` (`tgcloud`/`wasm2js` с `-DF2_HL_NO_DECORS`, `wasm` с полным `F2DecorManager`), `host.on_find_action`, `F2Decor v9` внутри `F2HL v7`, `sess.tick(dtMs)`, `sess.setViewport(w, h, triggerOnResize)` и сквозные тесты `test_f2_headless.c` + `tools/test_wasm_smoke.mjs`.

### Этап E — Ленивый `webapp/decor.mjs` (`Z:\vps\playqst_bot\`)
- [x] **E1 — Базовый рендер сцены и декораторов (`adaptive` + `canvas`):**
  - Адаптивный экран (`screen_width`/`screen_height` + `safe_*` с фильтром клавиатуры `kb-open` и престартовым `setViewport`) и честный фиксированный холст `W×H` (`skin.xml` / `800×600`, `fit ↔ 1:1` со скроллом и pinch-zoom).
  - Рендер `IMAGE`/`GIF`/`SVG` (XSS-safe `Blob URL`), `RECT` (+ градиент), `TEXT` (`text_segs[]`), `CLICKAREA`/`IMGBUTTON`/`TEXTBUTTON`, `parent`/`clip`.
- [x] **E2.1 — Keyed DOM и анимации:**
  - Keyed DOM-реконсиляция по `d.name` (без пересборки `innerHTML` и сброса GIF) + ленивый `rAF → sess.tick(dt)` строго при `decor_anim === true` с симметричной паузой.
- [x] **E2.2 — Drag-and-Drop и hover через C11 WASM ABI:**
  - Ленивый `rAF` → `sess.tick(dt)` строго при `decor_anim === true`, `draggable`/`dropzone` (`touch-action: none` строго на перетаскиваемом элементе), переключатель режима (`Авто / Адаптивный / Холст / Выкл`) в меню `≡`.

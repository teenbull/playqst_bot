# Архитектурный роадмап: FireURQ-SDL (WASM) ↔ playqst_bot (Чат-бот + Mini App)

> **Статус на 2026-12-31:**
> - **Ядро `Z:\fireurq-sdl\`:** `v0.2.115` (`d9030f8`, 27/27 автотестов, 16/16 `f2_qst_runner`, 322/322 `check-docs`, 6/6 CLI E2E, чистые 4 DLL Win7 SP1). В `F2HeadlessSession` / `F2HL v5` уже внедрены последовательный инлайн-вывод `image` в `segments[]` и упорядоченная очередь `audio[]` (`play`, `music`, `fademusic`, `voice`, `is_music`).
> - **Бот и Mini App `Z:\vps\playqst_bot\`:** `58792a1` (38/38 unit-тестов, 37/37 игр в `smokeTestAllGames()`, годы проставлены для 36/37 игр; `webapp/app.mjs` уже поддерживает инлайн-сегменты `sg.image` и ленивый Canvas/WAAPI `webapp/fx.mjs`).
> - **Главный принцип:** **0% дублирования логики (SSOT)** между десктопом (`fireurq-sdl.exe`), консолью (`fireurq_cli.exe`), чат-ботом (`fireurq_core_tgcloud.js`) и Mini App (`fireurq_core_wasm.wasm`). Все правила языка URQL, стилей `style_*`, `skin.xml` и декораторов живут ровно в одном месте — на чистом C11 в `Z:\fireurq-sdl\`, а браузерный JS отвечает только за DOM/CSS/Audio/Canvas-отображение.

---

## 1. Роль готовых слоёв и модулей `fireurq-sdl` (повторное использование без велосипедов)

Платформенный код (`<SDL3/SDL.h>`, `<windows.h>`, FreeType) в `fireurq-sdl` уже строго изолирован в Слое 1 (`d2d_*_sdl3.c`, `d2d_font_ft.c`, `d2d_a11y.c`). Проверка графа зависимостей по `Makefile` подтверждает:

| Слой / Модуль в `Z:\fireurq-sdl\` | Текущий статус в WASM | Реальные зависимости (проверено по `Makefile`) | Роль в общей архитектуре | Что дорабатываем (без дублей) |
| :--- | :---: | :--- | :--- | :--- |
| **Слой 0:** `urq_str`, `urq_fs`, `urq_md5`, `urq_filer`, `urq_zip`, `urq_map`, `urq_xml` | Все кроме `urq_xml` | Только libc (`-DF2_NO_DISK_IO` в WASM) | UTF-8, автодетект кодировок, `.qsz`, `UrqIndexMap`, `FURQSF`, XML DOM | Подключить `urq_xml.c` в `tools/build_wasm.py`; добавить `urq_img_probe_mem()` (~60 строк в Слое 0 — чтение `W×H` из заголовков PNG/JPG/GIF/WebP/BMP в памяти без декодирования пикселей) |
| **Слой 2:** `urq_loader`, `urq_expr`, `urq_context`, `urq_vm` | В WASM | Слой 0 + `-lm` | Единый парсер, 26 `vm_ops`, 38 `sys_funcs`, `touch_gen` / `var_del_gen` | Не трогаем — 100% SSOT |
| **Слой 4:** `f2_links`, `f2_markup`, `f2_storage` | В WASM | Слой 0 + Слой 2 | `[[ссылки]]`, 19 токенов `textmarkup = 1`, `.gss`, `fileout` | Довести в `f2_headless.c` перенос всех уже разобранных полей `F2MarkupStyle` (сейчас цвет, `bg`, размер и `f=` отбрасываются) |
| **Слой 4:** `f2_font_spec.c` | Не в WASM | Только `urq_str.h` | Единый парсер `"font.ttf[size, g=..., w=..., bold, italic, underline]"` | Подключить напрямую в `build_wasm.py` |
| **Слой 4:** `f2_config.c` (`k_style_fields[93]`, `f2_style_resolve_masked()`, `f2_theme_parse_sections()`) | Не в WASM | Только `f2_storage`, `urq_xml`, `urql_core` (**0 зависимостей от SDL3 и Layer 3!**) | Единый реестр всех **93** переменных `style_*` + классических алиасов + XML-секций + иерархия `DEFAULT < THEME < USER < SKIN < URQL < A11Y` + `O(0)` кэш `active_style_mask[2]` | Подключить напрямую в `build_wasm.py` и `F2HeadlessSession` — `f2_headless.c` использует тот же `f2_style_resolve_masked()`, что и десктоп |
| **Слой 4:** `f2_host_common.c` | В WASM | Слой 0 + Слой 2 + `f2_storage` | Общая хост-логика для `f2_vm_bridge.c`, `fireurq_cli.c` и `f2_headless.c` | Вынести сюда из `f2_vm_bridge.c` и `f2_headless.c` все общие парсеры и состояние: `k_dos_colors[16]`, `f2_host_parse_argb()`, парсеры `IMAGE`/`FADEMUSIC`/`VOICE`, `F2HostViewState` (`textpane_*`, `textoutline*`, `textshadow*`, `b/lmenualign`, `cur_music`, `active_style_mask`) и общую таблицу из **43** `host_vars` — **удалить копии из обоих файлов** |
| **Слой 4:** `f2_skin.c` | Не в WASM | `f2_config`, `f2_font_spec`, `urq_xml`, опционально `D2DCore` | Загрузка `skin.xml`: `<screen>`, `<main>`, `<textpane>`, `<resources>`, `<decorations>`, все секции стилей | Разделить загрузку XML-метаданных `f2_skin_load_xml_mem()` (работает при `core == NULL`, сохраняя имена файлов текстур/шрифтов и `W×H` через `urq_img_probe_mem()`) и биндинг GPU-текстур (`if (core)`). Один парсер `skin.xml` для десктопа и WASM |
| **Слой 4:** `f2_decor.c`, `f2_decor_ops.c`, `f2_decor_io.c`, `f2_decor_drag.c`, `f2_decor_script.c` | Не в WASM | Сейчас `DECOR_OBJS` тянет `d2d_doc.o`, `d2d_buttons.o`, `d2d_menu.o` и `d2d_gfx_*` | Вся подсистема декораторов: 9 типов, 7 операторов `DECOR*`, **62** свойства `decor_*_*`, 15 команд `DECORSCR`, `parent`, `anchor`, `clip`, блендеры, Drag-and-Drop, `F2Decor v9` | 1) Вынести функции отрисовки (`d2d_gfx_*`, `d2d_target_*`) из `f2_decor.c` в `src/f2_decor_render.c` (только десктоп).<br>2) Изолировать виджетные поля `D2DDoc`/`D2DButton`/`D2DRenderTarget` под `#ifndef F2_HL_NO_WIDGETS` (бинарный формат `F2Decor v9` их не сериализует — сохраняется 100% побитовая совместимость!).<br>3) В WASM (`wasm`-профиль) компилируются те же 5 файлов C11 без `d2d_doc.c`/`d2d_buttons.c`/`d2d_menu.c` и без переписывания логики на JS |
| **Слой 3:** `d2d_doc`, `d2d_buttons`, `d2d_menu`, `d2d_textpane`, `d2d_textedit` | Только десктоп | Слой 1 (`D2DCore`) | Пиксельная вёрстка и виджеты SDL3 | В WASM **не тащим** — в браузере вёрстку и ввод нативно делает DOM/CSS (для `TEXT`-декораторов в headless используем уже готовые `f2_markup` + `f2_links` → `segments[]`) |

> **Инвариант сборки `fireurq-sdl`:** любое добавление/разделение `.c`-файлов синхронно отражается в `Makefile`, `CMakeLists.txt` и `tools/build_wasm.py` и проверяется `make check` (27/27) + `make check-docs` (322/322 + проверка списков сборки) + `make check-deps` + Linux ASan/LSan/UBSan CI.

---

## 2. Единая таблица всех данных URQ (ничего не теряется)

Все 322 символа языка из `check_docs_coverage.py` (26 `vm_ops`, 10 `extra_ops`, 38 `sys_funcs`, 15 `ds_cmds`, 7 `decor_ops`, 9 `decor_types`, 62 `decor_props`, 43 `host_vars`, 93 `style_vars`, 19 `markup_toks`) разложены по единому сквозному контракту:

| № | Категория данных URQ | Переменные / операторы / теги | Единый источник истины (C11) | Текущий статус в `f2_headless` | Контракт WASM → JSON (`screen`) | Поведение в Mini App (`webapp/`) | Поведение в Чат-боте |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **Поток текста и ссылок** | `p`, `pln`, `[[текст\|цель]]`, `!нефинал`, `%меню`, `cls`/`clst`, `clsl`, `style_keeplinks` | `urq_vm`, `f2_links`, `f2_host_common` | Готово (`segments[]`) | `segments[]`: `{ text, is_link, is_menu, action_id, link_index }` | Линейный цикл `renderSegmentsInto()` | `bot_render.mjs` → Telegram HTML |
| 2 | **Потоковые стили текста (и при `textmarkup=0`)** | `textcolor`, `style_colors_textcolor`, `style_dos_textcolor` (`0..15`), `textalign` (`1..4`), `textfont` (`F2FontSpec`), `textoutlinewidth/color`, `textshadowx/y/color/blur`, `linkcolor`, `linkhcolor` | `f2_config.c` (`F2ResolvedStyle`), `f2_font_spec.c`, `f2_host_common.c` | **Теряется** (закрывается в Этапе A) | Опциональные поля на `segment` (пишутся в JSON **только при отличии от дефолта темы**): `color`, `align`, `font`, `outline`, `shadow`, `link_color`, `link_hcolor` | Inline CSS на `<span>`/`.u-line` (`color`, `text-align`, `font`, `text-shadow`, `-webkit-text-stroke`) | Игнорирует цвета/шрифты (ограничение TG HTML) |
| 3 | **Инлайн-разметка (`textmarkup = 1`, 19 токенов)** | `b`, `i`, `u`, `s`, `code`, `sup`, `sub`, `l`/`c`/`r`, `url=...`, **`#RRGGBB` / `accent` / `muted` / `error`**, **`bg=#...`**, **`size` (`22`, `+4`, `-2`)**, **`f=шрифт`** | `f2_markup.c` (`F2MarkupStyle`) | **Частично теряется:** `fmt`, `align`, `url` есть; цвет, `bg`, размер, `f=` отбрасываются (Этап A) | Дописать в `F2HeadlessSegment` + `F2HL v6`: `color_kind`, `color`, `bg`, `size_mode`, `size_val`, `font` (только ненулевые) | Классы `.u-accent/.u-muted/.u-err` + inline `color`, `background`, `font-size`, `font-family` | `b/i/u/s/code/a`; цвета и размеры пропускаются |
| 4 | **Инлайн-картинки** | `image <файл\|svg:...>, x, y, w, h` + `textalign` + альфа `textcolor` | `f2_host_common.c` → `f2_headless.c` | **Готово в `v0.2.115`** (`image`, `img_rect` в `segments[]`); в Этапе A докинуть `align`, `alpha` | Сегмент `segments[]`: `{ image, img_rect?, align?, alpha? }` + legacy `images[]` | `<img>` строго в точке вызова через `AssetResolver`; `img_rect` через обрезку; `svg:` строго в `<img src="blob:">` (XSS-safe) | `sendPhoto` по `screen.images[]` |
| 5 | **Кнопки, ввод, ожидание, `%`-меню** | `btn` (`!`, `%`, фантом), `clsb`, `btnalign`, `btntxtalign`, `numbuttons`, `hide_local_echo`, `hide_btn_echo`, `hide_link_echo`, `input`, `input_default`/`input_text`/`input_hint`, `anykey`, `pause`, `bmenualign`, `lmenualign`, `menu_textfont` | `urq_vm`, `f2_host_common.c` | База работает; флаги `btnalign`, `btntxtalign`, `numbuttons`, `hide_*_echo`, `b/lmenualign`, `menu_textfont` теряются (Этап A) | Компактный объект `ui` (только отличающиеся от дефолта ключи): `btn_align`, `btn_txt_align`, `num_buttons`, `hide_local_echo`, `hide_btn_echo`, `hide_link_echo`, `inv_name`, `bmenu_align`, `lmenu_align`, `menu_font` | Управляет выравниванием, нумерацией, эхом `→`, названием инвентаря и шрифтом `%`-меню | Использует `inv_name` и `hide_*_echo` |
| 6 | **Инвентарь** | `inv+`, `inv-`, `invkill`, `idisp_*`, `use_*`, `use_*_hide`, `inventory_enabled`, `invname` | `urq_context`, `f2_host_common.c` | Работает (кроме `invname` — Этап A) | `inventory()` + `ui.inv_name` | Кнопка `📦` и заголовок листа с `inv_name` | Кнопка с `inv_name` |
| 7 | **Аудио** | `music` (`fade_ms`, `stop`, `music_looped`, `music_volume`, `is_music`), `fademusic`, `play` (`loop`, `stop`, `volume`), `voice` (`stop`, `voice_volume`, авто-стоп на финале) | `urq_vm` → `f2_host_common.c` → `f2_headless.c` | **Готово в `v0.2.115`** (`audio[]` + `cur_music` в `F2HL v5`) | Одноразовая очередь хода `audio[]` + персистентные `cur_music`, `cur_music_looped` | Ленивый `webapp/audio.mjs` поверх `AssetResolver` + HTTP `Range`, разблокировка по тапу, привязка к `🔊/🔇` (Этап B) | Игнорируется |
| 8 | **Единая система стилей (93 поля `style_*`)** | Все **93** поля `k_style_fields[]`: `<colors>`, `<input>`, `<buttons>` (4 состояния, `radius`, `hover/press_offset_y`, тени, `hotkey_pos`), `<dos>`, `<menu>`, `<scrollbar>`, `<toast>`, `<indicator>`, `style_btnlayout`, `style_doslinks`, `style_linespacing`, `style_paraspacing`, `style_focus_ring`, `style_keeplinks`, `perkill style_*` | `f2_config.c` (`k_style_fields[]`, `f2_style_resolve_masked()`) | **Теряется** (кроме `style_keeplinks`) — закрывается в Этапе A | Дельта `style: { ... }` — **только поля с `src >= F2_SSRC_SKIN`** (по `active_style_mask[2]`). Для обычных квестов ключа `style` нет (`0 байт`) | Таблица маппинга ключей `k_style_fields` → CSS custom properties; при `perkill style_*` переменные снимаются и возвращается тема игрока (Этап C) | Читает только `style_keeplinks` |
| 9 | **Скин `skin.xml` и `textpane_*`** | `skin.xml` (`<screen w/h>`, `<main bgcolor>`, `<textpane>`, `<resources>`, `<decorations><image/>`); URQL: `textpane_left/x/top/y/width/height/hide/bgcolor/bordercolor/padx/pady/z`, `screen_width`, `screen_height`, `:on_resize` | `f2_skin.c` (XML-мета) + `f2_host_common.c` (`F2HostViewState`) | **Теряется** (Этап A + D) | Блок `scene: { w, h, has_skin, skin_decors[], textpane: { ... } }` (только если загружен `skin.xml` или менялись `textpane_*`/декораторы) | Геометрия сцены в `banner` / `split` / `canvas`; вызов `sess.setViewport(w, h)` для `:on_resize` | Игнорируется |
| 10 | **Декораторы (9 типов, 7 `DECOR*`, 62 `decor_*_*`, 15 `DECORSCR`)** | `TEXT`, `RECT` (+ градиент), `IMAGE`, `ANIMATION`, `GIF`, `CLICKAREA`, `IMGBUTTON`, `TEXTBUTTON`, `SVG`; `parent`, `anchor`, `clip`, блендеры, `DECORSCR`, `draggable`/`dropzone`/`dragtilt`/`ondrag`/`ondrop`/`onhover`, `alt`, `mousecursor` | `f2_decor.c`, `f2_decor_ops.c`, `f2_decor_io.c`, `f2_decor_drag.c`, `f2_decor_script.c` | Сейчас no-op (Этап D) | Только в профиле `wasm`: Z-отсортированный `decors[]` (готовые мировые `x,y,z,w,h,angle,sx,sy,flip,alpha,clip,color,color2,grad,tex,rect,text_segs,action_id,draggable,dropzone,alt`) + `decor_anim: bool` + `F2Decor v9` в `F2HL` | Ленивый `webapp/decor.mjs`: `rAF` → `sess.tick(dt)` строго при `decor_anim === true`; клики → `sess.action(action_id)`; 3 мобильных режима (`banner` / `split` / `canvas`) (Этап E) | Профиль `tgcloud` собирается с `-DF2_HL_NO_DECORS` (`0` оверхеда) |
| 11 | **Хранилище, сейвы, трекинг** | `gametitle`, `savenamebase`, `gss_*`/`gsskill`, `save`/`load` `0..99`, `newfile`/`fp`/`fpln`, `current_loc`, `visited_locs`, `errors`, `last_error` | `urq_context`, `f2_storage`, `f2_headless` | Готово | `title`, `current_loc`, `visited_locs`, `errors`, `gss_dirty`, `FURQSF + F2HL` | Общие сейвы `sessions.sqlite`, Undo (40 ходов), `bot_audit.mjs` | Общие сейвы `sessions.sqlite`, `bot_audit.mjs` |
| 12 | **Метаданные каталога и настройки плеера** | `theme`, `monospace`, `overflow`, `autofit`, `clipLong`, `cols`, `fontScale`, `decorMode`, `noecho`, `indent` («Красная строка»), `hooks` (`ending`, `effects`) | `playqst_bot` (`webapp/logic.mjs` + `bot_catalog.mjs`) | Разбросаны (Этап C) | Контракт `/api/catalog` | Единый реестр `GAME_SETTING_RULES` (`default < theme < game < loc < user_pref`) + контрактный тест в `tests/bot.test.mjs` | Использует `chat`, `hooks`, `categories`, `cycle` |

---

## 3. Мобильная адаптация декораторов (3 режима)

| Режим | Когда включается автоматически (`decorMode: "auto"`) | Как отображается на телефоне |
| :--- | :--- | :--- |
| **`banner` (Иллюстративный + HUD)** | В сцене только пассивные `IMAGE`/`GIF`/`SVG`/`TEXT`-декораторы, нет `CLICKAREA`/`IMGBUTTON`/`TEXTBUTTON`/`RECT`/`parent`/`decorscr` и `textpane_hide == 0` (пример: **`witch.qst`**) | Активные картинки собираются в адаптивную сцену-баннер над текстом (плавная смена, зум по тапу); пассивные `TEXT`-декораторы — в компактную HUD-полоску. Текст читается обычным крупным шрифтом |
| **`split` / `canvas` (Интерактивная сцена / `skin.xml`)** | Есть интерактивные декораторы (`CLICKAREA`, `IMGBUTTON`, `TEXTBUTTON`), `RECT`/`parent`/`decorscr`, `skin.xml` с раскладкой или `textpane_hide == 1` | Логический холст (`800×600` или `<screen w/h>` из `skin.xml`) масштабируется `transform: scale(S)` с пересчётом координат тапа (`clientXY / S`). При `textpane_hide == 1` — полный холст; при активном тексте — сплит «холст сверху + читаемый текст снизу» с кнопкой переключения в полный холст |
| **`off` (Чистый текст)** | Принудительно в `catalog.json` или в меню `≡` (пункт виден лениво, только если в квесте есть декораторы) | Декораторы скрыты, рендерится только текст и кнопки |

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

### Этап A — Ликвидация дублей и полный поток стилей в `Z:\fireurq-sdl\` (`v0.2.116–v0.2.117`)
- [ ] **A1 — Единый `f2_host_common.h/.c` + Слой 0 `urq_img_probe_mem()`:**
  - Перенести `k_dos_colors[16]`, `f2_host_parse_argb()`, парсеры `IMAGE`/`FADEMUSIC`/`VOICE`, `F2HostViewState` (`textpane_*`, `textoutline*`, `textshadow*`, `b/lmenualign`, `cur_music`, `active_style_mask`) и общую таблицу 43 `host_vars` в `f2_host_common.h/.c`; удалить дубли из `f2_vm_bridge.c` и `f2_headless.c`.
  - Добавить `urq_img_probe_mem()` в Слой 0 + юнит-тест (PNG/JPEG/GIF/WebP/BMP заголовки).
- [ ] **A2 — Единая система стилей `f2_config.c` + полный `F2MarkupStyle` + `f2_font_spec.c` в `F2HeadlessSession` (`F2HL v6`):**
  - Подключить `urq_xml.c`, `f2_config.c`, `f2_font_spec.c` в `F2HeadlessSession`, `Makefile`, `CMakeLists.txt` и `tools/build_wasm.py`.
  - Резолвить все 93 `style_*` через `f2_style_resolve_masked()` с `active_style_mask[2]` и `var_del_gen`; отдавать в JSON только дельту `style` и не-дефолтный блок `ui` (`btnalign`, `btntxtalign`, `numbuttons`, `hide_*_echo`, `invname`, `b/lmenualign`, `menu_textfont`).
  - Дописать в `F2HeadlessSegment` и `F2HL v6` все поля `F2MarkupStyle` (цвет/токен, `bg`, размер, `font`) + потоковые `textcolor`/`textalign`/`textfont`/`outline`/`shadow` и `align`/`alpha` для `image`.
- [ ] **A3 — Единый парсер `skin.xml` (`f2_skin_load_xml_mem`):**
  - Отделить XML-разбор `skin.xml` (работает при `core == NULL`, сохраняя имена файлов и `W×H`) от GPU-биндинга в `f2_skin.c`; подключить загрузку `skin.xml` из `.qsz` в `F2HeadlessSession` → блок `scene` в JSON.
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

### Этап D — Декораторы C11 в WASM (`Z:\fireurq-sdl\`, `v0.2.118`)
- [ ] **D1 — Выделение `src/f2_decor_render.c` и флаг `#ifndef F2_HL_NO_WIDGETS`:**
  - Отделить SDL3/D2D-рендер декораторов от логики, операторов, `F2Decor v9` и Drag-and-Drop; при `core == NULL` получать `W×H` через `urq_img_probe_mem()`.
- [ ] **D2 — Два профиля в `tools/build_wasm.py` и интеграция в `F2HeadlessSession`:**
  - `tgcloud` / `wasm2js`: `-DF2_HL_NO_DECORS` (0 оверхеда).
  - `wasm`: полный `F2DecorManager` + `host.on_find_action` (клики через `sess.action()`), `F2Decor v9` внутри `F2HL` (сохранения/`F5`/Undo), `sess.tick(dtMs)` (активен только при `decor_anim === true`) и `sess.setViewport(w, h)` (`anchor`, `:on_resize`).
  - Автотесты в `test_f2_headless.c` + `tools/test_wasm_smoke.mjs` + Linux ASan/UBSan.

### Этап E — Ленивый `webapp/decor.mjs` и мобильные режимы (`Z:\vps\playqst_bot\`)
- [ ] **E1 — Фаза 1: Режим `banner` + HUD:**
  - Адаптивный баннер пассивных `IMAGE`/`GIF`/`SVG`-декораторов над текстом + компактная HUD-полоска пассивных `TEXT`-декораторов; проверка вживую на **`witch.qst`** (все 6 сцен/портретов без правки квеста).
- [ ] **E2 — Фаза 2: Режимы `split` / `canvas`, анимации и Drag-and-Drop:**
  - Масштабируемый логический холст `W×H` (`scale(S)` + обратный пересчёт тапа), `CLICKAREA`/`IMGBUTTON`/`TEXTBUTTON`/`RECT`/`parent`/`clip`, ленивый `rAF` → `sess.tick(dt)`, `draggable`/`dropzone` (`touch-action: none` строго на элементе), переключатель режима (`Авто / Баннер / Холст / Выкл`) в `catalog.json` и меню `≡`.

# CineScope — Аудит и улучшение блокировки рекламы без VPN

Дата: 2026-12-27  
Ветка: `feature/kinopoisk-migration`

---

## 1. Подтверждённые причины появления рекламы без VPN

1. **Региональная выдача видеорекламы (RU/CIS VAST/VPAID/RTB):**
   Видеобалансёры, открываемые со страницы просмотра (`kinokino.vip` и вложенные iframe-плееры), запрашивают pre-roll / mid-roll / post-roll кампании у региональных рекламных брокеров (RuNet/CIS). При включённом зарубежном VPN рекламные аукционы возвращают пустую выдачу (нет таргетированного инвентаря на иностранный IP), из-за чего ролик не воспроизводится. Без VPN аукцион отдаёт реальный VAST/JSON-ответ и прямые рекламные видеоролики (`.mp4` / `.m3u8`).
2. **Режим Firefox по умолчанию на macOS не имел сетевой блокировки видеорекламы:**
   На macOS режимом по умолчанию является `firefox_window`. Ранее `prepare_firefox_player_profile` создавал изолированный профиль только с `user.js` (Enhanced Tracking Protection `strict` — список трекеров Disconnect.me, не покрывающий RuNet VAST/pre-roll) и `userContent.css` (косметическое скрытие `display: none`, которое **не предотвращает** сетевую загрузку VAST и воспроизведение видеорекламы).
3. **Критическая дыра в встроенном блокировщике (`adblock.rs`) — безусловный пропуск медиафайлов:**
   В прежней версии `isBlockedAdUrl()` и `is_blocked_navigation_url()` выполняли проверку `MEDIA_EXT_RE.test(raw)` **до** проверки рекламных доменов и VAST/pre-roll путей (`if (MEDIA_EXT_RE.test(raw)) return false;`). В результате любой рекламный ролик с расширением `.mp4`, `.m3u8`, `.webm`, `.ts`, `.m4s` — даже с известного рекламного домена (`cdn.videoroll.net/ad.mp4`) или с явным путём `/preroll/ad.mp4` — пропускался безусловно.
4. **Отсутствие перехвата прямого присвоения `video.src`, `<source>`, `setAttribute`, `Element.append` и `sendBeacon`:**
   Ранее перехватывались только `fetch`, `XMLHttpRequest`, `Node.prototype.appendChild` и `insertBefore`. Современные плееры и рекламные SDK подставляют pre-roll напрямую через `HTMLMediaElement.prototype.src`, `setAttribute('src', ...)`, `<source>`, `Element.prototype.append/prepend/before/after`, `replaceChild` и трекеры `navigator.sendBeacon`.
5. **Ложноположительное обнаружение AdBlock в Chrome / Microsoft Edge:**
   `profile_has_installed_adblocker` проверял лишь наличие подпапки в `Extensions/<ext_id>/` на диске, не проверяя `manifest.json` и фактический статус расширения в `Preferences` / `Secure Preferences` (`state == 1`, отсутствие `disable_reasons`). В Chrome 138+ после отключения Manifest V2 папка `uBlock Origin` (`cjpalhdlnbpafiamejdnhcphjbkeiagm`) остаётся на диске при `state: 0`, но CineScope ошибочно считал расширение активным. При отсутствии блокировщика браузер молча открывался в изолированном профиле без предупреждения, где стандартная настройка Chromium `ads: 2` не блокирует VAST-видеорекламу.
6. **Внешний браузер на Android TV / SberBox:**
   На Android TV просмотр открывается через `openExternalUrl` во внешнем системном браузере, сетевой трафик которого приложение технически не контролирует.

---

## 2. Недостатки прежнего блокировщика

| Компонент | Проблема в прежней реализации |
| :--- | :--- |
| `adblock.rs` (`isBlockedAdUrl`, `is_blocked_navigation_url`) | Безусловный `return false` для всех `.mp4`/`.m3u8`/`.ts`/`.m4s`/`.mpd`/`.webm` до проверки рекламного хоста и рекламных путей. |
| `adblock.rs` (перехват DOM/медиа) | Не перехватывались `HTMLMediaElement.prototype.src`, `Element.prototype.setAttribute('src', ...)`, `Element.prototype.append/prepend/before/after`, `Node.prototype.replaceChild`, `navigator.sendBeacon`, мутации атрибута `src` в `MutationObserver`. |
| `adblock.rs` (списки фильтрации) | Только статический список ~142 доменов без поддержки правил EasyList / RU AdList / AdGuard Russian / AdGuard Base и без семантики `@@`-исключений, `$third-party`, `$media`, `$domain=...`. |
| `adblock.rs` (диагностика) | Отсутствовала безопасная диагностика перехваченных рекламных хостов/путей для анализа отличий с VPN и без VPN. |
| `lib.rs` (Firefox) | Изолированный профиль Firefox работал без расширения-блокировщика (только ETP + CSS-скрытие). |
| `adblock.rs` + `lib.rs` (Chrome / Edge) | Проверка AdBlock только по наличию каталога на диске; отсутствие предупреждения в UI, если активный блокировщик отсутствует или отключён. |
| `offline.rs` (`classify_stream_url`) | Использовал упрощённый набор подстрок вместо единой проверки подтверждённых рекламных медиа-URL (`is_confirmed_ad_media_url`). |
| `ProfilePage.tsx` (Android TV) | Отсутствовало честное описание ограничений внешнего браузера и инструкция по фильтрации без VPN и root. |

---

## 3. Внесённые изменения

### 3.1. Встроенный блокировщик и движок правил (`src-tauri/src/adblock.rs`)
- **Разделение подтверждённых рекламных медиафайлов и основного видеопотока:**
  - Реализована единая логика в Rust (`is_confirmed_ad_media_url`, `is_blocked_navigation_url`) и JS (`evaluateAdUrl`).
  - Подтверждённые рекламные хосты (`AD_BLOCK_DOMAINS`), явные маркеры VAST/VPAID/VMAP/pre-roll/mid-roll/post-roll/ad-video (`VAST_URL_RE`, `AD_MEDIA_PATH_RE`) и `$media`-правила списков фильтрации теперь **блокируются даже для `.mp4`, `.m3u8`, `.webm`**.
  - Обычные видеопотоки, сегменты `.ts`/`.m4s`, аудиодорожки и субтитры `.vtt`/`.srt` на не-рекламных хостах (включая слова с подстрокой `ad`, например `mad_max`, `download`, `road`, `shadow`) пропускаются без изменений.
  - Добавлен защищённый список `PROTECTED_ALLOW_DOMAINS` (`kinopoiskapiunofficial.tech`, `avatars.mds.yandex.net`, `st.kp.yandex.net`, `kinokino.vip`, `localhost`, `127.0.0.1`), который не может быть заблокирован внешними списками.
- **Расширены векторы перехвата во всех фреймах (`initialization_script_for_all_frames`):**
  - `fetch()` (пустой `<VAST version="3.0"></VAST>` для VAST/VPAID/VMAP, `{}` для JSON-рекламы AdFox/Yandex, `204` для прочих рекламных запросов).
  - `XMLHttpRequest` (`open`, `setRequestHeader`, `overrideMimeType`, `abort`, `send` с корректной отдачей `responseXML` / `{}`).
  - `navigator.sendBeacon()` (блокировка рекламных трекеров с безопасным возвратом `true`).
  - `HTMLMediaElement.prototype.src` и `Element.prototype.setAttribute('src', ...)` для `<video>`, `<source>`, `<script>`, `<iframe>`: при попытке назначить подтверждённый рекламный ролик присвоение отменяется и асинхронно отправляются события `error` и `ended`, чтобы плеер мгновенно переходил к основному фильму без зависания.
  - `Node.prototype.appendChild`, `insertBefore`, `replaceChild` и `Element.prototype.append`, `prepend`, `before`, `after`.
  - `MutationObserver` с `attributes: true, attributeFilter: ['src']` и очисткой рекламных `<source[src]>`.
- **Расширен встроенный список `AD_BLOCK_DOMAINS`:**
  - Добавлены подтверждённые рекламные домены RuNet/CIS и VAST/programmatic сетей (`ads.yandex.ru`, `awaps.yandex.ru`, `bs.yandex.ru`, `yabs.yandex.ru`, `dsp.yandex.ru`, `cdn.adfox.ru`, `mc.yandex.com`, `s.mradx.net`, `ad.vk.ru`, `r.vk.ru`, `ads.vk.com`, `ad.rambler.ru`, `sync.upravel.com`, `beseed.ru`, `viboom.com`, `videoseed.ru`, `freewheel.tv`, `fwmrm.net` и др.) без добавления видеобалансёров и общих CDN постеров.
- **Интеграция официальных списков фильтрации (ABP / AdGuard синтаксис):**
  - Поддерживаемые источники (прямой HTTPS без прокси и VPN):
    - **RU AdList (EasyList Russia)** (`advblock.txt`, лицензия CC BY 3.0 / 4.0)
    - **AdGuard Russian Filter** (`1_optimized.txt`, лицензия GPL-3.0)
    - **EasyList** (`easylist.txt`, лицензия GPL-3.0 / CC BY-SA 3.0)
    - **AdGuard Base Filter** (`2_optimized.txt`, лицензия GPL-3.0)
  - Парсер `parse_filter_list_text` сохраняет семантику `@@`-исключений, `$third-party`/`$1p`, `$domain=...`, `$script`, `$xmlhttprequest`, `$subdocument`, `$media`, `$image`, `$popup`; корректно пропускает косметические правила (`##`, `#@#`, `#?#`) и небезопасные/неподдерживаемые модификаторы (`$csp`, `$redirect`, `$removeparam`), не превращая список в «плоский» перечень доменов.
  - Реализовано атомарное кэширование (`app_data_dir/adblock/filter-cache.json`) и сохранение локального резервного списка при офлайне.
- **Безопасная диагностика рекламных запросов:**
  - В встроенном WebView скрипт фиксирует только домен, очищенный префикс пути (`sanitize_diagnostic_path` удаляет query-параметры, hash, cookies и заменяет длинные токен-подобные сегменты ≥ 24 символов на `<redacted>`), категорию и тип ресурса.
  - События передаются в локальный loopback-сервер `127.0.0.1` (`POST /adblock-diag?token=...` в `offline.rs`) и доступны в профиле приложения с кнопкой «Очистить». API-ключи, cookies и секретные параметры не сохраняются.

### 3.2. Firefox (`src-tauri/src/lib.rs`, `src-tauri/src/adblock.rs`)
- В изолированный профиль `firefox-player-profile/user.js` добавлены:
  - `user_pref("extensions.autoDisableScopes", 0);`
  - `user_pref("extensions.enabledScopes", 15);`
- **Проверка подписей расширений не отключается** (`xpinstall.signatures.required` не изменяется).
- **Основной профиль Firefox пользователя не изменяется** (только чтение).
- Реализовано автоматическое и ручное подключение официального подписанного Mozilla XPI `uBlock0@raymondhill.net.xpi` в `firefox-player-profile/extensions/`:
  1. Сначала (офлайн, только чтение) проверяется наличие уже установленного подписанного `uBlock0@raymondhill.net.xpi` в профилях Firefox пользователя и копируется в изолированный профиль плеера.
  2. Если не найден — загружается официальный подписанный XPI с `addons.mozilla.org` (только allowlisted HTTPS-хосты Mozilla, проверка ZIP-сигнатуры `PK\x03\x04`, лимит 15 МБ, атомарная запись).
  3. При отсутствии сети запуск Firefox не блокируется (работает ETP strict + `userContent.css`), а в профиле отображается честный статус.

### 3.3. Chrome и Microsoft Edge (`src-tauri/src/adblock.rs`, `src-tauri/src/lib.rs`, `src/utils/quickSearch.ts`, `src/pages/ProfilePage.tsx`)
- `inspect_chromium_adblocker` теперь проверяет:
  1. Наличие `manifest.json` в каталоге версии расширения (`Extensions/<id>/<ver>/manifest.json`).
  2. Наличие записи в `Secure Preferences` или `Preferences` (`extensions.settings.<id>`).
  3. Фактическую активность: `state == 1` **и** отсутствие `disable_reasons` (пустой массив или `0`).
- Отключённые расширения (включая отключённый Chrome MV2 `uBlock Origin`) больше **не** считаются активными — вместо этого фиксируется `disabledFound: true`.
- В `ProfilePage.tsx` и бейдже статуса браузера выводится честное предупреждение, если в Chrome/Edge не найден активный блокировщик или он отключён, с рекомендацией включить `uBlock Origin Lite` / `AdGuard MV3` или переключиться на Firefox / Встроенный плеер.
- Неподдерживаемые флаги командной строки (`--host-resolver-rules`, `--load-extension`, `--remote-debugging-port`) по-прежнему не используются.

### 3.4. Офлайн-модуль (`src-tauri/src/offline.rs`)
- `classify_stream_url` и JS-сниффер `build_stream_sniffer_script` синхронизированы с `adblock::is_confirmed_ad_media_url`, чтобы рекламные pre-roll MP4/M3U8 не перехватывались как основной поток фильма при офлайн-загрузке.
- В `build_embedded_player_init_script` подключён контекст кэшированных фильтров и безопасный loopback-эндпоинт `/adblock-diag`.

### 3.5. Android TV / SberBox (`src/pages/ProfilePage.tsx`)
- В профиле на Android TV / SberBox добавлен блок «Защита от рекламы на Android TV / SberBox», честно поясняющий техническое ограничение внешнего системного браузера и дающий рабочие способы фильтрации **без VPN и без root**:
  1. Настройка Частного DNS / DNS на роутере (`dns.adguard-dns.com`).
  2. Использование ТВ-браузера со встроенным AdBlock (например, TV Bro).

---

## 4. Эффективность защиты по режимам плеера

| Режим | Платформы | Уровень защиты без VPN | Как работает | Ограничения |
| :--- | :--- | :--- | :--- | :--- |
| **Firefox** (`firefox_window`) | macOS (по умолчанию), Windows | **Максимальный (сетевой + косметический + scriptlets)** | Официальный подписанный **uBlock Origin** в изолированном профиле `firefox-player-profile` (WebExtensions `webRequestBlocking`, EasyList + RU AdList + scriptlets) + ETP strict + `userContent.css`. | При первом запуске в полном офлайне (если uBlock не установлен в основном Firefox и нет интернета для скачивания с AMO) работает только ETP + CSS до первого подключения к сети. |
| **Встроенный WebView2** (`embedded_webkit`) | Windows (по умолчанию, 4K) | **Высокий (JS-сеть + медиа + DOM + навигация + списки фильтров)** | `on_navigation` + `on_new_window(Deny)` + `initialization_script_for_all_frames` во всех фреймах (`fetch`, `XHR`, `sendBeacon`, `HTMLMediaElement.src`, `setAttribute`, `append/prepend`, VAST/JSON-заглушки, кэш EasyList/RU AdList/AdGuard). | Не является нативным уровнем `ICoreWebView2::WebResourceRequested`: ресурсы, загружаемые напрямую HTML-парсером из стороннего iframe до выполнения скриптов (например, статические `<img>`), могут запроситься до косметического удаления. |
| **Встроенный WKWebView** (`embedded_webkit`) | macOS (до 1080p) | **Высокий (JS-сеть + медиа + DOM + навигация + списки фильтров)** | Тот же многоуровневый щит, что и на Windows WebView2. | Без нативного `WKContentRuleList` через `objc2-web-kit` фильтрация подресурсов работает на уровне JS-перехвата и `on_navigation`. |
| **Chrome** (`chrome_window`) | macOS, Windows (4K) | **Высокий — только при активном MV3-блокировщике; низкий — в изолированном профиле** | Проверяет `state == 1` и отсутствие `disable_reasons` для `uBlock Origin Lite`, `AdGuard`, `uBlock Origin` и др. Если активен — запускает `--app` с этим профилем. | Если активного расширения нет (или MV2 uBlock отключён), Chrome открывается в изолированном профиле, где встроенная настройка `ads: 2` **не** блокирует VAST-видеорекламу. Пользователь получает явное предупреждение в Профиле. |
| **Microsoft Edge** (`edge_window`) | Windows (4K) | **Высокий — при активном блокировщике; низкий — в изолированном профиле** | Аналогично Chrome: подтверждение `state == 1` + `manifest.json` + отсутствие `disable_reasons`. | Аналогично Chrome. |
| **Android TV / SberBox** (внешний браузер) | Android TV / Салют ТВ | **Не контролируется приложением** | Открытие ссылки через `@tauri-apps/plugin-opener` во внешнем браузере приставки. | Приложение не контролирует сеть внешнего браузера. Решение без VPN и root: Private DNS (`dns.adguard-dns.com`) или ТВ-браузер со встроенным AdBlock (TV Bro). |

---

## 5. Результаты автоматических проверок

> Автоматические тесты подтверждают корректность логики правил, перехвата JS/DOM/медиа, санитизации диагностики и обнаружения расширений в изолированной среде. Они **не заменяют** ручную проверку реального фильма без VPN.

| Проверка | Команда | Результат | Подробности |
| :--- | :--- | :--- | :--- |
| TypeScript | `npm run lint` (`tsc --noEmit`) | **PASS** | 0 ошибок |
| ESLint | `npm run lint:eslint` (`eslint . --max-warnings 0`) | **PASS** | 0 ошибок, 0 предупреждений |
| Frontend & AdBlock тесты | `npm test` (`tsx --test src/utils/*.test.ts`) | **PASS** | **136/136** пройдено (включая 4 новых регрессионных теста в `adblockGuard.test.ts` на рекламные медиафайлы, ложные срабатывания, `setAttribute`/`append`, диагностику, правила EasyList/RU AdList и статусы браузеров) |
| Git форматирование | `git diff --check` | **PASS** | 0 замечаний |
| Rust `cargo check` / `cargo test` | — | **НЕ ВЫПОЛНЕНО ЛОКАЛЬНО** | `cargo` и `rustc` не установлены на текущей машине; новые Rust-тесты в `src-tauri/src/adblock.rs` (`distinguishes_confirmed_ad_media_from_normal_video_streams`, `filter_list_parser_preserves_exceptions_modifiers_and_ignores_cosmetic_or_protected_rules`, `diagnostic_path_sanitization_strips_queries_and_secret_tokens`, `chromium_adblocker_detection_distinguishes_enabled_vs_disabled_extension`) выполнятся автоматически в CI (`cargo check` + `cargo test --lib`). |

---

## 6. Оставшиеся технические ограничения

1. **Серверная склейка рекламы (SSAI — Server-Side Ad Insertion):**
   Если видеобалансёр вшивает рекламный ролик непосредственно в сам видеопоток `.m3u8` / `.mp4` (один и тот же видеофайл или общие `.ts`-сегменты без рекламного домена и без рекламного пути), ни один клиентский блокировщик (включая uBlock Origin и DNS-фильтры) технически не может вырезать такую вставку без анализа видео/аудио или нарушения воспроизведения. В таком случае реклама будет присутствовать одинаково и без VPN, если балансер отдаёт один и тот же серверный файл.
2. **Нативная сетевая фильтрация подресурсов WebView (`WKContentRuleList` / `WebView2 WebResourceRequested`):**
   Tauri v2 (`2.13.1`) позволяет получить нативный хэндл через `webview_window.with_webview(...)`, но требует платформенных FFI-зависимостей (`objc2-web-kit` на macOS и `webview2-com` / `windows` на Windows) и обязательной компиляции/проверки на обеих ОС. В текущем этапе эти FFI-крейты не добавлялись, чтобы не нарушить воспроизводимость сборок без локального Rust toolchain; вместо этого на кроссплатформенном уровне усилен `initialization_script_for_all_frames` + `on_navigation` + кэш списков фильтрации, а для macOS 4K (Firefox) подключён полноценный сетевой uBlock Origin.
3. **Зависимость от реальных доменов балансёров без VPN:**
   Некоторые локальные балансёры периодически меняют одноразовые рекламные поддомены. Встроенная кнопка **«Обновить фильтры рекламы»** (RU AdList + AdGuard Russian + EasyList + AdGuard Base) и безопасная **«Диагностика»** в Профиле позволяют быстро обновлять правила и выявлять новые рекламные домены при реальном тестировании.
4. **Первый запуск Firefox после копирования `.xpi`:**
   Современные версии Firefox могут требовать 1–2 секунды при первом старте профиля на инициализацию `extensions.json` и загрузку фильтров uBlock Origin; на повторном открытии окна фильтрация срабатывает мгновенно.

---

## 7. Инструкция ручной проверки (один и тот же фильм с VPN и без VPN)

Для объективной проверки выберите **один и тот же фильм** (и один и тот же сервер/озвучку в плеере) на реальной сборке:

### Подготовка
1. В CineScope откройте **Профиль и настройки → Браузер для просмотра**.
2. Нажмите **«Обновить фильтры рекламы»** и убедитесь, что кэш фильтров загружен (> 0 правил).
3. Если тестируете **Firefox** — убедитесь, что статус показывает `Firefox готов (uBlock Origin активен)` (или нажмите **«Подключить uBlock Origin в Firefox»**).
4. Если тестируете **Chrome / Edge** — проверьте статус: активен ли MV3-блокировщик (`uBlock Origin Lite` / `AdGuard`) или отображается предупреждение об отсутствии активного расширения.

### Тест 1 — Базовый замер с включённым VPN
1. Включите VPN.
2. Откройте выбранный фильм → нажмите **«Смотреть»**.
3. Проверьте:
   - запуск воспроизведения (время старта, отсутствие зависания на спиннере);
   - отсутствие pre-roll роликов;
   - перемотку (вперёд/назад), полноэкранный режим, выбор 4K/1080p, переключение озвучки, субтитров и серий (для сериала);
   - офлайн-захват потока (**«Скачать для офлайн»** → определяется основной `.m3u8`/`.mp4`, а не рекламный ролик).

### Тест 2 — Проверка без VPN (целевой сценарий)
1. **Выключите VPN** и закройте окно плеера.
2. Откройте **тот же самый фильм** → нажмите **«Смотреть»** в каждом режиме:
   - **macOS:** `Firefox` (4K, с uBlock Origin) → `Встроенный` (WKWebView) → `Chrome` (проверьте с включённым и выключенным расширением).
   - **Windows:** `Встроенный` (WebView2 4K) → `Firefox` (4K, с uBlock Origin) → `Chrome` / `Edge`.
   - **Android TV / SberBox:** проверьте без Private DNS, затем с Private DNS `dns.adguard-dns.com` (или через TV Bro).
3. Во **Встроенном** режиме после 1–2 минут просмотра откройте **Профиль → Диагностика** и проверьте список заблокированных хостов (убедитесь, что в строках нет API-ключей и query-параметров).
4. Если реклама всё ещё пробивается без VPN во встроенном режиме:
   - Запишите, появляется ли она **до** старта фильма (отдельный ролик с таймером пропуска — клиентский VAST/pre-roll) или **внутри** самого видео без смены плеера (SSAI / вшитая озвучкой вставка).
   - Если это отдельный клиентский ролик — проверьте домены в панели **«Диагностика»** или DevTools сетевой вкладки, чтобы пополнить локальные правила или обновить RU AdList / AdGuard Russian.

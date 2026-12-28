# Финальный независимый аудит CineScope после миграции на Kinopoisk API

- **Дата аудита:** 27 декабря 2026 года
- **Репозиторий:** `/Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope`
- **Ветка:** `feature/kinopoisk-migration` (совпадает с ожидаемой)
- **Базовый коммит (`HEAD`):** `73e87033defe7ebc2f0a058ca4535d7e3851aa80` (`73e8703`, тег `v.1.5.2`)
- **Объём незакоммиченных изменений на момент аудита:** 47 изменённых/удалённых отслеживаемых файлов (`+3832 / -2524` строк, включая удаление `src/services/tmdb.ts`) и 31 неотслеживаемый файл.
- **Характер аудита:** независимая проверка фактического исходного кода, конфигураций, lock-файлов и доступных автоматических тестов без изменения кода приложения.

---

## 1. Executive Summary

Миграция CineScope с TMDB API на Kinopoisk Unofficial API выполнена на хорошем архитектурном фундаменте: активный клиент TMDB (`src/services/tmdb.ts`) и нативная команда `tmdb_api_get` полностью удалены, сетевой слой Kinopoisk построен на общем строго валидируемом контракте (`operations.json` для TypeScript и Rust), данные библиотеки и офлайн-манифеста защищены версионированием v1 → v2 → v3 с сохранением исходных байтов и резервных копий, а числовые ID TMDB и Kinopoisk разделены на уровне ключей, маршрутов и офлайн-записей. Все 118 frontend-тестов, TypeScript (`tsc --noEmit`), ESLint (`--max-warnings 0`, с 1 подавленным предупреждением в `eslint-suppressions.json`) и `git diff --check` проходят без ошибок.

Однако независимая проверка выявила **1 критический блокер** и **5 серьёзных проблем уровня HIGH**, которые не позволяют выдать положительное заключение:

1. **CRITICAL:** `vercel.json` повреждён синтаксически с точки зрения схемы Vercel — объект правила `{ "source": "/(.*)", "headers": [...] }` ошибочно вставлен внутрь массивов `"headers"` для `/sw.js` и `/manifest.webmanifest`. Деплой Web/PWA на Vercel гарантированно упадёт на этапе валидации конфигурации.
2. **HIGH:** Каталог Kinopoisk (`src/services/kinopoiskCatalog.ts`) всегда запрашивает `type: 'ALL'`, не передаёт жанр «аниме» во вкладке «Аниме» и сбрасывает серверный параметр `genres` в `undefined` для всех составных жанров («Фантастика и фэнтези», «Боевик и приключения», «Триллер», «Ужасы», «Мелодрама») и всех «Настроений», полагаясь на клиентскую фильтрацию поверх общих 20 позиций.
3. **HIGH:** Фильмография персоны (`getKinopoiskFilmography`) отбрасывает все не-актёрские работы (`professionKey !== 'ACTOR'`), из-за чего переход на режиссёров и сценаристов из поиска даёт пустую или неполную выдачу, а сортировка по умолчанию «По числу голосов» (`popularity.desc`) не работает из-за захардкоженного `popularity: 0`.
4. **HIGH:** Высокий расход квоты Kinopoisk API (до 11 запросов на открытие карточки сериала и 13 запросов на страницу фильмографии при бесплатном лимите 500 запросов/сутки).
5. **HIGH:** В `.github/workflows/build-android-tv.yml` при отсутствии GitHub Secrets для keystore генерируется временный случайный ключ (`ephemeral-ci`), что делает невозможным обновление APK поверх ранее установленной версии на Android TV / SberBox без удаления старого приложения и потери данных пользователя.
6. **HIGH:** В локальном окружении отсутствуют `cargo` и `rustc` — Rust-код проверен статически, но независимая компиляция и запуск Rust-тестов на текущем срезе не выполнялись; в CI отсутствуют `lint:eslint` и `cargo test`, а macOS job не запускает вообще никаких проверок.

**Итоговый вердикт:** **NO-GO** (подробности в разделе 12).

---

## 2. Проверка TMDB

Глобальный поиск по всему репозиторию (отслеживаемые и неотслеживаемые файлы, включая скрытые `.github/`, `.env.example`, `.cache/`, `src/`, `src-tauri/`, `server/`, `api/`, `public/`, `scripts/`, за исключением `node_modules/`, `.git/`, `docs/kinopoisk-migration/` и lock-файлов) по паттернам `tmdb`, `TMDB`, `themoviedb`, `api.themoviedb.org`, `image.tmdb.org` выявил 164 совпадения.

### Активные обращения к TMDB

**Активных обращений к TMDB API и CDN (`api.themoviedb.org`, `image.tmdb.org`) в приложении не осталось.**

- `src/services/tmdb.ts` удалён.
- Нативная команда `tmdb_api_get` удалена из `src-tauri/src/lib.rs` (из обеих регистраций: desktop и mobile).
- Переменная `VITE_TMDB_API_KEY` удалена из кода, `.env.example` и workflows.
- Домены TMDB удалены из `src-tauri/tauri.conf.json` (CSP), `src-tauri/capabilities/default.json`, `public/sw.js`, `server.ts`, `vercel.json`.
- `src/utils/imageUrl.ts` (`artworkUrl`) пропускает только локальные `/assets/*` и HTTPS-хосты Kinopoisk/Yandex (`kinopoiskapiunofficial.tech`, `avatars.mds.yandex.net`, `st.kp.yandex.net`). Любые сохранённые относительные пути TMDB (`/abc.jpg`) и абсолютные URL `image.tmdb.org` возвращают `null` и рендерятся через штатный плейсхолдер `PosterArtwork`.
- В `src-tauri/src/offline.rs:1741–1748` домены `themoviedb.org` и `tmdb.org` явно заблокированы даже для ручной загрузки потоков.
- Скрытого fallback на TMDB при ошибках Kinopoisk API (401/402/403/404/429/500/network/timeout) нет: при ошибке возвращается `KinopoiskError` и показывается экран/сообщение ошибки.
- Ключ TMDB больше не требуется и не активирует живой режим (`resolveAppModeState` проверяет только `effectiveKinopoiskKey`).

### Классификация всех оставшихся упоминаний TMDB

| Файл / область | Строки | Категория | Комментарий |
| --- | --- | --- | --- |
| `src/types/mediaIds.ts` | 9–11, 16 | Legacy-совместимость | Именованные типы `TmdbTitleId`, `TmdbPersonId`, `TmdbGenreId`, `TitleIdentity` для разделения пространств ID. |
| `src/utils/apiKeysRules.ts`, `src/services/apiKeys.ts`, `src/hooks/useAppMode.tsx`, `src/components/settings/ApiSettingsModal.tsx` | `apiKeysRules.ts:4,8,27,53,66`; `apiKeys.ts:6,42,51`; `useAppMode.tsx:107`; `ApiSettingsModal.tsx:120,137` | Legacy-совместимость / Миграция данных | Сохраняет чтение и не затирает старое поле `tmdbApiKey` в `cinescope_api_keys_v1`. В сетевых запросах не используется. |
| `src/services/kinopoisk.ts`, `src/utils/kinopoiskMatcher.ts`, `server.ts`, `api/kinopoisk/resolve.ts` | `kinopoisk.ts:22,62,149,219,321,387–404`; `kinopoiskMatcher.ts:12–213`; `server.ts:29–242`; `resolve.ts:15–458` | Legacy-совместимость | Подбор внешней ссылки просмотра для старых сохранённых карточек (`/title/movie/:id`, `/title/tv/:id`). Все HTTP-запросы идут **только в Kinopoisk API**, к TMDB обращений нет. |
| `src/pages/TitleDetailsPage.tsx`, `src/components/offline/OfflineDownloadModal.tsx`, `src/utils/offlineHelpers.ts`, `src-tauri/src/offline.rs` | `TitleDetailsPage.tsx:377,1069`; `OfflineDownloadModal.tsx:186`; `offlineHelpers.ts:28–37`; `offline.rs:93,128,164,351–363,1724,1743,1774,1793,2149` | Legacy-совместимость / Миграция данных | Поддержка чтения и воспроизведения старых офлайн-загрузок с `tmdbId` (отдельно от `kinopoiskId`) и блокировка доменов TMDB в `offline.rs:1743`. |
| `src-tauri/src/tv_pairing.rs`, `src/services/tvPairing.ts` | `tv_pairing.rs:24,333–362`; `tvPairing.ts:8,67–102` | Legacy-совместимость / Потенциальная проблема (LOW) | Обратная совместимость приёма старого двухполевого payload. Новая HTML-форма отправляет только `kinopoiskApiKey`, однако текст ошибки в `tv_pairing.rs:346,354` всё ещё упоминает TMDB. |
| `.cache/kinopoisk-map.json` | 3, 9, 15, 21 | Неиспользуемый остаточный код / Потенциальная проблема (LOW) | Файл локального кэша Express с 4 записями `tmdb_id` отслеживается в Git и может изменяться при запуске локального `server.ts`. |
| `src/types/index.ts` | 133–137 | Неиспользуемый остаточный код | `MoodMatchResult` (`source: 'tmdb' \| 'demo'`) нигде не используется. |
| `src/utils/catalogHelpers.ts` | 35, 228, 313 | Неиспользуемый остаточный код / Документация | Комментарии к `COUNTRY_TO_LANGUAGE`, `buildDiscoverGenreQuery`, `interleaveMediaStreams` ссылаются на TMDB; последние две функции используются только в unit-тестах. |
| `src/utils/personFilmography.ts` | 66 | Неиспользуемый остаточный код | Модуль фильмографии TMDB не импортируется в production-коде (только в `desktopAndFilmography.test.ts`). |
| `src/pages/CatalogPage.tsx` | 573 | Документация (комментарий) | Устаревший комментарий «добрать случайную страницу из TMDB» (фактически вызывает `fetchRandomCatalogCandidates` → Kinopoisk). |
| `src/utils/*.test.ts`, `src-tauri/src/offline.rs` (`mod tests`), `src-tauri/src/tv_pairing.rs` (`mod tests`), `src-tauri/src/adblock.rs:1018` | Тестовые файлы | Тесты | Проверки обратной совместимости, изоляции ID, отсутствия запросов к TMDB, блокировки изображений TMDB. В `adblock.rs:1018` и `adblockGuard.test.ts:313–314` остались старые assert'ы на `themoviedb.org`. |
| `AGENTS.md`, `docs/kinopoisk-migration/*` | — | Документация | Правила проекта и проектная документация миграции. |

**Активных зависимостей от TMDB не обнаружено.**

---

## 3. Kinopoisk API

### Проверка API-клиента и соответствия OpenAPI 2.0.1

Проверены `src/services/kinopoiskApi/*`, `src/services/kinopoiskCatalog.ts`, `src/services/mediaCatalog.ts`, `src/services/kinopoisk.ts`, `src/types/mediaIds.ts`, `src/types/index.ts`, `api/kinopoisk/*`, `server/*`, `src-tauri/src/kinopoisk_http.rs`, `src-tauri/src/lib.rs`.

| Аспект | Состояние | Замечания |
| --- | --- | --- |
| Endpoints и параметры | Корректно по OpenAPI 2.0.1 | 14 операций описаны в `operations.json` и разделяются между TS и Rust (`include_str!`). Лимит `id <= 17_000_000` соответствует OpenAPI 2.0.1, но требует внимания на будущее, если ID Kinopoisk превысят 17 млн. |
| Передача `X-API-KEY` | Корректно | Строго в HTTP-заголовке (`X-API-KEY`), без передачи в query/URL. В Rust помечен `set_sensitive(true)`. |
| Нормализация JSON, `null`, отсутствующие поля | Хорошо | `normalize.ts` проверяет каждый wire-элемент как `unknown`, различает пустой массив `[]`, `null` и невалидный объект, сохраняет `UNKNOWN` тип без подмены. |
| Дедупликация и ограничение частоты | Хорошо, с оговоркой | `requestPolicy.ts` объединяет параллельные одинаковые запросы по `(apiKey, operation, id, query, retry)`, соблюдает лимиты 25 req/s (общий) и 5 req/s (для `films`, `keywordSearch`, `premieres`, `persons`). Есть race/jitter баг при retry после 429 (см. проблему #11). |
| Таймауты, повторы, лимит размера | Хорошо | 8 с на upstream (`KINOPOISK_TIMEOUT_MS`), 4 МБ максимум ответа (`KINOPOISK_RESPONSE_BYTES`), не более 1 повтора для `429`/`5xx`/`network`/`timeout`, без повторов для `401`/`402`/`403`/`404`. Для `402` включается пауза минимум 30 с. В legacy-команде `fetch_kinopoisk_candidates` (Tauri) лимит размера 4 МБ и rate-limiter не применяются. |
| Обработка 401, 402, 403, 404, 429, 500 | Корректно | Все статусы маппятся в типизированные `KinopoiskErrorCode` (`invalid_key`, `quota_exhausted`, `forbidden`, `not_found`, `rate_limited`, `server_error`), без бесконечных повторов и фиктивных успешных ответов. |
| Кэширование | Ограниченное | В `kinopoiskCatalog.ts` кэшируются только `film`, `person`, `filters` (in-memory LRU на 100 записей, 10 мин, очищается при смене ключа). `staff`, `videos`, `similars`, `seasons`, `collections`, `films` не кэшируются. |

### Проверка пользовательских сценариев

| Сценарий | Статус | Фактическое поведение и ограничения |
| --- | --- | --- |
| Главная | Работает с ограничениями | Использует 4 коллекции (`TOP_POPULAR_MOVIES`, `TOP_250_MOVIES`, `CLOSES_RELEASES`, `POPULAR_SERIES`), устойчива к частичному отказу секций. Секция новинок честно подписана «Ближайшие релизы». Рекомендации «Вам может понравиться» работают, но без `AbortSignal` и с проблемой составных жанров (см. ниже). |
| Каталог и фильтры | **Деградирован (HIGH)** | `getKinopoiskCatalog` всегда передаёт `type: 'ALL'`. Для «Сериалов» и «Аниме» сервер возвращает смешанную выдачу (преимущественно фильмы), отсеиваемую клиентом. Для «Аниме» не передаётся ID жанра аниме. Для составных жанров («Фантастика и фэнтези», «Боевик и приключения», «Триллер», «Ужасы», «Мелодрама») и для «Настроений» параметр `genres` не передаётся вообще. Лимит API — 400 результатов (20 страниц). |
| Карточки | Работает | Используют `posterUrlPreview`, корректный URL `/title/kinopoisk/:id`, независимый ключ `kinopoisk:${id}`, рейтинг Kinopoisk. |
| Быстрый поиск | Работает | Параллельные `films?keyword=` и `persons?name=` с debounce 260 мс и отменой. В ранжировании `popularity` всегда `0` (используются текстовое совпадение + `voteAverage`). У персон нет профессии и `knownFor` (ограничение Kinopoisk API — показывается «Персона · Вся фильмография»). |
| Глобальный поиск (в каталоге) | Работает с ограничениями | Ищет тайтлы через `/api/v2.2/films?keyword=` + выводит ссылки на найденные персоны через `/api/v1/persons` (на 1-й странице). Те же ограничения клиентской фильтрации при комбинации с вкладками/жанрами. |
| Страница фильма / сериала / Подробная информация | Работает с риском квот | Загружает `film/{id}`, независимо подгружает `staff`, `videos`, `similars`, `seasons` (для сериалов). Сбой дочерней секции не ломает карточку. **Риск:** до 11 запросов на 1 открытие сериала; `backdropPath` берётся только из `coverUrl`, без fallback на `/images`. |
| Актёрский состав, режиссёры, сценаристы | Работает | `/api/v1/staff?filmId=`, разделение по `professionKey` (`ACTOR` до 14, `DIRECTOR` и `WRITER` до 4). |
| Фильмография | **Сломана для режиссёров и сортировки (HIGH)** | Фильтрует только `ACTOR` (переход на режиссёра/сценариста из поиска даёт пустую/неполную страницу). Обогащает по 12 карточек на страницу (13 запросов/страницу). Сортировка «По числу голосов» (`popularity.desc`) не сортирует (`popularity: 0`). |
| Похожие фильмы | Работает с риском квот | `/similars` (до 6 элементов), для каждого делается отдельный запрос `film/{id}` для определения `mediaType` и метаданных (+6 запросов на каждую карточку). |
| Жанры и сортировка | Частично | Справочник `/filters` сопоставляется по русским названиям. Сортировка `NUM_VOTE` / `RATING` / `YEAR` корректно подписана в UI. Проблема с составными жанрами и отсутствием фильтра `include_adult=false` (нет в OpenAPI). |
| Рекомендации по настроению | **Деградированы (HIGH)** | Настроения не передают жанр на сервер Kinopoisk; фильтруются только 20 элементов общей выборки на клиенте. |
| Сезоны и эпизоды | Частично (как до миграции) | Для сериалов запрашивается `/seasons` и вычисляются `numberOfSeasons` / `numberOfEpisodes`. Отдельного UI-списка серий в CineScope нет (как и до миграции); в офлайн-загрузке сезон/серия вводятся вручную. |
| Трейлеры | Работает с ограничениями | `/videos`, берутся только записи с `site === 'YOUTUBE'` и валидным YouTube ID (`official` всегда `false`). Видео `KINOPOISK_WIDGET` и `YANDEX_DISK` не встраиваются (ограничение платформы). |
| Изображения | Работает с оговоркой | `kinopoiskCatalog.ts` переводит `http:` → `https:` и проверяет allowlist доменов (`kinopoiskapiunofficial.tech`, `avatars.mds.yandex.net`, `st.kp.yandex.net`). Нет аналога `srcSet`-пресетов TMDB. |

---

## 4. Безопасность

Проверены `src/services/apiKeys.ts`, `src/utils/apiKeysRules.ts`, `src/components/settings/ApiSettingsModal.tsx`, `server/kinopoiskWeb.ts`, `server/kinopoiskUpstream.ts`, `server.ts`, `api/kinopoisk/request.ts`, `api/kinopoisk/resolve.ts`, `.env.example`, `vercel.json`, `src-tauri/src/kinopoisk_http.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/tv_pairing.rs`.

1. **Физическое хранение ключа:** `localStorage` под ключом `cinescope_api_keys_v1` (открытый JSON `{ tmdbApiKey, kinopoiskApiKey }`) на всех платформах (Web, macOS, Windows, Android TV). Заявленный в `PROGRESS.md` (Этап 1) перенос в Tauri Stronghold / системный keyring и в память сессии для Web **не реализован**.
2. **Канал передачи:**
   - Web → Express/Vercel (`/api/kinopoisk/request`): `POST` same-origin, ключ в заголовке `X-API-KEY`, `cache: 'no-store'`, `redirect: 'error'`, проверка `sec-fetch-site !== 'cross-site'`.
   - Backend → Kinopoisk: `GET` на фиксированный HTTPS-хост `https://kinopoiskapiunofficial.tech`, ключ в `X-API-KEY`, `redirect: 'manual'`.
   - Tauri JS → Rust: IPC `invoke('kinopoisk_api_get', { request, apiKey })`; Rust → Kinopoisk: HTTPS через `reqwest` с `rustls-tls`, `header.set_sensitive(true)` и запретом редиректов для хоста API.
3. **Публичные URL, логи, диагностика:** Ключ нигде не подставляется в URL/query. Ошибки IPC и upstream заменяются фиксированными сообщениями; `TvPairingPayload` имеет ручную реализацию `Debug` с маскированием (`[redacted]`).
4. **Production bundle:** Секреты не вшиваются (`VITE_*` переменных для ключей нет; `getEffectiveKinopoiskKey` передаёт пустой `envFallback`).
5. **BYOK и риск серверного ключа (MEDIUM):** На новом маршруте `/api/kinopoisk/request` работает чистый BYOK (`process.env.KINOPOISK_API_KEY` не читается). Однако legacy-маршрут `/api/kinopoisk/resolve` (в `server.ts:139–147` и `api/kinopoisk/resolve.ts:442–443`) всё ещё использует `process.env.KINOPOISK_API_KEY` как fallback без IP-лимитов и проверки `Sec-Fetch-Site`. При задании этой переменной в окружении сервера (на что намекает `.env.example`) посторонние запросы могут тратить серверную квоту.
6. **QR-сопряжение (`tv_pairing.rs`):** Одноразовый 128-битный токен сессии (TTL 5 минут), constant-time сравнение, ключ передаётся в теле `POST` (не в URL), сервер останавливается после приёма или закрытия модалки. Ограничение: передача идёт по локальной сети Wi-Fi по HTTP без TLS (приемлемо для домашней LAN, должно оставаться задокументированным).
7. **Поиск реальных секретов в Git-изменениях:** Сканирование по шаблонам UUID, `X-API-KEY`, `KINOPOISK_API_KEY` и `.env*` не выявило реальных ключей или секретов (обнаруженные 3 UUID в `src/utils/fixtures/kinopoisk-openapi.json:142,143,188` — публичные пути картинок Яндекс CDN из OpenAPI). В рабочем дереве присутствует только пустой `.env.example`.

---

## 5. Пользовательские данные

Проверены `src/utils/libraryStorage.ts`, `src/utils/libraryRules.ts`, `src/hooks/useLibrary.tsx`, `src/utils/catalogHelpers.ts`, `src/pages/LibraryPage.tsx`, `src/pages/HistoryPage.tsx`, `src/pages/TitleDetailsPage.tsx`, `src/utils/libraryStorage.test.ts`.

- **Миграция v1 / v2 / v3:** Реализована корректно и без потери данных.
  - Чтение (`readLibrary`) ищет валидный снимок по цепочке `v3` → `v3_backup` → `v2` → `v2_backup` → `v1` (`cinescope_library_v1`) → `v1_backup`, при частичном повреждении отдаёт читаемое подмножество.
  - Запись (`updateLibrary`) перед первой миграцией с v1 копирует точные сырые байты v1 в `cinescope_library_v1_backup`, оставляя сам `cinescope_library_v1` нетронутым; перед каждым обновлением v3 сохраняет предыдущий снимок в `cinescope_library_v3_backup`; каждая запись проверяется повторным чтением (`checkedWrite`).
  - При повреждении текущего `v3` или неизвестной версии запись блокируется (`Запись приостановлена`), а чтение остаётся доступным из резервной копии.
- **Сохранность полей:** Статусы (`watching`/`watchlist`/`watched`), `isFavorite`, `userRating` (1–10), `watchedAt`, `updatedAt`, `genres`/`genreIds`, `isDemoData` полностью сохраняются и переносятся.
- **Разделение TMDB ID и Kinopoisk ID:**
  - `getMediaItemKey` формирует `kinopoisk:${id}` для Kinopoisk и `${mediaType}:${id}` для legacy TMDB. Одинаковые числовые ID из разных источников не конфликтуют и хранятся независимо.
  - Автоматического слияния или эвристического переназначения TMDB ID → Kinopoisk ID нет; неоднозначные совпадения не назначаются автоматически. Ранее найденная пара в `cinescope_kp_cache_v1` используется только как подсказка/ссылка на карточку.
- **Безопасность без ключа и без сети:** Миграция v1/v2 → v3 полностью локальная, не требует интернета и API-ключа, идемпотентна (`current.raw === raw` возвращает управление без повторной записи) и не зацикливается.
- **Выявленные риски:**
  - В `withLibraryLock` (`src/utils/libraryStorage.ts:100–123`) при отсутствии `navigator.locks` (macOS 12.0–12.2 WKWebView, старые Android WebView) fallback на IndexedDB не перехватывает синхронные исключения `db.transaction()` внутри `open.onsuccess`, а при заблокированном IndexedDB все операции сохранения библиотеки завершаются ошибкой.
  - При обновлении пользователя со старым TMDB-ключом (без ключа Kinopoisk) стартовый маршрут `/` блокируется незакрываемой модалкой `ApiSettingsModal` (хотя прямые переходы `/library`, `/history`, `/downloads`, `/title/*` не блокируются).
  - Старые записи TMDB в библиотеке не исключаются фильтром «Скрыть просмотренное» в каталоге Kinopoisk (так как автоматическая таблица алиасов не строится — это осознанный безопасный компромисс против ложных совпадений, но стоит учитывать продуктово).

---

## 6. Offline

Проверены `src-tauri/src/offline.rs`, `src/utils/offlineHelpers.ts`, `src/services/offlineService.ts`, `src/components/offline/OfflineDownloadModal.tsx`, `src/pages/DownloadsPage.tsx`, `src/pages/TitleDetailsPage.tsx`.

- **Чтение и миграция манифестов (`v1` → `v2` → `v3`):**
  - Исходный `offline-library.json` (v1) не перезаписывается; его точные байты копируются в `offline-library.v1.backup.json`, после чего пишется `offline-library.v3.json`.
  - Старые поля (`id`, `tmdbId`, `fileName`, `posterFileName`, `season`, `episode`, `positionSec`, `durationSec`, `fileSizeBytes`) сохраняются полностью; новые загрузки Kinopoisk сохраняют `kinopoiskId` (с `id` формата `movie_kp_{id}_...` / `tv_kp_{id}_...`).
  - `valid_title_ref` строго требует ровно один идентификатор (`Some(tmdb), None` либо `None, Some(kp)` в диапазоне `1..=17_000_000`).
- **Атомарность и восстановление:**
  - `publish_manifest` создаёт уникальный `.tmp` через `create_new(true)`, записывает, вызывает `file.sync_all()`, перечитывает байты для верификации и заменяет целевой файл через `fs::rename`, удаляя `.tmp` при сбое.
  - Перед перезаписью `v3.json` сохраняется `v3.backup.json`.
  - При закрытии приложения во время записи или повреждённом `v3.json`: `read_manifest_locked` откатывается к чтению `v3.backup.json` → `v2.json` → `v2.backup.json` → `offline-library.json` → `v1.backup.json`, а запись (`writable_manifest_locked`) безопасно блокируется, не затирая данные.
  - При отсутствии свободного места (`ENOSPC`) при первом открытии `/downloads`: `writable_manifest_locked` вернёт ошибку, и `read_manifest_locked` позволит хотя бы прочитать старый v1-манифест и воспроизвести существующие видео.
  - При отсутствии интернета и API-ключа: офлайн-библиотека, локальный HTTP Range-сервер (`127.0.0.1`) и локальные постеры работают полностью автономно.
  - Файлы видео и постеры не удаляются мигратором; при отсутствии видеофайла на диске `list_items` скрывает запись только в памяти, не изменяя манифест.
- **Выявленные риски:**
  - `kinopoisk_http::redirect_policy()` останавливает HTTP-редиректы со всех `is_artwork_host` доменов, что может тихо ломать сохранение постера в `download_poster_locally` (`offline.rs:1540–1548`), если CDN постеров возвращает 301/302.
  - На Windows `fs::rename(&tmp, path)` без короткого retry может периодически сбоить из-за кратковременной блокировки файла антивирусом/индексатором (при сбое старый манифест остаётся цел, но сохранение прогресса/новой загрузки вернёт ошибку).
  - При скачивании с открытой legacy-карточки TMDB (`TitleDetailsPage.tsx:1069`) новая загрузка всё ещё регистрируется с `tmdbId` (без `posterUrl`, так как `artworkUrl` отфильтрует TMDB-путь).

---

## 7. Платформы

### Android TV / SberBox
- **IPC и Rust HTTP:** `kinopoisk_api_get`, `fetch_kinopoisk_candidates` и команды QR (`start_tv_pairing_server`, `stop_tv_pairing_server`, `poll_tv_pairing_result`) зарегистрированы в `#[cfg(not(desktop))]` ветке `src-tauri/src/lib.rs:1048–1059`. Офлайн-команды корректно исключены.
- **Разрешения и манифест:** `scripts/prepare-android-tv.mjs` идемпотентно добавляет `INTERNET`, `leanback (required=false)`, `touchscreen (required=false)`, `LEANBACK_LAUNCHER` и баннер 320×180.
- **CSP и изображения:** `tauri.conf.json` разрешает HTTPS-домены постеров Kinopoisk/Yandex и `i.ytimg.com`.
- **Навигация пультом и QR:** D-pad (`useTvNavigation`, `tvSpatialNav`), `data-tv-autofocus` на поле Kinopoisk в `ApiSettingsModal`, `TvQrPairingPanel` и мобильная HTML-форма обновлены под Kinopoisk.
- **Риски:**
  - **HIGH (подпись APK):** В `build-android-tv.yml` fallback на случайный `ephemeral-ci` keystore при отсутствии секретов заблокирует установку обновления поверх предыдущей версии на реальном SberBox/Android TV (потеря данных пользователя при переустановке).
  - Совместимость `withLibraryLock` (IndexedDB fallback) на старом WebView Chrome 87 и реальное обновление APK физически не проверялись.

### macOS
- **Конфигурация:** `tauri.macos.conf.json` (`minimumSystemVersion: "12.0"`, `dmg` + `app`, `identifier: "com.yulpichh.cinescope"`, без Apple Developer подписи — в релизных заметках указан `xattr -cr`).
- **HTTP, CSP, Offline, библиотека:** Нативный `reqwest/rustls`, `tauri.conf.json` CSP включает `http://127.0.0.1:*` для локального офлайн-сервера и trailer bridge.
- **Риски:**
  - На macOS 12.0–12.2 (WKWebView до Safari 15.4) отсутствует `navigator.locks`, поэтому задействуется IndexedDB-ветка `withLibraryLock` (см. проблему #10).
  - В `release-desktop.yml` job `build-macos` не запускает `npm run lint`, `npm run lint:eslint`, `npm test` и `cargo test`.
  - Локально `cargo`/`rustc` отсутствуют — компиляция macOS бинарника не проверялась.

### Windows
- **Конфигурация:** `tauri.windows.conf.json` (NSIS `currentUser`, `embedBootstrapper` для WebView2, `allowDowngrades: true`), `scripts/build-windows-portable.ps1` обновлён под упоминание Kinopoisk (`%APPDATA%\com.yulpichh.cinescope`).
- **HTTP, CSP, Offline, пути:** Использует `PathBuf` и `app_data_dir()`; `CREATE_NO_WINDOW` для дочерних процессов браузера/yt-dlp/ffmpeg.
- **Риски:**
  - `publish_manifest` (`fs::rename`) не имеет ретрая при кратковременной блокировке файла Windows Defender (см. проблему #12).
  - Windows WebView2, NSIS-обновление поверх старой версии и portable ZIP не проверялись на реальной Windows-машине.

### Web / PWA
- **Express (`server.ts`):** Обслуживает `POST /api/kinopoisk/request` через общий `server/kinopoiskWeb.ts` до `express.json()`, выставляет CSP (`img-src` + `connect-src 'self'` в production). `node --check server.ts` проходит на Node v26.15.1.
- **Service Worker (`public/sw.js`):** Версия кэша поднята до `cinescope-static-v2` (удаляет старый `cinescope-static-v1` при активации), `/api/*` и `kinopoiskapiunofficial.tech` исключены из кэширования, навигация Network-First.
- **Риски:** Legacy `/api/kinopoisk/resolve` всё ещё принимает `process.env.KINOPOISK_API_KEY` как fallback и пишет в отслеживаемый Git-файл `.cache/kinopoisk-map.json`.

### Vercel
- **CRITICAL БЛОКЕР:** `vercel.json` содержит **невалидную схему** (внутри `"headers"` для `/sw.js` на строках 25–33 и `/manifest.webmanifest` на строках 47–55 вставлены вложенные объекты `{ "source": "/(.*)", "headers": [...] }`). Деплой на Vercel упадёт с ошибкой валидации `vercel.json`.
- **Дополнительная зона проверки:** `api/kinopoisk/request.ts` импортирует `../../server/kinopoiskWeb.ts` → `../src/services/kinopoiskApi/contract.ts`, который использует синтаксис import attributes (`import operations from './operations.json' with { type: 'json' }`) и импорты с расширением `.ts`. Корректность бандлинга `@vercel/node` в реальном деплое Vercel не проверена.

### GitHub Actions
- `.github/workflows/build-android-tv.yml`: использует `npm install` (не `npm ci`), запускает `npm run lint` и `npm test`, **не запускает** `npm run lint:eslint` и `cargo test`; содержит опасный fallback `ephemeral-ci` keystore.
- `.github/workflows/release-desktop.yml`: `build-windows` запускает `npm run lint` и `npm test` (без `lint:eslint` и `cargo test`); `build-macos` не запускает вообще никаких тестов и проверок; обе задачи используют `npm install` вместо `npm ci`.
- Секреты: используется только `GITHUB_TOKEN` (и опциональные `ANDROID_KEYSTORE_*` в Android workflow). Никаких API-ключей TMDB/Kinopoisk в workflows нет.

---

## 8. Демонстрационные данные

Проверен `src/services/demoCatalog.ts` и все его потребители (`src/services/mediaCatalog.ts`, `src/pages/HomePage.tsx`, `src/pages/TitleDetailsPage.tsx`, `src/services/kinopoiskCatalog.ts`).

- **Назначение:** Вынесенные из удалённого `src/services/tmdb.ts` общие типы (`HomeSectionsData`, `PaginatedCatalogResult`, `RecommendationPreferences`) и функции явного демо-режима (`getDemoHomeSections`, `quickSearchDemo`, `getDemoTitleDetails`, `getDemoRecommendations`), работающие поверх `src/data/demoTitles.ts`.
- **Изоляция в production:**
  - В живом режиме (`hasApiKey === true`, `isDemoMode === false`) функции `demoCatalog.ts` **не вызываются** ни на Главной, ни в Каталоге, ни в Быстром поиске, ни в карточках `/title/kinopoisk/:id`.
  - При сетевых ошибках или ошибках Kinopoisk API (`401/402/429/500`) fallback на `demoCatalog.ts` **отсутствует** — пользователь видит честное сообщение об ошибке.
  - Демо-данные отображаются только если пользователь явно включил демо-режим (кнопка «Продолжить в демо-режиме» или query-параметр `?autostart=1` при отсутствии ключа) либо открыл ранее сохранённую в библиотеке демо-карточку (`saved.isDemoData === true`).
  - В демо-режиме всегда показан заметный баннер в `AppShell` и пометка `Демо` на рейтинге; все `posterPath`/`backdropPath` равны `null` (ноль сетевых запросов).

---

## 9. Автоматические тесты

Все проверки выполнялись локально в read-only режиме без установки зависимостей, без изменения исходников и без запросов к реальному Kinopoisk API (тесты используют изолированные фикстуры `src/utils/fixtures/kinopoisk-openapi.json`, моки и временные директории в `os.tmpdir()`).

Окружение: macOS (Apple Silicon), Node `v26.15.1` (`/opt/homebrew/bin/node`), npm `11.21.3`.

| Проверка | Команда | Результат | Кол-во тестов / ошибок | Примечания |
| --- | --- | --- | --- | --- |
| TypeScript typecheck | `npm run lint` (`tsc --noEmit`) | PASS | 0 ошибок | TS `7.0.2` |
| ESLint | `npm run lint:eslint` (`eslint . --max-warnings 0`) | PASS | 0 ошибок / 0 предупреждений | Используется `eslint-suppressions.json` с 1 подавленным `react-hooks/exhaustive-deps` в `src/pages/CatalogPage.tsx` |
| Frontend unit / integration тесты | `npm test` (`tsx --test src/utils/*.test.ts`) | PASS | 118/118 pass, 0 fail, 0 skipped | 4 сьюта + верхнеуровневые тесты, ~783 мс |
| Git whitespace / conflict check | `git diff --check` | PASS | 0 ошибок | — |
| Синтаксис серверных TS-файлов на Node | `node --check server.ts api/kinopoisk/request.ts api/kinopoisk/resolve.ts` | PASS | 0 ошибок | Проверено на Node v26.15.1 |
| Валидация схемы `vercel.json` | Read-only Node-скрипт проверки `headers[].headers[]` | **FAIL** | **2 ошибки схемы** | Вложенные `{ source, headers }` в правилах `/sw.js` и `/manifest.webmanifest` |
| Проверка циклических зависимостей TS | Read-only AST/import граф по `src/`, `server/`, `api/`, `server.ts` | PASS | 0 циклов | — |
| Согласованность `package.json` и `package-lock.json` | Read-only сверка root `dependencies` / `devDependencies` | PASS | 0 расхождений | `bun.lock` совпадает по версиям root-пакетов; `bun` CLI отсутствует |
| Rust `cargo check` | `cargo check` | **НЕ ВЫПОЛНЕНА** | — | `cargo` и `rustc` отсутствуют в окружении |
| Rust `cargo test` | `cargo test` | **НЕ ВЫПОЛНЕНА** | — | `cargo` и `rustc` отсутствуют в окружении |

---

## 10. Найденные проблемы

### CRITICAL (блокирует выпуск)

#### C1. Сломанная схема `vercel.json` (вложенные объекты маршрутов внутри массивов `headers`)
- **Файл и строки:** [vercel.json](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/vercel.json#L22-L65) (строки 25–33 и 47–55).
- **Описание:** Внутри массива `"headers"` для `"/sw.js"` и `"/manifest.webmanifest"` вставлены целые объекты правила `{ "source": "/(.*)", "headers": [{ "key": "Content-Security-Policy", ... }] }`, тогда как схема Vercel требует в массиве `"headers"` исключительно объекты `{ "key": string, "value": string }`.
- **Последствия:** Деплой Web/PWA на Vercel гарантированно завершится ошибкой валидации конфигурации.
- **Рекомендуемое исправление:** Удалить ошибочные вложенные блоки на строках 25–33 и 47–55 (верхнеуровневое правило `"source": "/(.*)"` на строках 13–21 уже устанавливает CSP для всех маршрутов).

---

### HIGH (серьёзный риск)

#### H1. Деградация фильтрации каталога для «Сериалов», «Аниме», «Настроений» и составных жанров
- **Файл и строки:** [src/services/kinopoiskCatalog.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L130-L167).
- **Описание:**
  1. `getKinopoiskCatalog` всегда передаёт `type: 'ALL'`, даже когда выбраны `mediaType: 'movie'`, `'tv'` или `'anime'`.
  2. Для вкладки «Аниме» (`mediaType: 'anime'`) передаётся только `countries: <Япония>`, но **не** передаётся жанр «аниме» из справочника `/filters`.
  3. `genreFilter` (строки 130–137) требует `options.length === 1`, поэтому для всех составных UI-жанров («Фантастика и фэнтези», «Боевик и приключения», «Триллер», «Ужасы», «Мелодрама» в `all`; «Фантастика и фэнтези», «Боевик и приключения» в `tv`/`anime`) в API отправляется `genres: undefined`.
  4. При выборе «Настроений» (`filters.moods`) на сервер вообще не отправляется фильтр жанров — фильтрация идёт только по 20 общим тайтлам страницы на клиенте.
- **Последствия:** Пустые или почти пустые страницы на вкладках «Сериалы», «Аниме», при выборе настроений и популярных жанров; перерасход дневной квоты API из-за ручного перелистывания страниц; невозможность найти релевантные тайтлы в пределах лимита 400 записей.
- **Рекомендуемое исправление:** Передавать `type: 'FILM'` для фильмов и `type: 'TV_SERIES'` (или комбинированный запрос сериалов/мини-сериалов) для сериалов; во вкладке «Аниме» передавать ID жанра «аниме» (из `/filters`); для составных жанров и настроений передавать хотя бы приоритетный ID жанра Kinopoisk на сервер.

#### H2. Сломанная фильмография для режиссёров/сценаристов и неработающая сортировка по умолчанию
- **Файл и строки:** [src/services/kinopoiskCatalog.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L62), [L184-L200](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L184-L200); [src/utils/catalogHelpers.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/catalogHelpers.ts#L294-L309).
- **Описание:**
  1. `getKinopoiskFilmography` (строка 190) оставляет только записи с `professionKey === 'ACTOR'`. При этом поиск персон (`/api/v1/persons`) возвращает режиссёров, сценаристов и продюсеров наравне с актёрами, а строка поиска обещает поиск по режиссёрам.
  2. `toKinopoiskCard` всегда ставит `popularity: 0` (строка 62), а `buildCatalogSortComparator('popularity.desc')` (в UI Kinopoisk подписан «По числу голосов») сравнивает `b.popularity - a.popularity` (`0 - 0 = 0`), игнорируя `voteCount`.
- **Последствия:** Клик по режиссёру/сценаристу из поиска открывает пустую страницу или только случайные камео; сортировка «По числу голосов» в фильмографии фактически отключена.
- **Рекомендуемое исправление:** Если среди работ персоны нет `ACTOR` (или пользователь перешёл из поиска персон), включать `DIRECTOR`/`WRITER`/основные профессии; в `toKinopoiskCard` либо в `buildCatalogSortComparator` использовать `voteCount` для сортировки `'popularity.desc'` при `popularity === 0`.

#### H3. Высокий расход суточной квоты Kinopoisk API (N+1 обогащение)
- **Файл и строки:** [src/services/kinopoiskCatalog.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L169-L200), [L242-L264](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L242-L264).
- **Описание:** Одно открытие карточки сериала вызывает до 11 запросов к API (`film`, `staff`, `videos`, `similars`, `seasons` + до 6 запросов `film/{id}` для обогащения `similars`). Одна страница фильмографии вызывает до 13 запросов (`person` + 12 `film/{id}`). Кэш только in-memory (100 записей, 10 мин) и не покрывает `staff`, `videos`, `similars`, `seasons`.
- **Последствия:** На бесплатном тарифе Kinopoisk Unofficial API (500 запросов/сутки) активный пользователь исчерпает квоту (`402`) за 35–45 переходов по карточкам.
- **Рекомендуемое исправление:** Отрисовывать блок «Похожие тайтлы» напрямую из ответа `/similars` (в нём уже есть `filmId`, названия и `posterUrlPreview`, а переход идёт на `/title/kinopoisk/:id`, которому не нужен заранее известный `mediaType`) — это сразу сэкономит до 6 запросов на каждой карточке; ограничить или отложить обогащение фильмографии.

#### H4. Риск несовместимой подписи Android TV APK при сборке в CI (`ephemeral-ci`)
- **Файл и строки:** [.github/workflows/build-android-tv.yml](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/.github/workflows/build-android-tv.yml#L159-L185).
- **Описание:** При отсутствии хотя бы одного из секретов `ANDROID_KEYSTORE_*` workflow молча генерирует новый одноразовый keystore (`ephemeral-ci`) и публикует релизный APK.
- **Последствия:** Обновление поверх ранее установленного CineScope на Android TV / SberBox завершится ошибкой несовпадения подписи. Пользователю придётся удалять старое приложение, что уничтожит `localStorage` (библиотеку, историю, оценки, ключи).
- **Рекомендуемое исправление:** Блокировать публикацию GitHub Release без постоянного keystore (или разделять debug/test и release режимы) и проверять наличие `ANDROID_KEYSTORE_*` до сборки релизного APK.

#### H5. Неполное покрытие проверками в CI и невозможность проверить Rust в текущем окружении
- **Файл и строки:** [.github/workflows/release-desktop.yml](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/.github/workflows/release-desktop.yml#L95-L99), [L133-L186](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/.github/workflows/release-desktop.yml#L133-L186); [.github/workflows/build-android-tv.yml](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/.github/workflows/build-android-tv.yml#L100-L104).
- **Описание:** `release-desktop.yml` в задаче `build-macos` не выполняет `lint`, `lint:eslint`, `test` и `cargo test`; в `build-windows` и `build-android-tv` не выполняются `npm run lint:eslint` и `cargo test`. Кроме того, на машине аудита отсутствуют `cargo`/`rustc`, поэтому текущий Rust-код (`kinopoisk_http.rs`, `offline.rs`, `tv_pairing.rs`, `lib.rs`) проверен только статически.
- **Последствия:** Ошибки компиляции/тестов Rust или регрессии ESLint не гарантированно ловятся на всех платформах до выпуска.
- **Рекомендуемое исправление:** Запустить `cargo check` и `cargo test` на машине с Rust toolchain (macOS + Windows + Android target check), а также добавить `npm run lint:eslint` и `cargo test` в CI (включая `build-macos`).

---

### MEDIUM (желательно исправить)

#### M1. Неаутентифицированный fallback на серверный `KINOPOISK_API_KEY` в `/api/kinopoisk/resolve`
- **Файл и строки:** [server.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/server.ts#L139-L147), [api/kinopoisk/resolve.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/api/kinopoisk/resolve.ts#L442-L443), [.env.example](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/.env.example#L1).
- **Описание:** В отличие от `/api/kinopoisk/request`, legacy-маршрут `/api/kinopoisk/resolve` использует `process.env.KINOPOISK_API_KEY` при отсутствии клиентского заголовка, не проверяет `Sec-Fetch-Site` и не ограничивает частоту по IP.
- **Последствия:** При развёртывании на публичном сервере с заполненным `KINOPOISK_API_KEY` сторонние запросы могут исчерпать серверную квоту.
- **Рекомендуемое исправление:** Отключить env-fallback в production (оставив чистый BYOK как в `kinopoiskWeb.ts`) и добавить проверку `sec-fetch-site !== 'cross-site'`.

#### M2. Хранение API-ключа в открытом `localStorage` на всех платформах
- **Файл и строки:** [src/services/apiKeys.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/apiKeys.ts#L31-L66).
- **Описание:** Заявленная в `PROGRESS.md` (Этап 1) стратегия переноса ключа в системное защищённое хранилище/Stronghold (Tauri) и память сессии (Web) не реализована — ключ хранится в `localStorage` (`cinescope_api_keys_v1`) и передаётся через JS-контекст.
- **Последствия:** Любой XSS в Web/WebView получает прямой доступ к ключу пользователя.
- **Рекомендуемое исправление:** Для production-релиза Tauri рассмотреть нативное защищённое хранилище с выдачей ключа только внутри Rust-команды; для Web — опцию хранения ключа в памяти сессии.

#### M3. Блокировка доступа к локальной библиотеке на `/` после обновления без ключа Kinopoisk + отсутствие fallback-фона на карточке
- **Файл и строки:** [src/components/settings/ApiSettingsModal.tsx](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/components/settings/ApiSettingsModal.tsx#L55-L59), [L205-L217](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/components/settings/ApiSettingsModal.tsx#L205-L217); [src/services/kinopoiskCatalog.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L60), [L236-L278](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L236-L278).
- **Описание:**
  1. Пользователь, обновившийся со старой версии (был только TMDB-ключ), при открытии `/` попадает на незакрываемую модалку настройки без кнопки перехода в «Моя коллекция» или «Офлайн» (вынужден сначала войти в демо-режим).
  2. На странице тайтла `backdropPath` берётся только из `film.coverUrl`; уже реализованная операция `/images` (`STILL`/`WALLPAPER`) нигде не вызывается.
- **Последствия:** Ухудшение UX при обновлении старых пользователей без сети/ключа; часть карточек Kinopoisk без `coverUrl` отображается без фонового кадра.
- **Рекомендуемое исправление:** Добавить в стартовую модалку ссылку на локальную библиотеку/офлайн при наличии сохранённых записей; опционально догружать фон из `/images` при отсутствии `coverUrl` (с учётом бюджета квот).

#### M4. Уязвимость fallback-блокировки `withLibraryLock` на старых WebView / при отключённом IndexedDB
- **Файл и строки:** [src/utils/libraryStorage.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/libraryStorage.ts#L100-L123).
- **Описание:** При отсутствии `navigator.locks` (например, macOS 12.0–12.2 WKWebView или старый Android WebView) используется IndexedDB. Синхронное исключение в `db.transaction()` внутри `open.onsuccess` не перехватывается (Promise зависнет навсегда), а недоступность IndexedDB блокирует любые записи в `localStorage`.
- **Последствия:** Невозможность сохранять статусы, оценки и избранное на устройствах с ограниченным/недоступным IndexedDB.
- **Рекомендуемое исправление:** Обернуть тело `open.onsuccess` в `try/catch` с `reject`, добавить обработку `transaction.onerror` и при полной недоступности Web Locks/IndexedDB выполнять синхронную запись в пределах одной вкладки.

#### M5. Погрешность таймера `setTimeout` vs `performance.now()` при retry после HTTP 429 и отсутствие `AbortSignal` в рекомендациях
- **Файл и строки:** [src/services/kinopoiskApi/requestPolicy.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskApi/requestPolicy.ts#L39-L44), [L118-L121](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskApi/requestPolicy.ts#L118-L121); [src/services/kinopoiskCatalog.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/kinopoiskCatalog.ts#L289); [src/pages/HomePage.tsx](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/pages/HomePage.tsx#L117-L122).
- **Описание:**
  1. После `429` с `delay <= 1000` мс `noteCooldown` выставляет `blockedUntil = now + delay`, затем выполняется `setTimeout(delay)`. Если `setTimeout` сработает на 0.5–1 мс раньше относительно `performance.now()`, `reserve()` на второй попытке увидит `blockedUntil > now` и немедленно выбросит `rate_limited` вместо ожидания и повтора.
  2. `getKinopoiskRecommendations` не принимает `AbortSignal`, поэтому при быстром уходе с `HomePage` запросы не отменяются.
- **Последствия:** Ложный пропуск разрешённого повтора при 429; лишние сетевые запросы при быстрой навигации.
- **Рекомендуемое исправление:** В `reserve()` ожидать до `blockedUntil`, если ошибка `rate_limited` и `blockedUntil <= deadline`; прокинуть `AbortSignal` в `getKinopoiskRecommendations`.

#### M6. Остановка редиректов для постеров в `offline.rs` и отсутствие retry на `fs::rename` для Windows
- **Файл и строки:** [src-tauri/src/kinopoisk_http.rs](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/kinopoisk_http.rs#L89-L102); [src-tauri/src/offline.rs](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/offline.rs#L365-L383), [L1529-L1575](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/offline.rs#L1529-L1575).
- **Описание:** `redirect_policy()` блокирует редиректы для всех хостов из `is_artwork_host`, из-за чего `download_poster_locally` не сохранит постер при 301/302-редиректе между CDN. На Windows однократный `fs::rename(&tmp, path)` может упасть с `ERROR_SHARING_VIOLATION` / `ERROR_ACCESS_DENIED` при проверке файла антивирусом.
- **Последствия:** Потеря постеров у новых офлайн-загрузок при редиректе CDN; редкие ошибки сохранения прогресса/манифеста на Windows.
- **Рекомендуемое исправление:** Ограничить жёсткий запрет редиректов хостом API (`kinopoiskapiunofficial.tech`, куда передаётся `X-API-KEY`), а для постеров проверять целевой хост редиректа по `is_artwork_host`; добавить 2–3 коротких повтора для `fs::rename` на Windows при `PermissionDenied`.

#### M7. Невалидируемый `rating > 10` из URL каталога и переход по актёру со старой демо-карточки в живом режиме
- **Файл и строки:** [src/pages/CatalogPage.tsx](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/pages/CatalogPage.tsx#L102); [src/services/mediaCatalog.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/services/mediaCatalog.ts#L33).
- **Описание:** URL вида `/catalog?rating=15` передаёт `ratingFrom: 15`, что отклоняется контрактом (`maximum: 10`) с ошибкой `invalid_request`. Клик на актёра в сохранённой демо-карточке при активном ключе Kinopoisk ведёт на `/catalog?personName=...` без `personId`, что обходит ветку разрешения персоны и показывает нефильтрованный каталог под баннером «Фильмография: …».
- **Последствия:** Ошибка загрузки каталога по изменённому URL; вводящий в заблуждение заголовок фильмографии.
- **Рекомендуемое исправление:** Ограничить `minRating` диапазоном `0..10` при разборе URL; в `fetchCatalogPage` обрабатывать `filters.personName` при отсутствии `personProvider`.

---

### LOW (некритичные замечания)

#### L1. Устаревшие тексты интерфейса в `ApiSettingsModal.tsx` и `tv_pairing.rs`
- **Файл и строки:** [src/components/settings/ApiSettingsModal.tsx](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/components/settings/ApiSettingsModal.tsx#L255), [L278](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/components/settings/ApiSettingsModal.tsx#L278); [src-tauri/src/tv_pairing.rs](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/tv_pairing.rs#L346), [L354](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/tv_pairing.rs#L354).
- **Описание:** В `ApiSettingsModal` под полем «Kinopoisk Unofficial API Key (основной каталог)» остались старые подсказки «UUID-ключ для кнопки «Смотреть»» и «Используется для автоматического поиска ссылки на просмотр. Можно добавить позже.» (хотя ключ обязателен для каталога). В `tv_pairing.rs:346` сообщение об ошибке всё ещё упоминает TMDB.
- **Последствия:** Сбивает пользователя с толку при первом запуске.
- **Рекомендуемое исправление:** Актуализировать placeholder, подпись и сообщения валидации.

#### L2. Остаточный неиспользуемый код, дублирование матчера и подавленное предупреждение ESLint
- **Файлы и строки:**
  - [src/types/index.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/types/index.ts#L133-L137) — неиспользуемый интерфейс `MoodMatchResult` (`source: 'tmdb' | 'demo'`).
  - [src/utils/personFilmography.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/personFilmography.ts#L1-L140), [src/utils/catalogHelpers.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/catalogHelpers.ts#L228-L292), [L311-L343](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/catalogHelpers.ts#L311-L343), [src/utils/moodMapping.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/moodMapping.ts#L116-L133) — функции, оставшиеся только в тестах.
  - [api/kinopoisk/resolve.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/api/kinopoisk/resolve.ts#L82-L266) — дублирует ~185 строк из `src/utils/kinopoiskMatcher.ts`.
  - [src/pages/CatalogPage.tsx](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/pages/CatalogPage.tsx#L573) — устаревший комментарий про TMDB; в [eslint-suppressions.json](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/eslint-suppressions.json#L1-L7) подавлено 1 предупреждение `react-hooks/exhaustive-deps` для `loadPage`.
  - [src-tauri/src/lib.rs](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/lib.rs#L525-L636) — legacy-команда `fetch_kinopoisk_candidates` не применяет лимит размера ответа 4 МБ и клиентский rate-limiter.
  - [src-tauri/tauri.conf.json](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/tauri.conf.json#L32) и [src-tauri/capabilities/default.json](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/capabilities/default.json#L9-L14) — разрешение `http:default` и `connect-src` на `kinopoiskapiunofficial.tech` фактически не нужны WebView (запросы идут из Rust через IPC).
  - [.cache/kinopoisk-map.json](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/.cache/kinopoisk-map.json) — runtime-кэш Express отслеживается в Git.
  - [src-tauri/src/adblock.rs](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src-tauri/src/adblock.rs#L1018) и [src/utils/adblockGuard.test.ts](file:///Users/vladsmykov/Documents/my_project/CineScope_codex/CineScope/src/utils/adblockGuard.test.ts#L313-L314) — устаревшие тестовые проверки доменов TMDB.

---

## 11. Непроверенные сценарии

Следующие сценарии **не выполнялись** в рамках данного аудита и обязательны к проверке до production-релиза:

- **Реальный API-ключ Kinopoisk Unofficial API:** фактическая выдача всех 14 endpoints, реальные значения `coverUrl`/`posterUrl`/редиректы CDN, поведение при реальных `401`/`402`/`429`, фактический расход суточной квоты, полнота данных сериалов/аниме/фильмографий.
- **Компиляция и тесты Rust (`cargo check` / `cargo test`):** на машине аудита отсутствуют `cargo` и `rustc`, поэтому Rust-код для desktop и Android target (`aarch64-apple-darwin`, `x86_64-pc-windows-msvc`, `armv7-linux-androideabi`, `aarch64-linux-android`) не компилировался.
- **Реальный MacBook (macOS 12+ Apple Silicon):** установка `.dmg` поверх предыдущей версии v1.5.2, сохранность `localStorage` и `offline/offline-library.json` с видео/постерами, работа WKWebView (`withLibraryLock` на macOS 12.0–12.2 и 14/15), trailer bridge, встроенное и браузерное окна плеера, офлайн-просмотр без сети.
- **Реальный ПК с Windows 10/11 (x64):** сборка и установка NSIS-инсталлятора поверх предыдущей версии, запуск portable ZIP, WebView2 (4K-плеер), `fs::rename` манифеста при активном Windows Defender, скачивание через `yt-dlp`/`ffmpeg` и локальное воспроизведение.
- **Реальный Android TV / SberBox (armv7 и arm64):** обновление подписанного APK поверх предыдущей установленной версии с проверкой совпадения подписи и сохранности данных, холодный старт с прежним TMDB-ключом и без ключа, D-pad/Back/фокус во всех модалках и лентах, загрузка постеров в WebView, открытие внешнего браузера и возврат, работа библиотеки без сети.
- **Реальный смартфон (QR-сопряжение по LAN Wi-Fi):** сканирование QR с ТВ, ввод и отправка ключа Kinopoisk с iOS/Android браузера, валидация, обработка неверного ключа и истечения TTL.
- **Развёрнутый Vercel и PWA:** деплой после исправления `vercel.json`, проверка работы serverless-функций `api/kinopoisk/request.ts` (включая `with { type: 'json' }` и `.ts` импорты в `@vercel/node`) и `api/kinopoisk/resolve.ts`, обновление Service Worker (`v1` → `v2`) в уже установленной PWA на iOS Safari / Chrome, проверка отсутствия TMDB-запросов в DevTools Network.
- **Реальные production-сборки (`vite build`, `tauri build`):** проверка отсутствия секретов в бандлах, корректности chunking и `base: './'` для Tauri.

---

## 12. Итоговый вердикт

**NO-GO**

- **Готовность к production-релизу:** **Не готов.**
- **Готовность к тестовым сборкам:** **Не готов до исправления блокирующей ошибки и ключевых дефектов.**
  - Для **Web / Vercel** сборка и деплой заблокированы дефектом **C1** (`vercel.json`).
  - Для **тестовых сборок Desktop / Android TV** необходимо предварительно: (1) исправить **C1** и функциональные дефекты каталога/фильмографии/квот (**H1, H2, H3**), (2) выполнить реальные `cargo check` и `cargo test` на окружении с Rust toolchain (**H5**), (3) убедиться в наличии постоянного Android keystore в GitHub Secrets перед тестированием обновления поверх старой версии APK (**H4**).

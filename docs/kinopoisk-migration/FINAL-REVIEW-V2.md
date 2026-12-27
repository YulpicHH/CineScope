# Повторный финальный аудит CineScope после устранения проблем (V2)

- **Дата:** 27 декабря 2026 года
- **Ветка:** `feature/kinopoisk-migration` (базовый коммит `73e8703`)
- **Предыдущий отчёт (сохранён без изменений):** [FINAL-REVIEW.md](FINAL-REVIEW.md)
- **Журнал исправлений:** [REMEDIATION.md](REMEDIATION.md)

---

## 1. Общая оценка выполненной работы

Все блокирующие дефекты (`C1`), функциональные проблемы каталога, фильмографии и расхода квот (`H1–H3`), риски подписи Android TV в CI (`H4`), а также проблемы безопасности прокси, локального доступа без ключа, блокировки библиотеки, retry после 429, валидации URL, устаревших текстов и остаточного кода (`M1`, `M3–M5`, `M7`, `L1–L2`) исправлены и покрыты регрессионными тестами.

Frontend-проверки полностью зелёные: TypeScript (`0` ошибок), ESLint (`0` ошибок, `0` предупреждений, **`0` подавлений** в `eslint-suppressions.json`), `131/131` тестов (все `118` исходных + `13` новых регрессионных). Три пункта (`H5`, `M2`, `M6`) имеют честный статус `PARTIALLY RESOLVED` из-за отсутствия локального Rust toolchain (`cargo`/`rustc`), отсутствия физических целевых устройств и осознанного отказа от внедрения непроверенного нативного хранилища ключей Tauri без компиляции и тестирования на macOS/Windows/Android TV.

---

## 2. Статус каждой проблемы (C1, H1–H5, M1–M7, L1–L2)

| ID | Приоритет | Краткое описание | Статус | Подтверждение |
| --- | --- | --- | --- | --- |
| **C1** | CRITICAL | Невалидная схема `headers` в `vercel.json` | **RESOLVED** | Исправлен `vercel.json` + тест схемы `C1` в `remediation.test.ts` |
| **H1** | HIGH | Серверные типы, сериалы/мини-сериалы, аниме, составные жанры, настроения | **RESOLVED** | Переписано планирование запросов в `kinopoiskCatalog.ts` + 4 теста `H1` |
| **H2** | HIGH | Фильмография режиссёров/сценаристов, дедупликация, сортировка по `voteCount` | **RESOLVED** | `deduplicateKinopoiskPersonCredits` + `buildCatalogSortComparator` + тест `H2` |
| **H3** | HIGH | N+1 запросы (`similars`, фильмография) и кэширование read-only операций | **RESOLVED** | Прямой маппинг `similars`, LRU-кэш 250 записей, concurrency 3 + тест подсчёта вызовов `H3` |
| **H4** | HIGH | Риск публикации Android TV APK с `ephemeral-ci` keystore | **RESOLVED** | Разделены `release` и `test-ephemeral`, релиз без `ANDROID_KEYSTORE_*` заблокирован + тест `H4` |
| **H5** | HIGH | Проверки CI (`npm ci`, ESLint, Rust) и проверка `cargo` | **PARTIALLY RESOLVED** | CI-workflow исправлены и проверены тестом; локально `cargo`/`rustc` отсутствуют |
| **M1** | MEDIUM | Серверный fallback `KINOPOISK_API_KEY` на `/api/kinopoisk/resolve` | **RESOLVED** | Строгий BYOK в `server.ts`, `api/kinopoisk/resolve.ts`, `kinopoisk.ts` + тест `M1` |
| **M2** | MEDIUM | Открытое хранение API-ключа в `localStorage` | **PARTIALLY RESOLVED** | Добавлен режим хранения в памяти сессии для Web + тест `M2`; Tauri оставлен на `localStorage` до проверенного перехода на Stronghold/keyring |
| **M3** | MEDIUM | Доступ к локальным данным без ключа + fallback-фон карточки | **RESOLVED** | Прямые переходы в `/library`, `/history`, `/downloads` в `ApiSettingsModal` + `/profile` в `localRoute` + кэшируемый `images STILL` fallback (тест `H3 & M3`) |
| **M4** | MEDIUM | Хрупкий IndexedDB-fallback в `withLibraryLock` | **RESOLVED** | Защищённые `try/catch`, таймаут 5 с, сохранение ошибок `action()`, in-tab очередь + тест `M4` |
| **M5** | MEDIUM | Jitter таймера при retry 429 + `AbortSignal` рекомендаций | **RESOLVED** | Ожидание остатка `rate_limited` в `requestPolicy.ts` + `AbortSignal` в `getKinopoiskRecommendations`/`HomePage` + тест `M5` |
| **M6** | MEDIUM | Редиректы офлайн-постеров и Windows `fs::rename` retry | **PARTIALLY RESOLVED** | Исправлены `kinopoisk_http.rs` (с Rust-тестом) и `offline.rs`; не скомпилированы из-за отсутствия локального `cargo` |
| **M7** | MEDIUM | Валидация URL (`rating`, `year`) и переходы по `personName` без `personId` | **RESOLVED** | Кламп `rating` `0..10`, валидация `year`, блокировка ложного каталога в `mediaCatalog.ts` + тест `M7` |
| **L1** | LOW | Устаревшие тексты UI и QR-сопряжения | **RESOLVED** | Обновлены `ApiSettingsModal`, `TvQrPairingPanel`, `ProfilePage`, `tv_pairing.rs` |
| **L2** | LOW | Остаточный код, дублирование матчера, ESLint-подавление, `http:default`, `read_bounded_json` | **RESOLVED** | Удалено дублирование, очищен `eslint-suppressions.json` (`{}`), убраны лишние Tauri-разрешения, ограничен размер ответа `fetch_kinopoisk_candidates` |

---

## 3. Полностью исправленные проблемы (`RESOLVED`)

**12 из 15:** `C1`, `H1`, `H2`, `H3`, `H4`, `M1`, `M3`, `M4`, `M5`, `M7`, `L1`, `L2`.

## 4. Частично исправленные проблемы (`PARTIALLY RESOLVED`)

**3 из 15:**
- **H5:** Все конфигурации CI (`build-android-tv.yml`, `release-desktop.yml`) обновлены (`npm ci`, `npm run lint`, `npm run lint:eslint`, `npm test`, `cargo check`, `cargo test`), включая ранее пустой `build-macos`. Не выполнено локальное выполнение `cargo check`/`cargo test` из-за отсутствия `cargo` и `rustc` в системе.
- **M2:** Для Web реализован безопасный опциональный режим хранения ключа исключительно в памяти вкладки (без записи в `localStorage`). Для Tauri (macOS/Windows/Android TV) перенос в системный keyring / Stronghold не внедрялся без компилятора Rust и проверки на реальных устройствах, чтобы не сломать сборку и QR-сопряжение.
- **M6:** Логика раздельной политики редиректов (жёсткий блок `/api/*`, ограниченные HTTPS-редиректы для постеров) и Windows-повторы `fs::rename` реализованы и покрыты Rust unit-тестом, но требуют подтверждения компиляцией (`cargo test`) и проверкой на Windows.

## 5. Неисправленные проблемы (`DEFERRED` / `BLOCKED` / `NOT REPRODUCED`)

Таких проблем нет (все 15 пунктов либо `RESOLVED`, либо `PARTIALLY RESOLVED` по объективным ограничениям окружения).

---

## 6. Изменённые и добавленные файлы в рамках исправлений

- **Web / Vercel / Backend:** `vercel.json`, `api/kinopoisk/resolve.ts`, `server.ts`, `.env.example`
- **Frontend сервисы и утилиты:** `src/services/kinopoiskCatalog.ts`, `src/services/mediaCatalog.ts`, `src/services/kinopoisk.ts`, `src/services/apiKeys.ts`, `src/services/kinopoiskApi/requestPolicy.ts`, `src/utils/catalogHelpers.ts`, `src/utils/libraryStorage.ts`, `src/utils/personFilmography.ts`, `src/types/index.ts`
- **Frontend UI и хуки:** `src/hooks/useAppMode.tsx`, `src/components/settings/ApiSettingsModal.tsx`, `src/components/settings/TvQrPairingPanel.tsx`, `src/pages/HomePage.tsx`, `src/pages/CatalogPage.tsx`, `src/pages/ProfilePage.tsx`
- **Rust / Tauri:** `src-tauri/src/kinopoisk_http.rs`, `src-tauri/src/offline.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/tv_pairing.rs`, `src-tauri/src/adblock.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`
- **CI и линтер:** `.github/workflows/build-android-tv.yml`, `.github/workflows/release-desktop.yml`, `eslint-suppressions.json`
- **Тесты и документация:** `src/utils/remediation.test.ts`, `docs/kinopoisk-migration/REMEDIATION.md`, `docs/kinopoisk-migration/FINAL-REVIEW-V2.md`, `docs/kinopoisk-migration/PROGRESS.md`

---

## 7. Добавленные регрессионные тесты

1. В `src/utils/remediation.test.ts` добавлены **13 новых тестов**, покрывающих `C1`, `H1` (4 теста: фильмы, сериалы/мини-сериалы, аниме, составные жанры/настроения), `H2` (режиссёры/сценаристы/дедупликация/сортировка по `voteCount`), `H3 & M3` (точный подсчёт HTTP-вызовов и кэш + fallback-фон), `M1` (строгий BYOK и cross-site блок), `M2` (session-only ключ в памяти), `M4` (`withLibraryLock` без Web Locks/с падающим IndexedDB), `M5` (таймерный jitter 429 и `AbortSignal`), `M7` (`personName` без `personId`), `H4/H5/M6` (правила CI и Rust-защиты).
2. В `src-tauri/src/kinopoisk_http.rs` добавлен Rust unit-тест `blocks_api_redirects_and_allows_bounded_https_artwork_redirects` (запустится при `cargo test`).
3. Все **118 ранее существовавших frontend-тестов** сохранены без изменений и продолжают проходить.

---

## 8. Результаты автоматических проверок

Окружение: macOS (Apple Silicon), Node `v26.15.1` (`/opt/homebrew/bin/node`), npm `11.21.3`.

| Проверка | Команда | Результат | Детали |
| --- | --- | --- | --- |
| TypeScript | `npm run lint` (`tsc --noEmit`) | **PASS** | 0 ошибок |
| ESLint | `npm run lint:eslint` (`eslint . --max-warnings 0`) | **PASS** | 0 ошибок, 0 предупреждений, **0 подавлений** (`eslint-suppressions.json` = `{}`) |
| Frontend тесты | `npm test` (`tsx --test src/utils/*.test.ts`) | **PASS** | **131/131 pass**, 0 fail, 0 skipped (~739 мс) |
| Git diff whitespace | `git diff --check` | **PASS** | 0 ошибок |
| Синтаксис серверных TS | `node --check server.ts api/kinopoisk/request.ts api/kinopoisk/resolve.ts` | **PASS** | 0 ошибок на Node v26.15.1 |
| Схема `vercel.json` | Тест `C1` в `npm test` | **PASS** | Валидная схема `rewrites` + `headers` |
| Согласованность `package.json` и `package-lock.json` | Read-only сверка root-зависимостей | **PASS** | 0 расхождений (`bun` CLI отсутствует локально; `bun.lock` не изменялся) |
| Rust `cargo check` | `cargo check` | **НЕ ВЫПОЛНЕНА** | `cargo` и `rustc` отсутствуют на этой машине |
| Rust `cargo test` | `cargo test` | **НЕ ВЫПОЛНЕНА** | `cargo` и `rustc` отсутствуют на этой машине |

---

## 9. Количество запросов Kinopoisk API до и после оптимизации

Измерено на изолированных mock-ответах OpenAPI (`src/utils/remediation.test.ts`, тест `H3 & M3`):

| Сценарий | До оптимизации | После оптимизации | Эффект |
| --- | --- | --- | --- |
| 1. Открытие карточки фильма (с `coverUrl` и 6 похожими) | до **10** (`film` + `staff` + `videos` + `similars` + 6×`film`) | **4** (`film`, `staff`, `videos`, `similars`; без `coverUrl`: **5** с 1×`images`) | **−60%** (−50% без `coverUrl`) |
| 2. Открытие карточки сериала (с `coverUrl` и 6 похожими) | до **11** (`film` + `staff` + `videos` + `similars` + `seasons` + 6×`film`) | **5** (`film`, `staff`, `videos`, `similars`, `seasons`; без `coverUrl`: **6**) | **−55%** (−45% без `coverUrl`) |
| 3. Повторное открытие карточки (в пределах TTL 15 мин) | **3–4** (`staff`, `videos`, `similars`, `seasons` не кэшировались) | **0** (полностью из ограниченного LRU-кэша) | **−100%** |
| 4. Открытие фильмографии (страница 1, 12+ работ) | **13** (`person` + 12×`film` параллельно) | **7** (`person` + 6×`film` с concurrency 3; повторно — **0**) | **−46%** (−100% при повторе) |
| 5. Загрузка следующей страницы каталога | **1** (но часто пустые страницы для сериалов/аниме/жанров) | **1** (фильмы/все/аниме) или **2** (сериалы+мини-сериалы / составной жанр / настроение); повторно — **0** | Релевантная выдача с 1-й страницы + кэш 5 мин |
| 6. Открытие главной страницы | **4** коллекции (+ рекомендации 1–3) при каждом промахе `routeViewCache` | **4** коллекции (+ рекомендации 1–3), при повторном открытии в пределах 5 мин — **0** | Кэш 5 мин + `AbortSignal` на рекомендациях |

---

## 10. Проверка пользовательских данных

- Хранилище v1 (`cinescope_library_v1`), v2 и v3 с резервными копиями (`v1_backup`, `v2_backup`, `v3_backup`) полностью сохранено; все 7 тестов в `src/utils/libraryStorage.test.ts` проходят без изменений.
- Идентификаторы TMDB (`movie:301`/`tv:301`) и Kinopoisk (`kinopoisk:301`) строго разделены; автоматического слияния неоднозначных ID нет.
- `withLibraryLock` защищён от зависания и потери возможности записи на старых WebView / при сбоях IndexedDB (тест `M4`).
- Пользователи после обновления без ключа Kinopoisk могут напрямую открыть «Моя коллекция», «История», «Офлайн-видео» и «Профиль» без принудительного демо-режима (`M3`).

---

## 11. Проверка офлайн-функциональности

- Манифесты v1/v2/v3, резервное копирование, сохранение `id`, `fileName`, `posterFileName`, `season`/`episode`, `positionSec`/`durationSec` и блокировка доменов TMDB сохранены без изменений.
- `kinopoisk_http.rs` разделяет политику редиректов: API-запросы `/api/*` с `X-API-KEY` никогда не следуют редиректам, а загрузка постеров допускает до 2 HTTPS-редиректов строго между проверенными хостами `is_artwork_host`.
- `offline.rs` дополнен `rename_manifest_with_retry` для Windows при `PermissionDenied` / OS error 5, 32 (без удаления существующего манифеста).
- Полная проверка на реальных бинарниках macOS/Windows требуется после компиляции Rust.

---

## 12. Финальная проверка отсутствия активных зависимостей TMDB

Повторный глобальный поиск по всему репозиторию (`tmdb`, `TMDB`, `themoviedb`, `api.themoviedb.org`, `image.tmdb.org`, `VITE_TMDB`, `tmdb_api_get`) подтвердил:
- Общее число совпадений снизилось с 164 до 159 (удалены `MoodMatchResult`, устаревшие комментарии и `api.themoviedb.org` из `adblock.rs`).
- **0 активных обращений к TMDB API или CDN** в исходном коде, сервере, Vercel, SW, CSP, capabilities, env и CI.
- Совпадения `api.themoviedb.org` / `image.tmdb.org` / `tmdb_api_get` / `VITE_TMDB_API_KEY` встречаются **только в 3 тестовых файлах** (`tmdbRetirement.test.ts`, `imageUrl.test.ts`, `adblockGuard.test.ts`), проверяющих их отсутствие/блокировку.
- Остальные совпадения относятся исключительно к legacy-совместимости (чтение старых `cinescope_library_v1`, `offline-library.json`, `cinescope_api_keys_v1`, `cinescope_kp_cache_v1`, `/api/kinopoisk/resolve`, QR payload), тестам и документации.

---

## 13–16. Готовность целевых платформ

- **13. macOS:** Готова к **тестовой сборке**. Все frontend-проверки, CSP, offline-модуль и CI-проверки (`build-macos` теперь запускает TS/ESLint/тесты/Cargo) настроены. Требуется реальная сборка `.dmg` и проверка на MacBook (включая обновление поверх v1.5.2 и `xattr -cr`).
- **14. Windows:** Готова к **тестовой сборке**. Обновлены `release-desktop.yml` (`npm ci`, ESLint, `cargo test`), portable-скрипт и retry атомарного `fs::rename`. Требуется реальная сборка NSIS/portable и проверка в WebView2 + Windows Defender.
- **15. Android TV / SberBox:** Готова к **тестовой сборке**. Защита от случайного релиза с `ephemeral-ci` keystore внедрена; `cargo check` для `armv7` и `aarch64` добавлен в CI; D-pad/QR/BYOK проверены тестами. Требуется реальный APK-билд и проверка на приставке (для теста обновления поверх старой версии — строго с исходным keystore!).
- **16. Web / PWA и Vercel:** Готова к **тестовому деплою**. Блокер `vercel.json` (`C1`) устранён и защищён тестом; `/api/kinopoisk/request` и `/api/kinopoisk/resolve` работают по единой строгой BYOK-политике (`M1`); добавлена опция хранения ключа только в памяти вкладки (`M2`); SW обновлён до `cinescope-static-v2`. Требуется реальный preview-деплой на Vercel для проверки `@vercel/node` с `.ts`-импортами и `with { type: 'json' }`.

---

## 17. Действия, которые должен выполнить владелец проекта

1. **Проверить Rust на машине с `cargo` (или в тестовом прогоне CI):** выполнить `cargo check --manifest-path src-tauri/Cargo.toml` и `cargo test --manifest-path src-tauri/Cargo.toml --lib` (для подтверждения `H5` и `M6`).
2. **Подтвердить постоянный Android keystore:** убедиться, что в GitHub Secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) сохранён именно тот keystore, которым подписывались ранее установленные на SberBox/Android TV версии CineScope (иначе обновление поверх старой версии невозможно без удаления).
3. **Провести smoke-тест с реальным ключом Kinopoisk Unofficial API:** проверить Главную, Каталог (Фильмы / Сериалы / Аниме / Составные жанры / Настроения), Быстрый поиск, Карточки (с `coverUrl` и без него), Фильмографии актёров и режиссёров, расход квоты в DevTools Network.
4. **Проверить preview-деплой на Vercel** (включая `POST /api/kinopoisk/request`, `POST /api/kinopoisk/resolve`, обновление SW `v1` → `v2` и отсутствие запросов к TMDB).
5. **Проверить реальные тестовые сборки на устройствах:** macOS `.dmg`, Windows NSIS + portable ZIP, Android TV APK + QR-сопряжение с телефона.
6. **Опционально (гигиена Git):** решить, нужно ли убрать runtime-кэш `.cache/kinopoisk-map.json` из отслеживания Git (`git rm --cached`) и добавить `.cache/` в `.gitignore` перед коммитом.
7. **После успешной проверки** выполнить Git-коммит, push и запуск релизных сборок самостоятельно.

---

## 18. Оставшиеся ограничения API и платформенные риски

- **Ограничения Kinopoisk Unofficial API:**
  - Максимум 400 результатов (20 страниц) на один поисковый поток `/api/v2.2/films`, по 1 жанру и 1 стране на запрос; для сложных комбинаций (несколько жанров, настроения, поджанры аниме) используется ограниченный набор до 2 серверных потоков + клиентская фильтрация.
  - В открытом OpenAPI-контракте нет аналога `include_adult=false` для списочных методов и нет поля профессии/known_for в `/api/v1/persons`.
  - В `/api/v2.2/films/{id}/videos` поддерживаются только встраиваемые YouTube-трейлеры; `KINOPOISK_WIDGET` и `YANDEX_DISK` не встраиваются.
  - Суточная квота бесплатного тарифа (500 запросов/сутки) остаётся ограничением провайдера; после оптимизации запас существенно увеличен, но при интенсивном листании фильмографий квота всё ещё может достигаться (обработка `402` останавливает повторы на 30 с).
- **Платформенные риски:**
  - На Tauri API-ключ по-прежнему хранится в `localStorage` WebView (`M2`, `PARTIALLY RESOLVED`); план дальнейшего усиления — перенос на `tauri-plugin-stronghold` или системный keyring с чтением ключа только внутри Rust-команды `kinopoisk_api_get` после тестирования на macOS, Windows и Android TV.
  - Локальное QR-сопряжение ТВ работает по LAN HTTP без TLS (одноразовый токен 5 мин, POST-тело, остановка сервера после передачи).
  - Совместимость `withLibraryLock` и отображения постеров на старом Android WebView (Chrome 87 / SberBox) и Windows WebView2 требует физической проверки.

---

## 19. Итоговый вердикт

### Готовность к тестовым сборкам: **GO**

Все критические (`C1`) и функциональные (`H1–H4`, `M1`, `M3–M5`, `M7`, `L1–L2`) проблемы устранены, регрессионные тесты (`131/131`), TypeScript и ESLint (`0` подавлений) пройдены. Можно переходить к самостоятельной подготовке **тестовых сборок** (Web/Vercel preview, macOS, Windows, Android TV) и выполнению проверок Rust/устройств.

### Готовность к production-релизу: **NO-GO**

До публичного production-релиза необходимо выполнить проверки, недоступные в текущей среде: компиляцию и прогон `cargo check`/`cargo test`, проверку с реальным ключом Kinopoisk API, тестовый деплой на Vercel и ручную приёмку тестовых сборок на реальных macOS, Windows, Android TV / SberBox и смартфоне (включая подтверждение постоянного keystore для обновления Android APK).

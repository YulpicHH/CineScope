import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  MonitorPlay,
  Moon,
  RefreshCw,
  Shield,
  Sun,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { useAppMode } from '../hooks/useAppMode';
import { useLibrary } from '../hooks/useLibrary';
import { useTheme } from '../hooks/useTheme';
import { clearKinopoiskClientCache } from '../services/kinopoisk';
import {
  checkPlayerBrowsers,
  clearAdblockDiagnostics,
  getAdblockStatus,
  getPlayerMode,
  hasStoredPlayerMode,
  refreshAdblockFilters,
  setPlayerMode,
  setupFirefoxAdblock,
  type AdblockStatusInfo,
  type AvailablePlayerBrowsers,
} from '../services/playerSettings';
import {
  detectClientPlatform,
  isAndroidTauri,
  isDesktopTauriRuntime,
  isTvMode,
  type DesktopPlatform,
} from '../utils/platform';
import {
  getDefaultPlayerMode,
  getPlayerModeOption,
  getPlayerModeOptions,
  type PlayerModeId,
} from '../utils/playerProfile';
import { getPlayerBrowserStatusInfo } from '../utils/quickSearch';

export function ProfilePage() {
  const { theme, setTheme } = useTheme();
  const {
    hasKinopoiskKey,
    openSettingsModal,
  } = useAppMode();
  const {
    watchlistItems,
    watchedItems,
    favoriteItems,
    items,
    clearAllData,
  } = useLibrary();

  const isDesktopTauri = isDesktopTauriRuntime();
  const isTvOrAndroid = isAndroidTauri() || isTvMode();
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [desktopPlatform, setDesktopPlatform] = useState<DesktopPlatform>(() =>
    detectClientPlatform(),
  );
  const [playerMode, setPlayerModeState] = useState<PlayerModeId>(() =>
    getPlayerMode(),
  );
  const [availableBrowsers, setAvailableBrowsers] =
    useState<AvailablePlayerBrowsers | null>(null);
  const [adblockStatus, setAdblockStatus] = useState<AdblockStatusInfo | null>(
    null,
  );
  const [adblockBusy, setAdblockBusy] = useState(false);
  const [adblockNotice, setAdblockNotice] = useState<string | null>(null);
  const [showAdblockDiag, setShowAdblockDiag] = useState(false);
  const [browserSavedMessage, setBrowserSavedMessage] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!isDesktopTauri) return;
    let active = true;
    void Promise.all([checkPlayerBrowsers(), getAdblockStatus()]).then(
      ([browsers, status]) => {
        if (!active) return;
        setAvailableBrowsers(browsers);
        setAdblockStatus(status);
        setDesktopPlatform(browsers.platform);
        if (!hasStoredPlayerMode()) {
          setPlayerModeState(getDefaultPlayerMode(browsers.platform));
        } else {
          setPlayerModeState(getPlayerMode(browsers.platform));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [isDesktopTauri]);

  const handleRefreshFilters = async () => {
    setAdblockBusy(true);
    setAdblockNotice(null);
    try {
      const updated = await refreshAdblockFilters();
      setAdblockStatus(updated);
      setAdblockNotice(
        `Фильтры обновлены: ${updated.cachedRuleCount} сетевых правил (RU AdList, AdGuard, EasyList).`,
      );
    } catch (err: unknown) {
      setAdblockNotice(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось обновить списки фильтрации. Используется встроенный резервный список.',
      );
    } finally {
      setAdblockBusy(false);
    }
  };

  const handleSetupFirefoxUblock = async () => {
    setAdblockBusy(true);
    setAdblockNotice(null);
    try {
      const updated = await setupFirefoxAdblock();
      setAdblockStatus(updated);
      const browsers = await checkPlayerBrowsers();
      setAvailableBrowsers(browsers);
      setAdblockNotice(
        updated.firefoxUblockInstalled
          ? 'Подписанный uBlock Origin установлен в изолированный профиль Firefox плеера.'
          : 'Не удалось установить uBlock Origin.',
      );
    } catch (err: unknown) {
      setAdblockNotice(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось загрузить uBlock Origin с addons.mozilla.org.',
      );
    } finally {
      setAdblockBusy(false);
    }
  };

  const handleClearDiagnostics = async () => {
    await clearAdblockDiagnostics();
    const updated = await getAdblockStatus();
    if (updated) {
      setAdblockStatus(updated);
    }
  };

  const handleSelectPlayerMode = (nextMode: PlayerModeId) => {
    const saved = setPlayerMode(nextMode, desktopPlatform);
    setPlayerModeState(saved);
    const option = getPlayerModeOption(saved, desktopPlatform);
    setBrowserSavedMessage(
      `Выбран режим «${option.label} (${option.badge === '4K' ? 'до 4K' : option.badge})» — применится при следующем нажатии «Смотреть».`,
    );
  };

  const playerModeOptions = getPlayerModeOptions(desktopPlatform);
  const activePlayerOption = getPlayerModeOption(playerMode, desktopPlatform);
  const browserStatus = getPlayerBrowserStatusInfo(
    playerMode,
    desktopPlatform,
    availableBrowsers,
  );

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-bold tracking-tight text-slate-950 dark:text-white sm:text-3xl">
          Профиль и настройки
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {isDesktopTauri
            ? 'Локальные настройки оформления, API-ключей, браузера для просмотра и управление сохранённой коллекцией.'
            : 'Локальные настройки оформления, API-ключей и управление сохранённой коллекцией.'}
        </p>
      </div>

      {/* Тема оформления */}
      <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-[#11151E]">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
            Оформление интерфейса
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Тёмная тема включена по умолчанию. Выбор сохраняется в браузере.
          </p>
        </div>

        <div
          role="group"
          aria-label="Выбор темы"
          className="inline-flex rounded-xl bg-slate-100 p-1 dark:bg-[#0B0E15]"
        >
          <button
            type="button"
            onClick={() => setTheme('dark')}
            aria-pressed={theme === 'dark'}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              theme === 'dark'
                ? 'bg-white text-slate-950 shadow-sm dark:bg-[#1B2230] dark:text-white'
                : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <Moon className="h-4 w-4" aria-hidden="true" />
            Тёмная
          </button>

          <button
            type="button"
            onClick={() => setTheme('light')}
            aria-pressed={theme === 'light'}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              theme === 'light'
                ? 'bg-white text-slate-950 shadow-sm dark:bg-[#1B2230] dark:text-white'
                : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <Sun className="h-4 w-4" aria-hidden="true" />
            Светлая
          </button>
        </div>
      </section>

      {/* Ключи API (BYOK) */}
      <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-[#11151E]">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
              Ключ Kinopoisk
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {hasKinopoiskKey
                ? 'Kinopoisk Unofficial API: ключ сохранён для каталога, поиска и просмотра.'
                : 'Kinopoisk Unofficial API: ключ не указан. Его можно добавить вручную или через QR на телевизоре.'}
            </p>
          </div>
          <KeyRound className="h-5 w-5 shrink-0 text-blue-500" aria-hidden="true" />
        </div>

        <button
          type="button"
          onClick={openSettingsModal}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          Настроить ключ Kinopoisk
        </button>
      </section>

      {/* Браузер для просмотра (отдельная панель для Windows и macOS) */}
      {isDesktopTauri ? (
        <section
          data-testid="player-mode-section"
          className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-[#11151E]"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
                  Браузер для просмотра
                </h2>
                {browserStatus ? (
                  <span
                    data-testid="browser-status-badge"
                    className={`text-xs font-medium ${
                      browserStatus.tone === 'ready'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : browserStatus.tone === 'warning'
                          ? 'text-amber-600 dark:text-amber-300'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {browserStatus.text}
                  </span>
                ) : null}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Выберите браузер, через который будет открываться окно просмотра по кнопке «Смотреть».
              </p>
            </div>
            <MonitorPlay
              className="h-5 w-5 shrink-0 text-blue-500"
              aria-hidden="true"
            />
          </div>

          <div
            role="radiogroup"
            aria-label="Выбор браузера для окна просмотра"
            className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-[#0B0E15]"
          >
            {playerModeOptions.map((option) => {
              const selected = playerMode === option.id;
              const isHighRes = option.badge === '4K';
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`player-mode-${option.id}`}
                  onClick={() => handleSelectPlayerMode(option.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-blue-500 ${
                    selected
                      ? 'bg-white text-slate-950 shadow-sm dark:bg-[#1B2230] dark:text-white'
                      : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  <span className="whitespace-nowrap">{option.label}</span>
                  <span
                    className={`whitespace-nowrap text-xs font-medium ${
                      isHighRes
                        ? selected
                          ? 'text-blue-600 dark:text-blue-300'
                          : 'text-blue-600/80 dark:text-blue-400/85'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {isHighRes ? 'до 4K' : option.badge}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {activePlayerOption.description}
          </p>

          {browserSavedMessage ? (
            <p
              role="status"
              data-testid="player-mode-saved-status"
              className="inline-flex items-center gap-2 text-xs font-medium text-emerald-600 dark:text-emerald-400"
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{browserSavedMessage}</span>
            </p>
          ) : null}

          {/* Защита от рекламы без VPN и диагностика */}
          <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5 dark:border-white/[0.06] dark:bg-[#0B0E15]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Shield className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                <span>Защита от рекламы без VPN</span>
              </div>
              {adblockStatus ? (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Встроенных доменов: {adblockStatus.builtinDomainCount}
                  {adblockStatus.cachedRuleCount > 0
                    ? ` · Кэш фильтров: ${adblockStatus.cachedRuleCount}`
                    : ' · Внешние списки не загружены'}
                </span>
              ) : null}
            </div>

            {playerMode === 'chrome_window' &&
            availableBrowsers?.chrome &&
            availableBrowsers.chromeAdblockActive === false ? (
              <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
                {availableBrowsers.chromeAdblockDisabledFound
                  ? 'В профиле Chrome обнаружено отключённое расширение-блокировщик (например, MV2 uBlock Origin). Установите и включите uBlock Origin Lite или AdGuard MV3 в Chrome — либо выберите Firefox / Встроенный плеер.'
                  : 'В профиле Chrome не найден активный блокировщик рекламы. В изолированном профиле видеореклама VAST не блокируется — установите uBlock Origin Lite / AdGuard в Chrome или выберите Firefox / Встроенный плеер.'}
              </p>
            ) : null}

            {playerMode === 'edge_window' &&
            availableBrowsers?.edge &&
            availableBrowsers.edgeAdblockActive === false ? (
              <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
                {availableBrowsers.edgeAdblockDisabledFound
                  ? 'В профиле Edge обнаружено отключённое расширение-блокировщик. Включите uBlock Origin / AdGuard в Edge или выберите Встроенный плеер / Firefox.'
                  : 'В профиле Edge не найден активный блокировщик рекламы. Установите uBlock Origin / AdGuard в Edge или используйте Встроенный плеер (WebView2 4K).'}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={adblockBusy}
                onClick={() => void handleRefreshFilters()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:bg-[#11151E] dark:text-slate-200 dark:hover:bg-white/10"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${adblockBusy ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Обновить фильтры рекламы</span>
              </button>

              {playerMode === 'firefox_window' &&
              availableBrowsers?.firefox &&
              !adblockStatus?.firefoxUblockInstalled ? (
                <button
                  type="button"
                  disabled={adblockBusy}
                  onClick={() => void handleSetupFirefoxUblock()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-400/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300"
                >
                  <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Подключить uBlock Origin в Firefox</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={async () => {
                  const next = !showAdblockDiag;
                  setShowAdblockDiag(next);
                  if (next) {
                    const fresh = await getAdblockStatus();
                    if (fresh) setAdblockStatus(fresh);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
              >
                <span>
                  {showAdblockDiag
                    ? 'Скрыть диагностику'
                    : `Диагностика (${adblockStatus?.recentDiagnostics.length ?? 0})`}
                </span>
              </button>
            </div>

            {adblockNotice ? (
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {adblockNotice}
              </p>
            ) : null}

            {showAdblockDiag ? (
              <div className="space-y-2 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.06]">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Записываются только домены и очищенные префиксы путей без API-ключей, cookies и параметров запроса.
                  </p>
                  {(adblockStatus?.recentDiagnostics.length ?? 0) > 0 ? (
                    <button
                      type="button"
                      onClick={() => void handleClearDiagnostics()}
                      className="shrink-0 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
                    >
                      Очистить
                    </button>
                  ) : null}
                </div>
                {adblockStatus && adblockStatus.recentDiagnostics.length > 0 ? (
                  <div className="max-h-40 space-y-1 overflow-y-auto font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    {adblockStatus.recentDiagnostics.slice(0, 25).map((entry) => (
                      <div
                        key={`${entry.host}|${entry.pathPrefix}|${entry.category}|${entry.resourceType}|${entry.action}`}
                        className="flex items-center justify-between gap-2 rounded bg-white/80 px-2 py-1 dark:bg-white/[0.03]"
                      >
                        <span className="truncate">
                          [{entry.category}/{entry.resourceType}] {entry.host}
                          {entry.pathPrefix}
                        </span>
                        <span className="shrink-0 tabular-nums text-slate-500">
                          ×{entry.count}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Пока нет перехваченных событий во встроенном плеере за текущую сессию.
                  </p>
                )}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Информация о блокировке рекламы на Android TV / SberBox */}
      {isTvOrAndroid ? (
        <section
          data-testid="tv-adblock-guidance-section"
          className="space-y-3 rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-[#11151E]"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
                Защита от рекламы на Android TV / SberBox
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                На телевизоре и приставке видео открывается во внешнем системном браузере, поэтому CineScope технически не может перехватывать сетевые запросы этого браузера напрямую.
              </p>
            </div>
            <Shield className="h-5 w-5 shrink-0 text-blue-500" aria-hidden="true" />
          </div>
          <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            <li>
              <strong className="text-slate-900 dark:text-white">Частный DNS без VPN и root:</strong>{' '}
              в настройках сети приставки или роутера укажите DNS-сервер{' '}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-white/10">
                dns.adguard-dns.com
              </code>{' '}
              — это блокирует большинство рекламных доменов и VAST-сетей во внешнем браузере.
            </li>
            <li>
              <strong className="text-slate-900 dark:text-white">ТВ-браузер со встроенным AdBlock:</strong>{' '}
              установите браузер с поддержкой фильтрации рекламы (например, TV Bro с включённым AdBlock) и выберите его для открытия ссылок.
            </li>
          </ul>
        </section>
      ) : null}

      {/* Локальные данные */}
      <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-white/[0.08] dark:bg-[#11151E]">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
            Локальное хранилище
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Все списки, оценки и история хранятся только в localStorage вашего браузера без аккаунта и сервера.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 rounded-xl bg-slate-50 p-4 text-center dark:bg-[#0B0E15]">
          <div>
            <p className="font-display text-xl font-bold tabular-nums text-slate-950 dark:text-white">
              {watchlistItems.length}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Посмотреть позже</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold tabular-nums text-slate-950 dark:text-white">
              {watchedItems.length}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Просмотрено</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold tabular-nums text-slate-950 dark:text-white">
              {favoriteItems.length}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Избранное</p>
          </div>
        </div>

        <button
          type="button"
          disabled={items.length === 0}
          onClick={() => setConfirmClearOpen(true)}
          className="inline-flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Очистить локальные данные
        </button>
      </section>

      <ConfirmDialog
        open={confirmClearOpen}
        title="Очистить всю коллекцию и историю?"
        description="Это действие полностью удалит списки «Посмотреть позже», «Просмотрено», «Избранное», личные оценки и историю просмотров из браузера."
        confirmLabel="Очистить всё"
        destructive
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={() => {
          clearAllData();
          clearKinopoiskClientCache();
          setConfirmClearOpen(false);
        }}
      />
    </div>
  );
}

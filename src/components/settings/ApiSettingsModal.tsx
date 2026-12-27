import { useLocation, useNavigate } from 'react-router-dom';
import { KinopoiskError } from '../../services/kinopoiskApi/errors';
import { kinopoiskApi } from '../../services/kinopoiskApi/client';
import { isSessionOnlyKinopoiskKey } from '../../services/apiKeys';
import { isOfflineSupported } from '../../services/offlineService';
import { useLibrary } from '../../hooks/useLibrary';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  HardDrive,
  History,
  KeyRound,
  Library,
  Loader2,
  Play,
  Share,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { useAppMode } from '../../hooks/useAppMode';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { hasInternalWhitespace } from '../../utils/apiKeysRules';
import {
  isTauriRuntime,
  isTvMode,
  openExternalUrl,
} from '../../utils/platform';
import {
  normalizePairingPayload,
  type TvPairingPayload,
} from '../../services/tvPairing';
import { TvQrPairingPanel } from './TvQrPairingPanel';

function temporaryKinopoiskError(error: unknown): boolean {
  return error instanceof KinopoiskError &&
    ['network', 'timeout', 'server_error', 'rate_limited', 'quota_exhausted'].includes(error.code);
}

const KINOPOISK_API_URL = 'https://kinopoiskapiunofficial.tech';

export function ApiSettingsModal() {
  const {
    hasApiKey,
    hasUserKeys,
    userKinopoiskApiKey,
    needsSetup,
    settingsModalOpen,
    closeSettingsModal,
    saveApiKeys,
    clearApiKeys,
    enterDemoMode,
  } = useAppMode();

  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { items: libraryItems } = useLibrary();
  const localRoute = /^\/(?:library|history|downloads|profile)(?:\/|$)/.test(pathname) ||
    /^\/title\/(?:movie|tv|kinopoisk)\//.test(pathname);
  const isFirstRun = needsSetup && !settingsModalOpen && !localRoute;
  const isOpen = isFirstRun || settingsModalOpen;

  const [kinopoiskInput, setKinopoiskInput] = useState(userKinopoiskApiKey);
  const [showKpKey, setShowKpKey] = useState(false);
  const [rememberOnDevice, setRememberOnDevice] = useState(() => !isSessionOnlyKinopoiskKey());
  const [validating, setValidating] = useState(false);
  const [canSaveOffline, setCanSaveOffline] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const prevOpenRef = useRef(false);
  const isAnyTauri = isTauriRuntime();
  const offlineSupported = isOfflineSupported();
  const tvMode = isTvMode();
  const { isIOSSafari, canPromptInstall, triggerInstall } = usePWAInstall();

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (isOpen && !wasOpen) {
      setKinopoiskInput(userKinopoiskApiKey);
      setShowKpKey(false);
      setRememberOnDevice(!isSessionOnlyKinopoiskKey());
      setCanSaveOffline(false);
      setErrorMessage(null);
      setInfoMessage(null);
    }
  }, [isOpen, userKinopoiskApiKey]);

  useEffect(() => {
    if (!isOpen || isFirstRun) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !validating) {
        closeSettingsModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isFirstRun, validating, closeSettingsModal]);

  if (!isOpen) return null;

  const handleExternalLinkClick = (
    event: MouseEvent<HTMLAnchorElement>,
    url: string,
  ) => {
    if (isTauriRuntime()) {
      event.preventDefault();
      void openExternalUrl(url);
    }
  };

  const applyKinopoiskKey = async (raw: string) => {
    if (validating) return;
    const key = raw.trim();
    setErrorMessage(null);
    setInfoMessage(null);
    setCanSaveOffline(false);
    if (!key || hasInternalWhitespace(key)) {
      setErrorMessage('Введите ключ Kinopoisk без пробелов или включите демо-режим.');
      return;
    }
    setValidating(true);
    try {
      await kinopoiskApi.validateKey(key);
      saveApiKeys({ tmdbApiKey: '', kinopoiskApiKey: key }, { persist: isAnyTauri || rememberOnDevice });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Не удалось проверить ключ Кинопоиска.');
      setCanSaveOffline(temporaryKinopoiskError(error));
    } finally {
      setValidating(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void applyKinopoiskKey(kinopoiskInput);
  };

  const handleSaveWithoutNetworkCheck = () => {
    const key = kinopoiskInput.trim();
    if (!validating && key && !hasInternalWhitespace(key)) {
      saveApiKeys({ tmdbApiKey: '', kinopoiskApiKey: key }, { persist: isAnyTauri || rememberOnDevice });
    }
  };

  const handleOpenLocalSection = (targetPath: string) => {
    closeSettingsModal();
    navigate(targetPath);
  };

  const handleQrKeysReceived = (payload: TvPairingPayload) => {
    if (validating) return;
    const normalized = normalizePairingPayload(payload);
    if (!normalized.ok || !normalized.payload.kinopoiskApiKey) {
      setErrorMessage('Передайте ключ Kinopoisk с телефона.');
      return;
    }
    const key = normalized.payload.kinopoiskApiKey;
    setKinopoiskInput(key);
    void applyKinopoiskKey(key);
  };

  const handleClearKeys = () => {
    if (validating) return;
    clearApiKeys();
    setKinopoiskInput('');
    setErrorMessage(null);
    setInfoMessage('Сохранённые пользовательские ключи удалены с этого устройства.');
  };

  return (
    <div
      className="safe-modal-inset tv-modal-overscan fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-settings-modal-title"
      data-testid="api-settings-modal"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isFirstRun && !validating) {
          closeSettingsModal();
        }
      }}
    >
      <div
        className={`safe-modal-panel relative w-full overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#11151E] text-[#F3F5F9] shadow-2xl ${
          tvMode ? 'max-w-4xl' : 'max-w-lg'
        }`}
      >
        {/* Верхняя полоса заголовка */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] px-6 py-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-blue-400">
              {isFirstRun ? (
                <Film className="h-5 w-5" aria-hidden="true" />
              ) : (
                <KeyRound className="h-5 w-5" aria-hidden="true" />
              )}
              <span className="font-display text-sm font-semibold tracking-tight text-slate-300">
                CineScope
              </span>
            </div>
            <h2
              id="api-settings-modal-title"
              className="font-display text-xl font-bold tracking-tight text-white"
            >
              {isFirstRun ? 'Подключение Kinopoisk API' : 'Настройки ключа Kinopoisk'}
            </h2>
            <p className="text-sm text-slate-400">
              {isFirstRun
                ? 'Укажите собственный ключ Kinopoisk Unofficial API для живого каталога, откройте локальную коллекцию или начните с демо-режима.'
                : 'Обновите или очистите ключ Kinopoisk — изменения применятся сразу без перезапуска.'}
            </p>
          </div>

          {!isFirstRun ? (
            <button
              type="button"
              onClick={closeSettingsModal}
              disabled={validating}
              aria-label="Закрыть настройки"
              data-testid="close-api-settings-button"
              data-tv-modal-close="true"
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className={tvMode ? 'grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_310px]' : ''}>
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 px-6 py-5">
          {/* Поле Kinopoisk Unofficial API Key */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <label
                htmlFor="kinopoisk-api-key-input"
                className="text-sm font-semibold text-white"
              >
                Kinopoisk Unofficial API Key{' '}
                <span className="font-normal text-slate-400">(основной каталог)</span>
              </label>
              <a
                href={KINOPOISK_API_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => handleExternalLinkClick(e, KINOPOISK_API_URL)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-blue-400 transition-colors hover:text-blue-300"
              >
                <span>Получить ключ</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>

            <div className="relative">
              <input
                id="kinopoisk-api-key-input"
                data-testid="kinopoisk-api-key-input"
                data-tv-autofocus="true"
                type={showKpKey ? 'text' : 'password'}
                value={kinopoiskInput}
                onChange={(e) => {
                  setKinopoiskInput(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="Вставьте UUID-ключ Kinopoisk Unofficial API"
                autoComplete="off"
                spellCheck={false}
                disabled={validating}
                className="w-full rounded-xl border border-white/12 bg-[#090B10] py-2.5 pl-3.5 pr-11 font-mono text-base text-white placeholder:font-sans placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-60 sm:text-sm"
              />
              <button
                type="button"
                onClick={() => setShowKpKey((v) => !v)}
                aria-label={
                  showKpKey ? 'Скрыть ключ Kinopoisk' : 'Показать ключ Kinopoisk'
                }
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                {showKpKey ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Основной ключ для каталога, поиска, карточек фильмов, фильмографий и кнопки «Смотреть».
            </p>

            {!isAnyTauri ? (
              <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={rememberOnDevice}
                  onChange={(e) => setRememberOnDevice(e.target.checked)}
                  disabled={validating}
                  data-testid="remember-api-key-checkbox"
                  className="h-3.5 w-3.5 rounded border-white/20 bg-[#090B10] text-blue-600 focus:ring-blue-500"
                />
                <span>Запомнить ключ в этом браузере (иначе — только на текущую сессию вкладки)</span>
              </label>
            ) : null}
          </div>

          {errorMessage ? (
            <div
              role="alert"
              data-testid="api-key-error"
              className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-400"
                aria-hidden="true"
              />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {infoMessage ? (
            <div
              role="status"
              data-testid="api-key-info"
              className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-200"
            >
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
                aria-hidden="true"
              />
              <span>{infoMessage}</span>
            </div>
          ) : null}

          {/* Кнопки действий */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              {!isFirstRun && hasUserKeys ? (
                <button
                  type="button"
                  onClick={handleClearKeys}
                  disabled={validating}
                  data-testid="clear-api-keys-button"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Очистить ключи
                </button>
              ) : null}

              {isFirstRun || !hasApiKey ? (
                <button
                  type="button"
                  onClick={enterDemoMode}
                  disabled={validating}
                  data-testid="continue-demo-button"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2.5 text-sm font-medium text-slate-200 transition-colors hover:bg-white/[0.12] disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Продолжить в демо-режиме
                </button>
              ) : null}
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {canSaveOffline ? (
                <button
                  type="button"
                  disabled={validating}
                  onClick={handleSaveWithoutNetworkCheck}
                  data-testid="save-api-keys-offline-button"
                  className="inline-flex items-center justify-center whitespace-nowrap rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2.5 text-sm font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 focus-visible:outline-2 focus-visible:outline-amber-400 disabled:opacity-60"
                >
                  Сохранить без проверки
                </button>
              ) : null}

              <button
                type="submit"
                disabled={validating}
                data-testid="save-api-keys-button"
                className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:cursor-wait disabled:opacity-70"
              >
                {validating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Проверка ключа...
                  </>
                ) : (
                  'Сохранить'
                )}
              </button>
            </div>
          </div>

          {/* Подсказка установки PWA на экран «Домой» (только в веб-браузере вне standalone, вне Tauri и вне ТВ-режима) */}
          {!isAnyTauri && !tvMode && (isIOSSafari || canPromptInstall) ? (
            <div
              data-testid="pwa-install-hint"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/10 bg-[#090B10] px-3.5 py-2.5 text-xs text-slate-300"
            >
              {isIOSSafari ? (
                <div className="flex items-start gap-2.5 leading-relaxed">
                  <Share
                    className="mt-0.5 h-4 w-4 shrink-0 text-blue-400"
                    aria-hidden="true"
                  />
                  <span>
                    Установить на iPhone: нажмите{' '}
                    <strong className="font-semibold text-white">Поделиться</strong>{' '}
                    →{' '}
                    <strong className="font-semibold text-white">
                      На экран «Домой»
                    </strong>
                    .
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <Smartphone
                      className="h-4 w-4 shrink-0 text-blue-400"
                      aria-hidden="true"
                    />
                    <span>Установить CineScope как приложение</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void triggerInstall()}
                    className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-500"
                  >
                    Установить
                  </button>
                </>
              )}
            </div>
          ) : null}

          {isFirstRun || !hasApiKey ? (
            <div
              data-testid="local-data-shortcuts"
              className="space-y-2 rounded-xl border border-white/[0.08] bg-[#090B10]/80 px-3.5 py-3"
            >
              <p className="text-xs font-medium text-slate-300">
                Открыть локальные данные без ключа и интернета:
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={validating}
                  data-testid="open-local-library-button"
                  onClick={() => handleOpenLocalSection('/library')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.12] disabled:opacity-50"
                >
                  <Library className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    Моя коллекция{libraryItems.length > 0 ? ` (${libraryItems.length})` : ''}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={validating}
                  data-testid="open-local-history-button"
                  onClick={() => handleOpenLocalSection('/history')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.12] disabled:opacity-50"
                >
                  <History className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>История</span>
                </button>
                {offlineSupported ? (
                  <button
                    type="button"
                    disabled={validating}
                    data-testid="open-local-downloads-button"
                    onClick={() => handleOpenLocalSection('/downloads')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.12] disabled:opacity-50"
                  >
                    <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Офлайн-видео</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex items-center gap-2 border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <span>
              {isAnyTauri || rememberOnDevice
                ? 'Ключ хранится локально на устройстве и передаётся только в Kinopoisk API.'
                : 'Ключ хранится только в памяти этой вкладки и очистится после её закрытия.'}
            </span>
          </div>
        </form>

        {tvMode ? (
          <TvQrPairingPanel
            active={isOpen}
            busy={validating}
            onKeysReceived={(payload) => void handleQrKeysReceived(payload)}
          />
        ) : null}
        </div>
      </div>
    </div>
  );
}

import type { OfflineTitleReference } from '../../utils/offlineHelpers';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Radio,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import {
  checkOfflineDeps,
  closeCaptureWindow,
  formatStreamTypeLabel,
  getOfflineDepsInstallHint,
  isValidManualStreamUrl,
  mergeDetectedStreams,
  openCaptureWindow,
  startOfflineDownload,
  subscribeStreamDetected,
  truncateStreamUrl,
  type DetectedStreamEvent,
  type OfflineDepsInfo,
  type OfflineMediaType,
} from '../../services/offlineService';

export type OfflineDownloadTarget = OfflineTitleReference & {
  mediaType: OfflineMediaType;
  title: string;
  originalTitle?: string | null;
  year?: number | null;
  overview?: string | null;
  posterUrl?: string | null;
  watchUrl?: string | null;
}

interface OfflineDownloadModalProps {
  open: boolean;
  target: OfflineDownloadTarget | null;
  onClose: () => void;
  onDownloadStarted?: () => void;
}

export function OfflineDownloadModal({
  open,
  target,
  onClose,
  onDownloadStarted,
}: OfflineDownloadModalProps) {
  const [deps, setDeps] = useState<OfflineDepsInfo | null>(null);
  const [checkingDeps, setCheckingDeps] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [captureActive, setCaptureActive] = useState(false);
  const [openingCapture, setOpeningCapture] = useState(false);
  const [streams, setStreams] = useState<DetectedStreamEvent[]>([]);

  const [seasonInput, setSeasonInput] = useState('1');
  const [episodeInput, setEpisodeInput] = useState('1');
  const [episodeTitle, setEpisodeTitle] = useState('');

  const [manualOpen, setManualOpen] = useState(false);
  const [manualUrl, setManualUrl] = useState('');
  const [manualReferer, setManualReferer] = useState('');

  const [startingUrl, setStartingUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [startedTitle, setStartedTitle] = useState<string | null>(null);

  const refreshDeps = useCallback(async () => {
    setCheckingDeps(true);
    try {
      const info = await checkOfflineDeps();
      setDeps(info);
    } catch {
      // Игнорируем ошибку опроса зависимостей
    } finally {
      setCheckingDeps(false);
    }
  }, []);

  const handleClose = useCallback(() => {
    setCaptureActive(false);
    void closeCaptureWindow();
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open || !target) return;

    setStreams([]);
    setCaptureActive(false);
    setErrorMessage(null);
    setStartedTitle(null);
    setManualUrl('');
    setManualReferer(target.watchUrl ?? '');
    setManualOpen(!target.watchUrl);
    setSeasonInput('1');
    setEpisodeInput('1');
    setEpisodeTitle('');

    void refreshDeps();

    let disposed = false;
    let unlisten: (() => void) | null = null;

    void subscribeStreamDetected((stream) => {
      if (disposed) return;
      setStreams((prev) => mergeDetectedStreams(prev, stream));
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKeyDown);
      if (unlisten) unlisten();
      void closeCaptureWindow();
    };
  }, [open, target, refreshDeps, handleClose]);

  if (!open || !target) return null;

  const isSeries = target.mediaType === 'tv';
  const depsReady = deps ? deps.ready : true;
  const installHint = getOfflineDepsInstallHint(deps?.platform ?? 'macos');

  const parsePositiveInt = (raw: string): number | null => {
    const num = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(num) && num > 0 ? num : null;
  };

  const handleOpenCapture = async () => {
    if (!target.watchUrl) return;
    setErrorMessage(null);
    setOpeningCapture(true);
    try {
      await openCaptureWindow(target.watchUrl, target.title);
      setCaptureActive(true);
    } catch (err: unknown) {
      setErrorMessage(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось открыть окно плеера для перехвата потока.',
      );
    } finally {
      setOpeningCapture(false);
    }
  };

  const triggerDownload = async (params: {
    streamUrl: string;
    referer?: string | null;
    origin?: string | null;
    userAgent?: string | null;
    qualityLabel?: string | null;
  }) => {
    setErrorMessage(null);
    setStartingUrl(params.streamUrl);
    try {
      const season = isSeries ? parsePositiveInt(seasonInput) : null;
      const episode = isSeries ? parsePositiveInt(episodeInput) : null;
      const cleanEpTitle = isSeries ? episodeTitle.trim() || null : null;

      await startOfflineDownload({
        ...(target.kinopoiskId !== undefined ? { kinopoiskId: target.kinopoiskId } : { tmdbId: target.tmdbId }),
        mediaType: target.mediaType,
        title: target.title,
        originalTitle: target.originalTitle ?? null,
        year: target.year ?? null,
        overview: target.overview ?? null,
        posterUrl: target.posterUrl ?? null,
        season,
        episode,
        episodeTitle: cleanEpTitle,
        qualityLabel: params.qualityLabel ?? null,
        streamUrl: params.streamUrl,
        referer: params.referer ?? null,
        origin: params.origin ?? null,
        userAgent: params.userAgent ?? null,
      });

      setCaptureActive(false);
      void closeCaptureWindow();
      setStartedTitle(
        isSeries && season && episode
          ? `${target.title} · S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
          : target.title,
      );
      onDownloadStarted?.();
    } catch (err: unknown) {
      setErrorMessage(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось запустить скачивание.',
      );
    } finally {
      setStartingUrl(null);
    }
  };

  const handleManualDownload = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = manualUrl.trim();
    if (!isValidManualStreamUrl(trimmed)) {
      setErrorMessage(
        'Введите корректную http(s)-ссылку на поток (.m3u8, .mpd или .mp4).',
      );
      return;
    }
    const cleanRef = manualReferer.trim() || null;
    let cleanOrigin: string | null = null;
    if (cleanRef) {
      try {
        cleanOrigin = new URL(cleanRef).origin;
      } catch {
        cleanOrigin = null;
      }
    }
    await triggerDownload({
      streamUrl: trimmed,
      referer: cleanRef,
      origin: cleanOrigin,
    });
  };

  const handleCopyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText(installHint.command);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard недоступен
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-download-modal-title"
      data-testid="offline-download-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-[#11151E]">
        {/* Шапка модалки */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200/80 px-6 py-4 dark:border-white/[0.08]">
          <div className="min-w-0">
            <h2
              id="offline-download-modal-title"
              className="font-display text-lg font-bold text-slate-900 dark:text-white"
            >
              Скачать для офлайн-просмотра
            </h2>
            <p className="mt-0.5 truncate text-sm text-slate-500 dark:text-slate-400">
              {target.title}
              {target.year ? ` · ${target.year}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Закрыть окно скачивания"
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Контент */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Предупреждение о зависимостях */}
          {deps && !deps.ready ? (
            <div className="rounded-xl border border-amber-300/70 bg-amber-50/90 p-4 text-sm text-amber-950 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-100">
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="font-semibold">
                    Нужны утилиты для загрузки видео ({!deps.hasYtDlp && !deps.hasFfmpeg ? 'yt-dlp и ffmpeg' : !deps.hasYtDlp ? 'yt-dlp' : 'ffmpeg'})
                  </p>
                  <p className="text-xs leading-relaxed opacity-90">
                    Выполните в терминале ({installHint.platformLabel}):
                  </p>
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-300/60 bg-white/80 px-3 py-2 font-mono text-xs text-slate-900 dark:border-white/10 dark:bg-black/40 dark:text-slate-100">
                    <span className="flex items-center gap-2 truncate">
                      <Terminal className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
                      <code className="truncate">{installHint.command}</code>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyInstallCmd()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-white/10"
                    >
                      {copiedCmd ? (
                        <>
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          Скопировано
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          Копировать
                        </>
                      )}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="text-xs opacity-80">{installHint.note}</span>
                    <button
                      type="button"
                      onClick={() => void refreshDeps()}
                      disabled={checkingDeps}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-white/70 px-2.5 py-1 text-xs font-semibold text-amber-900 transition-colors hover:bg-white dark:border-amber-400/30 dark:bg-white/10 dark:text-amber-100 dark:hover:bg-white/15"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${checkingDeps ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      Проверить снова
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* Сообщение об успешном запуске загрузки */}
          {startedTitle ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200">
              <div className="flex items-center gap-2.5">
                <Check className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span>
                  Загрузка <span className="font-semibold">{startedTitle}</span> добавлена в очередь.
                </span>
              </div>
              <Link
                to="/downloads"
                onClick={handleClose}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500"
              >
                Открыть «Офлайн»
              </Link>
            </div>
          ) : null}

          {/* Ошибка */}
          {errorMessage ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-4 py-3 text-xs leading-relaxed text-rose-800 dark:text-rose-200"
            >
              {errorMessage}
            </div>
          ) : null}

          {/* Поля сезона и серии для сериалов */}
          {isSeries ? (
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.03]">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Параметры серии
              </p>
              <div className="mt-2.5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="block">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Сезон
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={seasonInput}
                    onChange={(e) => setSeasonInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-500 focus:outline-none dark:border-white/15 dark:bg-[#090B10] dark:text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Серия
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={episodeInput}
                    onChange={(e) => setEpisodeInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-500 focus:outline-none dark:border-white/15 dark:bg-[#090B10] dark:text-white"
                  />
                </label>
                <label className="col-span-2 block">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Название серии (необязательно)
                  </span>
                  <input
                    type="text"
                    value={episodeTitle}
                    onChange={(e) => setEpisodeTitle(e.target.value)}
                    placeholder="Например: Пилот"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/15 dark:bg-[#090B10] dark:text-white"
                  />
                </label>
              </div>
            </div>
          ) : null}

          {/* Шаг 1: Перехват потока через встроенное окно */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Автоперехват видеопотока
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Откройте плеер, выберите озвучку/качество и нажмите Play — найденные потоки появятся ниже.
                </p>
              </div>
              {target.watchUrl ? (
                <button
                  type="button"
                  onClick={() => void handleOpenCapture()}
                  disabled={openingCapture}
                  data-testid="open-capture-window-button"
                  className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
                >
                  {openingCapture ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {captureActive
                      ? 'Открыть окно плеера снова'
                      : 'Открыть плеер для выбора потока'}
                  </span>
                </button>
              ) : (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Ссылка на плеер не найдена — вставьте поток вручную ниже.
                </span>
              )}
            </div>

            {/* Список перехваченных потоков */}
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/50 dark:border-white/[0.08] dark:bg-white/[0.02]">
              {streams.length === 0 ? (
                <div className="flex items-center gap-3 px-4 py-5 text-xs text-slate-500 dark:text-slate-400">
                  <Radio
                    className={`h-4 w-4 shrink-0 ${
                      captureActive ? 'animate-pulse text-blue-500' : 'opacity-60'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {captureActive
                      ? 'Ожидание видеопотока… Запустите воспроизведение в открывшемся окне плеера.'
                      : 'Пока не найдено ни одного потока. Нажмите «Открыть плеер для выбора потока» выше.'}
                  </span>
                </div>
              ) : (
                <ul className="divide-y divide-slate-200/80 dark:divide-white/[0.06]">
                  {streams.map((stream) => {
                    const isStarting = startingUrl === stream.url;
                    return (
                      <li
                        key={stream.url}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                              {formatStreamTypeLabel(stream.streamType)}
                            </span>
                            <span className="text-slate-400">·</span>
                            <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                              {stream.host || 'Видеопоток'}
                            </span>
                          </div>
                          <p
                            title={stream.url}
                            className="mt-0.5 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400"
                          >
                            {truncateStreamUrl(stream.url, 84)}
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={!depsReady || Boolean(startingUrl)}
                          onClick={() =>
                            void triggerDownload({
                              streamUrl: stream.url,
                              referer: stream.referer,
                              origin: stream.origin,
                              userAgent: stream.userAgent,
                              qualityLabel: formatStreamTypeLabel(stream.streamType),
                            })
                          }
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-blue-400 dark:hover:text-white"
                        >
                          {isStarting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>Скачать</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* Шаг 2: Ручной ввод URL */}
          <div className="rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => setManualOpen((prev) => !prev)}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-700 transition-colors hover:text-slate-950 dark:text-slate-300 dark:hover:text-white"
            >
              <span>Вставить ссылку на поток вручную (.m3u8 / .mpd / .mp4)</span>
              {manualOpen ? (
                <ChevronUp className="h-4 w-4 opacity-70" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 opacity-70" aria-hidden="true" />
              )}
            </button>

            {manualOpen ? (
              <form
                onSubmit={(e) => void handleManualDownload(e)}
                className="space-y-3 border-t border-slate-200/80 px-4 py-3.5 dark:border-white/[0.08]"
              >
                <label className="block">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    URL видеопотока
                  </span>
                  <input
                    type="url"
                    required
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="https://example.com/hls/master.m3u8"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/15 dark:bg-[#090B10] dark:text-white"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Referer (необязательно)
                  </span>
                  <input
                    type="url"
                    value={manualReferer}
                    onChange={(e) => setManualReferer(e.target.value)}
                    placeholder="https://..."
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/15 dark:bg-[#090B10] dark:text-white"
                  />
                </label>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!depsReady || Boolean(startingUrl) || !manualUrl.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {startingUrl && startingUrl === manualUrl.trim() ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Скачать по ссылке</span>
                  </button>
                </div>
              </form>
            ) : null}
          </div>
        </div>

        {/* Подвал модалки */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 px-6 py-3.5 text-xs text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
          <span>Файлы сохраняются локально в формате MP4 и доступны без интернета.</span>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-slate-300 px-3.5 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}

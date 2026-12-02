import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Film,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { OfflineVideoPlayer } from '../components/offline/OfflineVideoPlayer';
import {
  buildOfflinePosterUrl,
  cancelOfflineDownload,
  checkOfflineDeps,
  computeWatchProgressPercent,
  deleteOfflineItem,
  formatBytes,
  formatDownloadStatusLabel,
  formatEpisodeLabel,
  formatTimecode,
  getOfflineDepsInstallHint,
  isOfflineSupported,
  listOfflineItems,
  subscribeOfflineProgress,
  type OfflineActiveDownload,
  type OfflineDepsInfo,
  type OfflineMediaItem,
} from '../services/offlineService';

function OfflinePosterThumb({
  src,
  title,
  progressPercent,
}: {
  src: string | null;
  title: string;
  progressPercent: number;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-slate-200 dark:bg-[#171C28]">
      {src && !failed ? (
        <img
          src={src}
          alt={title}
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-200 via-slate-100 to-slate-200 p-4 text-center text-slate-500 dark:from-[#161B26] dark:via-[#11151E] dark:to-[#0D1017] dark:text-slate-400">
          <Film className="h-8 w-8 opacity-60" aria-hidden="true" />
          <span className="line-clamp-3 text-xs font-medium">{title}</span>
        </div>
      )}

      {progressPercent > 0 ? (
        <div
          aria-label={`Просмотрено ${progressPercent}%`}
          className="absolute inset-x-0 bottom-0 h-1 bg-black/55"
        >
          <div
            className="h-full bg-blue-500 transition-all"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function DownloadsPage() {
  const supported = isOfflineSupported();

  const [baseUrl, setBaseUrl] = useState('');
  const [items, setItems] = useState<OfflineMediaItem[]>([]);
  const [activeDownloads, setActiveDownloads] = useState<OfflineActiveDownload[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [deps, setDeps] = useState<OfflineDepsInfo | null>(null);
  const [checkingDeps, setCheckingDeps] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [playingItem, setPlayingItem] = useState<OfflineMediaItem | null>(null);
  const [pendingDelete, setPendingDelete] = useState<OfflineMediaItem | null>(null);
  const [cancellingIds, setCancellingIds] = useState<Record<string, boolean>>({});

  const loadSnapshot = useCallback(async (silent = false) => {
    if (!supported) return;
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const snapshot = await listOfflineItems();
      setBaseUrl(snapshot.baseUrl);
      setItems(snapshot.items);
      setActiveDownloads(snapshot.activeDownloads);
    } catch (err: unknown) {
      setError(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось загрузить список офлайн-файлов.',
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [supported]);

  const refreshDeps = useCallback(async () => {
    if (!supported) return;
    setCheckingDeps(true);
    try {
      const info = await checkOfflineDeps();
      setDeps(info);
    } catch {
      // Игнорируем ошибку проверки утилит
    } finally {
      setCheckingDeps(false);
    }
  }, [supported]);

  useEffect(() => {
    if (!supported) return;
    void loadSnapshot(false);
    void refreshDeps();
  }, [supported, loadSnapshot, refreshDeps]);

  useEffect(() => {
    if (!supported) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void subscribeOfflineProgress((evt) => {
      if (disposed) return;

      if (
        evt.status === 'completed' ||
        evt.status === 'cancelled' ||
        evt.status === 'error'
      ) {
        void loadSnapshot(true);
        return;
      }

      setActiveDownloads((prev) => {
        const exists = prev.some((d) => d.id === evt.id);
        if (!exists) {
          void loadSnapshot(true);
          return prev;
        }
        return prev.map((d) =>
          d.id === evt.id
            ? {
                ...d,
                percent: evt.percent,
                speed: evt.speed,
                eta: evt.eta,
                downloadedBytes: evt.downloadedBytes,
                status: evt.status,
                error: evt.error,
              }
            : d,
        );
      });
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [supported, loadSnapshot]);

  const totalDiskBytes = useMemo(
    () => items.reduce((acc, item) => acc + (item.fileSizeBytes || 0), 0),
    [items],
  );

  if (!supported) {
    return <Navigate to="/" replace />;
  }

  const installHint = getOfflineDepsInstallHint(deps?.platform ?? 'macos');

  const handleCopyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText(installHint.command);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard недоступен
    }
  };

  const handleCancelDownload = async (id: string) => {
    setCancellingIds((prev) => ({ ...prev, [id]: true }));
    try {
      await cancelOfflineDownload(id);
      await loadSnapshot(true);
    } catch (err: unknown) {
      setError(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось отменить загрузку.',
      );
    } finally {
      setCancellingIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    if (playingItem?.id === target.id) {
      setPlayingItem(null);
    }
    try {
      await deleteOfflineItem(target.id);
      setItems((prev) => prev.filter((item) => item.id !== target.id));
    } catch (err: unknown) {
      setError(
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Не удалось удалить файл с диска.',
      );
    }
  };

  const handleProgressSaved = (
    id: string,
    positionSec: number,
    durationSec: number | null,
  ) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              positionSec,
              durationSec: durationSec ?? item.durationSec,
            }
          : item,
      ),
    );
  };

  return (
    <div className="space-y-8 pb-8" data-testid="downloads-page">
      {/* Заголовок страницы */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200/80 pb-5 dark:border-white/[0.08]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-950 dark:text-white sm:text-3xl">
            Офлайн-библиотека
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Локальные фильмы и серии для просмотра без интернета.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <HardDrive className="h-4 w-4 text-slate-400" aria-hidden="true" />
            <span className="font-mono tabular-nums">
              {items.length} {items.length === 1 ? 'файл' : items.length >= 2 && items.length <= 4 ? 'файла' : 'файлов'} · {formatBytes(totalDiskBytes)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadSnapshot(true)}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-200 dark:hover:bg-white/[0.1]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Обновить</span>
          </button>
        </div>
      </div>

      {/* Баннер зависимостей yt-dlp / ffmpeg */}
      {deps && !deps.ready ? (
        <section
          aria-label="Настройка инструментов загрузки"
          className="rounded-2xl border border-amber-300/70 bg-amber-50/90 p-5 text-sm text-amber-950 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-100"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1 space-y-2.5">
              <div>
                <h2 className="font-display text-base font-bold">
                  Установите инструменты для скачивания видео
                </h2>
                <p className="mt-1 text-xs leading-relaxed opacity-90">
                  Не найдено:{' '}
                  {[
                    !deps.hasYtDlp ? 'yt-dlp' : null,
                    !deps.hasFfmpeg ? 'ffmpeg' : null,
                  ]
                    .filter(Boolean)
                    .join(' и ')}
                  . Выполните команду в терминале ({installHint.platformLabel}):
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-white/85 px-3.5 py-2.5 font-mono text-xs text-slate-900 dark:border-white/10 dark:bg-black/40 dark:text-slate-100">
                <span className="flex min-w-0 items-center gap-2">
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

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs opacity-80">{installHint.note}</p>
                <button
                  type="button"
                  onClick={() => void refreshDeps()}
                  disabled={checkingDeps}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-white/80 px-3 py-1.5 text-xs font-semibold text-amber-950 transition-colors hover:bg-white dark:border-amber-400/30 dark:bg-white/10 dark:text-amber-100 dark:hover:bg-white/15"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${checkingDeps ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Проверить снова</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Ошибка */}
      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-800 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {/* Активные загрузки */}
      {activeDownloads.length > 0 ? (
        <section aria-labelledby="active-downloads-heading" className="space-y-3">
          <h2
            id="active-downloads-heading"
            className="font-display text-lg font-bold text-slate-900 dark:text-white"
          >
            Активные загрузки ({activeDownloads.length})
          </h2>

          <div className="divide-y divide-slate-200/80 overflow-hidden rounded-2xl border border-slate-200/90 bg-white dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#11151E]">
            {activeDownloads.map((dl) => {
              const epLabel = formatEpisodeLabel(
                dl.season,
                dl.episode,
                dl.episodeTitle,
              );
              const pct = Math.max(0, Math.min(100, dl.percent || 0));
              const isCancelling = Boolean(cancellingIds[dl.id]);
              return (
                <div key={dl.id} className="space-y-2.5 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                          {dl.title}
                        </span>
                        {epLabel ? (
                          <span className="font-mono text-xs font-medium text-blue-600 dark:text-blue-400">
                            {epLabel}
                          </span>
                        ) : null}
                        {dl.year ? (
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {dl.year}
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        <span className="font-sans font-medium text-slate-700 dark:text-slate-200">
                          {formatDownloadStatusLabel(dl.status)}
                        </span>
                        <span>·</span>
                        <span>{pct.toFixed(1)}%</span>
                        {dl.speed ? (
                          <>
                            <span>·</span>
                            <span>{dl.speed}</span>
                          </>
                        ) : null}
                        {dl.eta ? (
                          <>
                            <span>·</span>
                            <span>осталось {dl.eta}</span>
                          </>
                        ) : null}
                        {dl.downloadedBytes > 0 ? (
                          <>
                            <span>·</span>
                            <span>{formatBytes(dl.downloadedBytes)}</span>
                          </>
                        ) : null}
                      </div>

                      {dl.error ? (
                        <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                          {dl.error}
                        </p>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      disabled={isCancelling}
                      onClick={() => void handleCancelDownload(dl.id)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60 dark:border-white/10 dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                    >
                      {isCancelling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Отменить</span>
                    </button>
                  </div>

                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                    <div
                      className={`h-full transition-all duration-300 ${
                        dl.status === 'error'
                          ? 'bg-rose-500'
                          : dl.status === 'remuxing'
                            ? 'bg-violet-500'
                            : 'bg-blue-600 dark:bg-blue-500'
                      }`}
                      style={{ width: `${Math.max(pct, dl.status === 'queued' ? 4 : 2)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Скачанная библиотека */}
      <section aria-labelledby="offline-library-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2
            id="offline-library-heading"
            className="font-display text-lg font-bold text-slate-900 dark:text-white"
          >
            Скачанные фильмы и сериалы
          </h2>
        </div>

        {loading ? (
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="space-y-2.5 rounded-2xl border border-slate-200/80 bg-white p-3 dark:border-white/[0.06] dark:bg-[#11151E]"
              >
                <div className="aspect-[2/3] w-full animate-pulse rounded-xl bg-slate-200 dark:bg-white/10" />
                <div className="h-4 w-3/4 animate-pulse rounded bg-slate-200 dark:bg-white/10" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-slate-200 dark:bg-white/10" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 px-6 py-12 text-center dark:border-white/15 dark:bg-white/[0.02]">
            <Download
              className="mx-auto h-9 w-9 text-slate-400 dark:text-slate-500"
              aria-hidden="true"
            />
            <h3 className="mt-3 font-display text-base font-bold text-slate-900 dark:text-white">
              Офлайн-библиотека пока пуста
            </h3>
            <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              Откройте страницу любого фильма или сериала и нажмите «Скачать для офлайн», чтобы сохранить видео на диск для просмотра в дороге или перелёте.
            </p>
            <div className="mt-5">
              <Link
                to="/catalog"
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500"
              >
                Перейти в каталог
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {items.map((item) => {
              const posterSrc = buildOfflinePosterUrl(
                baseUrl,
                item.posterFileName,
              );
              const epLabel = formatEpisodeLabel(
                item.season,
                item.episode,
                item.episodeTitle,
              );
              const watchPercent = computeWatchProgressPercent(
                item.positionSec,
                item.durationSec,
              );

              return (
                <article
                  key={item.id}
                  data-testid={`offline-item-${item.id}`}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-3 transition-colors hover:border-slate-300 dark:border-white/[0.08] dark:bg-[#11151E] dark:hover:border-white/20"
                >
                  <button
                    type="button"
                    onClick={() => setPlayingItem(item)}
                    className="block w-full text-left focus-visible:outline-2 focus-visible:outline-blue-500"
                    aria-label={`Смотреть офлайн: ${item.title}`}
                  >
                    <OfflinePosterThumb
                      src={posterSrc}
                      title={item.title}
                      progressPercent={watchPercent}
                    />
                  </button>

                  <div className="mt-3 flex flex-1 flex-col justify-between gap-3">
                    <div>
                      <h3 className="font-display line-clamp-2 text-sm font-bold leading-snug text-slate-950 dark:text-white">
                        {item.title}
                      </h3>

                      {epLabel ? (
                        <p className="mt-0.5 truncate font-mono text-xs font-medium text-blue-600 dark:text-blue-400">
                          {epLabel}
                        </p>
                      ) : null}

                      <p className="mt-1 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {[
                          item.year ? String(item.year) : null,
                          formatBytes(item.fileSizeBytes),
                          item.positionSec > 5
                            ? formatTimecode(item.positionSec)
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setPlayingItem(item)}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>
                          {item.positionSec > 5 ? 'Продолжить' : 'Смотреть'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPendingDelete(item)}
                        aria-label={`Удалить ${item.title}`}
                        title="Удалить с диска"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-white/10 dark:text-slate-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Локальный HTML5 плеер */}
      <OfflineVideoPlayer
        item={playingItem}
        baseUrl={baseUrl}
        onClose={() => setPlayingItem(null)}
        onProgressSaved={handleProgressSaved}
      />

      {/* Подтверждение удаления */}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Удалить офлайн-файл?"
        description={
          pendingDelete
            ? `Файл «${pendingDelete.title}» (${formatBytes(pendingDelete.fileSizeBytes)}) будет удалён с диска.`
            : ''
        }
        confirmLabel="Удалить"
        cancelLabel="Отмена"
        destructive
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}

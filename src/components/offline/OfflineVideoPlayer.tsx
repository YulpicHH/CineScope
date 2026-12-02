import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Maximize2, Minimize2, X } from 'lucide-react';
import {
  buildOfflineVideoUrl,
  formatEpisodeLabel,
  formatTimecode,
  saveOfflineProgress,
  type OfflineMediaItem,
} from '../../services/offlineService';

interface OfflineVideoPlayerProps {
  item: OfflineMediaItem | null;
  baseUrl: string;
  onClose: () => void;
  onProgressSaved?: (
    id: string,
    positionSec: number,
    durationSec: number | null,
  ) => void;
}

const SAVE_THROTTLE_MS = 5000;

export function OfflineVideoPlayer({
  item,
  baseUrl,
  onClose,
  onProgressSaved,
}: OfflineVideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSavedAtRef = useRef<number>(0);
  const lastSavedPosRef = useRef<number>(-1);
  const restoredForIdRef = useRef<string | null>(null);

  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const persistProgress = useCallback(
    (force = false) => {
      if (!item || !videoRef.current) return;
      const video = videoRef.current;
      const currentTime = Number.isFinite(video.currentTime)
        ? Math.max(0, video.currentTime)
        : 0;
      const duration =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : item.durationSec;

      const now = Date.now();
      if (
        !force &&
        now - lastSavedAtRef.current < SAVE_THROTTLE_MS &&
        Math.abs(currentTime - lastSavedPosRef.current) < 4
      ) {
        return;
      }

      lastSavedAtRef.current = now;
      lastSavedPosRef.current = currentTime;

      const normalizedPos =
        duration && duration > 15 && currentTime >= duration - 3
          ? duration
          : currentTime;

      onProgressSaved?.(item.id, normalizedPos, duration ?? null);
      void saveOfflineProgress(item.id, normalizedPos, duration ?? null).catch(
        () => {
          // Игнорируем ошибку записи, чтобы не прерывать просмотр
        },
      );
    },
    [item, onProgressSaved],
  );

  const handleClose = useCallback(() => {
    persistProgress(true);
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    onClose();
  }, [onClose, persistProgress]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (typeof container.requestFullscreen === 'function') {
      void container.requestFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    setPlaybackError(null);
    restoredForIdRef.current = null;
    lastSavedAtRef.current = 0;
    lastSavedPosRef.current = -1;
  }, [item?.id]);

  useEffect(() => {
    if (!item) return;

    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const video = videoRef.current;

      if (event.key === 'Escape') {
        if (!document.fullscreenElement) {
          event.preventDefault();
          handleClose();
        }
        return;
      }

      if (!video) return;

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        if (video.paused) {
          void video.play().catch(() => {});
        } else {
          video.pause();
        }
        return;
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 10);
        return;
      }

      if (event.key === 'ArrowRight') {
        event.preventDefault();
        const maxTime =
          Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : video.currentTime + 10;
        video.currentTime = Math.min(maxTime, video.currentTime + 10);
        return;
      }

      if (event.key === 'f' || event.key === 'F' || event.key === 'а' || event.key === 'А') {
        event.preventDefault();
        toggleFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleClose, item, toggleFullscreen]);

  useEffect(() => {
    return () => {
      persistProgress(true);
    };
  }, [persistProgress]);

  if (!item || !baseUrl) return null;

  const videoUrl = buildOfflineVideoUrl(baseUrl, item.id);
  const episodeLabel = formatEpisodeLabel(
    item.season,
    item.episode,
    item.episodeTitle,
  );

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Офлайн-плеер: ${item.title}`}
      data-testid="offline-video-player"
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
    >
      {/* Верхняя панель плеера */}
      <div className="flex items-center justify-between gap-4 border-b border-white/10 bg-[#090B10]/95 px-5 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="font-display truncate text-base font-bold text-white sm:text-lg">
              {item.title}
            </h2>
            {episodeLabel ? (
              <span className="font-mono text-xs font-medium text-blue-300">
                {episodeLabel}
              </span>
            ) : null}
            {item.year ? (
              <span className="font-mono text-xs text-slate-400">
                {item.year}
              </span>
            ) : null}
          </div>
          {item.positionSec > 5 ? (
            <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-400">
              Продолжение с {formatTimecode(item.positionSec)}
              {item.durationSec ? ` / ${formatTimecode(item.durationSec)}` : ''}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden font-mono text-[11px] text-slate-400 lg:inline">
            Пробел · ←/→ ±10с · F · Esc
          </span>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Выйти из полного экрана' : 'Во весь экран'}
            title={isFullscreen ? 'Выйти из полного экрана (F)' : 'Во весь экран (F)'}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-white/[0.06] text-slate-200 transition-colors hover:bg-white/[0.14] hover:text-white focus-visible:outline-2 focus-visible:outline-blue-400"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Закрыть плеер"
            title="Закрыть плеер (Esc)"
            data-testid="offline-player-close-button"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/[0.14] hover:text-white focus-visible:outline-2 focus-visible:outline-blue-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span>Закрыть</span>
          </button>
        </div>
      </div>

      {/* Область видео */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        {playbackError ? (
          <div className="mx-4 max-w-md rounded-2xl border border-white/15 bg-[#11151E] p-6 text-center shadow-2xl">
            <AlertCircle
              className="mx-auto h-9 w-9 text-rose-400"
              aria-hidden="true"
            />
            <h3 className="mt-3 font-display text-base font-bold text-white">
              Не удалось воспроизвести файл
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
              {playbackError}
            </p>
            <button
              type="button"
              onClick={handleClose}
              className="mt-5 inline-flex items-center justify-center rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500"
            >
              Вернуться к списку
            </button>
          </div>
        ) : (
          <video
            ref={videoRef}
            key={item.id}
            src={videoUrl}
            controls
            autoPlay
            playsInline
            preload="metadata"
            className="h-full max-h-full w-full max-w-full bg-black object-contain"
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              if (restoredForIdRef.current !== item.id) {
                restoredForIdRef.current = item.id;
                const duration = video.duration;
                if (
                  item.positionSec > 2 &&
                  Number.isFinite(duration) &&
                  duration > 10 &&
                  item.positionSec < duration - 5
                ) {
                  video.currentTime = item.positionSec;
                }
                if (
                  (!item.durationSec || item.durationSec <= 0) &&
                  Number.isFinite(duration) &&
                  duration > 0
                ) {
                  persistProgress(true);
                }
              }
            }}
            onTimeUpdate={() => persistProgress(false)}
            onPause={() => persistProgress(true)}
            onEnded={() => persistProgress(true)}
            onError={() => {
              setPlaybackError(
                'Локальный видеофайл повреждён, был удалён с диска или использует неподдерживаемый кодек.',
              );
            }}
          />
        )}
      </div>
    </div>
  );
}

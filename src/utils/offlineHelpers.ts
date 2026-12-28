import type { DesktopPlatform } from './platform';

export type OfflineMediaType = 'movie' | 'tv';

export interface OfflineDepsInfo {
  ytDlpPath: string | null;
  ffmpegPath: string | null;
  hasYtDlp: boolean;
  hasFfmpeg: boolean;
  ready: boolean;
  platform: string;
}

export interface DetectedStreamEvent {
  url: string;
  streamType: 'hls' | 'dash' | 'mp4' | string;
  priority: number;
  host: string;
  referer: string | null;
  origin: string | null;
  userAgent: string | null;
  contentType: string | null;
  pageUrl: string | null;
  detectedAt: number;
}

export type OfflineTitleReference =
  | { tmdbId: number; kinopoiskId?: never }
  | { kinopoiskId: number; tmdbId?: never };

export function matchesOfflineTitle(
  entry: { tmdbId?: number; kinopoiskId?: number; mediaType: string },
  title: { id: number; mediaType: string; provider?: 'kinopoisk' },
): boolean {
  return title.provider === 'kinopoisk'
    ? entry.kinopoiskId === title.id && entry.tmdbId == null
    : entry.tmdbId === title.id && entry.kinopoiskId == null && entry.mediaType === title.mediaType;
}

export type OfflineDownloadRequest = OfflineTitleReference & {
  id?: string;
  mediaType: OfflineMediaType;
  title: string;
  originalTitle?: string | null;
  year?: number | null;
  overview?: string | null;
  posterUrl?: string | null;
  season?: number | null;
  episode?: number | null;
  episodeTitle?: string | null;
  qualityLabel?: string | null;
  streamUrl: string;
  referer?: string | null;
  origin?: string | null;
  userAgent?: string | null;
}

export type OfflineMediaItem = OfflineTitleReference & {
  id: string;
  mediaType: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  qualityLabel: string | null;
  fileName: string;
  posterFileName: string | null;
  fileSizeBytes: number;
  durationSec: number | null;
  positionSec: number;
  createdAt: number;
  updatedAt: number;
}

export type OfflineActiveDownload = OfflineTitleReference & {
  id: string;
  mediaType: string;
  title: string;
  year: number | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  posterFileName: string | null;
  status: 'queued' | 'downloading' | 'remuxing' | 'completed' | 'error' | 'cancelled' | string;
  percent: number;
  speed: string | null;
  eta: string | null;
  downloadedBytes: number;
  error: string | null;
  createdAt: number;
}

export interface OfflineProgressEvent {
  id: string;
  percent: number;
  speed: string | null;
  eta: string | null;
  downloadedBytes: number;
  status: string;
  error: string | null;
}

export interface OfflineLibrarySnapshot {
  baseUrl: string;
  items: OfflineMediaItem[];
  activeDownloads: OfflineActiveDownload[];
}

export interface OfflineDepsInstallHint {
  platformLabel: string;
  command: string;
  note: string;
}

/**
 * Офлайн-библиотека доступна СТРОГО в десктопном Tauri-приложении
 * на macOS и Windows (включая Windows portable).
 * На вебе, телефонах, Android TV и Linux функция полностью скрыта.
 */
export function isOfflineSupportedPlatform(
  isDesktopTauri: boolean,
  platform: DesktopPlatform,
): boolean {
  return isDesktopTauri && (platform === 'macos' || platform === 'windows');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex >= 3 ? 2 : unitIndex >= 2 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const totalSec = Math.floor(seconds);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatEpisodeLabel(
  season: number | null | undefined,
  episode: number | null | undefined,
  episodeTitle?: string | null,
): string | null {
  if (season == null && episode == null) {
    return episodeTitle?.trim() || null;
  }
  const parts: string[] = [];
  if (season != null && season > 0) parts.push(`S${String(season).padStart(2, '0')}`);
  if (episode != null && episode > 0) parts.push(`E${String(episode).padStart(2, '0')}`);
  const code = parts.join('');
  const cleanTitle = episodeTitle?.trim();
  if (code && cleanTitle) return `${code} · ${cleanTitle}`;
  return code || cleanTitle || null;
}

export function formatStreamTypeLabel(streamType: string): string {
  switch (streamType.toLowerCase()) {
    case 'hls':
      return 'HLS';
    case 'dash':
      return 'DASH';
    case 'mp4':
      return 'MP4';
    default:
      return streamType.toUpperCase() || 'STREAM';
  }
}

export function truncateStreamUrl(rawUrl: string, maxLength = 76): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length <= maxLength) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const tail = `${parsed.pathname}${parsed.search}`;
    const prefix = `${parsed.host}`;
    const available = maxLength - prefix.length - 4;
    if (available > 12) {
      return `${prefix}${tail.slice(0, available)}…`;
    }
  } catch {
    // Fallback below
  }
  return `${trimmed.slice(0, Math.max(16, maxLength - 1))}…`;
}

export function mergeDetectedStreams(
  existing: DetectedStreamEvent[],
  incoming: DetectedStreamEvent,
  maxItems = 25,
): DetectedStreamEvent[] {
  const normalizedUrl = incoming.url.trim();
  if (!normalizedUrl) return existing;

  const filtered = existing.filter((item) => item.url !== normalizedUrl);
  const next = [{ ...incoming, url: normalizedUrl }, ...filtered];
  next.sort((a, b) => {
    if (b.priority !== a.priority) {
      return b.priority - a.priority;
    }
    return b.detectedAt - a.detectedAt;
  });
  return next.slice(0, maxItems);
}

export function isValidManualStreamUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function computeWatchProgressPercent(
  positionSec: number,
  durationSec: number | null | undefined,
): number {
  if (
    !Number.isFinite(positionSec) ||
    positionSec <= 0 ||
    !durationSec ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return 0;
  }
  const pct = (positionSec / durationSec) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function getOfflineDepsInstallHint(platform: string): OfflineDepsInstallHint {
  if (platform === 'windows') {
    return {
      platformLabel: 'Windows',
      command: 'winget install yt-dlp.yt-dlp Gyan.FFmpeg',
      note: 'Для Windows portable также можно положить yt-dlp.exe и ffmpeg.exe в папку binaries/ рядом с CineScope.exe.',
    };
  }
  return {
    platformLabel: 'macOS',
    command: 'brew install yt-dlp ffmpeg',
    note: 'После установки через Homebrew нажмите «Проверить снова» — перезапуск приложения не требуется.',
  };
}

export function buildOfflineVideoUrl(baseUrl: string, id: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  return `${normalizedBase}/offline/video/${encodeURIComponent(id)}`;
}

export function buildOfflinePosterUrl(
  baseUrl: string,
  posterFileName: string | null | undefined,
): string | null {
  if (!posterFileName || !baseUrl) return null;
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  return `${normalizedBase}/offline/poster/${encodeURIComponent(posterFileName)}`;
}

export function formatDownloadStatusLabel(status: string): string {
  switch (status) {
    case 'queued':
      return 'В очереди';
    case 'downloading':
      return 'Скачивание';
    case 'remuxing':
      return 'Сборка MP4';
    case 'completed':
      return 'Готово';
    case 'cancelled':
      return 'Отменено';
    case 'error':
      return 'Ошибка';
    default:
      return status;
  }
}

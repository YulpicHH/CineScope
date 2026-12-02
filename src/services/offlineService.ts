import { invoke } from '@tauri-apps/api/core';
import {
  isOfflineSupportedPlatform,
  type DetectedStreamEvent,
  type OfflineActiveDownload,
  type OfflineDepsInfo,
  type OfflineDownloadRequest,
  type OfflineLibrarySnapshot,
  type OfflineProgressEvent,
} from '../utils/offlineHelpers';
import { detectClientPlatform, isDesktopTauriRuntime } from '../utils/platform';

export {
  buildOfflinePosterUrl,
  buildOfflineVideoUrl,
  computeWatchProgressPercent,
  formatBytes,
  formatDownloadStatusLabel,
  formatEpisodeLabel,
  formatStreamTypeLabel,
  formatTimecode,
  getOfflineDepsInstallHint,
  isOfflineSupportedPlatform,
  isValidManualStreamUrl,
  mergeDetectedStreams,
  truncateStreamUrl,
  type DetectedStreamEvent,
  type OfflineActiveDownload,
  type OfflineDepsInfo,
  type OfflineDepsInstallHint,
  type OfflineDownloadRequest,
  type OfflineLibrarySnapshot,
  type OfflineMediaItem,
  type OfflineMediaType,
  type OfflineProgressEvent,
} from '../utils/offlineHelpers';

const UNSUPPORTED_ERROR =
  'Офлайн-загрузка доступна только в десктопном приложении CineScope на macOS и Windows.';

export function isOfflineSupported(): boolean {
  return isOfflineSupportedPlatform(
    isDesktopTauriRuntime(),
    detectClientPlatform(),
  );
}

export async function checkOfflineDeps(): Promise<OfflineDepsInfo> {
  if (!isOfflineSupported()) {
    return {
      ytDlpPath: null,
      ffmpegPath: null,
      hasYtDlp: false,
      hasFfmpeg: false,
      ready: false,
      platform: detectClientPlatform(),
    };
  }
  return invoke<OfflineDepsInfo>('check_offline_deps');
}

export async function openCaptureWindow(
  url: string,
  title: string,
): Promise<void> {
  if (!isOfflineSupported()) {
    throw new Error(UNSUPPORTED_ERROR);
  }
  await invoke('open_capture_window', { url, title });
}

export async function closeCaptureWindow(): Promise<void> {
  if (!isOfflineSupported()) return;
  try {
    await invoke('close_capture_window');
  } catch {
    // Окно уже могло быть закрыто пользователем
  }
}

export async function startOfflineDownload(
  payload: OfflineDownloadRequest,
): Promise<OfflineActiveDownload> {
  if (!isOfflineSupported()) {
    throw new Error(UNSUPPORTED_ERROR);
  }
  return invoke<OfflineActiveDownload>('start_offline_download', { payload });
}

export async function cancelOfflineDownload(id: string): Promise<void> {
  if (!isOfflineSupported()) return;
  await invoke('cancel_offline_download', { id });
}

export async function listOfflineItems(): Promise<OfflineLibrarySnapshot> {
  if (!isOfflineSupported()) {
    return { baseUrl: '', items: [], activeDownloads: [] };
  }
  return invoke<OfflineLibrarySnapshot>('list_offline_items');
}

export async function deleteOfflineItem(id: string): Promise<void> {
  if (!isOfflineSupported()) return;
  await invoke('delete_offline_item', { id });
}

export async function saveOfflineProgress(
  id: string,
  positionSec: number,
  durationSec?: number | null,
): Promise<void> {
  if (!isOfflineSupported()) return;
  await invoke('save_offline_progress', {
    id,
    positionSec,
    durationSec:
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? durationSec
        : null,
  });
}

export async function subscribeStreamDetected(
  handler: (event: DetectedStreamEvent) => void,
): Promise<() => void> {
  if (!isOfflineSupported()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<DetectedStreamEvent>(
    'offline:stream-detected',
    (event) => {
      if (event.payload) {
        handler(event.payload);
      }
    },
  );
  return unlisten;
}

export async function subscribeOfflineProgress(
  handler: (event: OfflineProgressEvent) => void,
): Promise<() => void> {
  if (!isOfflineSupported()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<OfflineProgressEvent>(
    'offline:progress',
    (event) => {
      if (event.payload) {
        handler(event.payload);
      }
    },
  );
  return unlisten;
}

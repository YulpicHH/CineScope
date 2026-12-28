import type { DesktopPlatform } from './platform';

export type PlayerModeId =
  | 'firefox_window'
  | 'chrome_window'
  | 'edge_window'
  | 'embedded_webkit';

export const DEFAULT_PLAYER_MODE: PlayerModeId = 'firefox_window';
export const WINDOWS_DEFAULT_PLAYER_MODE: PlayerModeId = 'embedded_webkit';

export interface PlayerModeOption {
  id: PlayerModeId;
  label: string;
  badge: string;
  description: string;
}

export const MACOS_PLAYER_MODE_OPTIONS: readonly PlayerModeOption[] = [
  {
    id: 'firefox_window',
    label: 'Firefox',
    badge: '4K',
    description:
      'Отдельное чистое окно Firefox (4K / 2160p). При подключённом подписанном uBlock Origin в профиле плеера блокирует VAST/pre-roll видеорекламу и RuNet-сети на сетевом уровне без VPN.',
  },
  {
    id: 'chrome_window',
    label: 'Chrome',
    badge: '4K',
    description:
      'Чистое окно Google Chrome (4K / 2160p). Использует профиль с подтверждённо активным блокировщиком (uBlock Origin Lite / AdGuard); без активного расширения запускается изолированный профиль без блокировки видеорекламы.',
  },
  {
    id: 'embedded_webkit',
    label: 'Встроенный',
    badge: 'до 1080p',
    description:
      'Открывается внутри CineScope (macOS WebKit) со встроенным щитом от VAST/VPAID, рекламных видеороликов, попапов и обновляемыми фильтрами RU AdList / AdGuard / EasyList.',
  },
] as const;

export const WINDOWS_PLAYER_MODE_OPTIONS: readonly PlayerModeOption[] = [
  {
    id: 'embedded_webkit',
    label: 'Встроенный',
    badge: '4K',
    description:
      'Открывается внутри CineScope (Windows WebView2 / 4K) со встроенным щитом от VAST/VPAID, рекламных видеороликов, попапов и обновляемыми фильтрами RU AdList / AdGuard / EasyList.',
  },
  {
    id: 'chrome_window',
    label: 'Chrome',
    badge: '4K',
    description:
      'Чистое окно Google Chrome (4K / 2160p). Использует профиль с подтверждённо активным блокировщиком (uBlock Origin Lite / AdGuard); без активного расширения запускается изолированный профиль без блокировки видеорекламы.',
  },
  {
    id: 'edge_window',
    label: 'Edge',
    badge: '4K',
    description:
      'Чистое окно Microsoft Edge (4K / 2160p). Использует профиль с подтверждённо активным блокировщиком; без активного расширения запускается изолированный профиль без блокировки видеорекламы.',
  },
  {
    id: 'firefox_window',
    label: 'Firefox',
    badge: '4K',
    description:
      'Отдельное чистое окно Firefox (4K / 2160p). При подключённом подписанном uBlock Origin в профиле плеера блокирует VAST/pre-roll видеорекламу и RuNet-сети на сетевом уровне без VPN.',
  },
] as const;

// Обратная совместимость со старыми импортами
export const PLAYER_MODE_OPTIONS: readonly PlayerModeOption[] =
  MACOS_PLAYER_MODE_OPTIONS;

export function getDefaultPlayerMode(
  platform?: DesktopPlatform,
): PlayerModeId {
  return platform === 'windows'
    ? WINDOWS_DEFAULT_PLAYER_MODE
    : DEFAULT_PLAYER_MODE;
}

export function getPlayerModeOptions(
  platform?: DesktopPlatform,
): readonly PlayerModeOption[] {
  return platform === 'windows'
    ? WINDOWS_PLAYER_MODE_OPTIONS
    : MACOS_PLAYER_MODE_OPTIONS;
}

export function normalizePlayerMode(
  value: unknown,
  platform?: DesktopPlatform,
): PlayerModeId {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed === 'firefox_window' ||
      trimmed === 'chrome_window' ||
      trimmed === 'edge_window' ||
      trimmed === 'embedded_webkit'
    ) {
      return trimmed;
    }
    // Миграция со старых и алиасных идентификаторов профилей
    if (trimmed === 'chrome_4k') {
      return 'chrome_window';
    }
    if (trimmed === 'edge_4k') {
      return 'edge_window';
    }
    if (trimmed === 'safari_native' || trimmed === 'embedded_webview') {
      return 'embedded_webkit';
    }
    if (trimmed === 'firefox_4k') {
      return 'firefox_window';
    }
  }
  return getDefaultPlayerMode(platform);
}

export function parseStoredPlayerMode(
  raw: string | null,
  platform?: DesktopPlatform,
): PlayerModeId {
  const fallback = getDefaultPlayerMode(platform);
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (
    trimmed === 'firefox_window' ||
    trimmed === 'chrome_window' ||
    trimmed === 'edge_window' ||
    trimmed === 'embedded_webkit' ||
    trimmed === 'embedded_webview' ||
    trimmed === 'safari_native' ||
    trimmed === 'firefox_4k' ||
    trimmed === 'chrome_4k' ||
    trimmed === 'edge_4k'
  ) {
    return normalizePlayerMode(trimmed, platform);
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === 'string') {
      return normalizePlayerMode(parsed, platform);
    }
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as { mode?: unknown; profile?: unknown };
      if ('mode' in record) {
        return normalizePlayerMode(record.mode, platform);
      }
      if ('profile' in record) {
        return normalizePlayerMode(record.profile, platform);
      }
    }
  } catch {
    // Повреждённое значение в хранилище — возвращаем режим по умолчанию
  }

  return fallback;
}

export function serializePlayerMode(mode: PlayerModeId): string {
  return JSON.stringify({ mode: normalizePlayerMode(mode) });
}

export function getPlayerModeOption(
  mode: PlayerModeId,
  platform?: DesktopPlatform,
): PlayerModeOption {
  const options = getPlayerModeOptions(platform);
  const normalized = normalizePlayerMode(mode, platform);
  return (
    options.find((option) => option.id === normalized) ??
    WINDOWS_PLAYER_MODE_OPTIONS.find((option) => option.id === normalized) ??
    options[0]
  );
}

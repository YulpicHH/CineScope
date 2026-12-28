import { invoke } from '@tauri-apps/api/core';
import {
  detectClientPlatform,
  isTauriRuntime,
  normalizeDesktopPlatform,
  type DesktopPlatform,
} from '../utils/platform';
import {
  getDefaultPlayerMode,
  normalizePlayerMode,
  parseStoredPlayerMode,
  serializePlayerMode,
  type PlayerModeId,
} from '../utils/playerProfile';

const PLAYER_MODE_STORAGE_KEY = 'cinescope_player_profile_v1';

export interface AvailablePlayerBrowsers {
  platform: DesktopPlatform;
  firefox: boolean;
  chrome: boolean;
  edge: boolean;
  firefoxAdblock?: boolean;
  chromeAdblockActive?: boolean;
  chromeAdblockName?: string | null;
  chromeAdblockDisabledFound?: boolean;
  edgeAdblockActive?: boolean;
  edgeAdblockName?: string | null;
  edgeAdblockDisabledFound?: boolean;
}

export interface FilterSourceStatus {
  id: string;
  name: string;
  license: string;
  ruleCount: number;
  ok: boolean;
}

export interface ChromiumAdblockDetection {
  active: boolean;
  profileName: string | null;
  extensionName: string | null;
  disabledFound: boolean;
}

export interface AdblockDiagnosticEntry {
  host: string;
  pathPrefix: string;
  category: string;
  resourceType: string;
  action: string;
  count: number;
  lastSeenMs: number;
}

export interface AdblockStatusInfo {
  builtinDomainCount: number;
  cachedRuleCount: number;
  cachedExceptionCount: number;
  lastUpdatedMs: number | null;
  sources: FilterSourceStatus[];
  firefoxUblockInstalled: boolean;
  chromeAdblock: ChromiumAdblockDetection;
  edgeAdblock: ChromiumAdblockDetection;
  recentDiagnostics: AdblockDiagnosticEntry[];
}

export function hasStoredPlayerMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(PLAYER_MODE_STORAGE_KEY);
    return Boolean(raw && raw.trim());
  } catch {
    return false;
  }
}

export function getPlayerMode(platform?: DesktopPlatform): PlayerModeId {
  const resolvedPlatform = platform ?? detectClientPlatform();
  if (typeof window === 'undefined') {
    return getDefaultPlayerMode(resolvedPlatform);
  }
  try {
    const raw = window.localStorage.getItem(PLAYER_MODE_STORAGE_KEY);
    return parseStoredPlayerMode(raw, resolvedPlatform);
  } catch {
    return getDefaultPlayerMode(resolvedPlatform);
  }
}

export function setPlayerMode(
  mode: PlayerModeId,
  platform?: DesktopPlatform,
): PlayerModeId {
  const normalized = normalizePlayerMode(
    mode,
    platform ?? detectClientPlatform(),
  );
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        PLAYER_MODE_STORAGE_KEY,
        serializePlayerMode(normalized),
      );
    } catch {
      // Игнорируем ошибку квоты или недоступности localStorage
    }
  }
  return normalized;
}

export async function checkPlayerBrowsers(): Promise<AvailablePlayerBrowsers> {
  const clientPlatform = detectClientPlatform();
  if (!isTauriRuntime()) {
    return {
      platform: 'web',
      firefox: false,
      chrome: false,
      edge: false,
    };
  }
  try {
    const result = await invoke<Partial<AvailablePlayerBrowsers>>(
      'check_player_browsers',
    );
    return {
      platform: normalizeDesktopPlatform(result?.platform, clientPlatform),
      firefox: Boolean(result?.firefox),
      chrome: Boolean(result?.chrome),
      edge: Boolean(result?.edge),
      firefoxAdblock: Boolean(result?.firefoxAdblock),
      chromeAdblockActive: Boolean(result?.chromeAdblockActive),
      chromeAdblockName:
        typeof result?.chromeAdblockName === 'string'
          ? result.chromeAdblockName
          : null,
      chromeAdblockDisabledFound: Boolean(result?.chromeAdblockDisabledFound),
      edgeAdblockActive: Boolean(result?.edgeAdblockActive),
      edgeAdblockName:
        typeof result?.edgeAdblockName === 'string'
          ? result.edgeAdblockName
          : null,
      edgeAdblockDisabledFound: Boolean(result?.edgeAdblockDisabledFound),
    };
  } catch {
    return {
      platform: clientPlatform,
      firefox: false,
      chrome: false,
      edge: false,
    };
  }
}

export async function getAdblockStatus(): Promise<AdblockStatusInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<AdblockStatusInfo>('get_adblock_status');
  } catch {
    return null;
  }
}

export async function refreshAdblockFilters(): Promise<AdblockStatusInfo> {
  return invoke<AdblockStatusInfo>('refresh_adblock_filters');
}

export async function setupFirefoxAdblock(): Promise<AdblockStatusInfo> {
  return invoke<AdblockStatusInfo>('setup_firefox_adblock');
}

export async function clearAdblockDiagnostics(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('clear_adblock_diagnostics');
  } catch {
    // Игнорируем
  }
}

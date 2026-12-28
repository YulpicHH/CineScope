import {
  API_KEYS_STORAGE_KEY,
  createEmptyApiKeys,
  parseStoredApiKeys,
  PLACEHOLDER_KINOPOISK_KEY,
  PLACEHOLDER_TMDB_KEY,
  resolveEffectiveKey,
  sanitizeApiKey,
  serializeStoredApiKeys,
  type ResolvedApiKey,
  type StoredApiKeys,
} from '../utils/apiKeysRules';

type KeysListener = () => void;

const listeners = new Set<KeysListener>();

// В веб-режиме пользователь может выбрать хранение ключа только в памяти текущей вкладки.
let sessionKinopoiskKey: string | null = null;

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeApiKeys(listener: KeysListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isSessionOnlyKinopoiskKey(): boolean {
  return sessionKinopoiskKey !== null;
}

export function getStoredApiKeys(): StoredApiKeys {
  const persisted = (() => {
    if (typeof window === 'undefined') return createEmptyApiKeys();
    try {
      return parseStoredApiKeys(window.localStorage.getItem(API_KEYS_STORAGE_KEY));
    } catch {
      return createEmptyApiKeys();
    }
  })();

  if (sessionKinopoiskKey !== null) {
    return {
      ...persisted,
      kinopoiskApiKey: sessionKinopoiskKey,
    };
  }
  return persisted;
}

export function saveStoredApiKeys(
  next: StoredApiKeys,
  options?: { persist?: boolean },
): StoredApiKeys {
  const persist = options?.persist ?? true;
  const sanitized: StoredApiKeys = {
    tmdbApiKey: sanitizeApiKey(next.tmdbApiKey, PLACEHOLDER_TMDB_KEY),
    kinopoiskApiKey: sanitizeApiKey(
      next.kinopoiskApiKey,
      PLACEHOLDER_KINOPOISK_KEY,
    ),
  };

  if (!persist && sanitized.kinopoiskApiKey) {
    sessionKinopoiskKey = sanitized.kinopoiskApiKey;
  } else {
    sessionKinopoiskKey = null;
  }

  if (typeof window !== 'undefined') {
    try {
      const toPersist: StoredApiKeys = persist
        ? sanitized
        : { tmdbApiKey: sanitized.tmdbApiKey, kinopoiskApiKey: '' };
      if (!toPersist.tmdbApiKey && !toPersist.kinopoiskApiKey) {
        window.localStorage.removeItem(API_KEYS_STORAGE_KEY);
      } else {
        window.localStorage.setItem(
          API_KEYS_STORAGE_KEY,
          serializeStoredApiKeys(toPersist),
        );
      }
    } catch {
      // Игнорируем ошибку доступа или квоты localStorage
    }
  }

  notifyListeners();
  return sanitized;
}

export function clearStoredApiKeys(): void {
  sessionKinopoiskKey = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(API_KEYS_STORAGE_KEY);
    } catch {
      // Игнорируем ошибку доступа к localStorage
    }
  }
  notifyListeners();
}

export function getEffectiveKinopoiskKey(): ResolvedApiKey {
  const stored = getStoredApiKeys();
  return resolveEffectiveKey(
    stored.kinopoiskApiKey,
    '',
    PLACEHOLDER_KINOPOISK_KEY,
  );
}

export function getKinopoiskApiKeyValue(): string {
  return getEffectiveKinopoiskKey().value;
}

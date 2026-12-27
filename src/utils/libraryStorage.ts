import type { LibraryItem, LibraryStateV1 } from '../types';
import { createEmptyLibraryState, LIBRARY_STORAGE_KEY, parseLibraryStorage } from './libraryRules';

export const LIBRARY_V2_KEY = 'cinescope_library_v2';
export const LIBRARY_V3_KEY = 'cinescope_library_v3';
export const LIBRARY_V3_BACKUP_KEY = 'cinescope_library_v3_backup';
export const LIBRARY_V1_BACKUP_KEY = 'cinescope_library_v1_backup';
export const LIBRARY_V2_BACKUP_KEY = 'cinescope_library_v2_backup';

type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Decode =
  | { kind: 'missing' | 'unsupported' }
  | { kind: 'damaged'; readable?: LibraryStateV1 }
  | { kind: 'valid'; raw: string; state: LibraryStateV1 };

function decode(raw: string | null, version: 1 | 2 | 3): Decode {
  if (raw === null) return { kind: 'missing' };
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || !('version' in value)) return { kind: 'damaged' };
    if (value.version !== version) {
      return { kind: Number.isInteger(value.version) ? 'unsupported' : 'damaged' };
    }
    if (!('items' in value) || !Array.isArray(value.items)) return { kind: 'damaged' };
    const state = parseLibraryStorage(JSON.stringify({ version: 1, items: value.items }));
    // A partial parse must never become a new durable snapshot.
    if (state.items.length !== value.items.length) return { kind: 'damaged', readable: state };
    return { kind: 'valid', raw, state };
  } catch {
    return { kind: 'damaged' };
  }
}

export function readLibrary(storage: StorageAccess): LibraryStateV1 {
  let partial: LibraryStateV1 | undefined;
  for (const [key, version] of [
    [LIBRARY_V3_KEY, 3], [LIBRARY_V3_BACKUP_KEY, 3],
    [LIBRARY_V2_KEY, 2], [LIBRARY_V2_BACKUP_KEY, 2],
    [LIBRARY_STORAGE_KEY, 1], [LIBRARY_V1_BACKUP_KEY, 1],
  ] as const) {
    const snapshot = decode(storage.getItem(key), version);
    if (snapshot.kind === 'valid') return snapshot.state;
    if (snapshot.kind === 'damaged' && snapshot.readable?.items.length) partial ??= snapshot.readable;
  }
  return partial ?? createEmptyLibraryState();
}

function checkedWrite(storage: StorageAccess, key: string, raw: string) {
  storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw new Error('Не удалось проверить запись библиотеки.');
}

export function updateLibrary(
  storage: StorageAccess,
  update: (items: LibraryItem[]) => LibraryItem[],
): LibraryStateV1 {
  const current = decode(storage.getItem(LIBRARY_V3_KEY), 3);
  let source = current;
  let initialBackup: string | undefined;
  if (current.kind === 'missing' && storage.getItem(LIBRARY_V3_BACKUP_KEY) === null) {
    const v2 = decode(storage.getItem(LIBRARY_V2_KEY), 2);
    if (v2.kind === 'valid') source = v2;
    else if (v2.kind !== 'missing' || storage.getItem(LIBRARY_V2_BACKUP_KEY) !== null) {
      throw new Error('Версия 2 доступна только для чтения.');
    }
  }
  if (source.kind !== 'valid') {
    const legacy = decode(storage.getItem(LIBRARY_STORAGE_KEY), 1);
    const original = decode(storage.getItem(LIBRARY_V1_BACKUP_KEY), 1);
    const cleanStart = legacy.kind === 'missing' && original.kind === 'missing';
    const canMigrate = legacy.kind === 'valid' && (original.kind === 'valid' || original.kind === 'missing');
    if (current.kind !== 'missing' || storage.getItem(LIBRARY_V3_BACKUP_KEY) !== null ||
      (!cleanStart && !canMigrate)) {
      throw new Error('Библиотека открыта из доступной копии. Запись приостановлена.');
    }
    source = legacy;
    if (legacy.kind === 'valid' && original.kind === 'missing') initialBackup = legacy.raw;
  }
  const items = update(source.kind === 'valid' ? source.state.items : []);
  const raw = JSON.stringify({ version: 3, items });
  const next = decode(raw, 3);
  if (next.kind !== 'valid') throw new Error('Не удалось проверить данные библиотеки.');
  if (current.kind === 'valid' && current.raw === raw) return next.state;
  if (initialBackup !== undefined) checkedWrite(storage, LIBRARY_V1_BACKUP_KEY, initialBackup);
  if (current.kind === 'valid') checkedWrite(storage, LIBRARY_V3_BACKUP_KEY, current.raw);
  checkedWrite(storage, LIBRARY_V3_KEY, raw);
  return next.state;
}

export function clearLibrary(storage: StorageAccess): LibraryStateV1 {
  const empty = createEmptyLibraryState();
  // The empty current snapshot prevents fallback to stale copies during a partial clear.
  checkedWrite(storage, LIBRARY_V3_KEY, JSON.stringify({ version: 3, items: [] }));
  for (const key of [LIBRARY_V3_BACKUP_KEY, LIBRARY_V2_KEY, LIBRARY_V2_BACKUP_KEY, LIBRARY_V1_BACKUP_KEY, LIBRARY_STORAGE_KEY]) {
    storage.removeItem(key);
  }
  return empty;
}

let inTabQueue: Promise<unknown> = Promise.resolve();

function runInTabQueue<T>(action: () => T): Promise<T> {
  const next = inTabQueue.then(() => action(), () => action());
  inTabQueue = next.then(() => undefined, () => undefined);
  return next;
}

const LOCK_TIMEOUT_MS = 5_000;

export interface LibraryLockEnvironment {
  locks?: Pick<LockManager, 'request'>;
  indexedDB?: Pick<IDBFactory, 'open'>;
}

function runWithIndexedDbLock<T>(
  idb: Pick<IDBFactory, 'open'>,
  action: () => T,
): Promise<{ status: 'done'; value: T } | { status: 'action_error'; error: unknown } | { status: 'lock_unavailable' }> {
  return new Promise((resolve) => {
    let settled = false;
    let openedDb: IDBDatabase | null = null;
    const finish = (
      outcome:
        | { status: 'done'; value: T }
        | { status: 'action_error'; error: unknown }
        | { status: 'lock_unavailable' },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (openedDb) {
        try { openedDb.close(); } catch {}
        openedDb = null;
      }
      resolve(outcome);
    };

    const timer = setTimeout(() => finish({ status: 'lock_unavailable' }), LOCK_TIMEOUT_MS);

    let open: IDBOpenDBRequest;
    try {
      open = idb.open('cinescope_library_lock', 1);
    } catch {
      finish({ status: 'lock_unavailable' });
      return;
    }

    open.onupgradeneeded = () => {
      try {
        if (!open.result.objectStoreNames.contains('lock')) {
          open.result.createObjectStore('lock');
        }
      } catch {
        finish({ status: 'lock_unavailable' });
      }
    };
    open.onerror = () => finish({ status: 'lock_unavailable' });
    open.onblocked = () => finish({ status: 'lock_unavailable' });
    open.onsuccess = () => {
      if (settled) {
        try { open.result.close(); } catch {}
        return;
      }
      openedDb = open.result;
      try {
        const transaction = openedDb.transaction('lock', 'readwrite');
        const request = transaction.objectStore('lock').get('library');
        let result!: T;
        let actionRan = false;
        let actionFailed = false;
        let actionError: unknown;

        request.onsuccess = () => {
          try {
            result = action();
            actionRan = true;
          } catch (error) {
            actionFailed = true;
            actionError = error;
            try { transaction.abort(); } catch {}
            finish({ status: 'action_error', error });
          }
        };
        request.onerror = () => finish({ status: 'lock_unavailable' });
        transaction.oncomplete = () => {
          if (actionRan) finish({ status: 'done', value: result });
          else finish({ status: 'lock_unavailable' });
        };
        transaction.onabort = () => {
          if (actionFailed) finish({ status: 'action_error', error: actionError });
          else finish({ status: 'lock_unavailable' });
        };
        transaction.onerror = () => {
          if (actionFailed) finish({ status: 'action_error', error: actionError });
          else finish({ status: 'lock_unavailable' });
        };
      } catch {
        finish({ status: 'lock_unavailable' });
      }
    };
  });
}

export async function withLibraryLock<T>(
  action: () => T,
  env?: LibraryLockEnvironment,
): Promise<T> {
  const locks = env !== undefined
    ? env.locks
    : (typeof navigator !== 'undefined' ? navigator.locks : undefined);

  if (locks) {
    let actionRan = false;
    try {
      return await locks.request(LIBRARY_V2_KEY, () => {
        actionRan = true;
        return action();
      });
    } catch (error) {
      if (actionRan) throw error;
    }
  }

  const idb = env !== undefined
    ? env.indexedDB
    : (typeof indexedDB !== 'undefined' ? indexedDB : undefined);

  if (idb) {
    const outcome = await runWithIndexedDbLock(idb, action);
    if (outcome.status === 'done') return outcome.value;
    if (outcome.status === 'action_error') throw outcome.error;
  }

  // Fallback для старых WebView / приватного режима без Web Locks и IndexedDB:
  // последовательное выполнение внутри текущей вкладки (без зависания и потери доступа к localStorage).
  return runInTabQueue(action);
}

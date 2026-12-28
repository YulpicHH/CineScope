import assert from 'node:assert/strict';
import test from 'node:test';
import type { LibraryItem } from '../types';
import { LIBRARY_STORAGE_KEY } from './libraryRules';
import {
  clearLibrary, LIBRARY_V1_BACKUP_KEY, LIBRARY_V2_KEY, LIBRARY_V3_BACKUP_KEY, LIBRARY_V3_KEY, readLibrary, updateLibrary,
} from './libraryStorage';

const entry: LibraryItem = {
  id: 301, mediaType: 'movie', title: 'Матрица', originalTitle: 'The Matrix', posterPath: null,
  year: '1999', genreIds: [878], genres: [{ id: 878, name: 'Фантастика' }], voteAverage: 8.5,
  isFavorite: true, status: 'watched', userRating: 9,
  watchedAt: '2026-10-05T10:30:00Z', updatedAt: '2026-10-05T11:00:00Z',
};
const legacy = JSON.stringify({ version: 1, items: [entry, { ...entry, mediaType: 'tv', isDemoData: true }] }, null, 2);
const identity = (items: LibraryItem[]) => items;

function memory(raw = legacy) {
  const data = new Map([[LIBRARY_STORAGE_KEY, raw]]);
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

test('migrates locally, preserves the exact original, and retains equal IDs of different types', () => {
  const storage = memory();
  assert.equal(readLibrary(storage).items.length, 2);
  assert.equal(storage.getItem(LIBRARY_V3_KEY), null);
  const migrated = updateLibrary(storage, identity);
  assert.equal(storage.getItem(LIBRARY_STORAGE_KEY), legacy);
  assert.equal(storage.getItem(LIBRARY_V1_BACKUP_KEY), legacy);
  assert.equal(JSON.parse(storage.getItem(LIBRARY_V3_KEY)!).version, 3);
  assert.deepEqual(migrated.items[0], entry);
  assert.equal(migrated.items[1].isDemoData, true);
  assert.deepEqual(updateLibrary(storage, identity), migrated);
  assert.equal(storage.getItem(LIBRARY_V3_BACKUP_KEY), null);
});

test('updates from the latest stored snapshot and keeps previous version for read-only recovery', () => {
  const storage = memory();
  updateLibrary(storage, identity);
  updateLibrary(storage, (items) => items.map((item) => ({ ...item, userRating: 10 })));
  updateLibrary(storage, (items) => items.map((item) => ({ ...item, isFavorite: false })));
  assert.equal(readLibrary(storage).items[0].userRating, 10);
  assert.equal(readLibrary(storage).items[0].isFavorite, false);
  storage.setItem(LIBRARY_V3_KEY, '{interrupted');
  assert.equal(readLibrary(storage).items[0].userRating, 10);
  assert.equal(readLibrary(storage).items[0].isFavorite, true);
  assert.throws(() => updateLibrary(storage, () => []), /Запись приостановлена/);
  assert.equal(storage.getItem(LIBRARY_V3_KEY), '{interrupted');
  assert.equal(storage.getItem(LIBRARY_V1_BACKUP_KEY), legacy);
});

test('refuses unknown versions and incomplete legacy lists without overwriting either format', () => {
  const storage = memory();
  storage.setItem(LIBRARY_V3_KEY, '{"version":42,"items":[]}');
  assert.deepEqual(readLibrary(storage).items[0], entry);
  assert.throws(() => updateLibrary(storage, identity));
  assert.equal(storage.getItem(LIBRARY_V3_KEY), '{"version":42,"items":[]}');
  const brokenLegacy = JSON.stringify({ version: 1, items: [entry, null] });
  const damaged = memory(brokenLegacy);
  assert.deepEqual(readLibrary(damaged).items, [entry]);
  assert.throws(() => updateLibrary(damaged, identity));
  assert.equal(damaged.getItem(LIBRARY_STORAGE_KEY), brokenLegacy);
  assert.equal(damaged.getItem(LIBRARY_V3_KEY), null);
});

test('a failed first write preserves the v1 snapshot and is safe to retry', () => {
  const storage = memory();
  const failing = { ...storage, setItem(key: string, value: string) {
    if (key === LIBRARY_V3_KEY) throw new Error('quota');
    storage.setItem(key, value);
  } };
  assert.throws(() => updateLibrary(failing, identity), /quota/);
  assert.equal(storage.getItem(LIBRARY_V3_KEY), null);
  assert.equal(storage.getItem(LIBRARY_STORAGE_KEY), legacy);
  assert.equal(storage.getItem(LIBRARY_V1_BACKUP_KEY), legacy);
  assert.deepEqual(updateLibrary(storage, identity).items[0], entry);
});

test('explicit clear removes backups and does not resurrect watched or favorite entries', () => {
  const storage = memory();
  updateLibrary(storage, identity);
  updateLibrary(storage, (items) => items.slice(0, 1));
  clearLibrary(storage);
  assert.deepEqual(readLibrary(storage).items, []);
  for (const key of [LIBRARY_STORAGE_KEY, LIBRARY_V1_BACKUP_KEY, LIBRARY_V2_KEY, LIBRARY_V3_BACKUP_KEY]) {
    assert.equal(storage.getItem(key), null);
  }
});

test('legacy records with absent artwork and genres render with safe defaults', () => {
  const storage = memory(JSON.stringify({
    version: 1, items: [{ id: 1, mediaType: 'movie', title: 'Тайтл', isFavorite: true, status: null }],
  }));
  const item = updateLibrary(storage, identity).items[0];
  assert.deepEqual(item.genres, []);
  assert.equal(item.posterPath, null);
  assert.equal(item.updatedAt, '');
});

test('v3 keeps the exact v2 snapshot and separates Kinopoisk state from an equal TMDB ID', () => {
  const storage = memory();
  const v2 = JSON.stringify({ version: 2, items: [entry] });
  storage.setItem(LIBRARY_V2_KEY, v2);
  const kp: LibraryItem = { ...entry, provider: 'kinopoisk', status: 'watchlist', userRating: null };
  const state = updateLibrary(storage, (items) => [...items, kp]);
  assert.equal(storage.getItem(LIBRARY_V2_KEY), v2);
  assert.equal(storage.getItem(LIBRARY_STORAGE_KEY), legacy);
  assert.deepEqual(state.items.map(({ provider, status }) => [provider, status]), [
    [undefined, 'watched'], ['kinopoisk', 'watchlist'],
  ]);
});

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';
import { getHomeSections, fetchCatalogPage, quickSearchCatalog } from '../services/mediaCatalog';
import { getSavedKinopoiskMatch } from '../services/kinopoisk';
import { parseStoredApiKeys, resolveAppModeState } from './apiKeysRules';
import { titleHref } from './mediaRoutes';

test('proof of cutover: original HTTP module, native command and host permissions are absent', () => {
  assert.equal(existsSync('src/services/tmdb.ts'), false);
  for (const file of ['src/services/apiKeys.ts', 'src-tauri/src/lib.rs', 'src-tauri/tauri.conf.json',
    'src-tauri/capabilities/default.json', 'public/sw.js', '.env.example', 'vercel.json']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /themoviedb\.org|image\.tmdb\.org|tmdb_api_get|VITE_TMDB_API_KEY/i, file);
  }
});

test('demo catalogue, search and home make zero network calls', async (t) => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests += 1;
    throw new Error('unexpected network call');
  });
  const home = await getHomeSections(true);
  assert.ok(home.hero.isDemoData);
  assert.ok((await quickSearchCatalog(home.hero.title, true)).titles.length > 0);
  const catalog = await fetchCatalogPage({
    mediaType: 'all', query: '', moods: [], genreIds: [], country: '',
    year: '', minRating: 0, sortBy: 'popularity.desc', hideWatched: false,
  }, 1, true);
  assert.ok(catalog.items.length > 0);
  assert.equal(requests, 0);
});

test('old credentials remain readable and cannot activate live mode', () => {
  const stored = parseStoredApiKeys(JSON.stringify({ tmdbApiKey: 'legacy-fixture' }));
  assert.equal(stored.tmdbApiKey, 'legacy-fixture');
  assert.deepEqual(resolveAppModeState({ effectiveKinopoiskKey: stored.kinopoiskApiKey, demoChosen: false }), {
    hasApiKey: false, needsSetup: true, isDemoMode: false,
  });
});

test('legacy numeric routes and cached watch references remain separate from canonical IDs', () => {
  const raw = JSON.stringify({
    'movie:15': { tmdb_id: 15, kinopoisk_id: 301, media_type: 'movie', last_updated: '2025-01-01' },
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: { getItem: () => raw, setItem: () => assert.fail('write'), removeItem: () => assert.fail('delete') },
  } });
  try {
    assert.equal(titleHref({ id: 15, mediaType: 'movie' }), '/title/movie/15');
    assert.equal(titleHref({ id: 301, mediaType: 'movie', provider: 'kinopoisk' }), '/title/kinopoisk/301');
    assert.equal(getSavedKinopoiskMatch('movie', 15), 301);
    assert.equal(getSavedKinopoiskMatch('tv', 15), null);
    assert.equal(getSavedKinopoiskMatch('movie', 301), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

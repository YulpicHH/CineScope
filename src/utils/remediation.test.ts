import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import resolveHandler from '../../api/kinopoisk/resolve';
import { clearStoredApiKeys, getKinopoiskApiKeyValue, isSessionOnlyKinopoiskKey, saveStoredApiKeys } from '../services/apiKeys';
import { createKinopoiskClient, kinopoiskApi } from '../services/kinopoiskApi/client';
import { parseKinopoiskRequest, type ValidatedKinopoiskRequest } from '../services/kinopoiskApi/contract';
import { failureFromStatus } from '../services/kinopoiskApi/errors';
import { createKinopoiskRequestPolicy } from '../services/kinopoiskApi/requestPolicy';
import {
  clearKinopoiskCatalogCache,
  deduplicateKinopoiskPersonCredits,
  getKinopoiskCatalog,
  getKinopoiskDetails,
  getKinopoiskHome,
  getKinopoiskRecommendations,
} from '../services/kinopoiskCatalog';
import { fetchCatalogPage } from '../services/mediaCatalog';
import { toKinopoiskTitleId } from '../types/mediaIds';
import type { CatalogFilters } from '../types';
import { buildCatalogSortComparator } from './catalogHelpers';
import fixtures from './fixtures/kinopoisk-openapi.json';
import { withLibraryLock } from './libraryStorage';

const RICH_FILTERS = {
  genres: [
    { id: 1, genre: 'триллер' },
    { id: 2, genre: 'драма' },
    { id: 3, genre: 'криминал' },
    { id: 4, genre: 'мелодрама' },
    { id: 5, genre: 'детектив' },
    { id: 6, genre: 'фантастика' },
    { id: 7, genre: 'приключения' },
    { id: 11, genre: 'боевик' },
    { id: 12, genre: 'фэнтези' },
    { id: 13, genre: 'комедия' },
    { id: 17, genre: 'ужасы' },
    { id: 18, genre: 'мультфильм' },
    { id: 24, genre: 'аниме' },
  ],
  countries: [
    { id: 1, country: 'США' },
    { id: 16, country: 'Япония' },
    { id: 49, country: 'Корея Южная' },
  ],
};

const BASE_FILTERS: CatalogFilters = {
  mediaType: 'all',
  query: '',
  moods: [],
  genreIds: [],
  country: '',
  year: '',
  minRating: 0,
  sortBy: 'popularity.desc',
  hideWatched: false,
};

function mockKinopoisk(t: TestContext, send: (request: ValidatedKinopoiskRequest) => unknown) {
  clearKinopoiskCatalogCache();
  const key = randomUUID();
  const client = createKinopoiskClient(() => async (request) => send(request), () => key);
  t.mock.method(kinopoiskApi, 'request', client.request);
  t.after(() => clearKinopoiskCatalogCache());
}

test('C1: vercel.json matches Vercel schema with valid headers, rewrites, CSP and zero TMDB hosts', () => {
  const raw = readFileSync('vercel.json', 'utf8');
  assert.doesNotMatch(raw, /themoviedb\.org|tmdb\.org/i);

  const config = JSON.parse(raw) as {
    rewrites?: Array<Record<string, unknown>>;
    headers?: Array<Record<string, unknown>>;
  };

  assert.ok(Array.isArray(config.rewrites) && config.rewrites.length >= 2);
  for (const rule of config.rewrites) {
    assert.deepEqual(Object.keys(rule).sort(), ['destination', 'source']);
    assert.equal(typeof rule.source, 'string');
    assert.equal(typeof rule.destination, 'string');
  }
  assert.ok(config.rewrites.some((r) => r.source === '/api/(.*)' && r.destination === '/api/$1'));
  assert.ok(config.rewrites.some((r) => r.destination === '/index.html'));

  assert.ok(Array.isArray(config.headers) && config.headers.length === 3);
  const sources = new Set<string>();
  for (const rule of config.headers) {
    assert.deepEqual(Object.keys(rule).sort(), ['headers', 'source']);
    assert.equal(typeof rule.source, 'string');
    assert.ok(!sources.has(rule.source as string), `Duplicate header source: ${String(rule.source)}`);
    sources.add(rule.source as string);
    assert.ok(Array.isArray(rule.headers) && rule.headers.length > 0);
    for (const entry of rule.headers as Array<Record<string, unknown>>) {
      assert.deepEqual(Object.keys(entry).sort(), ['key', 'value']);
      assert.equal(typeof entry.key, 'string');
      assert.equal(typeof entry.value, 'string');
      assert.ok((entry.key as string).length > 0 && (entry.value as string).length > 0);
    }
  }

  const rootRule = config.headers.find((r) => r.source === '/(.*)');
  const swRule = config.headers.find((r) => r.source === '/sw.js');
  const manifestRule = config.headers.find((r) => r.source === '/manifest.webmanifest');
  assert.ok(rootRule && swRule && manifestRule);

  const rootHeaders = rootRule.headers as Array<{ key: string; value: string }>;
  const csp = rootHeaders.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
  assert.match(csp, /img-src[^;]*https:\/\/kinopoiskapiunofficial\.tech/);
  assert.match(csp, /connect-src 'self'/);

  const swHeaders = swRule.headers as Array<{ key: string; value: string }>;
  assert.ok(swHeaders.some((h) => h.key === 'Cache-Control' && h.value.includes('no-store')));
  assert.ok(swHeaders.some((h) => h.key === 'Service-Worker-Allowed' && h.value === '/'));

  const manifestHeaders = manifestRule.headers as Array<{ key: string; value: string }>;
  assert.ok(manifestHeaders.some((h) => h.key === 'Content-Type' && h.value.includes('application/manifest+json')));
});

test('H1: movies send FILM type and exact single genre ID even with full Kinopoisk dictionary', async (t) => {
  const seen: ValidatedKinopoiskRequest[] = [];
  mockKinopoisk(t, (req) => {
    seen.push(req);
    if (req.operation === 'filters') return RICH_FILTERS;
    return {
      total: 40,
      totalPages: 2,
      items: [{ ...fixtures.film, kinopoiskId: 700, type: 'FILM', genres: [{ genre: 'боевик' }] }],
    };
  });

  const page = await getKinopoiskCatalog({ ...BASE_FILTERS, mediaType: 'movie', genreIds: [28] }, 1);
  const filmCalls = seen.filter((r) => r.operation === 'films');
  assert.equal(filmCalls.length, 1);
  assert.equal(filmCalls[0].query.type, 'FILM');
  assert.equal(filmCalls[0].query.genres, 11);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, 700);
});

test('H1: tv scope queries TV_SERIES and MINI_SERIES, merges and deduplicates without movie noise', async (t) => {
  const seen: ValidatedKinopoiskRequest[] = [];
  mockKinopoisk(t, (req) => {
    seen.push(req);
    if (req.operation === 'filters') return RICH_FILTERS;
    if (req.query.type === 'TV_SERIES') {
      return {
        total: 100,
        totalPages: 5,
        items: [{ ...fixtures.film, kinopoiskId: 801, type: 'TV_SERIES', nameRu: 'Сериал А' }],
      };
    }
    if (req.query.type === 'MINI_SERIES') {
      return {
        total: 20,
        totalPages: 1,
        items: [
          { ...fixtures.film, kinopoiskId: 801, type: 'MINI_SERIES', nameRu: 'Сериал А' },
          { ...fixtures.film, kinopoiskId: 802, type: 'MINI_SERIES', nameRu: 'Мини-сериал Б' },
        ],
      };
    }
    throw new Error(`unexpected type ${String(req.query.type)}`);
  });

  const page = await getKinopoiskCatalog({ ...BASE_FILTERS, mediaType: 'tv' }, 1);
  const types = seen.filter((r) => r.operation === 'films').map((r) => r.query.type).sort();
  assert.deepEqual(types, ['MINI_SERIES', 'TV_SERIES']);
  assert.deepEqual(page.items.map((i) => i.id), [801, 802]);
  assert.equal(page.totalPages, 5);
});

test('H1: anime scope sends Japan country ID and anime genre ID from Kinopoisk dictionary', async (t) => {
  const seen: ValidatedKinopoiskRequest[] = [];
  mockKinopoisk(t, (req) => {
    seen.push(req);
    if (req.operation === 'filters') return RICH_FILTERS;
    return {
      total: 60,
      totalPages: 3,
      items: [
        {
          ...fixtures.film,
          kinopoiskId: 901,
          type: 'TV_SERIES',
          genres: [{ genre: 'аниме' }, { genre: 'фэнтези' }],
          countries: [{ country: 'Япония' }],
        },
        {
          ...fixtures.film,
          kinopoiskId: 902,
          type: 'FILM',
          genres: [{ genre: 'драма' }],
          countries: [{ country: 'Япония' }],
        },
      ],
    };
  });

  const page = await getKinopoiskCatalog({ ...BASE_FILTERS, mediaType: 'anime' }, 1);
  const filmCalls = seen.filter((r) => r.operation === 'films');
  assert.equal(filmCalls.length, 1);
  assert.equal(filmCalls[0].query.countries, 16);
  assert.equal(filmCalls[0].query.genres, 24);
  assert.deepEqual(page.items.map((i) => i.id), [901]);
});

test('H1: compound genres and moods send bounded (<=2) server genre streams and filter cleanly', async (t) => {
  const seen: ValidatedKinopoiskRequest[] = [];
  mockKinopoisk(t, (req) => {
    seen.push(req);
    if (req.operation === 'filters') return RICH_FILTERS;
    if (req.query.genres === 6) {
      return { total: 40, totalPages: 2, items: [{ ...fixtures.film, kinopoiskId: 1001, genres: [{ genre: 'фантастика' }] }] };
    }
    if (req.query.genres === 12) {
      return { total: 40, totalPages: 2, items: [{ ...fixtures.film, kinopoiskId: 1002, genres: [{ genre: 'фэнтези' }] }] };
    }
    return { total: 20, totalPages: 1, items: [{ ...fixtures.film, kinopoiskId: 1003, genres: [{ genre: 'триллер' }] }] };
  });

  const compound = await getKinopoiskCatalog({ ...BASE_FILTERS, mediaType: 'all', genreIds: [878] }, 1);
  const compoundCalls = seen.filter((r) => r.operation === 'films');
  assert.equal(compoundCalls.length, 2);
  assert.deepEqual(compoundCalls.map((r) => r.query.genres).sort((a, b) => Number(a) - Number(b)), [6, 12]);
  assert.deepEqual(compound.items.map((i) => i.id), [1001, 1002]);

  seen.length = 0;
  const moodPage = await getKinopoiskCatalog({ ...BASE_FILTERS, mediaType: 'movie', moods: ['plot_twist'] }, 1);
  const moodCalls = seen.filter((r) => r.operation === 'films');
  assert.ok(moodCalls.length >= 1 && moodCalls.length <= 2);
  assert.ok(moodCalls.every((r) => r.query.genres !== undefined));
  assert.ok(moodPage.items.some((i) => i.id === 1003));
});

test('H2: filmography supports directors, writers, multi-role deduplication and voteCount sorting', async (t) => {
  const credits = deduplicateKinopoiskPersonCredits([
    { id: toKinopoiskTitleId(10)!, provider: 'kinopoisk', nameRu: 'Фильм А', nameEn: null, nameOriginal: null, posterUrl: null, posterUrlPreview: null, coverUrl: null, logoUrl: null, year: 2014, rating: 8.6, general: true, description: null, professionKey: 'DIRECTOR' },
    { id: toKinopoiskTitleId(10)!, provider: 'kinopoisk', nameRu: 'Фильм А', nameEn: null, nameOriginal: null, posterUrl: null, posterUrlPreview: null, coverUrl: null, logoUrl: null, year: 2014, rating: 8.6, general: false, description: null, professionKey: 'WRITER' },
    { id: toKinopoiskTitleId(11)!, provider: 'kinopoisk', nameRu: 'Ток-шоу', nameEn: null, nameOriginal: null, posterUrl: null, posterUrlPreview: null, coverUrl: null, logoUrl: null, year: 2020, rating: null, general: false, description: null, professionKey: 'HIMSELF' },
    { id: toKinopoiskTitleId(12)!, provider: 'kinopoisk', nameRu: 'Фильм Б', nameEn: null, nameOriginal: null, posterUrl: null, posterUrlPreview: null, coverUrl: null, logoUrl: null, year: 2010, rating: 8.7, general: true, description: null, professionKey: 'DIRECTOR' },
  ]);
  assert.deepEqual(credits.map((c) => c.id), [10, 12]);
  assert.deepEqual(credits[0].professions.sort(), ['DIRECTOR', 'WRITER']);

  mockKinopoisk(t, (req) => {
    if (req.operation === 'person') {
      return {
        personId: 41477,
        nameRu: 'Кристофер Нолан',
        nameEn: 'Christopher Nolan',
        posterUrl: 'https://kinopoiskapiunofficial.tech/images/actor_posters/kp/41477.jpg',
        films: [
          { filmId: 201, nameRu: 'Менее популярный', year: '2020', rating: '9.5', general: true, professionKey: 'DIRECTOR' },
          { filmId: 201, nameRu: 'Менее популярный', year: '2020', rating: '9.5', general: false, professionKey: 'WRITER' },
          { filmId: 202, nameRu: 'Очень популярный', year: '2014', rating: '8.6', general: true, professionKey: 'DIRECTOR' },
          { filmId: 203, nameRu: 'Без голосов', year: '2000', rating: '9.9', general: true, professionKey: 'WRITER' },
        ],
      };
    }
    if (req.operation === 'film') {
      const votes: Record<number, number | null> = { 201: 15_000, 202: 900_000, 203: null };
      const ratings: Record<number, number> = { 201: 9.5, 202: 8.6, 203: 9.9 };
      return {
        ...fixtures.film,
        kinopoiskId: req.id,
        nameRu: `Film ${req.id}`,
        ratingKinopoisk: ratings[req.id!],
        ratingKinopoiskVoteCount: votes[req.id!],
      };
    }
    throw new Error(`unexpected ${req.operation}`);
  });

  const page = await getKinopoiskCatalog(
    { ...BASE_FILTERS, personId: 41477, personProvider: 'kinopoisk', sortBy: 'popularity.desc' },
    1,
  );
  // Sorted strictly by voteCount (900k > 15k > unknown 0); rating 9.9 is NOT substituted for missing votes.
  assert.deepEqual(page.items.map((i) => i.id), [202, 201, 203]);
  assert.equal(page.totalResults, 3);

  const cmp = buildCatalogSortComparator('popularity.desc');
  assert.ok(cmp(page.items[0], page.items[1]) < 0);
});

test('H3 & M3: API call counts stay minimal on details, re-open, filmography, home and catalog with cache invalidation', async (t) => {
  let calls = 0;
  const ops: string[] = [];
  mockKinopoisk(t, (req) => {
    calls += 1;
    ops.push(req.operation);
    switch (req.operation) {
      case 'film':
        return {
          ...fixtures.film,
          kinopoiskId: req.id,
          type: req.id === 500 ? 'TV_SERIES' : 'FILM',
          coverUrl: req.id === 501 ? null : fixtures.film.coverUrl,
        };
      case 'staff':
        return fixtures.staff;
      case 'videos':
        return fixtures.videos;
      case 'similars':
        return {
          total: 6,
          items: [1, 2, 3, 4, 5, 6].map((n) => ({
            filmId: 900 + n,
            nameRu: `Похожий ${n}`,
            posterUrlPreview: 'https://kinopoiskapiunofficial.tech/images/posters/kp_small/301.jpg',
            relationType: 'SIMILAR',
          })),
        };
      case 'seasons':
        return fixtures.seasons;
      case 'images':
        return fixtures.images;
      case 'person':
        return {
          ...fixtures.person,
          personId: req.id,
          films: Array.from({ length: 14 }, (_, idx) => ({
            filmId: 1000 + idx,
            nameRu: `Work ${idx}`,
            year: '2020',
            general: true,
            professionKey: 'ACTOR',
          })),
        };
      case 'collections':
        return { total: 1, totalPages: 1, items: [fixtures.film] };
      default:
        throw new Error(`unexpected ${req.operation}`);
    }
  });

  // 1. Movie details with coverUrl: exactly 4 calls (no N+1 on 6 similars)
  const movie = await getKinopoiskDetails(301);
  assert.equal(calls, 4);
  assert.equal(movie.similar.length, 6);
  assert.equal(ops.filter((o) => o === 'film').length, 1);

  // 2. Re-open same movie: 0 calls (all cached)
  await getKinopoiskDetails(301);
  assert.equal(calls, 4);

  // 3. Series details with coverUrl: 5 calls
  calls = 0;
  const series = await getKinopoiskDetails(500);
  assert.equal(calls, 5);
  assert.equal(series.item.mediaType, 'tv');

  // 4. Movie without coverUrl (M3 backdrop fallback): 5 calls (+1 images STILL)
  calls = 0;
  const noCover = await getKinopoiskDetails(501);
  assert.equal(calls, 5);
  assert.equal(noCover.item.backdropPath, fixtures.images.items[0].imageUrl);

  // 5. Filmography page 1 (14 credits): 1 person + 6 films = 7 calls (down from 13)
  calls = 0;
  const filmography = await getKinopoiskCatalog({ ...BASE_FILTERS, personId: 77, personProvider: 'kinopoisk' }, 1);
  assert.equal(calls, 7);
  assert.equal(filmography.items.length, 6);
  assert.equal(filmography.totalPages, 3);

  // 6. Re-open filmography page 1: 0 calls
  await getKinopoiskCatalog({ ...BASE_FILTERS, personId: 77, personProvider: 'kinopoisk' }, 1);
  assert.equal(calls, 7);

  // 7. Home page: 4 calls, cached repeat: 0 calls
  calls = 0;
  await getKinopoiskHome();
  assert.equal(calls, 4);
  await getKinopoiskHome();
  assert.equal(calls, 4);
});

test('M1: legacy /api/kinopoisk/resolve enforces strict BYOK (ignores env key) and blocks cross-site requests', async () => {
  const prevEnv = process.env.KINOPOISK_API_KEY;
  process.env.KINOPOISK_API_KEY = randomUUID();
  try {
    let statusCode = 0;
    let body: unknown = null;
    const makeRes = () => ({
      headers: new Map<string, string>(),
      setHeader(name: string, value: string) {
        this.headers.set(name.toLowerCase(), value);
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        body = payload;
      },
    });

    await resolveHandler(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { tmdbId: 550, mediaType: 'movie', title: 'Fight Club', originalTitle: 'Fight Club', year: '1999' },
      },
      makeRes(),
    );
    assert.equal(statusCode, 401);
    assert.equal((body as { code?: string }).code, 'NOT_CONFIGURED');

    statusCode = 0;
    body = null;
    await resolveHandler(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site', 'x-kinopoisk-api-key': randomUUID() },
        body: { tmdbId: 550, mediaType: 'movie', title: 'Fight Club', originalTitle: 'Fight Club', year: '1999' },
      },
      makeRes(),
    );
    assert.equal(statusCode, 400);
    assert.equal((body as { code?: string }).code, 'INVALID_REQUEST');

    const serverSource = readFileSync('server.ts', 'utf8');
    assert.doesNotMatch(serverSource, /process\.env\.KINOPOISK_API_KEY/);
  } finally {
    if (prevEnv === undefined) delete process.env.KINOPOISK_API_KEY;
    else process.env.KINOPOISK_API_KEY = prevEnv;
  }
});

test('M2: session-only web API key stays in memory without writing Kinopoisk key to localStorage', () => {
  const store = new Map<string, string>();
  store.set('cinescope_api_keys_v1', JSON.stringify({ tmdbApiKey: 'legacy-preserved', kinopoiskApiKey: '' }));
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    },
  });
  try {
    const key = randomUUID();
    saveStoredApiKeys({ tmdbApiKey: 'legacy-preserved', kinopoiskApiKey: key }, { persist: false });
    assert.equal(getKinopoiskApiKeyValue(), key);
    assert.equal(isSessionOnlyKinopoiskKey(), true);
    const persisted = JSON.parse(store.get('cinescope_api_keys_v1') ?? '{}') as Record<string, string>;
    assert.equal(persisted.kinopoiskApiKey, '');
    assert.equal(persisted.tmdbApiKey, 'legacy-preserved');

    clearStoredApiKeys();
    assert.equal(getKinopoiskApiKeyValue(), '');
    assert.equal(isSessionOnlyKinopoiskKey(), false);
  } finally {
    clearStoredApiKeys();
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('M4: withLibraryLock handles missing Web Locks, throwing IndexedDB, open errors and action errors without hanging', async () => {
  // 1. Neither navigator.locks nor indexedDB -> serialized in-tab fallback
  const order: number[] = [];
  const [a, b] = await Promise.all([
    withLibraryLock(() => { order.push(1); return 'first'; }, {}),
    withLibraryLock(() => { order.push(2); return 'second'; }, {}),
  ]);
  assert.deepEqual([a, b], ['first', 'second']);
  assert.deepEqual(order, [1, 2]);

  // 2. IndexedDB db.transaction throws synchronously -> no hang, falls back cleanly
  let closed = false;
  const throwingIdb = {
    open() {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        req.result = {
          transaction() { throw new Error('tx-blocked'); },
          close() { closed = true; },
        };
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  };
  const recovered = await withLibraryLock(() => 'ok-after-idb-throw', { indexedDB: throwingIdb });
  assert.equal(recovered, 'ok-after-idb-throw');
  assert.equal(closed, true);

  // 3. IndexedDB action() throws -> propagates exact action error and aborts transaction
  let aborted = false;
  const actionErrorIdb = {
    open() {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        const tx: Record<string, unknown> = {
          abort() {
            aborted = true;
            (tx.onabort as (() => void) | undefined)?.();
          },
          objectStore() {
            return {
              get() {
                const getReq: Record<string, unknown> = {};
                queueMicrotask(() => (getReq.onsuccess as (() => void) | undefined)?.());
                return getReq;
              },
            };
          },
        };
        req.result = {
          transaction() { return tx; },
          close() {},
        };
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  };
  await assert.rejects(
    withLibraryLock(() => { throw new Error('quota-exceeded'); }, { indexedDB: actionErrorIdb }),
    /quota-exceeded/,
  );
  assert.equal(aborted, true);
});

test('M5: requestPolicy survives early setTimeout wakeups on 429 retry and recommendations honor AbortSignal', async (t) => {
  // Simulate timer jitter: sleep(500) advances clock by 499ms (1ms early), then sleep(1) finishes cooldown
  let now = 10_000;
  const waits: number[] = [];
  const jitteryClock = {
    now: () => now,
    sleep: async (ms: number) => {
      waits.push(ms);
      now += ms === 500 ? 499 : ms;
    },
  };
  const schedule = createKinopoiskRequestPolicy(jitteryClock);
  const filtersReq = parseKinopoiskRequest({ operation: 'filters' })!;
  let attempts = 0;
  const result = await schedule(randomUUID(), filtersReq, async () => {
    attempts += 1;
    if (attempts === 1) throw failureFromStatus(429, 500);
    return 'recovered';
  });
  assert.equal(result, 'recovered');
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [500, 1]);

  // Recommendations abort immediately when signal is aborted
  const controller = new AbortController();
  controller.abort();
  let recCalls = 0;
  mockKinopoisk(t, () => {
    recCalls += 1;
    return { items: [fixtures.film] };
  });
  await assert.rejects(
    getKinopoiskRecommendations({ topMovieGenres: [], topTvGenres: [], excludeKeys: new Set() }, controller.signal),
    (err: unknown) => err instanceof Error,
  );
  assert.equal(recCalls, 0);
});

test('M7: legacy personName without personId never falls back to unfiltered catalog', async (t) => {
  mockKinopoisk(t, (req) => {
    if (req.operation === 'persons') return { total: 2, items: [] };
    throw new Error(`unexpected ${req.operation}`);
  });
  const result = await fetchCatalogPage(
    { ...BASE_FILTERS, personId: null, personName: 'Неоднозначное Имя' },
    1,
    false,
  );
  assert.deepEqual(result.items, []);
  assert.match(result.notice ?? '', /не удалось однозначно сопоставить/i);
});

test('H4, H5 & M6: CI workflows enforce signing safety, feature-branch release guards, npm ci, ESLint and Rust checks, and Rust guards redirects/rename', () => {
  const androidWf = readFileSync('.github/workflows/build-android-tv.yml', 'utf8');
  assert.match(androidWf, /npm ci/);
  assert.match(androidWf, /npm run lint:eslint/);
  assert.match(androidWf, /cargo check --manifest-path src-tauri\/Cargo\.toml --target armv7-linux-androideabi/);
  assert.match(androidWf, /cargo check --manifest-path src-tauri\/Cargo\.toml --target aarch64-linux-android/);
  assert.match(
    androidWf,
    /if:\s*>-\s*\n\s*steps\.sign\.outputs\.signing_mode == 'custom-secret' &&\s*\n\s*\(github\.event\.inputs\.build_mode \|\| 'release'\) == 'release' &&\s*\n\s*\(github\.ref == 'refs\/heads\/main' \|\| startsWith\(github\.ref, 'refs\/tags\/'\)\)/,
  );
  assert.doesNotMatch(androidWf, /signing_mode=ephemeral-ci/);

  const desktopWf = readFileSync('.github/workflows/release-desktop.yml', 'utf8');
  assert.equal((desktopWf.match(/npm ci/g) ?? []).length, 2);
  assert.equal((desktopWf.match(/npm run lint:eslint/g) ?? []).length, 2);
  assert.equal((desktopWf.match(/cargo test --manifest-path src-tauri\/Cargo\.toml --lib/g) ?? []).length, 2);
  assert.match(desktopWf, /publish_release:/);
  assert.match(desktopWf, /\$\{GITHUB_REF\}"\s*==\s*"refs\/heads\/main"/);
  assert.match(desktopWf, /needs\.prepare\.outputs\.should_publish == 'true'/);

  const kpHttpRs = readFileSync('src-tauri/src/kinopoisk_http.rs', 'utf8');
  assert.match(kpHttpRs, /should_follow_artwork_redirect/);
  assert.match(kpHttpRs, /read_bounded_json/);

  const offlineRs = readFileSync('src-tauri/src/offline.rs', 'utf8');
  assert.match(offlineRs, /rename_manifest_with_retry/);
});

test('Tauri versions are pinned to compatible major.minor releases across package.json, lockfiles and Cargo.toml', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
    packages: Record<string, { version?: string; integrity?: string }>;
  };
  const bunLock = readFileSync('bun.lock', 'utf8');
  const cargoToml = readFileSync('src-tauri/Cargo.toml', 'utf8');

  const majorMinor = (versionSpec: string): string => {
    const match = versionSpec.match(/(\d+)\.(\d+)\.\d+/);
    assert.ok(match, `Expected explicit major.minor.patch version, got: ${versionSpec}`);
    return `${match[1]}.${match[2]}`;
  };

  // Ensure package.json pins minor versions (~ or exact, never loose ^2)
  for (const [name, spec] of [
    ['@tauri-apps/api', pkg.dependencies['@tauri-apps/api']],
    ['@tauri-apps/plugin-opener', pkg.dependencies['@tauri-apps/plugin-opener']],
    ['@tauri-apps/cli', pkg.devDependencies['@tauri-apps/cli']],
  ]) {
    assert.match(spec ?? '', /^~?\d+\.\d+\.\d+$/, `${name} must pin major.minor in package.json (got ${spec})`);
  }

  const cargoTauri = cargoToml.match(/^tauri\s*=\s*\{\s*version\s*=\s*"([^"]+)"/m)?.[1] ?? '';
  const cargoTauriBuild = cargoToml.match(/^tauri-build\s*=\s*\{\s*version\s*=\s*"([^"]+)"/m)?.[1] ?? '';
  const cargoHttp = cargoToml.match(/^tauri-plugin-http\s*=\s*\{\s*version\s*=\s*"([^"]+)"/m)?.[1] ?? '';
  const cargoOpener = cargoToml.match(/^tauri-plugin-opener\s*=\s*"([^"]+)"/m)?.[1] ?? '';

  for (const [name, spec] of [
    ['tauri', cargoTauri],
    ['tauri-build', cargoTauriBuild],
    ['tauri-plugin-http', cargoHttp],
    ['tauri-plugin-opener', cargoOpener],
  ]) {
    assert.match(spec, /^[~=]\d+\.\d+\.\d+$/, `${name} must pin major.minor in Cargo.toml (got ${spec})`);
  }

  // Rust tauri and JS @tauri-apps/api + @tauri-apps/cli must match major.minor
  assert.equal(majorMinor(cargoTauri), majorMinor(pkg.dependencies['@tauri-apps/api']));
  assert.equal(majorMinor(cargoTauri), majorMinor(pkg.devDependencies['@tauri-apps/cli']));
  assert.equal(majorMinor(cargoOpener), majorMinor(pkg.dependencies['@tauri-apps/plugin-opener']));

  // package-lock.json and bun.lock must agree on exact resolved versions and integrity hashes
  for (const pkgName of [
    '@tauri-apps/api',
    '@tauri-apps/cli',
    '@tauri-apps/cli-darwin-arm64',
    '@tauri-apps/cli-win32-x64-msvc',
    '@tauri-apps/cli-linux-x64-gnu',
    '@tauri-apps/plugin-opener',
  ]) {
    const lockEntry = lock.packages[`node_modules/${pkgName}`];
    assert.ok(lockEntry?.version && lockEntry.integrity, `Missing ${pkgName} in package-lock.json`);
    assert.ok(
      bunLock.includes(`"${pkgName}@${lockEntry.version}"`),
      `bun.lock missing exact version ${pkgName}@${lockEntry.version}`,
    );
    assert.ok(
      bunLock.includes(`"${lockEntry.integrity}"`),
      `bun.lock integrity mismatch for ${pkgName}@${lockEntry.version}`,
    );
  }
});

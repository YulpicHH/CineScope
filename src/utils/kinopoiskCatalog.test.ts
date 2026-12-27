import { randomUUID } from 'node:crypto';
import { resolveAppModeState } from './apiKeysRules';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { CatalogFilters } from '../types';
import { createKinopoiskClient } from '../services/kinopoiskApi/client';
import { kinopoiskApi } from '../services/kinopoiskApi/client';
import { KinopoiskError } from '../services/kinopoiskApi/errors';
import type { ValidatedKinopoiskRequest } from '../services/kinopoiskApi/contract';
import { getKinopoiskCatalog, getKinopoiskDetails, getKinopoiskHome, getKinopoiskRecommendations, quickSearchKinopoisk } from '../services/kinopoiskCatalog';
import { titleHref, personHref } from './mediaRoutes';
import { excludeWatchedItems, getMediaItemKey } from './catalogHelpers';
import { applyTitleStatus, buildRecommendationProfile, removeWatchedHistoryEntry, setTitleRating, toggleFavoriteItem } from './libraryRules';
import fixtures from './fixtures/kinopoisk-openapi.json';
import { DEMO_TITLES } from '../data/demoTitles';

function setup(t: TestContext, send: (request: ValidatedKinopoiskRequest) => unknown) {
  const key = randomUUID();
  const client = createKinopoiskClient(() => async (request) => send(request), () => key);
  t.mock.method(kinopoiskApi, 'request', client.request);
}

const filters: CatalogFilters = {
  mediaType: 'all', query: '', moods: [], genreIds: [], country: '',
  year: '', minRating: 0, sortBy: 'popularity.desc', hideWatched: false,
};

test('главная сохраняет работающие секции при частичной ошибке', async (t) => {
  setup(t, ({ query }) => {
    if (query.type === 'TOP_250_MOVIES') throw new KinopoiskError({ code: 'server_error' });
    return { items: [{ ...fixtures.film, description: 'Описание' }] };
  });
  const home = await getKinopoiskHome();
  assert.equal(home.hero.id, fixtures.film.kinopoiskId);
  assert.equal(home.hero.provider, 'kinopoisk');
  assert.equal(home.hero.overview, 'Описание');
  assert.deepEqual(home.topRated, []);
});

test('каталог переводит жанр и страну в ID Kinopoisk и сохраняет страницы после локальных фильтров', async (t) => {
  setup(t, ({ operation, query }) => {
    if (operation === 'filters') return fixtures.filters;
    assert.equal(operation, 'films');
    assert.equal(query.genres, fixtures.filters.genres[0].id);
    assert.equal(query.countries, fixtures.filters.countries[0].id);
    assert.equal(query.order, 'NUM_VOTE');
    assert.equal(query.page, 2);
    return { total: 80, totalPages: 4, items: [fixtures.film] };
  });
  const page = await getKinopoiskCatalog({ ...filters, mediaType: 'movie', genreIds: [28], country: 'US' }, 2);
  assert.deepEqual(page.items, []);
  assert.equal(page.totalPages, 4);
});

test('быстрый поиск выдаёт ссылки на тайтлы и персоны Kinopoisk', async (t) => {
  setup(t, ({ operation }) => operation === 'films' ? { items: [fixtures.film] } : fixtures.persons);
  const search = await quickSearchKinopoisk('Матрица');
  assert.equal(titleHref(search.titles[0]), '/title/kinopoisk/301');
  assert.match(personHref(search.people[0]), /^\/catalog\?kpPerson=/);
});

test('карточка и фильмография получают тип произведения из Film, а библиотека сохраняет старые ID', async (t) => {
  setup(t, ({ operation, id }) => {
    switch (operation) {
      case 'film': return { ...fixtures.film, kinopoiskId: id, type: id === 32169 ? 'TV_SERIES' : 'FILM' };
      case 'staff': throw new KinopoiskError({ code: 'server_error' });
      case 'videos': return fixtures.videos;
      case 'similars': return { items: [] };
      case 'person': return { ...fixtures.person, personId: id };
      default: throw new Error('unexpected operation');
    }
  });
  const details = await getKinopoiskDetails(301);
  assert.deepEqual(details.cast, []);
  assert.equal(details.videos[0].site, 'YouTube');
  assert.equal(details.videos[0].official, false);
  const filmography = await getKinopoiskCatalog({ ...filters, personId: 999, personProvider: 'kinopoisk' }, 1);
  assert.equal(filmography.items[0].mediaType, 'tv');
  const legacy = { ...DEMO_TITLES[0].item, id: details.item.id };
  assert.notEqual(getMediaItemKey(legacy), getMediaItemKey(details.item));
  assert.equal(excludeWatchedItems([details.item], new Set(['movie:301']), true).visible.length, 1);
  const library = applyTitleStatus([], legacy, 'watched');
  const withKinopoisk = toggleFavoriteItem(setTitleRating(library, details.item, 9), details.item);
  assert.equal(withKinopoisk.length, 2);
  assert.equal(withKinopoisk[0].provider, 'kinopoisk');
  assert.equal(withKinopoisk[0].userRating, 9);
  const remaining = removeWatchedHistoryEntry(withKinopoisk, details.item.id, details.item.mediaType, undefined, 'kinopoisk');
  assert.equal(remaining[0].status, null);
  assert.equal(remaining[0].isFavorite, true);
  assert.deepEqual(remaining[1], library[0]);
  assert.equal(buildRecommendationProfile(remaining).excludeKeys.size, 2);
  assert.match(titleHref(legacy), /^\/title\/(movie|tv)\/301$/);
});

test('одного ключа Kinopoisk достаточно для выхода из стартовой настройки', () => {
  assert.deepEqual(resolveAppModeState({
    effectiveKinopoiskKey: randomUUID(), demoChosen: false,
  }), { hasApiKey: true, isDemoMode: false, needsSetup: false });
});

test('рекомендации исключают только запись того же провайдера', async (t) => {
  setup(t, () => ({ items: [fixtures.film] }));
  const profile = { topMovieGenres: [], topTvGenres: [], excludeKeys: new Set(['movie:301']) };
  assert.equal((await getKinopoiskRecommendations(profile))[0].id, 301);
  profile.excludeKeys.add('kinopoisk:301');
  assert.deepEqual(await getKinopoiskRecommendations(profile), []);
});

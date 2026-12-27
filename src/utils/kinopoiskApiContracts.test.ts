import assert from 'node:assert/strict';
import test from 'node:test';
import type { KinopoiskGenreId, KinopoiskPersonId, KinopoiskTitleId, OfflineDownloadId, TmdbTitleId } from '../types/mediaIds';
import { toKinopoiskTitleId } from '../types/mediaIds';
import { kinopoiskUpstreamUrl, normalizeKinopoiskApiKey, parseKinopoiskRequest, type KinopoiskRequest } from '../services/kinopoiskApi/contract';
import { KinopoiskError } from '../services/kinopoiskApi/errors';
import { kinopoiskMediaType, normalizeKinopoiskResponse, normalizeKinopoiskWorkType } from '../services/kinopoiskApi/normalize';
import fixtures from './fixtures/kinopoisk-openapi.json';
import { randomUUID } from 'node:crypto';

// Fixtures are built from relevant properties and examples in OpenAPI 2.0.1.
// Negative cases mutate them to exercise incomplete and unexpectedly shaped responses.

test('normalizes Film fields, dictionary IDs, and sparse search results', () => {
  const film = normalizeKinopoiskResponse('film', fixtures.film);
  assert.equal(film.id, 301);
  assert.equal(film.provider, 'kinopoisk');
  assert.equal(film.mediaType, 'movie');
  assert.deepEqual(film.genres, ['фантастика']);
  assert.equal(film.shortDescription, null);
  assert.equal(film.ratingKinopoiskVoteCount, fixtures.film.ratingKinopoiskVoteCount);
  assert.equal(film.filmLength, 136);
  assert.deepEqual(normalizeKinopoiskResponse('filters', fixtures.filters), {
    genres: [{ id: 1, name: 'боевик' }], countries: [{ id: 1, name: 'США' }],
  });
  const search = normalizeKinopoiskResponse('films', fixtures.films);
  assert.equal(search.items?.[0].id, 263531);
  assert.equal(search.items?.[0].year, 2012);
  assert.equal(search.items?.[0].genres, null);
  const keyword = normalizeKinopoiskResponse('keywordSearch', fixtures.keywordSearch);
  assert.equal(keyword.items?.[0].filmLength, 137);
  assert.equal(keyword.items?.[0].year, 2012);
});

test('keeps empty collections distinct from missing data and rejects invalid entity IDs', () => {
  assert.deepEqual(normalizeKinopoiskResponse('films', { items: [], total: 0, totalPages: 0 }), {
    items: [], total: 0, totalPages: 0,
  });
  assert.deepEqual(normalizeKinopoiskResponse('films', { items: null }), {
    items: null, total: null, totalPages: null,
  });
  assert.deepEqual(normalizeKinopoiskResponse('films', {
    items: [null, {}, { kinopoiskId: '301' }, { kinopoiskId: 0 }],
  }).items, []);
  assert.throws(() => normalizeKinopoiskResponse('film', { nameRu: 'Матрица' }), { code: 'invalid_response' });
  assert.throws(() => normalizeKinopoiskResponse('staff', null), KinopoiskError);
  const film = normalizeKinopoiskResponse('film', { kinopoiskId: 301, posterUrl: 'data:test' });
  assert.equal(film.nameRu, null);
  assert.equal(film.posterUrl, null);
  assert.equal(film.ratingKinopoisk, null);
  assert.equal(film.type, 'UNKNOWN');
  assert.equal(film.mediaType, null);
});

test('maps all OpenAPI work types and keeps unknown work unclassified', () => {
  for (const [type, mediaType] of [
    ['FILM', 'movie'], ['VIDEO', 'movie'], ['TV_SERIES', 'tv'],
    ['MINI_SERIES', 'tv'], ['TV_SHOW', 'tv'], ['UNKNOWN', null],
  ] as const) {
    const result = normalizeKinopoiskResponse('film', { ...fixtures.film, type });
    assert.equal(result.type, type);
    assert.equal(result.mediaType, mediaType);
  }
  for (const type of ['UNRECOGNIZED', null, undefined, 1]) {
    assert.equal(kinopoiskMediaType(normalizeKinopoiskWorkType(type)), null);
  }
});

test('reads staffId, personId, person search kinopoiskId, and reference filmId independently', () => {
  assert.equal(normalizeKinopoiskResponse('staff', fixtures.staff)[0].id, fixtures.staff[0].staffId);
  const person = normalizeKinopoiskResponse('person', fixtures.person);
  assert.equal(person.id, fixtures.person.personId);
  assert.equal(person.films?.[0].id, fixtures.person.films[0].filmId);
  assert.equal(person.films?.[0].year, 2009);
  assert.equal(normalizeKinopoiskResponse('persons', fixtures.persons).items?.[0].id, 66539);
  const similar = normalizeKinopoiskResponse('similars', fixtures.similars).items?.[0];
  assert.equal(similar?.id, 301);
  assert.equal('mediaType' in (similar ?? {}), false);
});

test('normalizes episodes and the documented image and video URLs', () => {
  assert.equal(normalizeKinopoiskResponse('seasons', fixtures.seasons).items?.[0].episodes?.[0].releaseDate, '2016-07-15');
  assert.deepEqual(normalizeKinopoiskResponse('images', fixtures.images).items, fixtures.images.items);
  assert.deepEqual(normalizeKinopoiskResponse('videos', fixtures.videos).items, [
    { url: fixtures.videos.items[0].url, name: null, site: 'YOUTUBE' },
  ]);
  assert.equal(normalizeKinopoiskResponse('videos', { items: [{ ...fixtures.videos.items[0], site: 'NEW' }] }).items?.[0].site, 'UNKNOWN');
});

test('keeps collection types, nationwide premiere dates, and external links distinct', () => {
  const collection = normalizeKinopoiskResponse('collections', fixtures.collections);
  assert.equal(collection.items?.[0].id, fixtures.collections.items[0].kinopoiskId);
  const premiere = normalizeKinopoiskResponse('premieres', fixtures.premieres).items?.[0];
  assert.equal(premiere?.premiereRu, fixtures.premieres.items[0].premiereRu);
  assert.equal('mediaType' in (premiere ?? {}), false);
  const sources = normalizeKinopoiskResponse('externalSources', fixtures.externalSources);
  assert.equal(sources.items?.[0].url, fixtures.externalSources.items[0].url);
});

test('allows only documented operations, parameters, and ID domains', () => {
  const titleId = toKinopoiskTitleId(fixtures.film.kinopoiskId);
  assert.ok(titleId);
  const request: KinopoiskRequest<'film'> = { operation: 'film', id: titleId };
  const parsed = parseKinopoiskRequest(request);
  assert.ok(parsed);
  assert.equal(kinopoiskUpstreamUrl(parsed).href, 'https://kinopoiskapiunofficial.tech/api/v2.2/films/301');
  assert.equal(parseKinopoiskRequest({ operation: 'filters', url: 'https://example.org' }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'constructor' }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'film', id: 17_000_001 }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'persons', query: { name: 'Введите имя', page: 3 } }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'persons' }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'films', query: { genres: [1, 2] } }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'films', query: { api_key: randomUUID() } }), null);
  assert.equal(parseKinopoiskRequest({ operation: 'films', query: { type: 'VIDEO' } }), null);
  assert.deepEqual(parseKinopoiskRequest({ operation: 'films', query: { page: 1, keyword: 'Матрица' } }),
    parseKinopoiskRequest({ operation: 'films', query: { keyword: 'Матрица', page: 1 } }));
});

test('validates the existing BYOK format without interpreting arbitrary credentials', () => {
  const value = randomUUID();
  assert.equal(normalizeKinopoiskApiKey(` ${value} `), value);
  for (const malformed of ['', `${value}\r\nother`, 'MY_KINOPOISK_API_KEY', value.repeat(5), null, [value]]) {
    assert.equal(normalizeKinopoiskApiKey(malformed), null);
  }
});

// These checks fail TypeScript if brands share assignability.
type Assert<T extends true> = T;
type Distinct<Left, Right> = Left extends Right ? false : true;
export type IdentityAssertions = [
  Assert<Distinct<KinopoiskTitleId, TmdbTitleId>>,
  Assert<Distinct<KinopoiskTitleId, KinopoiskPersonId>>,
  Assert<Distinct<KinopoiskGenreId, KinopoiskTitleId>>,
  Assert<Distinct<OfflineDownloadId, KinopoiskTitleId>>,
  Assert<Distinct<number, KinopoiskTitleId>>,
];

import {
  toKinopoiskCountryId, toKinopoiskGenreId, toKinopoiskPersonId, toKinopoiskTitleId,
} from '../../types/mediaIds.ts';
import { asRecord, type KinopoiskOperation } from './contract.ts';
import type {
  CountryDto, EpisodeDto, ExternalSourceResponseItemsDto, FilmDto,
  FilmSearchByFiltersResponseItemsDto, FilmSearchResponseFilmsDto,
  FiltersResponseCountriesDto, FiltersResponseGenresDto, GenreDto, ImageResponseItemsDto,
  KinopoiskResponseDtoByOperation, PersonByNameResponseItemsDto, PersonResponseFilmsDto,
  PremiereResponseItemDto, SeasonDto, SimilarFilmResponseItemsDto, StaffResponseDto,
  VideoResponseItemsDto, FilmCollectionResponseItemsDto,
} from './dto.ts';
import { KinopoiskError } from './errors.ts';

export type KinopoiskWorkType = FilmDto['type'];

const workTypes: readonly KinopoiskWorkType[] = [
  'FILM', 'VIDEO', 'TV_SERIES', 'MINI_SERIES', 'TV_SHOW', 'UNKNOWN',
];

export function normalizeKinopoiskWorkType(type: unknown): KinopoiskWorkType {
  return workTypes.find((known) => known === type) ?? 'UNKNOWN';
}

export function kinopoiskMediaType(type: KinopoiskWorkType): 'movie' | 'tv' | null {
  switch (type) {
    case 'FILM':
    case 'VIDEO': return 'movie';
    case 'TV_SERIES':
    case 'MINI_SERIES':
    case 'TV_SHOW': return 'tv';
    case 'UNKNOWN': return null;
  }
}

// Keep the documented property names while validating every wire value before use.
type Untrusted<T> = { [K in keyof T]?: unknown };

function dto<T>(value: unknown): Untrusted<T> {
  return asRecord(value) ?? {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function legacyNumber(value: unknown): number | null {
  const numericText = text(value);
  return numericText && /^\d+(?:\.\d+)?$/.test(numericText) ? number(Number(numericText)) : null;
}

function legacyDuration(value: unknown): number | null {
  const parts = text(value)?.match(/^(\d+):([0-5]\d)$/);
  return count(parts ? Number(parts[1]) * 60 + Number(parts[2]) : legacyNumber(value));
}

function boolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function httpUrl(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? raw : null;
  } catch {
    return null;
  }
}

function list<T>(value: unknown, normalize: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const normalized: T[] = [];
  for (const item of value) {
    const result = normalize(item);
    if (result !== null) normalized.push(result);
  }
  return normalized;
}

function names(raw: Untrusted<{ nameRu: string; nameEn: string; nameOriginal: string }>) {
  return { nameRu: text(raw.nameRu), nameEn: text(raw.nameEn), nameOriginal: text(raw.nameOriginal) };
}

function artwork(raw: Untrusted<{ posterUrl: string; posterUrlPreview: string; coverUrl: string; logoUrl: string }>) {
  return {
    posterUrl: httpUrl(raw.posterUrl), posterUrlPreview: httpUrl(raw.posterUrlPreview),
    coverUrl: httpUrl(raw.coverUrl), logoUrl: httpUrl(raw.logoUrl),
  };
}

function titleReference(
  rawId: unknown,
  raw: Parameters<typeof names>[0] & Parameters<typeof artwork>[0],
) {
  const id = toKinopoiskTitleId(rawId);
  return id === null ? null : { provider: 'kinopoisk' as const, id, ...names(raw), ...artwork(raw) };
}

function genres(value: unknown) {
  return list(value, (item) => text(dto<GenreDto>(item).genre));
}

function countries(value: unknown) {
  return list(value, (item) => text(dto<CountryDto>(item).country));
}

function titleSummary(value: unknown) {
  const raw = dto<FilmSearchByFiltersResponseItemsDto & FilmCollectionResponseItemsDto>(value);
  const reference = titleReference(raw.kinopoiskId, raw);
  if (!reference) return null;
  const type = normalizeKinopoiskWorkType(raw.type);
  return {
    ...reference, type, mediaType: kinopoiskMediaType(type), year: count(raw.year),
    imdbId: text(raw.imdbId), ratingKinopoisk: number(raw.ratingKinopoisk), ratingImdb: number(raw.ratingImdb),
    genres: genres(raw.genres), countries: countries(raw.countries),
  };
}

function film(value: unknown) {
  const raw = dto<FilmDto>(value);
  const summary = titleSummary(value);
  return summary && {
    ...summary, description: text(raw.description), shortDescription: text(raw.shortDescription),
    filmLength: count(raw.filmLength), ratingKinopoiskVoteCount: count(raw.ratingKinopoiskVoteCount),
    ratingAgeLimits: text(raw.ratingAgeLimits), startYear: count(raw.startYear), endYear: count(raw.endYear),
    serial: boolean(raw.serial), webUrl: httpUrl(raw.webUrl), lastSync: text(raw.lastSync),
  };
}

function collectionItem(value: unknown) {
  const raw = dto<FilmCollectionResponseItemsDto>(value);
  const summary = titleSummary(value);
  return summary && { ...summary, description: text(raw.description), ratingAgeLimits: text(raw.ratingAgeLimits) };
}

function keywordItem(value: unknown) {
  const raw = dto<FilmSearchResponseFilmsDto>(value);
  const reference = titleReference(raw.filmId, raw);
  if (!reference) return null;
  const type = normalizeKinopoiskWorkType(raw.type);
  return {
    ...reference, type, mediaType: kinopoiskMediaType(type), year: count(legacyNumber(raw.year)),
    rating: legacyNumber(raw.rating), ratingVoteCount: count(raw.ratingVoteCount),
    description: text(raw.description), filmLength: legacyDuration(raw.filmLength),
    genres: genres(raw.genres), countries: countries(raw.countries),
  };
}

function premiere(value: unknown) {
  const raw = dto<PremiereResponseItemDto>(value);
  const reference = titleReference(raw.kinopoiskId, raw);
  return reference && {
    ...reference, year: count(raw.year), premiereRu: text(raw.premiereRu), duration: count(raw.duration),
    genres: genres(raw.genres), countries: countries(raw.countries),
  };
}

function personReference(rawId: unknown, raw: Parameters<typeof names>[0] & { posterUrl?: unknown }) {
  const id = toKinopoiskPersonId(rawId);
  return id === null ? null : {
    provider: 'kinopoisk' as const, id, nameRu: text(raw.nameRu), nameEn: text(raw.nameEn),
    posterUrl: httpUrl(raw.posterUrl),
  };
}

function castMember(value: unknown) {
  const raw = dto<StaffResponseDto>(value);
  const reference = personReference(raw.staffId, raw);
  return reference && {
    ...reference, description: text(raw.description), professionKey: text(raw.professionKey),
    professionText: text(raw.professionText),
  };
}

function credit(value: unknown) {
  const raw = dto<PersonResponseFilmsDto>(value);
  const reference = titleReference(raw.filmId, raw);
  return reference && {
    ...reference, year: count(legacyNumber(raw.year)), rating: legacyNumber(raw.rating),
    general: boolean(raw.general), description: text(raw.description), professionKey: text(raw.professionKey),
  };
}

function person(value: unknown) {
  const raw = dto<KinopoiskResponseDtoByOperation['person']>(value);
  const reference = personReference(raw.personId, raw);
  return reference && {
    ...reference, webUrl: httpUrl(raw.webUrl), profession: text(raw.profession), films: list(raw.films, credit),
  };
}

function personSearchItem(value: unknown) {
  const raw = dto<PersonByNameResponseItemsDto>(value);
  const reference = personReference(raw.kinopoiskId, raw);
  return reference && { ...reference, webUrl: httpUrl(raw.webUrl), sex: text(raw.sex) };
}

function similar(value: unknown) {
  const raw = dto<SimilarFilmResponseItemsDto>(value);
  const reference = titleReference(raw.filmId, raw);
  return reference && { ...reference, relationType: text(raw.relationType) };
}

function episode(value: unknown) {
  if (!asRecord(value)) return null;
  const raw = dto<EpisodeDto>(value);
  return {
    seasonNumber: count(raw.seasonNumber), episodeNumber: count(raw.episodeNumber),
    nameRu: text(raw.nameRu), nameEn: text(raw.nameEn), synopsis: text(raw.synopsis), releaseDate: text(raw.releaseDate),
  };
}

function season(value: unknown) {
  if (!asRecord(value)) return null;
  const raw = dto<SeasonDto>(value);
  return { number: count(raw.number), episodes: list(raw.episodes, episode) };
}

function image(value: unknown) {
  const raw = dto<ImageResponseItemsDto>(value);
  const imageUrl = httpUrl(raw.imageUrl);
  const previewUrl = httpUrl(raw.previewUrl);
  return imageUrl || previewUrl ? { imageUrl, previewUrl } : null;
}

function video(value: unknown) {
  const raw = dto<VideoResponseItemsDto>(value);
  const url = httpUrl(raw.url);
  const site = ['YOUTUBE', 'KINOPOISK_WIDGET', 'YANDEX_DISK'].find((known) => known === raw.site) ?? 'UNKNOWN';
  return url === null ? null : { url, name: text(raw.name), site };
}

function externalSource(value: unknown) {
  const raw = dto<ExternalSourceResponseItemsDto>(value);
  const url = httpUrl(raw.url);
  return url === null ? null : { url, platform: text(raw.platform), logoUrl: httpUrl(raw.logoUrl) };
}

function genreFilter(value: unknown) {
  const raw = dto<FiltersResponseGenresDto>(value);
  const id = toKinopoiskGenreId(raw.id);
  const name = text(raw.genre);
  return id && name ? { id, name } : null;
}

function countryFilter(value: unknown) {
  const raw = dto<FiltersResponseCountriesDto>(value);
  const id = toKinopoiskCountryId(raw.id);
  const name = text(raw.country);
  return id && name ? { id, name } : null;
}

function filters(value: unknown) {
  const raw = dto<KinopoiskResponseDtoByOperation['filters']>(value);
  return { genres: list(raw.genres, genreFilter), countries: list(raw.countries, countryFilter) };
}

function paged<T>(value: unknown, normalize: (item: unknown) => T | null) {
  const raw = dto<{ total: number; totalPages: number; items: unknown[] }>(value);
  return { total: count(raw.total), totalPages: count(raw.totalPages), items: list(raw.items, normalize) };
}

function collection<T>(value: unknown, normalize: (item: unknown) => T | null) {
  const raw = dto<{ total: number; items: unknown[] }>(value);
  return { total: count(raw.total), items: list(raw.items, normalize) };
}

const normalizers = {
  filters,
  films: (value: unknown) => paged(value, titleSummary),
  keywordSearch: (value: unknown) => {
    const raw = dto<KinopoiskResponseDtoByOperation['keywordSearch']>(value);
    return { total: count(raw.searchFilmsCountResult), totalPages: count(raw.pagesCount), items: list(raw.films, keywordItem) };
  },
  collections: (value: unknown) => paged(value, collectionItem),
  premieres: (value: unknown) => collection(value, premiere),
  film,
  staff: (value: unknown) => list(value, castMember),
  person,
  persons: (value: unknown) => collection(value, personSearchItem),
  similars: (value: unknown) => collection(value, similar),
  seasons: (value: unknown) => collection(value, season),
  images: (value: unknown) => paged(value, image),
  videos: (value: unknown) => collection(value, video),
  externalSources: (value: unknown) => collection(value, externalSource),
} satisfies Record<KinopoiskOperation, (value: unknown) => unknown>;

export type KinopoiskData<K extends KinopoiskOperation> = NonNullable<ReturnType<typeof normalizers[K]>>;

export function normalizeKinopoiskResponse<K extends KinopoiskOperation>(operation: K, value: unknown): KinopoiskData<K> {
  if (operation !== 'staff' && !asRecord(value)) throw new KinopoiskError({ code: 'invalid_response' });
  const result = normalizers[operation](value);
  if (result === null) throw new KinopoiskError({ code: 'invalid_response' });
  return result as KinopoiskData<K>;
}

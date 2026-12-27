import { PLACEHOLDER_KINOPOISK_KEY } from '../../utils/apiKeysRules.ts';
import type {
  KinopoiskCountryId, KinopoiskGenreId, KinopoiskPersonId, KinopoiskTitleId,
} from '../../types/mediaIds.ts';
import operations from './operations.json' with { type: 'json' };

export const KINOPOISK_ORIGIN = 'https://kinopoiskapiunofficial.tech';
export const KINOPOISK_WEB_PATH = '/api/kinopoisk/request';
export const KINOPOISK_KEY_HEADER = 'X-API-KEY';
export const KINOPOISK_TIMEOUT_MS = 8_000;
export const KINOPOISK_RESPONSE_BYTES = 4 * 1024 * 1024;

export type KinopoiskOperation = keyof typeof operations;
export type KinopoiskFilmFilter = 'FILM' | 'TV_SHOW' | 'TV_SERIES' | 'MINI_SERIES' | 'ALL';
export type KinopoiskCollectionType =
  | 'TOP_POPULAR_ALL' | 'TOP_POPULAR_MOVIES' | 'TOP_250_TV_SHOWS' | 'TOP_250_MOVIES'
  | 'VAMPIRE_THEME' | 'COMICS_THEME' | 'CLOSES_RELEASES' | 'FAMILY'
  | 'OSKAR_WINNERS_2021' | 'LOVE_THEME' | 'ZOMBIE_THEME' | 'CATASTROPHE_THEME'
  | 'KIDS_ANIMATION_THEME' | 'POPULAR_SERIES' | 'TOP_100_GREATEST_MOVIES_XXI' | 'PROGRAMMERS_THEME';
export type KinopoiskMonth =
  | 'JANUARY' | 'FEBRUARY' | 'MARCH' | 'APRIL' | 'MAY' | 'JUNE'
  | 'JULY' | 'AUGUST' | 'SEPTEMBER' | 'OCTOBER' | 'NOVEMBER' | 'DECEMBER';
export type KinopoiskImageType =
  | 'STILL' | 'SHOOTING' | 'POSTER' | 'FAN_ART' | 'PROMO'
  | 'CONCEPT' | 'WALLPAPER' | 'COVER' | 'SCREENSHOT' | 'UNKNOWN';

type FilmQuery = {
  countries?: KinopoiskCountryId;
  genres?: KinopoiskGenreId;
  order?: 'RATING' | 'NUM_VOTE' | 'YEAR';
  type?: KinopoiskFilmFilter;
  ratingFrom?: number;
  ratingTo?: number;
  yearFrom?: number;
  yearTo?: number;
  imdbId?: string;
  keyword?: string;
  page?: number;
};

type OperationArguments = {
  filters: { id?: never; query?: never };
  films: { query?: FilmQuery };
  keywordSearch: { query: { keyword: string; page?: number } };
  collections: { query?: { type?: KinopoiskCollectionType; page?: number } };
  premieres: { query: { year: number; month: KinopoiskMonth } };
  film: { id: KinopoiskTitleId };
  staff: { query: { filmId: KinopoiskTitleId } };
  person: { id: KinopoiskPersonId };
  persons: { query: { name: string; page?: number } };
  similars: { id: KinopoiskTitleId };
  seasons: { id: KinopoiskTitleId };
  images: { id: KinopoiskTitleId; query?: { type?: KinopoiskImageType; page?: number } };
  videos: { id: KinopoiskTitleId };
  externalSources: { id: KinopoiskTitleId; query?: { page?: number } };
};

export type KinopoiskRequest<Operation extends KinopoiskOperation = KinopoiskOperation> = {
  [K in Operation]: { operation: K } & OperationArguments[K];
}[Operation];

export interface ValidatedKinopoiskRequest {
  operation: KinopoiskOperation;
  id?: number;
  query: Readonly<Record<string, string | number>>;
}

interface Rule {
  type: string;
  minimum?: number;
  maximum?: number;
  enum?: string[];
  required?: boolean;
}

interface OperationSpec {
  path: string;
  perSecond: number;
  query: Record<string, Rule>;
  id?: Rule;
}

const operationSpecs: Record<KinopoiskOperation, OperationSpec> = operations;
const textEncoder = new TextEncoder();

export function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function matchesRule(value: unknown, rule: Rule): value is string | number {
  if (rule.type === 'string') {
    return typeof value === 'string' && value.trim().length > 0 &&
      textEncoder.encode(value).length <= 1024 &&
      (!rule.enum || rule.enum.includes(value));
  }
  return typeof value === 'number' && Number.isFinite(value) &&
    (rule.type !== 'integer' || Number.isSafeInteger(value)) &&
    (rule.minimum === undefined || value >= rule.minimum) &&
    (rule.maximum === undefined || value <= rule.maximum);
}

export function parseKinopoiskRequest(input: unknown): ValidatedKinopoiskRequest | null {
  const data = asRecord(input);
  if (!data || typeof data.operation !== 'string' || !hasOwn(operationSpecs, data.operation) ||
    Object.keys(data).some((key) => key !== 'operation' && key !== 'id' && key !== 'query')) return null;

  const operation = data.operation as KinopoiskOperation;
  const spec = operationSpecs[operation];
  const id = typeof data.id === 'number' ? data.id : undefined;
  if (spec.id ? !matchesRule(id, spec.id) : data.id !== undefined) return null;
  const query = data.query === undefined ? {} : asRecord(data.query);
  if (!query || Object.keys(query).some((key) => !hasOwn(spec.query, key))) return null;

  const validated: Record<string, string | number> = {};
  // Iterate in spec order so equivalent queries have the same in-flight key.
  for (const [name, rule] of Object.entries(spec.query)) {
    const value = hasOwn(query, name) ? query[name] : undefined;
    if (value === undefined && !rule.required) continue;
    if (!matchesRule(value, rule)) return null;
    validated[name] = value;
  }
  return { operation, ...(id === undefined ? {} : { id }), query: validated };
}

export function kinopoiskOperationLimit(operation: KinopoiskOperation): number {
  return operationSpecs[operation].perSecond;
}

export function kinopoiskUpstreamUrl(request: ValidatedKinopoiskRequest): URL {
  const path = operationSpecs[request.operation].path.replace('{id}', String(request.id));
  const url = new URL(path, KINOPOISK_ORIGIN);
  for (const [key, value] of Object.entries(request.query)) url.searchParams.set(key, String(value));
  return url;
}

export function normalizeKinopoiskApiKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return key !== PLACEHOLDER_KINOPOISK_KEY && /^[!-~]{1,128}$/.test(key) ? key : null;
}

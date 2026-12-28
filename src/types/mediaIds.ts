declare const identity: unique symbol;

type Id<Value, Kind extends string> = Value & { readonly [identity]: Kind };

export type KinopoiskTitleId = Id<number, 'kinopoisk-title'>;
export type KinopoiskPersonId = Id<number, 'kinopoisk-person'>;
export type KinopoiskGenreId = Id<number, 'kinopoisk-genre'>;
export type KinopoiskCountryId = Id<number, 'kinopoisk-country'>;
export type TmdbTitleId = Id<number, 'tmdb-title'>;
export type TmdbPersonId = Id<number, 'tmdb-person'>;
export type TmdbGenreId = Id<number, 'tmdb-genre'>;
export type OfflineDownloadId = Id<string, 'offline-download'>;

export type TitleIdentity =
  | { provider: 'kinopoisk'; id: KinopoiskTitleId }
  | { provider: 'tmdb'; id: TmdbTitleId; mediaType: 'movie' | 'tv' };

export function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function toKinopoiskTitleId(value: unknown): KinopoiskTitleId | null {
  return isPositiveId(value) ? value as KinopoiskTitleId : null;
}

export function toKinopoiskPersonId(value: unknown): KinopoiskPersonId | null {
  return isPositiveId(value) ? value as KinopoiskPersonId : null;
}

export function toKinopoiskGenreId(value: unknown): KinopoiskGenreId | null {
  return isPositiveId(value) ? value as KinopoiskGenreId : null;
}

export function toKinopoiskCountryId(value: unknown): KinopoiskCountryId | null {
  return isPositiveId(value) ? value as KinopoiskCountryId : null;
}

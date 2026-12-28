import type { CatalogFilters, Genre, MediaItem, MediaType, TitleDetailsData, VideoItem } from '../types';
import { MOVIE_GENRES, TV_GENRES } from '../data/demoTitles';
import { toKinopoiskPersonId, toKinopoiskTitleId, type KinopoiskGenreId } from '../types/mediaIds';
import {
  buildCatalogSortComparator, CATALOG_COUNTRIES, getMediaItemKey, expandSingleGenreForMediaType,
  getAnimeMoodGenresForMediaType, interleaveMediaStreams, isAnimeItem, itemMatchesGenres, itemMatchesMoods,
} from '../utils/catalogHelpers';
import { getMoodGenresForMediaType } from '../utils/moodMapping';
import { isValidYouTubeVideoKey } from '../utils/youtubeEmbed';
import type { QuickSearchPerson, QuickSearchResults } from '../utils/quickSearch';
import type { HomeSectionsData, PaginatedCatalogResult } from './demoCatalog';
import { subscribeApiKeys } from './apiKeys';
import { kinopoiskApi } from './kinopoiskApi/client';
import type {
  KinopoiskCollectionType, KinopoiskFilmFilter, KinopoiskOperation, KinopoiskRequest,
} from './kinopoiskApi/contract';
import type { KinopoiskData } from './kinopoiskApi/normalize';

type Summary = NonNullable<KinopoiskData<'films'>['items']>[number];
type SimilarEntry = NonNullable<KinopoiskData<'similars'>['items']>[number];
type Film = KinopoiskData<'film'>;
type Dictionary = KinopoiskData<'filters'>;
type PersonCredit = NonNullable<KinopoiskData<'person'>['films']>[number];
export type CatalogPageResult = PaginatedCatalogResult & { notice?: string; people?: QuickSearchPerson[] };

const MAX_CACHE_ENTRIES = 250;
const MAX_CATALOG_STREAMS = 2;
const FILMOGRAPHY_PAGE_SIZE = 6;
const FILMOGRAPHY_CONCURRENCY = 3;

const CACHE_TTL_MS: Partial<Record<KinopoiskOperation, number>> = {
  filters: 30 * 60_000,
  film: 15 * 60_000,
  person: 15 * 60_000,
  staff: 15 * 60_000,
  videos: 15 * 60_000,
  similars: 15 * 60_000,
  seasons: 15 * 60_000,
  images: 15 * 60_000,
  collections: 5 * 60_000,
  films: 5 * 60_000,
  persons: 5 * 60_000,
};

const PROFESSION_PRIORITY: Record<string, number> = {
  DIRECTOR: 1,
  ACTOR: 2,
  WRITER: 3,
  PRODUCER: 4,
  VOICE_MALE: 5,
  VOICE_FEMALE: 5,
  COMPOSER: 6,
  OPERATOR: 7,
  EDITOR: 8,
  DESIGN: 9,
  PRODUCER_USSR: 10,
  VOICE_DIRECTOR: 11,
  TRANSLATOR: 12,
  HIMSELF: 20,
  HERSELF: 20,
  HRONO_TITR_MALE: 21,
  HRONO_TITR_FEMALE: 21,
  UNKNOWN: 30,
};

const NON_CREATIVE_PROFESSIONS = new Set([
  'HIMSELF', 'HERSELF', 'HRONO_TITR_MALE', 'HRONO_TITR_FEMALE',
]);

const PROFESSION_LABELS: Record<string, string> = {
  DIRECTOR: 'Режиссёр',
  ACTOR: 'Актёр',
  WRITER: 'Сценарист',
  PRODUCER: 'Продюсер',
  PRODUCER_USSR: 'Продюсер',
  COMPOSER: 'Композитор',
  OPERATOR: 'Оператор',
  EDITOR: 'Монтажёр',
  DESIGN: 'Художник',
  VOICE_MALE: 'Озвучка',
  VOICE_FEMALE: 'Озвучка',
  VOICE_DIRECTOR: 'Режиссёр дубляжа',
  TRANSLATOR: 'Переводчик',
  HIMSELF: 'Камео',
  HERSELF: 'Камео',
};

const normalizeName = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е');

function normalizeCountry(value: string): string {
  const name = normalizeName(value);
  if (name === 'корея южная' || name === 'республика корея') return 'южная корея';
  return name;
}

function uiGenres(name: string): number[] {
  const normal = normalizeName(name);
  const direct = [...MOVIE_GENRES, ...TV_GENRES]
    .filter((genre) => normalizeName(genre.name) === normal)
    .map((genre) => genre.id);
  if (normal === 'аниме') direct.push(16);
  if (normal === 'фантастика' || normal === 'фэнтези') direct.push(10765);
  if (normal === 'боевик' || normal === 'приключения') direct.push(10759);
  if (normal === 'военный') direct.push(10768);
  return [...new Set(direct)];
}

function artwork(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!['kinopoiskapiunofficial.tech', 'avatars.mds.yandex.net', 'st.kp.yandex.net'].includes(parsed.hostname)) {
      return null;
    }
    if (parsed.port) return null;
    parsed.protocol = 'https:';
    return parsed.href;
  } catch {
    return null;
  }
}

export function toKinopoiskCard(raw: Summary, detail?: Film): MediaItem | null {
  if (!raw.mediaType) return null;
  const names = raw.genres ?? [];
  const genres: Genre[] = names.flatMap((name) => {
    const ids = uiGenres(name);
    return ids.length ? [{ id: ids[0], name }] : [];
  });
  const base = {
    id: raw.id, provider: 'kinopoisk' as const, mediaType: raw.mediaType,
    title: raw.nameRu ?? raw.nameOriginal ?? raw.nameEn ?? 'Без названия',
    originalTitle: raw.nameOriginal ?? raw.nameEn ?? '',
    overview: detail?.description ?? detail?.shortDescription ?? '',
    posterPath: detail ? artwork(raw.posterUrl) ?? artwork(raw.posterUrlPreview) : artwork(raw.posterUrlPreview) ?? artwork(raw.posterUrl),
    backdropPath: artwork(raw.coverUrl), releaseDate: raw.year?.toString() ?? '', year: raw.year?.toString() ?? '',
    genres, genreLabels: names, genreIds: [...new Set(names.flatMap(uiGenres))],
    voteAverage: raw.ratingKinopoisk ?? 0, voteCount: detail?.ratingKinopoiskVoteCount ?? 0, popularity: 0,
    originCountry: (raw.countries ?? []).map((country) =>
      CATALOG_COUNTRIES.find(({ label, code }) => code && normalizeCountry(label) === normalizeCountry(country))?.code ?? country),
  };
  return raw.mediaType === 'movie'
    ? { ...base, mediaType: 'movie', runtime: detail?.filmLength ?? null }
    : { ...base, mediaType: 'tv', numberOfSeasons: null, numberOfEpisodes: null, episodeRuntime: null };
}

function toSimilarCard(raw: SimilarEntry, fallbackMediaType: MediaType): MediaItem {
  const base = {
    id: raw.id,
    provider: 'kinopoisk' as const,
    mediaType: fallbackMediaType,
    title: raw.nameRu ?? raw.nameOriginal ?? raw.nameEn ?? 'Без названия',
    originalTitle: raw.nameOriginal ?? raw.nameEn ?? '',
    overview: '',
    posterPath: artwork(raw.posterUrlPreview) ?? artwork(raw.posterUrl),
    backdropPath: null,
    releaseDate: '',
    year: '',
    genres: [],
    genreLabels: [],
    genreIds: [],
    voteAverage: 0,
    voteCount: 0,
    popularity: 0,
    originCountry: [],
  };
  return fallbackMediaType === 'movie'
    ? { ...base, mediaType: 'movie', runtime: null }
    : { ...base, mediaType: 'tv', numberOfSeasons: null, numberOfEpisodes: null, episodeRuntime: null };
}

const cache = new Map<string, { expires: number; value: unknown }>();
let generation = 0;

export function clearKinopoiskCatalogCache(): void {
  generation += 1;
  cache.clear();
}

subscribeApiKeys(() => {
  clearKinopoiskCatalogCache();
});

async function cachedRequest<const R extends KinopoiskRequest>(
  request: R,
  signal?: AbortSignal,
): Promise<KinopoiskData<R['operation']>> {
  const ttl = CACHE_TTL_MS[request.operation];
  const key = JSON.stringify(request);
  const started = generation;
  if (ttl && !signal?.aborted) {
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.value as KinopoiskData<R['operation']>;
    }
    if (cached) cache.delete(key);
  }
  const value = await kinopoiskApi.request(request, { signal });
  if (
    (request.operation === 'film' || request.operation === 'person') &&
    'id' in request &&
    (!('id' in value) || value.id !== request.id)
  ) {
    throw new Error('Кинопоиск вернул сведения о другой записи.');
  }
  if (ttl && generation === started) {
    cache.delete(key);
    cache.set(key, { value, expires: Date.now() + ttl });
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  return value;
}

function cards(items: Summary[] | null) {
  return (items ?? []).flatMap((raw) => {
    const item = toKinopoiskCard(raw);
    return item ? [item] : [];
  });
}

export async function getKinopoiskHome(signal?: AbortSignal): Promise<HomeSectionsData> {
  const sections: KinopoiskCollectionType[] = ['TOP_POPULAR_MOVIES', 'TOP_250_MOVIES', 'CLOSES_RELEASES', 'POPULAR_SERIES'];
  const results = await Promise.allSettled(sections.map((type) =>
    cachedRequest({ operation: 'collections', query: { type } }, signal)));
  const [trending, topRated, nowPlaying, popularSeries] = results.map((section) =>
    section.status === 'fulfilled' ? cards(section.value.items).map((item) => ({
      ...item, overview: section.value.items?.find((entry) => entry.id === item.id)?.description ?? '',
    })) : []);
  const pool = [...trending, ...topRated, ...nowPlaying, ...popularSeries];
  const hero = pool.find((item) => item.backdropPath && item.overview) ?? pool[0];
  if (!hero) {
    const failure = results.find((section) => section.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    throw new Error('В подборках Кинопоиска пока нет тайтлов.');
  }
  return { hero, trending, topRated, nowPlaying, popularSeries };
}

function matches(item: MediaItem, filters: CatalogFilters) {
  return (filters.mediaType === 'all' || filters.mediaType === item.mediaType ||
    (filters.mediaType === 'anime' && isAnimeItem(item))) &&
    itemMatchesGenres(item, filters.genreIds, filters.mediaType) &&
    itemMatchesMoods(item, filters.moods, filters.mediaType) &&
    (!filters.country || item.originCountry.includes(filters.country)) &&
    (!filters.year || item.year === filters.year) &&
    item.voteAverage >= filters.minRating;
}

function dictionaryGenresForUiIds(uiIds: number[], dictionary: Dictionary): KinopoiskGenreId[] {
  const entries = dictionary.genres ?? [];
  const resolved: KinopoiskGenreId[] = [];
  const seen = new Set<number>();
  for (const uiId of uiIds) {
    for (const entry of entries) {
      if (!seen.has(entry.id) && uiGenres(entry.name).includes(uiId)) {
        seen.add(entry.id);
        resolved.push(entry.id);
      }
    }
  }
  return resolved;
}

function resolveAnimeGenreId(dictionary: Dictionary): KinopoiskGenreId | undefined {
  const entries = dictionary.genres ?? [];
  const anime = entries.find(({ name }) => normalizeName(name) === 'аниме');
  if (anime) return anime.id;
  const animation = entries.find(({ name }) => normalizeName(name) === 'мультфильм');
  return animation?.id;
}

function resolveServerGenres(filters: CatalogFilters, dictionary: Dictionary): {
  genres: Array<KinopoiskGenreId | undefined>;
  clientFiltered: boolean;
} {
  if (filters.mediaType === 'anime') {
    const animeId = resolveAnimeGenreId(dictionary);
    return {
      genres: [animeId],
      clientFiltered: filters.genreIds.length > 0 || filters.moods.length > 0 || animeId === undefined,
    };
  }

  const targetTypes: MediaType[] =
    filters.mediaType === 'movie' ? ['movie']
      : filters.mediaType === 'tv' ? ['tv']
        : ['movie', 'tv'];

  if (filters.genreIds.length === 1) {
    const expanded = [...new Set(targetTypes.flatMap((type) =>
      expandSingleGenreForMediaType(filters.genreIds[0], filters.mediaType, type)))];
    const matched = dictionaryGenresForUiIds(expanded, dictionary);
    if (matched.length === 0) return { genres: [undefined], clientFiltered: true };
    if (matched.length === 1) return { genres: [matched[0]], clientFiltered: filters.moods.length > 0 };
    return {
      genres: matched.slice(0, MAX_CATALOG_STREAMS),
      clientFiltered: matched.length > MAX_CATALOG_STREAMS || filters.moods.length > 0,
    };
  }

  if (filters.genreIds.length > 1) {
    // AND-семантика: выбираем один наиболее однозначный (1-к-1) жанр как серверный надмножественный фильтр,
    // а пересечение остальных жанров проверяем локально на каждой странице.
    let fallback: KinopoiskGenreId[] = [];
    for (const gid of filters.genreIds) {
      const expanded = [...new Set(targetTypes.flatMap((type) =>
        expandSingleGenreForMediaType(gid, filters.mediaType, type)))];
      const matched = dictionaryGenresForUiIds(expanded, dictionary);
      if (matched.length === 1) {
        return { genres: [matched[0]], clientFiltered: true };
      }
      if (matched.length > 0 && fallback.length === 0) {
        fallback = matched;
      }
    }
    return {
      genres: fallback.length > 0 ? fallback.slice(0, MAX_CATALOG_STREAMS) : [undefined],
      clientFiltered: true,
    };
  }

  if (filters.moods.length > 0) {
    const moodUiIds = [...new Set(targetTypes.flatMap((type) =>
      getMoodGenresForMediaType(filters.moods, type).genreIds))];
    const matched = dictionaryGenresForUiIds(moodUiIds, dictionary);
    if (matched.length === 0) return { genres: [undefined], clientFiltered: true };
    return {
      genres: matched.slice(0, MAX_CATALOG_STREAMS),
      clientFiltered: true,
    };
  }

  return { genres: [undefined], clientFiltered: false };
}

function buildCatalogRequests(
  filters: CatalogFilters,
  page: number,
  dictionary: Dictionary,
): {
  requests: Array<KinopoiskRequest<'films'>>;
  clientFiltered: boolean;
} {
  const country = filters.country || (filters.mediaType === 'anime' ? 'JP' : '');
  const label = CATALOG_COUNTRIES.find(({ code }) => code === country)?.label;
  const countryId = label
    ? dictionary.countries?.find(({ name }) => normalizeCountry(name) === normalizeCountry(label))?.id
    : undefined;
  const keyword = filters.query.trim() || undefined;
  const order = filters.sortBy === 'release_date.desc'
    ? 'YEAR'
    : filters.sortBy === 'vote_average.desc'
      ? 'RATING'
      : 'NUM_VOTE';
  const clampedRating = filters.minRating > 0 ? Math.min(10, filters.minRating) : undefined;
  const parsedYear = filters.year && /^\d{4}$/.test(filters.year) ? Number(filters.year) : undefined;

  const { genres, clientFiltered } = resolveServerGenres(filters, dictionary);

  let streamPlans: Array<{ type: KinopoiskFilmFilter; genre?: KinopoiskGenreId }>;
  if (filters.mediaType === 'movie') {
    streamPlans = genres.slice(0, MAX_CATALOG_STREAMS).map((genre) => ({ type: 'FILM', genre }));
  } else if (filters.mediaType === 'tv') {
    if (genres.length > 1) {
      streamPlans = genres.slice(0, MAX_CATALOG_STREAMS).map((genre) => ({ type: 'TV_SERIES', genre }));
    } else {
      streamPlans = [
        { type: 'TV_SERIES', genre: genres[0] },
        { type: 'MINI_SERIES', genre: genres[0] },
      ];
    }
  } else {
    streamPlans = genres.slice(0, MAX_CATALOG_STREAMS).map((genre) => ({ type: 'ALL', genre }));
  }

  const requests: Array<KinopoiskRequest<'films'>> = streamPlans.map(({ type, genre }) => ({
    operation: 'films',
    query: {
      type,
      keyword,
      order,
      page,
      countries: countryId,
      genres: genre,
      ratingFrom: clampedRating,
      yearFrom: parsedYear,
      yearTo: parsedYear,
    },
  }));

  return {
    requests,
    clientFiltered: clientFiltered || (Boolean(country) && countryId === undefined),
  };
}

export async function getKinopoiskCatalog(filters: CatalogFilters, page: number, signal?: AbortSignal): Promise<CatalogPageResult> {
  if (filters.personId && filters.personProvider === 'kinopoisk') {
    return getKinopoiskFilmography(filters, page, signal);
  }
  const needsDictionary = Boolean(
    filters.country ||
    filters.mediaType === 'anime' ||
    filters.genreIds.length > 0 ||
    filters.moods.length > 0,
  );
  const dictionary = needsDictionary
    ? await cachedRequest({ operation: 'filters' }, signal)
    : { genres: null, countries: null };

  const keyword = filters.query.trim();
  const peopleRequest = page === 1 && keyword
    ? cachedRequest({ operation: 'persons', query: { name: keyword } }, signal).then(peopleFrom, () => [])
    : Promise.resolve(undefined);

  const { requests, clientFiltered } = buildCatalogRequests(filters, page, dictionary);
  const settled = await Promise.allSettled(requests.map((req) => cachedRequest(req, signal)));
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const fulfilled = settled.flatMap((res) => res.status === 'fulfilled' ? [res.value] : []);
  if (fulfilled.length === 0) {
    const failure = settled.find((res) => res.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    throw new Error('Не удалось загрузить каталог Кинопоиска.');
  }

  const perStreamCards = fulfilled.map((res) => cards(res.items));
  let merged = perStreamCards.length > 1
    ? interleaveMediaStreams(perStreamCards[0], perStreamCards[1])
    : perStreamCards[0];

  if (perStreamCards.length > 1 && filters.sortBy !== 'popularity.desc') {
    merged = [...merged].sort(buildCatalogSortComparator(filters.sortBy));
  }

  const items = merged.filter((item) => matches(item, filters));
  const rawMaxPages = Math.max(...fulfilled.map((res) => res.totalPages ?? 0));
  const totalPages = Math.min(20, Math.max(1, rawMaxPages));
  const notice = clientFiltered
    ? 'Кинопоиск ограничивает выборку 400 тайтлами на поток; сложные фильтры и настроения дополнительно уточняются на каждой странице.'
    : 'Кинопоиск показывает до 400 результатов на запрос.';

  return {
    items,
    page,
    totalPages,
    totalResults: items.length,
    people: await peopleRequest,
    notice,
  };
}

async function runBounded<T, R>(
  inputs: T[],
  limit: number,
  worker: (input: T) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(inputs.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, inputs.length) }, async () => {
    while (cursor < inputs.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = { status: 'fulfilled', value: await worker(inputs[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

async function enrich(ids: number[], signal?: AbortSignal, strict = false) {
  const results = await runBounded(ids, FILMOGRAPHY_CONCURRENCY, async (id) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const titleId = toKinopoiskTitleId(id);
    if (titleId === null) return null;
    return cachedRequest({ operation: 'film', id: titleId }, signal);
  });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const available = results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []);
  if (strict && !available.length && ids.length > 0) {
    const failure = results.find((result) => result.status === 'rejected' && result.reason?.code !== 'not_found');
    if (failure?.status === 'rejected') throw failure.reason;
  }
  return available;
}

interface DeduplicatedPersonCredit {
  id: number;
  nameRu: string | null;
  nameEn: string | null;
  year: number | null;
  rating: number | null;
  general: boolean;
  descriptions: string[];
  professions: string[];
  bestPriority: number;
  orderIndex: number;
}

function professionPriority(key: string | null): number {
  return key ? (PROFESSION_PRIORITY[key] ?? 25) : 15;
}

export function deduplicateKinopoiskPersonCredits(credits: PersonCredit[]): DeduplicatedPersonCredit[] {
  const byFilmId = new Map<number, DeduplicatedPersonCredit>();
  credits.forEach((credit, orderIndex) => {
    const existing = byFilmId.get(credit.id);
    const prof = credit.professionKey ?? 'UNKNOWN';
    const prio = professionPriority(credit.professionKey);
    if (!existing) {
      byFilmId.set(credit.id, {
        id: credit.id,
        nameRu: credit.nameRu,
        nameEn: credit.nameEn,
        year: credit.year,
        rating: credit.rating,
        general: Boolean(credit.general),
        descriptions: credit.description ? [credit.description] : [],
        professions: credit.professionKey ? [credit.professionKey] : [],
        bestPriority: prio,
        orderIndex,
      });
      return;
    }
    if (!existing.nameRu && credit.nameRu) existing.nameRu = credit.nameRu;
    if (!existing.nameEn && credit.nameEn) existing.nameEn = credit.nameEn;
    if (existing.year === null && credit.year !== null) existing.year = credit.year;
    if (credit.rating !== null && (existing.rating === null || credit.rating > existing.rating)) {
      existing.rating = credit.rating;
    }
    if (credit.general) existing.general = true;
    if (credit.description && !existing.descriptions.includes(credit.description)) {
      existing.descriptions.push(credit.description);
    }
    if (credit.professionKey && !existing.professions.includes(prof)) {
      existing.professions.push(prof);
    }
    if (prio < existing.bestPriority) {
      existing.bestPriority = prio;
    }
  });

  const all = Array.from(byFilmId.values());
  const creative = all.filter((entry) =>
    entry.professions.length === 0 ||
    entry.professions.some((prof) => !NON_CREATIVE_PROFESSIONS.has(prof)),
  );
  return creative.length > 0 ? creative : all;
}

async function getKinopoiskFilmography(filters: CatalogFilters, page: number, signal?: AbortSignal): Promise<CatalogPageResult> {
  const id = toKinopoiskPersonId(filters.personId);
  if (id === null) throw new Error('Некорректный идентификатор персоны.');
  const person = await cachedRequest({ operation: 'person', id }, signal);
  const query = normalizeName(filters.query);
  const targetYear = filters.year && /^\d{4}$/.test(filters.year) ? Number(filters.year) : null;

  const deduplicated = deduplicateKinopoiskPersonCredits(person.films ?? []).filter((credit) => {
    if (targetYear !== null && credit.year !== null && credit.year !== targetYear) return false;
    if (filters.minRating > 0 && credit.rating !== null && credit.rating < filters.minRating) return false;
    if (!query) return true;
    const professionText = credit.professions.map((key) => PROFESSION_LABELS[key] ?? '').join(' ');
    return [credit.nameRu, credit.nameEn, ...credit.descriptions, professionText].some((text) =>
      normalizeName(text ?? '').includes(query),
    );
  });

  const ordered = [...deduplicated].sort((a, b) => {
    if (filters.sortBy === 'vote_average.desc') {
      const ra = a.rating ?? -1;
      const rb = b.rating ?? -1;
      if (rb !== ra) return rb - ra;
    } else if (filters.sortBy === 'release_date.desc') {
      const ya = a.year ?? -1;
      const yb = b.year ?? -1;
      if (yb !== ya) return yb - ya;
    } else if (a.general !== b.general) {
      return a.general ? -1 : 1;
    }
    return a.orderIndex - b.orderIndex;
  });

  const totalPages = Math.max(1, Math.ceil(ordered.length / FILMOGRAPHY_PAGE_SIZE));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const pageIds = ordered
    .slice((safePage - 1) * FILMOGRAPHY_PAGE_SIZE, safePage * FILMOGRAPHY_PAGE_SIZE)
    .map((credit) => credit.id);

  const enriched = await enrich(pageIds, signal, true);
  const items = enriched
    .flatMap((detail) => {
      const card = toKinopoiskCard(detail, detail);
      return card ? [card] : [];
    })
    .filter((item) => matches(item, filters))
    .sort(buildCatalogSortComparator(filters.sortBy));

  return {
    items,
    page: safePage,
    totalPages,
    totalResults: ordered.length,
    notice: 'Сортировка по числу голосов и уточняющие фильтры применяются к загруженной странице фильмографии.',
  };
}

function peopleFrom(result: KinopoiskData<'persons'>): QuickSearchPerson[] {
  return (result.items ?? []).slice(0, 6).map((person) => ({
    id: person.id, name: person.nameRu ?? person.nameEn ?? 'Персона',
    provider: 'kinopoisk', department: 'Персона', profilePath: artwork(person.posterUrl),
  }));
}

export async function quickSearchKinopoisk(query: string, signal?: AbortSignal): Promise<QuickSearchResults> {
  const keyword = query.trim();
  if (!keyword) return { titles: [], people: [] };
  const [titles, people] = await Promise.allSettled([
    cachedRequest({ operation: 'films', query: { keyword } }, signal),
    cachedRequest({ operation: 'persons', query: { name: keyword } }, signal),
  ]);
  if (titles.status === 'rejected' && people.status === 'rejected') throw titles.reason;
  return {
    titles: titles.status === 'fulfilled' ? cards(titles.value.items) : [],
    people: people.status === 'fulfilled' ? peopleFrom(people.value) : [],
  };
}

export function kinopoiskTrailer(url: string, name: string): VideoItem | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname;
  const segments = parsed.pathname.split('/').filter(Boolean);
  const key = host === 'youtu.be' ? segments[0]
    : ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(host)
      ? parsed.searchParams.get('v') ?? (['embed', 'shorts'].includes(segments[0]) ? segments[1] : null)
      : null;
  return key && isValidYouTubeVideoKey(key) ? { id: key, key, name, site: 'YouTube', type: 'Trailer', official: false } : null;
}

export async function getKinopoiskDetails(rawId: number, signal?: AbortSignal): Promise<TitleDetailsData> {
  const id = toKinopoiskTitleId(rawId);
  if (id === null) throw new Error('Некорректный идентификатор тайтла.');
  const film = await cachedRequest({ operation: 'film', id }, signal);
  let item = toKinopoiskCard(film, film);
  if (!item) throw new Error('Кинопоиск не указал поддерживаемый тип произведения.');

  const needsBackdropFallback = !item.backdropPath;
  const [staff, videos, similars, seasons, images] = await Promise.allSettled([
    cachedRequest({ operation: 'staff', query: { filmId: id } }, signal),
    cachedRequest({ operation: 'videos', id }, signal),
    cachedRequest({ operation: 'similars', id }, signal),
    item.mediaType === 'tv' ? cachedRequest({ operation: 'seasons', id }, signal) : Promise.resolve(null),
    needsBackdropFallback ? cachedRequest({ operation: 'images', id, query: { type: 'STILL', page: 1 } }, signal) : Promise.resolve(null),
  ]);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  if (needsBackdropFallback && images.status === 'fulfilled' && images.value?.items?.length) {
    const still = images.value.items
      .map((entry) => artwork(entry.imageUrl) ?? artwork(entry.previewUrl))
      .find((url): url is string => url !== null);
    if (still) {
      item = { ...item, backdropPath: still };
    }
  }

  const credits = staff.status === 'fulfilled' ? staff.value : [];
  const crew = (role: string) => credits.filter((person) => person.professionKey === role).slice(0, 4).map((person) => ({
    id: person.id, name: person.nameRu ?? person.nameEn ?? 'Персона',
    job: person.professionText ?? '', department: person.professionText ?? '',
  }));
  if (item.mediaType === 'tv' && seasons.status === 'fulfilled' && seasons.value?.items) {
    const groups = seasons.value.items;
    item = {
      ...item, numberOfSeasons: seasons.value.total ?? groups.length,
      numberOfEpisodes: groups.every((season) => season.episodes !== null)
        ? groups.reduce((sum, season) => sum + (season.episodes?.length ?? 0), 0) : null,
    };
  }

  const seenSimilar = new Set<number>([id]);
  const similarItems = similars.status === 'fulfilled'
    ? (similars.value.items ?? []).flatMap((entry) => {
      if (seenSimilar.has(entry.id)) return [];
      seenSimilar.add(entry.id);
      return [toSimilarCard(entry, item.mediaType)];
    }).slice(0, 12)
    : [];

  return {
    item,
    countries: film.countries ?? [],
    cast: credits.filter((person) => person.professionKey === 'ACTOR').slice(0, 14).map((person) => ({
      id: person.id, name: person.nameRu ?? person.nameEn ?? 'Персона',
      character: person.description ?? '', profilePath: artwork(person.posterUrl),
    })),
    directors: crew('DIRECTOR'),
    writers: crew('WRITER'),
    videos: videos.status === 'fulfilled' ? (videos.value.items ?? []).flatMap((video) => {
      const trailer = video.site === 'YOUTUBE' && kinopoiskTrailer(video.url, video.name ?? 'Трейлер');
      return trailer ? [trailer] : [];
    }) : [],
    similar: similarItems,
  };
}

export async function kinopoiskGenreOptions(scope: CatalogFilters['mediaType'], options: Genre[]): Promise<Genre[]> {
  const dictionary = await cachedRequest({ operation: 'filters' });
  if (!dictionary.genres) return options;
  const known = new Set(dictionary.genres.flatMap(({ name }) => uiGenres(name)));
  return options.filter(({ id }) =>
    expandSingleGenreForMediaType(id, scope, 'movie').some((genre) => known.has(genre)) ||
    expandSingleGenreForMediaType(id, scope, 'tv').some((genre) => known.has(genre)));
}

export async function getKinopoiskRecommendations(
  profile: {
    topMovieGenres: number[];
    topTvGenres: number[];
    excludeKeys: Set<string>;
  },
  signal?: AbortSignal,
): Promise<MediaItem[]> {
  const preferred = [
    { mediaType: 'movie' as const, id: profile.topMovieGenres[0] },
    { mediaType: 'tv' as const, id: profile.topTvGenres[0] },
  ].filter(({ id }) => id !== undefined);
  const streams = await Promise.allSettled(preferred.map(({ mediaType, id }) => getKinopoiskCatalog({
    mediaType, query: '', moods: [], genreIds: [id], country: '', year: '',
    minRating: 0, sortBy: 'vote_average.desc', hideWatched: true,
  }, 1, signal)));
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const seen = new Set(profile.excludeKeys);
  const unique = (items: MediaItem[]) => items.filter((item) => {
    const key = getMediaItemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const selected = unique(streams.flatMap((stream) => stream.status === 'fulfilled' ? stream.value.items : []));
  if (selected.length) return selected.slice(0, 20);
  const fallback = await cachedRequest({ operation: 'collections', query: { type: 'TOP_POPULAR_ALL' } }, signal);
  return unique(cards(fallback.items)).slice(0, 20);
}

// Re-export helper for tests validating anime mood mappings alongside Kinopoisk catalog.
export { getAnimeMoodGenresForMediaType };

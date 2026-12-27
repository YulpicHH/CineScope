import { MOVIE_GENRES, TV_GENRES } from '../data/demoTitles';
import type { CatalogFilters, CatalogMediaScope } from '../types';
import { getAnimeGenreList, getUnifiedGenreList } from '../utils/catalogHelpers';
import { filterDemoCatalog } from '../utils/demoFilter';
import { getDemoHomeSections, quickSearchDemo } from './demoCatalog';
import { kinopoiskApi } from './kinopoiskApi/client';
import {
  getKinopoiskCatalog, getKinopoiskHome, kinopoiskGenreOptions, quickSearchKinopoisk,
  type CatalogPageResult,
} from './kinopoiskCatalog';

export type { HomeSectionsData } from './demoCatalog';

export function usesKinopoisk(demo: boolean): boolean {
  return !demo;
}

export async function getHomeSections(demo: boolean, signal?: AbortSignal) {
  return demo ? getDemoHomeSections() : getKinopoiskHome(signal);
}

export function getGenresList(scope: CatalogMediaScope, demo: boolean) {
  const genres = scope === 'movie' ? MOVIE_GENRES : scope === 'tv' ? TV_GENRES
    : scope === 'anime' ? getAnimeGenreList() : getUnifiedGenreList();
  return demo ? Promise.resolve(genres) : kinopoiskGenreOptions(scope, genres).catch(() => genres);
}

export async function fetchCatalogPage(filters: CatalogFilters, page: number, demo: boolean, signal?: AbortSignal): Promise<CatalogPageResult> {
  if (demo && filters.personProvider !== 'kinopoisk') {
    const items = filterDemoCatalog(filters);
    return { items, page: 1, totalPages: 1, totalResults: items.length };
  }
  if ((filters.personId || filters.personName?.trim()) && !filters.personProvider) {
    const name = filters.personName?.trim();
    if (name) {
      const result = await kinopoiskApi.request({ operation: 'persons', query: { name } }, { signal });
      const normalized = name.toLowerCase();
      const matches = (result.items ?? []).filter((person) =>
        [person.nameRu, person.nameEn].some((candidate) => candidate?.toLowerCase() === normalized));
      // An incomplete search or several namesakes cannot identify the old person reliably.
      if (matches.length === 1 && result.total === result.items?.length) {
        return getKinopoiskCatalog({ ...filters, personId: matches[0].id, personProvider: 'kinopoisk' }, page, signal);
      }
    }
    return { items: [], page: 1, totalPages: 1, totalResults: 0,
      notice: 'Старую ссылку на персону не удалось однозначно сопоставить. Откройте фильмографию через поиск по имени.' };
  }
  return getKinopoiskCatalog(filters, page, signal);
}

export async function fetchRandomCatalogCandidates(filters: CatalogFilters, totalPages: number, demo: boolean, signal?: AbortSignal) {
  const page = 1 + Math.floor(Math.random() * Math.max(1, Math.min(totalPages, 15)));
  return (await fetchCatalogPage(filters, page, demo, signal)).items;
}

export async function quickSearchCatalog(query: string, demo: boolean, signal?: AbortSignal) {
  return demo ? quickSearchDemo(query) : quickSearchKinopoisk(query, signal);
}

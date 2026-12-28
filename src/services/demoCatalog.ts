import { DEMO_TITLES } from '../data/demoTitles';
import type { MediaItem, MediaType, TitleDetailsData } from '../types';
import type { QuickSearchPerson, QuickSearchResults } from '../utils/quickSearch';

export interface HomeSectionsData {
  hero: MediaItem;
  trending: MediaItem[];
  topRated: MediaItem[];
  nowPlaying: MediaItem[];
  popularSeries: MediaItem[];
}

export interface PaginatedCatalogResult {
  items: MediaItem[];
  page: number;
  totalPages: number;
  totalResults: number;
}


export interface RecommendationPreferences {
  topMovieGenres: number[];
  topTvGenres: number[];
  excludeKeys: Set<string>;
}

export function getDemoHomeSections(): HomeSectionsData {
  const movies = DEMO_TITLES.filter((d) => d.item.mediaType === 'movie').map((d) => d.item);
  const series = DEMO_TITLES.filter((d) => d.item.mediaType === 'tv').map((d) => d.item);
  return {
    hero: movies[1] ?? movies[0],
    trending: [...movies].sort((a, b) => b.popularity - a.popularity),
    topRated: [...movies].sort((a, b) => b.voteAverage - a.voteAverage),
    nowPlaying: [...movies].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate)),
    popularSeries: [...series].sort((a, b) => b.popularity - a.popularity),
  };
}

export function quickSearchDemo(query: string): QuickSearchResults {
  const trimmed = query.trim();
  if (!trimmed) return { titles: [], people: [] };
  const lower = trimmed.toLowerCase();
  const matchedTitles: MediaItem[] = [];
  const matchedPeopleMap = new Map<string, QuickSearchPerson>();

  for (const entry of DEMO_TITLES) {
    const inTitle =
      entry.item.title.toLowerCase().includes(lower) ||
      entry.item.originalTitle.toLowerCase().includes(lower);
    const matchingCast = entry.cast.filter((c) =>
      c.name.toLowerCase().includes(lower),
    );
    if (inTitle || matchingCast.length > 0) {
      matchedTitles.push(entry.item);
    }
    for (const castMember of matchingCast) {
      const key = castMember.name.toLowerCase();
      if (!matchedPeopleMap.has(key)) {
        matchedPeopleMap.set(key, {
          id: -(matchedPeopleMap.size + 1),
          name: castMember.name,
          department: 'Актёр',
          profilePath: null,
          knownForTitle: entry.item.title,
        });
      }
    }
  }

  return {
    titles: matchedTitles.slice(0, 10),
    people: Array.from(matchedPeopleMap.values()).slice(0, 4),
  };
}

export function getDemoTitleDetails(mediaType: MediaType, id: number): TitleDetailsData | null {
  const found = DEMO_TITLES.find((entry) => entry.item.id === id && entry.item.mediaType === mediaType);
  if (!found) return null;

  const similar = DEMO_TITLES.filter(
    (d) =>
      d.item.id !== found.item.id &&
      d.item.genreIds.some((gid) => found.item.genreIds.includes(gid)),
  )
    .slice(0, 6)
    .map((d) => d.item);

  return {
    item: found.item,
    cast: found.cast.map((c, idx) => ({
      id: 1000 + idx,
      name: c.name,
      character: c.character,
      profilePath: null,
    })),
    directors: found.directors.map((name, idx) => ({
      id: 2000 + idx,
      name,
      job: 'Режиссёр',
      department: 'Directing',
    })),
    writers: found.writers.map((name, idx) => ({
      id: 3000 + idx,
      name,
      job: 'Сценарист',
      department: 'Writing',
    })),
    videos: [],
    similar,
    countries: found.countries,
  };
}

export function getDemoRecommendations(params: RecommendationPreferences): MediaItem[] {
  const preferred = new Set([...params.topMovieGenres, ...params.topTvGenres]);
  const pool = DEMO_TITLES.map((d) => d.item).filter(
    (item) => !params.excludeKeys.has(`${item.mediaType}:${item.id}`),
  );
  if (preferred.size === 0) {
    return pool.sort((a, b) => b.voteAverage - a.voteAverage).slice(0, 8);
  }
  return pool
    .sort((a, b) => {
      const aScore = a.genreIds.filter((g) => preferred.has(g)).length;
      const bScore = b.genreIds.filter((g) => preferred.has(g)).length;
      if (bScore !== aScore) return bScore - aScore;
      return b.voteAverage - a.voteAverage;
    })
    .slice(0, 8);
}

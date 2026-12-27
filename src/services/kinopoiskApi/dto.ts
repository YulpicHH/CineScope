// Response DTOs from Kinopoisk Unofficial OpenAPI 2.0.1.
// Parsing code treats wire data as unknown, including documented required fields.

export interface FiltersResponseDto {
  genres: Array<FiltersResponseGenresDto>;
  countries: Array<FiltersResponseCountriesDto>;
}

export interface FilmSearchByFiltersResponseDto {
  total: number;
  totalPages: number;
  items: Array<FilmSearchByFiltersResponseItemsDto>;
}

export interface FilmSearchResponseDto {
  keyword?: string | null;
  pagesCount: number;
  searchFilmsCountResult?: number | null;
  films: Array<FilmSearchResponseFilmsDto>;
}

export interface FilmCollectionResponseDto {
  total: number;
  totalPages: number;
  items: Array<FilmCollectionResponseItemsDto>;
}

export interface PremiereResponseDto {
  total: number;
  items: Array<PremiereResponseItemDto>;
}

export interface FilmDto {
  kinopoiskId: number;
  kinopoiskHDId: string | null;
  imdbId: string | null;
  nameRu: string | null;
  nameEn: string | null;
  nameOriginal: string | null;
  posterUrl: string;
  posterUrlPreview: string;
  coverUrl: string | null;
  logoUrl: string | null;
  reviewsCount: number;
  ratingGoodReview: number | null;
  ratingGoodReviewVoteCount: number | null;
  ratingKinopoisk: number | null;
  ratingKinopoiskVoteCount: number | null;
  ratingImdb: number | null;
  ratingImdbVoteCount: number | null;
  ratingFilmCritics: number | null;
  ratingFilmCriticsVoteCount: number | null;
  ratingAwait: number | null;
  ratingAwaitCount: number | null;
  ratingRfCritics: number | null;
  ratingRfCriticsVoteCount: number | null;
  webUrl: string;
  year: number | null;
  filmLength: number | null;
  slogan: string | null;
  description: string | null;
  shortDescription: string | null;
  editorAnnotation: string | null;
  isTicketsAvailable: boolean;
  productionStatus: 'FILMING' | 'PRE_PRODUCTION' | 'COMPLETED' | 'ANNOUNCED' | 'UNKNOWN' | 'POST_PRODUCTION' | null;
  type: 'FILM' | 'VIDEO' | 'TV_SERIES' | 'MINI_SERIES' | 'TV_SHOW' | 'UNKNOWN';
  ratingMpaa: string | null;
  ratingAgeLimits: string | null;
  hasImax: boolean | null;
  has3D: boolean | null;
  lastSync: string;
  countries: Array<CountryDto>;
  genres: Array<GenreDto>;
  startYear: number | null;
  endYear: number | null;
  serial?: boolean | null;
  shortFilm?: boolean | null;
  completed?: boolean | null;
}

export interface StaffResponseDto {
  staffId: number;
  nameRu: string | null;
  nameEn: string | null;
  description: string | null;
  posterUrl: string | null;
  professionText: string;
  professionKey: 'WRITER' | 'OPERATOR' | 'EDITOR' | 'COMPOSER' | 'PRODUCER_USSR' | 'HIMSELF' | 'HERSELF' | 'HRONO_TITR_MALE' | 'HRONO_TITR_FEMALE' | 'VOICE_MALE' | 'VOICE_FEMALE' | 'TRANSLATOR' | 'DIRECTOR' | 'DESIGN' | 'PRODUCER' | 'ACTOR' | 'VOICE_DIRECTOR' | 'UNKNOWN';
}

export interface PersonResponseDto {
  personId: number;
  webUrl: string | null;
  nameRu: string | null;
  nameEn: string | null;
  sex: 'MALE' | 'FEMALE' | 'UNKNOWN' | null;
  posterUrl: string;
  growth: number | null;
  birthday: string | null;
  death: string | null;
  age: number | null;
  birthplace: string | null;
  deathplace: string | null;
  hasAwards: number | null;
  profession: string | null;
  facts: Array<string>;
  spouses: Array<PersonResponseSpousesDto>;
  films: Array<PersonResponseFilmsDto>;
}

export interface PersonByNameResponseDto {
  total: number;
  items: Array<PersonByNameResponseItemsDto>;
}

export interface SimilarFilmResponseDto {
  total: number;
  items: Array<SimilarFilmResponseItemsDto>;
}

export interface SeasonResponseDto {
  total: number;
  items: Array<SeasonDto>;
}

export interface ImageResponseDto {
  total: number;
  totalPages: number;
  items: Array<ImageResponseItemsDto>;
}

export interface VideoResponseDto {
  total: number;
  items: Array<VideoResponseItemsDto>;
}

export interface ExternalSourceResponseDto {
  total: number;
  items: Array<ExternalSourceResponseItemsDto>;
}

export interface FiltersResponseGenresDto {
  id?: number;
  genre?: string;
}

export interface FiltersResponseCountriesDto {
  id?: number;
  country?: string;
}

export interface FilmSearchByFiltersResponseItemsDto {
  kinopoiskId?: number;
  imdbId?: string | null;
  nameRu?: string | null;
  nameEn?: string | null;
  nameOriginal?: string | null;
  countries?: Array<CountryDto>;
  genres?: Array<GenreDto>;
  ratingKinopoisk?: number | null;
  ratingImdb?: number | null;
  year?: number | null;
  type?: 'FILM' | 'TV_SHOW' | 'VIDEO' | 'MINI_SERIES' | 'TV_SERIES' | 'UNKNOWN';
  posterUrl?: string;
  posterUrlPreview?: string;
}

export interface FilmSearchResponseFilmsDto {
  filmId?: number;
  nameRu?: string;
  nameEn?: string;
  type?: 'FILM' | 'TV_SHOW' | 'VIDEO' | 'MINI_SERIES' | 'TV_SERIES' | 'UNKNOWN';
  year?: string;
  description?: string;
  filmLength?: string;
  countries?: Array<CountryDto>;
  genres?: Array<GenreDto>;
  rating?: string;
  ratingVoteCount?: number;
  posterUrl?: string;
  posterUrlPreview?: string;
}

export interface FilmCollectionResponseItemsDto {
  kinopoiskId?: number;
  nameRu?: string | null;
  nameEn?: string | null;
  nameOriginal?: string | null;
  countries?: Array<CountryDto>;
  genres?: Array<GenreDto>;
  ratingKinopoisk?: number | null;
  ratingImdb?: number | null;
  year?: number | null;
  type?: 'FILM' | 'TV_SHOW' | 'VIDEO' | 'MINI_SERIES' | 'TV_SERIES' | 'UNKNOWN';
  posterUrl?: string;
  posterUrlPreview?: string;
  imdbId?: string | null;
  coverUrl?: string | null;
  logoUrl?: string | null;
  description?: string | null;
  ratingAgeLimits?: string | null;
}

export interface PremiereResponseItemDto {
  kinopoiskId: number;
  nameRu: string;
  nameEn: string;
  year: number;
  posterUrl: string;
  posterUrlPreview: string;
  countries: Array<CountryDto>;
  genres: Array<GenreDto>;
  duration: number | null;
  premiereRu: string;
}

export interface CountryDto {
  country: string;
}

export interface GenreDto {
  genre: string;
}

export interface PersonResponseSpousesDto {
  personId?: number;
  name?: string | null;
  divorced?: boolean;
  divorcedReason?: string | null;
  sex?: 'MALE' | 'FEMALE' | 'UNKNOWN';
  children?: number | null;
  webUrl?: string | null;
  relation?: string | null;
}

export interface PersonResponseFilmsDto {
  filmId?: number;
  nameRu?: string | null;
  nameEn?: string | null;
  rating?: string | null;
  year?: string | null;
  general?: boolean;
  description?: string | null;
  professionKey?: 'WRITER' | 'OPERATOR' | 'EDITOR' | 'COMPOSER' | 'PRODUCER_USSR' | 'HIMSELF' | 'HERSELF' | 'HRONO_TITR_MALE' | 'HRONO_TITR_FEMALE' | 'VOICE_MALE' | 'VOICE_FEMALE' | 'TRANSLATOR' | 'DIRECTOR' | 'DESIGN' | 'PRODUCER' | 'ACTOR' | 'VOICE_DIRECTOR' | 'UNKNOWN';
}

export interface PersonByNameResponseItemsDto {
  kinopoiskId?: number;
  webUrl?: string;
  nameRu?: string | null;
  nameEn?: string | null;
  sex?: 'MALE' | 'FEMALE' | 'UNKNOWN' | null;
  posterUrl?: string | null;
}

export interface SimilarFilmResponseItemsDto {
  filmId?: number;
  nameRu?: string | null;
  nameEn?: string | null;
  nameOriginal?: string | null;
  posterUrl?: string;
  posterUrlPreview?: string;
  relationType?: 'SIMILAR';
}

export interface SeasonDto {
  number: number;
  episodes: Array<EpisodeDto>;
}

export interface ImageResponseItemsDto {
  imageUrl?: string;
  previewUrl?: string;
}

export interface VideoResponseItemsDto {
  url?: string;
  name?: string;
  site?: 'YOUTUBE' | 'KINOPOISK_WIDGET' | 'YANDEX_DISK' | 'UNKNOWN';
}

export interface ExternalSourceResponseItemsDto {
  url?: string;
  platform?: string;
  logoUrl?: string;
}

export interface EpisodeDto {
  seasonNumber: number;
  episodeNumber: number;
  nameRu: string | null;
  nameEn: string | null;
  synopsis: string | null;
  releaseDate: string | null;
}

export interface KinopoiskResponseDtoByOperation {
  filters: FiltersResponseDto;
  films: FilmSearchByFiltersResponseDto;
  keywordSearch: FilmSearchResponseDto;
  collections: FilmCollectionResponseDto;
  premieres: PremiereResponseDto;
  film: FilmDto;
  staff: Array<StaffResponseDto>;
  person: PersonResponseDto;
  persons: PersonByNameResponseDto;
  similars: SimilarFilmResponseDto;
  seasons: SeasonResponseDto;
  images: ImageResponseDto;
  videos: VideoResponseDto;
  externalSources: ExternalSourceResponseDto;
}

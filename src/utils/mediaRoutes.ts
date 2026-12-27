import type { MediaItem } from '../types';

export function titleHref(item: Pick<MediaItem, 'provider' | 'id' | 'mediaType'>): string {
  return `/title/${item.provider === 'kinopoisk' ? 'kinopoisk' : item.mediaType}/${item.id}`;
}

export function personHref(person: { provider?: 'kinopoisk'; id: number; name: string }): string {
  const key = person.provider === 'kinopoisk' ? 'kpPerson' : 'person';
  return `/catalog?${person.id > 0 ? `${key}=${person.id}&` : ''}personName=${encodeURIComponent(person.name)}`;
}

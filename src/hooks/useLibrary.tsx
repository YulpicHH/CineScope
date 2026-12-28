import { getMediaItemKey } from '../utils/catalogHelpers';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { LibraryItem, LibraryStateV1, LibraryStatus, MediaItem, MediaType } from '../types';
import {
  applyTitleStatus,
  buildRecommendationProfile,
  createEmptyLibraryState,
  LIBRARY_STORAGE_KEY,
  removeWatchedHistoryEntry,
  removeWatchingEntry,
  setTitleRating,
  toggleFavoriteItem,
} from '../utils/libraryRules';
import { clearLibrary, LIBRARY_V2_KEY, LIBRARY_V3_KEY, readLibrary, updateLibrary, withLibraryLock } from '../utils/libraryStorage';

interface ToastMessage {
  id: number;
  text: string;
}

interface ToastContextValue {
  toast: ToastMessage | null;
  dismissToast: () => void;
}

interface LibraryContextValue {
  items: LibraryItem[];
  watchingItems: LibraryItem[];
  watchlistItems: LibraryItem[];
  watchedItems: LibraryItem[];
  favoriteItems: LibraryItem[];
  recommendationProfile: ReturnType<typeof buildRecommendationProfile>;
  getEntry: (id: number, mediaType: MediaType, provider?: MediaItem['provider']) => LibraryItem | undefined;
  setStatus: (media: MediaItem, nextStatus: LibraryStatus | null) => void;
  markWatching: (media: MediaItem) => void;
  removeFromWatching: (media: MediaItem) => void;
  toggleWatchlist: (media: MediaItem) => void;
  markWatched: (media: MediaItem) => void;
  toggleFavorite: (media: MediaItem) => void;
  rateTitle: (media: MediaItem, rating: number | null) => void;
  removeHistoryEntry: (id: number, mediaType: MediaType, provider?: MediaItem['provider']) => void;
  clearAllData: () => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);
const ToastContext = createContext<ToastContextValue | null>(null);

function findTitle(items: LibraryItem[], media: MediaItem) {
  return items.find((item) => getMediaItemKey(item) === getMediaItemKey(media));
}

function loadInitialLibrary(): LibraryStateV1 {
  try {
    return readLibrary(localStorage);
  } catch {
    return createEmptyLibraryState();
  }
}

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LibraryStateV1>(loadInitialLibrary);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const refresh = () => setState(loadInitialLibrary());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === LIBRARY_V3_KEY || event.key === LIBRARY_V2_KEY || event.key === LIBRARY_STORAGE_KEY) refresh();
    };
    window.addEventListener('storage', onStorage);
    void withLibraryLock(() => updateLibrary(localStorage, (items) => items))
      .then(() => { if (mounted.current) refresh(); }, () => undefined);
    return () => {
      mounted.current = false;
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const showToast = useCallback((text: string) => {
    setToast({ id: Date.now(), text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const dismissToast = useCallback(() => setToast(null), []);

  const entryMap = useMemo(() => {
    const map = new Map<string, LibraryItem>();
    for (const item of state.items) {
      map.set(getMediaItemKey(item), item);
    }
    return map;
  }, [state.items]);

  const getEntry = useCallback(
    (id: number, mediaType: MediaType, provider?: MediaItem['provider']) => entryMap.get(getMediaItemKey({ id, mediaType, provider })),
    [entryMap],
  );

  const changeItems = useCallback((
    change: (items: LibraryItem[]) => { items: LibraryItem[]; message?: string },
  ) => {
    void withLibraryLock(() => {
      let message: string | undefined;
      updateLibrary(localStorage, (items) => {
        const result = change(items);
        message = result.message;
        return result.items;
      });
      return message;
    }).then((message) => {
      if (!mounted.current) return;
      setState(loadInitialLibrary());
      if (message) showToast(message);
    }, () => {
      if (mounted.current) showToast('Не удалось сохранить изменения библиотеки.');
    });
  }, [showToast]);

  const setStatus = useCallback((media: MediaItem, nextStatus: LibraryStatus | null) => {
    const labels = { watching: 'В процессе', watchlist: 'Посмотреть позже', watched: 'Просмотрено' };
    changeItems((items) => ({
      items: applyTitleStatus(items, media, nextStatus),
      message: nextStatus ? `«${media.title}» добавлен в «${labels[nextStatus]}»` : `Статус для «${media.title}» снят`,
    }));
  }, [changeItems]);

  const markWatching = useCallback((media: MediaItem) => {
    changeItems((items) => ({
      items: applyTitleStatus(items, media, 'watching'),
      message: findTitle(items, media)?.status === 'watching' ? undefined : `«${media.title}» добавлен в «В процессе»`,
    }));
  }, [changeItems]);

  const removeFromWatching = useCallback((media: MediaItem) => {
    changeItems((items) => ({
      items: removeWatchingEntry(items, media.id, media.mediaType, undefined, media.provider),
      message: `«${media.title}» убран из «В процессе»`,
    }));
  }, [changeItems]);

  const toggleWatchlist = useCallback((media: MediaItem) => {
    changeItems((items) => {
      const remove = findTitle(items, media)?.status === 'watchlist';
      return {
        items: applyTitleStatus(items, media, remove ? null : 'watchlist'),
        message: remove ? `Статус для «${media.title}» снят` : `«${media.title}» добавлен в «Посмотреть позже»`,
      };
    });
  }, [changeItems]);

  const markWatched = useCallback((media: MediaItem) => {
    changeItems((items) => {
      const remove = findTitle(items, media)?.status === 'watched';
      return {
        items: applyTitleStatus(items, media, remove ? null : 'watched'),
        message: remove ? `Статус для «${media.title}» снят` : `«${media.title}» отмечен как просмотренный`,
      };
    });
  }, [changeItems]);

  const toggleFavorite = useCallback((media: MediaItem) => {
    changeItems((items) => ({
      items: toggleFavoriteItem(items, media),
      message: findTitle(items, media)?.isFavorite
        ? `«${media.title}» убран из избранного`
        : `«${media.title}» добавлен в избранное`,
    }));
  }, [changeItems]);

  const rateTitle = useCallback((media: MediaItem, rating: number | null) => {
    changeItems((items) => ({
      items: setTitleRating(items, media, rating),
      message: rating === null ? undefined : `Оценка ${rating}/10 сохранена для «${media.title}»`,
    }));
  }, [changeItems]);

  const removeHistoryEntry = useCallback((id: number, mediaType: MediaType, provider?: MediaItem['provider']) => {
    changeItems((items) => ({
      items: removeWatchedHistoryEntry(items, id, mediaType, undefined, provider),
      message: 'Запись удалена из истории просмотров',
    }));
  }, [changeItems]);

  const clearAllData = useCallback(() => {
    void withLibraryLock(() => clearLibrary(localStorage)).then(() => {
      if (!mounted.current) return;
      setState(loadInitialLibrary());
      showToast('Локальная библиотека и история очищены');
    }, () => {
      if (!mounted.current) return;
      setState(loadInitialLibrary());
      showToast('Не удалось полностью очистить библиотеку.');
    });
  }, [showToast]);

  const watchingItems = useMemo(
    () => state.items.filter((i) => i.status === 'watching'),
    [state.items],
  );
  const watchlistItems = useMemo(
    () => state.items.filter((i) => i.status === 'watchlist'),
    [state.items],
  );
  const watchedItems = useMemo(
    () => state.items.filter((i) => i.status === 'watched'),
    [state.items],
  );
  const favoriteItems = useMemo(
    () => state.items.filter((i) => i.isFavorite),
    [state.items],
  );

  const recommendationProfile = useMemo(
    () => buildRecommendationProfile(state.items),
    [state.items],
  );

  const libraryValue = useMemo<LibraryContextValue>(
    () => ({
      items: state.items,
      watchingItems,
      watchlistItems,
      watchedItems,
      favoriteItems,
      recommendationProfile,
      getEntry,
      setStatus,
      markWatching,
      removeFromWatching,
      toggleWatchlist,
      markWatched,
      toggleFavorite,
      rateTitle,
      removeHistoryEntry,
      clearAllData,
    }),
    [
      state.items,
      watchingItems,
      watchlistItems,
      watchedItems,
      favoriteItems,
      recommendationProfile,
      getEntry,
      setStatus,
      markWatching,
      removeFromWatching,
      toggleWatchlist,
      markWatched,
      toggleFavorite,
      rateTitle,
      removeHistoryEntry,
      clearAllData,
    ],
  );

  const toastValue = useMemo<ToastContextValue>(
    () => ({ toast, dismissToast }),
    [toast, dismissToast],
  );

  return (
    <LibraryContext.Provider value={libraryValue}>
      <ToastContext.Provider value={toastValue}>{children}</ToastContext.Provider>
    </LibraryContext.Provider>
  );
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) {
    throw new Error('useLibrary должен использоваться внутри LibraryProvider');
  }
  return ctx;
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast должен использоваться внутри LibraryProvider');
  }
  return ctx;
}

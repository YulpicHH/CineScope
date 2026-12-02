import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { WifiOff } from 'lucide-react';
import { isOfflineSupported } from '../../services/offlineService';

export function OfflineNetworkBanner() {
  const supported = isOfflineSupported();
  const location = useLocation();
  const [isOffline, setIsOffline] = useState<boolean>(() => {
    if (!supported || typeof navigator === 'undefined') return false;
    return navigator.onLine === false;
  });

  useEffect(() => {
    if (!supported || typeof window === 'undefined') return;

    const handleOffline = () => setIsOffline(true);
    const handleOnline = () => setIsOffline(false);

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [supported]);

  if (!supported || !isOffline || location.pathname === '/downloads') {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="offline-network-banner"
      className="safe-px border-b border-amber-300/60 bg-amber-50/90 px-4 py-2 text-xs text-amber-950 dark:border-amber-400/20 dark:bg-amber-500/10 dark:text-amber-100"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 sm:px-2 lg:px-4">
        <span className="inline-flex items-center gap-2">
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <span>
            Нет подключения к интернету — скачанные фильмы и сериалы доступны без сети.
          </span>
        </span>
        <Link
          to="/downloads"
          className="rounded-md px-2 py-0.5 font-semibold underline underline-offset-2 hover:opacity-80"
        >
          Открыть «Офлайн»
        </Link>
      </div>
    </div>
  );
}

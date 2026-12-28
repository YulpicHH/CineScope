export type PosterVariant = 'thumb' | 'card' | 'detail';

export interface ResponsiveImageProps {
  src: string;
  srcSet?: string;
  sizes?: string;
}

const artworkHosts = new Set([
  'kinopoiskapiunofficial.tech', 'avatars.mds.yandex.net', 'st.kp.yandex.net',
]);

// A saved relative path may be a legacy CDN identifier. Only bundled assets and
// explicitly supported artwork origins may be turned into image requests.
export function artworkUrl(path: string | null): string | null {
  if (!path) return null;
  if (/^\/assets\/[\w\-/]+\.(?:avif|jpe?g|png|webp)$/i.test(path)) return path;
  try {
    const url = new URL(path);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !artworkHosts.has(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function buildPosterImageProps(
  path: string | null,
  variant: PosterVariant = 'card',
): ResponsiveImageProps | null {
  const src = artworkUrl(path);
  if (!src) return null;
  const sizes = variant === 'detail' ? '(max-width: 768px) 220px, 280px'
    : variant === 'thumb' ? '(max-width: 640px) 112px, 160px'
      : '(max-width: 640px) 46vw, (max-width: 1024px) 24vw, 260px';
  return { src, sizes };
}

export function buildBackdropImageProps(path: string | null): ResponsiveImageProps | null {
  const src = artworkUrl(path);
  return src ? { src } : null;
}

export const buildProfileImageProps = buildBackdropImageProps;

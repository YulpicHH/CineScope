import test from 'node:test';
import assert from 'node:assert/strict';
import { artworkUrl, buildBackdropImageProps, buildPosterImageProps, buildProfileImageProps } from './imageUrl';

test('saved TMDB image paths never become requests', () => {
  for (const path of [null, '/abc.jpg', '//image.tmdb.org/t/p/w500/abc.jpg',
    'https://image.tmdb.org/t/p/w500/abc.jpg', 'https://www.themoviedb.org/abc.jpg']) {
    assert.equal(artworkUrl(path), null);
    assert.equal(buildPosterImageProps(path), null);
    assert.equal(buildBackdropImageProps(path), null);
    assert.equal(buildProfileImageProps(path), null);
  }
});

test('documented Kinopoisk origins and bundled artwork are preserved without invented variants', () => {
  for (const path of ['https://kinopoiskapiunofficial.tech/images/posters/kp/301.jpg',
    'https://avatars.mds.yandex.net/image.jpg', 'https://st.kp.yandex.net/image.jpg', '/assets/poster.jpg']) {
    assert.equal(buildPosterImageProps(path)?.src, path);
    assert.equal(buildBackdropImageProps(path)?.src, path);
    assert.equal(buildProfileImageProps(path)?.src, path);
    assert.equal(buildPosterImageProps(path)?.srcSet, undefined);
  }
});

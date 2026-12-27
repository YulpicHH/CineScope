import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { mergeReceivedPairingKeys, normalizePairingPayload } from '../services/tvPairing';
import { isOfflineSupportedPlatform, matchesOfflineTitle } from './offlineHelpers';

test('does not match an offline file to an identically numbered title from the other provider', () => {
  const kp = { id: 301, provider: 'kinopoisk' as const, mediaType: 'movie' };
  const legacy = { id: 301, mediaType: 'movie' };
  assert.equal(matchesOfflineTitle({ tmdbId: 301, mediaType: 'movie' }, kp), false);
  assert.equal(matchesOfflineTitle({ kinopoiskId: 301, mediaType: 'movie' }, legacy), false);
  assert.equal(matchesOfflineTitle({ tmdbId: 301, mediaType: 'tv' }, legacy), false);
  assert.equal(matchesOfflineTitle({ tmdbId: 301, mediaType: 'movie' }, legacy), true);
  assert.equal(matchesOfflineTitle({ kinopoiskId: 301, mediaType: 'movie' }, kp), true);
});

test('Kinopoisk-only QR payload retains the device legacy key and legacy payloads still parse', () => {
  const legacyKey = randomUUID();
  const received = randomUUID();
  const result = normalizePairingPayload({ kinopoiskApiKey: received });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(mergeReceivedPairingKeys(result.payload, { tmdbApiKey: legacyKey, kinopoiskApiKey: '' }), {
      tmdbApiKey: legacyKey, kinopoiskApiKey: received,
    });
  }
  assert.equal(normalizePairingPayload({ tmdbApiKey: legacyKey, kinopoiskApiKey: received }).ok, true);
});

test('Android TV preparation is idempotent and mobile Tauri has QR and Kinopoisk but no desktop downloads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cinescope-tv-'));
  try {
    const main = join(dir, 'app', 'src', 'main');
    mkdirSync(main, { recursive: true });
    const manifest = join(main, 'AndroidManifest.xml');
    writeFileSync(manifest, '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity><intent-filter><category android:name="android.intent.category.LAUNCHER" /></intent-filter></activity></application></manifest>');
    const prepare = () => execFileSync(process.execPath, ['scripts/prepare-android-tv.mjs', '--android-dir', dir, '--icon', join(dir, 'absent.png')]);
    prepare();
    const first = readFileSync(manifest, 'utf8');
    prepare();
    assert.equal(readFileSync(manifest, 'utf8'), first);
    assert.match(first, /android.intent.category.LEANBACK_LAUNCHER/);
    assert.match(first, /android.permission.INTERNET/);
    const png = readFileSync(join(main, 'res', 'drawable', 'tv_banner.png'));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [320, 180]);
    const source = readFileSync('src-tauri/src/lib.rs', 'utf8');
    const mobileCommands = source.split('let builder = builder.invoke_handler(')[1]?.split(']);')[0];
    assert.match(mobileCommands ?? '', /kinopoisk_api_get/);
    assert.match(mobileCommands ?? '', /start_tv_pairing_server/);
    assert.doesNotMatch(mobileCommands ?? '', /start_offline_download/);
    assert.equal(isOfflineSupportedPlatform(false, 'web'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

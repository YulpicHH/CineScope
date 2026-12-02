import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  buildOfflinePosterUrl,
  buildOfflineVideoUrl,
  computeWatchProgressPercent,
  formatBytes,
  formatEpisodeLabel,
  formatTimecode,
  getOfflineDepsInstallHint,
  isOfflineSupportedPlatform,
  isValidManualStreamUrl,
  mergeDetectedStreams,
  truncateStreamUrl,
  type DetectedStreamEvent,
} from './offlineHelpers';

const OFFLINE_RS_PATH = path.resolve(process.cwd(), 'src-tauri/src/offline.rs');
const LIB_RS_PATH = path.resolve(process.cwd(), 'src-tauri/src/lib.rs');
const TAURI_CONF_PATH = path.resolve(process.cwd(), 'src-tauri/tauri.conf.json');

function extractSnifferScript(endpoint = 'http://127.0.0.1:41234/capture?token=testtoken'): string {
  const source = fs.readFileSync(OFFLINE_RS_PATH, 'utf8');
  const match = source.match(
    /pub fn build_stream_sniffer_script[\s\S]*?let template = r###"([\s\S]*?)"###;/,
  );
  assert.ok(match, 'build_stream_sniffer_script template should exist in offline.rs');
  return match[1].replace('__CAPTURE_ENDPOINT__', JSON.stringify(endpoint));
}

function runSnifferInSandbox(options: {
  endpoint?: string;
  pageUrl?: string;
  origin?: string;
  fetchShouldReject?: boolean;
}) {
  const endpoint =
    options.endpoint ?? 'http://127.0.0.1:41234/capture?token=testtoken';
  const pageUrl =
    options.pageUrl ?? 'https://balancer.example/embed/movie/42?voice=1';
  const origin = options.origin ?? 'https://balancer.example';

  const script = extractSnifferScript(endpoint);
  const capturePosts: Array<{ url: string; init: any; payload: any }> = [];
  const imageRequests: string[] = [];

  class FakeImage {
    referrerPolicy = '';
    private _src = '';
    set src(val: string) {
      this._src = val;
      imageRequests.push(val);
    }
    get src() {
      return this._src;
    }
  }

  class FakeXHR {
    method = 'GET';
    url = '';
    status = 200;
    responseURL = '';
    contentType = '';
    private listeners: Record<string, Array<() => void>> = {};

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
      this.responseURL = url;
    }

    addEventListener(type: string, cb: () => void) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(cb);
    }

    getResponseHeader(name: string) {
      if (name.toLowerCase() === 'content-type') return this.contentType;
      return null;
    }

    send() {
      for (const cb of this.listeners.load ?? []) {
        cb();
      }
    }
  }

  const fakeWindow: Record<string, any> = {
    location: { href: pageUrl, origin },
    navigator: { userAgent: 'CineScopeTestUA/1.0' },
    document: {
      referrer: 'https://outer.example/watch',
      addEventListener: () => {},
      querySelectorAll: () => [],
    },
    URL,
    TextEncoder,
    btoa: (str: string) => Buffer.from(str, 'binary').toString('base64'),
    Image: FakeImage,
    XMLHttpRequest: FakeXHR,
    HTMLMediaElement: { prototype: {} },
    fetch: (input: any, init?: any) => {
      const targetUrl =
        typeof input === 'string'
          ? input
          : input && typeof input === 'object'
            ? input.url
            : '';

      if (targetUrl === endpoint) {
        if (options.fetchShouldReject) {
          return Promise.reject(new Error('CSP connect-src blocked'));
        }
        capturePosts.push({
          url: targetUrl,
          init,
          payload: JSON.parse(String(init?.body ?? '{}')),
        });
        return Promise.resolve({ ok: true, status: 204 });
      }

      const ct =
        init?.__mockContentType ??
        (targetUrl.includes('manifest-no-ext')
          ? 'application/vnd.apple.mpegurl'
          : 'application/octet-stream');
      return Promise.resolve({
        ok: true,
        url: targetUrl,
        headers: {
          get: (k: string) => (k.toLowerCase() === 'content-type' ? ct : null),
        },
      });
    },
  };
  fakeWindow.window = fakeWindow;
  fakeWindow.self = fakeWindow;

  const ctx = vm.createContext(fakeWindow);
  vm.runInContext(script, ctx);

  return { fakeWindow, capturePosts, imageRequests, FakeXHR, endpoint };
}

test('isOfflineSupportedPlatform allows ONLY desktop Tauri on macOS and Windows', () => {
  assert.equal(isOfflineSupportedPlatform(true, 'macos'), true);
  assert.equal(isOfflineSupportedPlatform(true, 'windows'), true);
  assert.equal(isOfflineSupportedPlatform(true, 'linux'), false);
  assert.equal(isOfflineSupportedPlatform(true, 'web'), false);
  assert.equal(isOfflineSupportedPlatform(false, 'macos'), false);
  assert.equal(isOfflineSupportedPlatform(false, 'windows'), false);
  assert.equal(isOfflineSupportedPlatform(false, 'web'), false);
});

test('formatBytes and formatTimecode format offline metrics cleanly', () => {
  assert.equal(formatBytes(0), '0 Б');
  assert.equal(formatBytes(512), '512 Б');
  assert.equal(formatBytes(1024 * 1024 * 340.5), '340.5 МБ');
  assert.equal(formatBytes(1024 * 1024 * 1024 * 1.42), '1.42 ГБ');

  assert.equal(formatTimecode(0), '00:00');
  assert.equal(formatTimecode(862), '14:22');
  assert.equal(formatTimecode(4462), '01:14:22');
});

test('formatEpisodeLabel and computeWatchProgressPercent handle movies and series', () => {
  assert.equal(formatEpisodeLabel(null, null), null);
  assert.equal(formatEpisodeLabel(1, 3), 'S01E03');
  assert.equal(formatEpisodeLabel(2, 10, 'Финал'), 'S02E10 · Финал');

  assert.equal(computeWatchProgressPercent(0, 1000), 0);
  assert.equal(computeWatchProgressPercent(500, 1000), 50);
  assert.equal(computeWatchProgressPercent(1500, 1000), 100);
  assert.equal(computeWatchProgressPercent(250, null), 0);
});

test('mergeDetectedStreams deduplicates by URL and prioritizes HLS > DASH > MP4', () => {
  const mk = (
    url: string,
    streamType: string,
    priority: number,
    detectedAt: number,
  ): DetectedStreamEvent => ({
    url,
    streamType,
    priority,
    host: 'cdn.example',
    referer: null,
    origin: null,
    userAgent: null,
    contentType: null,
    pageUrl: null,
    detectedAt,
  });

  let list: DetectedStreamEvent[] = [];
  list = mergeDetectedStreams(list, mk('https://cdn.example/video.mp4', 'mp4', 1, 100));
  list = mergeDetectedStreams(list, mk('https://cdn.example/stream.mpd', 'dash', 2, 110));
  list = mergeDetectedStreams(list, mk('https://cdn.example/master.m3u8', 'hls', 3, 120));
  list = mergeDetectedStreams(list, mk('https://cdn.example/master.m3u8', 'hls', 3, 200));

  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((s) => s.streamType),
    ['hls', 'dash', 'mp4'],
  );
  assert.equal(list[0].detectedAt, 200);
});

test('manual stream URL validation, OS install hints, and local URL builders work', () => {
  assert.equal(isValidManualStreamUrl('https://cdn.example/hls/master.m3u8'), true);
  assert.equal(isValidManualStreamUrl('http://cdn.example/video.mp4'), true);
  assert.equal(isValidManualStreamUrl('javascript:alert(1)'), false);
  assert.equal(isValidManualStreamUrl('file:///etc/passwd'), false);
  assert.equal(isValidManualStreamUrl(''), false);

  assert.equal(
    getOfflineDepsInstallHint('macos').command,
    'brew install yt-dlp ffmpeg',
  );
  assert.equal(
    getOfflineDepsInstallHint('windows').command,
    'winget install yt-dlp.yt-dlp Gyan.FFmpeg',
  );

  assert.equal(
    buildOfflineVideoUrl('http://127.0.0.1:45555/', 'movie_42'),
    'http://127.0.0.1:45555/offline/video/movie_42',
  );
  assert.equal(
    buildOfflinePosterUrl('http://127.0.0.1:45555', 'movie_42.jpg'),
    'http://127.0.0.1:45555/offline/poster/movie_42.jpg',
  );
  assert.equal(buildOfflinePosterUrl('http://127.0.0.1:45555', null), null);
  assert.ok(
    truncateStreamUrl('https://cdn.example/' + 'a'.repeat(120), 60).endsWith('…'),
  );
});

test('JS sniffer captures m3u8/mpd/mp4 via POST text/plain with frame referer/origin and ignores ts/m4s/ads', async () => {
  const { fakeWindow, capturePosts, FakeXHR } = runSnifferInSandbox({});

  await fakeWindow.fetch('https://cdn.example/hls/master.m3u8?token=abc');
  await fakeWindow.fetch('https://cdn.example/hls/seg001.ts');
  await fakeWindow.fetch('https://cdn.example/dash/chunk01.m4s');
  await fakeWindow.fetch('https://doubleclick.net/vast/preroll.mp4');
  await fakeWindow.fetch('https://cdn.example/api/manifest-no-ext');

  const xhr = new FakeXHR();
  xhr.open('GET', 'https://cdn.example/dash/index.mpd');
  xhr.send();

  // Даём микротаскам завершиться
  await new Promise((r) => setTimeout(r, 15));

  const urls = capturePosts.map((c) => c.payload.url);
  assert.ok(urls.includes('https://cdn.example/hls/master.m3u8?token=abc'));
  assert.ok(urls.includes('https://cdn.example/dash/index.mpd'));
  assert.ok(urls.includes('https://cdn.example/api/manifest-no-ext'));
  assert.equal(
    urls.some((u) => u.endsWith('.ts') || u.endsWith('.m4s') || u.includes('doubleclick')),
    false,
  );

  const first = capturePosts[0];
  assert.equal(first.init.method, 'POST');
  assert.equal(first.init.headers['Content-Type'], 'text/plain');
  assert.equal(
    first.payload.referer,
    'https://balancer.example/embed/movie/42?voice=1',
  );
  assert.equal(first.payload.origin, 'https://balancer.example');
});

test('JS sniffer falls back to GET image beacon with base64url when fetch POST is blocked by CSP', async () => {
  const { fakeWindow, imageRequests, endpoint } = runSnifferInSandbox({
    fetchShouldReject: true,
  });

  await fakeWindow.fetch('https://cdn.example/film/playlist.m3u8');
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(imageRequests.length, 1);
  assert.ok(imageRequests[0].startsWith(`${endpoint}&d=`));

  const encoded = imageRequests[0].slice(`${endpoint}&d=`.length);
  const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const decoded = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
  assert.equal(decoded.url, 'https://cdn.example/film/playlist.m3u8');
  assert.equal(
    decoded.referer,
    'https://balancer.example/embed/movie/42?voice=1',
  );
  assert.equal(decoded.origin, 'https://balancer.example');
});

test('Rust offline backend enforces desktop isolation, HTTP streaming, CORS PNA, yt-dlp flags, and CSP', () => {
  const offlineRs = fs.readFileSync(OFFLINE_RS_PATH, 'utf8');
  const libRs = fs.readFileSync(LIB_RS_PATH, 'utf8');
  const tauriConf = fs.readFileSync(TAURI_CONF_PATH, 'utf8');

  // HTTP server concurrency, Range support & PNA header
  assert.ok(offlineRs.includes('thread::spawn'), 'HTTP server should handle connections in spawned threads');
  assert.ok(offlineRs.includes('Connection: close'), 'HTTP responses should send Connection: close');
  assert.ok(
    offlineRs.includes('Access-Control-Allow-Private-Network: true'),
    'CORS should allow Private Network Access for WebView2',
  );
  assert.ok(offlineRs.includes('206 Partial Content'), 'Video endpoint must support 206 Partial Content');
  assert.ok(offlineRs.includes('--concurrent-fragments'), 'yt-dlp should pass --concurrent-fragments');
  assert.ok(offlineRs.includes('CS_PROG|'), 'yt-dlp should use deterministic CS_PROG progress template');
  assert.ok(offlineRs.includes('CREATE_NO_WINDOW'), 'Windows subprocesses should set CREATE_NO_WINDOW');

  // Strict #[cfg(desktop)] isolation in lib.rs
  assert.ok(libRs.includes('#[cfg(desktop)]\nmod offline;'));
  const nonDesktopHandlerMatch = libRs.match(
    /#\[cfg\(not\(desktop\)\)\]\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/,
  );
  assert.ok(
    nonDesktopHandlerMatch,
    'Non-desktop invoke_handler block should exist in lib.rs',
  );
  assert.equal(
    nonDesktopHandlerMatch[1].includes('start_offline_download'),
    false,
    'Android TV / non-desktop build must not register offline commands',
  );

  // CSP includes loopback img-src and media-src
  assert.ok(
    tauriConf.includes('img-src') && tauriConf.includes('http://127.0.0.1:*'),
    'CSP must allow local loopback posters',
  );
  assert.ok(
    tauriConf.includes('media-src') && tauriConf.includes('http://127.0.0.1:*'),
    'CSP must allow local loopback video streaming',
  );
});

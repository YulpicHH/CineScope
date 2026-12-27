import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import vercelHandler from '../../api/kinopoisk/request';
import { createKinopoiskUpstream } from '../../server/kinopoiskUpstream';
import { createKinopoiskWebHandler, kinopoiskWebHandler } from '../../server/kinopoiskWeb';
import { createKinopoiskClient } from '../services/kinopoiskApi/client';
import { KINOPOISK_WEB_PATH, parseKinopoiskRequest } from '../services/kinopoiskApi/contract';
import { KinopoiskError, failureFromStatus, readRetryAfter } from '../services/kinopoiskApi/errors';
import { createKinopoiskRequestPolicy } from '../services/kinopoiskApi/requestPolicy';
import { createTauriKinopoiskTransport, createWebKinopoiskTransport } from '../services/kinopoiskApi/transport';
import fixtures from './fixtures/kinopoisk-openapi.json';

function operation(input: unknown) {
  const parsed = parseKinopoiskRequest(input);
  assert.ok(parsed);
  return parsed;
}

const filters = operation({ operation: 'filters' });

function clock() {
  let now = 10_000;
  const waits: number[] = [];
  return { now: () => now, waits, sleep: async (ms: number) => { waits.push(ms); now += ms; } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('distinguishes the documented HTTP statuses and parses both Retry-After formats', () => {
  for (const [status, code] of [[401, 'invalid_key'], [402, 'quota_exhausted'], [403, 'forbidden'],
    [404, 'not_found'], [429, 'rate_limited'], [500, 'server_error']] as const) {
    assert.equal(failureFromStatus(status).code, code);
  }
  assert.equal(readRetryAfter('3', 0), 3_000);
  assert.equal(readRetryAfter('Thu, 01 Jan 1970 00:00:03 GMT', 0), 3_000);
  assert.equal(readRetryAfter('invalid', 0), undefined);
});

test('deduplicates in-flight operations by credentials and arguments, then frees the entry', async () => {
  const schedule = createKinopoiskRequestPolicy(clock());
  const firstKey = randomUUID();
  const secondKey = randomUUID();
  const pending = deferred<string>();
  let calls = 0;
  const send = () => { calls += 1; return pending.promise; };
  const batch = [
    schedule(firstKey, filters, send), schedule(firstKey, filters, send),
    schedule(secondKey, filters, send), schedule(firstKey, operation({ operation: 'films' }), send),
  ];
  await Promise.resolve();
  assert.equal(calls, 3);
  pending.resolve('done');
  assert.deepEqual(await Promise.all(batch), ['done', 'done', 'done', 'done']);
  await schedule(firstKey, filters, send);
  assert.equal(calls, 4);
});

test('reserves documented endpoint and combined rate windows', async () => {
  const endpointClock = clock();
  const limited = createKinopoiskRequestPolicy(endpointClock);
  const key = randomUUID();
  for (let number = 0; number < 6; number += 1) {
    await limited(key, operation({ operation: 'films', query: { keyword: String(number) } }), async () => null);
  }
  assert.deepEqual(endpointClock.waits, [1000]);
  const globalClock = clock();
  const global = createKinopoiskRequestPolicy(globalClock);
  for (let id = 1; id <= 26; id += 1) {
    const request = operation({ operation: id % 2 ? 'film' : 'person', id });
    await global(key, request, async () => null);
  }
  assert.deepEqual(globalClock.waits, [1000]);
});

test('honors provider cooldown, bounds retries, and stops automatic retries for quota and auth', async () => {
  const testClock = clock();
  const schedule = createKinopoiskRequestPolicy(testClock);
  let calls = 0;
  assert.equal(await schedule(randomUUID(), filters, async () => {
    if (++calls === 1) throw failureFromStatus(429, 500);
    return 'ok';
  }), 'ok');
  assert.deepEqual(testClock.waits, [500]);

  const limitedKey = randomUUID();
  await assert.rejects(schedule(limitedKey, filters, async () => { throw failureFromStatus(429, 2000); }), {
    code: 'rate_limited', retryAfterMs: 2000,
  });
  await assert.rejects(schedule(limitedKey, operation({ operation: 'films' }), async () => { calls += 1; }), {
    code: 'rate_limited',
  });
  assert.equal(calls, 2);
  await testClock.sleep(2000);
  await schedule(limitedKey, filters, async () => 'after cooldown');

  for (const status of [401, 402, 403, 404]) {
    let attempts = 0;
    const key = randomUUID();
    await assert.rejects(schedule(key, filters, async () => { attempts += 1; throw failureFromStatus(status); }), { status });
    assert.equal(attempts, 1);
    if (status === 402) {
      await assert.rejects(schedule(key, operation({ operation: 'films' }), async () => { attempts += 1; }), { code: 'quota_exhausted' });
      assert.equal(attempts, 1);
    }
  }

  for (const code of ['server_error', 'network', 'timeout'] as const) {
    let attempts = 0;
    await assert.rejects(schedule(randomUUID(), filters, async () => {
      attempts += 1;
      throw new KinopoiskError({ code });
    }), { code });
    assert.equal(attempts, 2);
  }
});

test('abort cancels one caller without discarding another subscriber or starting an aborted request', async () => {
  const pending = deferred<unknown>();
  let invocations = 0;
  const transport = createTauriKinopoiskTransport(async () => {
    invocations += 1;
    return pending.promise;
  });
  const key = randomUUID();
  const client = createKinopoiskClient(() => transport, () => key);
  const controller = new AbortController();
  const first = client.request({ operation: 'filters' }, { signal: controller.signal });
  const second = client.request({ operation: 'filters' });
  controller.abort();
  await assert.rejects(first, { code: 'aborted' });
  pending.resolve({ kind: 'http', status: 200, data: fixtures.filters });
  assert.equal((await second).countries?.[0].id, 1);
  await assert.rejects(client.request({ operation: 'filters' }, { signal: controller.signal }), { code: 'aborted' });
  assert.equal(invocations, 1);
});

test('Tauri IPC sends only a named operation and BYOK key and safely translates native failures', async () => {
  const key = randomUUID();
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  const transport = createTauriKinopoiskTransport(async (command, args) => {
    calls.push({ command, args });
    return { kind: 'http', status: 200, data: fixtures.filters };
  });
  const client = createKinopoiskClient(() => transport, () => key);
  assert.equal((await client.validateKey(key)).genres?.[0].name, 'боевик');
  assert.deepEqual(calls, [{ command: 'kinopoisk_api_get', args: { request: filters, apiKey: key } }]);
  await assert.rejects(client.validateKey(''), { code: 'missing_key' });
  assert.equal(calls.length, 1);
  const incomplete = createKinopoiskClient(() => async () => ({}), () => key);
  await assert.rejects(incomplete.validateKey(key), { code: 'invalid_response' });
  const limited = createTauriKinopoiskTransport(async () => ({ kind: 'http', status: 429, retryAfter: '3' }));
  await assert.rejects(limited(filters, key), { code: 'rate_limited', retryAfterMs: 3000 });
  const timeout = createTauriKinopoiskTransport(async () => ({ kind: 'timeout' }));
  await assert.rejects(timeout(filters, key), { code: 'timeout' });
  const failed = createTauriKinopoiskTransport(async () => { throw new Error(key); });
  await assert.rejects(failed(filters, key), (error: unknown) => error instanceof KinopoiskError &&
    error.code === 'network' && !JSON.stringify(error).includes(key) && !error.message.includes(key));
});

test('shared upstream uses a fixed HTTPS URL, header-only key, and rejects redirects and malformed JSON', async () => {
  const key = randomUUID();
  const recorded: string[] = [];
  const fetcher = createKinopoiskUpstream(async (url, options) => {
    recorded.push(String(url));
    assert.equal(options?.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(new Headers(options.headers).get('x-api-key'), key);
    assert.ok(!String(url).includes(key));
    return Response.json(fixtures.filters);
  });
  assert.deepEqual(await fetcher(filters, key), fixtures.filters);
  assert.deepEqual(recorded, ['https://kinopoiskapiunofficial.tech/api/v2.2/films/filters']);
  const redirect = createKinopoiskUpstream(async () => Response.redirect('https://example.org'));
  await assert.rejects(redirect(filters, key), { code: 'invalid_response', status: 302 });
  const malformed = createKinopoiskUpstream(async () => new Response('not JSON'));
  await assert.rejects(malformed(filters, key), { code: 'invalid_response' });
  const network = createKinopoiskUpstream(async () => { throw new Error(key); });
  await assert.rejects(network(filters, key, false), (error: unknown) => error instanceof KinopoiskError &&
    error.code === 'network' && !error.message.includes(key));
});

test('Express streams and Vercel parsed bodies use the exact same web handler and error contract', async (t) => {
  assert.equal(vercelHandler, kinopoiskWebHandler);
  const key = randomUUID();
  let seen = 0;
  const handler = createKinopoiskWebHandler(async (request, apiKey) => {
    assert.equal(apiKey, key);
    seen += 1;
    if (request.operation === 'films') throw failureFromStatus(402);
    return fixtures.filters;
  });
  const app = express();
  app.all(KINOPOISK_WEB_PATH, handler);
  const server = createServer((request, response) => {
    if (request.url === '/parsed') {
      void handler(Object.assign(request, { body: { operation: 'filters' } }), response);
      return;
    }
    app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { 'content-type': 'application/json', 'x-api-key': key };
  const parsed = await fetch(`${base}/parsed`, { method: 'POST', headers });
  assert.equal(parsed.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await parsed.json(), { ok: true, data: fixtures.filters });
  const transport = createWebKinopoiskTransport((path, init) => {
    assert.equal(path, KINOPOISK_WEB_PATH);
    assert.ok(!String(init?.body).includes(key));
    assert.equal(init?.redirect, 'error');
    return fetch(`${base}${path}`, init);
  });
  const pair = await Promise.all([transport(filters, key), transport(filters, key)]);
  assert.deepEqual(pair, [fixtures.filters, fixtures.filters]);
  assert.equal(seen, 2);
  await assert.rejects(transport(operation({ operation: 'films' }), key), { code: 'quota_exhausted', status: 402 });
  const wrongMethod = await fetch(`${base}${KINOPOISK_WEB_PATH}`);
  assert.equal(wrongMethod.status, 405);
  const missing = await fetch(`${base}${KINOPOISK_WEB_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"operation":"filters"}',
  });
  assert.equal(missing.status, 401);
  const invalidOperation = await fetch(`${base}${KINOPOISK_WEB_PATH}`, {
    method: 'POST', headers, body: '{"operation":"films","query":{"key":"rejected"}}',
  });
  assert.equal(invalidOperation.status, 400);
  const badBody = await fetch(`${base}${KINOPOISK_WEB_PATH}`, { method: 'POST', headers, body: key });
  assert.equal(badBody.status, 400);
  assert.ok(!(await badBody.text()).includes(key));
  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 + 1));
      controller.close();
    },
  });
  const chunkedInit: RequestInit & { duplex: 'half' } = {
    method: 'POST', headers, body: oversized, duplex: 'half',
  };
  const tooLarge = await fetch(`${base}${KINOPOISK_WEB_PATH}`, chunkedInit);
  assert.equal(tooLarge.status, 413);
  assert.equal(seen, 3);
});

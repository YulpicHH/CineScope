import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  KINOPOISK_KEY_HEADER, normalizeKinopoiskApiKey, parseKinopoiskRequest,
} from '../src/services/kinopoiskApi/contract.ts';
import { KinopoiskError, type KinopoiskErrorCode, type KinopoiskWireResponse } from '../src/services/kinopoiskApi/errors.ts';
import { requestKinopoiskUpstream } from './kinopoiskUpstream.ts';

const MAX_BODY_BYTES = 16 * 1024;
const failureStatus: Record<KinopoiskErrorCode, number> = {
  invalid_request: 400, missing_key: 401, invalid_key: 401, quota_exhausted: 402,
  forbidden: 403, not_found: 404, rate_limited: 429, overloaded: 503,
  server_error: 502, network: 502, timeout: 504, invalid_response: 502, aborted: 400,
};

type WebRequest = IncomingMessage & { body?: unknown };
class PayloadTooLarge extends Error {}

async function readJson(request: WebRequest): Promise<unknown> {
  // Vercel can supply a parsed body; Express reaches this handler before its global parser.
  let body = request.body;
  if (body === undefined) {
    const chunks: Buffer[] = [];
    let bytes = 0;
    // Stop parsing immediately on overflow while keeping the socket available for the error response.
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      bytes += buffer.length;
      if (bytes > MAX_BODY_BYTES) throw new PayloadTooLarge();
      chunks.push(buffer);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(body)) {
    if (body.length > MAX_BODY_BYTES) throw new PayloadTooLarge();
    body = body.toString('utf8');
  }
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new PayloadTooLarge();
    return JSON.parse(body) as unknown;
  }
  return body;
}

export function createKinopoiskWebHandler(upstream = requestKinopoiskUpstream) {
  return async function kinopoiskWebHandler(request: WebRequest, response: ServerResponse): Promise<void> {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    function write(status: number, payload: KinopoiskWireResponse) {
      response.statusCode = status;
      response.end(JSON.stringify(payload));
    }

    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      write(405, { ok: false, error: { code: 'invalid_request' } });
      return;
    }
    if (request.headers['sec-fetch-site'] === 'cross-site' ||
      request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      write(400, { ok: false, error: { code: 'invalid_request' } });
      return;
    }
    const apiKey = normalizeKinopoiskApiKey(request.headers[KINOPOISK_KEY_HEADER.toLowerCase()]);
    if (!apiKey) {
      write(401, { ok: false, error: { code: 'missing_key' } });
      return;
    }

    const declaredLength = Number(request.headers['content-length']);
    if (declaredLength > MAX_BODY_BYTES) {
      write(413, { ok: false, error: { code: 'invalid_request' } });
      return;
    }
    let operation;
    try {
      operation = parseKinopoiskRequest(await readJson(request));
    } catch (error) {
      write(error instanceof PayloadTooLarge ? 413 : 400, { ok: false, error: { code: 'invalid_request' } });
      return;
    }
    if (!operation) {
      write(400, { ok: false, error: { code: 'invalid_request' } });
      return;
    }
    try {
      const data = await upstream(operation, apiKey);
      write(200, { ok: true, data });
    } catch (error) {
      const failure = error instanceof KinopoiskError ? error : new KinopoiskError({ code: 'network' });
      const { code, status, retryAfterMs } = failure;
      if (retryAfterMs !== undefined) response.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
      write(failureStatus[code], { ok: false, error: { code, status, retryAfterMs } });
    }
  };
}

export const kinopoiskWebHandler = createKinopoiskWebHandler();

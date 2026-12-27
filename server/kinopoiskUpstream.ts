import {
  KINOPOISK_KEY_HEADER, KINOPOISK_RESPONSE_BYTES, KINOPOISK_TIMEOUT_MS, kinopoiskUpstreamUrl,
  parseKinopoiskRequest, type KinopoiskFilmFilter, type ValidatedKinopoiskRequest,
} from '../src/services/kinopoiskApi/contract.ts';
import { failureFromStatus, KinopoiskError, readRetryAfter } from '../src/services/kinopoiskApi/errors.ts';
import { createKinopoiskRequestPolicy } from '../src/services/kinopoiskApi/requestPolicy.ts';
import type { KinopoiskApiCandidate } from '../src/utils/kinopoiskMatcher.ts';

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new KinopoiskError({ code: 'invalid_response' });
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > KINOPOISK_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new KinopoiskError({ code: 'invalid_response' });
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    try {
      return JSON.parse(body + decoder.decode()) as unknown;
    } catch {
      throw new KinopoiskError({ code: 'invalid_response' });
    }
  } finally {
    reader.releaseLock();
  }
}

export function createKinopoiskUpstream(fetcher: typeof fetch = fetch) {
  const schedule = createKinopoiskRequestPolicy();
  return (request: ValidatedKinopoiskRequest, apiKey: string, retry = true): Promise<unknown> =>
    schedule(apiKey, request, async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), KINOPOISK_TIMEOUT_MS);
      try {
        const response = await fetcher(kinopoiskUpstreamUrl(request), {
          method: 'GET', headers: { [KINOPOISK_KEY_HEADER]: apiKey, Accept: 'application/json' },
          cache: 'no-store', redirect: 'manual', signal: controller.signal,
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          throw failureFromStatus(response.status, readRetryAfter(response.headers.get('Retry-After')));
        }
        return await responseJson(response);
      } catch (error) {
        if (error instanceof KinopoiskError) throw error;
        throw new KinopoiskError({ code: controller.signal.aborted ? 'timeout' : 'network' });
      } finally {
        clearTimeout(timer);
      }
    }, retry);
}

export const requestKinopoiskUpstream = createKinopoiskUpstream();

// Maintain the status and message contract consumed by the existing watch resolver.
export class LegacyKinopoiskUpstreamError extends Error {
  readonly status: number;
  readonly code: 'INVALID_KEY' | 'RATE_LIMIT' | 'API_UNAVAILABLE';
  readonly retryable: boolean;

  constructor(
    status: number,
    code: LegacyKinopoiskUpstreamError['code'],
    message: string,
    retryable: boolean,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export async function fetchLegacyKinopoiskCandidates(
  keyword: string, type: Extract<KinopoiskFilmFilter, 'FILM' | 'ALL'>, apiKey: string,
): Promise<KinopoiskApiCandidate[]> {
  const request = parseKinopoiskRequest({ operation: 'films', query: { keyword, type, page: 1 } });
  try {
    if (!request) throw new KinopoiskError({ code: 'invalid_request' });
    const data = await requestKinopoiskUpstream(request, apiKey, false) as { items?: unknown };
    return Array.isArray(data.items) ? data.items.filter(
      (item): item is KinopoiskApiCandidate => typeof item === 'object' && item !== null &&
        typeof (item as KinopoiskApiCandidate).kinopoiskId === 'number',
    ) : [];
  } catch (error) {
    if (error instanceof KinopoiskError) {
      if (error.code === 'invalid_key' || error.code === 'forbidden') {
        throw new LegacyKinopoiskUpstreamError(502, 'INVALID_KEY',
          'Ключ Kinopoisk Unofficial API недействителен или отклонён.', false);
      }
      if (error.code === 'rate_limited' || error.code === 'quota_exhausted' || error.code === 'overloaded') {
        throw new LegacyKinopoiskUpstreamError(429, 'RATE_LIMIT',
          'Превышен лимит запросов к Kinopoisk Unofficial API. Попробуйте чуть позже.', true);
      }
      if (error.status !== undefined) {
        throw new LegacyKinopoiskUpstreamError(502, 'API_UNAVAILABLE',
          'Сервис поиска Kinopoisk временно недоступен.', true);
      }
    }
    throw new LegacyKinopoiskUpstreamError(502, 'API_UNAVAILABLE',
      'Не удалось связаться с Kinopoisk Unofficial API. Проверьте соединение или повторите позже.', true);
  }
}

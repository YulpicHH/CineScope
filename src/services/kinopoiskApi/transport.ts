import {
  asRecord, KINOPOISK_KEY_HEADER, KINOPOISK_TIMEOUT_MS, KINOPOISK_WEB_PATH,
  type ValidatedKinopoiskRequest,
} from './contract.ts';
import { failureFromStatus, KinopoiskError, readRetryAfter, readWireResponse } from './errors.ts';
import { createKinopoiskRequestPolicy } from './requestPolicy.ts';

export type KinopoiskTransport = (request: ValidatedKinopoiskRequest, apiKey: string) => Promise<unknown>;
type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

export function createTauriKinopoiskTransport(invoke: Invoke): KinopoiskTransport {
  const schedule = createKinopoiskRequestPolicy();
  return (request, apiKey) => schedule(apiKey, request, async () => {
    let result: unknown;
    try {
      result = await invoke('kinopoisk_api_get', { request, apiKey });
    } catch {
      // IPC errors can include command input. Only expose our own message.
      throw new KinopoiskError({ code: 'network' });
    }
    const response = asRecord(result);
    switch (response?.kind) {
      case 'http': {
        const status = response.status;
        if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
          throw new KinopoiskError({ code: 'invalid_response' });
        }
        if (status >= 200 && status < 300) return response.data;
        const retryAfter = typeof response.retryAfter === 'string' ? response.retryAfter : null;
        throw failureFromStatus(status, readRetryAfter(retryAfter));
      }
      case 'invalid_request':
      case 'missing_key':
      case 'timeout':
      case 'network':
        throw new KinopoiskError({ code: response.kind });
      default:
        throw new KinopoiskError({ code: 'invalid_response' });
    }
  });
}

export function createWebKinopoiskTransport(fetcher: typeof fetch = fetch): KinopoiskTransport {
  const schedule = createKinopoiskRequestPolicy();
  // The browser limits request bursts across serverless instances. Only the server retries.
  return (request, apiKey) => schedule(apiKey, request, async () => {
    const controller = new AbortController();
    // Allow for the server's bounded queue plus two upstream attempts.
    const timer = setTimeout(() => controller.abort(), 2 * (KINOPOISK_TIMEOUT_MS + 5_000) + 2_000);
    try {
      const response = await fetcher(KINOPOISK_WEB_PATH, {
        method: 'POST',
        headers: { [KINOPOISK_KEY_HEADER]: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(request), cache: 'no-store', credentials: 'same-origin',
        redirect: 'error', signal: controller.signal,
      });
      const payload: unknown = await response.json().catch((error: unknown) => {
        if (controller.signal.aborted) throw error;
        return null;
      });
      if (response.ok || asRecord(payload)?.ok === false) return readWireResponse(payload);
      throw failureFromStatus(response.status, readRetryAfter(response.headers.get('Retry-After')));
    } catch (error) {
      if (error instanceof KinopoiskError) throw error;
      throw new KinopoiskError({ code: controller.signal.aborted ? 'timeout' : 'network' });
    } finally {
      clearTimeout(timer);
    }
  }, false);
}

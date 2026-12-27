import { invoke } from '@tauri-apps/api/core';
import { getKinopoiskApiKeyValue } from '../apiKeys.ts';
import { isTauriRuntime } from '../../utils/platform.ts';
import { normalizeKinopoiskApiKey, parseKinopoiskRequest, type KinopoiskRequest } from './contract.ts';
import { KinopoiskError } from './errors.ts';
import { normalizeKinopoiskResponse, type KinopoiskData } from './normalize.ts';
import { createTauriKinopoiskTransport, createWebKinopoiskTransport, type KinopoiskTransport } from './transport.ts';

interface RequestOptions {
  apiKey?: string;
  signal?: AbortSignal;
}

// Cancelling one consumer does not cancel a request shared with another consumer.
function forSubscriber<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new KinopoiskError({ code: 'aborted' }));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createKinopoiskClient(getTransport: () => KinopoiskTransport, getKey: () => string) {
  async function request<const R extends KinopoiskRequest>(
    input: R, { apiKey, signal }: RequestOptions = {},
  ): Promise<KinopoiskData<R['operation']>> {
    if (signal?.aborted) throw new KinopoiskError({ code: 'aborted' });
    const parsed = parseKinopoiskRequest(input);
    if (!parsed) throw new KinopoiskError({ code: 'invalid_request' });
    const key = normalizeKinopoiskApiKey(apiKey ?? getKey());
    if (!key) throw new KinopoiskError({ code: 'missing_key' });
    const pending = getTransport()(parsed, key);
    const data = await (signal ? forSubscriber(pending, signal) : pending);
    return normalizeKinopoiskResponse<R['operation']>(input.operation, data);
  }

  async function validateKey(apiKey: string, signal?: AbortSignal): Promise<KinopoiskData<'filters'>> {
    const data = await request({ operation: 'filters' }, { apiKey, signal });
    if (data.genres === null || data.countries === null) throw new KinopoiskError({ code: 'invalid_response' });
    return data;
  }

  return { request, validateKey };
}

const web = createWebKinopoiskTransport();
const native = createTauriKinopoiskTransport(invoke);

export const kinopoiskApi = createKinopoiskClient(() => isTauriRuntime() ? native : web, getKinopoiskApiKeyValue);

import { asRecord, hasOwn } from './contract.ts';

const messages = {
  invalid_request: 'Некорректные параметры запроса Kinopoisk.',
  missing_key: 'Укажите ключ Kinopoisk Unofficial API.',
  invalid_key: 'Kinopoisk отклонил API-ключ.',
  quota_exhausted: 'Исчерпана квота запросов Kinopoisk.',
  forbidden: 'Kinopoisk ограничил доступ.',
  not_found: 'Ресурс Kinopoisk не найден.',
  rate_limited: 'Слишком много запросов к Kinopoisk.',
  overloaded: 'Очередь запросов Kinopoisk заполнена.',
  server_error: 'Сервис Kinopoisk временно недоступен.',
  network: 'Не удалось связаться с Kinopoisk.',
  timeout: 'Превышено время ожидания ответа Kinopoisk.',
  invalid_response: 'Получен некорректный ответ Kinopoisk.',
  aborted: 'Запрос Kinopoisk отменён.',
} as const;

export type KinopoiskErrorCode = keyof typeof messages;

export interface KinopoiskFailure {
  code: KinopoiskErrorCode;
  status?: number;
  retryAfterMs?: number;
}

export class KinopoiskError extends Error implements KinopoiskFailure {
  readonly code: KinopoiskErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor({ code, status, retryAfterMs }: KinopoiskFailure) {
    super(messages[code]);
    this.name = 'KinopoiskError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export type KinopoiskWireResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: KinopoiskFailure };

export function failureFromStatus(status: number, retryAfterMs?: number): KinopoiskError {
  const codes: Partial<Record<number, KinopoiskErrorCode>> = {
    400: 'invalid_request', 401: 'invalid_key', 402: 'quota_exhausted',
    403: 'forbidden', 404: 'not_found', 429: 'rate_limited',
  };
  const code = codes[status] ?? (status >= 500 ? 'server_error' : 'invalid_response');
  return new KinopoiskError({ code, status, retryAfterMs });
}

export function readRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isSafeInteger(delay) ? Math.max(0, delay) : undefined;
}

export function readWireResponse(input: unknown): unknown {
  const result = asRecord(input);
  if (result?.ok === true && hasOwn(result, 'data')) return result.data;
  const error = result?.ok === false ? asRecord(result.error) : null;
  if (error && typeof error.code === 'string' && hasOwn(messages, error.code)) {
    const status = typeof error.status === 'number' && Number.isInteger(error.status) &&
      error.status >= 100 && error.status <= 599 ? error.status : undefined;
    const retryAfterMs = typeof error.retryAfterMs === 'number' && Number.isSafeInteger(error.retryAfterMs) &&
      error.retryAfterMs >= 0 ? error.retryAfterMs : undefined;
    throw new KinopoiskError({ code: error.code as KinopoiskErrorCode, status, retryAfterMs });
  }
  throw new KinopoiskError({ code: 'invalid_response' });
}

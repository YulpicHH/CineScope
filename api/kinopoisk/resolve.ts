import {
  fetchLegacyKinopoiskCandidates as fetchKinopoiskCandidates,
  LegacyKinopoiskUpstreamError as KinopoiskUpstreamError,
} from '../../server/kinopoiskUpstream.ts';
import { normalizeKinopoiskApiKey } from '../../src/services/kinopoiskApi/contract.ts';
import {
  buildKinokinoUrl,
  selectBestKinopoiskMatch,
} from '../../src/utils/kinopoiskMatcher.ts';

const MAX_TITLE_LENGTH = 200;
const MAX_YEAR_LENGTH = 10;
const MAX_BODY_BYTES = 64 * 1024;

interface VercelRequestLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>;
}

interface VercelResponseLike {
  statusCode?: number;
  status?: (code: number) => VercelResponseLike;
  json?: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end?: (chunk?: string) => void;
}

interface KinopoiskResolvePayload {
  tmdbId?: unknown;
  mediaType?: unknown;
  title?: unknown;
  originalTitle?: unknown;
  year?: unknown;
}

function sendJson(
  res: VercelResponseLike,
  statusCode: number,
  payload: unknown,
): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const next = res.status(statusCode);
    if (typeof next.json === 'function') {
      next.json(payload);
      return;
    }
    res.json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.end?.(JSON.stringify(payload));
}

function readSingleHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string {
  const lower = name.toLowerCase();
  const raw = headers[lower] ?? headers[name];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim();
  return '';
}

function parseRequestBody(body: unknown): KinopoiskResolvePayload {
  if (body instanceof Uint8Array) {
    try {
      const decoded = new TextDecoder('utf-8').decode(body);
      const parsed = JSON.parse(decoded) as unknown;
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as KinopoiskResolvePayload)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body) as unknown;
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as KinopoiskResolvePayload)
        : {};
    } catch {
      return {};
    }
  }
  return typeof body === 'object' && body !== null
    ? (body as KinopoiskResolvePayload)
    : {};
}

async function readRequestBody(
  req: VercelRequestLike,
): Promise<{ payload: KinopoiskResolvePayload; tooLarge: boolean }> {
  if (req.body !== undefined) {
    if (req.body instanceof Uint8Array && req.body.byteLength > MAX_BODY_BYTES) {
      return { payload: {}, tooLarge: true };
    }
    if (
      typeof req.body === 'string' &&
      new TextEncoder().encode(req.body).byteLength > MAX_BODY_BYTES
    ) {
      return { payload: {}, tooLarge: true };
    }
    return { payload: parseRequestBody(req.body), tooLarge: false };
  }

  const asyncIter = req[Symbol.asyncIterator];
  if (typeof asyncIter !== 'function') {
    return { payload: {}, tooLarge: false };
  }

  const decoder = new TextDecoder('utf-8');
  const encoder = new TextEncoder();
  let raw = '';
  let totalBytes = 0;

  try {
    const iterator = asyncIter.call(req);
    while (true) {
      const { value, done } = await iterator.next();
      if (done) break;

      if (typeof value === 'string') {
        totalBytes += encoder.encode(value).byteLength;
        if (totalBytes > MAX_BODY_BYTES) {
          return { payload: {}, tooLarge: true };
        }
        raw += value;
      } else if (value instanceof Uint8Array) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_BODY_BYTES) {
          return { payload: {}, tooLarge: true };
        }
        raw += decoder.decode(value, { stream: true });
      }
    }
    raw += decoder.decode();
  } catch {
    return { payload: {}, tooLarge: false };
  }

  return { payload: parseRequestBody(raw), tooLarge: false };
}

export default async function handler(
  req: VercelRequestLike,
  res: VercelResponseLike,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, {
      status: 'error',
      code: 'METHOD_NOT_ALLOWED',
      message: 'Разрешены только POST-запросы.',
      retryable: false,
    });
    return;
  }

  if (readSingleHeader(req.headers, 'sec-fetch-site') === 'cross-site') {
    sendJson(res, 400, {
      status: 'error',
      code: 'INVALID_REQUEST',
      message: 'Кросс-сайтовые запросы не поддерживаются.',
      retryable: false,
    });
    return;
  }

  const { payload: body, tooLarge } = await readRequestBody(req);
  if (tooLarge) {
    sendJson(res, 413, {
      status: 'error',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Слишком большой размер запроса.',
      retryable: false,
    });
    return;
  }

  const tmdbId =
    typeof body.tmdbId === 'number' ? body.tmdbId : Number(body.tmdbId);
  const mediaType: 'movie' | 'tv' | null =
    body.mediaType === 'movie'
      ? 'movie'
      : body.mediaType === 'tv'
        ? 'tv'
        : null;
  const title =
    typeof body.title === 'string'
      ? body.title.trim().slice(0, MAX_TITLE_LENGTH)
      : '';
  const originalTitle =
    typeof body.originalTitle === 'string'
      ? body.originalTitle.trim().slice(0, MAX_TITLE_LENGTH)
      : '';
  const year =
    typeof body.year === 'string'
      ? body.year.trim().slice(0, MAX_YEAR_LENGTH)
      : '';

  if (
    !Number.isInteger(tmdbId) ||
    tmdbId <= 0 ||
    !mediaType ||
    (!title && !originalTitle)
  ) {
    sendJson(res, 400, {
      status: 'error',
      code: 'INVALID_REQUEST',
      message: 'Некорректные параметры для поиска произведения.',
      retryable: false,
    });
    return;
  }

  // Строгая BYOK-политика: серверный KINOPOISK_API_KEY не используется в публичном маршруте.
  const apiKey = normalizeKinopoiskApiKey(
    readSingleHeader(req.headers, 'x-kinopoisk-api-key') ||
      readSingleHeader(req.headers, 'x-api-key'),
  );

  if (!apiKey) {
    sendJson(res, 401, {
      status: 'error',
      code: 'NOT_CONFIGURED',
      message:
        'Для кнопки «Смотреть» нужен ключ Kinopoisk Unofficial API. Добавьте его в настройках.',
      retryable: false,
    });
    return;
  }

  const typeParam: 'FILM' | 'ALL' = mediaType === 'movie' ? 'FILM' : 'ALL';
  const matchQuery = {
    tmdbId,
    mediaType,
    title: title || originalTitle,
    originalTitle: originalTitle || title,
    year,
  };

  try {
    const primaryKeyword = title || originalTitle;
    const firstCandidates = await fetchKinopoiskCandidates(
      primaryKeyword,
      typeParam,
      apiKey,
    );
    let matchResult = selectBestKinopoiskMatch(matchQuery, firstCandidates);

    const shouldQueryOriginal =
      matchResult.status !== 'matched' &&
      Boolean(originalTitle) &&
      originalTitle.toLowerCase() !== primaryKeyword.toLowerCase();

    if (shouldQueryOriginal) {
      const secondaryCandidates = await fetchKinopoiskCandidates(
        originalTitle,
        typeParam,
        apiKey,
      );
      matchResult = selectBestKinopoiskMatch(matchQuery, [
        ...firstCandidates,
        ...secondaryCandidates,
      ]);
    }

    if (matchResult.status === 'matched') {
      const url = buildKinokinoUrl(
        matchResult.kinopoiskId,
        matchResult.kinopoiskMediaType,
      );
      if (!url) {
        sendJson(res, 502, {
          status: 'error',
          code: 'API_UNAVAILABLE',
          message: 'Не удалось сформировать корректную ссылку на просмотр.',
          retryable: true,
        });
        return;
      }

      sendJson(res, 200, {
        status: 'matched',
        cached: false,
        kinopoiskId: matchResult.kinopoiskId,
        kinopoiskMediaType: matchResult.kinopoiskMediaType,
        url,
        lastUpdated: new Date().toISOString().slice(0, 10),
      });
      return;
    }

    if (matchResult.status === 'ambiguous') {
      sendJson(res, 200, {
        status: 'ambiguous',
        message: matchResult.reason,
      });
      return;
    }

    sendJson(res, 200, {
      status: 'not_found',
      message: matchResult.reason,
    });
  } catch (error: unknown) {
    if (error instanceof KinopoiskUpstreamError) {
      sendJson(res, error.status, {
        status: 'error',
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      });
      return;
    }

    sendJson(res, 502, {
      status: 'error',
      code: 'API_UNAVAILABLE',
      message: 'Не удалось проверить доступность просмотра.',
      retryable: true,
    });
  }
}

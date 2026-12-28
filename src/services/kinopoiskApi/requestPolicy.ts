import { kinopoiskOperationLimit, type KinopoiskOperation, type ValidatedKinopoiskRequest } from './contract.ts';
import { KinopoiskError } from './errors.ts';

const WINDOW_MS = 1_000;
const REQUESTS_PER_SECOND = 25;
const MAX_ACTIVE_KEYS = 256;
const MAX_PENDING_PER_KEY = 32;
const MAX_PENDING_TOTAL = 128;
const MAX_RETRY_WAIT_MS = 1_000;
const MAX_QUEUE_WAIT_MS = 5_000;
const QUOTA_COOLDOWN_MS = 30_000;

interface RequestScope {
  starts: Array<{ time: number; operation: KinopoiskOperation }>;
  pending: Map<string, Promise<unknown>>;
  blockedUntil: number;
  blockedError?: KinopoiskError;
}

interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function releaseAt(starts: RequestScope['starts'], limit: number): number {
  return starts.length < limit ? 0 : starts[starts.length - limit].time + WINDOW_MS;
}

async function reserve(scope: RequestScope, operation: KinopoiskOperation, clock: Clock): Promise<void> {
  const deadline = clock.now() + MAX_QUEUE_WAIT_MS;
  for (;;) {
    const now = clock.now();
    if (now > deadline) throw new KinopoiskError({ code: 'overloaded' });
    if (scope.blockedError && scope.blockedUntil > now) {
      const remaining = scope.blockedUntil - now;
      if (
        scope.blockedError.code === 'rate_limited' &&
        remaining <= MAX_RETRY_WAIT_MS &&
        scope.blockedUntil <= deadline
      ) {
        await clock.sleep(Math.max(1, Math.ceil(remaining)));
        continue;
      }
      throw new KinopoiskError({
        code: scope.blockedError.code, status: scope.blockedError.status,
        retryAfterMs: remaining,
      });
    }
    scope.starts = scope.starts.filter(({ time }) => time > now - WINDOW_MS);
    const sameOperation = scope.starts.filter((entry) => entry.operation === operation);
    const allowedAt = Math.max(
      releaseAt(scope.starts, REQUESTS_PER_SECOND),
      releaseAt(sameOperation, kinopoiskOperationLimit(operation)),
    );
    if (allowedAt <= now) {
      scope.starts.push({ time: now, operation });
      return;
    }
    if (allowedAt > deadline) throw new KinopoiskError({ code: 'overloaded' });
    await clock.sleep(Math.max(1, Math.ceil(allowedAt - now)));
  }
}

function noteCooldown(scope: RequestScope, error: KinopoiskError, now: number): number {
  const delay = error.retryAfterMs ?? (error.code === 'rate_limited' ? WINDOW_MS : 250);
  if (error.code === 'rate_limited' || error.code === 'quota_exhausted') {
    const cooldown = error.code === 'quota_exhausted' ? Math.max(QUOTA_COOLDOWN_MS, delay) : delay;
    const until = now + cooldown;
    if (until >= scope.blockedUntil) {
      scope.blockedUntil = until;
      scope.blockedError = error;
    }
  }
  return delay;
}

function isRetryable(error: KinopoiskError): boolean {
  return error.code === 'rate_limited' || error.code === 'server_error' ||
    error.code === 'timeout' || error.code === 'network';
}

export function createKinopoiskRequestPolicy(clock: Clock = realClock) {
  const scopes = new Map<string, RequestScope>();
  let pendingTotal = 0;

  return async function schedule<T>(
    credentialScope: string,
    request: ValidatedKinopoiskRequest,
    send: () => Promise<T>,
    retry = true,
  ): Promise<T> {
    const now = clock.now();
    for (const [key, scope] of scopes) {
      if (scope.pending.size === 0 && scope.blockedUntil <= now &&
        scope.starts.every(({ time }) => time <= now - WINDOW_MS)) scopes.delete(key);
    }
    let scope = scopes.get(credentialScope);
    if (!scope) {
      if (scopes.size >= MAX_ACTIVE_KEYS || pendingTotal >= MAX_PENDING_TOTAL) {
        throw new KinopoiskError({ code: 'overloaded' });
      }
      scope = { starts: [], pending: new Map(), blockedUntil: 0 };
      scopes.set(credentialScope, scope);
    }

    // Each caller of a scheduler uses the same response type for a given request.
    const id = JSON.stringify([request.operation, request.id, request.query, retry]);
    const existing = scope.pending.get(id);
    if (existing) return existing as Promise<T>;
    if (scope.pending.size >= MAX_PENDING_PER_KEY || pendingTotal >= MAX_PENDING_TOTAL) {
      throw new KinopoiskError({ code: 'overloaded' });
    }
    const activeScope = scope;
    pendingTotal += 1;
    const pending = (async () => {
      for (let attempt = 0; ; attempt += 1) {
        await reserve(activeScope, request.operation, clock);
        try {
          return await send();
        } catch (error) {
          if (!(error instanceof KinopoiskError)) throw new KinopoiskError({ code: 'network' });
          const delay = noteCooldown(activeScope, error, clock.now());
          if (!retry || attempt > 0 || !isRetryable(error) || delay > MAX_RETRY_WAIT_MS) throw error;
          await clock.sleep(delay);
        }
      }
    })().finally(() => {
      activeScope.pending.delete(id);
      pendingTotal -= 1;
    });
    activeScope.pending.set(id, pending);
    return pending;
  };
}

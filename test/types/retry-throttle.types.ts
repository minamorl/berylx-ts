import { AsyncTask, RateLimiter, Task, type Retry, type Throttle } from '../../src/index.js';

interface Base {
  url: string;
}

const limiter = RateLimiter.of({ maxRequests: 5, intervalMs: 1000 });

// Retry and Throttle preserve input S and widened output R across then().
const fetchJson = AsyncTask.of<Base, Base & { body: string }>('fetch_json', async (focus) =>
  focus.put('body', '{}'),
);

const retried: Retry<Base, Base & { body: string }> = fetchJson.retry({
  attempts: 3,
  codes: ['rate_limited', 'timeout'],
  throttle: limiter,
});

const throttled: Throttle<Base, Base & { body: string }> = retried.throttle(limiter);

const parseBody = Task.of<Base & { body: string }, Base & { body: string; parsed: number }>(
  'parse',
  (focus) => focus.put('parsed', focus.at('body').get().length),
);

export const validPipeline = throttled.then(parseBody);

// Negative control 1: next step requiring a missing field must fail to type-check.
const needsOther = Task.of<Base & { missing: boolean }, Base & { missing: boolean }>(
  'needs_other',
  (focus) => focus.at('url').set('x'),
);
// @ts-expect-error missing is not in the output of throttled
export const badChain = throttled.then(needsOther);

// Negative control 2: invalid backoff preset must be rejected.
// @ts-expect-error 'unknown_backoff' is not a valid BackoffStrategy
export const badBackoff = fetchJson.retry({ attempts: 2, backoff: 'unknown_backoff' });

// Negative control 3: invalid stateMode must be rejected.
// @ts-expect-error 'reset' is not a valid RetryStateMode
export const badStateMode = fetchJson.retry({ attempts: 2, stateMode: 'reset' });

// Negative control 4: invalid limiter strategy must be rejected.
// @ts-expect-error 'drop' is not a valid ThrottleStrategy
export const badStrategy = RateLimiter.of({ maxConcurrent: 2, strategy: 'drop' });

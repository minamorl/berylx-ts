# Retry and throttling

Berylx models retries and throttling as first-class workflow combinators
(`.retry(...)` and `.throttle(...)`) as well as handler-level wrappers
(`EffectTree.withRetry`, `EffectTree.withRetryAsync`, `EffectTree.withThrottle`,
`EffectTree.withThrottleAsync`).

Because failed results carry the partial `Focus` reached before failing
(`Err<S>`), a retry does not lose context: a task can keep a pagination cursor,
store a server-supplied `Retry-After` delay, or accumulate partial progress and
continue on the next attempt.

## Node-level retry

Attach `.retry(...)` to any node (`Task`, `AsyncTask`, `Sequence`, `Parallel`,
`Branch`, `Rescue`, `Throttle`, or `Workflow`). The input and output state types
(`BerylxNode<S, R>`) pass straight through into `.then(...)`.

```ts
import { AsyncTask, EffectTree, RateLimiter } from "@minamorl/berylx";

interface ApiState {
  url: string;
  retryAfterMs: number | null;
  data: unknown;
}

const apiQuota = RateLimiter.of({ maxRequests: 5, intervalMs: 1000 });

const fetchResource = AsyncTask.of<ApiState, ApiState>(
  "fetch_resource",
  async (focus) => {
    const res = await fetch(focus.at("url").get());
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after") ?? 1) * 1000;
      return focus
        .at("retryAfterMs")
        .set(retryAfter)
        .reject("rate_limited", "HTTP 429");
    }
    if (res.status >= 500) {
      return focus.reject("upstream_error", `HTTP ${res.status}`);
    }
    if (!res.ok) {
      return focus.reject("http_error", `HTTP ${res.status}`);
    }
    return focus.at("data").set(await res.json());
  },
).retry({
  attempts: 4,
  backoff: "exponential_jitter",
  baseDelayMs: 100,
  maxDelayMs: 5000,
  codes: ["rate_limited", "upstream_error", "TypeError"],
  retryAfter: (_err, focus) => focus.at("retryAfterMs").get(),
  throttle: apiQuota,
});

const result = await EffectTree.runAsync(fetchResource, {
  url: "https://api.example.com/items",
  retryAfterMs: null,
  data: null,
});
```

### Options

| Option             | Default                      | Behavior                                                                                                     |
| ------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `attempts`         | _(required)_                 | Total tries including the initial run (`>= 1` integer). Shorthand: `.retry(3)`.                              |
| `backoff`          | `'exponential_jitter'`       | `'exponential_jitter'`, `'exponential'`, `'linear'`, `'fixed'`, `'none'`, or `(attempt, err, focus) => ms`.  |
| `baseDelayMs`      | `100`                        | Base delay in milliseconds.                                                                                  |
| `maxDelayMs`       | `undefined`                  | Caps delays from both `backoff` and `retryAfter`.                                                            |
| `codes`            | `undefined`                  | Only retry failures whose `error.code` is in this list.                                                      |
| `when`             | `undefined`                  | Custom predicate `(error, focus, attempt) => boolean`.                                                       |
| `fatal`            | `false`                      | Matches `Catch`: fatal `BerylxError` instances are not retried unless `fatal: true`.                         |
| `stateMode`        | `'carry'`                    | `'carry'` hands the reached partial `Focus` to the next attempt; `'rewind'` restarts from the entry `Focus`. |
| `retryAfter`       | `undefined`                  | Returns an explicit delay in ms (e.g. from `Retry-After`), or `null`/`undefined` to fall back to `backoff`.  |
| `throttle`         | `undefined`                  | Shared `RateLimiter` acquired before each attempt.                                                           |
| `onRetry`          | `undefined`                  | Observer receiving `{ attempt, maxAttempts, delayMs, error, focus }` before waiting.                         |
| `random` / `sleep` | `Math.random` / `setTimeout` | Injectable hooks for zero-wait deterministic tests.                                                          |

### Synchronous vs asynchronous execution

- Under `EffectTree.runAsync`, delays use `sleep` (default `setTimeout`) without
  blocking the event loop.
- Under synchronous `EffectTree.run`, retries succeed immediately when the
  computed delay is `0` (for example `backoff: 'none'`). Any positive delay
  throws an error pointing to `EffectTree.runAsync`.

## Shared throttling (`RateLimiter` and `.throttle()`)

`RateLimiter` combines a GCRA token bucket (`maxRequests` / `intervalMs` /
`burst`), minimum-interval pacing (`minIntervalMs`), and a concurrency semaphore
(`maxConcurrent`) with zero dependencies, working in both Node and
`@minamorl/berylx/browser`.

Pass the same `RateLimiter` instance to multiple tasks, `.par()` branches, or
`.retry({ throttle })` nodes to share one quota:

```ts
const limiter = RateLimiter.of({
  maxRequests: 10,
  intervalMs: 1000,
  maxConcurrent: 3,
});

const workflow = fetchA.throttle(limiter).par(fetchB.throttle(limiter));
```

Set `strategy: 'reject'` on the limiter or on `.throttle(limiter, { strategy: 'reject' })`
to fail immediately with `Err` code `'rate_limited'` and `error.metadata.retryAfterMs`
instead of waiting. This composes naturally inside `.retry({ codes: ['rate_limited'], ... })`.

## Handler-level wrappers, dry runs, and graphs

- **Handler wrappers**: `EffectTree.withRetry`, `EffectTree.withRetryAsync`,
  `EffectTree.withThrottle`, and `EffectTree.withThrottleAsync` attach policies
  across every task in an existing workflow without changing the workflow tree.
- **Dry runs**: `EffectTree.dryRun` enumerates wrapped nodes once without
  sleeping or consuming `RateLimiter` tokens.
- **Graphs**: `Graph.from(workflow).toDot()` and `.toMermaid()` render retry
  gates with `on error` back-edges and throttle gates.

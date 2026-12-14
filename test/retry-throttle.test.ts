import { describe, it, expect } from 'vitest';
import {
  AsyncTask,
  BerylxError,
  EffectTree,
  Err,
  Graph,
  Ok,
  RateLimiter,
  Retry,
  Root,
  Task,
  Throttle,
  berylx,
  type Clock,
} from '../src/index.js';

class FakeClock implements Clock {
  private ms: number;

  constructor(initialMs = 0) {
    this.ms = initialMs;
  }

  now(): Date {
    return new Date(this.ms);
  }

  advance(deltaMs: number): void {
    this.ms += deltaMs;
  }

  sleep = async (ms: number): Promise<void> => {
    this.slept.push(ms);
    this.advance(ms);
  };

  readonly slept: number[] = [];
}

describe('Retry and Throttle combinators', () => {
  it('retries a flaky async task with deterministic backoff and carries partial state by default', async () => {
    const clock = new FakeClock();
    interface SyncState {
      cursor: number;
      pages: number[];
      retryAfterMs?: number;
    }

    const fetchPages = AsyncTask.of<SyncState, SyncState>('fetch_pages', async (focus) => {
      const cursor = focus.at('cursor').get();
      const pages = [...focus.at('pages').get(), cursor];
      const next = focus.at('pages').set(pages).at('cursor').set(cursor + 1);
      if (cursor + 1 < 3) {
        return next.reject('timeout', 'upstream timed out');
      }
      return next;
    }).retry({
      attempts: 4,
      backoff: 'exponential',
      baseDelayMs: 50,
      codes: ['timeout'],
      sleep: clock.sleep,
    });

    const result = await EffectTree.runAsync(fetchPages, { cursor: 0, pages: [] });
    expect(result).toBeInstanceOf(Ok);
    expect(result.focus.toObject()).toEqual({ cursor: 3, pages: [0, 1, 2] });
    expect(clock.slept).toEqual([50, 100]);
  });

  it('supports rewind stateMode to avoid duplicate non-idempotent updates across retries', async () => {
    const clock = new FakeClock();
    let calls = 0;

    const build = AsyncTask.of<{ items: string[] }, { items: string[] }>('build', async (focus) => {
      calls += 1;
      const updated = focus.at('items').update((xs) => [...xs, 'item']);
      if (calls < 3) {
        return updated.reject('transient', 'try again');
      }
      return updated;
    }).retry({
      attempts: 4,
      backoff: 'fixed',
      baseDelayMs: 25,
      stateMode: 'rewind',
      sleep: clock.sleep,
    });

    const result = await EffectTree.runAsync(build, { items: [] });
    expect(result).toBeInstanceOf(Ok);
    expect(calls).toBe(3);
    expect(result.focus.toObject()).toEqual({ items: ['item'] });
    expect(clock.slept).toEqual([25, 25]);
  });

  it('skips non-matching error codes and fatal errors by default, with fatal opt-in', async () => {
    let calls = 0;
    const badRequest = Task.of<{ n: number }, { n: number }>('bad_request', (focus) => {
      calls += 1;
      return focus.reject('bad_request', 'invalid payload');
    }).retry({ attempts: 5, backoff: 'none', codes: ['timeout', 'rate_limited'] });

    const r1 = EffectTree.run(badRequest, { n: 0 });
    expect(r1).toBeInstanceOf(Err);
    expect(calls).toBe(1);
    expect((r1 as Err).code).toBe('bad_request');

    // Fatal error is not retried unless fatal: true
    let fatalCalls = 0;
    const fatalTask = Task.of<{ n: number }, { n: number }>('fatal_step', (focus) => {
      fatalCalls += 1;
      return new Err(focus, BerylxError.create('auth_revoked', 'revoked', { fatal: true }));
    });

    const r2 = EffectTree.run(fatalTask.retry({ attempts: 4, backoff: 'none' }), { n: 0 });
    expect(r2).toBeInstanceOf(Err);
    expect(fatalCalls).toBe(1);

    fatalCalls = 0;
    const r3 = EffectTree.run(fatalTask.retry({ attempts: 3, backoff: 'none', fatal: true }), { n: 0 });
    expect(r3).toBeInstanceOf(Err);
    expect(fatalCalls).toBe(3);
  });

  it('honors dynamic retryAfter (e.g. HTTP 429 Retry-After) and caps by maxDelayMs', async () => {
    const clock = new FakeClock();
    const observed: number[] = [];
    let attemptNum = 0;

    interface ApiState {
      retryAfterMs: number | null;
      body: string | null;
    }

    const fetchApi = AsyncTask.of<ApiState, ApiState>('fetch_api', async (focus) => {
      attemptNum += 1;
      if (attemptNum === 1) {
        return focus.at('retryAfterMs').set(500).reject('rate_limited', 'HTTP 429');
      }
      if (attemptNum === 2) {
        return focus.at('retryAfterMs').set(null).reject('service_unavailable', 'HTTP 503');
      }
      return focus.at('body').set('ok');
    }).retry({
      attempts: 4,
      backoff: 'linear',
      baseDelayMs: 40,
      maxDelayMs: 200,
      codes: ['rate_limited', 'service_unavailable'],
      retryAfter: (_err, focus) => focus.at('retryAfterMs').get(),
      sleep: clock.sleep,
      onRetry: (info) => observed.push(info.delayMs),
    });

    const result = await EffectTree.runAsync(fetchApi, { retryAfterMs: null, body: null });
    expect(result).toBeInstanceOf(Ok);
    expect(result.focus.toObject()).toEqual({ retryAfterMs: null, body: 'ok' });
    // Attempt 1 retryAfter=500 capped to 200; Attempt 2 retryAfter=null -> linear 40 * 2 = 80
    expect(clock.slept).toEqual([200, 80]);
    expect(observed).toEqual([200, 80]);
  });

  it('supports exponential_jitter with deterministic random and custom backoff function', async () => {
    const clock = new FakeClock();
    const alwaysFail = AsyncTask.of<{ n: number }, { n: number }>('fail', async (focus) =>
      focus.reject('err', 'boom'),
    );

    // random() = 0.5 -> factor = 0.5 + 0.5 = 1.0
    const jittered = alwaysFail.retry({
      attempts: 4,
      backoff: 'exponential_jitter',
      baseDelayMs: 10,
      maxDelayMs: 30,
      random: () => 0.5,
      sleep: clock.sleep,
    });
    const r1 = await EffectTree.runAsync(jittered, { n: 0 });
    expect(r1).toBeInstanceOf(Err);
    expect(clock.slept).toEqual([10, 20, 30]);

    const clock2 = new FakeClock();
    const custom = alwaysFail.retry({
      attempts: 3,
      backoff: (attempt) => attempt * 7,
      sleep: clock2.sleep,
    });
    await EffectTree.runAsync(custom, { n: 0 });
    expect(clock2.slept).toEqual([7, 14]);
  });

  it('gates calls with a shared GCRA RateLimiter in both reject and wait modes', async () => {
    const clock = new FakeClock(1000);
    const limiter = RateLimiter.of({
      maxRequests: 2,
      intervalMs: 100,
      strategy: 'reject',
      clock,
    });

    const call = Task.of<{ count: number }, { count: number }>('call', (focus) =>
      focus.at('count').update((n) => n + 1),
    ).throttle(limiter);

    expect(EffectTree.run(call, { count: 0 })).toBeInstanceOf(Ok);
    expect(EffectTree.run(call, { count: 1 })).toBeInstanceOf(Ok);

    const limited = EffectTree.run(call, { count: 2 });
    expect(limited).toBeInstanceOf(Err);
    expect((limited as Err).code).toBe('rate_limited');
    expect((limited as Err).failedNode).toBe('throttle');
    expect((limited as Err).error.metadata.retryAfterMs).toBe(50);

    // Advance 50ms -> 1 token refilled
    clock.advance(50);
    expect(EffectTree.run(call, { count: 2 })).toBeInstanceOf(Ok);

    // Wait mode paces seamlessly with FakeClock
    const waitClock = new FakeClock(0);
    const waiter = RateLimiter.of({
      maxRequests: 2,
      intervalMs: 100,
      burst: 1,
      clock: waitClock,
      sleep: waitClock.sleep,
    });
    const paced = AsyncTask.of<{ n: number }, { n: number }>('paced', async (focus) =>
      focus.at('n').update((n) => n + 1),
    ).throttle(waiter);

    await EffectTree.runAsync(paced, { n: 0 });
    await EffectTree.runAsync(paced, { n: 1 });
    await EffectTree.runAsync(paced, { n: 2 });
    expect(waitClock.slept).toEqual([50, 50]);
  });

  it('shares a concurrency semaphore across parallel branches and releases on failure', async () => {
    const limiter = RateLimiter.of({ maxConcurrent: 2 });
    let active = 0;
    let peak = 0;

    const makeBranch = (key: 'a' | 'b' | 'c' | 'd') =>
      AsyncTask.of<Record<string, number>, Record<string, number>>(`branch_${key}`, async (focus) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        return focus.at(key).set(1);
      }).throttle(limiter);

    const wf = makeBranch('a').par(makeBranch('b')).par(makeBranch('c')).par(makeBranch('d'));
    const result = await EffectTree.runAsync(wf, { a: 0, b: 0, c: 0, d: 0 });
    expect(result).toBeInstanceOf(Ok);
    expect(result.focus.toObject()).toEqual({ a: 1, b: 1, c: 1, d: 1 });
    expect(peak).toBeLessThanOrEqual(2);
    expect(limiter.snapshot().inFlight).toBe(0);

    // Failing task also releases its concurrency slot
    const failBranch = AsyncTask.of<{ x: number }, { x: number }>('fail', async (focus) =>
      focus.reject('boom', 'fail'),
    ).throttle(limiter);
    const errRes = await EffectTree.runAsync(failBranch, { x: 0 });
    expect(errRes).toBeInstanceOf(Err);
    expect(limiter.snapshot().inFlight).toBe(0);
  });

  it('composes throttle(reject) inside retry using metadata.retryAfterMs', async () => {
    const clock = new FakeClock(0);
    const limiter = RateLimiter.of({
      maxRequests: 1,
      intervalMs: 100,
      strategy: 'reject',
      clock,
    });

    const api = AsyncTask.of<{ count: number }, { count: number }>('api', async (focus) =>
      focus.at('count').update((n) => n + 1),
    )
      .throttle(limiter)
      .retry({
        attempts: 3,
        codes: ['rate_limited'],
        retryAfter: (err) =>
          typeof err.metadata.retryAfterMs === 'number' ? err.metadata.retryAfterMs : undefined,
        sleep: clock.sleep,
      });

    const first = await EffectTree.runAsync(api, { count: 0 });
    expect(first).toBeInstanceOf(Ok);
    expect(clock.slept).toEqual([]);

    // Second immediate call gets rate_limited (retryAfterMs: 100), retries after 100ms, succeeds.
    const second = await EffectTree.runAsync(api, { count: 1 });
    expect(second).toBeInstanceOf(Ok);
    expect(second.focus.toObject()).toEqual({ count: 2 });
    expect(clock.slept).toEqual([100]);
  });

  it('gates every retry attempt when throttle is passed in RetryOptions', async () => {
    const clock = new FakeClock(0);
    const limiter = RateLimiter.of({
      minIntervalMs: 30,
      clock,
      sleep: clock.sleep,
    });
    let calls = 0;

    const flaky = AsyncTask.of<{ n: number }, { n: number }>('flaky', async (focus) => {
      calls += 1;
      if (calls < 3) {
        return focus.reject('transient', 'again');
      }
      return focus.at('n').set(calls);
    }).retry({
      attempts: 3,
      backoff: 'none',
      throttle: limiter,
      sleep: clock.sleep,
    });

    const res = await EffectTree.runAsync(flaky, { n: 0 });
    expect(res).toBeInstanceOf(Ok);
    expect(res.focus.toObject()).toEqual({ n: 3 });
    expect(clock.slept).toEqual([30, 30]);
  });

  it('supports handler-level EffectTree.withRetry / withRetryAsync / withThrottle / withThrottleAsync', async () => {
    const b = berylx<{ tries: number }>();
    const flaky = b.task('flaky', (focus) => {
      const next = focus.at('tries').update((n) => n + 1);
      return next.at('tries').get() < 3 ? next.reject('transient', 'wait') : next;
    });

    const syncResult = EffectTree.run(
      flaky,
      { tries: 0 },
      EffectTree.withRetry({ attempts: 4, backoff: 'none', codes: ['transient'] }),
    );
    expect(syncResult).toBeInstanceOf(Ok);
    expect(syncResult.focus.toObject()).toEqual({ tries: 3 });

    const clock = new FakeClock(0);
    const asyncResult = await EffectTree.runAsync(
      flaky,
      { tries: 0 },
      EffectTree.withRetryAsync({
        attempts: 4,
        backoff: 'fixed',
        baseDelayMs: 20,
        sleep: clock.sleep,
      }),
    );
    expect(asyncResult).toBeInstanceOf(Ok);
    expect(clock.slept).toEqual([20, 20]);

    const rejectLimiter = RateLimiter.of({
      maxRequests: 1,
      intervalMs: 1000,
      strategy: 'reject',
      clock,
    });
    const seq = b
      .task('first', (f) => f.at('tries').update((n) => n + 1))
      .then(b.task('second', (f) => f.at('tries').update((n) => n + 1)));
    const throttledRes = EffectTree.run(seq, { tries: 0 }, EffectTree.withThrottle(rejectLimiter));
    expect(throttledRes).toBeInstanceOf(Err);
    expect((throttledRes as Err).code).toBe('rate_limited');
    expect((throttledRes as Err).failedNode).toBe('second');
    expect(throttledRes.focus.toObject()).toEqual({ tries: 1 });
  });

  it('rejects synchronous runs that require waiting instead of blocking the event loop', () => {
    const failing = Task.of<{ n: number }, { n: number }>('fail', (f) => f.reject('e', 'err')).retry(
      { attempts: 2, backoff: 'fixed', baseDelayMs: 10 },
    );
    expect(() => EffectTree.run(failing, { n: 0 })).toThrow(/EffectTree\.runAsync/);

    const clock = new FakeClock(0);
    const limiter = RateLimiter.of({ maxRequests: 1, intervalMs: 100, clock });
    const gated = Task.of<{ n: number }, { n: number }>('hit', (f) => f).throttle(limiter);
    expect(EffectTree.run(gated, { n: 0 })).toBeInstanceOf(Ok);
    expect(() => EffectTree.run(gated, { n: 0 })).toThrow(/EffectTree\.runAsync/);
  });

  it('dryRun skips retry delays and never consumes RateLimiter quota; Graph renders both', () => {
    const clock = new FakeClock(0);
    const limiter = RateLimiter.of({
      maxRequests: 1,
      intervalMs: 60_000,
      strategy: 'reject',
      clock,
    });
    const wf = Task.of<{ n: number }, { n: number }>('prepare', (f) => f)
      .then(
        AsyncTask.of<{ n: number }, { n: number }>('fetch', async () => {
          throw new Error('must not run');
        })
          .throttle(limiter)
          .retry(3),
      )
      .then(Task.of<{ n: number }, { n: number }>('save', (f) => f));

    const dry = EffectTree.dryRun(wf, { n: 0 });
    expect(dry.steps).toEqual(['prepare', 'fetch', 'save']);
    expect(dry.result).toBeInstanceOf(Ok);
    // Dry run must leave the limiter's single token untouched.
    expect(limiter.tryAcquire().ok).toBe(true);

    const graph = Graph.from(wf);
    expect(graph.nodes()).toEqual(['prepare', 'fetch', 'save']);
    const dot = graph.toDot();
    expect(dot).toContain('retry (x3)');
    expect(dot).toContain('throttle');
    expect(dot).toContain('label="on error"');
    const mermaid = graph.toMermaid();
    expect(mermaid).toContain('retry (x3)');
    expect(mermaid).toContain('throttle');
    expect(mermaid).toContain('-->|on error|');
  });

  it('integrates with Root commits and validates invalid options eagerly', () => {
    const b = berylx<{ n: number }>();
    let tries = 0;
    const step = b
      .task('step', (f) => {
        tries += 1;
        return tries < 2 ? f.reject('transient', 'once') : f.at('n').set(42);
      })
      .retry({ attempts: 3, backoff: 'none' });

    const root = b.root({ n: 0 });
    const res = root.pipe(step);
    expect(res).toBeInstanceOf(Ok);
    expect(root.state()).toEqual({ n: 42 });

    expect(() => new Retry(step, { attempts: 0 })).toThrow(RangeError);
    expect(() => new Retry(step, { attempts: 1.5 })).toThrow(RangeError);
    expect(() => RateLimiter.of({})).toThrow(RangeError);
    expect(() => RateLimiter.of({ maxRequests: 2 })).toThrow(RangeError);
    expect(() => RateLimiter.of({ maxConcurrent: 0 })).toThrow(RangeError);
    expect(() => new Throttle(step, {} as RateLimiter)).toThrow(TypeError);
  });
});

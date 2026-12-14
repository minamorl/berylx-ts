// Shared rate limiting (GCRA token bucket + minimum interval + concurrency
// semaphore) and the Throttle workflow combinator. Platform-neutral so both
// Node and @minamorl/berylx/browser share the exact same implementation.

import type { Clock } from './timeline.js';
import type { Result } from './result.js';
import type { BerylxNode, NamedNode } from './node.js';
import type { RescueHandlerBlock } from './rescue.js';
import type { RetryInput, Retry } from './retry.js';
import { Sequence } from './sequence.js';
import { Parallel } from './parallel.js';
import { EffectTree } from './effect-tree/index.js';
import { Graph } from './graph.js';

export type ThrottleStrategy = 'wait' | 'reject';

export type SleepFn = (ms: number) => Promise<void>;

export interface RateLimiterOptions {
  /** Maximum executions allowed per intervalMs (positive integer). */
  maxRequests?: number;
  /** Refill window in milliseconds for maxRequests (positive finite number). */
  intervalMs?: number;
  /** Initial / maximum burst capacity (positive integer, defaults to maxRequests). */
  burst?: number;
  /** Minimum spacing in milliseconds between consecutive starts (>= 0). */
  minIntervalMs?: number;
  /** Maximum number of simultaneous executions across all callers (positive integer). */
  maxConcurrent?: number;
  /** Wait for capacity or fail immediately with code "rate_limited" (default: 'wait'). */
  strategy?: ThrottleStrategy;
  /** Optional deterministic clock (compatible with Timeline Clock). */
  clock?: Clock;
  /** Optional async delay function for deterministic testing (default: setTimeout). */
  sleep?: SleepFn;
}

export interface RateLimiterSnapshot {
  readonly inFlight: number;
  readonly pending: number;
  readonly strategy: ThrottleStrategy;
}

export type AcquireResult =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly retryAfterMs: number };

export interface ThrottleOptions {
  /** Optional node name recorded in traces on rate-limit rejection (default: 'throttle'). */
  name?: string;
  /** Override the limiter's default strategy for this node. */
  strategy?: ThrottleStrategy;
}

interface RateSpec {
  readonly emissionIntervalMs: number;
  readonly burstOffsetMs: number;
}

function defaultSleep(ms: number): Promise<void> {
  const timer = (
    globalThis as { setTimeout?: (cb: () => void, delay: number) => unknown }
  ).setTimeout;
  if (typeof timer !== 'function') {
    throw new Error('Global setTimeout is unavailable; supply a custom sleep function');
  }
  return new Promise((resolve) => {
    timer(resolve, ms);
  });
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive integer`);
  }
}

function assertPositiveFinite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number`);
  }
}

function assertNonNegativeFinite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative finite number`);
  }
}

/**
 * Shareable, zero-dependency rate limiter combining a GCRA token bucket,
 * minimum-interval pacing, and a concurrency semaphore. Pass one instance to
 * multiple tasks, parallel branches, or retries to share a single quota.
 */
export class RateLimiter {
  readonly strategy: ThrottleStrategy;
  private readonly rateSpec: RateSpec | null;
  private readonly minIntervalMs: number | null;
  private readonly maxConcurrent: number | null;
  private readonly clock: Clock | null;
  private readonly sleepFn: SleepFn;

  private tatMs: number | null = null;
  private nextAllowedAtMs: number | null = null;
  private inFlight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(options: RateLimiterOptions) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('RateLimiter requires an options object');
    }

    const hasRate = options.maxRequests !== undefined || options.intervalMs !== undefined;
    if (hasRate) {
      if (options.maxRequests === undefined || options.intervalMs === undefined) {
        throw new RangeError('maxRequests and intervalMs must be provided together');
      }
      assertPositiveInt(options.maxRequests, 'maxRequests');
      assertPositiveFinite(options.intervalMs, 'intervalMs');
      const burst = options.burst ?? options.maxRequests;
      assertPositiveInt(burst, 'burst');
      const emissionIntervalMs = options.intervalMs / options.maxRequests;
      this.rateSpec = {
        emissionIntervalMs,
        burstOffsetMs: emissionIntervalMs * (burst - 1),
      };
    } else {
      if (options.burst !== undefined) {
        throw new RangeError('burst requires maxRequests and intervalMs');
      }
      this.rateSpec = null;
    }

    if (options.minIntervalMs !== undefined) {
      assertNonNegativeFinite(options.minIntervalMs, 'minIntervalMs');
      this.minIntervalMs = options.minIntervalMs;
    } else {
      this.minIntervalMs = null;
    }

    if (options.maxConcurrent !== undefined) {
      assertPositiveInt(options.maxConcurrent, 'maxConcurrent');
      this.maxConcurrent = options.maxConcurrent;
    } else {
      this.maxConcurrent = null;
    }

    if (this.rateSpec === null && this.minIntervalMs === null && this.maxConcurrent === null) {
      throw new RangeError(
        'RateLimiter requires at least one of maxRequests/intervalMs, minIntervalMs, or maxConcurrent',
      );
    }

    const strategy = options.strategy ?? 'wait';
    if (strategy !== 'wait' && strategy !== 'reject') {
      throw new RangeError(`strategy must be "wait" or "reject", got ${String(strategy)}`);
    }
    this.strategy = strategy;
    this.clock = options.clock ?? null;
    this.sleepFn = options.sleep ?? defaultSleep;
  }

  static of(options: RateLimiterOptions): RateLimiter {
    return new RateLimiter(options);
  }

  /** Inspect live concurrency and queue counts. */
  snapshot(): RateLimiterSnapshot {
    return {
      inFlight: this.inFlight,
      pending: this.waiters.length,
      strategy: this.strategy,
    };
  }

  /** Attempt to acquire capacity immediately without waiting. */
  tryAcquire(): AcquireResult {
    const now = this.nowMs();
    const concurrencyFull = this.maxConcurrent !== null && this.inFlight >= this.maxConcurrent;
    const waitMs = this.computeTimeWaitMs(now);

    if (!concurrencyFull && waitMs <= 0) {
      return { ok: true, release: this.commitGrant(now) };
    }
    return { ok: false, retryAfterMs: Math.max(0, Math.ceil(waitMs)) };
  }

  /**
   * Acquire capacity asynchronously. Waits until granted under 'wait', or
   * returns `{ ok: false, retryAfterMs }` immediately under 'reject'.
   */
  async acquire(strategyOverride?: ThrottleStrategy): Promise<AcquireResult> {
    const strategy = strategyOverride ?? this.strategy;
    for (;;) {
      const now = this.nowMs();
      const concurrencyFull = this.maxConcurrent !== null && this.inFlight >= this.maxConcurrent;
      const waitMs = this.computeTimeWaitMs(now);

      if (!concurrencyFull && waitMs <= 0) {
        return { ok: true, release: this.commitGrant(now) };
      }
      if (strategy === 'reject') {
        return { ok: false, retryAfterMs: Math.max(0, Math.ceil(waitMs)) };
      }

      if (concurrencyFull) {
        await this.waitForSlot();
      } else {
        await this.sleepFn(Math.max(1, Math.ceil(waitMs)));
      }
    }
  }

  private nowMs(): number {
    return this.clock ? this.clock.now().getTime() : Date.now();
  }

  private computeTimeWaitMs(now: number): number {
    let waitMs = 0;
    if (this.minIntervalMs !== null && this.nextAllowedAtMs !== null && this.nextAllowedAtMs > now) {
      waitMs = Math.max(waitMs, this.nextAllowedAtMs - now);
    }
    if (this.rateSpec !== null) {
      const tat = this.tatMs === null ? now : Math.max(this.tatMs, now);
      const horizon = now + this.rateSpec.burstOffsetMs;
      if (tat > horizon) {
        waitMs = Math.max(waitMs, tat - horizon);
      }
    }
    return waitMs;
  }

  private commitGrant(now: number): () => void {
    if (this.rateSpec !== null) {
      const tat = this.tatMs === null ? now : Math.max(this.tatMs, now);
      this.tatMs = tat + this.rateSpec.emissionIntervalMs;
    }
    if (this.minIntervalMs !== null) {
      this.nextAllowedAtMs = now + this.minIntervalMs;
    }
    if (this.maxConcurrent === null) {
      return () => {};
    }
    this.inFlight += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.inFlight = Math.max(0, this.inFlight - 1);
      const next = this.waiters.shift();
      if (next) {
        next();
      }
    };
  }

  private waitForSlot(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
}

/**
 * Gates a workflow node behind a shared RateLimiter. Preserves the wrapped
 * node's input S and output R types.
 */
export class Throttle<S = any, R = S> implements BerylxNode<S, R> {
  readonly name: string;
  readonly body: BerylxNode<S, R>;
  readonly limiter: RateLimiter;
  readonly strategy: ThrottleStrategy;

  constructor(body: BerylxNode<S, R>, limiter: RateLimiter, options: ThrottleOptions = {}) {
    if (!(limiter instanceof RateLimiter)) {
      throw new TypeError('Throttle requires a RateLimiter instance');
    }
    const strategy = options.strategy ?? limiter.strategy;
    if (strategy !== 'wait' && strategy !== 'reject') {
      throw new RangeError(`strategy must be "wait" or "reject", got ${String(strategy)}`);
    }
    this.name = options.name ? String(options.name) : 'throttle';
    this.body = body;
    this.limiter = limiter;
    this.strategy = strategy;
  }

  static of<S, R>(
    body: BerylxNode<S, R>,
    limiter: RateLimiter,
    options?: ThrottleOptions,
  ): Throttle<S, R> {
    return new Throttle<S, R>(body, limiter, options);
  }

  then<T>(other: BerylxNode<R, T>): Sequence<S, T> {
    return new Sequence<S, T>([this, other]);
  }

  par<T>(other: BerylxNode<S, T>): Parallel<S, R & T, 'merge', R | T> {
    return new Parallel<S, R & T, 'merge', R | T>([this, other]);
  }

  rescueWith<H = R>(
    handler: BerylxNode<S, H> | null,
    name?: string | null,
    block?: RescueHandlerBlock<S, H>,
  ): BerylxNode<S, R | H> {
    return Sequence.buildRescue<S, R, H>(this, handler, name, block);
  }

  retry(options: RetryInput<S>): Retry<S, R> {
    return RetryClass.of(this, options);
  }

  throttle(limiter: RateLimiter, options?: ThrottleOptions): Throttle<S, R> {
    return new Throttle<S, R>(this, limiter, options);
  }

  call(focus: unknown): Result<R> {
    return EffectTree.run(this, focus) as Result<R>;
  }

  compile(): Graph {
    return Graph.from(this);
  }

  nodes(): NamedNode[] {
    return this.body.nodes();
  }
}

import { Retry as RetryClass } from './retry.js';

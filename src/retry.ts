// Composable node-level Retry combinator with backoff strategies, error
// filtering, dynamic Retry-After delays, carry/rewind state modes, and
// optional per-attempt throttling.

import type { BerylxError } from './error.js';
import type { Focus } from './focus.js';
import type { Result } from './result.js';
import type { BerylxNode, NamedNode } from './node.js';
import type { RescueHandlerBlock } from './rescue.js';
import { Sequence } from './sequence.js';
import { Parallel } from './parallel.js';
import { EffectTree } from './effect-tree/index.js';
import { Graph } from './graph.js';
import {
  RateLimiter,
  Throttle,
  type SleepFn,
  type ThrottleOptions,
  type ThrottleStrategy,
} from './throttle.js';

export type BackoffPreset = 'exponential_jitter' | 'exponential' | 'linear' | 'fixed' | 'none';

export type BackoffFn<S = any> = (
  attempt: number,
  error: BerylxError,
  focus: Focus<S, []>,
) => number;

export type BackoffStrategy<S = any> = BackoffPreset | BackoffFn<S>;

/**
 * How state flows into the next retry attempt:
 * - 'carry' (default): pass the partial state reached by the failed attempt.
 * - 'rewind': restart from the state supplied when entering the Retry node.
 */
export type RetryStateMode = 'carry' | 'rewind';

export interface RetryAttemptInfo<S = any> {
  /** 1-indexed retry number (`1` is the first retry after the initial failure). */
  readonly attempt: number;
  /** Maximum total attempts configured on the policy. */
  readonly maxAttempts: number;
  /** Delay in milliseconds before the next attempt runs. */
  readonly delayMs: number;
  /** Structured error from the failed attempt. */
  readonly error: BerylxError;
  /** Partial state reached by the failed attempt. */
  readonly focus: Focus<S, []>;
}

export interface RetryOptions<S = any> {
  /** Total attempts including the initial try (positive integer; 1 means no retries). */
  attempts: number;
  /** Delay schedule between attempts (default: 'exponential_jitter'). */
  backoff?: BackoffStrategy<S>;
  /** Base delay in milliseconds (default: 100). */
  baseDelayMs?: number;
  /** Maximum delay cap in milliseconds applied to both backoff and retryAfter. */
  maxDelayMs?: number;
  /** Retry only when error.code is included in this list. */
  codes?: readonly string[];
  /** Custom predicate deciding whether a failure should be retried. */
  when?: (error: BerylxError, focus: Focus<S, []>, attempt: number) => boolean;
  /** Whether fatal errors may be retried (default: false, matching Catch). */
  fatal?: boolean;
  /** Carry reached failure state or rewind to entry state (default: 'carry'). */
  stateMode?: RetryStateMode;
  /**
   * Compute a dynamic wait (for example from an HTTP Retry-After header or
   * error.metadata.retryAfterMs). Return null/undefined to fall back to backoff.
   */
  retryAfter?: (
    error: BerylxError,
    focus: Focus<S, []>,
    attempt: number,
  ) => number | null | undefined;
  /** Optional shared RateLimiter acquired before each attempt. */
  throttle?: RateLimiter;
  /** Override throttle strategy when throttle is supplied. */
  throttleStrategy?: ThrottleStrategy;
  /** Optional RNG in [0, 1) for deterministic jitter tests (default: Math.random). */
  random?: () => number;
  /** Optional async delay function for deterministic tests (default: setTimeout). */
  sleep?: SleepFn;
  /** Observer called before waiting for each retry attempt. */
  onRetry?: (info: RetryAttemptInfo<S>) => void;
}

/** Either a total attempt count or a full RetryOptions object. */
export type RetryInput<S = any> = number | RetryOptions<S>;

export interface NormalizedRetryPolicy<S = any> {
  readonly attempts: number;
  readonly backoff: BackoffStrategy<S>;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number | undefined;
  readonly codes: readonly string[] | null;
  readonly when: ((error: BerylxError, focus: Focus<S, []>, attempt: number) => boolean) | null;
  readonly fatal: boolean;
  readonly stateMode: RetryStateMode;
  readonly retryAfter:
    | ((error: BerylxError, focus: Focus<S, []>, attempt: number) => number | null | undefined)
    | null;
  readonly throttle: RateLimiter | null;
  readonly throttleStrategy: ThrottleStrategy | undefined;
  readonly random: () => number;
  readonly sleep: SleepFn;
  readonly onRetry: ((info: RetryAttemptInfo<S>) => void) | null;
}

const VALID_BACKOFFS: readonly BackoffPreset[] = [
  'exponential_jitter',
  'exponential',
  'linear',
  'fixed',
  'none',
];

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

/** Validate and normalize RetryInput into an immutable policy object. */
export function normalizeRetryOptions<S>(input: RetryInput<S>): NormalizedRetryPolicy<S> {
  const opts: RetryOptions<S> = typeof input === 'number' ? { attempts: input } : input;
  if (!opts || typeof opts !== 'object') {
    throw new TypeError('retry requires a positive attempt count or RetryOptions object');
  }
  if (!Number.isInteger(opts.attempts) || opts.attempts < 1) {
    throw new RangeError('attempts must be a positive integer');
  }

  const backoff: BackoffStrategy<S> = opts.backoff ?? 'exponential_jitter';
  if (typeof backoff !== 'function' && !VALID_BACKOFFS.includes(backoff)) {
    throw new RangeError(`invalid backoff strategy: ${String(backoff)}`);
  }

  const baseDelayMs = opts.baseDelayMs ?? 100;
  if (typeof baseDelayMs !== 'number' || !Number.isFinite(baseDelayMs) || baseDelayMs < 0) {
    throw new RangeError('baseDelayMs must be a non-negative finite number');
  }

  const maxDelayMs = opts.maxDelayMs;
  if (
    maxDelayMs !== undefined &&
    (typeof maxDelayMs !== 'number' || !Number.isFinite(maxDelayMs) || maxDelayMs < 0)
  ) {
    throw new RangeError('maxDelayMs must be a non-negative finite number');
  }

  const stateMode: RetryStateMode = opts.stateMode ?? 'carry';
  if (stateMode !== 'carry' && stateMode !== 'rewind') {
    throw new RangeError(`stateMode must be "carry" or "rewind", got ${String(stateMode)}`);
  }

  if (opts.throttle !== undefined && !(opts.throttle instanceof RateLimiter)) {
    throw new TypeError('retry throttle must be a RateLimiter instance');
  }

  if (
    opts.throttleStrategy !== undefined &&
    opts.throttleStrategy !== 'wait' &&
    opts.throttleStrategy !== 'reject'
  ) {
    throw new RangeError(
      `throttleStrategy must be "wait" or "reject", got ${String(opts.throttleStrategy)}`,
    );
  }

  return Object.freeze({
    attempts: opts.attempts,
    backoff,
    baseDelayMs,
    maxDelayMs,
    codes: opts.codes ? Object.freeze([...opts.codes]) : null,
    when: opts.when ?? null,
    fatal: opts.fatal ?? false,
    stateMode,
    retryAfter: opts.retryAfter ?? null,
    throttle: opts.throttle ?? null,
    throttleStrategy: opts.throttleStrategy,
    random: opts.random ?? Math.random,
    sleep: opts.sleep ?? defaultSleep,
    onRetry: opts.onRetry ?? null,
  });
}

/** Decide whether a failure matches a normalized retry policy. */
export function shouldRetryError<S>(
  policy: NormalizedRetryPolicy<S>,
  error: BerylxError,
  focus: Focus<S, []>,
  attempt: number,
): boolean {
  if (error.fatal() && !policy.fatal) {
    return false;
  }
  if (policy.codes !== null && !policy.codes.includes(error.code)) {
    return false;
  }
  if (policy.when !== null && !policy.when(error, focus, attempt)) {
    return false;
  }
  return true;
}

/** Compute the delay in milliseconds before retry number `attempt` (1-indexed). */
export function computeRetryDelayMs<S>(
  policy: NormalizedRetryPolicy<S>,
  error: BerylxError,
  focus: Focus<S, []>,
  attempt: number,
): number {
  let delay: number | null = null;
  if (policy.retryAfter !== null) {
    const hint = policy.retryAfter(error, focus, attempt);
    if (typeof hint === 'number' && Number.isFinite(hint) && hint >= 0) {
      delay = hint;
    }
  }

  if (delay === null) {
    if (typeof policy.backoff === 'function') {
      const custom = policy.backoff(attempt, error, focus);
      delay = typeof custom === 'number' && Number.isFinite(custom) && custom > 0 ? custom : 0;
    } else {
      switch (policy.backoff) {
        case 'none':
          delay = 0;
          break;
        case 'fixed':
          delay = policy.baseDelayMs;
          break;
        case 'linear':
          delay = policy.baseDelayMs * attempt;
          break;
        case 'exponential':
          delay = policy.baseDelayMs * Math.pow(2, attempt - 1);
          break;
        case 'exponential_jitter': {
          const stepped = policy.baseDelayMs * Math.pow(2, attempt - 1);
          const capped =
            policy.maxDelayMs !== undefined ? Math.min(stepped, policy.maxDelayMs) : stepped;
          const rand = Math.min(1, Math.max(0, policy.random()));
          delay = capped * (0.5 + rand);
          break;
        }
      }
    }
  }

  if (policy.maxDelayMs !== undefined) {
    delay = Math.min(delay, policy.maxDelayMs);
  }
  return Math.max(0, delay);
}

/**
 * Retries a workflow node on qualifying Err results. Preserves the wrapped
 * node's input S and output R types.
 */
export class Retry<S = any, R = S> implements BerylxNode<S, R> {
  readonly body: BerylxNode<S, R>;
  readonly policy: NormalizedRetryPolicy<S>;

  constructor(body: BerylxNode<S, R>, options: RetryInput<S>) {
    this.body = body;
    this.policy = normalizeRetryOptions(options);
  }

  static of<S, R>(body: BerylxNode<S, R>, options: RetryInput<S>): Retry<S, R> {
    return new Retry<S, R>(body, options);
  }

  get attempts(): number {
    return this.policy.attempts;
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
    return new Retry<S, R>(this, options);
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

// Combinator interpreters supply berylx semantics: short-circuiting, merging,
// recovery, and error context. Darkcore.bind only joins the effect-tree structure.

import * as Darkcore from '../darkcore/browser.js';
import { ResultOps, Ok, Err, type Result } from '../result.js';
import { BerylxError } from '../error.js';
import { Focus } from '../focus.js';
import { Parallel } from '../parallel.js';
import type { BerylxNode } from '../node.js';
import type { Branch, Predicate } from '../branch.js';
import type { Rescue, RescueHandler, Catch } from '../rescue.js';
import { RescueBlock } from '../rescue.js';
import {
  computeRetryDelayMs,
  shouldRetryError,
  type NormalizedRetryPolicy,
  type Retry,
} from '../retry.js';
import type { RateLimiter, Throttle, ThrottleStrategy } from '../throttle.js';
import { runSubtree, RECOVER, type DryRun } from './index.js';
import type { Reducer } from '../merge.js';
import { Perform } from '../perform.js';
import { ControlSignal } from '../control-signal.js';
import { decodeResult } from './payload.js';

/**
 * Run branches in declaration order in this synchronous interpreter. onErr is
 * carried in the node payload and selects failure handling after branches finish.
 */
export function runParallel(node: Parallel, focus: Focus, handlers: Darkcore.HandlerMap): Result {
  const branchResults: Result[] = [];
  const thrown: unknown[] = [];
  // Before worker limits existed, nested Parallel nodes were flattened on
  // construction. Preserve that behavior for synchronous interpretation.
  const flatten = (branches: readonly BerylxNode[]): BerylxNode[] =>
    branches.flatMap((branch) => branch instanceof Parallel ? flatten(branch.branches) : [branch]);
  for (const branch of flatten(node.branches)) {
    try {
      branchResults.push(runSubtree(branch, focus, handlers));
    } catch (error) {
      thrown.push(error);
    }
  }
  if (thrown.length > 0) {
    throw thrown[0];
  }
  const failures = branchResults.filter((r): r is Err => r instanceof Err);

  if (failures.length > 0) {
    return parallelHandleFailures(node, focus, failures);
  }

  const merged = parallelMerge(node, focus, branchResults);
  if (merged instanceof Err) {
    return merged;
  }
  return ResultOps.ok(merged);
}

/** Return the first Err or collect every failure in parallelErrors, according to onErr. */
export function parallelHandleFailures(node: Parallel, focus: Focus, failures: Err[]): Result {
  if (node.onErr === 'short_circuit') {
    return failures[0];
  }
  return parallelError(focus, failures);
}

/** Merge branch focus values; convert reducer errors to Err and rethrow control signals. */
export function parallelMerge(node: Parallel, focus: Focus, branchResults: Result[]): Focus | Err {
  try {
    return branchResults
      .map((r) => (r as Ok).focus)
      .reduce<Focus>(
        (acc, branchFocus) => parallelCallReducer(node.reducer, acc, branchFocus, focus),
        focus,
      );
  } catch (e) {
    if (e instanceof ControlSignal) {
      throw e;
    }
    return ResultOps.err(focus, BerylxError.from(e, { failedNode: 'parallel', trace: ['parallel'] })) as Err;
  }
}

function parallelCallReducer(reducer: Reducer, left: Focus, right: Focus, base: Focus): Focus {
  // Three-argument reducers, including strict, also need the original focus.
  if (reducer.length === 3) {
    return (reducer as (l: Focus, r: Focus, b: Focus) => Focus)(left, right, base);
  }
  return (reducer as (l: Focus, r: Focus) => Focus)(left, right);
}

function parallelError(focus: Focus, failures: Err[]): Err {
  const primary = failures[0];
  const errors = failures.map((f) => f.error);
  const error = BerylxError.create(
    'parallel_failed',
    `${failures.length} parallel branch${failures.length === 1 ? '' : 'es'} failed`,
    {
      cause: primary.cause,
      failedNode: primary.failedNode,
      trace: [...primary.trace],
      parallelErrors: errors,
    },
  );
  return new Err(primary.focus ?? focus, error);
}

/** Run the first matching arm, or return no_branch_matched. Predicates run synchronously. */
export function runBranch(node: Branch, focus: Focus, handlers: Darkcore.HandlerMap): Result {
  const arm = node.arms.find((candidate) => branchMatches(candidate.predicate, focus));
  if (!arm) {
    return ResultOps.err(focus, 'no_branch_matched');
  }
  return runSubtree(arm.body, focus, handlers);
}

export function branchMatches(predicate: Predicate, focus: Focus): boolean {
  if (predicate.elseBranch) {
    return true;
  }
  return Boolean(predicate.block!(focus));
}

/** Run the body, dispatching recovery only for Err results. */
export function runRescue(node: Rescue, focus: Focus, handlers: Darkcore.HandlerMap): Result {
  const result = runSubtree(node.body, focus, handlers);
  if (result instanceof Ok) {
    return result;
  }
  return dispatchRecover(node, result, handlers);
}

/** Dispatch recovery through RECOVER in the current handler map. */
export function dispatchRecover(
  node: Rescue,
  errorResult: Err,
  handlers: Darkcore.HandlerMap,
): Result {
  return Darkcore.fold(
    Darkcore.op(RECOVER, [node, errorResult], decodeResult),
    (value) => value,
    handlers,
  );
}

/** Interpret recovery using the same handler map for nested effects and subtrees. */
export function realRecover(
  node: Rescue | Catch,
  errorResult: Err,
  handlers: Darkcore.HandlerMap,
): Result {
  const recovery = node.handler;
  const handlerResult =
    recovery instanceof RescueBlock
      ? recovery.call(errorResult.focus, errorResult, new Perform(handlers))
      : runSubtree(recovery, errorResult.focus, handlers);
  return handlerResult instanceof Err ? rescueFailed(errorResult, handlerResult) : handlerResult;
}

/**
 * Apply a recovery block to the error and focus, or call a recovery node with the
 * focus. A failing node handler retains the original error in its metadata.
 */
export function recover(handler: RescueHandler, errorResult: Err): Result {
  if (handler instanceof RescueBlock) {
    return handler.call(errorResult.focus, errorResult);
  }
  const handlerResult = handler.call(errorResult.focus);
  return handlerResult instanceof Err ? rescueFailed(errorResult, handlerResult) : handlerResult;
}

export function rescueFailed(originalResult: Err, handlerResult: Err): Err {
  const error = handlerResult.error.withContext({
    metadata: { rescuedError: originalResult.error.toObject() },
  });
  return new Err(handlerResult.focus, error);
}

/** Construct a structured rate_limited Err carrying the untouched focus and retryAfterMs metadata. */
export function rateLimitedErr(focus: Focus, nodeName: string, retryAfterMs: number): Err {
  const message =
    retryAfterMs > 0
      ? `rate limit exceeded; retry after ${retryAfterMs}ms`
      : 'rate limit exceeded';
  const error = BerylxError.create('rate_limited', message, {
    failedNode: nodeName,
    trace: [nodeName],
    metadata: { retryAfterMs },
  });
  return new Err(focus, error);
}

/**
 * Run a Retry node synchronously. Delays must be 0ms (for example backoff: 'none')
 * because synchronous execution cannot sleep without blocking the JS event loop.
 */
export function runRetry(node: Retry, focus: Focus, handlers: Darkcore.HandlerMap): Result {
  return executeRetrySync(node.policy, focus, (attemptFocus) =>
    runSubtree(node.body, attemptFocus, handlers),
  );
}

/** Shared synchronous retry runner used by both Retry nodes and EffectTree.withRetry. */
export function executeRetrySync(
  policy: NormalizedRetryPolicy,
  initialFocus: Focus,
  attemptFn: (focus: Focus) => Result,
  throttleNodeName: string = 'throttle',
): Result {
  let currentFocus = initialFocus;
  for (let attempt = 1; attempt <= policy.attempts; attempt += 1) {
    let result: Result;
    if (policy.throttle) {
      const strategy = policy.throttleStrategy ?? policy.throttle.strategy;
      result = executeThrottleSync(
        policy.throttle,
        strategy,
        currentFocus,
        throttleNodeName,
        () => attemptFn(currentFocus),
      );
    } else {
      result = attemptFn(currentFocus);
    }

    if (result instanceof Ok) {
      return result;
    }
    if (
      attempt === policy.attempts ||
      !shouldRetryError(policy, result.error, result.focus, attempt)
    ) {
      return result;
    }

    const delayMs = computeRetryDelayMs(policy, result.error, result.focus, attempt);
    if (delayMs > 0) {
      throw new Error(
        `Retry delay (${delayMs}ms) requires EffectTree.runAsync; use backoff: "none" for synchronous runs`,
      );
    }
    if (policy.onRetry) {
      policy.onRetry({
        attempt,
        maxAttempts: policy.attempts,
        delayMs,
        error: result.error,
        focus: result.focus,
      });
    }
    currentFocus = policy.stateMode === 'rewind' ? initialFocus : result.focus;
  }
  throw new Error('Retry attempts must be at least 1');
}

/** Run a Throttle node synchronously. */
export function runThrottle(node: Throttle, focus: Focus, handlers: Darkcore.HandlerMap): Result {
  return executeThrottleSync(node.limiter, node.strategy, focus, node.name, () =>
    runSubtree(node.body, focus, handlers),
  );
}

/** Shared synchronous throttle gate used by both Throttle nodes and EffectTree.withThrottle. */
export function executeThrottleSync(
  limiter: RateLimiter,
  strategy: ThrottleStrategy,
  focus: Focus,
  nodeName: string,
  runBody: () => Result,
): Result {
  const grant = limiter.tryAcquire();
  if (!grant.ok) {
    if (strategy === 'reject') {
      return rateLimitedErr(focus, nodeName, grant.retryAfterMs);
    }
    throw new Error(
      'Throttle waiting requires EffectTree.runAsync; use strategy: "reject" for synchronous runs',
    );
  }
  try {
    return runBody();
  } finally {
    grant.release();
  }
}

export type { DryRun };

// EffectTree owns branch selection and the no_branch_matched result.
//
// Types: every arm reads the same input S. The first matching arm's output is
// the branch's output; when no arm matches the result is Err(no_branch_matched),
// which carries no Ok output. So the output R is the union of the arm outputs.

import type { Result } from './result.js';
import type { BerylxNode, NamedNode } from './node.js';
import type { Rescue, RescueHandlerBlock } from './rescue.js';
import { Focus } from './focus.js';
import { Sequence } from './sequence.js';
import { Parallel } from './parallel.js';
import { EffectTree } from './effect-tree/index.js';
import { Retry, type RetryInput } from './retry.js';
import { Throttle, type RateLimiter, type ThrottleOptions } from './throttle.js';

/** A branch predicate; elseBranch marks an unconditional fallback. */
export interface Predicate<S = any> {
  readonly name: string;
  readonly block: ((focus: Focus<S, []>) => unknown) | null;
  readonly elseBranch: boolean;
}

/** A predicate paired with the workflow to run when it matches. */
export interface BranchArm<S = any, R = S> {
  readonly predicate: Predicate<S>;
  readonly body: BerylxNode<S, R>;
}

export class When<S = any> {
  private readonly predicate: Predicate<S>;

  constructor(name: string, block: ((focus: Focus<S, []>) => unknown) | null, elseBranch: boolean) {
    if (!block && !elseBranch) {
      throw new Error('When requires a predicate block');
    }
    this.predicate = { name: String(name), block, elseBranch };
  }

  static of<S = any>(name: string, block: (focus: Focus<S, []>) => unknown): When<S> {
    return new When<S>(name, block, false);
  }

  /** Pair this predicate with a body to create a single-arm branch; its output is the body's. */
  then<R>(other: BerylxNode<S, R>): Branch<S, R> {
    return new Branch<S, R>([{ predicate: this.predicate, body: other }]);
  }
}

/** An unconditional fallback arm, used as Else.then(body). */
export const Else = new When('else', null, true);

export class Branch<S = any, R = S> implements BerylxNode<S, R> {
  readonly arms: readonly BranchArm<S, R>[];

  constructor(arms: BranchArm<S, R>[]) {
    this.arms = Object.freeze([...arms]);
  }

  /** Append the other branch's arms in order; the output is either arm set's output. */
  or<T>(other: Branch<S, T>): Branch<S, R | T> {
    return new Branch<S, R | T>([...this.arms, ...other.arms] as BranchArm<S, R | T>[]);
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
  ): Rescue<S, R | H> {
    return Sequence.buildRescue<S, R, H>(this, handler, name, block);
  }

  retry(options: RetryInput<S>): Retry<S, R> {
    return new Retry<S, R>(this, options);
  }

  throttle(limiter: RateLimiter, options?: ThrottleOptions): Throttle<S, R> {
    return new Throttle<S, R>(this, limiter, options);
  }

  call(focus: unknown): Result<R> {
    return EffectTree.run(this, focus);
  }

  nodes(): NamedNode[] {
    return this.arms.flatMap((arm) => arm.body.nodes());
  }
}

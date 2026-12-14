// All branches start from the same base snapshot. Synchronous execution runs
// them in branch order; EffectTree owns error handling and result merging.
//
// The default three-way merge, Merge.strict, obeys these laws for base b:
//   μ_b(b, x) = x                         (left identity)
//   μ_b(x, b) = x                         (right identity)
//   Δ(l,b) ∩ Δ(r,b) = ∅  ⇒  preserve both updates
//   incompatible updates at the same path ⇒ Err(merge_conflict)
// Merge.deep ignores the base and does not satisfy these laws. Select it with
// .reduce(Merge.deep()) only when right-side precedence is intentional.
//
// Types: every branch reads the same input S. The fold starts from that input
// snapshot. The default strict merge keeps every branch's updates over it, so
// the output is the intersection of the branch outputs (a.par(b) with outputs A
// and B yields A & B). B tracks the union of the branch outputs. reduce<O>
// accepts a reducer only when the snapshot S and every branch output B fit its
// state O, since those are the values the fold hands it; the output is then O.
// The constructor types a supplied reducer by its state R but keeps the merge
// join, so a later par still intersects; use reduce() to replace a reducer.

import type { Result } from './result.js';
import type { BerylxNode, NamedNode } from './node.js';
import type { RescueHandlerBlock } from './rescue.js';
import { Merge, type Reducer } from './merge.js';
import { Sequence } from './sequence.js';
import type { Rescue } from './rescue.js';
import { EffectTree } from './effect-tree/index.js';
import { Graph } from './graph.js';
import { Retry, type RetryInput } from './retry.js';
import { Throttle, type RateLimiter, type ThrottleOptions } from './throttle.js';

export type ParallelOnErr = 'short_circuit' | 'accumulate';

/**
 * How the branch outputs are joined. 'merge' is the default strict merge, which
 * keeps every branch's updates; 'reduced' is a reducer supplied with reduce().
 */
export type ParallelJoin = 'merge' | 'reduced';

/**
 * A reducer over state O, accepted only when every value the fold passes to it
 * fits O: the input snapshot S and each branch output B.
 */
export type ParallelReducer<S, B, O> = [S | B] extends [O] ? Reducer<O> : never;

export class Parallel<S = any, R = S, J extends ParallelJoin = 'merge', B = R> implements BerylxNode<S, R> {
  readonly branches: readonly BerylxNode<S, any>[];
  readonly reducer: Reducer<R>;
  readonly onErr: ParallelOnErr;
  readonly workerLimit: number | undefined;
  /** 'reduced' once reduce() replaced the reducer; it decides how par types the output. */
  readonly join: J;
  /** Type only: the union of the branch outputs. Never assigned, so undefined at runtime. */
  declare readonly branchOutput?: B;

  constructor(
    branches: BerylxNode<S, any>[],
    reducer: Reducer<R> = Merge.strict<R>(),
    onErr: ParallelOnErr = 'short_circuit',
    workerLimit?: number,
    join: J = 'merge' as J,
  ) {
    if (workerLimit !== undefined && (!Number.isInteger(workerLimit) || workerLimit < 1)) {
      throw new RangeError('workers must be a positive integer');
    }
    this.branches = Object.freeze(
      branches.flatMap((b) => (b instanceof Parallel && b.workerLimit === undefined ? [...b.branches] : [b])),
    );
    this.reducer = reducer;
    this.onErr = onErr;
    this.workerLimit = workerLimit;
    this.join = join;
  }

  /**
   * Add a branch. Under the strict merge the output keeps both outputs (R & T).
   * Under a reducer supplied with reduce() the output stays the reducer's state
   * R, and the new branch's output must fit that state.
   */
  par<T>(this: Parallel<S, R, 'merge', B>, other: BerylxNode<S, T>): Parallel<S, R & T, 'merge', B | T>;
  par<T extends R>(
    this: Parallel<S, R, 'reduced', B>,
    other: BerylxNode<S, T>,
  ): Parallel<S, R, 'reduced', B | T>;
  par<T>(other: BerylxNode<S, T>): Parallel<S, any, ParallelJoin, any> {
    return this.workerLimit === undefined
      ? new Parallel<S, any, ParallelJoin, any>([...this.branches, other], this.reducer, this.onErr, undefined, this.join)
      : new Parallel<S, any, ParallelJoin, any>([this, other], this.reducer, this.onErr, undefined, this.join);
  }

  then<T>(other: BerylxNode<R, T>): Sequence<S, T> {
    return new Sequence<S, T>([this, other]);
  }

  /**
   * Replace the reducer; the output becomes the reducer's state O. The fold starts
   * from the input snapshot S and passes each branch output B, so O must accept
   * both: Merge.keepLeft<S>() fits, Merge.keepLeft<Summary>() on a Repo input does
   * not. Only the default strict merge keeps every branch's updates.
   */
  reduce<O>(reducer: ParallelReducer<S, B, O>): Parallel<S, O, 'reduced', B> {
    return new Parallel<S, O, 'reduced', B>(
      [...this.branches],
      reducer as Reducer<O>,
      this.onErr,
      this.workerLimit,
      'reduced',
    );
  }

  workers(count: number): Parallel<S, R, J, B> {
    if (!Number.isInteger(count) || count < 1) {
      throw new RangeError('workers must be a positive integer');
    }
    return new Parallel<S, R, J, B>([...this.branches], this.reducer, this.onErr, count, this.join);
  }

  shortCircuit(): Parallel<S, R, J, B> {
    return new Parallel<S, R, J, B>([...this.branches], this.reducer, 'short_circuit', this.workerLimit, this.join);
  }

  accumulate(): Parallel<S, R, J, B> {
    return new Parallel<S, R, J, B>([...this.branches], this.reducer, 'accumulate', this.workerLimit, this.join);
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

  compile(): Graph {
    return Graph.from(this);
  }

  nodes(): NamedNode[] {
    return this.branches.flatMap((b) => b.nodes());
  }
}

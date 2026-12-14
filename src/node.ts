import type { Result } from './result.js';
import type { RescueHandlerBlock } from './rescue.js';
import type { Retry, RetryInput } from './retry.js';
import type { RateLimiter, Throttle, ThrottleOptions } from './throttle.js';

/** A named leaf, such as Task or RescueBlock, used in graphs and traces. */
export interface NamedNode {
  readonly name: string;
}

/**
 * Shared contract for workflow nodes. A node reads input state S and produces
 * output state R. Composition follows the interpreter's joins:
 *
 * - then: the output of this node is the input of the next (S → R, R → T gives S → T).
 * - par: every branch starts from the same input S; the default strict merge keeps
 *   each branch's updates, so the output is the intersection R & T. A reducer
 *   supplied with Parallel#reduce decides the output itself.
 * - rescueWith: an Ok body passes its output through, an Err runs the handler, so
 *   the output is the union R | H. The handler is typed to read S, but at runtime
 *   it receives the Err's partial state, which may be a later stage's state.
 *
 * An Err is typed with the node's output state R; its partial state is the state
 * reached when the failure happened, which the type does not track.
 *
 * then matches the next node's input to this node's output exactly: Focus is
 * invariant in its state type, so a node typed for a narrower state is not
 * accepted after a widened one. R defaults to S for state-preserving nodes; S
 * defaults to any.
 */
export interface BerylxNode<S = any, R = S> {
  /** Execute from a focus and return an Ok or Err result. */
  call(focus: unknown): Result<R>;
  /** Return flattened leaf nodes for graphs and traces. */
  nodes(): NamedNode[];
  /** Compose nodes in sequence: the next node reads this node's output. */
  then<T>(other: BerylxNode<R, T>): BerylxNode<S, T>;
  /**
   * Compose branches that start from the same state snapshot: R & T under the
   * strict merge, or R on a Parallel whose reducer was replaced with reduce().
   */
  par<T>(other: BerylxNode<S, T>): BerylxNode<S, R & T> | BerylxNode<S, R>;
  /** Attach a recovery handler to this node. */
  rescueWith<H = R>(
    handler: BerylxNode<S, H> | null,
    name?: string | null,
    block?: RescueHandlerBlock<S, H>,
  ): BerylxNode<S, R | H>;
  /** Retry this node on qualifying Err results, preserving input S and output R. */
  retry(options: RetryInput<S>): Retry<S, R>;
  /** Gate this node behind a shared RateLimiter, preserving input S and output R. */
  throttle(limiter: RateLimiter, options?: ThrottleOptions): Throttle<S, R>;
}

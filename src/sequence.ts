// Nested sequences are flattened. EffectTree owns short-circuiting and
// recovery at Catch boundaries.

import type { Result } from './result.js';
import type { BerylxNode, NamedNode } from './node.js';
import { Parallel } from './parallel.js';
import { Rescue, RescueBlock, type RescueHandlerBlock } from './rescue.js';
import { EffectTree } from './effect-tree/index.js';
import { Graph } from './graph.js';
import { Retry, type RetryInput } from './retry.js';
import { Throttle, type RateLimiter, type ThrottleOptions } from './throttle.js';

/**
 * Steps run in order; each step reads the previous step's output. S is the input
 * of the first step and R the output of the last. The step list itself is not
 * typed step by step: then is the typed way to build a sequence.
 */
export class Sequence<S = any, R = S> implements BerylxNode<S, R> {
  readonly steps: readonly BerylxNode<any, any>[];

  constructor(steps: BerylxNode<any, any>[]) {
    this.steps = Object.freeze(
      steps.flatMap((s) => (s instanceof Sequence ? [...s.steps] : [s])),
    );
  }

  then<T>(other: BerylxNode<R, T>): Sequence<S, T> {
    return new Sequence<S, T>([...this.steps, other]);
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

  /**
   * Prefer a supplied recovery callback over the handler node. An Ok body passes
   * its output R through; an Err runs the handler, which yields H.
   */
  static buildRescue<S, R, H>(
    body: BerylxNode<S, R>,
    handler: BerylxNode<S, H> | null,
    name?: string | null,
    block?: RescueHandlerBlock<S, H>,
  ): Rescue<S, R | H> {
    const rescueHandler = block ? new RescueBlock<S, H>(name ?? 'rescue', block) : handler;
    if (!rescueHandler) {
      throw new Error('rescueWith requires a task or block');
    }
    return new Rescue<S, R | H>(body, rescueHandler);
  }

  call(focus: unknown): Result<R> {
    return EffectTree.run(this, focus);
  }

  compile(): Graph {
    return Graph.from(this);
  }

  nodes(): NamedNode[] {
    return this.steps.flatMap((s) => s.nodes());
  }
}

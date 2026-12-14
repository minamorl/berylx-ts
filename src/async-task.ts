// Async tasks run through EffectTree.runAsync. Ordinary exceptions become Err
// results with task context; ControlSignal escapes the interpreter.

import { ResultOps, Err, type Result } from './result.js';
import { Focus } from './focus.js';
import type { BerylxNode, NamedNode } from './node.js';
import { Sequence } from './sequence.js';
import { Parallel } from './parallel.js';
import { Graph } from './graph.js';
import type { RescueHandlerBlock } from './rescue.js';
import { Perform } from './perform.js';
import { ControlSignal } from './control-signal.js';
import type { TaskReturn } from './task.js';
import { Retry, type RetryInput } from './retry.js';
import { Throttle, type RateLimiter, type ThrottleOptions } from './throttle.js';

/**
 * Declare a second parameter to receive Perform for the current handler map.
 * S is the input state of the laid focus; R is the output state inferred from
 * the (possibly awaited) return.
 */
export type AsyncTaskBlock<S, R> = (
  focus: Focus<S, []>,
  performer: Perform,
) => Promise<TaskReturn<R>> | TaskReturn<R>;

/** The input state type of an async task: the S of the focus it is laid on. */
export type AsyncTaskInput<T> = T extends AsyncTask<infer S, any> ? S : never;

/** The output state type of an async task, inferred from its callback's return. */
export type AsyncTaskOutput<T> = T extends AsyncTask<any, infer R> ? R : never;

/** An asynchronous state transition from input state S (the laid focus) to output state R (the awaited return). */
export class AsyncTask<S, R> implements BerylxNode<S, R>, NamedNode {
  readonly name: string;
  private readonly block: AsyncTaskBlock<S, R>;

  constructor(name: string, block: AsyncTaskBlock<S, R>) {
    if (typeof block !== 'function') {
      throw new Error('AsyncTask requires a block');
    }
    this.name = String(name);
    this.block = block;
  }

  static of<S, R>(name: string, block: AsyncTaskBlock<S, R>): AsyncTask<S, R> {
    return new AsyncTask<S, R>(name, block);
  }

  /** Await the callback and normalize its output; ordinary exceptions become Err. */
  async callAsync(focus: unknown, performer?: Perform): Promise<Result<R>> {
    const root = ResultOps.coerceFocus<S>(focus);
    try {
      const result = ResultOps.normalize<R>(await this.invoke(root, performer));
      return result instanceof Err ? this.withTaskContext(result) : result;
    } catch (e) {
      if (e instanceof ControlSignal) {
        throw e;
      }
      const err = e as Error;
      return ResultOps.err(root, (err && err.name) || 'Error', (err && err.message) || String(e), {
        cause: e,
        failedNode: this.name,
        trace: [this.name],
      }) as Result<R>;
    }
  }

  /** Always throws. Use EffectTree.runAsync or callAsync to execute async tasks. */
  call(_focus: unknown): Result<R> {
    throw new Error(
      `AsyncTask "${this.name}" is asynchronous: run it with EffectTree.runAsync or callAsync, not the sync path`,
    );
  }

  /** Run other on this task's output: AsyncTask<S, R> then BerylxNode<R, T> reads S and yields T. */
  then<T>(other: BerylxNode<R, T>): Sequence<S, T> {
    return new Sequence<S, T>([this, other]);
  }

  /** Run both from the same input; the strict merge keeps both outputs' updates. */
  par<T>(other: BerylxNode<S, T>): Parallel<S, R & T, 'merge', R | T> {
    return new Parallel<S, R & T, 'merge', R | T>([this, other]);
  }

  pipe<T>(other: BerylxNode<R, T>): Sequence<S, T> {
    return this.then(other);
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

  compile(): Graph {
    return Graph.from(this);
  }

  nodes(): NamedNode[] {
    return [this];
  }

  /** Effects are enabled only when the callback declares at least two parameters. */
  effectful(): boolean {
    return this.block.length >= 2;
  }

  private withTaskContext(result: Err<R>): Err<R> {
    const error = result.error.failedNode ? result.error : result.error.prependTrace(this.name);
    return new Err(result.focus, error);
  }

  private invoke(root: Focus, performer?: Perform): unknown {
    if (!this.effectful()) {
      return (this.block as (focus: Focus) => unknown)(root);
    }
    if (!performer) {
      throw new Error(
        `task ${this.name} performs effects; run it through a handler map (EffectTree.runAsync)`,
      );
    }
    return this.block(root, performer);
  }
}

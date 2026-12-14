import { ResultOps, Err, type Result } from './result.js';
import { Focus } from './focus.js';
import type { BerylxNode, NamedNode } from './node.js';
import { Sequence } from './sequence.js';
import { Parallel } from './parallel.js';
import { Graph } from './graph.js';
import type { RescueHandlerBlock } from './rescue.js';
import { Perform } from './perform.js';
import { ControlSignal } from './control-signal.js';
import { Retry, type RetryInput } from './retry.js';
import { Throttle, type RateLimiter, type ThrottleOptions } from './throttle.js';

/** What a task callback returns: a focus or a result over the output state R. */
export type TaskReturn<R> = Focus<R, any> | Result<R>;

/**
 * Accepts a single-argument callback; declare a second parameter to receive Perform.
 * S is the input state of the laid focus; R is the output state inferred from the return.
 */
export type TaskBlock<S, R> = (focus: Focus<S, []>, performer: Perform) => TaskReturn<R>;

/** The input state type of a task: the S of the focus it is laid on. */
export type TaskInput<T> = T extends Task<infer S, any> ? S : never;

/** The output state type of a task, inferred from its callback's return. */
export type TaskOutput<T> = T extends Task<any, infer R> ? R : never;

/**
 * A named state transition from input state S (the laid focus) to output state R
 * (inferred from the callback's return). Ordinary exceptions become Err;
 * ControlSignal escapes.
 */
export class Task<S, R> implements BerylxNode<S, R>, NamedNode {
  readonly name: string;
  private readonly block: TaskBlock<S, R>;

  constructor(name: string, block: TaskBlock<S, R>) {
    if (typeof block !== 'function') {
      throw new Error('Task requires a block');
    }
    this.name = String(name);
    this.block = block;
  }

  static of<S, R>(name: string, block: TaskBlock<S, R>): Task<S, R> {
    return new Task<S, R>(name, block);
  }

  call(focus: unknown, performer?: Perform): Result<R> {
    const root = ResultOps.coerceFocus<S>(focus);
    try {
      const result = ResultOps.normalize<R>(this.invoke(root, performer));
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

  /** Run other on this task's output: Task<S, R> then BerylxNode<R, T> reads S and yields T. */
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
        `task ${this.name} performs effects; run it through a handler map (EffectTree.run / Flow.call)`,
      );
    }
    return this.block(root, performer);
  }
}

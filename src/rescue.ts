import { ResultOps, Ok, Err, type Result } from './result.js';
import { Focus } from './focus.js';
import type { BerylxError } from './error.js';
import type { BerylxNode, NamedNode } from './node.js';
import type { TaskReturn } from './task.js';
import { Sequence } from './sequence.js';
import { Parallel } from './parallel.js';
import { EffectTree } from './effect-tree/index.js';
import { Perform } from './perform.js';
import { ControlSignal } from './control-signal.js';
import { Retry, type RetryInput } from './retry.js';
import { Throttle, type RateLimiter, type ThrottleOptions } from './throttle.js';

/**
 * Declare a third parameter to receive Perform for the current handler map.
 * The callback returns a focus or a result over the recovered state H, like a
 * task callback. Its focus is typed with the boundary's input state S, but at
 * runtime it is the partial state of the Err, the state reached when the failure
 * happened. In a chain whose stages change the state type, that may be an
 * earlier or a later stage's state; read keys that every stage has, or check
 * with present() / maybe().
 */
export type RescueHandlerBlock<S = any, H = S> = (
  error: unknown,
  focus: Focus<S, []>,
  performer: Perform,
) => TaskReturn<H>;

/** Recover from a failure using a named callback. */
export class RescueBlock<S = any, H = S> implements NamedNode {
  readonly name: string;
  private readonly block: RescueHandlerBlock<S, H>;

  constructor(name: string, block: RescueHandlerBlock<S, H>) {
    this.name = String(name);
    this.block = block;
  }

  /** Recover using the underlying cause, or the structured error if no cause exists. */
  call(focus: Focus<S, []>, errorResult: Err<S>, performer?: Perform): Result<H> {
    try {
      const errArg = errorResult.error.cause ?? errorResult.error;
      const output = this.effectful()
        ? this.block(errArg, focus, performer as Perform)
        : (this.block as (error: unknown, focus: Focus) => unknown)(errArg, focus);
      const result = ResultOps.normalize<H>(output);
      return result instanceof Err ? this.withRescueContext(result) : result;
    } catch (e) {
      if (e instanceof ControlSignal) {
        throw e;
      }
      const err = e as Error;
      return ResultOps.err(focus, (err && err.name) || 'Error', (err && err.message) || String(e), {
        cause: e,
        failedNode: this.name,
        trace: [this.name],
      }) as Result<H>;
    }
  }

  nodes(): NamedNode[] {
    return [this];
  }

  /** Effects are enabled only when the callback declares at least three parameters. */
  effectful(): boolean {
    return this.block.length >= 3;
  }

  private withRescueContext(result: Err<H>): Err<H> {
    const error = result.error.failedNode ? result.error : result.error.prependTrace(this.name);
    return new Err(result.focus, error);
  }
}

/** A recovery handler typed to read S (see RescueHandlerBlock) and yield H. */
export type RescueHandler<S = any, H = S> = RescueBlock<S, H> | BerylxNode<S, H>;

export interface CatchOptions {
  fatal?: boolean;
}

/**
 * A recovery boundary within a Sequence. Fatal errors are excluded by default.
 * An Ok from the preceding steps passes through unchanged (S); a caught Err is
 * replaced by the handler's result (H). So Catch<S, H> reads S and yields S | H.
 * The handler receives the Err's partial state, which is typed as S but may come
 * from any earlier stage (see RescueHandlerBlock).
 */
export class Catch<S = any, H = S> implements BerylxNode<S, S | H> {
  readonly name: string;
  readonly handler: RescueHandler<S, H>;
  private readonly catchesTerminal: boolean;

  constructor(
    name: string = 'catch',
    handler: RescueHandler<S, H> | null = null,
    options: CatchOptions = {},
    block?: RescueHandlerBlock<S, H>,
  ) {
    this.name = String(name);
    this.handler = block ? new RescueBlock<S, H>(this.name, block) : (handler as RescueHandler<S, H>);
    this.catchesTerminal = options.fatal ?? false;
    if (!this.handler) {
      throw new Error('Catch requires a task or block');
    }
  }

  static of<S = any, H = S>(
    name: string = 'catch',
    handler: RescueHandler<S, H> | null = null,
    options: CatchOptions = {},
    block?: RescueHandlerBlock<S, H>,
  ): Catch<S, H> {
    return new Catch<S, H>(name, handler, options, block);
  }

  /** Whether this boundary is configured to recover from the given error. */
  catches(errorResult: Err<unknown>): boolean {
    return !this.terminal(errorResult.error) || this.catchesTerminal;
  }

  call(focus: unknown): Result<S | H> {
    return EffectTree.run(this, focus);
  }

  then<T>(other: BerylxNode<S | H, T>): Sequence<S, T> {
    return new Sequence<S, T>([this, other]);
  }

  par<T>(other: BerylxNode<S, T>): Parallel<S, (S | H) & T, 'merge', S | H | T> {
    return new Parallel<S, (S | H) & T, 'merge', S | H | T>([this, other]);
  }

  rescueWith<G = S | H>(
    handler: BerylxNode<S, G> | null,
    name?: string | null,
    block?: RescueHandlerBlock<S, G>,
  ): Rescue<S, S | H | G> {
    return Sequence.buildRescue<S, S | H, G>(this, handler, name, block);
  }

  retry(options: RetryInput<S>): Retry<S, S | H> {
    return new Retry<S, S | H>(this, options);
  }

  throttle(limiter: RateLimiter, options?: ThrottleOptions): Throttle<S, S | H> {
    return new Throttle<S, S | H>(this, limiter, options);
  }

  nodes(): NamedNode[] {
    const h = this.handler as { nodes?: () => NamedNode[] };
    return typeof h.nodes === 'function' ? h.nodes() : [this as unknown as NamedNode];
  }

  private terminal(error: BerylxError): boolean {
    return error.fatal();
  }
}

/**
 * Replace a failed body result with the recovery handler's result. R is the
 * union of the body's output and the handler's output.
 */
export class Rescue<S = any, R = S> implements BerylxNode<S, R> {
  readonly body: BerylxNode<S, any>;
  readonly handler: RescueHandler<S, any>;

  constructor(body: BerylxNode<S, any>, handler: RescueHandler<S, any>) {
    this.body = body;
    this.handler = handler;
  }

  call(focus: unknown): Result<R> {
    return EffectTree.run(this, focus);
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

  nodes(): NamedNode[] {
    const bodyNodes = this.body.nodes();
    const h = this.handler as { nodes?: () => NamedNode[] };
    const handlerNodes = typeof h.nodes === 'function' ? h.nodes() : [];
    return [...bodyNodes, ...handlerNodes];
  }
}

export { Ok, Err };

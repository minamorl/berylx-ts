import { ResultOps, type Result } from './result.js';
import { Focus } from './focus.js';
import type { BerylxNode } from './node.js';
import { Root } from './root.js';
import { Flow } from './flow.js';
import { EffectTree } from './effect-tree/index.js';
import type { HandlerMap } from './darkcore/browser.js';

/**
 * A laid input state S with an optional pending node from S to R. The and()
 * method appends a node that reads the pending output, so R follows the chain
 * the same way then() does.
 */
export class State<S = any, R = S> {
  readonly lay: Focus<S, []>;
  readonly node: BerylxNode<S, R> | null;

  constructor(lay: unknown, node: BerylxNode<S, R> | null = null) {
    this.lay = ResultOps.coerceFocus<S>(lay);
    this.node = node;
  }

  static of<T>(value: T): State<T>;
  static of(): State<any>;
  static of(value: unknown = {}): State<any> {
    return new State(Root.of(value).toLay());
  }

  /** Execute a node immediately; the result carries that node's output. */
  pipe<T>(other: BerylxNode<S, T>): Result<T> {
    return this.call(this.coerceNode(other));
  }

  /** Append a node to the pending sequence without executing it. */
  and<T>(other: BerylxNode<R, T>): State<S, T> {
    const nextNode = this.coerceNode(other);
    const chained = this.node ? this.node.then(nextNode) : (nextNode as unknown as BerylxNode<S, T>);
    return new State<S, T>(this.lay, chained);
  }

  /** Execute the supplied node, or the pending sequence when omitted. */
  call(node?: null, handlers?: HandlerMap): Result<R>;
  call<T>(node: BerylxNode<S, T>, handlers?: HandlerMap): Result<T>;
  call(
    node: BerylxNode<S, any> | null = null,
    handlers: HandlerMap = EffectTree.realHandlers(),
  ): Result<any> {
    const target = node ? this.coerceNode(node) : this.node;
    if (!target) {
      throw new Error('State has no task to run');
    }
    return Flow.of(this.lay).call(target, handlers);
  }

  toLay(): Focus<S, []> {
    return this.lay;
  }

  private coerceNode<I, O>(taskish: BerylxNode<I, O>): BerylxNode<I, O> {
    if (taskish && typeof (taskish as { call?: unknown }).call === 'function') {
      return taskish;
    }
    throw new TypeError(`expected a Berylx task/workflow node, got ${String(taskish)}`);
  }
}

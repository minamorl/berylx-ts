import { Focus } from './focus.js';
import { Flow } from './flow.js';
import { Root, type RootOptions } from './root.js';
import { State } from './state.js';
import { Task, type TaskBlock } from './task.js';
import { AsyncTask, type AsyncTaskBlock } from './async-task.js';
import { When } from './branch.js';
import { Catch, type CatchOptions, type RescueHandler, type RescueHandlerBlock } from './rescue.js';

/** Workflow factories bound to a single root state type S. */
export interface Berylx<S> {
  /** R is the output state, inferred from the callback's return. */
  task<R>(name: string, block: TaskBlock<S, R>): Task<S, R>;
  /** R is the output state, inferred from the callback's (awaited) return. */
  asyncTask<R>(name: string, block: AsyncTaskBlock<S, R>): AsyncTask<S, R>;
  when(name: string, block: (focus: Focus<S, []>) => unknown): When<S>;
  /** H is the recovered state, inferred from the handler; the boundary yields S | H. */
  catch<H = S>(
    name?: string,
    handler?: RescueHandler<S, H> | null,
    options?: CatchOptions,
    block?: RescueHandlerBlock<S, H>,
  ): Catch<S, H>;
  focus(value: S): Focus<S, []>;
  /** Alias for focus. */
  lay(value: S): Focus<S, []>;
  flow(value: S | Focus<S, []>): Flow<S>;
  root(value: S, options?: RootOptions): Root<S>;
  state(value: S): State<S>;
}

/**
 * Declare the workflow state type once and reuse it across factories.
 * The returned factories create the same instances as Task.of<S>, Flow.of<S>,
 * and the other class factories; execution and composition are unchanged.
 * S is the input state of the factories' nodes; their outputs are inferred, and
 * then carries each node's output into the next node's input.
 *
 * @example
 * const b = berylx<Order>();
 * const trimName = b.task(
 *   'trimName',
 *   (f) => f.at('user').at('name').update((name) => name.trim()),
 * );
 */
export function berylx<S>(): Berylx<S> {
  return {
    task: (name, block) => Task.of(name, block),
    asyncTask: (name, block) => AsyncTask.of(name, block),
    when: (name, block) => When.of<S>(name, block),
    catch: (name, handler, options, block) => Catch.of(name, handler, options, block),
    focus: (value) => Focus.of<S>(value),
    lay: (value) => Focus.of<S>(value),
    flow: (value) => Flow.of(value as S) as Flow<S>,
    root: (value, options) => Root.of<S>(value, options),
    state: (value) => State.of<S>(value),
  };
}

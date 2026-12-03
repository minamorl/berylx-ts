// Compiled by check-types.mjs, not executed. Task carries the laid input state S
// and the output state R inferred from its callback; typed effects return their
// decoder's type; none of these fall back to unknown.

import {
  berylx,
  defineEffect,
  Focus,
  Task,
  AsyncTask,
  Perform,
  Ok,
  type EffectRef,
  type TaskBlock,
  type TaskInput,
  type TaskOutput,
  type AsyncTaskInput,
  type AsyncTaskOutput,
} from '../../src/index.js';

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends
  (<Value>() => Value extends Right ? 1 : 2)
    ? true
    : false;
type Expect<Value extends true> = Value;
type IsUnknown<T> = unknown extends T ? ([T] extends [unknown] ? true : false) : false;

interface Order {
  user: { name: string; age: number };
  total: number;
}

interface Summary {
  label: string;
  count: number;
}

interface User {
  id: number;
  name: string;
}

function decodeUser(value: unknown): User {
  if (typeof value !== 'object' || value === null || !('id' in value) || !('name' in value)) {
    throw new TypeError('lookup_user handler must return a User');
  }
  const { id, name } = value as { id: unknown; name: unknown };
  if (typeof id !== 'number' || typeof name !== 'string') {
    throw new TypeError('lookup_user handler must return a User');
  }
  return { id, name };
}

const b = berylx<Order>();
const laid = b.lay({ user: { name: 'mina', age: 17 }, total: 0 });

// ------------------------------------------------------------------
// Input from the laid focus, output from the callback's return
// ------------------------------------------------------------------

// The input type is read off the lay's focus type; the output off the return.
const summarize = Task.of('summarize', (focus: typeof laid) =>
  Focus.of<Summary>({ label: focus.at('user').at('name').get(), count: focus.at('total').get() }),
);
type _InputFromLay = Expect<Equal<TaskInput<typeof summarize>, Order>>;
type _OutputFromReturn = Expect<Equal<TaskOutput<typeof summarize>, Summary>>;
type _TaskHasBoth = Expect<Equal<typeof summarize, Task<Order, Summary>>>;
type _OutputNotUnknown = Expect<Equal<IsUnknown<TaskOutput<typeof summarize>>, false>>;

// Scoped factories fix S and infer R; a state-preserving task keeps R = S.
const toSummary = b.task('toSummary', (focus) =>
  Focus.of<Summary>({ label: focus.at('user').at('name').get(), count: 1 }),
);
const bump = b.task('bump', (focus) => focus.at('total').update((n) => n + 1));
type _ScopedOutput = Expect<Equal<typeof toSummary, Task<Order, Summary>>>;
type _ScopedSame = Expect<Equal<typeof bump, Task<Order, Order>>>;

// A returned Result also determines the output state.
declare const okSummary: Ok<Summary>;
const fromResult = b.task('fromResult', () => okSummary);
type _ResultOutput = Expect<Equal<TaskOutput<typeof fromResult>, Summary>>;

// Async tasks infer the output through the awaited return.
const loadSummary = b.asyncTask('loadSummary', async (focus) =>
  Focus.of<Summary>({ label: focus.at('user').at('name').get(), count: 2 }),
);
type _AsyncInput = Expect<Equal<AsyncTaskInput<typeof loadSummary>, Order>>;
type _AsyncOutput = Expect<Equal<AsyncTaskOutput<typeof loadSummary>, Summary>>;
const asyncFromLay = AsyncTask.of('asyncFromLay', async (focus: typeof laid) => focus);
type _AsyncFromLay = Expect<Equal<typeof asyncFromLay, AsyncTask<Order, Order>>>;

// Both type parameters are spelled out when annotating.
const sameState: Task<Order, Order> = bump;
const blockAnnotation: TaskBlock<Order, Order> = (focus) => focus.at('total').set(3);

// ------------------------------------------------------------------
// Typed effects: the call returns the effect function's return type
// ------------------------------------------------------------------

const lookupUser = defineEffect<User, { id: number }>('lookup_user', decodeUser);
const countItems = defineEffect('count_items', (raw: unknown) => Number(raw));
type _EffectValue = Expect<Equal<typeof lookupUser, EffectRef<User, { id: number }>>>;

declare const performer: Perform;
const user = performer.perform(lookupUser, { id: 7 });
const count = performer.perform(countItems);
type _EffectCallTyped = Expect<Equal<typeof user, ReturnType<typeof decodeUser>>>;
type _EffectCallNotUnknown = Expect<Equal<IsUnknown<typeof user>, false>>;
type _InferredDecoder = Expect<Equal<typeof count, number>>;
const nameLength: number = user.name.length;

// Inside an effectful task the effect result is typed without annotations.
const greet = b.task('greet', (focus, perform) => {
  const found = perform.perform(lookupUser, { id: focus.at('total').get() });
  return focus.at('user').at('name').set(found.name);
});
type _EffectfulTask = Expect<Equal<typeof greet, Task<Order, Order>>>;

// ------------------------------------------------------------------
// Negative controls
// ------------------------------------------------------------------

// @ts-expect-error The callback must return a focus or a result, not an arbitrary value
b.task('raw', () => 42);

// @ts-expect-error The output state is the inferred Summary, not Order
const wrongOutput: Task<Order, Order> = toSummary;

// @ts-expect-error The effect payload type is checked
performer.perform(lookupUser, { id: 'seven' });

// @ts-expect-error A required payload cannot be omitted
performer.perform(lookupUser);

// @ts-expect-error The effect result is a User, not a string
const wrongUser: string = performer.perform(lookupUser, { id: 7 });

// @ts-expect-error The input is read from the lay: Order has no "missing" key
Task.of('bad-input', (focus: typeof laid) => focus.at('missing'));

// @ts-expect-error Effects are values: a string tag is not an effect
performer.perform('lookup_user', { id: 7 });

// @ts-expect-error Task has no default output type
type _OneArgTask = Task<Order>;

// @ts-expect-error Task.of rejects an arbitrary return the same way as scoped tasks
Task.of('raw-of', (focus: typeof laid) => focus.at('total').get());

export {
  summarize,
  toSummary,
  bump,
  fromResult,
  loadSummary,
  asyncFromLay,
  sameState,
  blockAnnotation,
  user,
  count,
  nameLength,
  greet,
  wrongOutput,
  wrongUser,
};

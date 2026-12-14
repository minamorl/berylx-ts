# Berylx for TypeScript

**Composable, inspectable workflows with immutable state and recoverable failures.**

Berylx is a TypeScript port of the Ruby [berylx](https://github.com/minamorl/berylx)
gem. It gives multistep workflows a small set of building blocks: named tasks,
sequences, branches, parallel composition, and recovery handlers.

Documentation, including a detailed introduction and runnable examples, lives at
[https://lib.minamorl.com/berylx/](https://lib.minamorl.com/berylx/).

Each task receives a `Focus` (also called `Lay`) and produces a result:

```text
Task: Focus<State> -> Ok<State> | Err<State>
```

Successful results carry the updated state. Failed results carry partial state
and a structured error, so recovery code can work with the context of the failure.
A `Root` owns committed state and commits a workflow's result only when it succeeds.

Use Berylx to compose workflows within a process. Persistence, job scheduling, and
distributed coordination belong to the application running the workflow.

## Installation

Install the published package from npm:

```bash
pnpm add @minamorl/berylx
```

The examples in this repository track the current source tree and may describe
APIs that are not yet available in the published package.

The package uses ES modules, includes TypeScript declarations, and requires Node.js
18 or later for the default entry.

For browser applications, import the browser entry (ES2022; no Node polyfills
required):

```ts
import { berylx, Darkcore, Timeline } from "@minamorl/berylx/browser";
```

This entry includes the workflow, effect interpreter, and Timeline APIs. Its
`Darkcore` namespace contains the platform-neutral effect and monad APIs; Node IO
exports from `darkcore/io-effects` (including file, process, console, and shell
handlers) are omitted. The default `@minamorl/berylx` entry continues to expose the
complete Node API.

## Quick start

Declare the state type once with `berylx<S>()`, then build tasks using that type:

```ts
import { berylx } from "@minamorl/berylx";

interface GreetingState {
  name: string;
  greeting: string;
}

const b = berylx<GreetingState>();

const stripName = b.task("strip_name", (focus) =>
  focus.at("name").update((name) => name.trim()),
);

const greet = b.task("greet", (focus) =>
  focus.at("greeting").set(`Hello, ${focus.at("name").get()}!`),
);

const workflow = stripName.then(greet);
const root = b.root({ name: "  Mina  ", greeting: "" });
const result = root.pipe(workflow);

result.focus.toObject();
// { name: 'Mina', greeting: 'Hello, Mina!' }

root.state();
// { name: 'Mina', greeting: 'Hello, Mina!' }
```

`then` passes each successful result to the next task. Running the entire sequence
through `root.pipe(workflow)` commits once, after the sequence succeeds. If it
returns `Err`, the root keeps its previously committed state and the result retains
the partial state.

Each commit is also appended to `root.history`, which by default keeps every
commit for the life of the root. Long-running hosts that commit often, such as a
browser UI committing on every drag event, can bound it with `historyLimit`:
`b.root(initial, { historyLimit: 100 })` or `Root.of(initial, { historyLimit: 100 })`
keeps only the 100 most recent commit events, oldest first, and `historyLimit: 0`
keeps none. The limit only trims `history`; committed state, `subscribe`, and
`attachRoot` receive every commit either way.

## Working with state

`Focus<S, P>` tracks both the root state type `S` and the current path `P`.
`at(key)` moves to a child, `get()` reads the focused value, and `set()` or
`update()` returns a new focus at the root. The original focus remains unchanged.

```ts
import { Focus } from "@minamorl/berylx";

const original = Focus.of({ user: { name: "  Mina  ", age: 21 } });
const updated = original
  .at("user")
  .at("name")
  .update((name) => name.trim());

original.at("user").at("name").get(); // '  Mina  '
updated.at("user").at("name").get(); // 'Mina'
updated.toObject(); // { user: { name: 'Mina', age: 21 } }

// @ts-expect-error Only 'name' and 'age' are valid keys here.
original.at("user").at("nmae");
```

Plain objects and arrays are defensively copied and deeply frozen. Values such as
`Map`, `Set`, `Date`, typed arrays, and class instances are retained as supplied;
their internals are not frozen by `Focus`.

A task has two types, `Task<S, R>`. `S` is the input state, read from the focus
the task is laid on. `R` is the output state, inferred from what the callback
returns: a `Focus<R>` or a `Result<R>`. Any other return value is a type error.
`TaskInput<T>` and `TaskOutput<T>` read the two types back from a task, and
`AsyncTaskInput<T>` and `AsyncTaskOutput<T>` do the same for async tasks.

```ts
import {
  Focus,
  Task,
  berylx,
  type TaskInput,
  type TaskOutput,
} from "@minamorl/berylx";

interface Order {
  user: { name: string };
  total: number;
}
interface Summary {
  label: string;
  count: number;
}

const order = berylx<Order>().lay({ user: { name: "Mina" }, total: 2 });
const summarize = Task.of("summarize", (focus: typeof order) =>
  Focus.of<Summary>({
    label: focus.at("user").at("name").get(),
    count: focus.at("total").get(),
  }),
);

type In = TaskInput<typeof summarize>; // Order
type Out = TaskOutput<typeof summarize>; // Summary
```

`put(key, value)` on a key the focused object does not have yet widens the state
type: on a `Focus<Repo>`, `put("dirty", true)` returns
`Focus<Repo & { dirty: boolean }>`. On an existing key it accepts only that key's
type and keeps the state type, like `set()` and `update()`. A task that returns
the widened focus has the widened state as its output `R`, so fields that later
steps populate do not have to be declared up front.

On a union state, a key that only some members have is a type error; narrow the
state first. Under an array index, `put` adds the key to one element at runtime,
so the type gives every element the key as optional (`{ b?: number }`). Under a
tuple index, only that position is widened.

`then` carries `R` forward: the next node's input is the previous node's output.
`Task<S, R>` followed by a node from `R` to `T` is a node from `S` to `T`, and the
result of running it is a `Result<T>`. The next node's input must match the
previous output exactly; a node typed for a narrower state is not accepted.

```ts
interface Repo {
  repo: string;
}

const markDirty = berylx<Repo>().task("markDirty", (focus) =>
  focus.put("dirty", true),
);
type Dirty = TaskOutput<typeof markDirty>; // Repo & { dirty: boolean }

const label = berylx<Dirty>().task("label", (focus) =>
  Focus.of({ label: focus.at("dirty").get() ? "dirty" : "clean" }),
);
const workflow = markDirty.then(label); // reads Repo, yields { label: string }
```

The other combinators follow how the interpreter joins results:

| Combinator                      | Input | Output        | Why                                                                                               |
| ------------------------------- | ----- | ------------- | ------------------------------------------------------------------------------------------------- |
| `a.par(b)`                      | `S`   | `A & B`       | Both branches read the same snapshot; the strict merge keeps both updates.                        |
| `a.par(b).reduce(reducer<O>)`   | `S`   | `O`           | The fold passes the snapshot and each branch output, so both must fit `O`; later `par` keeps `O`. |
| `When…then(a).or(Else.then(b))` | `S`   | `A \| B`      | The first matching arm runs; no match is an `Err`, which has no Ok output.                        |
| `Catch` with handler output `H` | `S`   | `S \| H`      | An Ok passes through unchanged; a caught `Err` becomes the handler's state.                       |
| `a.rescueWith(h)`               | `S`   | `A \| H`      | An Ok body passes through; an `Err` runs the handler.                                             |
| `a.retry(opts)`                 | `S`   | `A`           | Retries `a` on matching failures while keeping its input and output types.                        |
| `a.throttle(limiter)`           | `S`   | `A`           | Gates `a` behind a shared `RateLimiter` while keeping its input and output types.                 |
| `root.pipe(node)`               | `S`   | `R extends S` | A root keeps one state type, so a node may widen it but not replace it.                           |

An `Err` is typed with the node's output state, but its partial state is the
state reached when the failure happened, which may be an earlier stage's state.
For the same reason, a `Catch` or `rescueWith` handler is typed to read the
boundary's input `S`, but it receives that partial state. In a chain whose stages
change the state type, read only keys every stage has, or check with `present()`.

`berylx<S>()` is a convenience wrapper around constructors such as `Task.of()`,
`Root.of()`, and `Flow.of()`. It fixes `S` and infers `R`, returns the same classes,
and adds no separate execution mechanism. `Task` has no default type arguments:
a callback outside `berylx<S>()` with no annotation has nothing to read `S` from
and gets `unknown`. For dynamic state, annotate the focus as `Focus<any, []>`.
`Lay` is an alias for `Focus`.

## Composing workflows

| Operation              | API                                   | Behavior                                                          |
| ---------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| Sequence               | `a.then(b)`                           | Run `b` with the successful result of `a`.                        |
| Parallel composition   | `a.par(b)`                            | Run both branches from the same snapshot and merge their results. |
| Conditional branch     | `When.of(name, predicate).then(task)` | Run an arm when its predicate matches.                            |
| Additional arm         | `arm.or(otherArm)`                    | Try arms in order; the first match wins.                          |
| Fallback arm           | `arm.or(Else.then(task))`             | Supply a final unconditional arm.                                 |
| Recovery boundary      | `workflow.then(Catch.of(...))`        | Recover an earlier failure and allow the sequence to continue.    |
| Recovery wrapper       | `workflow.rescueWith(handler)`        | Run a handler if the wrapped workflow fails.                      |
| Retry                  | `workflow.retry(attempts \| options)` | Retry matching failures with backoff, `Retry-After`, or throttle. |
| Throttling             | `workflow.throttle(limiter)`          | Gate execution behind a shared `RateLimiter`.                     |
| Execute and commit     | `root.pipe(workflow)`                 | Commit only a successful result.                                  |
| Execute without a root | `Flow.of(state).call(workflow)`       | Return a result without committing to a root.                     |

Ordinary `Task` execution is synchronous, including the branches of `par`.
For concurrent asynchronous branches, use `AsyncTask` and
`EffectTree.runAsync`, as described below.

## Parallel merges

Every parallel branch starts from the same base snapshot. The default reducer,
`Merge.strict()`, compares each result with that base before combining changes:

- A branch that leaves the state unchanged does not erase another branch's work.
- Changes to different paths are preserved.
- Matching updates to the same path are accepted.
- Incompatible updates to the same path return an `Err` with code `merge_conflict`.

```ts
import { berylx } from "@minamorl/berylx";

const pair = berylx<{ a: number; b: number }>();
const setA = pair.task("set_a", (focus) => focus.at("a").set(1));
const setB = pair.task("set_b", (focus) => focus.at("b").set(1));

const merged = pair.flow({ a: 0, b: 0 }).call(setA.par(setB));
merged.focus.toObject(); // { a: 1, b: 1 }

const billing = berylx<{ status: "paid" | "trial" | null }>();
const paid = billing.task("paid", (focus) => focus.at("status").set("paid"));
const trial = billing.task("trial", (focus) => focus.at("status").set("trial"));

const conflict = billing.flow({ status: null }).call(paid.par(trial));
if (conflict.isErr()) {
  conflict.code; // 'merge_conflict'
  conflict.focus.toObject(); // { status: null }
}
```

This is a three-way join `μ_b(left, right)` over base `b`, with both identity laws
`μ_b(b, x) = x` and `μ_b(x, b) = x`.

`Merge.deep()` is a two-way merge that favors the right-hand value and ignores the
base. It can overwrite independent updates to existing keys. Choose it explicitly
when that behavior is intended:

```ts
import { Merge, Parallel } from "@minamorl/berylx";

const rightBiased = new Parallel([setA, setB]).reduce(Merge.deep());
```

`Parallel` defaults to `short_circuit` error handling. Use `.accumulate()` on a
`Parallel` instance to collect branch failures in `parallelErrors`.

Use `a.par(b).par(c).workers(2)` to limit the number of branches running at
once in the asynchronous interpreter. The argument must be a positive integer;
the default has no limit. Every branch still starts from the same snapshot and
finishes, even in `short_circuit` mode. Results and errors are folded in branch
declaration order. The synchronous interpreter continues to run branches in
order, so the limit does not change its execution.

A limited parallel node remains a single branch when nested in another parallel
node. Limits apply separately at each level: for example, an outer limit of 2
and an inner limit of 3 can run up to 6 inner branches concurrently. There is no
shared global worker pool. The synchronous interpreter flattens nested parallel
branches for execution, preserving the behavior without limits. See
[parallel execution](docs/parallel.md).
The constructor form `new Parallel([a, b, c]).workers(2)` is also available.
See the linked guide for construction errors.

## Failures and recovery

Return `focus.reject(code, message)` to fail with partial state. Task exceptions
are also converted to `Err` results. A `BerylxError` records information such as
the error code, failed task, trace, cause, and parallel failures.

```ts
import { berylx } from "@minamorl/berylx";

interface Checkout {
  chargeAttempted: boolean;
  failure: string | null;
  notified: boolean;
}

const checkout = berylx<Checkout>();

const charge = checkout.task("charge", (focus) =>
  focus
    .at("chargeAttempted")
    .set(true)
    .reject("payment_failed", "Card declined"),
);

const recordFailure = checkout.catch(
  "record_failure",
  null,
  {},
  (error, focus) =>
    focus
      .at("failure")
      .set(error instanceof Error ? error.message : String(error)),
);

const notify = checkout.task("notify", (focus) =>
  focus.at("notified").set(true),
);
const workflow = charge.then(recordFailure).then(notify);
const root = checkout.root({
  chargeAttempted: false,
  failure: null,
  notified: false,
});

const result = root.pipe(workflow);
result.focus.toObject();
// { chargeAttempted: true, failure: 'Card declined', notified: true }
```

Without `recordFailure`, the sequence returns an `Err` containing
`{ chargeAttempted: true, failure: null, notified: false }`, skips `notify`, and
leaves `root.state()` at `{ chargeAttempted: false, failure: null, notified: false }`.

`Catch` passes successful results through and runs its handler only for a matching
failure. Fatal errors are excluded by default; `{ fatal: true }` opts into
recovering them. Committing or rejecting state does not undo external side effects;
any compensation belongs in your recovery logic.

## Asynchronous tasks

Use `AsyncTask.of()` for callbacks that return promises, and run workflows that
contain them with `EffectTree.runAsync()`:

```ts
import { EffectTree, berylx } from "@minamorl/berylx";

const cart = berylx<{ name: string; total: number }>();

const loadName = cart.asyncTask("load_name", async (focus) => {
  const name = await Promise.resolve("Mina");
  return focus.at("name").set(name);
});

const loadTotal = cart.asyncTask("load_total", async (focus) => {
  const total = await Promise.resolve(42);
  return focus.at("total").set(total);
});

const result = await EffectTree.runAsync(loadName.par(loadTotal), {
  name: "",
  total: 0,
});

result.focus.toObject(); // { name: 'Mina', total: 42 }
```

Synchronous and asynchronous tasks can share a workflow. Without a worker
limit, the asynchronous interpreter starts parallel branches together. It waits
for them all to settle before combining results. `EffectTree.runAsync()` returns a result; it does not
commit to a `Root` automatically.

## Retry and throttling

Attach `.retry(...)` and `.throttle(...)` directly to any workflow node, or wrap
an entire run from the outside with `EffectTree.withRetry` /
`EffectTree.withRetryAsync` / `EffectTree.withThrottle` /
`EffectTree.withThrottleAsync`.

Because failed results carry the partial `Focus` reached before failing, retries
can resume pagination cursors or honor a server-supplied `Retry-After` delay
without an external HTTP wrapper library:

```ts
import { AsyncTask, EffectTree, RateLimiter } from "@minamorl/berylx";

interface ApiState {
  url: string;
  retryAfterMs: number | null;
  data: unknown;
}

const apiQuota = RateLimiter.of({
  maxRequests: 5,
  intervalMs: 1000,
  maxConcurrent: 2,
});

const fetchResource = AsyncTask.of<ApiState, ApiState>(
  "fetch_resource",
  async (focus) => {
    const res = await fetch(focus.at("url").get());
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after") ?? 1) * 1000;
      return focus
        .at("retryAfterMs")
        .set(retryAfter)
        .reject("rate_limited", "HTTP 429");
    }
    if (res.status >= 500) {
      return focus.reject("upstream_error", `HTTP ${res.status}`);
    }
    return focus.at("data").set(await res.json());
  },
).retry({
  attempts: 4,
  backoff: "exponential_jitter",
  baseDelayMs: 100,
  maxDelayMs: 5000,
  codes: ["rate_limited", "upstream_error", "TypeError"],
  retryAfter: (_err, focus) => focus.at("retryAfterMs").get(),
  throttle: apiQuota,
});

const result = await EffectTree.runAsync(fetchResource, {
  url: "https://api.example.com/items",
  retryAfterMs: null,
  data: null,
});
```

- **State across retries**: `stateMode: "carry"` (default) passes the partial
  `Focus` reached by the failed attempt into the next try; `stateMode: "rewind"`
  restarts from the entry `Focus` when a task performs non-idempotent updates.
- **Error filtering**: `codes` and `when` restrict which errors retry, and fatal
  `BerylxError` instances are skipped by default (`fatal: true` opts in).
- **Shared `RateLimiter`**: combines a GCRA token bucket (`maxRequests` /
  `intervalMs` / `burst`), minimum spacing (`minIntervalMs`), and a concurrency
  semaphore (`maxConcurrent`). Pass `strategy: "reject"` to return `Err` with
  code `"rate_limited"` and `metadata.retryAfterMs` instead of waiting.
- **Dry runs & graphs**: `EffectTree.dryRun` never sleeps or consumes quota;
  `Graph.from(workflow)` renders retry gates (`on error` loop) and throttle gates.
- See [Retry and throttling](docs/retry.md) for the full option reference and
  deterministic testing hooks (`clock`, `sleep`, `random`).

## Timeline

The optional Timeline API coordinates time-based events, human work, and AI or
Berylx tasks in one in-memory execution plan. A `Clock` only supplies the current
time; a `Timeline` owns the plan, observations, task states, and scheduling. Call
`issue()` to snapshot the plan, then `start()` to begin it. Applications that
advance an external clock must call `advance()` explicitly.

```ts
import { Timeline, predicates, type Clock } from "@minamorl/berylx/timeline";

class ManualClock implements Clock {
  constructor(public current: Date) {}
  now(): Date {
    return this.current;
  }
}

const clock = new ManualClock(new Date("2026-09-26T00:00:00Z"));
const timeline = Timeline.forExecution({}, clock);
const approval = timeline.user("approve");
timeline.ai(
  "publish",
  () => console.log("published"),
  predicates.completed(approval),
);

const plan = timeline.issue();
await plan.start();
await plan.emit({ type: "human-completed", task: approval });
```

Use one Timeline Root for each execution token. Predicates can inspect event and
task state, while beat positions, UTC calendar/cron selectors, and numeric
keyframes cover time-driven work. The Berylx adapter lets an `AsyncTask` wait for
a human login without blocking unrelated ready work. Events must never contain
credentials. See [Timeline](docs/timeline.md) for the execution model, examples,
errors, concurrency behavior, and in-memory lifetime.

## Dry runs and graphs

Using the `workflow` from the quick start, list task names without running task
callbacks:

```ts
import { EffectTree } from "@minamorl/berylx";

const dry = EffectTree.dryRun(workflow, { name: "  Mina  ", greeting: "" });
dry.steps; // ['strip_name', 'greet']
```

Dry runs evaluate branch predicates against the supplied state, so predicates
should be pure. Task updates are not simulated, and recovery handlers are not
invoked by a simulated failure.

Compile a workflow into an inspectable graph or export it as DOT or Mermaid:

```ts
import { Graph } from "@minamorl/berylx";

const graph = Graph.from(workflow);
graph.nodes(); // ['strip_name', 'greet']
graph.toDot(); // A Graphviz digraph.
graph.toMermaid(); // A Mermaid flowchart.
```

## Execution model

The workflow interpreter uses the bundled TypeScript port of
[darkcore](https://github.com/minamorl/darkcore-ruby). Tasks and combinators compile
into tagged effects, which `EffectTree` interprets through a handler map. The
runtime lives in `src/darkcore/` and is re-exported through `src/darkcore.ts`.

Handler maps let you add execution policies such as auditing or retry logic
without changing workflow definitions. Dry runs use the same effect structure
with different handlers.

### Typed effects

Effects are values. `defineEffect(tag, decode)` names the handler by `tag` and
gives a decoder that checks the handler's raw answer. Performing the effect
returns the decoder's return type, and the payload is checked against `P`. A task
receives the performer as its second callback parameter:

```ts
import { EffectTree, berylx, defineEffect } from "@minamorl/berylx";

interface User {
  id: number;
  name: string;
}

function decodeUser(raw: unknown): User {
  const user = raw as Partial<User> | null;
  if (typeof user?.id !== "number" || typeof user.name !== "string") {
    throw new TypeError("lookup_user must answer a User");
  }
  return { id: user.id, name: user.name };
}

const lookupUser = defineEffect<User, { id: number }>(
  "lookup_user",
  decodeUser,
);

const greet = berylx<{ id: number; greeting: string }>().task(
  "greet",
  (focus, performer) => {
    const user = performer.perform(lookupUser, { id: focus.at("id").get() }); // User
    return focus.at("greeting").set(`Hello, ${user.name}!`);
  },
);

const handlers = EffectTree.realHandlers({
  lookup_user: (payload) => ({
    id: (payload as { id: number }).id,
    name: "Mina",
  }),
});
EffectTree.run(greet, { id: 7, greeting: "" }, handlers);
```

The payload may be omitted only when `P` admits `undefined`; an omitted payload
reaches the handler as `null`. A decoder for an async handler receives the
promise, so declare it `async` and the effect returns a `Promise`.

## API overview

| Area           | Exports                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| State          | `Focus`, `Lay`, `Root`, `State`, `Flow`, `berylx`                                                                                        |
| Composition    | `Task`, `AsyncTask`, `Sequence`, `Parallel`, `When`, `Else`, `Branch`, `Catch`, `Rescue`, `Retry`, `Throttle`, `RateLimiter`, `Workflow` |
| Results        | `Ok`, `Err`, `ResultOps`, `BerylxError`                                                                                                  |
| Merge reducers | `Merge.strict`, `Merge.deep`, `Merge.keepLeft`, `Merge.keepRight`                                                                        |
| Execution      | `EffectTree`, `Perform`, `defineEffect`, `Darkcore`                                                                                      |
| Graphs         | `Graph`, `Graph.toDot()`, `Graph.toMermaid()`                                                                                            |
| Compatibility  | `attachRoot`, `fromCrayResult`, `toCrayResult`, `Cray`, `CraySuccess`, `CrayFailure`                                                     |
| Helpers        | `run(workflow, focus)`, `task(name, block)`                                                                                              |

`Darkcore` also exports `Maybe`, `Either`, `Result`, `State`, `Validation`, and
`IOEffects` with `VirtualWorld`. Its `Ok` and `Err` types are separate from
Berylx's workflow result types.

## Coming from Ruby or cray

Ruby operators map to methods in TypeScript:

| Ruby                  | TypeScript                   | Purpose                            |
| --------------------- | ---------------------------- | ---------------------------------- |
| `a >> b`              | `a.then(b)`                  | Sequence                           |
| `a & b`               | `a.par(b)`                   | Parallel composition               |
| `root \| workflow`    | `root.pipe(workflow)`        | Execute and commit                 |
| `state \| task`       | `state.pipe(task)`           | Execute in state space             |
| `state & task`        | `state.and(task)`            | Accumulate a node in a new `State` |
| `When[:name] { ... }` | `When.of('name', predicate)` | Define a condition                 |
| `arm \| Else`         | `arm.or(Else.then(task))`    | Add a fallback arm                 |

See [MIGRATION.md](./MIGRATION.md) for the migration plan from the
`@minamorl/cray` and `@minamorl/lay` packages in `root-paradigm`, including
differences in state updates, asynchronous execution, and errors.

## Development

```bash
git clone https://github.com/minamorl/berylx-ts.git
cd berylx-ts
pnpm install
pnpm run typecheck
pnpm run build
pnpm test
```

The build writes JavaScript and declarations to `dist/`. `pnpm test` runs Vitest
and the positive and negative TypeScript checks in `scripts/check-types.mjs`.
Use `pnpm run test:watch` for Vitest watch mode or `pnpm run check:types` to run
only the type checks.

## License

[MIT](./LICENSE).

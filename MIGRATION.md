# Migrating from cray and lay to Berylx

The name "cray-root-lay" refers to the workflow foundation formed by two packages
in the `root-paradigm` monorepo: **`@minamorl/cray`** for workflow composition and
graphs, and **`@minamorl/lay`** for state access through a deep lens. It is not the
name of a separate package.

This document describes the staged plan to replace those packages with
`berylx-ts`, the TypeScript port of the Ruby Berylx gem. The compatibility features
are implemented; consumer migration and deprecation remain separate work.

## Typed tasks and effects (breaking change)

Tasks now carry an input state and an output state, and effects are typed values.
The old single-type forms and string-tag effects were removed without a
compatibility layer. Runtime behavior of tasks, composition, and handler maps is
unchanged.

### Tasks: `Task<S>` becomes `Task<S, R>`

`S` is the input state, read from the focus the task is laid on. `R` is the output
state, inferred from the callback's return. The type parameters have no defaults.

| Before                                    | After                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `Task<S>`, `AsyncTask<S>`                 | `Task<S, R>`, `AsyncTask<S, R>`; write `Task<S, S>` for the same state |
| `TaskBlock<S>`, `AsyncTaskBlock<S>`       | `TaskBlock<S, R>`, `AsyncTaskBlock<S, R>`                              |
| `Task.of<S>(name, block)`, `task<S>(...)` | `Task.of<S, R>(...)`, or let both be inferred                          |
| A callback returning any value            | Return a `Focus<R>` or a `Result<R>`; other values are errors          |
| Unannotated `Task.of(name, (focus) => …)` | Annotate the focus, or build tasks with `berylx<S>().task(...)`        |

Without an annotation and outside `berylx<S>()`, nothing fixes `S`, so the focus is
typed `Focus<unknown, []>`. For dynamic state, write `(focus: Focus<any, []>) => …`.
`berylx<S>().task` and `.asyncTask` still fix `S` and now infer `R`. A subclass
that overrides `static of` must declare both type parameters. `TaskInput<T>`,
`TaskOutput<T>`, `AsyncTaskInput<T>`, and `AsyncTaskOutput<T>` read the two types
from a task.

### Composition: `then` carries the output, `put` widens the state

`then` now feeds the previous node's output into the next node's input, and
`Focus#put` on a new key widens the state type. Runtime behavior is unchanged.

| Before                                                   | After                                                                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `put(key, value)` accepts only keys of `S`               | A new key returns `Focus<S & { [key]: V }>`; an existing key still keeps `S`                                        |
| `put` on a union state or under an array index           | A key only some union members have is an error; under an array index the new key is optional on every element       |
| Optional fields declared up front for later steps        | Let the step that fills the field `put` it; its output type carries the field                                       |
| `BerylxNode<S>`, one state for input and output          | `BerylxNode<S, R>`; `R` defaults to `S`                                                                             |
| `a.then(b)` with `b: BerylxNode<S>`                      | `b` reads `a`'s output: `Task<S, R>.then(BerylxNode<R, T>)` is a node from `S` to `T`                               |
| `a.par(b)` typed `S`                                     | Output `A & B`, matching the strict merge                                                                           |
| `parallel.reduce(reducer)` keeps the parallel type       | Output is the reducer's state `O`, which must accept the input `S` and every branch output; a later `par` keeps `O` |
| `When…then(a).or(…then(b))` typed `S`                    | Output `A \| B`                                                                                                     |
| `Catch<S>`, `RescueHandlerBlock<S>` returning any value  | `Catch<S, H>` with output `S \| H`; the block returns a `Focus<H>` or a `Result<H>`                                 |
| `rescueWith(handler)` typed `S`                          | Output `A \| H`                                                                                                     |
| `Sequence<S>`, `Parallel<S>`, `Branch<S>`, `Rescue<S>`   | Second type parameter for the output, defaulting to `S`; `Parallel` also has the join `J`                           |
| `Flow#call`, `State#call`, `run(...)` return `Result<S>` | They return `Result<R>`, the node's output                                                                          |
| `Root#pipe`, `Root#call` accept `BerylxNode<S>`          | They accept `BerylxNode<S, R>` with `R extends S`                                                                   |

The next node's input must match the previous output exactly: `Focus` is
invariant in its state type, so a node typed for a narrower state is not accepted
after a widened one. Annotate it with the widened type, for example
`berylx<TaskOutput<typeof previous>>()`. A rescue or catch block that returned a
raw value must now return a focus or a result.

### Effects: `perform(tag, payload)` becomes `perform(effect, payload)`

`Perform#perform` no longer accepts a string tag. Define each effect once with
`defineEffect(tag, decode)` and pass the value. The decoder receives the
handler's raw answer, and its return type becomes the result type of the call:

```ts
import { defineEffect } from "@minamorl/berylx";

// Before
const user = performer.perform("lookup_user", { id: 7 }) as User;

// After
const lookupUser = defineEffect<User, { id: number }>(
  "lookup_user",
  decodeUser,
);
const user = performer.perform(lookupUser, { id: 7 }); // User
```

Handler maps are still keyed by the tag string, so handlers need no changes. The
payload may be omitted only when the payload type admits `undefined`, and an
omitted payload still reaches the handler as `null`. Passing a string throws a
`TypeError`. For async handlers, give an `async` decoder that awaits the raw
answer. `waitForHumanLogin` performs its effect this way; handlers registered
under `BERYLX_HUMAN_LOGIN` keep working.

## API mapping

| Existing API                      | Berylx API                              | Migration notes                                                                           |
| --------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------- |
| `@minamorl/lay` `Focus<S>`        | `Focus` and `Root.subscribe()`          | `Focus.set()` returns a new immutable focus. Subscribe to committed state through `Root`. |
| `cray()`                          | `Task` or `task()`                      | A named state transition.                                                                 |
| cray sequence                     | `Sequence` or `node.then()`             | Sequential composition.                                                                   |
| `parallel()` and `Reducer`        | `Parallel`, `node.par()`, and `Merge`   | Error policy is selected with `short_circuit` or `accumulate`.                            |
| `branch()`, `else_`, `elseCray`   | `When`, `Else`, `Branch`, and `Catch`   | Conditional branches and recovery boundaries.                                             |
| `Success` / `Failure`             | `Ok` / `Err`                            | Errors use `BerylxError` with code, failed node, trace, and parallel errors.              |
| `compile()`, `execute()`, `Graph` | `Graph` and `Graph.from(node)`          | Compile workflow structure for inspection.                                                |
| `toMermaid()`                     | `Graph.toMermaid()` and `Graph.toDot()` | Export Mermaid or DOT.                                                                    |
| `attachCray()`                    | `attachRoot()`                          | A framework-independent subscription bridge.                                              |
| Ruby darkcore runtime             | Bundled `src/darkcore/` modules         | Re-exported through `src/darkcore.ts`.                                                    |

## Behavior to account for

### Immutable updates and subscriptions

The old lay `Focus` changes its store through `set` and `update`, then notifies
subscribers through `reflect`. Berylx returns a new `Focus` for each update.
Subscriptions belong to `Root`, which emits snapshot and commit events.

Replace direct mutations of a lay focus with workflows that return the updated
focus and commit through a root. `root.pipe(workflow)` commits successful results
and preserves the previous committed state when a workflow fails.

### Asynchronous execution

Cray workflows return `Promise<Result>`. Berylx supports synchronous `Task` and
asynchronous `AsyncTask`. Tasks of either kind can appear in the same sequence or
parallel composition; run a workflow containing asynchronous tasks through
`EffectTree.runAsync()`.

The asynchronous interpreter starts parallel branches together and uses
`Promise.allSettled` to await completion before applying the error policy and
merge reducer. Synchronous `Task` workflows remain available through the
synchronous interpreter. Calling an `AsyncTask` through its synchronous `call`
method throws an error.

### Error representation

Cray's `Failure.error` may contain any type `E`. Berylx normalizes failures to
`BerylxError`, retaining fields such as `code`, `failedNode`, `trace`,
`parallelErrors`, and `metadata`.

`fromCrayResult()` maps errors as follows:

- An existing `BerylxError` is retained.
- A JavaScript `Error` provides its name, message, and cause, and is also recorded
  in `metadata.crayError`.
- A string becomes an error code.
- Other values use the code `cray_failure` and are retained in
  `metadata.crayError`.

The compatibility layer also accepts structurally compatible result objects,
including objects with `isSuccess` / `isFailure`, a `success` field, or a `tag`.
Use `toCrayResult()` for the reverse conversion.

### Parallel failures and merging

Cray allows reducers to combine failures in custom ways. Berylx separates failure
handling from state merging: `Parallel.onErr` selects `short_circuit` (the default)
or `accumulate`, and `Merge` combines successful branch states.

The default `Merge.strict()` compares changes against the shared base snapshot.
It preserves independent updates and reports incompatible updates to the same
path as `merge_conflict`. `Merge.deep()` explicitly selects a two-way merge that
favors the right-hand value and can overwrite independent updates to existing keys.

## Migration stages

### Stage 0: Establish berylx-ts — complete

- [x] Port the Ruby Berylx modules and the darkcore runtime to TypeScript.
- [x] Verify workflow behavior with Vitest, differential execution checks, and dry runs.
- [x] Pass TypeScript type checking and the build.

### Stage 1: Inventory consumers

- [ ] List every import of `@minamorl/cray` and `@minamorl/lay`. Initial candidates
      include `packages/examples`, `host`, and `server` in `root-paradigm`; search
      other consuming repositories as well.
- [ ] Record which APIs each consumer uses and which migration adaptations it needs.

### Stage 2: Confirm distribution and integration

The current package metadata names `@minamorl/berylx` and configures public
publication to the npm registry. The earlier plan also considered incorporating
the library into `root-paradigm` as `packages/berylx`.

- [ ] Confirm how each consumer will obtain the package and resolve any remaining
      monorepo integration requirements.

### Stage 3: Close compatibility gaps — complete

- [x] **Asynchronous tasks.** `AsyncTask.callAsync()` and
      `EffectTree.runAsync()` provide promise-based execution. The asynchronous
      interpreter shares the synchronous workflow result and merge semantics.
- [x] **Result adapters.** `CraySuccess`, `CrayFailure`, `Cray`,
      `fromCrayResult()`, and `toCrayResult()` bridge result representations.
- [x] **Mermaid export.** `Graph.toMermaid()` generates a `flowchart TD` from the
      same workflow structure used for DOT export. Generated node IDs satisfy Mermaid
      identifier requirements, while labels preserve task names.
- [x] **Host subscription bridge.** `attachRoot()` projects snapshot and commit
      events through `select`, passes them to a host, and returns an unsubscribe
      function. It has no React dependency.

### Stage 4: Replace and deprecate

- [ ] Migrate consumers one package at a time and verify their tests after each change.
- [ ] Deprecate `@minamorl/cray` and `@minamorl/lay`, identifying Berylx as the
      replacement in their package metadata and documentation.
- [ ] Remove the old packages from `root-paradigm` once no consumers reference them.

## Remaining decisions

- Confirm the final distribution and repository arrangement for consumers.
- Decide the rollout order after completing the consumer inventory.

Asynchronous tasks and `attachRoot()` are already implemented; they are available
for consumer migration rather than pending feature decisions.

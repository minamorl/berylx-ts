// Compiled by check-types.mjs, not executed. put on a new key widens the state,
// then carries each node's output into the next node's input, and par / When /
// Catch / rescueWith follow the interpreter's joins. No output falls to unknown.

import {
  berylx,
  Focus,
  Flow,
  Task,
  Catch,
  Else,
  Merge,
  Parallel,
  Ok,
  type BerylxNode,
  type Result,
  type TaskOutput,
} from '../../src/index.js';

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends
  (<Value>() => Value extends Right ? 1 : 2)
    ? true
    : false;
type Expect<Value extends true> = Value;
type IsUnknown<T> = unknown extends T ? ([T] extends [unknown] ? true : false) : false;
type IsAny<T> = 0 extends 1 & T ? true : false;
/** The output state of any node. */
type Out<N> = N extends BerylxNode<any, infer R> ? R : never;
/** The input state of any node. */
type In<N> = N extends BerylxNode<infer S, any> ? S : never;

interface Repo {
  repo: string;
}

interface Order {
  user: { name: string; age: number };
  total: number;
}

interface Summary {
  label: string;
}

declare const repo: Focus<Repo>;
declare const order: Focus<Order>;

// ------------------------------------------------------------------
// put: a new key widens the state, an existing key keeps it
// ------------------------------------------------------------------

const dirty = repo.put('dirty', true);
type _PutWidens = Expect<Equal<typeof dirty, Focus<Repo & { dirty: boolean }, []>>>;
const dirtyFlag: boolean = dirty.at('dirty').get();
const stillRepo: string = dirty.at('repo').get();

// Widening stacks; each put adds one key.
const twice = repo.put('dirty', true).put('files', ['a.ts']);
type _PutStacks = Expect<Equal<typeof twice, Focus<Repo & { dirty: boolean } & { files: string[] }, []>>>;

// An existing key keeps S and accepts only its own value type.
const renamed = repo.put('repo', 'berylx-ts');
type _PutExisting = Expect<Equal<typeof renamed, Focus<Repo, []>>>;

// Under a path, the focused object is widened and the root is rebuilt around it.
const withEmail = order.at('user').put('email', 'mina@example.com');
const email: string = withEmail.at('user').at('email').get();
const stillTotal: number = withEmail.at('total').get();
const stillName: string = withEmail.at('user').at('name').get();

// A widened key is a plain field afterwards: set and update see its type.
const cleaned = dirty.at('dirty').set(false);
type _SetKeepsWidened = Expect<Equal<typeof cleaned, Focus<Repo & { dirty: boolean }, []>>>;

// On a union, a key no member has widens every member.
declare const either: Focus<(Repo & { dirty: boolean }) | Summary>;
const eitherFresh = either.put('fresh', 1);
type _UnionWidens = Expect<
  Equal<typeof eitherFresh, Focus<((Repo & { dirty: boolean }) | Summary) & { fresh: number }, []>>
>;

// Under an array index only one element gets the key, so every element has it as optional.
declare const list: Focus<{ items: { a: number }[] }>;
const listPut = list.at('items').at(0).put('b', 1);
const firstB: number | undefined = listPut.at('items').at(0).at('b').get();
const firstA: number = listPut.at('items').at(0).at('a').get();
type _ArrayOptional = Expect<Equal<ReturnType<typeof listPut.toObject>['items'][number]['b'], number | undefined>>;

// Under a tuple index only that position is widened, and the key is required there.
declare const pair: Focus<{ pair: [{ a: number }, { c: string }] }>;
const pairPut = pair.at('pair').at(0).put('b', 1);
const pairB: number = pairPut.at('pair').at(0).at('b').get();
const pairC: string = pairPut.at('pair').at(1).at('c').get();
type _TupleOther = Expect<Equal<'b' extends keyof ReturnType<typeof pairPut.toObject>['pair'][1] ? true : false, false>>;

// ------------------------------------------------------------------
// then: the previous node's output is the next node's input
// ------------------------------------------------------------------

const b = berylx<Repo>();
const markDirty = b.task('markDirty', (focus) => focus.put('dirty', true));
type Dirty = TaskOutput<typeof markDirty>;
type _TaskOutputWidened = Expect<Equal<Dirty, Repo & { dirty: boolean }>>;

// The field put in the first stage is visible in the next stage's input.
const afterDirty = berylx<Dirty>();
const summarize = afterDirty.task('summarize', (focus) =>
  Focus.of<Summary>({ label: focus.at('dirty').get() ? `${focus.at('repo').get()}*` : focus.at('repo').get() }),
);
const pipeline = markDirty.then(summarize);
type _ThenInput = Expect<Equal<In<typeof pipeline>, Repo>>;
type _ThenOutput = Expect<Equal<Out<typeof pipeline>, Summary>>;
type _ThenNotUnknown = Expect<Equal<IsUnknown<Out<typeof pipeline>>, false>>;
type _ThenNotAny = Expect<Equal<IsAny<Out<typeof pipeline>>, false>>;

// Three stages: each output feeds the next, and the chain's output is the last one.
const countLabel = Task.of('countLabel', (focus: Focus<Summary>) => focus.put('length', focus.at('label').get().length));
const threeStages = markDirty.then(summarize).then(countLabel);
type _ThreeStages = Expect<Equal<Out<typeof threeStages>, Summary & { length: number }>>;

// A state-preserving stage keeps the state it reads.
const logRepo = b.task('logRepo', (focus) => focus);
const twoRepoStages = logRepo.then(logRepo);
type _SameState = Expect<Equal<Out<typeof twoRepoStages>, Repo>>;

// Executing the chain types the result by the last output.
const ran: Result<Summary> = Flow.of<Repo>({ repo: 'berylx-ts' }).call(pipeline);
declare const finished: Ok<Summary & { length: number }>;
const finishedLength: number = finished.focus.at('length').get();

// ------------------------------------------------------------------
// par: same input, the strict merge keeps both outputs
// ------------------------------------------------------------------

const markStale = b.task('markStale', (focus) => focus.put('stale', false));
const both = markDirty.par(markStale);
type _ParInput = Expect<Equal<In<typeof both>, Repo>>;
type _ParOutput = Expect<Equal<Out<typeof both>, Repo & { dirty: boolean } & Repo & { stale: boolean }>>;
const bothFlags = both.then(
  Task.of('readBoth', (focus: Focus<Repo & { dirty: boolean; stale: boolean }>) => focus),
);
type _ParFeedsNext = Expect<Equal<Out<typeof bothFlags>, Repo & { dirty: boolean; stale: boolean }>>;

// A supplied reducer decides the output: keepLeft folds back to the input snapshot.
const snapshotOnly = markDirty.par(markStale).reduce(Merge.keepLeft<Repo>());
type _ReducedOutput = Expect<Equal<Out<typeof snapshotOnly>, Repo>>;
// After reduce, adding a branch keeps the reducer's state instead of intersecting.
const snapshotStill = snapshotOnly.par(markDirty).workers(2).accumulate();
type _ReducedPar = Expect<Equal<Out<typeof snapshotStill>, Repo>>;
// A reducer must accept the snapshot and every branch output; Repo does.
const strictAgain = markDirty.par(markStale).reduce(Merge.strict<Repo>());
type _StrictReduce = Expect<Equal<Out<typeof strictAgain>, Repo>>;
const keptRight = markDirty.par(markStale).reduce(Merge.keepRight<Repo>());
type _KeepRight = Expect<Equal<Out<typeof keptRight>, Repo>>;
// Built with the constructor, the branch outputs are the input state.
const constructed = new Parallel([logRepo, logRepo]).reduce(Merge.keepLeft<Repo>());
type _Constructed = Expect<Equal<Out<typeof constructed>, Repo>>;

// ------------------------------------------------------------------
// When / Else: the first matching arm's output, so the union of arm outputs
// ------------------------------------------------------------------

const toSummary = b.task('toSummary', (focus) => Focus.of<Summary>({ label: focus.at('repo').get() }));
const branch = b.when('named', (focus) => focus.at('repo').get() !== '').then(markDirty).or(Else.then(toSummary));
type _BranchOutput = Expect<Equal<Out<typeof branch>, (Repo & { dirty: boolean }) | Summary>>;
type _BranchNotUnknown = Expect<Equal<IsUnknown<Out<typeof branch>>, false>>;

// ------------------------------------------------------------------
// Catch and rescueWith: Ok passes through, Err runs the handler
// ------------------------------------------------------------------

// A Catch boundary yields its input on Ok and the handler's output on a caught Err.
const recover = b.catch('recover', null, {}, (_error, focus) => focus.put('recovered', true));
type _CatchOutput = Expect<Equal<Out<typeof recover>, Repo | (Repo & { recovered: boolean })>>;
const guarded = logRepo.then(recover);
type _CatchInSequence = Expect<Equal<Out<typeof guarded>, Repo | (Repo & { recovered: boolean })>>;

// A Catch with no handler type to infer keeps the boundary's own state.
const plainCatch = Catch.of<Repo>('plain', logRepo);
type _PlainCatch = Expect<Equal<Out<typeof plainCatch>, Repo>>;

// rescueWith: the body's output or the handler's output.
const rescued = markDirty.rescueWith(toSummary);
type _RescueOutput = Expect<Equal<Out<typeof rescued>, (Repo & { dirty: boolean }) | Summary>>;
const rescuedByBlock = markDirty.rescueWith(null, 'fallback', (_error, focus) => focus.put('failed', true));
type _RescueBlockOutput = Expect<
  Equal<Out<typeof rescuedByBlock>, (Repo & { dirty: boolean }) | (Repo & { failed: boolean })>
>;

// ------------------------------------------------------------------
// Negative controls
// ------------------------------------------------------------------

// @ts-expect-error An existing key accepts only its own value type
repo.put('repo', 42);

// @ts-expect-error A scalar has no keys to add
order.at('total').put('cents', 100);

// @ts-expect-error The next stage reads "dirty", which the first stage does not produce
logRepo.then(summarize);

// @ts-expect-error The next stage's input must be the previous stage's output (Summary has no "repo")
summarize.then(logRepo);

// @ts-expect-error A widened field is typed: dirty is a boolean, not a string
const dirtyText: string = dirty.at('dirty').get();

// @ts-expect-error The chain's output is Summary, not the first input
const wrongRan: Result<Repo> = Flow.of<Repo>({ repo: 'x' }).call(pipeline);

// @ts-expect-error par branches read the same input; Summary is not Repo
markDirty.par(countLabel);

// @ts-expect-error keepLeft returns the input snapshot, so the branches' fields are not in the output
const keptFlags: BerylxNode<Repo, Repo & { dirty: boolean }> = markDirty.par(markStale).reduce(Merge.keepLeft<Repo>());

// @ts-expect-error The fold hands the reducer the Repo snapshot, which is not a Summary
markDirty.par(markStale).reduce(Merge.keepLeft<Summary>());

// @ts-expect-error The snapshot Repo has neither dirty nor stale, so it does not fit this reducer
markDirty.par(markStale).reduce(Merge.strict<Repo & { dirty: boolean; stale: boolean }>());

// @ts-expect-error After reduce, a new branch's output must fit the reducer's state (Summary is not Repo)
snapshotOnly.par(b.task('toSummary2', (focus) => Focus.of<Summary>({ label: focus.at('repo').get() })));

// @ts-expect-error On a union, "dirty" exists on one member as boolean, so it is not a new key
either.put('dirty', 'notbool');

// @ts-expect-error The array element's new key is optional, not number
const firstBRequired: number = listPut.at('items').at(0).at('b').get();

// @ts-expect-error A Catch on Ok yields its input, so its output is not only the handler's
const onlyRecovered: BerylxNode<Repo, Repo & { recovered: boolean }> = recover;

export {
  dirty,
  dirtyFlag,
  stillRepo,
  twice,
  renamed,
  withEmail,
  email,
  stillTotal,
  stillName,
  cleaned,
  pipeline,
  threeStages,
  twoRepoStages,
  ran,
  finishedLength,
  both,
  bothFlags,
  branch,
  guarded,
  plainCatch,
  rescued,
  rescuedByBlock,
  dirtyText,
  wrongRan,
  onlyRecovered,
  snapshotOnly,
  snapshotStill,
  strictAgain,
  keptFlags,
  keptRight,
  constructed,
  eitherFresh,
  listPut,
  firstB,
  firstA,
  pairPut,
  pairB,
  pairC,
  firstBRequired,
};

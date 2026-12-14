export { VERSION } from './version.js';

// Core state and execution
export { BerylxError, type BerylxErrorContext } from './error.js';
export { Ok, Err, ResultOps, type Result, type Callable } from './result.js';
export { Focus, KeyError, type PathKey, type PathAt, type KeysAt, type ExtendAt, type AnyKeysAt } from './focus.js';
export { Root, type RootEvent, type RootOptions } from './root.js';
export { Flow } from './flow.js';
export { State } from './state.js';
export { Merge, type Reducer } from './merge.js';
export { Perform, defineEffect, type EffectRef, type EffectPayloadArgs } from './perform.js';
export { ControlSignal } from './control-signal.js';

// Workflow combinators
export { Task, type TaskBlock, type TaskReturn, type TaskInput, type TaskOutput } from './task.js';
export { AsyncTask, type AsyncTaskBlock, type AsyncTaskInput, type AsyncTaskOutput } from './async-task.js';
export { Sequence } from './sequence.js';
export { Parallel, type ParallelOnErr, type ParallelJoin, type ParallelReducer } from './parallel.js';
export { When, Else, Branch, type Predicate, type BranchArm } from './branch.js';
export {
  Rescue,
  Catch,
  RescueBlock,
  type RescueHandler,
  type RescueHandlerBlock,
  type CatchOptions,
} from './rescue.js';
export {
  Retry,
  type BackoffPreset,
  type BackoffFn,
  type BackoffStrategy,
  type RetryStateMode,
  type RetryAttemptInfo,
  type RetryOptions,
  type RetryInput,
  type NormalizedRetryPolicy,
} from './retry.js';
export {
  RateLimiter,
  Throttle,
  type ThrottleStrategy,
  type SleepFn,
  type RateLimiterOptions,
  type RateLimiterSnapshot,
  type AcquireResult,
  type ThrottleOptions,
} from './throttle.js';
export { Workflow } from './workflow.js';
export { berylx, type Berylx } from './scoped.js';
export { Graph } from './graph.js';
export {
  Timeline,
  ExecutablePlan,
  KeyframeTrack,
  TimelineError,
  predicates as timelinePredicates,
  type Clock,
  type BeatOrigin,
  type CalendarOrigin,
  type CronField,
  type CronSelection,
  type ResolvedCronSelection,
  type Observation,
  type Predicate as TimelinePredicate,
  type TaskKind as TimelineTaskKind,
  type TaskRef as TimelineTaskRef,
  type TaskState as TimelineTaskState,
  type TimelineEvent,
} from './timeline.js';
export {
  BERYLX_HUMAN_LOGIN,
  BerylxTimeline,
  BerylxTimelinePlan,
  waitForHumanLogin,
} from './timeline/berylx.js';

// Effect interpreter
export { EffectTree, type DryRun } from './effect-tree/index.js';
export * as Darkcore from './darkcore/browser.js';

// Host and cray compatibility adapters
export { attachRoot, type AttachRootOptions } from './attach.js';
export {
  CraySuccess,
  CrayFailure,
  Cray,
  fromCrayResult,
  toCrayResult,
  type CrayResult,
} from './cray-compat.js';

// Node contracts
export type { BerylxNode, NamedNode } from './node.js';

// Convenience helpers
import { Focus as FocusClass } from './focus.js';
import { Flow as FlowClass } from './flow.js';
import { Task as TaskClass, type TaskBlock } from './task.js';
import type { BerylxNode } from './node.js';
import type { Result } from './result.js';

/** Alias for Focus. */
export const Lay = FocusClass;

/** Execute a workflow through Flow from the supplied state; the result carries its output R. */
export function run<S = any, R = S>(workflow: BerylxNode<S, R>, focus: unknown): Result<R> {
  return (FlowClass.of(focus) as FlowClass<S>).call(workflow);
}

export function task<S, R>(name: string, block: TaskBlock<S, R>): TaskClass<S, R> {
  return TaskClass.of(name, block);
}

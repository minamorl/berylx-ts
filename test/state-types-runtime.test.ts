// Runtime counterparts of test/types/state-flow.types.ts: the values the
// interpreter produces carry the fields the types claim.

import { describe, expect, it } from 'vitest';
import { berylx, Catch, Else, Flow, Focus, Merge, Ok, Task } from '../src/index.js';

interface Repo {
  repo: string;
}

const b = berylx<Repo>();
const markDirty = b.task('markDirty', (focus) => focus.put('dirty', true));
const markStale = b.task('markStale', (focus) => focus.put('stale', false));
const start = { repo: 'berylx-ts' };

describe('state types at runtime', () => {
  it('put on a new key adds the field, and on an existing key replaces it', () => {
    const focus = Focus.of<Repo>(start);
    expect(focus.put('dirty', true).toObject()).toEqual({ repo: 'berylx-ts', dirty: true });
    expect(focus.put('repo', 'x').toObject()).toEqual({ repo: 'x' });
    expect(Focus.of({ user: { name: 'mina' } }).at('user').put('email', 'm@x').toObject()).toEqual({
      user: { name: 'mina', email: 'm@x' },
    });
  });

  it('put under an array index adds the key to that element only, matching the optional type', () => {
    const focus = Focus.of({ items: [{ a: 1 }, { a: 2 }] });
    const next = focus.at('items').at(0).put('b', 1);
    expect(next.toObject()).toEqual({ items: [{ a: 1, b: 1 }, { a: 2 }] });
    expect(next.at('items').at(1).at('b').get({ default: undefined })).toBeUndefined();

    const pair = Focus.of<{ pair: [{ a: number }, { c: string }] }>({ pair: [{ a: 1 }, { c: 'x' }] });
    expect(pair.at('pair').at(0).put('b', 2).toObject()).toEqual({ pair: [{ a: 1, b: 2 }, { c: 'x' }] });
  });

  it('then feeds the widened output into the next stage', () => {
    const label = Task.of('label', (focus: Focus<Repo & { dirty: boolean }>) =>
      Focus.of({ label: focus.at('dirty').get() ? 'dirty' : 'clean' }),
    );
    const result = Flow.of<Repo>(start).call(markDirty.then(label));
    expect(result).toBeInstanceOf(Ok);
    expect(result.focus.toObject()).toEqual({ label: 'dirty' });
  });

  it('par under the strict merge keeps both outputs', () => {
    const result = Flow.of<Repo>(start).call(markDirty.par(markStale));
    expect(result.focus.toObject()).toEqual({ repo: 'berylx-ts', dirty: true, stale: false });
  });

  it('a reducer supplied with reduce decides the output, and par keeps it', () => {
    const reduced = markDirty.par(markStale).reduce(Merge.keepLeft<Repo>());
    expect(reduced.join).toBe('reduced');
    expect(Flow.of<Repo>(start).call(reduced).focus.toObject()).toEqual({ repo: 'berylx-ts' });

    const extended = reduced.par(markDirty).workers(2).accumulate();
    expect(extended.join).toBe('reduced');
    expect(Flow.of<Repo>(start).call(extended).focus.toObject()).toEqual({ repo: 'berylx-ts' });
    expect(markDirty.par(markStale).join).toBe('merge');

    // keepRight<Repo> returns the last branch, which has the Repo fields its type claims.
    const right = Flow.of<Repo>(start).call(markDirty.par(markStale).reduce(Merge.keepRight<Repo>()));
    expect(right.focus.toObject()).toEqual({ repo: 'berylx-ts', stale: false });
  });

  it('a branch yields the output of the arm that ran', () => {
    const toSummary = b.task('toSummary', (focus) => Focus.of({ label: focus.at('repo').get() }));
    const branch = b
      .when('empty', (focus) => focus.at('repo').get() === '')
      .then(markDirty)
      .or(Else.then(toSummary));
    expect(Flow.of<Repo>({ repo: '' }).call(branch).focus.toObject()).toEqual({ repo: '', dirty: true });
    expect(Flow.of<Repo>(start).call(branch).focus.toObject()).toEqual({ label: 'berylx-ts' });
  });

  it('a Catch passes Ok through and replaces a caught Err with the handler output', () => {
    const recover = Catch.of<Repo, Repo & { recovered: boolean }>('recover', null, {}, (_error, focus) =>
      focus.put('recovered', true),
    );
    const fail = b.task('fail', (focus) => focus.reject('boom'));
    const rename = b.task('rename', (focus) => focus.at('repo').set('renamed'));
    expect(Flow.of<Repo>(start).call(rename.then(recover)).focus.toObject()).toEqual({ repo: 'renamed' });
    expect(Flow.of<Repo>(start).call(fail.then(recover)).focus.toObject()).toEqual({
      repo: 'berylx-ts',
      recovered: true,
    });
  });
});

// Test intent: tests/intent/reopen-keeps-edited-copy.md (saving an imported transcript's map again).
import { expect, it, vi } from 'vitest';
const store = vi.hoisted(() => ({ opened: null, replaced: [] }));
vi.mock('./threadsLibraryStore.js', () => ({
  openThreadsArtifact: async () => store.opened,
  replaceSavedArtifact: async (bundle, options) => { if (store.changed) { const record = store.changed; store.changed = null; store.opened = { outcome: 'different', edited: true, record }; throw Object.assign(new Error('changed'), { record }); } if (store.broken) throw new Error('full'); store.replaced.push([bundle, options]); return { id: options.asked.id, bundle }; },
}));
import { saveImportedMap } from './saveImportedMap.js';

const source = { sourceName: 'talk.txt' }, map = { conversation_title: 'Synthetic' };
const save = (opened, answer) => {
  store.opened = { record: { id: 'saved' }, edited: false, ...opened }; store.replaced = [];
  const ask = vi.fn(() => answer);
  return saveImportedMap(map, source, ask).then(record => ({ record, asked: ask.mock.calls.length, replaced: store.replaced }));
};
it.each(['new', 'same'])('%s: it is stored already, so nothing is asked or replaced', async outcome => {
  expect(await save({ outcome })).toEqual({ record: { id: 'saved' }, asked: 0, replaced: [] });
});
it.each(['different', 'kept'])('%s: a copy nobody changed is replaced without a question, in its own place', async outcome => {
  expect(await save({ outcome })).toEqual({ record: { id: 'saved', bundle: map }, asked: 0, replaced: [[map, { ...source, asked: { id: 'saved' } }]] });
});
it.each(['different', 'kept'])('%s: a changed copy is a question, and no writes nothing', async outcome => {
  expect(await save({ outcome, edited: true }, false)).toEqual({ record: null, asked: 1, replaced: [] });
  expect((await save({ outcome, edited: true }, true)).replaced).toHaveLength(1);
});
it('a second copy that was kept on purpose is a question', async () => {
  expect(await save({ outcome: 'different', record: { id: 'saved', copy: 2 } }, false)).toEqual({ record: null, asked: 1, replaced: [] });
});
it('a copy that another tab changed meanwhile is asked about, as it is now, and a no writes nothing', async () => {
  for (const answer of [true, false]) {
    store.changed = { id: 'saved' };
    const { record, asked, replaced } = await save({ outcome: 'different' }, answer);
    expect([asked, replaced.length, record === null]).toEqual([1, answer ? 1 : 0, !answer]);
  }
});
it('any other failure is passed on', async () => {
  store.broken = true; await expect(save({ outcome: 'different' })).rejects.toThrow('full'); store.broken = false;
});

// Test intent: tests/intent/reopen-keeps-edited-copy.md. The built Site and its real browser library. Synthetic maps.
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

const map = (edit = {}) => ({
  format: 'lct.threads', format_version: 2, conversation_id: 'synthetic-garden', conversation_title: 'Synthetic garden', executive_summary: '',
  graph_data: [{ id: 'm', semantic_level: 1, semantic_type: 'chunk', node_name: 'Garden watering', speaker_id: 'S1', source_ref: { utterance_ids: ['u1'] } }],
  edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' },
  utterances: [{ id: 'u1', text: 'Plants need water.', speaker_id: 'S1', sequence_number: 1 }], full_transcript: 'Plants need water.', ...edit,
});
const file = (value = map(), name = 'garden.threads') => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
const choose = page => page.locator('input[type=file]').first();
const library = page => page.evaluate(async () => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open('lct_threads_library'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const rows = await new Promise(resolve => { const q = db.transaction('artifacts').objectStore('artifacts').getAll(); q.onsuccess = () => resolve(q.result); }); db.close();
  return rows.map(row => ({ id: row.id.replace(/~[\da-f-]{36}$/, ` copy ${row.copy}`), name: row.bundle.utterances[0].speaker_display ?? row.bundle.utterances[0].speaker_name ?? null, title: row.bundle.conversation_title })).sort((a, b) => a.id.localeCompare(b.id));
});
async function rename(page, name) {
  await page.getByLabel('More options').click();
  await page.getByRole('button', { name: 'Open source' }).click();
  await page.getByText('Name the speakers').click();
  await page.getByLabel('Speaker name').fill(name);
  await page.getByLabel('Speaker name').press('Enter');
  await expect.poll(async () => (await library(page))[0].name).toBe(name);
}
const shown = page => expect(page.getByText('Garden watering').first()).toBeVisible();
async function openFromLibrary(page, value) { await page.goto('/browse'); await choose(page).setInputFiles(file(value)); }

test('a reload after opening a file from the Library keeps the edits', async ({ page }) => {
  const site = await mockSiteApi(page);
  await openFromLibrary(page); await shown(page); await rename(page, 'Asha');
  await page.reload(); await shown(page);
  await page.waitForTimeout(800); // a save that overwrote them would have landed by now
  expect(await library(page)).toEqual([{ id: 'synthetic-garden', name: 'Asha', title: 'Synthetic garden' }]);
  await site.expectClean();
});

const mine = [{ id: 'synthetic-garden', name: 'Asha', title: 'Synthetic garden' }];
const version2 = map({ conversation_title: 'Synthetic garden, second pass' });
const choice = page => page.getByRole('dialog');
const answer = (page, name) => choice(page).getByRole('button', { name: new RegExp(`^${name}`) }).click();
async function editedCopy(page) { await openFromLibrary(page); await shown(page); await rename(page, 'Asha'); }

test('the same file opened again shows the saved copy, says so, and offers the file; nothing is written over', async ({ page }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page);
  await openFromLibrary(page); await shown(page);
  await expect(page.getByText('This is your saved copy, with your changes.')).toBeVisible();
  await expect(choice(page)).toHaveCount(0); expect(await library(page)).toEqual(mine);
  await page.getByRole('button', { name: 'Use the file instead' }).click();
  await expect(choice(page)).toContainText('It has your changes; the file does not.');
  await answer(page, 'Open my copy'); await shown(page); expect(await library(page)).toEqual(mine);
  await site.expectClean();
});

test('another version asks; until the answer nothing is written, and closing the page loses nothing', async ({ page }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page); await openFromLibrary(page, version2);
  await expect(choice(page)).toContainText('a different version of it, and your copy may have changes of yours');
  await expect(choice(page).getByRole('button', { name: /^Open my copy/ })).toBeFocused();
  expect(await library(page)).toEqual(mine);
  await page.reload(); await expect(choice(page)).toBeVisible(); expect(await library(page)).toEqual(mine);
  await page.goto('/browse'); expect(await library(page)).toEqual(mine);
  await site.expectClean();
});

test('"Open my copy" keeps it, and a reload does not ask again', async ({ page }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page); await openFromLibrary(page, version2); await answer(page, 'Open my copy'); await shown(page);
  expect(await library(page)).toEqual(mine);
  await page.reload(); await shown(page); await expect(choice(page)).toHaveCount(0); expect(await library(page)).toEqual(mine);
  await site.expectClean();
});

test('"Keep both": two copies, each found by its own version, each edited on its own', async ({ page }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page); await openFromLibrary(page, version2); await answer(page, 'Keep both'); await shown(page);
  const second = { id: 'synthetic-garden copy 2', name: null, title: 'Synthetic garden, second pass' };
  expect(await library(page)).toEqual([...mine, second]);
  await page.getByLabel('More options').click(); await page.getByRole('button', { name: 'Open source' }).click(); await page.getByText('Name the speakers').click();
  await page.getByLabel('Speaker name').fill('Bala'); await page.getByLabel('Speaker name').press('Enter');
  await expect.poll(() => library(page)).toEqual([...mine, { ...second, name: 'Bala' }]);
  await page.reload(); await shown(page); expect(await library(page)).toEqual([...mine, { ...second, name: 'Bala' }]); // the second file's copy
  await openFromLibrary(page); await shown(page); await expect(choice(page)).toHaveCount(0); // and the first file's
  expect(await library(page)).toEqual([...mine, { ...second, name: 'Bala' }]);
  await page.goto('/browse'); await expect(page.getByText('Synthetic garden, second pass (copy 2)').first()).toBeVisible();
  await page.getByText('Synthetic garden, second pass (copy 2)').first().click(); await shown(page);
  await openFromLibrary(page, map({ conversation_title: 'A third' })); await answer(page, 'Keep both'); await shown(page);
  expect((await library(page)).map(row => row.id)).toEqual(['synthetic-garden', 'synthetic-garden copy 2', 'synthetic-garden copy 3']);
  await site.expectClean();
});

test('"Replace my copy" asks once more; no changes nothing, yes replaces', async ({ page }) => {
  const site = await mockSiteApi(page), asked = []; let yes = false;
  page.on('dialog', dialog => { asked.push(dialog.message()); return yes ? dialog.accept() : dialog.dismiss(); });
  await editedCopy(page); await openFromLibrary(page, version2);
  await answer(page, 'Replace my copy'); expect(asked[0]).toContain('Your changes in it will be lost'); expect(await library(page)).toEqual(mine); await expect(choice(page)).toBeVisible();
  yes = true; await answer(page, 'Replace my copy'); await shown(page);
  expect(await library(page)).toEqual([{ id: 'synthetic-garden', name: null, title: 'Synthetic garden, second pass' }]);
  await site.expectClean();
});

test('a copy from before versions were kept is never replaced: the file it came from is a question too', async ({ page }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page);
  await page.evaluate(async () => {
    const db = await new Promise(resolve => { const r = indexedDB.open('lct_threads_library'); r.onsuccess = () => resolve(r.result); });
    const tx = db.transaction('artifacts', 'readwrite'), store = tx.objectStore('artifacts');
    store.get('synthetic-garden').onsuccess = event => { const record = event.target.result; delete record.versions; delete record.opened; delete record.instance; store.put(record); };
    await new Promise(resolve => { tx.oncomplete = resolve; }); db.close();
  });
  await openFromLibrary(page); await expect(choice(page)).toBeVisible(); expect(await library(page)).toEqual(mine);
  await answer(page, 'Open my copy'); await shown(page); await openFromLibrary(page); await shown(page); await expect(choice(page)).toHaveCount(0);
  await site.expectClean();
});

test('a ?src= link and a reload of it keep the edited copy', async ({ page, baseURL }) => {
  const site = await mockSiteApi(page); let served = map();
  await page.route('**/shared/garden.threads', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(served) }));
  const link = `/view?src=${encodeURIComponent(`${baseURL}/shared/garden.threads`)}`;
  await page.goto(link); await shown(page); await rename(page, 'Asha');
  await page.reload(); await shown(page); expect(await library(page)).toEqual(mine);
  served = version2; await page.reload(); await expect(choice(page)).toBeVisible(); expect(await library(page)).toEqual(mine);
  await site.expectClean();
});

for (const [name, value, then] of [['the same file', map(), shown], ['another version', version2, page => expect(choice(page)).toBeVisible()]]) {
  test(`a file dropped on the map page itself is treated the same: ${name}`, async ({ page }) => {
    const site = await mockSiteApi(page);
    await editedCopy(page); await page.goto('/privacy'); await page.goto('/view'); await choose(page).setInputFiles(file(value)); await then(page); expect(await library(page)).toEqual(mine);
    await site.expectClean();
  });
}

test('the key order of a file does not make it another version, and an unedited copy reopens without a word', async ({ page }) => {
  const site = await mockSiteApi(page);
  await openFromLibrary(page); await shown(page); await expect.poll(async () => (await library(page)).length).toBe(1);
  await openFromLibrary(page, Object.fromEntries(Object.entries(map()).reverse())); await shown(page);
  await expect(choice(page)).toHaveCount(0); await expect(page.getByText('This is your saved copy')).toHaveCount(0);
  await site.expectClean();
});

test('a library that cannot be read opens the file, says it is not saved, and a later edit goes beside the copy that is there', async ({ page }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page);
  await page.addInitScript(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, ...rest) { if (name === 'lct_threads_library' && !sessionStorage.getItem('heal')) throw new DOMException('no', 'SecurityError'); return open.call(this, name, ...rest); }; });
  await page.goto('/privacy'); await page.goto('/view'); await choose(page).setInputFiles(file()); await shown(page);
  await expect(page.getByRole('alert').filter({ hasText: 'Open, but not saved' })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('heal', '1'));
  await page.getByLabel('More options').click(); await page.getByRole('button', { name: 'Open source' }).click(); await page.getByText('Name the speakers').click();
  for (const name of ['Bala', 'Bala Two']) { await page.getByLabel('Speaker name').fill(name); await page.getByLabel('Speaker name').press('Enter'); }
  await expect.poll(() => library(page)).toEqual([...mine, { id: 'synthetic-garden copy 2', name: 'Bala Two', title: 'Synthetic garden' }]);
  await site.expectClean();
});

test('a library that does not answer does not hold the map back for ever', async ({ page }) => {
  test.setTimeout(45_000);
  const site = await mockSiteApi(page);
  await page.addInitScript(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, ...rest) { return name === 'lct_threads_library' ? {} : open.call(this, name, ...rest); }; });
  await page.goto('/privacy'); await page.goto('/view'); await choose(page).setInputFiles(file());
  await expect(page.getByText('Loading the conversation map')).toBeVisible();
  await expect(page.getByText('Garden watering').first()).toBeVisible({ timeout: 12_000 });
  await expect(page.getByRole('alert').filter({ hasText: 'did not answer' })).toBeVisible();
  await site.expectClean();
});

test('two tabs: the copy that is kept is the one stored last', async ({ page, context }) => {
  const site = await mockSiteApi(page);
  await editedCopy(page); await openFromLibrary(page, version2); await expect(choice(page)).toBeVisible();
  const other = await context.newPage(); await mockSiteApi(other); await other.goto('/view/synthetic-garden'); await other.getByText('Garden watering').first().waitFor(); await rename(other, 'Asha Two');
  await answer(page, 'Open my copy'); await shown(page); expect((await library(page))[0].name).toBe('Asha Two');
  await site.expectClean();
});

test('the question fits a 320 px screen and is worked by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const site = await mockSiteApi(page);
  await openFromLibrary(page); await shown(page); await openFromLibrary(page, version2); await expect(choice(page)).toBeVisible();
  await expect(choice(page)).not.toContainText('changes of yours'); // it was not changed
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.keyboard.press('Tab'); await expect(choice(page).getByRole('button', { name: /^Keep both/ })).toBeFocused();
  await page.keyboard.press('Enter'); await shown(page); expect((await library(page)).map(row => row.id)).toEqual(['synthetic-garden', 'synthetic-garden copy 2']);
  await site.expectClean();
});

// The library module alone, in a real browser's storage: what the page cannot reach in one test.
let script;
test.beforeAll(async () => {
  const [bundle] = [await build({ configFile: false, logLevel: 'error', build: { write: false, minify: false, lib: {
    entry: fileURLToPath(new URL('../../src/services/threadsLibraryStore.js', import.meta.url)), name: 'library', formats: ['iife'] } } })].flat();
  script = bundle.output[0].code;
});
async function openLibrary(context, baseURL) {
  const page = await context.newPage();
  await page.route(`${baseURL}/**`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>library</title>' }));
  await page.goto(`${baseURL}/library-store-test`);
  await page.addScriptTag({ content: `${script}
    Object.assign(window, library);
    window.f = (edit, id = 'm') => ({ format: 'lct.threads', format_version: 2, conversation_id: id, conversation_title: 'A map', edges: [], utterances: [], edit,
      graph_data: [{ id: 'n1', node_name: 'Node', summary: 'Summary' }], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' } });
    window.open_ = async edit => { const r = await openThreadsArtifact(f(edit)); return { outcome: r.outcome, edited: r.edited, id: r.record.id, has: r.record.bundle.edit }; };
    window.edit = (of, edit) => rememberThreadsArtifact(f(edit), () => ({ of }));
    window.all = async () => (await listThreadsLibraryRecords()).map(r => r.bundle.edit).sort();
    window.put = row => new Promise(done => { const r = indexedDB.open('lct_threads_library'); r.onsuccess = () => { const t = r.result.transaction('artifacts', 'readwrite'); t.objectStore('artifacts').put(row); t.oncomplete = () => { r.result.close(); done(); }; }; });` });
  return page;
}
const inLibrary = (name, body) => test(`library: ${name}`, async ({ context, baseURL }) => { const page = await openLibrary(context, baseURL); await body(code => page.evaluate(code), () => openLibrary(context, baseURL)); });

inLibrary('opening a download of the changed copy does not make it unchanged', async run => {
  expect(await run(async () => { const { record } = await window.openThreadsArtifact(window.f('F1')); await window.edit(record, 'mine'); await window.open_('mine'); return window.open_('F2'); }))
    .toMatchObject({ outcome: 'different', edited: true, has: 'mine' });
});
inLibrary('a copy nobody changed is known to be that, and one from before this rule is not', async run => {
  expect(await run(async () => { await window.open_('F1'); return window.open_('F2'); })).toMatchObject({ outcome: 'different', edited: false });
  expect(await run(async () => { await window.put({ id: 'm', title: 'x', bundle: window.f('old') }); await window.open_('old'); return window.open_('F2'); })).toMatchObject({ outcome: 'different', edited: true });
});
inLibrary('after "keep both" a version opens its own copy, also when it was the version of the first', async run => {
  expect(await run(async () => {
    const { record } = await window.openThreadsArtifact(window.f('F1')); await window.edit(record, 'mine');
    const second = await window.saveArtifactBeside(window.f('F1')); await window.edit(second, 'second, changed');
    return [(await window.open_('F1')).has, await window.all()];
  })).toEqual(['second, changed', ['mine', 'second, changed']]);
});
inLibrary('an edit of a copy that was removed and replaced in another tab lands on neither', async (run, other) => {
  await run(async () => { window.copy = (await window.openThreadsArtifact(window.f('F1'))).record; window.second = await window.saveArtifactBeside(window.f('F2')); });
  const tab = await other();
  await tab.evaluate(async () => { for (const id of (await window.listThreadsLibraryRecords()).map(r => r.id)) await window.removeThreadsLibraryRecord(id); const { record } = await window.openThreadsArtifact(window.f('F3')); await window.edit(record, 'theirs'); });
  expect(await run(async () => {
    const first = await window.edit(window.copy, 'mine 1'); await window.edit(first, 'mine 2'); await window.edit(window.second, 'mine B');
    return window.all();
  })).toEqual(['mine 2', 'mine B', 'theirs']);
});
inLibrary('an edit of a copy that was replaced by the file in another tab goes beside it', async run => {
  expect(await run(async () => {
    const { record } = await window.openThreadsArtifact(window.f('F1')); await window.replaceSavedArtifact(window.f('F2'), { asked: record }); await window.edit(record, 'mine');
    return window.all();
  })).toEqual(['F2', 'mine']);
});
inLibrary('a copy from before this rule, opened from the Library, does not land on what replaced it in another tab', async (run, other) => {
  await run(async () => { await window.listThreadsLibraryRecords(); await window.put({ id: 'm', title: 'x', bundle: window.f('old') }); window.copy = await window.getThreadsLibraryRecord('m'); });
  const tab = await other();
  await tab.evaluate(async () => { const { record } = await window.openThreadsArtifact(window.f('F2')); await window.edit(await window.replaceSavedArtifact(window.f('F2'), { asked: record }), 'theirs'); });
  expect(await run(async () => { const first = await window.edit(window.copy, 'mine 1'); await window.edit(first, 'mine 2'); return window.all(); })).toEqual(['mine 2', 'theirs']);
  // Opening it in another tab alone changes nothing: the edit is still an edit of it.
  expect(await run(async () => { for (const { id } of await window.listThreadsLibraryRecords()) await window.removeThreadsLibraryRecord(id); await window.put({ id: 'm', title: 'x', bundle: window.f('old') }); const copy = await window.getThreadsLibraryRecord('m'); await window.open_('old'); await window.edit(copy, 'mine'); return window.all(); })).toEqual(['mine']);
});
inLibrary('a version opens the copy that was made from it and used last, the changed one before an untouched one', async run => {
  expect(await run(async () => { await window.open_('F1'); await window.rememberThreadsArtifact(window.f('mine'), () => ({ unopened: window.f('F1') })); return (await window.open_('F1')).has; })).toBe('mine');
});
inLibrary('a copy that comes back with an edit is still that copy', async run => {
  expect(await run(async () => {
    const { record } = await window.openThreadsArtifact(window.f('F1')); const second = await window.saveArtifactBeside(window.f('F2'));
    await window.removeThreadsLibraryRecord(record.id); await window.removeThreadsLibraryRecord(second.id); const back = await window.edit(second, 'second, changed');
    return [back.title, await window.open_('F2')];
  })).toEqual(['A map (copy 2)', expect.objectContaining({ outcome: 'kept', has: 'second, changed' })]);
});
inLibrary('replacing forgets the version that was replaced, so that one is a question again', async run => {
  expect(await run(async () => { const { record } = await window.openThreadsArtifact(window.f('F1')); await window.replaceSavedArtifact(window.f('F2'), { asked: record }); return [await window.open_('F2'), await window.open_('F1')]; }))
    .toMatchObject([{ outcome: 'same' }, { outcome: 'different', edited: false, has: 'F2' }]);
});
inLibrary('replacing refuses a copy that changed since the question, and gives it', async run => {
  expect(await run(async () => {
    const { record } = await window.openThreadsArtifact(window.f('F1')); await window.edit(record, 'theirs');
    const failure = await window.replaceSavedArtifact(window.f('F2'), { asked: record }).catch(error => error);
    return [failure.message, failure.record.bundle.edit, await window.all()];
  })).toEqual(['Your copy is not what it was when this question was asked.', 'theirs', ['theirs']]);
});
inLibrary('a map shown without an answer: its first edit is new here, or beside, and its file opens it', async run => {
  expect(await run(async () => {
    const made = await window.rememberThreadsArtifact(window.f('mine'), () => ({ unopened: window.f('F1') }));
    const beside = await window.rememberThreadsArtifact(window.f('mine too'), () => ({ unopened: window.f('F9') }));
    return [made.id, beside.copy, await window.open_('F1'), await window.open_('F9'), await window.all()];
  })).toEqual(['m', 2, expect.objectContaining({ outcome: 'kept', has: 'mine' }), expect.objectContaining({ outcome: 'kept', has: 'mine too' }), ['mine', 'mine too']]);
});
inLibrary('a stored copy that cannot be read is refused, not replaced, and does not hide the others', async run => {
  expect(await run(async () => {
    await window.listThreadsLibraryRecords(); await window.put({ id: 'm', title: 'x', bundle: { format: 'nonsense' } });
    const refused = await window.open_('F1').catch(error => error.message);
    await window.rememberThreadsArtifact(window.f('mine'), () => ({ unopened: window.f('F1') }));
    return [refused, (await window.open_('F1')).has, (await window.listThreadsLibraryRecords()).length];
  })).toEqual(['This file is not a .threads artifact.', 'mine', 2]);
});
inLibrary('a conversation whose own id looks like a second copy is another conversation', async run => {
  expect(await run(async () => { await window.open_('F1'); await window.saveArtifactBeside(window.f('F2')); return (await window.openThreadsArtifact(window.f('other', 'm~2'))).outcome; })).toBe('new');
});

// Test intent: tests/intent/library-save-order.md
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

const entry = fileURLToPath(new URL('../../src/services/threadsLibraryStore.js', import.meta.url));
let script;

test.beforeAll(async () => {
  const [bundle] = [await build({
    configFile: false, logLevel: 'error',
    build: { write: false, minify: false, lib: { entry, name: 'library', formats: ['iife'] } },
  })].flat();
  script = bundle.output[0].code;
});

/** A page of the Site's origin that holds nothing but the real library module. */
async function openLibrary(context, baseURL) {
  const page = await context.newPage();
  await page.route(`${baseURL}/**`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>library</title>' }));
  await page.goto(`${baseURL}/library-store-test`);
  await page.addScriptTag({ content: `${script}
    window.library = library;
    window.map = (edit, more = {}) => ({ format: 'lct.threads', format_version: 2, conversation_id: 'map-1', conversation_title: 'A map',
      graph_data: [[{ id: 'n1', node_name: 'Node', summary: 'Summary' }]], utterances: [], edges: [],
      edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' }, edit, ...more });
    // Makes the browser take delays[n] ms longer over the nth time the library is opened; 0 once they run out.
    window.opened = 0;
    window.slowOpens = delays => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (...args) {
        const request = {};
        setTimeout(() => {
          const real = open.apply(this, args);
          real.onupgradeneeded = event => { request.result = real.result; request.onupgradeneeded?.(event); };
          real.onsuccess = event => { request.result = real.result; request.onsuccess?.(event); };
          real.onerror = event => { request.error = real.error; request.onerror?.(event); };
        }, delays[window.opened++] || 0);
        return request;
      };
    };` });
  return page;
}

const stored = page => page.evaluate(() => window.library.getThreadsLibraryRecord('map-1'));

for (const [name, delays] of [
  // A save that opens the library twice (to read, then to write) is held before its write.
  ['the older save is held up part way', [0, 400]],
  // The earlier a save asks, the longer it waits.
  ['the older save is held up from the start', [400, 200, 0, 0]],
]) {
  test(`keeps the newer of two overlapping saves when ${name}`, async ({ context, baseURL }) => {
    const page = await openLibrary(context, baseURL);
    const done = await page.evaluate(async delays => {
      window.slowOpens(delays);
      const finished = [];
      const older = window.library.rememberThreadsArtifact(window.map('older')).then(record => finished.push(record.bundle.edit));
      await new Promise(resolve => setTimeout(resolve, 50));
      const newer = window.library.rememberThreadsArtifact(window.map('newer')).then(record => finished.push(record.bundle.edit));
      await Promise.all([older, newer]);
      return finished;
    }, delays);
    expect(done).toEqual(['older', 'newer']);
    expect((await stored(page)).bundle.edit).toBe('newer');
  });
}

test('keeps the newest of many saves asked for at once', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  await page.evaluate(async () => {
    window.slowOpens([300, 250, 200, 150, 100, 50]);
    await Promise.all([1, 2, 3, 4, 5].map(edit => window.library.rememberThreadsArtifact(window.map(edit))));
  });
  expect((await stored(page)).bundle.edit).toBe(5);
});

test('a map removed while a save of it was under way stays removed', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  await page.evaluate(async () => {
    window.slowOpens([300, 0, 0]);
    const save = window.library.rememberThreadsArtifact(window.map('older'));
    await window.library.removeThreadsLibraryRecord('map-1');
    await save;
  });
  expect(await stored(page)).toBeNull();
});

test('a map saved again after it was removed is kept', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  await page.evaluate(async () => {
    await window.library.rememberThreadsArtifact(window.map('older'));
    window.slowOpens([300, 0, 0]);
    const removed = window.library.removeThreadsLibraryRecord('map-1');
    await window.library.rememberThreadsArtifact(window.map('newer'));
    await removed;
  });
  expect((await stored(page)).bundle.edit).toBe('newer');
});

test('opening or listing maps waits for the saves and removals already asked for', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  const seen = await page.evaluate(async () => {
    const { rememberThreadsArtifact: save, removeThreadsLibraryRecord: remove, getThreadsLibraryRecord: get,
      getThreadsLibraryRecordByDriveFileId: getByDrive, listThreadsLibraryRecords: list } = window.library;
    await save(window.map('start'), { driveFileId: 'drive-1' });
    // Only the saves are slow; a read that did not wait would open the library at once.
    window.slowOpens([300, 300]);
    const saves = [save(window.map('older')), save(window.map('newer'))];
    const seen = (await Promise.all([get('map-1'), getByDrive('drive-1'), list().then(([record]) => record)])).map(record => record.bundle.edit);
    await Promise.all(saves);
    window.opened = 0;
    const failing = save(window.map('bad', { extra: () => {} })).catch(() => {});
    seen.push((await get('map-1')).bundle.edit);
    await failing;
    window.opened = 0;
    const removed = remove('map-1');
    seen.push((await list()).length, await get('map-1'));
    await removed;
    return seen;
  });
  expect(seen).toEqual(['newer', 'newer', 'newer', 'newer', 0, null]);
});

test('a failed save reports its own error, leaves the stored map and does not stop the next one', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  const { errors, between } = await page.evaluate(async () => {
    const error = promise => promise.then(() => 'saved', cause => `${cause.name}: ${cause.message}`);
    await window.library.rememberThreadsArtifact(window.map('kept'));
    // A function cannot be stored: the browser refuses the write itself.
    const unstorable = error(window.library.rememberThreadsArtifact(window.map('bad', { extra: () => {} })));
    const invalid = error(window.library.rememberThreadsArtifact({ ...window.map('bad'), format: 'other' }));
    const unopened = (async () => { await unstorable; const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = () => { throw new Error('storage is off'); };
      try { return await error(window.library.rememberThreadsArtifact(window.map('bad'))); } finally { IDBFactory.prototype.open = open; } })();
    const errors = [await unstorable, await invalid, await unopened];
    const between = (await window.library.getThreadsLibraryRecord('map-1')).bundle.edit;
    await window.library.rememberThreadsArtifact(window.map('next'));
    return { errors, between };
  });
  expect(errors[0]).toMatch(/^DataCloneError: /);
  expect(errors[1]).toBe('Error: This file is not a .threads artifact.');
  expect(errors[2]).toBe('Error: storage is off');
  expect(between).toBe('kept');
  expect((await stored(page)).bundle.edit).toBe('next');
});

test('a save waiting behind one that fails still runs', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  const outcomes = await page.evaluate(async () => (await Promise.allSettled([
    window.library.rememberThreadsArtifact(window.map('bad', { extra: () => {} })),
    window.library.rememberThreadsArtifact(window.map('newer')),
  ])).map(item => item.status));
  expect(outcomes).toEqual(['rejected', 'fulfilled']);
  expect((await stored(page)).bundle.edit).toBe('newer');
});

test('a later save keeps the first opening, the file name and the Drive link', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  const [first, second] = await page.evaluate(async () => {
    const first = await window.library.rememberThreadsArtifact(window.map('a'), { sourceName: 'talk.threads', driveFileId: 'drive-1' });
    await new Promise(resolve => setTimeout(resolve, 20));
    return [first, await window.library.rememberThreadsArtifact(window.map('b'))];
  });
  expect(second).toMatchObject({ sourceName: 'talk.threads', driveFileId: 'drive-1', firstOpenedAt: first.firstOpenedAt });
  expect(second.lastOpenedAt > first.lastOpenedAt).toBe(true);
  expect(await stored(page)).toEqual(second);
});

test('a save never lands inside another tab\'s save', async ({ context, baseURL }) => {
  const [one, two] = [await openLibrary(context, baseURL), await openLibrary(context, baseURL)];
  await one.evaluate(() => {
    window.slowOpens([0, 600]);
    window.saving = window.library.rememberThreadsArtifact(window.map('tab one'));
  });
  await one.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
  await two.evaluate(() => window.library.rememberThreadsArtifact(window.map('tab two'), { sourceName: 'talk.threads', driveFileId: 'drive-1' }));
  await one.evaluate(() => window.saving.then(() => undefined));
  // Tab two asked later, so its whole save is the one kept.
  expect(await stored(one)).toMatchObject({ bundle: { edit: 'tab two' }, sourceName: 'talk.threads', driveFileId: 'drive-1' });
});

test('two tabs saving many times each leave whole, ordered saves', async ({ context, baseURL }) => {
  const tabs = [await openLibrary(context, baseURL), await openLibrary(context, baseURL)];
  await tabs[0].evaluate(() => window.library.rememberThreadsArtifact(window.map('start'), { sourceName: 'talk.threads', driveFileId: 'drive-1' }));
  await Promise.all(tabs.map((tab, index) => tab.evaluate(async index => {
    await Promise.all(Array.from({ length: 25 }, (_, n) => window.library.rememberThreadsArtifact(window.map(`${index}:${n}`))));
  }, index)));
  const last = await stored(tabs[0]);
  expect(['0:24', '1:24']).toContain(last.bundle.edit);
  expect(last).toMatchObject({ sourceName: 'talk.threads', driveFileId: 'drive-1' });
});

test('a stored copy that cannot be read is refused, not overwritten', async ({ context, baseURL }) => {
  const page = await openLibrary(context, baseURL);
  const raw = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('lct_threads_library');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, get = db.transaction('artifacts').objectStore('artifacts').get('map-1');
      get.onsuccess = () => { db.close(); resolve(get.result.bundle.format); };
    };
  }));
  const outcome = await page.evaluate(async () => {
    await window.library.rememberThreadsArtifact(window.map('a'));
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('lct_threads_library');
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('artifacts', 'readwrite'), store = tx.objectStore('artifacts');
        store.get('map-1').onsuccess = event => store.put({ ...event.target.result, bundle: { format: 'unreadable' } });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    return window.library.rememberThreadsArtifact(window.map('b')).then(() => 'saved', cause => cause.message);
  });
  expect(outcome).toBe('This file is not a .threads artifact.');
  expect(await raw()).toBe('unreadable');
});

test('an edit keeps the file name and Drive link another tab stored, and gives its own back only when nothing is', async ({ context, baseURL }) => {
  const [first, second] = [await openLibrary(context, baseURL), await openLibrary(context, baseURL)];
  const save = (page, edit, options) => page.evaluate(([e, o]) => window.library.rememberThreadsArtifact(window.map(e), o).then(() => {}), [edit, options]);
  const origin = async () => { const record = await stored(first); return [record.bundle.edit, record.sourceName, record.driveFileId]; };
  const opened = { sourceName: 'first.threads', driveFileId: 'first-file' };
  await save(first, 'opened', opened);
  await save(second, 'opened again', { sourceName: 'second.threads', driveFileId: 'second-file' });
  await save(first, 'edited', { fallbackSource: opened });
  expect(await origin()).toEqual(['edited', 'second.threads', 'second-file']);
  await second.evaluate(() => window.library.removeThreadsLibraryRecord('map-1'));
  await save(first, 'edited again', { fallbackSource: opened });
  expect(await origin()).toEqual(['edited again', 'first.threads', 'first-file']);
});

// Otherwise a visit to the Drive link would open the local file's copy as if it were the Drive one.
test('an edit does not put its Drive link on a local file opened in its place', async ({ context, baseURL }) => {
  const [first, second] = [await openLibrary(context, baseURL), await openLibrary(context, baseURL)];
  const save = (page, edit, options) => page.evaluate(([e, o]) => window.library.rememberThreadsArtifact(window.map(e), o).then(() => {}), [edit, options]);
  const opened = { sourceName: 'drive.threads', driveFileId: 'drive-file' };
  await save(first, 'opened', opened);
  await second.evaluate(() => window.library.removeThreadsLibraryRecord('map-1'));
  await save(second, 'opened', { sourceName: 'local.threads' });
  await save(first, 'edited', { fallbackSource: opened });
  const record = await stored(first);
  expect([record.bundle.edit, record.sourceName, record.driveFileId]).toEqual(['edited', 'local.threads', undefined]);
  expect(await first.evaluate(() => window.library.getThreadsLibraryRecordByDriveFileId('drive-file'))).toBeNull();
});

test('a save asks what to give when its write runs, not when it was asked for', async ({ context, baseURL }) => {
  const [first, second] = [await openLibrary(context, baseURL), await openLibrary(context, baseURL)];
  const writing = first.evaluate(async () => {
    window.slowOpens([0, 800]); // the edit's write is held up, with the opening already stored
    const source = { sourceName: 'first.threads', driveFileId: 'first-file' };
    let kept = false;
    const give = () => (kept ? { fallbackSource: source } : source); // as ThreadsViewer.jsx does
    const opening = window.library.rememberThreadsArtifact(window.map('opened'), give).then(() => { kept = true; });
    const edit = window.library.rememberThreadsArtifact(window.map('edited'), give);
    await opening;
    window.openingStored = true;
    await edit;
  });
  await first.waitForFunction(() => window.openingStored);
  await second.evaluate(() => window.library.rememberThreadsArtifact(window.map('opened again'), { sourceName: 'second.threads', driveFileId: 'second-file' }).then(() => {}));
  await writing;
  const record = await stored(second);
  expect([record.bundle.edit, record.sourceName, record.driveFileId]).toEqual(['edited', 'second.threads', 'second-file']);
});

// The same through the real viewer: one map open in two tabs, from two files.
test('an edit in one tab does not put back an old file name', async ({ context }) => {
  const threads = edit => Buffer.from(JSON.stringify({ format: 'lct.threads', format_version: 2, conversation_id: 'map-1', conversation_title: edit,
    graph_data: [{ id: 'n1', node_name: 'Node one', summary: 'Summary' }, { id: 'n2', node_name: 'Node two', summary: 'Summary' }], utterances: [], edges: [],
    edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' } }));
  const open = async name => {
    const page = await context.newPage();
    await mockSiteApi(page);
    await page.goto('/view');
    await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/json', buffer: threads('A map') });
    await expect(page.getByText('Node one').first()).toBeVisible();
    return page;
  };
  const record = page => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('lct_threads_library');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const get = request.result.transaction('artifacts').objectStore('artifacts').get('map-1');
      get.onsuccess = () => { request.result.close(); resolve(get.result || null); };
      get.onerror = () => reject(get.error);
    };
  }));
  const first = await open('first.threads');
  await expect.poll(async () => (await record(first))?.sourceName).toBe('first.threads');
  const second = await open('second.threads');
  await expect.poll(async () => (await record(first)).sourceName).toBe('second.threads');
  await first.bringToFront();
  await first.getByText('Node one').first().hover();
  await first.getByText('Adjust boundary').first().click();
  await first.getByRole('button', { name: 'Flag misfiled' }).first().click();
  await expect.poll(async () => (await record(first)).bundle.audit_signals?.length || 0).toBe(1);
  expect((await record(first)).sourceName).toBe('second.threads');
  await second.close();
});

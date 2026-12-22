// @vitest-environment node
// Test intent: tests/intent/sites-parallel-site.md. All fixture content is synthetic.
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { exportSiteSource } from '../../../sites/export-source.mjs';
import { copySiteStorageMetadata, storageMetadataFiles } from '../../../sites/storage-packaging.mjs';

const scratch = [];
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lct-sites-source-'));
  scratch.push(root);
  const source = join(root, 'frontend');
  const output = join(root, 'export');
  function file(name, content = 'fixture-source') {
    const target = join(source, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  for (const name of [
    'index.html', 'package-lock.json', 'public/favicon.svg',
    'api/proxy/_shared.js', 'api/proxy/chat.js', 'api/proxy/realtime-token.js',
    'sites/worker.js', 'sites/vite.config.mjs', 'sites/frontend.config.mjs', 'sites/build.mjs', 'sites/asset-limits.mjs',
    'sites/storage-packaging.mjs', 'sites/storage.js', 'sites/storagePolicy.js', 'sites/storageRecovery.js',
    'sites/publicThreads.js', 'sites/publicThreadsPolicy.js',
    'sites/soniox.js', 'sites/sonioxPolicy.js', 'sites/serviceHealth.js', 'sites/personalProviderCheck.js',
    'sites/openRouter.js', 'sites/openRouterPolicy.js', 'sites/openRouterIO.js', 'sites/anthropic.js', 'sites/anthropicDiagnostics.js', 'sites/streamParser.js',
    'sites/auth.js', 'sites/authPolicy.js', 'sites/siteOwner.js',
    'sites/meetings.js', 'sites/meetingPolicy.js', 'sites/meetingGuests.js',
    'sites/hostedAttendee.js', 'sites/hostedTrial.js',
    'sites/replayAdmission.js', 'sites/replayProvider.js', 'sites/replayTrial.js',
    'sites/youtubeImport.js', 'sites/buildInfo.js', 'sites/sharedBudget.js',
    'db/schema.ts', 'drizzle.config.ts',
    'src/main.jsx', 'src/index.css', 'src/services/serverless/prompts.json',
  ]) file(name);
  file('.openai/hosting.json', JSON.stringify({ project_id: 'appgprj_fixture', d1: 'DB', r2: 'BUCKET' }));
  file('drizzle/0000_test.sql', 'CREATE TABLE test (id text);');
  file('drizzle/meta/_journal.json', JSON.stringify({ version: '7', dialect: 'sqlite', entries: [
    { idx: 0, version: '6', when: 1, tag: '0000_test', breakpoints: true },
  ] }));
  file('drizzle/meta/0000_snapshot.json', JSON.stringify({ dialect: 'sqlite', id: 'fixture-0000', prevId: '00000000-0000-0000-0000-000000000000', tables: { test: {} } }));
  file('package.json', JSON.stringify({ name: 'fixture', scripts: { build: 'legacy', dev: 'legacy-dev' } }));
  return { source, output, file };
}

describe('Site source export public API', () => {
  // The fixture tests below use made-up files, so they cannot notice a real server module that the
  // export list forgot (sites/youtubeImport.js was missing on 2026-11-28). Walk the real import graph.
  it('exports every module the real Worker and build import', () => {
    const root = mkdtempSync(join(tmpdir(), 'lct-sites-real-export-'));
    scratch.push(root);
    const source = fileURLToPath(new URL('../../../', import.meta.url));
    const output = join(root, 'export');
    exportSiteSource(source, output);
    const missing = [];
    const seen = new Set();
    // build.mjs reaches the two Vite configs through file URLs, not imports, so start from them too.
    const queue = ['sites/worker.js', 'sites/build.mjs', 'sites/frontend.config.mjs', 'sites/vite.config.mjs'];
    while (queue.length) {
      const name = queue.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      if (!existsSync(join(output, name))) { missing.push(name); continue; }
      const text = readFileSync(join(source, name), 'utf8');
      for (const [, spec] of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        let target = posix.normalize(posix.join(posix.dirname(name), spec));
        if (!/\.(?:[cm]?jsx?|json)$/.test(target)) target += '.js';
        queue.push(target);
      }
    }
    expect(seen.size).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('stamps the build identity into the export without touching the source tree', async () => {
    const { source, output } = fixture();
    const buildInfo = { sha: 'c'.repeat(40), branch: 'main', channel: 'production', dirty: false, exportedAt: '2026-11-28T18:00:00.000Z' };
    expect(exportSiteSource(source, output, { buildInfo }).buildInfo).toEqual(buildInfo);
    const stamped = execFileSync(process.execPath, ['--input-type=module', '-e',
      'const m = await import(process.argv[1]); console.log(JSON.stringify(m.BUILD_INFO));',
      pathToFileURL(join(output, 'sites/buildInfo.js')).href], { encoding: 'utf8' });
    expect(JSON.parse(stamped)).toEqual(buildInfo);
    expect(readFileSync(join(source, 'sites/buildInfo.js'), 'utf8')).toBe('fixture-source');
  });

  it('exports required app source and only the approved public asset', () => {
    const { source, output, file } = fixture();
    for (const name of [
      '.env', '.openai/private-token.json', 'docs/WORKLOG.md', 'public/w/fixture.enc',
      'public/experiments/fixture.threads', 'src/private-recording.json',
      'src/main.test.jsx', 'src/fixtures/private.js',
    ]) file(name, 'fixture-excluded');
    const result = exportSiteSource(source, output);
    expect(result.directory).toBe(output);
    for (const dependency of ['asset-limits.mjs', 'hostedTrial.js', 'hostedAttendee.js', 'replayTrial.js', 'replayAdmission.js', 'replayProvider.js']) {
      expect(readFileSync(join(output, 'sites', dependency), 'utf8')).toBe('fixture-source');
    }
    expect(readFileSync(join(output, 'src/main.jsx'), 'utf8')).toBe('fixture-source');
    expect(JSON.parse(readFileSync(join(output, '.openai/hosting.json'), 'utf8')).d1).toBe('DB');
    expect(readFileSync(join(output, 'drizzle/0000_test.sql'), 'utf8')).toContain('CREATE TABLE');
    expect(readdirSync(join(output, 'public'))).toEqual(['favicon.svg']);
    expect(JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')).scripts).toEqual({ build: 'node sites/build.mjs' });
    for (const name of ['.env', '.openai/private-token.json', 'docs', 'src/private-recording.json', 'src/main.test.jsx', 'src/fixtures']) {
      expect(existsSync(join(output, name))).toBe(false);
    }
  });

  it('exports a loadable meeting handler and its local policy dependency', async () => {
    const { source, output, file } = fixture();
    file('package.json', JSON.stringify({ name: 'fixture', type: 'module' }));
    file('sites/worker.js', "import { message } from './meetings.js'; export default { fetch: () => new Response(message) };");
    file('sites/meetings.js', "import { label } from './meetingPolicy.js'; import { guest } from './meetingGuests.js'; export const message = label + guest;");
    file('sites/meetingGuests.js', "export const guest = ' with guest access';");
    file('sites/meetingPolicy.js', "export const label = 'synthetic meeting route';");
    exportSiteSource(source, output);
    const result = execFileSync(process.execPath, ['--input-type=module', '-e',
      "const {default:worker}=await import(process.argv[1]); console.log(await worker.fetch(new Request('https://fixture.test/api/cloud/meetings')).text());",
      pathToFileURL(join(output, 'sites/worker.js')).href], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(result.trim()).toBe('synthetic meeting route with guest access');
  });

  it('refuses a nonempty destination and preserves existing content', () => {
    const { source, output } = fixture();
    mkdirSync(output);
    writeFileSync(join(output, 'keep.txt'), 'fixture-existing');
    expect(() => exportSiteSource(source, output)).toThrow('must be empty');
    expect(readdirSync(output)).toEqual(['keep.txt']);
    expect(readFileSync(join(output, 'keep.txt'), 'utf8')).toBe('fixture-existing');
    expect(() => exportSiteSource(source, join(source, 'nested'))).toThrow('outside the frontend');
  });

  it('rejects source symlinks before creating any output', () => {
    const { source, output } = fixture();
    const outside = join(dirname(source), 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(source, 'src/external'), 'junction');
    expect(() => exportSiteSource(source, output)).toThrow('cannot contain symlinks');
    expect(existsSync(output)).toBe(false);
  });

  // 2026-11-29: migration 0021 arrived with a hand-written snapshot (its prevId was its own id) and no table in
  // db/schema.ts, so the next generated migration would have dropped the new table. drizzle-kit links each
  // snapshot to the one before it; a publish refuses a set that does not.
  it('refuses migration snapshots that do not follow one another', () => {
    const { source, file } = fixture();
    const journal = entries => file('drizzle/meta/_journal.json', JSON.stringify({ version: '7', dialect: 'sqlite', entries }));
    const entry = (idx, tag) => ({ idx, version: '6', when: idx + 1, tag, breakpoints: true });
    const second = snapshot => {
      file('drizzle/0001_more.sql', 'CREATE TABLE more (id text);');
      journal([entry(0, '0000_test'), entry(1, '0001_more')]);
      file('drizzle/meta/0001_snapshot.json', JSON.stringify({ dialect: 'sqlite', tables: { test: {}, more: {} }, ...snapshot }));
    };
    second({ id: 'fixture-0001', prevId: 'fixture-0000' });
    expect(storageMetadataFiles(source)).toContain('drizzle/meta/0001_snapshot.json');
    second({ id: 'fixture-0001', prevId: 'fixture-0001' }); // points at itself, as 0021 did
    expect(() => storageMetadataFiles(source)).toThrow('does not follow the previous snapshot');
    second({ id: 'fixture-0001', prevId: 'some-other-snapshot' });
    expect(() => storageMetadataFiles(source)).toThrow('does not follow the previous snapshot');
    second({ prevId: 'fixture-0000' }); // no id of its own for the next one to follow
    expect(() => storageMetadataFiles(source)).toThrow('does not follow the previous snapshot');
  });

  it('accepts the repository\'s own migrations', () => {
    const lctApp = fileURLToPath(new URL('../../../', import.meta.url));
    const files = storageMetadataFiles(lctApp);
    expect(files.filter(name => name.endsWith('.sql')).length).toBeGreaterThanOrEqual(22);
  });

  it('copies only validated storage metadata into the build artifact', async () => {
    const { source, output, file } = fixture();
    file('drizzle/private.sql', 'secret');
    await expect(copySiteStorageMetadata(source, output)).rejects.toThrow('Unexpected Site Drizzle');
    expect(existsSync(output)).toBe(false);
    rmSync(join(source, 'drizzle/private.sql'));
    await copySiteStorageMetadata(source, output);
    expect(readdirSync(join(output, '.openai'))).toEqual(['drizzle', 'hosting.json']);
    expect(readFileSync(join(output, '.openai/drizzle/0000_test.sql'), 'utf8')).toBe('CREATE TABLE test (id text);');
    expect(readdirSync(join(output, '.openai/drizzle/meta')).sort()).toEqual(['0000_snapshot.json', '_journal.json']);
    writeFileSync(join(output, '.openai/private.txt'), 'stale private data');
    await expect(copySiteStorageMetadata(source, output)).rejects.toThrow('Unexpected Site build metadata path');
  });

  it('rejects malformed and oversized metadata before export', () => {
    const { source, output, file } = fixture();
    file('.openai/hosting.json', JSON.stringify({ project_id: 'appgprj_fixture', d1: 'DB', r2: 'BUCKET', secret: 'bad' }));
    expect(() => exportSiteSource(source, output)).toThrow('hosting manifest');
    expect(existsSync(output)).toBe(false);
    file('.openai/hosting.json', JSON.stringify({ project_id: 'appgprj_fixture', d1: 'DB', r2: 'BUCKET' }));
    file('drizzle/0000_test.sql', 'x'.repeat(65537));
    expect(() => exportSiteSource(source, output)).toThrow('Invalid Site storage metadata file');
    expect(existsSync(output)).toBe(false);
  });

  it('rejects a symlinked migration directory before export', () => {
    const { source, output } = fixture();
    const outside = join(dirname(source), 'outside');
    mkdirSync(outside);
    rmSync(join(source, 'drizzle/meta'), { recursive: true });
    symlinkSync(outside, join(source, 'drizzle/meta'), 'junction');
    expect(() => exportSiteSource(source, output)).toThrow('Invalid Site storage metadata directory');
    expect(existsSync(output)).toBe(false);
  });
});

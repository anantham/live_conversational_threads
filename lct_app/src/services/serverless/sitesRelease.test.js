// @vitest-environment node
// Test intent: lct_app/tests/intent/site-release-provenance.md. All fixture content is synthetic.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

// Import a generated module in a child Node process, as the Site build would (vitest's loader
// does not import files outside the project root).
function importBuildInfo(path) {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(process.argv[1]); console.log(JSON.stringify({ info: m.BUILD_INFO, frozen: Object.isFrozen(m.BUILD_INFO) }));',
    pathToFileURL(path).href], { encoding: 'utf8' });
  return JSON.parse(out);
}
import { buildInfoModule, decideRelease } from '../../../sites/releaseGuard.mjs';
import sitesWorker from '../../../sites/worker.js';

const MAIN = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = new Date('2026-11-28T18:00:00Z');
const scratch = [];
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('production release rule', () => {
  it('allows a clean checkout of the current tip of main and stamps it as production', () => {
    const decision = decideRelease({ head: MAIN, mainTip: MAIN, dirtyFiles: [], branch: 'main' }, { now: NOW });
    expect(decision).toEqual({ ok: true, buildInfo: { sha: MAIN, branch: 'main', channel: 'production', dirty: false, exportedAt: '2026-11-28T18:00:00.000Z' } });
  });

  it('refuses a commit that is not the tip of main', () => {
    const decision = decideRelease({ head: OTHER, mainTip: MAIN, dirtyFiles: [], branch: 'integ/sites-combined' });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/not the tip of main/);
  });

  it('refuses uncommitted changes even on main', () => {
    const decision = decideRelease({ head: MAIN, mainTip: MAIN, dirtyFiles: ['lct_app/src/x.js'], branch: 'main' });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/uncommitted/);
  });

  it('fails closed when the tip of main cannot be read', () => {
    const decision = decideRelease({ head: MAIN, mainTip: null, dirtyFiles: [], branch: 'main' });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/Could not read the tip of main/);
  });

  it('refuses when the current commit cannot be read', () => {
    expect(decideRelease({ head: 'HEAD', mainTip: MAIN }).ok).toBe(false);
  });
});

describe('preview exports', () => {
  it('allow any commit but are stamped preview, with the dirty flag kept', () => {
    const decision = decideRelease({ head: OTHER, mainTip: null, dirtyFiles: ['lct_app/a.js'], branch: 'feature' }, { preview: true, now: NOW });
    expect(decision.ok).toBe(true);
    expect(decision.buildInfo).toMatchObject({ sha: OTHER, channel: 'preview', dirty: true, branch: 'feature' });
  });
});

describe('stamped build identity module', () => {
  it('is importable and escapes hostile values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lct-build-info-'));
    scratch.push(dir);
    const path = join(dir, 'buildInfo.js');
    const info = { sha: MAIN, branch: "x'); throw new Error('injected", channel: 'production', dirty: false, exportedAt: '2026-11-28T18:00:00.000Z' };
    writeFileSync(path, buildInfoModule(info));
    expect(importBuildInfo(path)).toEqual({ info, frozen: true });
  });
});

describe('GET /api/cloud/version', () => {
  it('reports the build identity without caching; a working-tree build says unreleased', async () => {
    const response = await sitesWorker.fetch(new Request('https://site.example/api/cloud/version'), {});
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ sha: 'unknown', branch: 'unknown', channel: 'unreleased', dirty: true, exportedAt: null });
  });

  it('answers HEAD without a body', async () => {
    const response = await sitesWorker.fetch(new Request('https://site.example/api/cloud/version', { method: 'HEAD' }), {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });
});

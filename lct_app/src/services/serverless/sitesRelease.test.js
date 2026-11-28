// @vitest-environment node
// Test intent: lct_app/tests/intent/site-release-provenance.md. All fixture content is synthetic.
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { buildInfoModule, decideRelease, extractCommitTree, mainTipFromLsRemote, readReleaseFacts } from '../../../sites/releaseGuard.mjs';
import sitesWorker from '../../../sites/worker.js';

const MAIN = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = new Date('2026-11-28T18:00:00Z');
const scratch = [];
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('production release rule', () => {
  it('builds production from the tip of main on GitHub, whatever is checked out', () => {
    const decision = decideRelease({ head: OTHER, mainTip: MAIN, haveMainTip: true, dirtyFiles: ['lct_app/src/x.js'], branch: 'feature' }, { now: NOW });
    expect(decision).toEqual({ ok: true, source: MAIN, buildInfo: { sha: MAIN, branch: 'main', channel: 'production', dirty: false, exportedAt: '2026-11-28T18:00:00.000Z' } });
  });

  it('fails closed when GitHub gives no single tip of main', () => {
    const decision = decideRelease({ head: MAIN, mainTip: null, haveMainTip: false });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/Could not read a single refs\/heads\/main/);
  });

  it('refuses when the tip of main is not in this clone yet', () => {
    const decision = decideRelease({ head: MAIN, mainTip: MAIN, haveMainTip: false });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/git fetch/);
  });
});

describe('reading the tip of main', () => {
  it('takes only the exact refs/heads/main, once, from ls-remote output', () => {
    expect(mainTipFromLsRemote(`${OTHER}\trefs/heads/archive/refs/heads/main\n${MAIN}\trefs/heads/main\n`)).toBe(MAIN);
    expect(mainTipFromLsRemote(`${OTHER}\trefs/heads/archive/refs/heads/main\n`)).toBeNull();
    expect(mainTipFromLsRemote(`${MAIN}\trefs/heads/main\n${OTHER}\trefs/heads/main\n`)).toBeNull();
    expect(mainTipFromLsRemote('')).toBeNull();
    expect(mainTipFromLsRemote('not-a-sha\trefs/heads/main\n')).toBeNull();
  });
});

describe('preview exports', () => {
  it('allow any commit but are stamped preview, with the dirty flag kept', () => {
    const decision = decideRelease({ head: OTHER, mainTip: null, dirtyFiles: ['lct_app/a.js'], branch: 'feature' }, { preview: true, now: NOW });
    expect(decision).toMatchObject({ ok: true, source: 'worktree' });
    expect(decision.buildInfo).toMatchObject({ sha: OTHER, channel: 'preview', dirty: true, branch: 'feature' });
  });

  it('refuses when the current commit cannot be read', () => {
    expect(decideRelease({ head: 'HEAD' }, { preview: true }).ok).toBe(false);
  });
});

// Real git, throwaway repositories: the reviewers' bypasses (a decoy ref, files git does not track,
// a remote main that moved after the last fetch) must not reach a production export.
describe('release facts and commit export against real git', () => {
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function repos() {
    const root = mkdtempSync(join(tmpdir(), 'lct-release-git-'));
    scratch.push(root);
    const remote = join(root, 'remote.git'), work = join(root, 'work');
    git(root, 'init', '--bare', remote);
    git(root, 'clone', remote, work);
    mkdirSync(join(work, 'lct_app/src'), { recursive: true });
    writeFileSync(join(work, '.gitignore'), 'tmp/\n');
    writeFileSync(join(work, 'lct_app/src/committed.js'), 'export const committed = true;\n');
    git(work, 'add', '-A'); git(work, 'commit', '-m', 'main'); git(work, 'push', 'origin', 'main');
    return { root, remote, work, main: git(work, 'rev-parse', 'HEAD') };
  }

  it('ignores a decoy ref and exports only committed files of the tip of main', () => {
    const { remote, work, main } = repos();
    git(work, 'switch', '-c', 'side');
    writeFileSync(join(work, 'lct_app/src/side.js'), 'export const side = true;\n');
    git(work, 'add', '-A'); git(work, 'commit', '-m', 'side');
    git(work, 'push', 'origin', 'side:refs/heads/archive/refs/heads/main');
    mkdirSync(join(work, 'lct_app/src/tmp'), { recursive: true });
    writeFileSync(join(work, 'lct_app/src/tmp/ignored.js'), 'export const ignored = true;\n');
    writeFileSync(join(work, 'lct_app/src/untracked.js'), 'export const untracked = true;\n');
    const facts = readReleaseFacts(work, { remote });
    expect(facts.mainTip).toBe(main);
    expect(facts.haveMainTip).toBe(true);
    expect(facts.dirtyFiles).toContain('lct_app/src/untracked.js');
    const decision = decideRelease(facts);
    expect(decision).toMatchObject({ ok: true, source: main, buildInfo: { sha: main, channel: 'production' } });
    const tree = extractCommitTree(work, decision.source);
    try {
      expect(readFileSync(join(tree.root, 'src/committed.js'), 'utf8')).toContain('committed');
      for (const name of ['src/side.js', 'src/untracked.js', 'src/tmp/ignored.js']) expect(existsSync(join(tree.root, name))).toBe(false);
    } finally { tree.cleanup(); }
  });

  it('refuses when main moved on GitHub after the last fetch', () => {
    const { root, remote, work, main } = repos();
    const other = join(root, 'other');
    git(root, 'clone', remote, other);
    writeFileSync(join(other, 'lct_app/src/newer.js'), 'export const newer = true;\n');
    git(other, 'add', '-A'); git(other, 'commit', '-m', 'newer'); git(other, 'push', 'origin', 'main');
    const facts = readReleaseFacts(work, { remote });
    expect(facts.mainTip).not.toBe(main);
    expect(facts.haveMainTip).toBe(false);
    expect(decideRelease(facts).reason).toMatch(/git fetch/);
  });
});

describe('stamped build identity module', () => {
  it('refuses to stamp a value that is not a build identity', () => {
    expect(() => buildInfoModule({ sha: 'HEAD', branch: 'main', channel: 'production' })).toThrow(/invalid build identity/);
    expect(() => buildInfoModule({ sha: MAIN, branch: 'main', channel: 'live' })).toThrow(/invalid build identity/);
  });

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

// @vitest-environment node
// Test intent: lct_app/tests/intent/site-release-provenance.md. All fixture content is synthetic.
import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

// Import a generated module in a child Node process, as the Site build would (vitest's loader
// does not import files outside the project root).
function importBuildInfo(path) {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(process.argv[1]); console.log(JSON.stringify({ info: m.BUILD_INFO, frozen: Object.isFrozen(m.BUILD_INFO) }));',
    pathToFileURL(path).href], { encoding: 'utf8' });
  return JSON.parse(out);
}
import { CANONICAL_REMOTE, EXPORTER_FILES, buildInfoModule, decideRelease, extractCommitTree, mainTipFromLsRemote, readReleaseFacts } from '../../../sites/releaseGuard.mjs';
import sitesWorker from '../../../sites/worker.js';

const MAIN = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = new Date('2026-11-28T18:00:00Z');
// Facts as readReleaseFacts reports them for main read from GitHub with main's exporter running.
const GITHUB = { remote: CANONICAL_REMOTE, exporterMatchesMain: true };
const LCT_APP = fileURLToPath(new URL('../../../', import.meta.url));
const scratch = [];
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('production release rule', () => {
  it('builds production from the tip of main on GitHub, whatever is checked out', () => {
    const decision = decideRelease({ ...GITHUB, head: OTHER, mainTip: MAIN, haveMainTip: true, dirtyFiles: ['lct_app/src/x.js'], branch: 'feature' }, { now: NOW });
    expect(decision).toEqual({ ok: true, source: MAIN, buildInfo: { sha: MAIN, branch: 'main', channel: 'production', dirty: false, exportedAt: '2026-11-28T18:00:00.000Z' } });
  });

  it('fails closed when GitHub gives no single tip of main', () => {
    const decision = decideRelease({ ...GITHUB, head: MAIN, mainTip: null, haveMainTip: false });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/Could not read a single refs\/heads\/main/);
  });

  it('refuses when the tip of main is not in this clone yet', () => {
    const decision = decideRelease({ ...GITHUB, head: MAIN, mainTip: MAIN, haveMainTip: false });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toMatch(/git fetch/);
  });

  it('refuses a main read from anywhere but GitHub, unless a test names that exact remote', () => {
    const facts = { ...GITHUB, head: MAIN, mainTip: MAIN, haveMainTip: true, remote: '/synthetic/fork.git' };
    expect(decideRelease(facts).reason).toMatch(/not read from the canonical GitHub repository/);
    expect(decideRelease(facts, { allowRemote: '/synthetic/other.git' }).ok).toBe(false);
    expect(decideRelease(facts, { allowRemote: '/synthetic/fork.git' }).ok).toBe(true);
    expect(decideRelease({ ...facts, remote: 'https://github.com/someone/live_conversational_threads.git' }).ok).toBe(false);
    // The same GitHub repository over SSH (a common url.insteadOf rule) is still GitHub's main.
    expect(decideRelease({ ...facts, remote: 'git@github.com:anantham/live_conversational_threads.git' }).ok).toBe(true);
    // Facts that do not say where main came from never pass, and an empty allowance admits nothing.
    const unsourced = { ...facts, remote: undefined };
    expect(decideRelease(unsourced).ok).toBe(false);
    expect(decideRelease(unsourced, { allowRemote: undefined }).ok).toBe(false);
    expect(decideRelease({ ...facts, remote: '' }, { allowRemote: '' }).ok).toBe(false);
  });

  it('refuses when the exporter being run is not main\'s, or nobody checked', () => {
    const facts = { ...GITHUB, head: MAIN, mainTip: MAIN, haveMainTip: true };
    expect(decideRelease({ ...facts, exporterMatchesMain: false }).reason)
      .toMatch(/exporter you are running is not main's; check out main or a clean checkout of its tip/);
    expect(decideRelease({ ...facts, exporterMatchesMain: undefined }).ok).toBe(false);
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
// Each test here runs up to twenty real git processes (2.4 s for the slowest on an idle machine), so the
// default 5 s limit times out on a busy one. The assertions are unchanged; only the wait is longer.
describe('release facts and commit export against real git', { timeout: 30_000 }, () => {
  // Also isolate direct Vitest runs from any caller's worktree and index.
  // The exporter itself still sees process.env in the decoy-repository tests.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function repos() {
    const root = mkdtempSync(join(tmpdir(), 'lct-release-git-'));
    scratch.push(root);
    const remote = join(root, 'remote.git'), work = join(root, 'work');
    git(root, 'init', '--bare', remote);
    git(root, 'clone', remote, work);
    mkdirSync(join(work, 'lct_app/src'), { recursive: true });
    writeFileSync(join(work, '.gitignore'), 'tmp/\n');
    writeFileSync(join(work, 'lct_app/src/committed.js'), 'export const committed = true;\n');
    // main carries the exporter being tested, so that exporter counts as main's.
    for (const path of EXPORTER_FILES) {
      mkdirSync(join(work, dirname(path)), { recursive: true });
      copyFileSync(join(LCT_APP, path.replace(/^lct_app\//, '')), join(work, path));
    }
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
    expect(facts).toMatchObject({ remote, mainTip: main, haveMainTip: true, exporterMatchesMain: true });
    expect(facts.dirtyFiles).toContain('lct_app/src/untracked.js');
    const decision = decideRelease(facts, { allowRemote: remote });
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
    expect(decideRelease(facts, { allowRemote: remote }).reason).toMatch(/git fetch/);
  });

  it('reads main from GitHub or the remote it is given; no environment variable or URL rewrite redirects it', () => {
    const { root, remote, work, main } = repos();
    const facts = readReleaseFacts(work, { remote });
    expect(facts).toMatchObject({ remote, mainTip: main, haveMainTip: true, exporterMatchesMain: true });
    expect(decideRelease(facts).reason).toMatch(/not read from the canonical GitHub repository/);
    expect(decideRelease(facts, { allowRemote: join(root, 'elsewhere.git') }).ok).toBe(false);
    expect(decideRelease(facts, { allowRemote: remote }).ok).toBe(true);
    const keys = ['LCT_RELEASE_REMOTE', 'GIT_ALLOW_PROTOCOL', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      process.env.LCT_RELEASE_REMOTE = remote;
      // Only local transports, so the default read of GitHub fails at once, offline, instead of reaching the network.
      process.env.GIT_ALLOW_PROTOCOL = 'file';
      const defaults = readReleaseFacts(work);
      expect(defaults).toMatchObject({ remote: CANONICAL_REMOTE, mainTip: null, exporterMatchesMain: false });
      expect(decideRelease(defaults).reason).toMatch(/Could not read a single refs\/heads\/main/);
      // A url.<base>.insteadOf rule, here from the environment, sends the GitHub URL to another repository.
      Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${remote}.insteadOf`, GIT_CONFIG_VALUE_0: CANONICAL_REMOTE });
      const rewritten = readReleaseFacts(work);
      expect(rewritten).toMatchObject({ remote, mainTip: main, haveMainTip: true });
      expect(decideRelease(rewritten).reason).toMatch(/not read from the canonical GitHub repository/);
    } finally {
      for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    }
  });

  it('checks every module the exporter loads', () => {
    const seen = new Set();
    const visit = (path) => {
      if (seen.has(path)) return;
      seen.add(path);
      const text = readFileSync(join(LCT_APP, path.replace(/^lct_app\//, '')), 'utf8');
      for (const [, spec] of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) visit(posix.join(posix.dirname(path), spec));
    };
    visit('lct_app/sites/export-source.mjs');
    expect([...seen].sort()).toEqual([...EXPORTER_FILES].sort());
  });

  it('refuses production when the exporter being run is not main\'s, even when git is told to look away', () => {
    const { root, remote, work, main } = repos();
    for (const path of EXPORTER_FILES) {
      const original = readFileSync(join(work, path));
      appendFileSync(join(work, path), '\n// synthetic local change\n');
      const facts = readReleaseFacts(work, { remote });
      expect(facts).toMatchObject({ mainTip: main, haveMainTip: true, exporterMatchesMain: false });
      expect(decideRelease(facts, { allowRemote: remote }).reason)
        .toMatch(/exporter you are running is not main's; check out main or a clean checkout of its tip/);
      writeFileSync(join(work, path), original);
      expect(readReleaseFacts(work, { remote }).exporterMatchesMain).toBe(true);
    }
    // Committed, but on another branch: still not main's.
    git(work, 'switch', '-c', 'side');
    appendFileSync(join(work, EXPORTER_FILES[0]), '\n// committed elsewhere\n');
    git(work, 'commit', '-am', 'side exporter');
    expect(readReleaseFacts(work, { remote }).exporterMatchesMain).toBe(false);
    // Hidden from git with assume-unchanged: git status sees nothing, the bytes still differ.
    git(work, 'switch', 'main');
    expect(readReleaseFacts(work, { remote }).exporterMatchesMain).toBe(true);
    const hidden = readFileSync(join(work, EXPORTER_FILES[1]));
    git(work, 'update-index', '--assume-unchanged', EXPORTER_FILES[1]);
    appendFileSync(join(work, EXPORTER_FILES[1]), '\n// hidden from git\n');
    expect(git(work, 'status', '--porcelain')).toBe('');
    expect(readReleaseFacts(work, { remote }).exporterMatchesMain).toBe(false);
    writeFileSync(join(work, EXPORTER_FILES[1]), hidden);
    expect(readReleaseFacts(work, { remote }).exporterMatchesMain).toBe(true);
    // A symlink runs whatever it points at, even when the bytes there are main's today.
    const linked = join(work, EXPORTER_FILES[2]);
    copyFileSync(linked, join(root, 'storage-packaging.mjs'));
    rmSync(linked);
    symlinkSync(join(root, 'storage-packaging.mjs'), linked);
    expect(readReleaseFacts(work, { remote }).exporterMatchesMain).toBe(false);
  });

  it('extracts the exact committed bytes and modes, whatever attributes or replace refs say', () => {
    const { root, work } = repos();
    writeFileSync(join(work, 'lct_app/src/ignored-by-attributes.js'), 'export const kept = true;\n');
    writeFileSync(join(work, 'lct_app/src/subst.js'), "export const version = '$Format:%H$';\n");
    writeFileSync(join(work, 'lct_app/src/lines.txt'), 'one\ntwo\n');
    mkdirSync(join(work, 'lct_app/bin'));
    writeFileSync(join(work, 'lct_app/bin/run.sh'), '#!/bin/sh\necho synthetic\n');
    chmodSync(join(work, 'lct_app/bin/run.sh'), 0o755);
    symlinkSync('../src/subst.js', join(work, 'lct_app/bin/link.js'));
    git(work, 'add', '-A');
    // Windows does not infer the Git executable bit from chmod.
    git(work, 'update-index', '--chmod=+x', 'lct_app/bin/run.sh');
    git(work, 'update-index', '--add', '--cacheinfo', `160000,${'c'.repeat(40)},lct_app/vendor`);
    git(work, 'commit', '-m', 'attributes');
    const sha = git(work, 'rev-parse', 'HEAD');
    writeFileSync(join(work, '.git/info/attributes'), [
      'lct_app/src/ignored-by-attributes.js export-ignore',
      'lct_app/bin/run.sh export-ignore',
      'lct_app/src/subst.js export-subst',
      '*.txt text eol=crlf',
      '',
    ].join('\n'));
    // A replace ref makes git hand out other bytes for the committed blob.
    writeFileSync(join(root, 'decoy.js'), 'export const decoy = true;\n');
    git(work, 'replace', git(work, 'rev-parse', `${sha}:lct_app/src/committed.js`), git(work, 'hash-object', '-w', join(root, 'decoy.js')));
    const committed = git(work, '--no-replace-objects', 'ls-tree', '-r', '--full-tree', sha, '--', 'lct_app').split('\n').map((line) => {
      const [meta, path] = line.split('\t');
      const [mode, , oid] = meta.split(' ');
      return { mode, oid, path: path.replace(/^lct_app\//, '') };
    });
    expect(committed.length).toBeGreaterThan(8);
    expect(committed).toContainEqual(expect.objectContaining({ path: 'bin/run.sh', mode: '100755' }));
    expect(committed).toContainEqual(expect.objectContaining({ path: 'bin/link.js', mode: '120000' }));
    const tree = extractCommitTree(work, sha);
    try {
      for (const { mode, oid, path } of committed) {
        const target = join(tree.root, path);
        if (mode === '160000') { expect(existsSync(target)).toBe(false); continue; }
        if (mode === '120000') { expect(readlinkSync(target)).toBe(join('..', 'src', 'subst.js')); continue; }
        expect(lstatSync(target).isFile()).toBe(true);
        expect(git(work, 'hash-object', '--no-filters', target)).toBe(oid);
        // NTFS exposes read-only vs writable through chmod, not Unix execute bits.
        const mask = process.platform === 'win32' ? 0o600 : 0o777;
        expect(statSync(target).mode & mask).toBe((mode === '100755' ? 0o755 : 0o644) & mask);
      }
      expect(readFileSync(join(tree.root, 'src/subst.js'), 'utf8')).toContain('$Format:%H$');
      expect(readFileSync(join(tree.root, 'src/lines.txt'), 'utf8')).toBe('one\ntwo\n');
      expect(readFileSync(join(tree.root, 'src/committed.js'), 'utf8')).toContain('committed');
    } finally { tree.cleanup(); }
    expect(existsSync(dirname(tree.root))).toBe(false);
  });

  it('refuses tree paths that would write outside the extraction, as git archive did', () => {
    const { root, work } = repos();
    const mktree = (lines) => execFileSync('git', ['mktree'], { cwd: work, env, input: lines.join('\n') + '\n', encoding: 'utf8' }).trim();
    const blob = (text) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: work, env, input: text, encoding: 'utf8' }).trim();
    const commit = (lctApp) => git(work, 'commit-tree', mktree([`040000 tree ${lctApp}\tlct_app`]), '-m', 'hostile');
    // lct_app/../../<name> would land next to the temporary directory.
    const escaped = `lct-release-escape-${Date.now()}.js`;
    scratch.push(join(tmpdir(), escaped));
    const deep = mktree([`040000 tree ${mktree([`100644 blob ${blob('escaped\n')}\t${escaped}`])}\t..`]);
    expect(() => extractCommitTree(work, commit(mktree([`040000 tree ${deep}\t..`])))).toThrow(/unsafe path/);
    expect(existsSync(join(tmpdir(), escaped))).toBe(false);
    // lct_app/a is a symlink out of the extraction and lct_app/a/b would be created through it.
    const outside = join(root, 'outside');
    mkdirSync(outside);
    const through = mktree([`120000 blob ${blob(outside)}\ta`, `040000 tree ${mktree([`120000 blob ${blob('x')}\tb`])}\ta`]);
    expect(() => extractCommitTree(work, commit(through))).toThrow(/below a non-directory/);
    expect(readdirSync(outside)).toEqual([]);
  });

  // 2026-11-29 review: a root-level lct_app that is a symlink became tree.root itself, pointing anywhere.
  it('refuses a commit whose lct_app is a symlink or missing', () => {
    const { root, work } = repos();
    const mktree = (lines) => execFileSync('git', ['mktree'], { cwd: work, env, input: lines.join('\n') + '\n', encoding: 'utf8' }).trim();
    const blob = (text) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: work, env, input: text, encoding: 'utf8' }).trim();
    const outside = join(root, 'outside-root');
    mkdirSync(outside);
    writeFileSync(join(outside, 'planted.js'), 'export const planted = true;\n');
    const linked = git(work, 'commit-tree', mktree([`120000 blob ${blob(outside)}\tlct_app`]), '-m', 'linked');
    expect(() => extractCommitTree(work, linked)).toThrow(/lct_app is not a directory/);
    const missing = git(work, 'commit-tree', mktree([`100644 blob ${blob('x\n')}\tREADME.md`]), '-m', 'missing');
    expect(() => extractCommitTree(work, missing)).toThrow(/lct_app is not a directory/);
  });

  it('reads the repository it was given even when GIT_DIR points elsewhere', () => {
    const { root, work, main } = repos();
    const elsewhere = join(root, 'elsewhere');
    git(root, 'init', elsewhere);
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = join(elsewhere, '.git');
    let tree;
    try { tree = extractCommitTree(work, main); } finally { if (before === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = before; }
    try { expect(readFileSync(join(tree.root, 'src/committed.js'), 'utf8')).toContain('committed'); } finally { tree.cleanup(); }
  });

  it('reads the same release facts when git location variables point at another repository', () => {
    const { root, remote, work } = repos();
    writeFileSync(join(work, 'lct_app/src/untracked.js'), 'export const untracked = true;\n');
    const decoy = join(root, 'decoy');
    git(root, 'init', decoy);
    writeFileSync(join(decoy, 'decoy.txt'), 'decoy\n');
    git(decoy, 'add', '-A'); git(decoy, 'commit', '-m', 'decoy');
    const baseline = readReleaseFacts(work, { remote });
    const names = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_NAMESPACE'];
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    Object.assign(process.env, { GIT_DIR: join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoy, '.git', 'index'), GIT_NAMESPACE: 'decoy' });
    let facts;
    try { facts = readReleaseFacts(work, { remote }); } finally {
      for (const name of names) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
    }
    const pick = ({ head, mainTip, haveMainTip, exporterMatchesMain, dirtyFiles }) => ({ head, mainTip, haveMainTip, exporterMatchesMain, dirtyFiles });
    expect(pick(facts)).toEqual(pick(baseline));
    expect(baseline).toMatchObject({ haveMainTip: true, exporterMatchesMain: true });
  });

  it('leaves no temporary directory behind when extraction fails', () => {
    const { work } = repos();
    const leftovers = () => readdirSync(tmpdir()).filter((name) => name.startsWith('lct-site-release-')).sort();
    const before = leftovers();
    expect(() => extractCommitTree(work, 'c'.repeat(40))).toThrow();
    expect(leftovers()).toEqual(before);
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

import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Release rule (docs/adr/2026-11-28-main-is-the-only-integration-branch.md): the production Site is
// built from the tip of main as GitHub has it, never from a working tree, so uncommitted, untracked
// or ignored files cannot reach production and the stamp matches the content by construction.
// A preview export may come from any working tree, but is stamped channel "preview".
export const CANONICAL_REMOTE = 'https://github.com/anantham/live_conversational_threads.git';
// The same GitHub repository over SSH, which a common url.<base>.insteadOf rule turns the URL into.
const GITHUB_MAIN_URLS = new Set([
  CANONICAL_REMOTE,
  'git@github.com:anantham/live_conversational_threads.git',
  'ssh://git@github.com/anantham/live_conversational_threads.git',
]);
const SHA = /^[0-9a-f]{40}$/;
const CHANNELS = new Set(['production', 'preview', 'unreleased']);
// The packaging code that runs: export-source.mjs and every local module it imports, transitively
// (sitesRelease.test.js walks the real import graph, so a new import cannot be left out here).
export const EXPORTER_FILES = Object.freeze([
  'lct_app/sites/export-source.mjs', 'lct_app/sites/releaseGuard.mjs', 'lct_app/sites/storage-packaging.mjs',
]);

/**
 * The sha of refs/heads/main in `git ls-remote <remote> refs/heads/main` output. ls-remote matches
 * ref names by suffix, so a branch such as archive/refs/heads/main is listed too; only the exact ref
 * counts, and it must appear exactly once.
 */
export function mainTipFromLsRemote(output) {
  const tips = String(output || '').split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([sha, ref]) => ref === 'refs/heads/main' && SHA.test(sha || ''))
    .map(([sha]) => sha);
  return tips.length === 1 ? tips[0] : null;
}

/**
 * Pure decision. facts: { head, branch, dirtyFiles, remote, mainTip, haveMainTip, exporterMatchesMain }.
 * Production needs the tip of main read from GitHub, that commit in this clone, and the exporter being
 * run byte-identical to main's; it is exported from that commit (source = its sha). Preview exports the
 * working tree (source = 'worktree'). Every production fact must be present: a missing one refuses.
 *
 * allowRemote is for tests only, which serve main from a throwaway repository: it admits exactly the
 * remote it names (a non-empty string equal to facts.remote) and nothing else. The exporter never
 * passes it, and no environment variable stands in for it.
 */
export function decideRelease(facts, { preview = false, now = new Date(), allowRemote } = {}) {
  const { head, branch = 'unknown', dirtyFiles = [], remote, mainTip, haveMainTip = false, exporterMatchesMain = false } = facts || {};
  if (preview) {
    if (!SHA.test(head || '')) return { ok: false, reason: 'Could not read the current commit.' };
    return {
      ok: true,
      source: 'worktree',
      buildInfo: { sha: head, branch, channel: 'preview', dirty: dirtyFiles.length > 0, exportedAt: now.toISOString() },
    };
  }
  const allowedForTest = typeof allowRemote === 'string' && allowRemote !== '' && remote === allowRemote;
  if (!GITHUB_MAIN_URLS.has(remote) && !allowedForTest) {
    // The URL itself is not repeated: a configured remote can carry credentials.
    return { ok: false, reason: `The tip of main was not read from the canonical GitHub repository (${CANONICAL_REMOTE}); another remote or a git url.insteadOf rewrite cannot stand in for it. Nothing was exported.` };
  }
  if (!SHA.test(mainTip || '')) {
    return { ok: false, reason: 'Could not read a single refs/heads/main from GitHub (offline, or the ref is ambiguous). A production export needs it; nothing was exported.' };
  }
  if (!haveMainTip) {
    return { ok: false, reason: `The tip of main on GitHub (${mainTip.slice(0, 8)}) is not in this clone. Run git fetch, then export again.` };
  }
  if (exporterMatchesMain !== true) {
    return { ok: false, reason: `The exporter you are running is not main's; check out main or a clean checkout of its tip (${mainTip.slice(0, 8)}), then export again. Its packaging code (${EXPORTER_FILES.join(', ')}) must be byte-identical to that commit's; nothing was exported.` };
  }
  return {
    ok: true,
    source: mainTip,
    buildInfo: { sha: mainTip, branch: 'main', channel: 'production', dirty: false, exportedAt: now.toISOString() },
  };
}

// Variables that make git read a repository, object store or index other than repoRoot's. A shell left
// with one set (a worktree or hook script, say) would otherwise export some other repository's objects.
const GIT_LOCATION_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES', 'GIT_REPLACE_REF_BASE', 'GIT_GRAFT_FILE'];
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_LOCATION_VARIABLES.includes(name)));

// Replace refs (refs/replace/*) would let git hand out other objects for the commit; never honour them.
function runGit(repoRoot, args, { input } = {}) {
  return execFileSync('git', ['--no-replace-objects', '-C', repoRoot, ...args], {
    input, env: gitEnv(), maxBuffer: 1 << 30, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
}

/** `git ls-tree -z --full-tree` entries as { mode, type, oid, path }. */
function lsTree(repoRoot, args) {
  return runGit(repoRoot, ['ls-tree', '-z', '--full-tree', ...args]).toString('utf8').split('\0').filter(Boolean).map((record) => {
    const tab = record.indexOf('\t');
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    return { mode, type, oid, path: record.slice(tab + 1) };
  });
}

/**
 * Whether the exporter files on disk are byte-identical to main's. hash-object --no-filters hashes the
 * bytes as they are, so neither the index (assume-unchanged, skip-worktree), attributes, eol conversion
 * nor a clean filter can make a changed exporter look like main's; and identical bytes are main's code
 * whether or not git tracks the file. Symlinks are refused (Node would run the target, wherever it is).
 */
function exporterMatches(repoRoot, mainTip) {
  for (const path of EXPORTER_FILES) {
    const segments = path.split('/');
    for (let count = 1; count <= segments.length; count += 1) {
      const stat = lstatSync(join(repoRoot, ...segments.slice(0, count)));
      if (stat.isSymbolicLink() || (count === segments.length && !stat.isFile())) return false;
    }
  }
  const committed = lsTree(repoRoot, [mainTip, '--', ...EXPORTER_FILES]);
  const running = runGit(repoRoot, ['hash-object', '--no-filters', '--', ...EXPORTER_FILES]).toString('utf8').trim().split('\n');
  return EXPORTER_FILES.every((path, index) => {
    const entry = committed.find((candidate) => candidate.path === path);
    return Boolean(entry) && entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755') && entry.oid === running[index];
  });
}

/**
 * Reads the facts decideRelease needs. The tip of main comes from GitHub, never a cached ref or
 * `origin`. Only the explicit { remote } option (for tests) changes where it is read from, and
 * decideRelease refuses that remote unless told to allow it; no environment variable is consulted.
 * `remote` in the result is the URL git actually contacts, after any url.<base>.insteadOf rewrite
 * (from a config file or GIT_CONFIG_* variables), so a rewrite cannot pass for GitHub.
 */
export function readReleaseFacts(repoRoot, { remote = CANONICAL_REMOTE } = {}) {
  const git = (...args) => runGit(repoRoot, args).toString('utf8');
  const head = git('rev-parse', 'HEAD').trim();
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  // Split before trimming: the first line's status column must survive.
  const dirtyFiles = git('status', '--porcelain=v1', '--untracked-files=all', '--', 'lct_app')
    .split('\n').filter(Boolean).map((line) => line.slice(3));
  let usedRemote = null;
  try { usedRemote = git('ls-remote', '--get-url', remote).trim() || null; } catch { usedRemote = null; }
  let mainTip = null;
  if (usedRemote) {
    try { mainTip = mainTipFromLsRemote(git('ls-remote', remote, 'refs/heads/main')); } catch { mainTip = null; }
  }
  let haveMainTip = false;
  if (mainTip) {
    try { git('cat-file', '-e', `${mainTip}^{commit}`); haveMainTip = true; } catch { haveMainTip = false; }
  }
  let exporterMatchesMain = false;
  if (haveMainTip) {
    try { exporterMatchesMain = exporterMatches(repoRoot, mainTip); } catch { exporterMatchesMain = false; }
  }
  return { head, branch, dirtyFiles, remote: usedRemote, mainTip, haveMainTip, exporterMatchesMain };
}

/** Contents of the given blobs, in order, from one `git cat-file --batch`. */
function readBlobs(repoRoot, oids) {
  if (!oids.length) return [];
  const out = runGit(repoRoot, ['cat-file', '--batch'], { input: oids.join('\n') + '\n' });
  const blobs = [];
  let offset = 0;
  for (const oid of oids) {
    // Each record is "<oid> blob <size>\n<bytes>\n"; a missing object is "<oid> missing\n".
    const newline = out.indexOf(0x0a, offset);
    const [gotOid, type, size] = newline < 0 ? [] : out.subarray(offset, newline).toString('latin1').split(' ');
    const end = newline + 1 + Number(size);
    if (gotOid !== oid || type !== 'blob' || !/^\d+$/.test(size || '') || out[end] !== 0x0a) {
      throw new Error(`git cat-file did not return blob ${oid}.`);
    }
    blobs.push(out.subarray(newline + 1, end));
    offset = end + 1;
  }
  if (offset !== out.length) throw new Error('git cat-file returned more than was asked for.');
  return blobs;
}

// Where a tree path goes under dir. git archive refused such paths; writing files ourselves must too.
function targetPath(dir, path) {
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`Refusing an unsafe path in the commit tree: ${path}`);
  }
  for (let count = 1; count < segments.length; count += 1) {
    let stat = null;
    try { stat = lstatSync(join(dir, ...segments.slice(0, count))); } catch { stat = null; }
    if (stat && !stat.isDirectory()) throw new Error(`Refusing a path below a non-directory in the commit tree: ${path}`);
  }
  return join(dir, ...segments);
}

/**
 * Extracts lct_app/ of a commit into a new temporary directory. Returns { root, cleanup }.
 * The files are the commit's blobs byte for byte: unlike git archive or a checkout, no attributes
 * (export-ignore, export-subst, eol, filters) and no replace refs apply. Mode 100755 files are made
 * executable, symlinks are recreated as symlinks (last, so nothing is written through one; the
 * exporter rejects them anyway) and gitlinks (submodules) are skipped.
 */
export function extractCommitTree(repoRoot, sha) {
  if (!SHA.test(sha || '')) throw new Error('A full commit sha is required.');
  // lct_app itself must be a directory: a symlink there would become the export's root, pointing anywhere.
  const top = lsTree(repoRoot, [sha, '--', 'lct_app']);
  if (top.length !== 1 || top[0].path !== 'lct_app' || top[0].mode !== '040000' || top[0].type !== 'tree') {
    throw new Error(`Refusing to export ${sha}: its lct_app is not a directory.`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'lct-site-release-'));
  try {
    const entries = lsTree(repoRoot, ['-r', sha, '--', 'lct_app']).filter((entry) => entry.mode !== '160000');
    for (const entry of entries) {
      if (entry.type !== 'blob' || !['100644', '100755', '120000'].includes(entry.mode)) {
        throw new Error(`Unexpected entry ${entry.mode} ${entry.type} in the commit tree: ${entry.path}`);
      }
    }
    const contents = readBlobs(repoRoot, entries.map((entry) => entry.oid));
    const links = [];
    entries.forEach((entry, index) => {
      if (entry.mode === '120000') { links.push([entry.path, contents[index].toString('utf8')]); return; }
      const target = targetPath(dir, entry.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents[index], { flag: 'wx' });
      chmodSync(target, entry.mode === '100755' ? 0o755 : 0o644);
    });
    for (const [path, link] of links) {
      const target = targetPath(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(link, target);
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { root: join(dir, 'lct_app'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Source text for sites/buildInfo.js inside an export. Refuses values that are not a build identity. */
export function buildInfoModule(buildInfo) {
  const sha = String(buildInfo?.sha);
  const channel = String(buildInfo?.channel);
  if (!(SHA.test(sha) || sha === 'unknown') || !CHANNELS.has(channel)) {
    throw new Error('Refusing to stamp an invalid build identity.');
  }
  const safe = {
    sha,
    branch: String(buildInfo.branch),
    channel,
    dirty: Boolean(buildInfo.dirty),
    exportedAt: buildInfo.exportedAt == null ? null : String(buildInfo.exportedAt),
  };
  return '// Written by sites/export-source.mjs for this export. Do not edit.\n'
    + `export const BUILD_INFO = Object.freeze(${JSON.stringify(safe, null, 2)});\n`;
}

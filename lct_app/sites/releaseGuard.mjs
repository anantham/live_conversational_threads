import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Release rule (docs/adr/2026-11-28-main-is-the-only-integration-branch.md): the production Site is
// built from the tip of main as GitHub has it, never from a working tree, so uncommitted, untracked
// or ignored files cannot reach production and the stamp matches the content by construction.
// A preview export may come from any working tree, but is stamped channel "preview".
export const CANONICAL_REMOTE = 'https://github.com/anantham/live_conversational_threads.git';
const SHA = /^[0-9a-f]{40}$/;
const CHANNELS = new Set(['production', 'preview', 'unreleased']);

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
 * Pure decision. facts: { head, branch, dirtyFiles, mainTip, haveMainTip }.
 * Production needs the tip of main from GitHub and that commit in this clone; it is exported from
 * that commit (source = its sha). Preview exports the working tree (source = 'worktree').
 */
export function decideRelease(facts, { preview = false, now = new Date() } = {}) {
  const { head, branch = 'unknown', dirtyFiles = [], mainTip, haveMainTip = false } = facts || {};
  if (preview) {
    if (!SHA.test(head || '')) return { ok: false, reason: 'Could not read the current commit.' };
    return {
      ok: true,
      source: 'worktree',
      buildInfo: { sha: head, branch, channel: 'preview', dirty: dirtyFiles.length > 0, exportedAt: now.toISOString() },
    };
  }
  if (!SHA.test(mainTip || '')) {
    return { ok: false, reason: 'Could not read a single refs/heads/main from GitHub (offline, or the ref is ambiguous). A production export needs it; nothing was exported.' };
  }
  if (!haveMainTip) {
    return { ok: false, reason: `The tip of main on GitHub (${mainTip.slice(0, 8)}) is not in this clone. Run git fetch, then export again.` };
  }
  return {
    ok: true,
    source: mainTip,
    buildInfo: { sha: mainTip, branch: 'main', channel: 'production', dirty: false, exportedAt: now.toISOString() },
  };
}

/** Reads the facts decideRelease needs. The tip of main comes from GitHub, never a cached ref or `origin`. */
export function readReleaseFacts(repoRoot, { remote = process.env.LCT_RELEASE_REMOTE || CANONICAL_REMOTE } = {}) {
  const git = (...args) => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const head = git('rev-parse', 'HEAD').trim();
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  // Split before trimming: the first line's status column must survive.
  const dirtyFiles = git('status', '--porcelain=v1', '--untracked-files=all', '--', 'lct_app')
    .split('\n').filter(Boolean).map((line) => line.slice(3));
  let mainTip = null;
  try { mainTip = mainTipFromLsRemote(git('ls-remote', remote, 'refs/heads/main')); } catch { mainTip = null; }
  let haveMainTip = false;
  if (mainTip) {
    try { git('cat-file', '-e', `${mainTip}^{commit}`); haveMainTip = true; } catch { haveMainTip = false; }
  }
  return { head, branch, dirtyFiles, mainTip, haveMainTip };
}

/** Extracts lct_app/ of a commit into a new temporary directory. Returns { root, cleanup }. */
export function extractCommitTree(repoRoot, sha) {
  if (!SHA.test(sha || '')) throw new Error('A full commit sha is required.');
  const dir = mkdtempSync(join(tmpdir(), 'lct-site-release-'));
  try {
    const tar = execFileSync('git', ['-C', repoRoot, 'archive', '--format=tar', sha, 'lct_app'], { maxBuffer: 1 << 30 });
    execFileSync('tar', ['-x', '-C', dir], { input: tar });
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

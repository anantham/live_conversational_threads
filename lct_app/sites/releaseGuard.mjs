import { execFileSync } from 'node:child_process';

// Release rule (docs/adr/2026-11-28-main-is-the-only-integration-branch.md): the production Site
// is published only from a clean checkout of the current tip of main on GitHub. A preview export
// may come from anything, but is stamped channel "preview" so the live Site says so.
const SHA = /^[0-9a-f]{40}$/;

/**
 * Pure decision. facts: { head, mainTip, dirtyFiles: string[], branch }.
 * Returns { ok, reason?, buildInfo? }.
 */
export function decideRelease(facts, { preview = false, now = new Date() } = {}) {
  const { head, mainTip, dirtyFiles = [], branch = 'unknown' } = facts || {};
  if (!SHA.test(head || '')) return { ok: false, reason: 'Could not read the current commit.' };
  const dirty = dirtyFiles.length > 0;
  if (!preview) {
    if (!SHA.test(mainTip || '')) {
      return { ok: false, reason: 'Could not read the tip of main on GitHub (offline?). A production export needs it; nothing was exported.' };
    }
    if (dirty) {
      return { ok: false, reason: `The checkout has ${dirtyFiles.length} uncommitted change(s) under lct_app (first: ${dirtyFiles[0]}). Commit and merge them to main first.` };
    }
    if (head !== mainTip) {
      return { ok: false, reason: `HEAD ${head.slice(0, 8)} is not the tip of main on GitHub (${mainTip.slice(0, 8)}). Publish only from main, or pass --preview.` };
    }
  }
  return {
    ok: true,
    buildInfo: {
      sha: head,
      branch,
      channel: preview ? 'preview' : 'production',
      dirty,
      exportedAt: now.toISOString(),
    },
  };
}

/** Reads the facts decideRelease needs from git. mainTip comes from GitHub, never a cached ref. */
export function readReleaseFacts(repoRoot, { remote = 'origin' } = {}) {
  const git = (...args) => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const head = git('rev-parse', 'HEAD');
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const dirtyFiles = git('status', '--porcelain', '--', 'lct_app').split('\n').filter(Boolean).map((line) => line.slice(3));
  let mainTip = null;
  try {
    mainTip = git('ls-remote', remote, 'refs/heads/main').split(/\s+/)[0] || null;
  } catch {
    mainTip = null; // decideRelease refuses a production export without it
  }
  return { head, branch, dirtyFiles, mainTip };
}

/** Source text for sites/buildInfo.js inside an export. */
export function buildInfoModule(buildInfo) {
  const safe = {
    sha: String(buildInfo.sha),
    branch: String(buildInfo.branch),
    channel: String(buildInfo.channel),
    dirty: Boolean(buildInfo.dirty),
    exportedAt: buildInfo.exportedAt == null ? null : String(buildInfo.exportedAt),
  };
  return '// Written by sites/export-source.mjs for this export. Do not edit.\n'
    + `export const BUILD_INFO = Object.freeze(${JSON.stringify(safe, null, 2)});\n`;
}

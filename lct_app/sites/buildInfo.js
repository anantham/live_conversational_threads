// Which commit this Site build came from. A Site export (sites/export-source.mjs)
// overwrites this file with the exporting commit's identity; a build made straight
// from a working tree (local preview, tests) keeps this placeholder, so it can
// never be mistaken for a release. Read it on the live Site at GET /api/cloud/version
// or in the page's <meta name="lct-build">. Decision record: docs/adr/2026-11-28-main-is-the-only-integration-branch.md
export const BUILD_INFO = Object.freeze({
  sha: 'unknown',
  branch: 'unknown',
  channel: 'unreleased',
  dirty: true,
  exportedAt: null,
});

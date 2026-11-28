# Site release provenance — test intent

Decision record: docs/adr/2026-11-28-main-is-the-only-integration-branch.md.

- A production export is allowed only from a clean checkout (no uncommitted changes under lct_app) whose HEAD equals the tip of main read live from GitHub; a different commit, a dirty tree, an unreadable HEAD or an unreachable remote each refuse, and the refusal names the reason. A cached remote ref must never stand in for the live tip.
- A preview export may come from any commit or a dirty tree, but its build identity says channel "preview" and keeps the dirty flag, so the live Site reveals a non-release publish.
- The export writes the build identity into sites/buildInfo.js of the export only; the source tree keeps its placeholder. The generated module is importable as ES module source, frozen, and JSON-escapes every value so a hostile branch name cannot inject code.
- GET /api/cloud/version returns the build identity as JSON with Cache-Control no-store and no caller data; HEAD returns no body. A build made straight from a working tree reports sha "unknown" and channel "unreleased".
- The export test walks the real Worker and build import graph and fails on any module missing from the export, so a new server file cannot be forgotten in export-source.mjs again (sites/youtubeImport.js, 2026-11-28).
- Each guard was proven red: disabling the "tip of main" comparison fails the matching test.

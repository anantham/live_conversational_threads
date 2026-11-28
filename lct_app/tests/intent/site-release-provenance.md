# Site release provenance — test intent

Decision record: docs/adr/2026-11-28-main-is-the-only-integration-branch.md.

- A production export is built from the tip of main as GitHub has it: refs/heads/main read from the canonical GitHub URL (not origin), only the exact ref and only once (a decoy such as archive/refs/heads/main is ignored), and the commit must be in the clone. The export is extracted from that commit (git archive), so uncommitted, untracked and ignored working-tree files never reach it, whatever is checked out. An unreadable or ambiguous remote, or a commit not yet fetched, refuses with the reason. Proven with throwaway git repositories, including a remote main that moved after the last fetch.
- A preview export may come from any working tree, but its build identity says channel "preview" and keeps an honest dirty flag (untracked files count).
- The export writes the build identity into sites/buildInfo.js of the export only; the source tree keeps its placeholder. The generated module is importable ES module source, frozen, JSON-escapes every value, and refuses a sha that is not 40 hex (or the placeholder "unknown") or an unknown channel.
- GET /api/cloud/version returns the build identity as JSON with Cache-Control no-store and no caller data; HEAD returns no body. A build made straight from a working tree reports sha "unknown" and channel "unreleased".
- The export test walks the real Worker, build and Vite config import graph and fails on any module missing from the export, so a new server file cannot be forgotten in export-source.mjs again (sites/youtubeImport.js, 2026-11-28).
- Guards were proven red: making the ls-remote parser take the first sha fails the decoy tests; disabling the cap or in-flight checks in the live-checks decision fails the loop harness.

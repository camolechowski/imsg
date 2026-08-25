---
spec: ad-hoc — read-only WhatsApp counterpart to imsg
status: shipped
created: 2026-08-25
last_updated: 2026-08-25
related: []
---

# WhatsApp read-only counterpart

## Summary

This workstream adds a separate `wamsg` binary that follows imsg's composable,
JSON-first CLI shape while reading WhatsApp's local macOS Core Data SQLite store.
The implementation is strictly read-only: sending, database mutation, WhatsApp
UI automation, credential access, and external provider writes remain disabled.

## Current open questions

- [ ] Should `wamsg` eventually become a separate npm package, or remain a second binary in `imsg-cli`?

## Sessions

### 2026-08-25 — session `20260825-0961122-wa1` (agent: codex)
**Branch / working tree:** `codex/whatsapp-readonly-cli`
**Spec ref:** parent-agent task for a practical, read-only WhatsApp counterpart
**Files touched:** `src/whatsapp/*`, `skills/wamsg/*`, `scripts/make-fixture.ts`, `scripts/fix-shebang.mjs`, `tests/whatsapp-*.test.ts`, `tests/helpers.ts`, `package.json`, `README.md`, `docs/implementation-notes/*`

#### Context loaded

Read the parent `AGENTS.md` and `CLAUDE.md`, the existing imsg source, CLI,
fixtures, tests, docs, and safety configuration. The worktree started at
`0961122` with an unrelated untracked `exports/` directory, which is preserved
and excluded from this work.

#### Design decisions

- **Separate binary:** Add `wamsg` rather than mixing WhatsApp-specific commands into `imsg`; this keeps storage schemas and capability boundaries explicit.
- **Read-only local source:** Open `ChatStorage.sqlite` with SQLite's read-only mode and expose only query operations. Default discovery is limited to known WhatsApp macOS group-container locations.
- **Schema-gated adapter:** Validate required tables and columns and return a capability error when WhatsApp changes its private schema, rather than guessing or silently returning malformed data.
- **Stable automation formats:** Keep `--json` as the primary machine contract and add deterministic CSV for export-oriented commands.
- **Outbound hard stop:** Implement `send` as an explicit blocked capability. Do not import AppleScript, UI automation, Keychain, network, or provider code into the WhatsApp module.
- **SQL-scoped filtering:** Apply text, sender, date, and limit constraints in read-only SQL before hydrating attachment metadata. This avoids broad in-memory chat scans and makes `--limit` correct when sender/date filters are active.
- **Race-safe private exports:** Open new exports with exclusive creation, use `O_NOFOLLOW` to reject symlink destinations, and enforce mode `0600` on both new and explicitly forced files.

#### Deviations from spec

- **No explicit upstream schema contract:** WhatsApp does not provide a supported local database API. The adapter is based on schema metadata observed locally and is guarded with explicit compatibility checks.

#### Tradeoffs considered

- **Live database versus copied snapshot:** Opening the live store read-only preserves current WAL-visible data and avoids creating a sensitive database copy. A copied snapshot can be safer under concurrent writes, but would duplicate private data and requires lifecycle decisions outside this task.
- **Direct schema adapter versus broad dynamic inference:** A narrow known-schema adapter is easier to test and fails clearly. Heuristic inference could cover more app versions but risks incorrect joins and privacy leaks.

#### Open questions

- [ ] Decide package topology before publishing `wamsg`; no publish is authorized in this session.

#### Footguns and gotchas

- WhatsApp's local schema is private and can change without notice.
- Full Disk Access may be required even when the database path is discoverable.
- Some attachment rows name files that have not been downloaded locally.
- The live database may use write-ahead logging; immutable SQLite mode would miss recent WAL rows, so the adapter uses ordinary read-only mode.

#### What shipped this session

- Added the `wamsg` package binary and build artifact alongside the existing `imsg` binary.
- Added known-container discovery plus a fail-closed, schema-validated, read-only SQLite adapter.
- Added chats, read, search, attachment lookup, JSON/CSV export, doctor, and local whisper.cpp transcription commands.
- Added hard capability errors for send and mutating command names; no WhatsApp UI, Keychain, credential, or provider integration exists.
- Added a fully synthetic WhatsApp fixture with no real chat data or personally identifiable information.
- Added WhatsApp database/CLI/safety tests; after rebasing onto current `origin/main`, the complete repository suite passes 60 tests.
- Ran metadata-only live `doctor` and a no-match live search against the discovered local store; schema/read access passed without emitting real message content.
- Ran CodeRabbit review across all changed files, fixed its four major and two minor findings, and revalidated the suite.

#### What's next

- Decide whether a future release should keep `wamsg` as the second `imsg-cli` binary or publish it as a separate package. Schema expansion should be evidence-led and fixture-backed when new WhatsApp versions appear.

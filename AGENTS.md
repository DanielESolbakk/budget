# Budget Planner Agent Entry Point

This file is a short execution-time guide for GitHub Copilot cloud agent.

Repository-wide rules live in `.github/copilot-instructions.md`.
Path-specific rules live in `.github/instructions/**/*.instructions.md`.

## Start Here

- For explicit end-to-end delivery use `/deliver #NUMBER` or [delivering-issue](.agents/skills/delivering-issue/SKILL.md). Review-only and planning requests retain their original scope.

- Keep changes small and local to the assigned issue.
- Prefer the issue body, linked planning issue, and linked test issue as the primary task context.
- Before writing code, enforce blocker discipline from `.github/copilot-instructions.md` (open `Blocked by` issues and missing `Implementation Entry Points` are stop conditions). Check blocker states live; a closed prerequisite does not require an issue edit before starting.
- Follow PR guardrails from `.github/copilot-instructions.md`: AC mapping, test evidence checkbox, and planning-validity checks.
- Follow planning formatting and hierarchy rules from `.github/copilot-instructions.md` and issue templates.
- Self-contained Stories may declare `- None - <concrete rationale>` under Linked Enabler Issues; never invent Enablers. Structural validation does not remove `needs-grooming` or establish planning completeness or assignment readiness.
- Plan concrete layer-specific Tests alongside approved Stories before product code exists. Name the parent ACs, expected scenarios, fixtures, test-file tasks, scoped commands, and product blockers. Keep blocked Tests unassignable; use `needs-grooming` for unresolved planning defects, not the blocker alone. Do not create coverage anchors.
- Follow privacy and architecture constraints from `.github/copilot-instructions.md`; do not add cloud processing or telemetry for transaction content.
- Avoid building a second implementation of every desktop feature. Browser preview changes must reuse shared logic, explicitly handle the complete `BudgetApi`, and keep desktop-only actions unavailable; see [Browser preview](README.md#start-the-browser-preview).
- For Playwright issues, treat `.agents/skills/playwright-skill/SKILL.md` as the only detailed implementation authority; `.github/instructions/playwright.instructions.md` is a pointer, not a competing rule set.
- Keep Playwright coverage functional-only: do not add screenshot/pixel-comparison assertions, image baselines, or CI image-comparison jobs; preserve functional assertions when removing visual checks.
- If permissions prevent issue/PR body edits, post one concise owner action checklist and stop retry loops.
- Use the built-in GitHub MCP server in VS Code and discover the tool for the exact operation before reporting a capability unavailable; a missing operation on one server or alias does not mean GitHub MCP is unavailable. Follow the authentication-stop rule instead of switching aliases after an authentication failure.
- Initiate required planning validation through authorized MCP label updates or dispatch, and verify a fresh issue-specific result. Request human triggering only when the available route cannot produce a usable result; interactive write approvals still apply. See `.github/copilot-instructions.md`.
- Before batching GitHub MCP reads, wait for one call to succeed. On an authentication-required or OAuth redirect error, stop further calls to that server and retry only after the user confirms authentication is fixed, including in later sessions. See `.github/copilot-instructions.md`.
- Follow the GitHub MCP Interactive Writes contract in `.github/copilot-instructions.md`: populate full title/body/labels, verify remote PR head before opening a form, and distinguish pending requests from visible forms and saved changes. Reconcile interrupted creates; recover unusable updates only through a freshly read, owner-authorized populated replacement.

## Build And Test Commands

- Install: `npm install`
- Desktop application: `npm start`
- Browser preview with synthetic data: `npm run start:browser` (open `http://127.0.0.1:5173/`)
- Typecheck: `npm run typecheck`
- Unit tests: `npm run test:unit`
- Unit coverage report: `npm run test:coverage:unit`
- Integration coverage report: `npm run test:coverage:integration`
- Integration tests: `npm run test:integration`
- Unit mutation signal: `npm run test:mutation:signal`
- Shared financial/import recovery mutation signal (advisory): `npm run test:mutation:quality:signal`
- Unit and integration mutation signal (advisory): `npm run test:mutation:unit-integration:signal`
- Fresh-build static artifact checks (not native E2E): `npm run test:artifacts`
- Compatibility alias for that artifact lane: `npm run test:e2e:vitest`
- Playwright runtime tests: `npm run test:e2e:playwright`
- No-network verification: `npm run verify:no-network`
- Harness eval (determinism + baseline drift): `npm run eval:skill`
- Fixture verification: `npm run verify-fixture -- --input tests/fixtures/synthetic/rogaland-2026-05-synthetic.csv`

Integration tests and integration coverage use a two-worker limit in
`vitest.integration.config.ts`. Local Windows measurements passed three
two-worker runs (449 tests each); four workers timed out during property
backup recovery. The limit favors repeatability over maximum throughput and
does not raise timeouts or share databases. Run validation sequentially;
`npm run test:integration -- --maxWorkers=1` is a diagnostic override, not a
replacement for checking the configured default command.

Unit tests also enforce owned-code lint scope and strict parsing of the
application stylesheet. Installed Impeccable skill trees and generated
`.impeccable` output are excluded from ESLint; owned governance scripts,
application code and tests remain linted.

## Frontend Design Governance (Opt-In) except for material UI delivery

For material visible or interaction changes in `/deliver`, use Impeccable and the [rendered walkthrough](.agents/skills/delivering-issue/frontend-evidence.md). Otherwise Impeccable remains opt-in. Non-frontend issues require neither Impeccable nor screenshots.

### Prerequisite Check

```sh
node --version   # must be v22.12.0 or newer
```

### Installation

```sh
npx impeccable install   # run once from repository root
```

Alternative: enable the GitHub Copilot built-in Experimental setting for Impeccable (no installation required).

### Usage For Frontend Issues

1. Run `/impeccable init` before starting implementation on a frontend planning issue.
2. Run `npx impeccable check` to validate design governance after changes.
3. Do NOT commit generated files: `PRODUCT.md`, `DESIGN.md`, skill caches, credentials, or private financial artifacts.

**Privacy constraint:** Impeccable must not be used for cloud processing, telemetry, analytics, or network access to transaction content.

## Architecture Map

- `src/domain/types.ts`: shared domain types.
- `src/domain/import/`: import-specific pure logic such as transaction fingerprinting.
- `src/domain/merchant/`: merchant normalization and later categorization support.
- `src/shared/`: runtime-independent contracts, validation, and pure composition consumed by application and renderer code.
- `src/app/`: thin application-level workflows that compose domain modules.
- `src/renderer/workspaces/holding/`, `property/`, `loan/`: feature-local registry sections, create forms, history, and draft helpers; state and refresh ownership stay in the sections.
- `src/renderer/import/useImportPreflight.ts`: shared preview identity/progress/cancellation lifecycle; CSV mapping/profiles and PDF evidence stay format-specific. See [Renderer feature ownership](README.md#renderer-feature-ownership).
- `electron/main.ts`: startup, window and database lifecycle, service construction, and channel registration.
- `electron/ipc/`: responsibility-grouped IPC handlers and input validation; connection ownership remains in main.
- `scripts/`: command-line entrypoints only; keep reusable logic in `src/`.
- `tests/unit/`: pure logic tests.
- `tests/integration/`: fixture and cross-module contract tests.
- `tests/e2e/`: critical workflow smoke coverage.
- `tests/nonetwork/`: privacy and no-network enforcement.

## Issue Handoff Expectations

For a story issue to be implementation-ready, it should identify:

- likely files to change
- validation command(s)
- linked test issue(s)
- explicit unit, integration, and Playwright coverage intent
- explicit out-of-scope items

If the issue is missing those details, prefer a planning update before broad implementation.

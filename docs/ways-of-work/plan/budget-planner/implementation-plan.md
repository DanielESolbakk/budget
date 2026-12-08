# Budget Planner Implementation Plan

## Objective

Deliver the first usable version of Budget Planner in a sequence that stabilizes domain, import, categorization, and privacy-critical workflows before broader UI polish.

## Phase Sequence

### Phase 1: Foundations

- Create the feature PRD
- Create the technical breakdown
- Create the project plan and issues checklist
- Create the architecture decision record for the locked stack
- Create the domain glossary
- Define the initial schema and repository contracts

Exit criteria:

- Planning artifacts exist and align with repository instructions
- Domain vocabulary is stable enough for implementation naming
- Schema direction is documented well enough to start imports

### Phase 2: Import And Categorization Core

- Implement import jobs and extensible parser adapters
- Implement standalone text and binary PDF extraction with multi-page row handling
- Implement CSV import and field mapping
- Implement cross-format import review, correction, and dismissal audit
- Implement manual entry and duplicate detection
- Implement duplicate detection
- Implement merchant normalization and deterministic categorization
- Implement review queue and correction workflow

Exit criteria:

- A user can import data and review low-confidence results
- Import provenance and duplicate handling are working
- Corrections feed future categorization behavior

### Phase 3: Desktop User Workflows

- Build Electron shell and IPC boundaries
- Build React onboarding, import, ledger, review, dashboard, budget, and forecast views
- Add search and filters
- Add monthly targets and simple forecast surfaces

Exit criteria:

- Critical user flows work end-to-end through the desktop shell
- Renderer remains thin and business logic stays outside UI components

### Phase 4: Privacy, Quality, And Release Readiness

- Add backup and export flows
- Add no-network verification
- Add representative fixtures
- Add unit, integration, and end-to-end coverage
- Add performance checks for 10,000 transactions and multiple accounts

Exit criteria:

- Privacy and backup/export workflows are verified
- Required automated coverage exists for risk-bearing behavior
- Performance is acceptable for expected local usage

## Workstream Dependencies

### Approved Native Currency Precision Foundation (F1.3)

The owner selected app-wide native-currency precision rather than limiting the mortgage calculator to two-decimal currencies. F1.3 (#634) belongs to the shared foundation and includes only the changes to existing workflows required to adopt that foundation, not unrelated workflow enhancements. Its implementation Stories and layer-specific Tests are planned in #635, #640, #644, and #648; issue creation alone is not delivered behavior. Complete structural validation and semantic readiness checks before assignment.

The owner confirmed there is no production data and approved a clean-slate transition. First decide and document an offline scale contract and versioned database and snapshot boundaries. Old fixed-two-decimal data and snapshots are not migrated; incompatible formats must fail explicitly without automatic reinterpretation, deletion, or overwrite. Then deliver new-format persistence and backup support followed by the affected import, entry, calculation, report, and export consumers. Preserve new-format transaction identity, undo evidence, and local-only operation; gate changed-scale entry and import until all downstream consumers are ready.

Use synthetic NOK 100.00, JPY 100, and KWD 1.234 cases. At a synthetic rate of NOK 0.07 per JPY, JPY 100 converts to NOK 7.00; at NOK 30 per KWD, KWD 1.234 converts to NOK 37.02. Include repeat import, failed-restore rollback, incompatible old-format rejection, safe-integer overflow, unknown currency, and no-network cases. Preserve the existing NOK behavior.

Story #402 is blocked by #634 and depends on the delivered currency contract and applicable runtime seams. Do not assign a partial implementation of the blocked Story.

### Approved Mortgage Evidence Import (#264)

The existing F9.2 Feature (#264) owns mortgage evidence and repayment scenarios. Its first bank-import slice is Story #539 with Unit #541, Integration #543, and Playwright #544. Later refresh, reconciliation, calculator, and reporting work remains with its separately planned Stories; household forecast consumers stay with their existing owners.

Story #654 extends reviewed imports with a local loan-details PDF, one-at-a-time file selection, and explicit non-overwriting partial loan terms. Unit #655, Integration #656, and Playwright #657 own the associated tests. Preserve field provenance, backup/restore, and evidence lifecycle; unknown terms and actual balances remain unknown.

Keep mortgage HTML parsing within deterministic file, character, element, and depth limits exercised by tests. These limits are input-safety guardrails, not device-performance claims. Do not add timed mortgage benchmarks or runner-profile requirements to this Story; profiling requires a separately approved task if a concrete performance problem emerges.

Retain an explicitly labeled unsupported loan-product type as partial source evidence, without deriving a repayment model from it. The additive evidence shape is included in snapshot v17, while v16 snapshots remain restorable.

Reject explicit loan or currency identity mismatches; attachment confirmation cannot override contradictory evidence. When identity evidence is inconclusive rather than contradictory, require explicit attachment confirmation and record that provenance. Preserve disputed manual fields, show both values and provenance, and accept only independently valid non-conflicting scope. Support an explicit incomplete/source-only loan with unknown actual balance, preserve manual and actual history, and never turn projected rows into transactions. Implement each behavior test-first after its planning gates are satisfied.

### Approved Activity Automation Follow-On

Follow [Activity automation plan](activity-automation-plan.md). Deliver F3.4
create/rename (#587) before merge (#588), with layer-specific Tests #589-#594
planned before product implementation. Fresh structural validation, semantic
planning checks, and runtime prerequisites gate implementation. Use observed
red-green-refactor cycles; planning issue creation is not passing test evidence.

The subsequent merchant-recognition, unknown-merchant learning, batch-review,
and recurring-suggestion workstreams remain roadmap scope until concrete
Story/Test planning and behavioral decisions are complete.

### Approved Inline Transaction Category Editing

Deliver S3.3.2 (#598) on its own feature branch and PR, separate from the open
split-editor delivery. The category-first ledger editor keeps one transaction
as the edit target, offers optional future-only rule learning, and reveals
validated allocation splitting only on request. Unit, integration, and native
Playwright Tests #599-#601 own their respective verification layers. Preserve
the existing review-correction and category-management workflows.

| Workstream | Depends on | Blocks |
| --- | --- | --- |
| ADR and glossary | None | Schema, technical breakdown, consistent issue writing |
| Schema and repositories | ADR and glossary | Import, categorization, budget target persistence |
| Import pipeline | Schema | Import review, dashboard totals, export |
| Import review and correction | Import pipeline and row-state schema | Corrected ledger records and downstream categorization |
| Categorization engine | Schema and import pipeline | Review workflow, dashboard accuracy |
| Desktop shell and UI | Schema, import, categorization | End-to-end flows |
| Backup, export, privacy verification | Stable schema and shell | Release readiness |
| Automated tests | Working slices in each prior workstream | Feature completion and merge readiness |

## Validation Plan

### Before Import Buildout

- Validate sanitized text, CSV, and binary PDF samples for multiple bank layouts
- Confirm multi-page PDFs, wrapped descriptions, malformed rows, and likely account mapping cases

### During Import And Categorization

- Add unit coverage for extraction, parser adapters, row classification, and rule logic
- Add integration coverage for import-to-ledger and review-state behavior
- Add regression tests for duplicate and correction behavior when bugs are fixed
- For mortgage bank evidence, test semantic HTML roles, exact validation, unknown-versus-actual fields, inert parsing, and non-destructive persistence at the Unit and Integration layers.
- Preserve bounded parsing and cancellation through deterministic tests. Do not use timed measurements or runner profiles as acceptance gates, and make no platform-specific performance claim for this Story.

### During UI Delivery

- Add Playwright coverage for file selection, import review, correction, dismissal, dashboard, forecast, export, and backup flows

### Before Release Readiness

- Run no-network verification in development and packaged builds
- Run performance checks with at least 10,000 transactions and multiple accounts
- Verify mortgage import caps, cancellation, preview, and recovery against their approved measurable limits and synthetic fixtures

## Test Framework Ownership

This repository uses two test frameworks with distinct, non-overlapping ownership.

### Vitest (unit, integration, and static artifact checks)

- **Scope**: pure logic, parsing, normalization, domain calculations, React component rendering (via `renderToStaticMarkup`), IPC contract behavior.
- **Entry points**: `tests/unit/`, `tests/integration/`, `tests/e2e/`, `tests/nonetwork/`.
- **Runs in**: Node process, no Electron binary required.  Safe to run with `ELECTRON_SKIP_BINARY_DOWNLOAD=1`.
- **Commands**: `npm run test:unit`, `npm run test:integration`, `npm run test:artifacts`, `npm run verify:no-network`.
- **Artifact lane**: `npm run test:artifacts` rebuilds main, preload, and renderer once before static inspection, even when outputs exist. `npm run test:e2e:vitest` is its compatibility alias, not native startup or IPC evidence.

### Playwright (Electron runtime smoke)

- **Scope**: desktop runtime flow validation — window boot, root render, preload bridge availability, forecast section output, and CI failure artifact retention.
- **Entry points**: `tests/playwright/` (specs and POM modules).
- **Runs in**: launched Electron process via Playwright `_electron` API.  Requires a built app (`npm run build`) and the Electron binary.
- **Command**: `npm run test:e2e:playwright`.
- **POM convention**: use `tests/playwright/pom/` for reusable page-object abstractions; keep business assertions in specs.
- **Locator strategy**: prefer `getByRole` role-first locators; use `getByText` for unique prose; avoid CSS selectors.
- **Assertions**: use Playwright web-first assertions (`expect(locator).toBeVisible()`); never use fixed timeout sleeps.
- **Isolation**: each spec file is self-contained with explicit `beforeAll`/`afterAll` lifecycle for the Electron application instance.
- **CI artifacts**: traces (`test-results/`) and HTML report (`playwright-report/`) are retained on failure.

### Decision rule

If a test can be written as a Vitest unit or integration test, write it there.  Only escalate to Playwright when the test requires an actual Electron launch, DOM rendering in a live window, or IPC wiring through the preload bridge.

## Required Scripts And CI Expectations

Once scaffolding exists, the repository must provide CI scripts for:

- `lint`
- `typecheck`
- `test:unit`
- `test:integration`
- `test:artifacts` (fresh-build static inspection)
- `test:e2e:vitest` (compatibility alias)
- `test:e2e:playwright` (when Playwright coverage is in issue scope)
- `verify:no-network`

## Risks And Mitigations

- PDF variability: mitigate with bank-specific parser adapters and sanitized fixtures.
- Native SQLite packaging: mitigate with explicit packaging documentation and early build validation on Windows.
- LLM implementation drift: mitigate with acceptance-criteria-to-test mapping, PR guardrails, and issue-ready planning docs.
- Public repository exposure: mitigate with sanitized fixtures, repo-relative documentation, and gitignored local-only artifact paths.

## Immediate Next Actions

1. Create ADR and glossary artifacts.
2. Create the GitHub issue breakdown from these docs.
3. Scaffold the initial Electron and TypeScript workspace once the issue plan is accepted.

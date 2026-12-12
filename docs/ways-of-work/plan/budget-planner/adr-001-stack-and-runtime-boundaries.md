# ADR-001: Stack and Runtime Boundaries

## Status

Accepted

## Date

2026-05-23

## Context

Budget is a Windows-first desktop household-finance suite for one local household
user. Budgeting is the core first product slice and must support digital PDF
statements, CSV import, and manual transaction entry while keeping transaction
content on-device by default. The separate
[suite and truth-boundary decision](adr-003-household-finance-suite-boundaries.md)
governs how asset, liability, mortgage-evidence, and planning capabilities fit
without changing this runtime stack.

The repository is LLM-developer-first, so the architecture must reduce ambiguity and encourage deterministic implementation and testability.

## Decision Drivers

- Local-first privacy and no-network-by-default handling of financial content
- Predictable implementation path for TypeScript-oriented contributors
- Clear separation of UI and business logic for test coverage
- Practical desktop packaging for Windows
- Deterministic categorization and auditable correction flows

## Decision

Use the following locked stack unless superseded by a later ADR:

- Electron for desktop runtime and packaging
- React for renderer UI
- TypeScript across renderer, main process, and shared contracts
- SQLite for local persistence, using better-sqlite3 or equivalent binding

## Runtime Boundaries

### Renderer Process

- Responsible for presentation and user interaction only
- Must not directly access SQLite or raw file-system persistence behavior
- Calls business workflows through IPC contracts

### Main Process and Service Layer

- Source of truth for business logic
- Owns import orchestration, persistence, categorization, export, backup, and forecast workflows
- Performs boundary validation on IPC payloads before invoking services

### Shared Layer

- Owns domain types and validation contracts shared across runtime boundaries
- Defines stable contracts for IPC and service interfaces

### Import and Parser Layer

- Uses source-aware parser adapters (for example, per bank statement format)
- Keeps parser-specific logic isolated instead of merging all heuristics into one parser

## Privacy and Data Handling Constraints

- Transaction content remains local by default
- No background network calls for transaction workflows
- No cloud sync, bank APIs, telemetry, or analytics in baseline scope
- Only sanitized or synthetic fixtures are allowed in committed repository artifacts

### Offline-Only Valuations

- Property and other registry valuations are entered by the user and remain local.
- Each valuation snapshot preserves the entered amount and currency, with a separate effective date and recorded-at ISO timestamp.
- The registry must not automatically fetch external valuations, quotes, or exchange rates, and must not introduce any outbound request for valuation workflows.
- Existing user-initiated import/export boundaries and no-network verification remain unchanged; a missing exchange rate never changes a recorded property amount or currency.

### Append-Only Valuation Corrections

- Correcting a property valuation appends a superseding or void record that references one active valuation; it never edits or deletes the target snapshot.
- A superseding record carries the replacement effective date, amount, and currency. A void record retains the target's original date, amount, and currency for audit history.
- Local persistence and compatible backup snapshots preserve correction links. Snapshots from the earlier fixed-two-decimal generation are rejected as described below.
- Correction workflows remain local-only and do not fetch valuation data, quotes, or exchange rates.

### Mortgage Evidence Import

- Saved mortgage HTML is user-selected local data. Parsing never executes scripts, loads styles or frames, follows links, or requests remote resources.
- Source roles, source identity, source-as-of dates, and import time remain explicit. Uncertain identity requires confirmation before pairing; contradictory identity cannot be repaired by confirmation.
- Bank schedules are projected evidence. They never overwrite actual balance checkpoints, create ledger transactions, or substitute for missing actual balances.
- A source-only loan is an explicitly incomplete local loan state. Unknown balances and terms remain unknown, and accepted bank-plan versions retain immutable provenance.
- Existing manual corrections and household choices are preserved. Disputed fields are shown with both values and provenance and are not overwritten without explicit resolution.
- The versioned household backup snapshot is the related local export for this slice and preserves evidence and stable obligations through backup/restore. Ledger CSV remains transaction-only; no separate per-loan export is in scope.
- Mortgage HTML parsing uses deterministic file and structure limits as input-safety guardrails. They are not benchmark-derived responsiveness claims; timed mortgage benchmarks, runner-profile gates, and platform-specific performance claims are outside the current Story scope.

### Native Currency Precision

- The clean-slate representation stores amounts as safe integers in the minor units of their currency. The offline ISO 4217 List One release dated 2026-09-17 defines supported numeric scales; its SHA-256 is `33139B438657D1CEE116BA737807EA71D19D6DE4B90F799A09C56F0CC6A1B0FF`. The owner reports permission from SIX to use the supplied list; the verification was not independently inspected. Unknown currencies and entries without numeric scales are rejected.
- Scale data is updated offline through review, never fetched at runtime. A changed or removed scale requires an explicit representation-version and compatibility decision before persisted amounts can be interpreted under it.
- New databases use a dedicated SQLite application identifier and generation marker. Existing unmarked, unsupported, corrupt, and incomplete files are rejected before schema or seed writes. First creation, concurrent access, SQLite WAL state, and interrupted initialization must not cause existing data to be overwritten.
- Snapshot version 27 is the native-scale boundary. Version 28 adds reviewed partial mortgage terms with evidence provenance; version 29 adds bank-stated mortgage payment and monthly debit-day evidence. Versions 27 through 29 are readable, while versions 1 through 26 and unsupported versions are rejected before pre-restore backup creation or ledger replacement. Restore remains atomic and preserves identity, provenance, and recovery history. The ledger format generation advances atomically so older applications reject upgraded ledgers; version 29 backups require this application version or newer. A bank-stated payment remains source evidence, not an actual transaction or a permanent payment term.
- Until native-scale entry, import, reporting, and export consumers are delivered and verified together, desktop startup and ingress reject changed-scale and unsupported data explicitly. The storage and backup services remain testable with synthetic changed-scale amounts, and supported two-decimal workflows remain available.

## Testing Implications

- Unit tests for parser adapters, merchant normalization, rule evaluation, and forecasting logic
- Integration tests for import-to-ledger behavior, correction persistence, and backup/restore workflows
- End-to-end desktop tests for critical user journeys
- A no-network verification check is required for development and packaged builds
- Mortgage HTML unit, integration, and Playwright tests cover semantic parsing, exact validation, source-only loans, inert handling, revision-checked acceptance, and recovery

## Consequences

### Positive

- Unified TypeScript stack improves implementation consistency and handoff quality
- Clear runtime boundaries make business logic easier to test and review
- SQLite preserves local-first privacy and supports deterministic behavior

### Negative

- Native SQLite bindings can introduce Windows packaging and rebuild friction
- Electron packaging and update pipelines add operational complexity
- Strict boundaries require discipline in IPC contract design

## Alternatives Considered

### Tauri plus React plus TypeScript plus Rust services

Rejected for first release. While technically viable, it introduces a split-language delivery path and higher implementation risk for LLM-driven iteration.

### PySide plus Python plus SQLite

Rejected for first release. Desktop feasibility is strong, but it diverges from the TypeScript-first collaboration and tooling path chosen for this repository.

### Browser-only web app

Rejected for first release. It weakens local-only guarantees and introduces unnecessary privacy and deployment complexity for the target scope.

## Acceptance Criteria

- [ ] Runtime boundaries are enforced in code layout and reviews
- [ ] Renderer code does not directly own persistence or import business logic
- [ ] Business workflows are testable outside UI components
- [ ] CI validates required lint, typecheck, test, and no-network scripts once scaffolding exists
- [ ] Follow-up ADRs are created before changing stack or boundary decisions

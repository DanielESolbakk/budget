# Budget Technical Breakdown

## Architecture Summary

Budget uses Electron for the desktop shell, React for the renderer, TypeScript
for application code, and SQLite for local persistence. It is a modular
monolith for a local-first household-finance suite: household ledger, planning,
registry, mortgage-evidence, and data-safety capabilities share infrastructure
but retain separate source-of-truth contracts. The Electron main process and
service layer own business logic. The renderer is limited to presentation and
user interaction.

## Runtime Boundaries

### Renderer

- Onboarding screens
- Import flow UI
- Ledger, search, filters, and review UI
- Budget and forecast views
- Backup and export UI

### Main Process And Services

- IPC handlers
- SQLite access and migrations
- Import orchestration
- Local document extraction
- Text, CSV, and PDF parser adapters
- Merchant normalization
- Categorization rules and confidence logic
- Forecast calculations
- Backup and export services
- No-network verification hooks

### Shared Layer

- Domain types
- Validation contracts
- Result types and error envelopes
- Shared enums and constants

## Module Breakdown

### Import Pipeline

- Import coordinator creates an import job and routes text, CSV, and PDF input to the correct parser adapter.
- Local document extraction converts binary PDFs to text while preserving page and source-row metadata.
- Standalone text files enter the same parser boundary without requiring PDF extraction.
- CSV parser adapter handles delimiter, encoding, and field mapping.
- Manual entry uses shared validation and persistence contracts.
- Duplicate detection compares imported candidates against persisted transactions.
- Import review records parsed rows, unresolved rows, warnings, duplicates, corrections, and dismissals.
- Valid rows may persist immediately; unresolved rows never become transactions until corrected, and dismissed rows retain an audit record.

### Mortgage Evidence Import

- A source-aware Rogaland HTML adapter reads saved details and repayment-plan pages as inert data. It does not extend the transaction statement parser contract.
- `src/shared/mortgageBankEvidence.ts` owns shared typed evidence and validation contracts; `src/domain/import/rogalandMortgageHtml.ts` owns semantic extraction, normalization, exact validation, and source-context retention.
- Preserve explicitly recognized unsupported product-type labels and values as partial source evidence; do not infer a repayment model from them.
- Retain the bank-stated payoff date and its original label/value as source evidence. Show it separately from the final available schedule period; it does not establish that a payment was made.
- Compare a supplied, unambiguous payoff date only with the unique monthly row for that month. A nonzero projected closing balance makes the evidence partial and requires explicit review; a zero balance is consistent but does not confirm payment. Missing or conflicting dates, annual summaries, missing balances, and schedules without the payoff month remain unverified, not mismatches.
- `src/app/mortgageBankImportService.ts` composes bounded local file reads, keyed loan identity, preview, revision checks, and transactional acceptance through the existing loan and backup services. The OS-protected fingerprint key remains local and is excluded from portable snapshots.
- Imported monthly and annual schedule periods remain projected bank evidence. They never become ledger transactions or actual-balance checkpoints.
- An explicitly incomplete/source-only loan may retain valid bank evidence while actual balance and unavailable terms remain unknown. Existing manual fields, shares, actual checkpoints, and associations remain authoritative.
- Story #654 adds reviewed partial original principal and nominal interest rate to incomplete loans. Save only explicit selections from unambiguous accepted evidence, with per-field source provenance and atomic non-overwrite. Missing terms are absent, not zero; a bank-signed principal requires explicit positive-amount review. Do not equate an undated nominal rate with the original rate.
- A source-aware details-PDF adapter runs locally with bounded file, page, and text limits. Repayment-plan PDFs and scanned documents remain unsupported.
- Persistence adds immutable bank-plan versions, provenance, keyed identity fingerprints, and stable obligation identity through additive migrations. A unique monthly source period is identified by its persisted loan ID, year, and month, independently of evidence version; annual summaries and unknown periods are not monthly obligations, and duplicate monthly periods are explicitly unsupported. These identities do not establish that a payment is payable or settled. Snapshot v19 adds payoff-date evidence; v18 carries fingerprints and v17 snapshots without them remain restorable and are sanitized with the local key. A fingerprint from another installation is preserved through restore and requires source-reference disclosure plus explicit acknowledgment before attachment. Fingerprint key IDs and digests are validated at the snapshot boundary. The versioned household backup snapshot preserves those relationships; ledger CSV remains transaction-only, with no separate per-loan export in this slice. Older releases cannot restore v19 snapshots.
- The renderer reuses the loan workspace and shared import-preflight lifecycle. It presents unavailable identity checks with an on-demand reference reveal and gated, keyboard-accessible confirmation. File access and persistence remain in the main process behind grouped, validated IPC.

### Categorization Pipeline

- Merchant normalization standardizes raw merchant text into a consistent alias candidate.
- Categorization rule evaluation applies user and seeded rules in deterministic order.
- Confidence scoring distinguishes auto-accept, review, and uncategorized outcomes.
- User corrections create or refine local categorization rules for future imports.
- Inline ledger edits use a shared single-category/split intent and expected
  transaction/rule state. The repository atomically saves the selected
  transaction, manual categorization provenance, optional future-only merchant
  rule, allocation replacement, and recovery history. Unchanged matching edits
  are no-ops; stale records and rules are rejected. Backup format 14 retains
  edit history while format 13 remains restorable. Validated IPC owns the
  desktop-only read/write boundary; browser preview rejects edit writes.
- F3.4 plans a persisted category catalog with stable IDs, additive legacy
  registration, user-managed labels, and inactive merged-category resolution.
  Category services and repository transactions own merge calculations and
  writes; renderer controls only selection, preview, and confirmation.
- Category merge preserves immutable correction/import/propagation evidence,
  consolidates current allocations, sums colliding targets safely, and resolves
  old rule/undo category IDs without reactivating merged categories. Snapshot
  contracts retain catalog and merge evidence. See
  [Activity automation plan](activity-automation-plan.md) for migration and tests.

### Ledger And Review

- Ledger queries expose filtering by account, date, merchant, amount, category, and confidence.
- Date-only ledger bounds cover the entire UTC calendar day; timestamp bounds are inclusive instants at millisecond precision, including equivalent `Z` and offset representations. Unparseable bounds produce an explicit error.
- Two-decimal amount parsing, presentation and edit serialization use exact minor-unit arithmetic in `src/domain/money/minorUnits.ts`; public values remain safe-integer numbers, never BigInt over IPC or in snapshots. Formatters and edit serialization throw `RangeError` for nonfinite, fractional or unsafe minor-unit values. Renderer wrappers retain their distinct signed, unsigned and grouping policies, including the existing Number syntax/tolerance for reserves and scenarios. Percentage inputs retain their own range checks. Recorded-currency codes, forecast currency symbols and registry code-prefix displays remain distinct; edits use ungrouped point-decimal strings.
- SQLite derives and indexes `transactions.booked_at_millis` for date-range filtering while preserving `booked_at_iso`, existing text sort order, fingerprints and backup contracts. All transaction insertion paths populate the numeric value. Opening an older database atomically adds/backfills the column and creates the index; an unparseable historical booking aborts that upgrade without changing its original booking data. Rows inserted by an older application are backfilled on the next open. Backup recovery derives the value again from the original strings.
- Import review isolates unresolved rows from text, CSV, and PDF imports.
- Categorization review isolates low-confidence and uncategorized transactions.
- Correction actions update the transaction record and retain provenance.

### Native Currency Precision Foundation

- F1.3 replaces the assumption that every currency has two decimal places with an explicit, deterministic, offline currency-scale contract shared by entry, source-aware imports, domain calculations, persistence, IPC, displays, exports, and recovery. Reject unknown or unsupported scales explicitly instead of assuming two.
- The owner confirmed there is no production data and approved a clean slate. Do not migrate old fixed-two-decimal financial records or snapshots; reject incompatible formats explicitly without silently reinterpreting, overwriting, or deleting existing files.
- Existing compatibility and additive-migration descriptions elsewhere in these plans describe the current implementation; the F1.3 version boundary will supersede them for incompatible fixed-two-decimal databases and snapshots.
- Specify the new database and snapshot version boundaries, explicit incompatible-format errors, atomic restore, and downgrade limitations in the implementation plan and ADR before product code is assigned. New-format backups preserve amounts, IDs, provenance, and recovery history.
- Preserve duplicate detection and import identity for repeat imports in the new representation. Exchange conversion must account for source and NOK scales without changing the rate provenance or original value.
- Use exact, bounded arithmetic internally; IPC and portable snapshots retain safe serializable contracts. Previously rounded-away source digits cannot be reconstructed or invented.

### Budgeting And Forecasting

- Monthly budget target service stores and aggregates per-category targets.
- Forecast service derives simple forward projections from historical recurring transactions and current balances when available.

### Backup And Export

- Backup snapshot service captures database state and metadata needed for restore.
- Export service produces user-controlled outputs such as CSV.

## Data Model Direction

### Core Entities

- household
- account
- transaction
- category
- merchant alias
- categorization rule
- import job
- import review item
- budget target
- forecast assumption
- backup snapshot
- mortgage import receipt
- bank-plan version
- mortgage schedule period
- mortgage obligation

### Suggested Tables

- `households`
- `accounts`
- `transactions`
- `categories`
- `merchant_aliases`
- `categorization_rules`
- `import_jobs`
- `import_job_rows`
- `import_review_items`
- `budget_targets`
- `forecast_assumptions`
- `backup_snapshots`

## Persistence Notes

- Use additive schema evolution with explicit migrations.
- Store import provenance for each transaction and review item.
- Preserve source file identity, page number, raw row text, and parser diagnostics for review and audit.
- Keep valid transaction persistence separate from unresolved-row and dismissal state.
- Maintain clear correction history or auditable rule provenance.
- Keep imported projected debt, booked payments, manual corrections, and actual balance checkpoints as distinct records with source and date provenance.
- Preserve accepted mortgage evidence and stable obligations through additive migrations and the versioned household backup snapshot export/restore. Keep ledger CSV transaction-only; no separate per-loan export is in scope.

## Multi-Format Import Strategy

- Accept standalone text files, CSV files, and binary PDFs through one local import boundary.
- Extract text from binary PDFs locally before adapter selection; scanned-image OCR remains out of scope.
- Support multi-page PDFs, repeated page headers and footers, and descriptions wrapped across continuation lines.
- Select adapters by source capabilities rather than hard-coding one bank in the import coordinator.
- Add bank-specific adapters when layouts diverge, while keeping the shared transaction and review contracts stable.
- Unknown layouts produce explicit diagnostics and reviewable unresolved rows instead of silently producing incomplete transactions.
- Saved mortgage HTML follows its own evidence adapter and is never routed through transaction import or treated as a booked statement.
- Pair details and schedules only with sufficient identity evidence; preserve source-as-of, rate-effective, planned-payment, booking, and import times separately.
- Keep mortgage import within deterministic parser file, character, element, and depth limits. Treat these as input-safety guardrails, not device-performance claims; timed benchmarks and runner-profile checks are not part of this Story.

## SQLite Binding Note

- `better-sqlite3` is a reasonable default for synchronous local desktop access and deterministic query behavior.
- Document native-module rebuild and packaging steps explicitly in the future ADR and implementation setup.
- If packaging friction becomes disproportionate, an equivalent SQLite binding can be substituted without changing the broader architecture.

## Testing Breakdown

### Unit

- PDF extraction and text normalization helpers
- Text, CSV, and PDF adapter selection and row classification
- Import review state transitions and correction validation
- Mortgage HTML semantic parsing, source roles, exact minor-unit reconciliation, capability limits, and source-context evidence
- Mortgage identity normalization, keyed fingerprints, and source-reference sanitization
- Duplicate detection
- Merchant normalization
- Categorization rules and confidence logic
- Forecast calculations
- Export serializers
- Native-currency parsing, scale-aware rounding, overflow, unknown codes, and exact conversion

### Integration

- Import-to-ledger flow for text, CSV, and binary PDF inputs
- Import review persistence, correction, and dismissal audit behavior
- Correction updates rule behavior
- Budget target persistence and aggregation
- Backup restore integrity
- No-network verification harness for protected workflows
- Mortgage import, source-only loan persistence, atomic cancellation/revision behavior, compatible recovery/export, and bounded inert parsing
- Current snapshot v17/v18 compatibility, v19 payoff-date validation, fingerprint validation, and foreign-fingerprint preservation during restore; F1.3 changes this boundary to explicitly reject incompatible fixed-two-decimal snapshots.
- Currency-scale storage, incompatible-format rejection, new-version backup/restore, duplicate identity, imports, reports, and no-network behavior

### End-to-End

- Select and import text, CSV, and PDF files
- Review, correct, and dismiss unresolved import rows
- Review and correct categories
- Search ledger
- Update budget targets
- View forecast
- Export data
- Restore backup
- Import and review mortgage bank evidence in the existing loan workflow
- Disclose source references and explicitly confirm mortgage attachment when a restored identity fingerprint cannot be checked on this installation
- Enter and review synthetic zero-, two-, and three-decimal currencies; exercise new-format backup and explicit incompatible-snapshot rejection

## Open Technical Risks

- PDF layout variance across Norwegian banks
- Binary PDF extraction quality for wrapped and multi-page rows
- Native SQLite packaging on Windows with Electron
- Review-state complexity across three input formats
- Semantic and identity variation in saved mortgage HTML, including the risk of treating projected schedules as actuals
- Mortgage import performance profiling and platform-specific performance claims are out of scope; any future profiling requires a separate approved task.
- Drift between seeded categories and user-corrected rules
- Ensuring no-network verification remains meaningful in development and packaged builds
- Old fixed-two-decimal databases and backups can be corrupted by an unversioned currency-scale change; reject incompatible formats without modifying them.

## Decisions To Lock In ADRs

- Final SQLite binding and packaging guidance
- PDF extraction library and extensible adapter strategy
- Import review row states and correction audit schema
- Shared validation library choice
- Desktop test harness split for Vitest e2e smoke and Playwright runtime e2e
- Native-currency scale, clean-slate storage, snapshot compatibility, and atomic recovery boundaries for F1.3

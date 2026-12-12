# Budget Product Requirements

## Overview

**Budget** is the product name for a Windows-first, local-first
household-finance suite used by one household user managing multiple accounts on
one machine. Budgeting is the primary entry point: the product imports standalone
text statements, binary bank statement PDFs, CSV exports, and manual entries,
then organizes transactions with deterministic categorization rules and human
review workflows.

The suite architecture also accommodates manual asset and liability records,
valuation history, and mortgage evidence and reconciliation. These capabilities
retain separate domain ownership and truth semantics rather than becoming
variations of a ledger transaction.

The first milestone prioritizes reliable import, understandable categorization,
searchable review, monthly dashboards, monthly category targets, simple
forecasting, and backup and export. Product identity does not make every suite
capability part of one release. Feature, Story/Enabler, and Test planning still
determine approval, dependencies, assignment readiness, and release inclusion.

## Problem Statement

The user needs a modern local desktop tool to understand monthly income,
expenses, targets, household obligations, and relevant asset context without
depending on bank APIs, cloud processing, or third-party budgeting services.
Existing budgeting tools often assume online sync, cloud storage, or opaque
categorization. This product must keep financial content on-device by default
and provide useful automation and review workflows without collapsing its
different sources of truth into one ledger model.

## Target User

- One local household user managing multiple accounts
- Comfortable importing statements manually
- Runs on Windows 11 Home or Pro, version 25H2 or newer. The owner-selected mortgage performance reference is a Windows 11 25H2 PC with an Intel Core i7-13700F (16 cores, 24 logical processors) and 32 GiB RAM. For `npm run benchmark:mortgage-association` on that reference, the owner-approved limits are 5 seconds for the association workflow and 512 MiB whole-process peak RSS. Measurements on it do not establish performance on smaller devices.
- Needs clear monthly overviews, category tracking, forecast visibility, and
  source-aware context for assets and liabilities
- Values privacy, local control, and understandable categorization logic

## Product Charter

- **Primary job:** help one household understand cashflow, category targets,
  and near-term planning from a local, reviewable transaction ledger.
- **Suite job:** support household net worth through asset and liability records,
  dated valuations, and mortgage evidence without weakening the ledger's
  provenance rules. Net-worth forecasting and offline value refresh require
  separate approval and readiness; neither is a first-release commitment.
- **Brand:** Budget remains the product name; "household-finance suite"
  describes its scope rather than a rename.
- **Deployment:** one local desktop user on one machine, with no baseline cloud
  dependency.
- **Release governance:** a capability's appearance in this charter or the
  architecture does not establish delivery readiness. The approved work
  hierarchy and Definition of Ready/Done continue to control release scope.

The accepted
[household finance suite and truth-boundary decision](adr-003-household-finance-suite-boundaries.md)
defines the capability and record-authority rules used by this PRD.

## Goals

- Import transactions from standalone text files, CSV files, binary digital PDFs, and manual entry
- Route imports through extensible source-aware adapters without hard-coding one bank in the import coordinator
- Normalize merchants and categorize transactions using deterministic rules first
- Surface low-confidence classifications for review and correction
- Show monthly dashboards for income, expenses, and category performance
- Support monthly category targets and simple forward-looking forecasts
- Keep financial transaction content local by default
- Provide backup and export without vendor lock-in
- Keep booked transactions, projected bank evidence, manually entered
  valuations, and calculated forecasts distinguishable in storage, workflows,
  UI, backup, and export

## Non-Goals For First Milestone

- Live bank synchronization
- Bank APIs
- Multi-device collaboration
- Cloud processing of transaction content
- Scanned-image OCR unless real samples make it necessary
- Advanced envelope budgeting as a release blocker
- Advanced goal-based planning as a release blocker

## Product Scope

### In Scope

- Household, account, transaction, category, merchant alias, categorization rule, budget target, forecast assumption, import job, and backup snapshot concepts
- Standalone text statement import
- Binary digital PDF statement import
- CSV import
- Manual transaction entry
- Duplicate detection and import provenance
- Default editable categories
- Expanded built-in and custom categories with stable IDs, renaming, and
  previewed/confirmed safe merges under F3.4; see
  [Activity automation plan](activity-automation-plan.md).
- Merchant normalization and rule-based categorization with confidence scoring
- Review queue for low-confidence or unmatched transactions
- Search, filter, and manual correction workflows
- Category-first inline transaction edits with optional future-only merchant
  learning and validated allocation splitting
- Monthly category targets
- Simple forward cashflow projection
- User-entered household asset and liability records with dated, append-only
  valuation or balance history
- Local, user-initiated import of saved Rogaland mortgage details and repayment-plan HTML as bank evidence
- Mortgage payment reconciliation that keeps booked transactions authoritative
  and source evidence explainable
- Currency-aware financial amounts and clean-slate storage under F1.3
- Backup and export workflows

### Out Of Scope

- Automatic bank syncing
- Shared multi-user collaboration
- Cloud-hosted intelligence over transaction content
- Raw scanned receipt OCR as a first-milestone requirement
- Business bookkeeping and accounting compliance workflows
- Automatic bank synchronization, live market-data refresh, investment advice,
  legal ownership determinations, or tax advice
- Treating a forecast, bank repayment plan, or valuation snapshot as a booked
  transaction or actual balance
- Assuming that a roadmap capability is release-committed because the suite
  architecture can accommodate it

## Core User Flows

1. Select a local text, CSV, or PDF statement and preview detected transactions.
2. Correct or dismiss unresolved import rows, then confirm duplicate handling and account mapping.
3. Review low-confidence categories and correct transactions.
4. Browse the ledger with search and filters.
5. View monthly totals, category trends, and budget target performance.
6. Review a simple forecast based on recurring income and expense patterns.
7. Select saved mortgage details or repayment-plan HTML in the existing loan workflow, inspect the source-linked preview, and explicitly accept valid evidence.
8. Export data or create a backup snapshot.

## Functional Requirements

### Import

- The application must import transactions from standalone text files, CSV files, binary digital PDFs, and manual transaction entry.
- The application must route each input through an extensible source-aware adapter boundary without hard-coding one bank in the coordinator.
- The application must retain unresolved import rows for manual correction or audited dismissal.
- The application must preserve import provenance, including source type and import job history.
- The application must detect likely duplicates before finalizing import.
- The application must show import errors and partial failures clearly.

### Mortgage Evidence Import

- The user can import saved Rogaland mortgage details-only, schedule-only, or verified paired HTML into an existing or explicitly incomplete loan.
- Saved HTML is read as inert local data. Scripts, links, stylesheets, frames, and remote resources are never executed or loaded.
- Document roles and loan identity are validated before pairing. Uncertain identity requires explicit attachment confirmation; contradictory identity cannot be repaired by confirmation.
- Imported schedules remain projected bank evidence, never transactions or actual debt checkpoints. Unknown actual balances, source dates, and loan terms remain unknown.
- Existing manual corrections and user-owned loan associations are preserved. Conflicts show both values and provenance and do not overwrite disputed fields.
- Import preview distinguishes source-as-of dates from import time and shows coverage, limitations, and source-linked checkpoints before revision-checked acceptance.
- Story #654 extends this workflow to a text-based Rogaland loan-details PDF and one-at-a-time selection of two files. After review, the user may explicitly save supported, unambiguous original-principal and nominal-rate values to empty fields on an incomplete loan, with source provenance. Existing values remain unchanged; missing terms remain unknown.

### Truth And Lifecycle Boundaries

- A transaction is booked or manually entered financial activity associated
  with the ledger and its import or correction provenance.
- Bank repayment-plan rows are projected evidence with a bank-plan version and
  source date; they never create ledger transactions or actual debt balances.
- A mortgage payment decision associates evidence with reviewed transaction
  activity without rewriting either source.
- A valuation snapshot is a user-entered amount and effective date for an asset;
  it is not a live quote, transaction, or legal ownership record.
- A budget target is a user-set planning input compared with actuals.
  A calculated forecast is derived from records and assumptions. Neither
  represents booked activity or an actual balance.
- A backup snapshot preserves each record type and its relationships. A
  restored view must rehydrate runtime state from the same authoritative
  ledger, not continue using pre-restore values.

### Categorization

- The application must normalize merchant names before categorization.
- The application must categorize using deterministic rules before any future smarter local automation.
- The application must attach a confidence score or equivalent review signal to classification results.
- The application must allow user corrections and use those corrections to refine future rule behavior.
- F3.4 must persist category labels and identity locally, preserve existing
  category references during migration/rename, and require explicit confirmation
  before merging current references and summing colliding monthly targets.
- Category catalog and merge state must survive backup/restore without rewriting
  original financial values or historical correction/import evidence.

### Ledger And Review

- The application must provide a searchable, filterable ledger.
- The application must support reviewing uncategorized and low-confidence transactions.
- The application must allow manual edits to category, merchant alias, notes, and account mapping where appropriate.

### Native Currency Precision

- Financial entry, import, persistence, calculation, display, export, and recovery must agree on each supported currency's minor-unit scale. Unknown currency precision must not silently default to two decimals.
- The owner confirmed there is no production data and approved a clean-slate transition. Do not migrate old fixed-two-decimal records or snapshots; reject incompatible formats explicitly without silently reinterpreting, overwriting, or deleting existing files.
- New-format backups must preserve native amounts and recovery history. Previously discarded source precision cannot be reconstructed or fabricated.
- Mortgage calculation Story #402 remains in planning until the currency foundation and its actual runtime contracts are delivered.

### Budgeting And Forecasting

- The application must support monthly category targets.
- The application must show actual versus target values for a month.
- The application must provide a simple forward-looking forecast using stored transactions and recurring patterns.

### Privacy, Backup, And Export

- The application must work locally without cloud dependency for baseline workflows.
- The application must offer backup and restore behavior that preserves data integrity.
- The application must allow export in user-controlled formats such as CSV.

## Acceptance Criteria

- [ ] AC1: A user can import a standalone text file or binary digital PDF and preview detected transactions and unresolved rows.
- [ ] AC2: A user can import a CSV file and map required fields when headers do not match defaults.
- [ ] AC3: Duplicate detection prevents accidental duplicate transaction creation during repeated imports.
- [ ] AC4: Merchant normalization and categorization rules assign categories to common household transactions with reviewable confidence.
- [ ] AC5: A user can review low-confidence transactions and correct categories from the ledger or review queue.
- [ ] AC6: A user can search and filter the ledger by account, date, merchant, amount, and category.
- [ ] AC7: A user can set monthly category targets and see actual versus target values.
- [ ] AC8: A user can view a simple forecast for future cashflow based on current data.
- [ ] AC9: A user can export data and create a backup snapshot locally.
- [ ] AC10: Default workflows handling transaction content do not send data externally.
- [ ] AC11: A household user can edit one transaction's category inline, choose
  whether to remember it for future matches, and split or replace its
  allocations without changing its source amount or unrelated history.
- [ ] AC12: A user can preview and explicitly accept saved Rogaland mortgage HTML as structured local bank evidence without creating transactions, inventing actual balances, or overwriting manual loan corrections.
- [ ] AC13: A user can enter, import, review, calculate, export, back up, and restore supported native-currency amounts at their documented precision without silent rounding or accidental repeat-import duplicates. Incompatible old formats fail explicitly without destructive changes.

## Success Metrics

- A statement import and review flow can be completed without leaving the desktop app.
- Common Norwegian merchants can be categorized with stable deterministic behavior.
- Import, review, dashboard, forecast, export, and backup critical flows have automated coverage.
- The app remains responsive with at least 10,000 transactions across multiple accounts.

## Dependencies

- Architecture decision records for Electron, React, TypeScript, and SQLite and
  for suite domain/truth boundaries
- Domain glossary using the locked repository vocabulary
- Sample sanitized digital text PDFs and CSV fixtures
- CI and PR enforcement already added in `.github/`

## Test Strategy

| Acceptance criterion | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 Text/PDF import review | Extraction, adapter selection, and row classification | Import job and review persistence | Import text/PDF through desktop workflow |
| AC2 CSV mapping | Field mapping validation | CSV import orchestration | Import CSV through desktop workflow |
| AC3 duplicate detection | Duplicate fingerprint rules | Repeat import against stored ledger | Re-import scenario in desktop flow |
| AC4 categorization | Merchant normalization and rule engine | Categorization during import | Import plus review confirmation |
| AC5 correction workflow | Rule refinement logic | Correction persistence and queue updates | Review and correct low-confidence items |
| AC6 ledger search and filters | Query builders and selectors | Repository filter behavior | Search and filter ledger in UI |
| AC7 monthly targets | Budget target calculations | Target persistence and aggregation | Set and view monthly targets |
| AC8 forecasting | Recurring pattern and projection logic | Forecast pipeline with stored transactions | View forecast in dashboard |
| AC9 backup and export | Export serializer and backup manifest logic | Backup restore integrity | Export and restore user workflow |
| AC10 no-network behavior | Verification helpers and allowlist checks | App-process verification in packaged and dev modes | Confirm critical flows operate without outbound transaction traffic |
| AC12 mortgage evidence import (#539 AC-1–AC-4) | Semantic HTML roles, exact schedule validation, and source evidence | Atomic loan import, immutable versions, household snapshot backup/restore, and transaction-CSV compatibility | Existing/source-only loan import, review, and non-destructive recovery |
| Reviewed partial mortgage terms (#654 AC-1–AC-4) | PDF and HTML parsing, ambiguity, signed amounts, and non-overwrite (#655) | Partial-term persistence, stale requests, provenance, restart, backup and restore (#656) | One-at-a-time review, explicit selection, keyboard and saved/missing states (#657) |
| AC13 native currency precision (F1.3) | Exact parsing, formatting, currency scales, conversion and rounding | New-format persistence and backup, incompatible-format rejection, imports and duplicate identity | Synthetic entry, review, error and recovery journeys across supported scales |

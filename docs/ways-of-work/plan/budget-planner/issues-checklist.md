# Budget Planner Issues Checklist

## Pre-Creation Checklist

- [ ] PRD exists and is current
- [ ] Technical breakdown exists and is current
- [ ] Implementation plan exists and is current
- [ ] Project plan exists and is current
- [ ] Issue catalog exists and is current
- [ ] Acceptance criteria and test strategy are mapped
- [ ] ADR and glossary work is identified or completed
- [ ] Use GitHub Issue Forms in `.github/ISSUE_TEMPLATE/` for Epic, Feature, Story, Enabler, and Test issues
- [ ] Derive initial issue hierarchy from `docs/ways-of-work/plan/budget-planner/issue-catalog.json` instead of inventing parent links manually
- [ ] Keep created planning issues aligned with the issue catalog as issue numbers are assigned

## Epic Creation Checklist

- [ ] Create epic issue: Foundations and LLM delivery scaffolding
- [ ] Create epic issue: Transaction ingestion and normalization
- [ ] Create epic issue: Categorization and correction workflow
- [ ] Create epic issue: Dashboard, budgeting, and forecasting
- [ ] Create epic issue: Privacy, backup, export, and release quality
- [ ] Set priority and value tier in the epic issue form
- [ ] Apply priority and value labels if repository label automation or conventions require them
- [ ] Add each epic to the project board
- [ ] Link feature issues in `Features In This Epic`
- [ ] Link enabler issues in `Enablers In This Epic` when applicable
- [ ] Link test issues in `Test Issues In This Epic`

## Feature And Enabler Checklist

### Foundations and LLM delivery scaffolding

- [ ] Feature: Planning and governance artifacts
- [ ] Feature: ADR and glossary
- [ ] Feature F1.3 (#634): Native currency precision foundation; complete planning and layer-specific validation before assignment
- [ ] Deliver the currency prerequisite blocking mortgage schedule Story #402
- [ ] Enabler: CI, PR template, and ruleset maintenance
- [ ] Test: Governance validation and documentation checks

### Transaction ingestion and normalization

- [ ] Feature: Digital text PDF import
- [ ] Feature: CSV import and field mapping
- [ ] Feature: Manual entry and duplicate detection
- [ ] Feature: Cross-format import review and correction
- [ ] Enabler: Import job schema and parser adapter framework
- [ ] Enabler: Local document extraction and import review persistence
- [ ] Test: Sanitized fixture, extraction, and import review coverage

### Categorization and correction workflow

- [ ] S3.3.2 #598: inline transaction category editing, with Unit #599, Integration #600, Playwright #601
- [ ] F3.4 #585: category catalog and user-managed categories
- [ ] S3.4.1 #587: create/rename, with Unit #589, Integration #590, Playwright #591
- [ ] S3.4.2 #588: safe merge, with Unit #592, Integration #593, Playwright #594
- [ ] Complete F3.4 parent/child cross-links and verify duplicate #586 closure
- [ ] Run fresh planning validation and separate semantic readiness checks
- [ ] Deliver observed TDD red-green evidence for each category behavior
- [ ] Plan later Activity automation workstreams without placeholder Test issues
- [ ] Feature: Review queue and correction workflow
- [ ] Enabler: Categorization rule persistence and provenance
- [ ] Test: Merchant fixture and regression coverage

### Dashboard, budgeting, and forecasting

- [ ] Feature: Monthly dashboard
- [ ] Feature: Monthly category targets
- [ ] Feature: Simple forward forecast
- [ ] Enabler: Aggregation and forecast query layer
- [ ] Test: Dashboard and forecast end-to-end coverage

### Household net worth and mortgage evidence

- [ ] Preserve E9 #251 and F9.2 #264 ownership; keep reporting and forecast consumers with their existing owners
- [ ] Deliver S9.2.4 #539 as the first verified Rogaland mortgage evidence import slice
- [ ] Deliver the linked Unit #541, Integration #543, and Playwright #544 verification in their planned layers
- [ ] Deliver #654 and its linked Unit #655, Integration #656, and Playwright #657 coverage for mixed-format review and non-overwriting partial terms
- [x] Keep mortgage import bounded through deterministic parser limits and tests; timed benchmarks, runner-profile gates, and platform-specific performance claims are out of scope for #539.
- [ ] Preserve explicit source-only/incomplete loan state, unknown actual balances, manual corrections, and the separation between bank projections and transactions

### Privacy, backup, export, and release quality

- [ ] Feature: Backup and restore
- [ ] Feature: CSV export
- [ ] Feature: No-network verification
- [ ] Enabler: Performance harness and packaging validation
- [ ] Test: Backup/export, no-network, and performance coverage

## Story Creation Checklist

- [ ] Each story uses the household and transaction domain language
- [ ] Each story has explicit acceptance criteria with AC IDs (for example `AC-1`, `AC-2`)
- [ ] Each story links to required enablers and tests
- [ ] Each story has a clear user outcome and independent value
- [ ] Each story is small enough to validate in one focused PR when possible

## Test Issue Checklist

- [ ] Each test issue declares whether it is story/enabler, feature, or epic-wide/cross-cutting scope
- [ ] Cross-cutting test issues anchor to a parent epic and explain related planning items
- [ ] Parser fixture issue covers sanitized text files and extracted binary PDFs
- [ ] CSV fixture issue covers encoding, delimiter, and field mapping cases
- [ ] Import review test issue covers unresolved rows, correction, dismissal audit, and dashboard refresh
- [ ] Categorization fixture issue covers common Norwegian merchants
- [ ] End-to-end test issue covers import, review, correction, dashboard, forecast, export, and backup flows
- [ ] No-network verification issue covers development and packaged builds
- [ ] Performance issue covers at least 10,000 transactions and multiple accounts

## Pull Request Readiness Checklist

- [ ] PR body contains "Acceptance Criteria to Test Mapping" section describing how each linked AC is satisfied (free-form prose)
- [ ] AC mapping mentions all AC IDs from the linked planning issue
- [ ] PR body contains test evidence
- [ ] Bug-fix PRs contain regression test details
- [ ] Code changes include package manifest and required CI scripts once scaffolding begins
- [ ] Public repository handling rules are respected
- [ ] If `ac-exception` label is used, PR includes "AC Exception Justification" and a follow-up issue reference

## Follow-Up Tracking Checklist

- [ ] Missing tests are tracked with linked follow-up issues if work cannot be completed immediately
- [ ] Architecture or schema changes update planning docs in the same change
- [ ] Privacy-sensitive local samples remain outside version control in ignored directories

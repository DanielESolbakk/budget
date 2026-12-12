# ADR-003: Household Finance Suite And Truth Boundaries

## Status

Accepted

## Date

2026-12-09

## Context

The product began as a local Budget Planner, but its approved planning hierarchy
now includes household assets and liabilities, mortgage evidence, mortgage
reconciliation, and net-worth-oriented capabilities. The existing PRD, project
plan, code, and glossary describe those capabilities but do not consistently
state whether they are part of one coherent product or unrelated extensions.

The ambiguity creates two risks:

1. Product architecture may be allowed to grow into a broad financial suite
   without an explicit release boundary.
2. Booked transactions, lender projections, manually entered valuations, and
   derived forecasts may be combined without preserving their different
   authority, provenance, and lifecycle rules.

## Decision Drivers

- Keep the established Budget product identity.
- Make the capability map match the approved household-net-worth work.
- Preserve the local-first, one-household, no-cloud product model.
- Keep budgeting understandable as the primary entry point.
- Prevent architecture scope from being treated as release commitment.
- Preserve explicit source authority through persistence, recovery, export, and
  presentation.

## Decision

### Product Identity

**Budget** is a Windows-first, local-first household-finance suite for one
household user. Budgeting is its primary workflow and initial organizing
experience, not the limit of its domain.

This decision defines product and architecture scope. It does not rename the
repository or promise that every capability is available in one release.
Feature, Story/Enabler, Test, and readiness governance continue to determine
delivery.

### Capability Boundaries

The suite has these bounded domains:

| Domain | Owns |
| --- | --- |
| Household ledger | Households, accounts, booked/manual transactions, import provenance, categorization, corrections, and review |
| Budgeting and planning | Category targets, recurring commitments, assumptions, reporting periods, and calculated forecasts |
| Household registry | Manual asset, liability, property, loan, holding, valuation, and change records that support household net worth |
| Mortgage evidence | Inert source documents, parsed lender evidence, bank-plan versions, schedule periods, obligations, and payment decisions |
| Data safety | Backup, restore, transaction export, schema compatibility, and portable record recovery |

Feature modules may compose other domains through explicit contracts. They must
not claim ownership of another domain's authoritative records merely because
they render or calculate from them.

### Truth Boundaries

The following record classes are not interchangeable:

- A booked or manually entered transaction is ledger activity.
- A bank repayment plan or schedule is projected evidence.
- A mortgage payment decision associates evidence with reviewed transaction
  activity without rewriting either source.
- A manually entered valuation is a dated household record, not a live quote.
- A budget target is a user-set planning input, not a calculated result.
- A calculated forecast is derived from records and assumptions, not a booked
  transaction or an actual balance.
- A backup snapshot preserves records and provenance; restore rehydrates
  authoritative state rather than merging it with stale runtime values.

Calculations may consume multiple record classes only when their contracts state
the authority, source dates, currencies, missing-value behavior, and resulting
record type.

### Release Boundary

The suite charter describes domain compatibility. It does not establish:

- implementation readiness
- assignment readiness
- first-release inclusion
- a Test issue's completion
- approval for a roadmap proposal

Epic, Feature, Story/Enabler, and Test issues retain their independent
acceptance criteria and release governance. A suite capability must identify its
own source of truth, backup behavior, user workflow, and test triangle before
implementation.

## Consequences

### Positive

- Product documents can accurately describe existing and planned asset,
  liability, and mortgage capabilities.
- Budgeting remains the primary workflow without excluding the wider household
  context.
- Restore, forecasting, and net-worth work have explicit record-authority
  boundaries.
- Future features can use the suite taxonomy without creating new near-duplicate
  domain concepts.

### Negative

- Planning must distinguish product scope from release scope.
- Cross-domain features require more explicit contracts and provenance.
- The maintained birds-eye diagram must show capabilities as well as runtime
  layers.
- Naming or scope changes require synchronized PRD, project-plan, glossary, and
  architecture updates.

## Verification Implications

- Unit tests cover truth-class transformations, money/date handling, and
  deterministic calculations.
- Integration tests cover persistence, import-to-ledger atomicity, evidence
  association, backup/restore compatibility, and runtime invalidation.
- IPC and architecture checks verify renderer/process and domain dependency
  boundaries.
- Playwright covers only critical suite journeys, especially import/review and
  backup/restore.
- No capability adds network processing, cloud sync, telemetry, or analytics by
  default.

## Acceptance Criteria

- [ ] The PRD identifies Budget as a local-first household-finance suite and
  budgeting as the primary workflow.
- [ ] The project plan separates product scope from release readiness.
- [ ] The glossary defines suite and truth semantics using canonical terms.
- [ ] The maintained architecture document links these capability boundaries
  and explicitly states that its runtime view does not imply release
  availability.
- [ ] New cross-domain work declares authoritative records, provenance,
  missing-value behavior, backup implications, and applicable test layers.

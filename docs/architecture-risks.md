# Budget architecture risk register

This register follows the [capability map](capability-map.md). It records
what could fail across capability boundaries, which checks already cover it,
and what would justify further work. Impact is the consequence if a risk
materializes, not a claim that the product is currently broken.

| Risk and affected boundary | Current check and what it proves | Containment criterion and trigger |
| --- | --- | --- |
| **R1 — Restore consistency (high).** Data safety replaces the ledger while desktop workflows may still hold old household state, an open edit, or an import preview. | [IPC contracts](../tests/integration/electron-channel-registration.test.ts) exercise restored household/accounts/targets across channel groups, invalidated CSV/PDF previews, stale category edits, and serialized writes. [Recovery integration](../tests/integration/ledger-recovery-runtime-contract.test.ts) separately verifies replacement and SQLite reopen. Neither is a packaged desktop test. | After a successful restore, existing consumers read the restored household and supported stale operations cannot write to it; rejected restores leave prior data and runtime state intact. For each new cache, preview, or writer, identify its restore behavior and exercise that path before relying on the existing checks. |
| **R2 — Mixing actuals and evidence (high).** Ledger, mortgage, registry, and planning records describe different things even when amounts and dates match. | [Mortgage pending settlement](../tests/integration/mortgage-pending-settlement.test.ts) follows one obligation from pending to one booked movement. [Monthly reporting](../tests/unit/monthly-totals-mortgage-events.test.ts) shows a scheduled obligation and later booked transaction without changing booked totals. [Mortgage import](../tests/integration/mortgage-bank-import.test.ts) verifies immutable accepted evidence and preservation of saved loan data. These checks do not cover every future reporting consumer. | A pending observation, lender schedule, valuation, or forecast adds **zero** booked transactions on its own. One posted payment contributes once in its booking period; an unknown actual balance stays unknown. Apply those assertions wherever a new view or calculation combines these records. |
| **R3 — Partial writes (high).** Import confirmation, review/correction, undo, and mortgage attachment each change related records. | [Import persistence](../tests/integration/import-atomic-persistence.test.ts) injects a later PDF write failure and verifies rollback and clean retry. [Ledger atomicity](../tests/integration/ledger-atomic-boundaries.test.ts) exercises late correction, undo, and replacement failures. [Mortgage import](../tests/integration/mortgage-bank-import.test.ts) checks joint creation of a source-only loan and evidence; that assertion is not a fault-injection test at every attachment write. | A failure after the first write leaves **zero** partial rows or history changes after reopen. A valid retry completes once where retry is supported. Changes to transaction ownership or write ordering need a fault at the changed boundary, not just a successful-path check. |
| **R4 — IPC ownership drift (medium).** Desktop delivery can take on application policy or own state that belongs to another capability. | [IPC registration](../tests/integration/electron-channel-registration.test.ts) checks one registration per preload invocation, no registration side effects, and sender rejection before side effects. [ESLint boundary tests](../tests/unit/qa-eslint-scope.test.ts) cover prohibited renderer imports. Neither measures how much business policy a handler owns. | Keep one registered handler per preload invocation, zero registration side effects, trust checks before side effects, and zero forbidden renderer runtime imports. If a second channel implements the same decision, or a handler starts owning database lifetime or domain policy, review ownership before adding more behavior. |
| **R5 — Schema and snapshot compatibility (high).** Version changes can reinterpret money, lose history, or send users to an unusable recovery path. | [Snapshot compatibility](../tests/integration/backup-version-capabilities.test.ts) exercises current restore and rejects versions 1–26. [Currency storage](../tests/integration/currency-scale-foundation.test.ts) checks exact native amounts, preservation on failed restore, and incompatible databases left untouched. These checks do not validate user documentation or guarantee older binaries reject newer data. | For a format change, explicitly verify current round trips, supported readers, rejection before mutation for incompatible input, and the downgrade warning. Release guidance must match the writer and reader. **Observed drift:** the [README persistence guidance](../README.md#persistence-boundaries) still describes v25 and legacy restore; the [current snapshot contract](../src/domain/backup/snapshotContract.ts) writes v27. Correct the guidance before relying on it for release or recovery instructions; do not change format behavior to match stale prose. |
| **R6 — Cross-domain calculation coupling (medium).** Planning and reporting consume ledger, registry, mortgage, and shared rate inputs without owning those source records. | [Cashflow scenario composition](../tests/integration/cashflow-scenarios-composition.test.ts) verifies a read-only comparison, historical payments counted correctly, missing inputs reported as incomplete, and scenario rates not changing historical reports. That is cashflow evidence, not proof for a future net-worth forecast or a general dependency rule. | A derived query or scenario writes **zero** authoritative source records, does not count linked payments twice, and reports missing required balances or rates as incomplete rather than zero. New consumers must document the owning capability, as-of date, currency and missing-input policy, and verify the boundary they use. |

## Baseline and follow-through

The baseline was run locally against `7a8b28f9`, before the documentation
edits, on a worktree with an unrelated local edit to product notes:

```powershell
npm.cmd run test:integration -- ledger-recovery-runtime-contract ledger-atomic-boundaries import-atomic-persistence electron-channel-registration currency-scale-foundation backup-version-capabilities mortgage-pending-settlement mortgage-bank-import cashflow-scenarios-composition
npm.cmd run test:unit -- monthly-totals-mortgage-events qa-eslint-scope
```

The integration selection passed 204 tests and the unit selection passed
29 tests. This is a focused local baseline, not a CI, packaged-runtime, or
release result. The passing cases do not close the risks.

Start with R1–R3 when changing recovery or financial truth boundaries. Treat
R5's observed documentation mismatch as a separate correction; check R5 on
every storage-format change. Use R4 and R6 to review changed dependencies
instead of starting a broad refactor. When a trigger is hit, record the
affected workflow, failing assertion or evidence gap, and the smallest
containment change. Step 4 can then define the quality gates; this register
does not add new gates or commit release scope.

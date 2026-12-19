# Budget architecture risk register

This register asks whether the boundaries in the [capability map](capability-map.md)
hold across the current app, not whether selected tests pass.

## Resume handoff - 2026-12-12

Architecture-risk work is paused, not complete. This handoff is a dated
snapshot; inspect the current main branch, issue states, and working trees
before resuming. Budget was pre-production with no real users or old data
when this work was done. All examples used synthetic data. The detailed
sections below preserve earlier observations and proposed audits; do not
mistake their historical wording for current status. In particular, the
snapshot compatibility details below describe the audited v27 baseline, not
the current reader. See the [README](../README.md#persistence-boundaries) and
current code before making recovery decisions.

### Position and proposed investigation at the time

- **R1, restore consistency:** mixed-state containment and stale-action fixes
  landed through #663-#670. Selected IPC/SQLite audits passed; not every
  in-flight read or write was proven safe.
- **R2, actuals versus evidence:** refund/reimbursement offsets for #369 are
  implemented in a local WIP snapshot, not merged or planning-approved.
  Credits retain their booking date, are distinguished from earned income,
  and do not rewrite previous budget spending. Explicitly expected amounts
  are not cash. No automatic matching or cross-currency linking is implied.
- **R3, partial writes:** selected import replay, rollback, and mortgage
  acceptance paths were tested; a complete multi-write inventory is open.
- **R4, IPC ownership:** observed restore/export and stale-intent paths were
  addressed. New delayed actions still need an explicit ledger-target policy.
- **R5, recovery and compatibility:** production-mode recovery from a
  synthetic backup into an empty profile succeeded, including a cold reopen;
  this was not an installer or upgrade test. Installed recovery remains
  separate; recheck #259 and its prerequisites. The audited main baseline
  writes v27 snapshots and rejects older snapshots. The offsets WIP adds v28
  only when offsets exist and retains v27 support; do not conflate the two.
- **R6, calculation coupling:** selected missing-FX and forecast-horizon
  boundaries were fixed. Revisit when another consumer or shared calculation
  expands those contracts.

**Next step:** design and verify a fail-closed startup safeguard for the
protected mortgage identity key, including durable encryption state, safe
profile isolation, cross-process races and recovery guidance. Do not accept
new household data under a key whose persistence is unverified. Do not silently
replace an existing key: mortgage reference fingerprints depend on it.
Resolve this before treating startup recovery as ready for real data.

### Local work preserved, not delivered

The following Git branches were committed locally from `e7a39c00` on
2026-12-12. They were **not pushed, reviewed, merged, or declared ready**.
They may not exist in another clone unless deliberately published or otherwise
transferred. A local Git commit does not survive loss of the local repository.
Check the commit and branch before using them; never assume a session worktree
or an unpublished branch exists.

| Branch and commit | Purpose and remaining work |
| --- | --- |
| `fix/first-run-restore` `da6f001` | Restore a reviewed backup into an empty first-run ledger without creating a temporary household; existing households still get a safety copy. Review and deliver separately. |
| `fix/mortgage-exact-source-warning` `69d0aa6` | Warn when a new source exactly matches retained mortgage evidence. It does not merge loans or infer duplicates from amounts. Review and deliver separately. |
| `feat/transaction-offsets` `bd79eee` | Refund/reimbursement links, reporting, persistence, v28 snapshot support, and desktop UX. Recheck #369, its linked test plans and current blockers before delivery. Human first-time usability and screen-reader testing were not established. |
| `fix/protected-key-startup` `3abe529` | Prevent a competing startup from replacing an identity key. This is **not** the persistence safeguard. The WIP uses hard links, so unsupported filesystems fail startup; review portability before delivery. |
| `test/architecture-combined-probe` `549e474` | Disposable combination of the first three features plus cross-feature recovery checks. Evidence only; do not merge as a feature branch. |

The existing changes in the original architecture-risk checkout and any
unrelated worktrees are separate; do not discard or overwrite them. For the
branches above, inspect a snapshot with `git show --stat <commit>` or create
a worktree from the branch after confirming it exists. Reconcile overlapping
changes rather than stacking the combined probe as a delivery patch.

### Evidence and limits

- A first-run Windows production-mode audit created a synthetic household,
  imported and corrected one transaction, made an application backup, then
  imported another. Restoring only the backup into a separate empty profile
  and cold reopening retained the first transaction, correction, and import
  history; the later transaction and job were absent. This did not test an
  installer or every domain.
- The combined probe's focused integration, unit, and desktop runs covered
  the three features together. A v28 linked refund survived first-run restore
  with its reported totals, and restored mortgage evidence produced an
  exact-source warning under a different profile key. That source-hash
  warning does **not** prove identity-fingerprint continuity.
- On a Windows test machine, a fresh 220-character Electron profile failed to
  persist Chromium `Local State`; same-process encryption succeeded, but
  cold-restart decryption failed before the ledger opened. Paths of 70-210
  characters worked in that experiment. This is not a proven universal
  threshold or a diagnosed underlying file-write cause. Both sync and async
  `safeStorage` failed in the affected profile; an API swap alone is no fix.
- A short-profile test observed `Local State` about 11 seconds after encryption.
  A separate manually assembled portable Electron verifier could decrypt
  synthetic state in its own short profile and reject missing, corrupt, or
  mismatched state. It was not the actual Budget packaged app or installer.
  A copied state or ciphertext could verify while the original had changed:
  rechecking inputs detected that test case but leaves a post-check race and
  does not prove durable storage. Copying `Local State` is **not** recovery
  advice. Do not treat file existence or same-process decrypt as proof.
- A 270-character test launch unexpectedly fell back to an existing default
  Electron profile and wrote its `Preferences`. The existing key and
  `Local State` timestamps were unchanged, but the profile was shared.
  Do not repeat this: isolate profile selection before Chromium can write,
  use synthetic data, and stop if isolation cannot be guaranteed.
- The key-creation WIP prevents an overwrite in a deterministic interleaving
  test and preserves an invalid competing key. A simulated unreadable key
  left the key and SQLite ledger unchanged and reopened when the fake
  encryption service recovered. This is not proof of recovery from damaged
  Windows encryption state, nor a real two-process race test.

### Validation and resumption checklist

Fresh focused checks on 2026-12-12 passed: first-run IPC integration 61;
mortgage-warning IPC integration 57; offsets unit 13 and persistence/
snapshot integration 65; key WIP unit 4 and IPC integration 58; combined
recovery interaction checks 2. Earlier combined evidence included 128
integration, 13 offsets unit and 27 desktop tests. Earlier key WIP checks
included 13 mortgage desktop tests, 37 no-network tests, typecheck, and lint.
These are scoped results, not release sign-off. The current issue status
could not be rechecked because GitHub CLI authentication was unavailable.

1. Confirm the current code, issue/PR and branch states; restore or transfer
   the WIP commits only if available and desired. Recheck planning validity,
   blockers and test plans; do not infer delivery from a WIP commit.
2. Resolve verifier profile isolation, packaging, bounded startup and child
   failure handling, immutable input/TOCTOU handling, crash cleanup, OS and
   filesystem support, and the difference between persisted state and
   power-loss durability. Validate normal and failure cases without touching a
   shared profile. The exploratory helper and temporary profiles were not
   committed and are not prerequisites for understanding these findings.
3. Use regression-first tests for any implementation. Test the original
   cold-restart failure safely, existing unreadable keys and ledger
   preservation, concurrent starts, failed or stale verification, and
   successful first-run and existing-household recovery. Keep installer
   validation separate from production-mode desktop evidence.
4. Re-run the affected unit, integration, desktop, no-network and type checks;
   review the three features independently and together before any PR or
   release. Update this register as evidence and decisions change.

## Exposure and priority

Budget is pre-production and has no current users. There is no known user
impact to triage. Priority below is based on harm once real household data is
entrusted to the app, how hard an error would be to notice or reverse, and
whether a decision is cheaper before launch. Priority is not a probability
estimate or evidence of a defect.

The original order was **R1 first**, then **R3 and R5** for durable data
safety, then **R2** before trusting combined financial views. The
[resume handoff](#resume-handoff---2026-12-12) records progress and the
proposed next step at that time. Investigate **R4 and R6** when a change expands those
boundaries. Fix confirmed defects separately; do not create a test or refactor
for every row by default.

| Risk | Initial assessment | When to investigate |
| --- | --- | --- |
| R1 Restore consistency | High potential impact. An injected post-commit refresh failure left mixed state and let an old category edit write to the replacement ledger. No spontaneous refresh failure was observed. | Resolve the confirmed containment gap before real data use. |
| R2 Actuals vs. evidence | High potential impact. Selected paths separate booked activity from projections; not all consumers are traced. | Before relying on combined financial views. |
| R3 Partial writes | High potential impact. Some operations have explicit transaction owners and rollback evidence; completeness has not been mapped. | Before real data use. |
| R4 IPC ownership drift | Confirmed: an old export confirmation could write from the restored ledger. Some stale intents are guarded; other delayed actions still need an explicit target policy. | Prevent stale exports before real data use. Revisit when adding delayed actions or ledger switching. |
| R5 Schema and snapshot compatibility | High potential impact. A recovery documentation defect is confirmed; it does not establish corruption or data loss. | Correct guidance before launch; audit compatibility before accepting real data, and on format changes. |
| R6 Cross-domain calculation coupling | Medium current design priority. Existing cashflow evidence is scoped; the consequence grows as more derived views share inputs. | Before adding a cross-domain calculation or a second consumer of the same policy. |

## R1 - Restore consistency

**What we know.** The [restore handler](../electron/ipc/recoveryChannels.ts)
serializes replacement, then refreshes in-memory state, advances generations,
and invalidates import previews. [IPC tests](../tests/integration/electron-channel-registration.test.ts)
exercise particular readers, previews, stale edits, and serialized writers;
[SQLite tests](../tests/integration/ledger-recovery-runtime-contract.test.ts)
cover rollback and reopen. Neither establishes what happens if a failure
occurs after SQLite replacement but before runtime refresh finishes.

**First audit result.** On `7a8b28f`, a focused integration probe used real
SQLite and synthetic snapshots with the same household and transaction IDs.
Healthy restore refreshed the household name and rejected the old category
edit. Throwing after replacement committed but before runtime refresh made
restore reject while SQLite held the new name and IPC still reported the old
name. The old edit was then accepted and changed the restored transaction in
SQLite. With the injected fault removed, 12 selected restore checks passed.
This confirms missing containment at that boundary, not a naturally occurring
refresh failure or coverage of every stale-work path.

**Containment evidence on `5e7a562`.** Registered IPC and real SQLite show
that a transient post-commit refresh fault reloads the committed metadata
and rejects the old category edit. When the retry also fails, the app
blocks a write already queued behind restore as well as a fresh read and
restore request; SQLite keeps the replacement category unchanged. A
disposable desktop fault probe then exercised full quit and reopen twice:
the replacement household, account, and transaction agreed across IPC and
SQLite, and restoring the cataloged pre-restore safety copy recovered the
original household, accounts, and transactions. The injected desktop
fault is not part of the production patch. Requests already executing
outside the write queue are not generally covered. Two additional probes
held real reads across the persistent fault: a CSV statement preview
returned stale instead of a usable preview, and an exchange-rate import
was rejected when it reached the blocked write queue. The original stale
category edit was also rejected when submitted after the restore returned
its restart warning, not just when queued before it.

**Audit.** Trace from the restore handler through the persisted state, main
process, and renderer. Inventory readers, writers, caches, and in-flight
work that can survive restore. For each, name the source of state and the
protection: fresh read, refresh, generation check, or serialization. Trace
validation failure, replacement failure, and failure after replacement
separately. Use a focused fault or interleaving check if a path remains unclear.

**Decision.** For the inventoried paths, show that a completed restore presents
one ledger and that stale work cannot write to it. If replacement succeeds but
runtime refresh fails, show how the app returns to a coherent state or stops
serving operations until recovery. An unprotected path remains an open finding.
The initial containment follow-up targeted that invariant after a post-commit
failure and prevented replay of a pre-restore edit even when the IDs and
original category matched. Its evidence is scoped to the tested paths.

## R2 - Actuals vs. evidence

**What we know.** [Mortgage settlement](../tests/integration/mortgage-pending-settlement.test.ts)
checks a transition to one booked movement.
[Monthly totals](../tests/unit/monthly-totals-mortgage-events.test.ts) exercises
one schedule-and-booking case. This does not establish the admission rule
for every view labeled as actual.

**Cross-view probe on `7a8b28f`.** A January 29 mortgage obligation with only
a pending observation contributed NOK 0 to booked expenses and no ledger
CSV rows. Once a NOK 1,100 debit booked February 1, the dashboard showed
NOK 0 in January and NOK 1,100 in February, and the CSV contained exactly
one February debit. Linking the debit to the obligation did not change
either booked total or the CSV row. At all three stages, spendable cash
was incomplete with a null amount and a missing-balance reason, not a
zero estimate.

**Additional real-SQLite probes on `7a8b28f`.**

- **Payday cutoff and FX.** With a 25th-to-25th reporting period, a May 24
  debit appeared in the prior period; May 25 and May 26 were included in
  the May period, and June 25 began the next period. The dashboard and CSV
  agreed on the converted rows, including half-minor-unit rounding. The
  CSV retained the native amount and booking date even when conversion
  was unavailable. A missing dated rate produced a partial report and an
  explicitly incomplete CSV row, not a fabricated conversion. Backfilling
  the rate changed only that row's conversion, not the native ledger or
  the other export rows.
- **Cash balances and valuations.** With property and holding valuations
  and a loan balance present, missing checkpoints still meant unknown cash.
  Verified zero opening and closing checkpoints gave a complete zero
  estimate. None of those registry records or checkpoints created booked
  dashboard movement or CSV rows.

**Ownership.** The [dashboard](../src/shared/dashboard.ts) groups booked
transactions by the selected reporting period. The
[ledger CSV](../src/app/exportCsv.ts) exports the full booked ledger, not
the selected period; compare the rows in the same range, not the whole file
to one total. Both use the dated-rate conversion helper. Settlement evidence,
registry valuations, and balance checkpoints answer separate questions.
[Spendable cash](../src/app/spendableCashService.ts) starts from verified
cash and models upcoming commitments rather than treating those commitments
as booked transactions.

**Decision.** Identify what can enter each booked total, by which date and
identity it is counted, and whether the rule is shared or caller-specific.
Non-booked input alone contributes no booked movement; a linked booked payment
counts once; an unknown actual balance is not reported as zero. The probes
did not establish every report or booking path.

**Follow-up.** The ledger query now distinguishes complete `totals` from
partial `knownTotals`; a real SQLite check distinguishes partial zero from
an empty complete zero and verifies dated-rate backfill. The existing
split/combined group-review cases also verify the exported booking date,
amounts and row identities through evidence refreshes: two entries
totaling NOK 1,100 for a split and one NOK 1,100 entry for a combined
payment. This checks review-state behavior, not a future group-allocation
workflow. Other reporting contracts still need separate assessment.

Current income and expense aggregation splits recorded amounts by sign.
An equal-and-opposite booked transfer therefore nets to zero within the
same report, but still increases both gross totals; the transfer can
affect net if the legs book in different periods. Do not infer transfer
identity from matching amounts or category names. Planned refund linking
in [#369](https://github.com/DanielESolbakk/budget/issues/369) distinguishes
refunds from earned income without rewriting booked dates or past budgets.
The R2 contract change does not implement transfer classification or
refund linking.

## R3 - Partial writes

**What we know.** [Import persistence](../tests/integration/import-atomic-persistence.test.ts)
and [ledger atomicity](../tests/integration/ledger-atomic-boundaries.test.ts)
show rollback and reopen for selected failures. The
[mortgage repository](../src/app/backup/registryRepository.ts) puts source-only
loan creation, evidence, and the acceptance event inside one transaction.
The [existing injected mortgage evidence failure](../tests/integration/mortgage-bank-import.test.ts#L552)
exercises snapshot restore, not that acceptance path.

**Audit.** Inventory multi-write commands starting with import, correction,
undo, and mortgage acceptance. Map the durable writes, commit owner, and any
side effects outside SQLite. Check whether callers can bypass the transaction
or retry after a commit whose result was lost. Use late-write fault checks
only for distinct commit mechanisms or failure paths not already evidenced.

**Decision.** Each mapped command has one commit boundary for the records that
must agree, or a documented recovery path for effects that cannot participate
in it. Check unchanged durable state after rollback and no duplicate effects
on a supported retry. A shared transaction pattern is stronger evidence than
one passing test per command.

**First audit result.** CSV/PDF confirmation writes the import job, rows, and
history through one repository transaction. Category correction and import
undo have separate transaction owners and existing late-failure checks.
A disposable probe aborted the final mortgage acceptance event insert using
real SQLite. The source-only loan, evidence version, and event all rolled
back, including on an independent connection. Removing the fault and
retrying the same preview wrote one of each; replaying that preview did not
add more. Seven focused checks passed. This covers retry after rollback and
same-session mortgage replay, not loss of the response after commit across
restart. CSV/PDF build their reconciliation response after the write; audit
that boundary next rather than repeating rollback checks.

**Planned probe, completed below: import commits but confirmation is lost.** Use a synthetic
same-file import into an empty account with two distinguishable booked
rows: Kiwi at -12,500 minor NOK units and a payroll deposit at +50,000.
These fixture values, not the current import response, are the oracle.
Drop the result only after SQLite commits. Reopen the ledger before
retrying; use CSV and PDF inputs for the same scenario, each in its own ledger.

| Check | Expected outcome |
| --- | --- |
| Reopen after losing confirmation | The original import job is visible in history and owns exactly the two expected rows, one of each, with their original amounts and account. Neither row relies on reopening the preview or receiving a receipt. |
| Preview the same unchanged file for the same account and explicitly Skip both duplicates | The preview identifies both rows as duplicates. Confirmation reports zero additions and two skips. The original job and both booked rows remain unchanged; a separate retry history record is allowed. |
| Repeat from the post-reopen state and explicitly Keep one candidate, Skip the other | Exactly one new booked row is added for the kept candidate. The original rows are unchanged. This distinguishes a legitimate Keep from accidental replay of a lost response. |

**Open product decision.** Should Budget recover the original receipt
automatically, or is showing the committed job in history and making the
next preview safe sufficient? Record what the app does today, but do not
treat the choice of receipt behavior as a pass/fail criterion. An ordinary
successful import and a failure before commit are not substitutes for this probe.

**Uncertain-commit audit result.** At `7a8b28f`, the integration harness
restarted Electron main against real SQLite (not a packaged-app restart).
Six scenarios passed: committed rows and original history survived a lost
reply or injected reconciliation exception; an old confirmation was rejected
after restart; a fresh Skip added nothing and a fresh mixed Keep/Skip added
only the selected debit in the tested scenarios. Retry branches used
independent ledgers. Dropping a successful reply and throwing from
reconciliation were separate faults.

Three same-session replay checks failed after reconciliation threw. A
first-time PDF confirmation replay returned success and wrote an extra
import job but no additional transaction. When the original confirmation
explicitly kept a duplicate, replaying that exact confirmation added
another booked row in both CSV and PDF. Both handlers release the preview
claim on a workflow exception, even though reconciliation runs after the
write. Replaying a completed confirmation after merely losing its reply
did not exhibit this behavior. The remaining invariant is that a committed
confirmation cannot authorize another write; genuine new Keep decisions
must remain possible. The renderer's generic failure message was traced in
source, not verified in the desktop UI. No automatic receipt policy was assumed.

**Containment.** The import confirmation fix consumes the preview on return
from the atomic SQLite writer, before reconciliation. Three regression
scenarios reproduced the extra writes before the fix and verified exact
SQLite state after replay with the fix. Two SQLite-trigger scenarios show
that a rolled-back confirmation remains retryable. A new preview can still
authorize a fresh Keep. This does not reconstruct a lost receipt or protect
arbitrary cross-file reimports.

## R4 - IPC ownership drift

**What we know.** [IPC registration tests](../tests/integration/electron-channel-registration.test.ts)
check registration and sender trust; [lint rules](../eslint.config.mjs)
restrict renderer and shared imports. Neither determines where a financial
decision is made or who owns mutable state.

**Audit.** Map the [channel groups and context](../electron/ipc/context.ts) to
the services and state each uses. Separate trust, validation, native dialogs,
and runtime coordination from application decisions. Trace repeated decisions
across entry points and look for channel-owned copies of shared state,
connection ownership, or a dependency back into desktop wiring.

**Decision.** Report concrete ownership violations and the changes they make
harder or riskier. Keep correct IPC glue in place; move a decision or add a
dependency rule only when a real duplication, bypass, or forbidden dependency
justifies it.

**First boundary traced.** In the R3 fix, SQLite remains the sole owner of
commit, import workflows own reconciliation, and statement IPC owns the
preview claim. No new connection or copy of shared runtime state is needed.

**Confirmed export boundary gap at `7a8b28f`.** With real SQLite and
registered IPC in the integration harness, an export started for household A
wrote household B's data after a successful restore. Both the CSV and loan
history probes used the built-in test delay to pause an in-flight call before
its ledger read. A third probe needed no injected delay or failure: request a
loan history export to an existing file in A, restore B, then submit A's
overwrite confirmation. The existing file was replaced with B's mortgage
history. Normal exports on each side of the restore wrote only their respective
household's marker. All 44 pre-existing IPC checks passed; the three new probes
failed on the substituted output.

The overwrite token verifies the destination file, not the source ledger
generation. The Data Safety workspace keeps export and restore mounted
together and does not reset export confirmation on restore in source; the
audit did not replay the click sequence in the desktop UI. The narrow
containment to verify is binding overwrite confirmation to both the
destination and the database generation, and rechecking the generation
before a suspended export writes. A stale confirmation should leave the
destination unchanged and require a new export; a deliberately fresh export
should succeed. This overlaps R1's lifecycle risk but needs neither a failed
restore nor a new connection to reproduce. No general IPC refactor follows
from this evidence.

**Export containment.** The export guard binds the overwrite confirmation to
the database generation as well as the destination file. Before writing,
both export handlers reject requests suspended across replacement. The
overwrite regression also uses the same household ID on both sides of restore,
so comparing household IDs would not pass. The stale request leaves exact
file contents unchanged, and an explicitly renewed confirmation writes the
restored loan history. This does not resolve R1's post-commit refresh fault.

**Two other delayed writes, observed without changing policy.** The existing
account-creation test queues the create behind restore and expects the account
in the restored household. A separate probe blocked a real exchange-rate
file read, restored another household with no EUR rates, then resumed and
observed the file's exact rate and provenance in the restored ledger. Both
demonstrate current behavior, not approved intent. Before adding guards or
preserving retargeting as a contract, decide whether each action authorizes a
change to the ledger where it began or explicitly follows the active ledger
at completion. Prefer explicit retry for forms or selections made against an
earlier ledger; don't silently change these flows in the export fix.

**Desktop view audit at `7a8b28f`.** After a successful restore, Settings
still showed the original EUR rate (11.50) and the original NOK monthly report,
although IPC returned the restored rate (17.25). Explicitly reloading the
report used the restored rate and produced NOK 1,725 from EUR 100, but the
rate book still showed 11.50. This establishes stale renderer state, not a
wrong calculation or failed SQLite replacement.

Pre-restore drafts stayed populated under restored records with the same IDs
in Properties, Investments, and Loans. Submitting them through the desktop UI
appended one synthetic NOK 12,500 valuation or balance to each replacement
record in SQLite.

**Recurring follow-up on PR #664 head `cd63f0b`.** Two desktop probes ran
twice each with a same-ID snapshot containing a NOK 75 suggestion in place
of a NOK 5 suggestion:

- With normal IPC timing, the restored NOK 75 row appeared, but the unsaved
pre-restore edit stayed open. Saving it through the UI overwrote the
restored record with the old NOK 5 amount and the draft description.
- When a test hook held only the refreshed schedule reply, the old NOK 5
row stayed actionable. Clicking its Confirm commitment button activated
the restored NOK 75 record. SQLite confirmed the new record was still
suggested before the click and active afterward. This proves desktop
reachability under a delayed reply, not how often it occurs naturally.

The recurring section retains both its edit state and its previous schedule
across successful restore. The confirmation handler receives an ID, not the
schedule or ledger that the user reviewed. A separate fix should invalidate
both the old edit and the old action targets when the ledger changes, without
discarding drafts during ordinary refreshes. Neither probe changes #664.

The existing desktop dashboard and forecast restore check passed. A disposable
test hook captured an original Activity response, held it until the Activity
view showed the restored transaction, then released it; the original row did
not return. That does not verify late dashboard replies or all Activity
queries. The existing IPC category-edit guard also rejected the old edit.

**Queued writes and late replies on PR #665 head `c0c51b7`.** With real
SQLite and registered IPC, a recurring confirmation submitted while restore
owned the operation queue activated the same-ID replacement suggestion
at NOK 75. This needs no injected schedule or filesystem delay and is
separate from the renderer fix in #665. The account-create and rate-file
probes also wrote to the replacement ledger: the former added a SEK
account, the latter persisted the EUR 11.50 rate with local-file provenance.
None of these probes establishes that a user can trigger the exact race
using only the current desktop controls.

Two other probes passed. Restoring B and then restoring A from the safety
snapshot did not revive the original loan export approval: the destination
bytes stayed unchanged until fresh confirmation. A captured pre-restore
dashboard view released after the new view appeared did not replace restored
NOK 123.45 expenses with old NOK 85.00 expenses. This passed twice; removing
the renderer request-ID check in the disposable build made the old amount
reappear. It does not cover every dashboard query or every kind of undo.

**Next boundary to establish.** Distinguish ledger replacement from an
ordinary data refresh. After replacement, views should discard old results
and re-read the restored ledger, and drafts captured against the old ledger
must not be submitted without renewed user intent. Keep ordinary draft
preservation. For the three observed write paths, capture the database
generation on IPC entry, compare it when the operation acquires the write
queue, and require a fresh request after replacement. Serialization alone
does not identify the ledger that the caller authorized.

## R5 - Schema and snapshot compatibility

**What was known at `7a8b28f`.** The snapshot writer used format v27;
compatibility tests rejected versions 1-26. The current
[snapshot contract](../src/domain/backup/snapshotContract.ts),
[compatibility tests](../tests/integration/backup-version-capabilities.test.ts),
and [README](../README.md#persistence-boundaries) describe the newer reader.
[ADR-001](ways-of-work/plan/budget-planner/adr-001-stack-and-runtime-boundaries.md)
also distinguishes snapshot format from SQLite generation and warns that older
applications may not recognize the new database marker.

**Audit.** Build a small compatibility matrix with separate rows for opening
a database and restoring a snapshot. Include current, unsupported older and
newer, and malformed or interrupted inputs. For each, identify the reader
check, whether it can write before rejecting, and the user recovery path.
Verify supported paths with synthetic artifacts; mark an older binary's
behavior unknown unless verified with a disposable copy.

**Decision.** Every supported path preserves data and history; unsupported
input to the current app fails before mutation. Document the actual recovery
and downgrade limits without promising that an old binary rejects new data.
Correct the README separately without changing format behavior.

**Observed at `7a8b28f`.** The current generation-1 SQLite and v27 snapshot
round-trip preserved native amounts, import provenance, and undo history.
Unmarked, incomplete, interrupted, and simulated future-generation SQLite
files were rejected without changing their bytes. At restore IPC, snapshots
carrying v26 or v28 markers and truncated JSON were rejected with no change
to the existing ledger, live household, or recovery backup catalog. A failed
v27 replacement also preserved the previous ledger after reopening. The v26,
v28 and future-generation inputs were synthetic marker variants; no historical
binary or real downgrade was exercised. A new format, generation, or promised
migration reopens this matrix.

## R6 - Cross-domain calculation coupling

**What we know.** [Cashflow scenario tests](../tests/integration/cashflow-scenarios-composition.test.ts)
check read-only comparisons, linked-payment handling, missing inputs, and
scenario rates not changing historical reports. That is evidence for cashflow,
not all derived views or a future net-worth forecast.

**Forecast boundary failure on `7a8b28f`.** A missing January EUR rate
produced three numeric projections of NOK 400 from partial booked history.
The dashboard hid them with a separate warning, but the service and the
standalone IPC route could expose the numbers. The scenario also treated
incomplete months outside the forecast window as blockers.

**Containment.** The forecast producer, rather than its renderer, now owns
input completeness. It returns an incomplete state with missing-rate months
and no numeric entries when the latest three recorded calendar months include
incomplete NOK history. The dashboard, standalone IPC result and scenario
use that state. An older missing December rate still marks December actuals
incomplete but no longer blocks the three-month input window. A later dated
rate and the scenario's latest-rate option cannot fill a historical gap.
Backfilling the applicable rate produced NOK 366.67 per forecast month in
the fixture. A payday reporting preference changed the selected report,
not the forecast history; evaluating the scenario left booked rows and
CSV bytes unchanged.

**Synergy with R1/R2/R4.** A real SQLite restore through registered IPC
transitioned both forecast reads from no history to the same incomplete
result. Recording a dated local rate made both return the same forecast.
This tests the current ledger and the shared read contract, not delayed
renderer replies or recovery from a post-commit refresh fault. R2's
ledger totals and R6's forecast use the same principle but different
outputs: a labeled partial subtotal remains useful; missing inputs
should not produce a forecast number.
The R6 fix also combined locally with #667 and #668: 92 focused SQLite
integration tests passed on the unpublished combination. This is not a
merge or full combined desktop run.

**Audit.** Map each existing cross-domain calculation to its authoritative
inputs and owners. Record the as-of date, currency and rate source, missing
input behavior, and where payments are deduplicated. Trace whether any query
can mutate source records or feed its output back as an authoritative input.
Look for two consumers making incompatible choices for the same rule.

**Decision.** A scenario changes only its output, not the sources or historical
reports. Each derived value has a defensible date, currency, and missing-input
policy. Document intentional differences; investigate accidental divergence
before extracting a shared abstraction.

Mortgage-aware forecasts are not implemented. Existing recurring-payment
deduplication and mortgage booked-actuals tests do not establish that a
future mortgage cash-event feed composes correctly. The relevant handoff is
the obligation identity and inclusion manifest in the planned bank-fed
composition work, not a match based on equal amounts.

**Scenario date validity.** After the end of a history-derived forecast
window, the scenario used to ask recurring scheduling for a past end date
and throw before reporting that its baseline was stale. The scenario and
calculator now apply the same start-month rule before composing a plan.
Real SQLite checks preserved an April-starting forecast on April 30 and
returned `forecast-horizon-not-current` on May 1 and July 2, without
moving projected dates or changing ledger state.

## Recording and revisiting findings

For each audit, record the scope, protection mechanism, evidenced paths,
confirmed defects, and remaining unknowns. Existing tests are evidence only
for their assertions. Add a check when it resolves a real uncertainty or
reproduces a defect. A clean result is bounded to the mechanisms and paths
examined; it does not make the risk disappear.

No scheduled review. Update affected entries when work changes restore,
financial truth, storage compatibility, or the ownership boundaries above,
or when a new test or incident changes the evidence. The maintainer reviews
priorities and accepted gaps, not every test result.

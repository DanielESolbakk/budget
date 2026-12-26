---
name: delivering-issue
description: Use when explicitly asked to deliver or resume an approved issue end to end, including /deliver. Not for review-only, planning or diagnosis requests.
---

# Delivering an issue

Own the approved outcome through PR readiness. A confirmed in-scope gap is work to resolve, not a request for the owner to repeat the assignment. Never merge.

## Start or resume

Read the live issue, labels, validation comments, blockers and entry points. Apply repository stop rules before implementation, including commenting and stopping for open blockers or missing entry points. Check each linked assignment separately. Links alone do not authorize additional scope.

Reconcile local changes, remote branches, existing PRs, approvals and checks. Preserve uncommitted work. Never replay an uncertain write before reading saved state. After a merge start new work from updated main, not the merged branch.

Keep a session ledger: **AC ID | user outcome | owning issue/PR | tested revision | evidence or gap | next action**. If criteria are unavailable, record that gap, never invent IDs. Rebuild from Git and GitHub on resume. Separate each PR's contribution from the combined result. Mark evidence from replaced revisions stale.

## Execute

Prefer one coherent PR. For dependent increments follow the [stack safeguards](stack.md) before branching and after any base or head change.

For visible or interaction changes follow the [rendered walkthrough](frontend-evidence.md) before implementation and again before handoff. Nonvisual changes need no captures.

Map each criterion to planned unit, integration and critical Playwright coverage before coding. Respect Test issue ownership and documented exclusions. Follow test-driven-development, the repository testing instructions and systematic-debugging. Exercise changed user journeys with synthetic data; report what was not observed.

Work directly by default. Delegate only substantial independent work with bounded scope, allowed files, expected evidence and stop conditions. Avoid concurrent writers to shared state. Specialists return findings to the owner, who verifies claims and coordinates GitHub writes.

Apply repairing-pr-delivery to open PR defects, including its retry limits and final review. Recheck affected criteria after corrections. Never loosen assertions to make checks green. Stop on unresolved product decisions, permission gates or stalled repairs; continue independent authorized work where policy permits.

## Handoff

Use verification-before-completion. At every interruption or final handoff retain the ledger and include a compact checkpoint: **issue, PR/head, unresolved ACs or unknown coverage, next safe action**. Separate local, published, pending approval, ready and merged states. A merged layer is not a delivered issue.

Lead with what changed for the user, evidence they can inspect, remaining limitations and any decision needed. Add one sentence on what went well or caused rework. Keep detailed engineering evidence in the PR. Do not claim checks passed without current results.

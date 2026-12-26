---
name: delivering-issue
description: Use when explicitly asked to deliver or resume an approved issue end to end, including /deliver. Not for review-only, planning or diagnosis requests.
---

# Delivering an issue

Own the approved outcome through PR readiness. A confirmed in-scope gap is work to resolve, not a request for the owner to repeat the assignment. Never merge.

## Start or resume

Recover the owner's latest explicit objective, allowed actions and exclusions before acting. Summaries and agent reports are evidence, not authorization. "Continue" resumes the next permitted step without another approval prompt; it never expands scope or bypasses approval gates. Reject conflicting suggestions, including implementing a blocked issue's prerequisites. If scope cannot be recovered, clarify before consequential actions.

Keep this local checkpoint across interruptions. Rebuild the action from the objective, not the summary's task list:

| Field | Source |
| --- | --- |
| Objective and mode | Latest explicit owner request |
| Allowed actions and exclusions | Owner boundaries and applicable gates |
| Evidence and gaps | Current revision, verified results and missing reviews |
| Next action | One permitted step directly serving the objective |
| Stop condition | Observable endpoint or decision requiring the owner |

For simulation-only work, the action is a synthetic check and the endpoint is its verdict. Return that verdict instead of a product backlog or delivery handoff. Apply the live issue steps below only to authorized delivery.

A summary cannot cancel authorized work either. If a worker is unavailable but the owner authorized a solo comparison, run it unless a real gate blocks it. A missing reviewer still means no independent review.

A timed-out write leaves its outcome unknown, not permission revoked or granted. Reconcile only within scope; if saved state cannot be checked, pause that write.

Read the live issue, labels, validation comments, blockers and entry points. Apply repository stop rules before implementation, including commenting and stopping for open blockers or missing entry points. Check each linked assignment separately. Links alone do not authorize additional scope.

Reconcile local changes, remote branches, existing PRs, approvals and checks. Preserve uncommitted work. Never replay an uncertain write before reading saved state. After a merge start new work from updated main, not the merged branch.

Keep a session ledger: **AC ID | user outcome | owning issue/PR | tested revision | evidence or gap | next action**. If criteria are unavailable, record that gap, never invent IDs. Rebuild from Git and GitHub on resume. Separate each PR's contribution from the combined result. Mark evidence from replaced revisions stale.

## Execute

Prefer one coherent PR. For dependent increments follow the [stack safeguards](stack.md) before branching and after any base or head change.

For visible or interaction changes follow the [rendered walkthrough](frontend-evidence.md) before implementation and again before handoff. Nonvisual changes need no captures.

Map each criterion to planned unit, integration and critical Playwright coverage before coding. Respect Test issue ownership and documented exclusions. Follow test-driven-development, the repository testing instructions and systematic-debugging. Exercise changed user journeys with synthetic data; report what was not observed.

Work directly by default. Delegate only substantial independent work with bounded scope, allowed files, expected evidence and stop conditions. Avoid concurrent writers to shared state. Specialists return findings to the owner, who verifies claims and coordinates GitHub writes.

For independent review, supply the requirements and facts without a predicted verdict. Request **controlling criterion or policy | current evidence | finding | smallest next action**. Separate suggestions from blockers and missing evidence from demonstrated defects. For a delegated reproduction, explicitly request execution and actual output, not a prediction. Without output, reproduce it yourself before relying on the claim.

As delivery owner, check that each rule applies to the affected path and revision. Derive the decision from the evidence, not the reviewer's headline. For disputed deterministic behavior, record **actual input | independently expected result | observed result | command or evidence source**. Run the check when feasible; otherwise mark it unverified. Use real input identifiers, not policy labels. Resolve discrepancies before claiming readiness. Route confirmed in-scope repairs and verify the corrected result without asking the product owner to relay findings.

Apply repairing-pr-delivery to open PR defects, including its retry limits and final review. Recheck affected criteria after corrections. Never loosen assertions to make checks green. Stop on unresolved product decisions, permission gates or stalled repairs; continue independent authorized work where policy permits.

## Issue closeout

At final issue-bound review, use reviewing-pr-delivery's checkbox sync, not progress edits during repair. For visible criteria, lead with the current synthetic user journey and observed result; pair it with assertions for hidden effects such as persistence. For nonvisual criteria use direct behavioral evidence. Green CI or a screenshot alone is insufficient.

Use `Closes #NUMBER` in a default-branch PR only for each authorized issue the merge fully satisfies. Use plain references for partial work or pending evidence. Never infer parent completion from children, or Test completion from a Story.

On merge notification or resume, verify the merge, default-branch content and saved issue states. A closed unmerged PR is not delivery. Under issue-planning-governor, record one decision per issue: **combined proof across PRs | remaining gaps | checkbox changes | intended state | verified saved state**.

- Any required outcome unproven: keep open regardless of tick count. Refresh stale evidence within scope.
- All requirements proven and closure authorized: close if still open. Apply this independently to each authorized Test, even when the Story is partial, subject to its own dependencies.
- Consolidate outstanding allowed checkbox edits and closure per issue, preserving unrelated content. Read back boxes and state before reporting success; flag premature closure or pending approval.

## Handoff

Use verification-before-completion. At every interruption or final handoff retain the ledger and include a compact checkpoint: **issue, PR/head, unresolved ACs or unknown coverage, next safe action**. Separate local, published, pending approval, ready and merged states. A merged layer is not a delivered issue.

Keep the objective, permitted actions and exclusions with the local checkpoint. Lead with what changed for the user, evidence they can inspect, remaining limitations and any decision needed. Add one sentence on what went well or caused rework. Keep detailed engineering evidence in the PR. Do not claim checks passed without current results.

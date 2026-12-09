---
name: auditing-playwright-coverage
description: Use when explicitly asked to audit a named Playwright guarantee for cross-layer overlap, consolidate or remove end-to-end coverage, investigate retries, or shorten Windows PR CI.
---

# Auditing Playwright coverage

Audit a guarantee, not a file. A passing replacement and similar test names do not establish equivalent coverage.

## Scope and reuse

1. Start with one named guarantee or failure, one objective (coverage placement, reliability, or PR latency), and a bounded set of cases. If no target is named, ask for one or for approval of a bounded proposal; do not auto-select or start auditing. Ordinary test authoring and CI do not trigger an audit.
2. Check the relevant PR's **Test Evidence** for a prior decision. Reuse it if the behavior, tests, fixtures, and failure evidence are materially unchanged. A new checkout or unrelated HEAD change is not a reason to reopen. State what could not be verified if the prior record is unavailable.

**Required sub-skill:** Use `playwright-skill` for Playwright technique and execution.

## Compare and verify

| Objective | Evidence |
| --- | --- |
| Coverage placement | Trace the starting state, production path, exact assertion, and failure consequence. Compare only plausible replacements. Classify assertions as duplicate, deliberate overlap, or unique to the runtime. |
| Reliability | Start with the observed failure signature. Trace its cause and verify the replacement avoids the implicated operation. Clean repeats alone do not establish that a flake is gone. |
| PR latency | Split comparable Windows runs into setup, test time, and retries. Choose a scope large enough to matter. Report job wall-clock deltas against normal variation; summed case durations are not savings. |

For a move or consolidation, run the original and proposed checks unmodified by faults first. Then run both against the same credible faults, one at a time, in a disposable checkout with synthetic data. Count a detection only when the intended assertion fails; an earlier failure does not verify a later check. Remove faults and rerun the affected checks. Preserve unique runtime outcomes and get approval before removing or reducing standalone coverage. If replacement evidence is unavailable, keep coverage and state the gap.

**Example:** For CSV re-import, break Skip to compare count and UI assertions. Separately commit an extra row while reporting success to test durable readback. Change dashboard income only after re-import to reach the final dashboard assertion. A failure on the first import does not prove the last two checks.

## Record and stop

Put the guarantee, decision, surviving assertions, exact commands and fault results, timing limits, and reopening trigger in the PR's **Test Evidence**. For a read-only audit, report those fields without editing the PR unless authorized. Stop at the agreed scope. Local Copilot runs focused checks; GitHub Actions runs the configured suite. Fault trials are opt-in, not a new CI lane.

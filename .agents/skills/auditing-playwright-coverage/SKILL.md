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
| Reliability | Before editing, cite the observed failure and trace its stack or reproduction to the implicated operation. Trace the candidate's call path too: if it still reaches that operation or the path is unverified, leave reliability open. Clean repeats do not establish that a flake is gone. |
| PR latency | Split comparable Windows runs into setup, test time, and retries. Choose a scope large enough to matter. Report job wall-clock deltas against normal variation; summed case durations are not savings. |

For a move or consolidation, list each guarantee to carry over before editing. Compare clean baselines and the same credible faults on the original and candidate, one fault at a time in a disposable checkout with synthetic data. Count only failures at the intended assertion. Reuse verified results for unchanged paths and assertions; run only missing or invalidated checks. Remove faults and rerun affected checks. Preserve unique runtime outcomes and get approval before reducing coverage. If replacement evidence is missing, keep coverage and state the gap.

**Example:** For CSV re-import, break Skip to compare count and UI assertions. Separately commit an extra row while reporting success to test durable readback. Change dashboard income only after re-import to reach the final dashboard assertion. A failure on the first import does not prove the last two checks.

## Record and stop

Record separate verdicts for **coverage** and **reliability** in the PR's **Test Evidence**:

- **Coverage:** Each guarantee, its surviving assertion, and `fault-verified`, `baseline-only`, or `untested`.
- **Reliability:** Failure evidence, implicated operation, candidate call path, and `avoids the operation` or `open`. Avoiding one operation does not prove CI flake elimination.

Include exact commands, results, timing limits, and when to revisit. For a read-only audit, report without editing the PR. Stop at the agreed scope. GitHub Actions runs the configured suite; fault trials are opt-in.

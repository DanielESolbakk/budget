---
name: auditing-playwright-coverage
description: Use when explicitly asked to audit Playwright coverage, consolidate or remove end-to-end coverage, investigate retries, or shorten Windows PR CI.
---

# Auditing Playwright coverage

Audit a guarantee, not a file. A passing replacement and similar test names do not establish equivalent coverage.

## Scope and reuse

1. If no target is named, choose one. Use the product's core workflows, the Playwright spec list, and one recent Windows PR run if accessible. Compare up to three related groups for user impact, cumulative runtime (including repeated setup and retries), and complexity across layers or state transitions. Treat unavailable timings as unknown, not zero. Do not rank all tests or assume the slowest case is the best target.
2. Read `local/playwright-audit-history.jsonl` before selecting; also reuse relevant PR **Test Evidence**. Match records by guarantee and objective, even if a test was renamed. For a plausible repeat, compare recorded paths against the checked commit, including worktree changes. Skip unchanged decisions. Prioritize a core guarantee when its assertion or runtime path materially changed; name the change that reopens it. An unrelated commit is not a trigger. If history is unavailable, state that limit; if nothing looks worthwhile, stop.
3. State one guarantee or failure, one objective, the evidence for choosing it, and the exact boundary: up to three related Playwright cases and the closest lower-layer counterpart, if any. Start the bounded read-only audit without asking the user to select or scope it. Get approval before changing coverage or expanding the audit. Ordinary test authoring and CI do not trigger an audit.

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

After auditing, append one JSON object per line to `local/playwright-audit-history.jsonl`, even for a keep decision. Include `guarantee`, `objective`, `cases`, `commit`, `paths` (repo-relative test, fixture, and runtime dependencies), `outcome`, and `reopenWhen`. Use synthetic evidence only. If the record cannot be read or written, report it without overwriting existing history.

Include exact commands, results, timing limits, and when to revisit. For a read-only audit, update only local history, not tests or the PR. Stop at the agreed scope. GitHub Actions runs the configured suite; fault trials are opt-in.

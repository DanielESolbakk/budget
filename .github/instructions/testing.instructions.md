---
applyTo: "tests/**/*.ts"
description: "Use when creating or editing unit, integration, e2e, or nonetwork tests."
---

# Testing Rules

- Add or update tests alongside behavior changes when practical.
- Bug fixes require a regression test that reproduces the failure before the fix.
- Prefer deterministic fixtures over broad mocks for finance logic.
- Keep test naming aligned with acceptance criteria language where applicable.
- Do not remove or weaken tests to pass CI; isolate flaky behavior with a tracked follow-up issue.

## Test integrity

- Name the defect each test would catch. Assert an observable result derived from an approved requirement, hand-checked example or invariant, never from the implementation or its helpers. Executing a line or checking a mock call alone does not prove the outcome.
- Use the lowest layer that exercises the risk. Keep calculations real; use isolated SQLite and synthetic files when claiming persistence or import coverage. Substitute only a boundary outside the behavior under test (such as a clock, native dialog or injected I/O failure). Explain non-obvious substitutions and what remains unverified.
- Diagnose product, test, fixture, timing and environment failures before editing expectations. An intermittent failure can be a product bug. For a regression, record the command and observed assertion failure, fix the cause, then rerun the same assertion. Setup errors do not count as reproduction.
- Changing an expectation requires independent evidence that the old contract was wrong or changed. Explain the difference, preserve unrelated protection and re-establish regression evidence. Never accept current output, refresh snapshots or relax timing just to turn a failure green.
- During review, challenge removed assertions, new mocks and changed financial values against the original requirement. Investigate meaningful mutation survivors; coverage and mutation scores are signals, not proof. Promote exploratory cases only when they add durable protection.

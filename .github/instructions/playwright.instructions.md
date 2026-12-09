---
applyTo: "tests/playwright/**/*.ts"
description: "Use when creating or editing Playwright runtime tests."
---

# Playwright Rules

The detailed and authoritative contract is `.agents/skills/playwright-skill/SKILL.md`.

Before editing a Playwright test, load that skill and follow it. This file exists only to activate the path-specific instruction and route the agent to the single source of truth; do not add competing Playwright rules here.

For an explicit audit of Playwright coverage, reliability, or CI cost, load
`auditing-playwright-coverage` from
`.agents/skills/auditing-playwright-coverage/SKILL.md`. Routine test changes do
not trigger an audit. The Playwright technique contract remains `playwright-skill`.

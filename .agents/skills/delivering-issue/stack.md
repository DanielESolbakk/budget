# Dependent PRs

Pilot at most three independently reviewable layers within one approved,
unblocked issue. Use separate branches off main for independent changes.
Never use stacking to bypass blockers. If ownership, base protection or
verification is uncertain, deliver sequentially after human merges.

- Record the intended base and head SHAs, branch owner, criteria and checks
  for each layer. Target the previous branch through the normal PR process.
  Compare each diff to its immediate base and the integrated result to main.
  Do not attribute inherited work to an upper PR.
- Confirm applicable checks actually ran for this revision and base. Do not
  infer main's protections on a feature branch. For synthetic CSV changes
  check Verify Fixtures. If absent, run the command below locally for diagnosis,
  record missing CI and withhold readiness until the applicable run is verified.
  A green unrelated check or old run is insufficient.

  ```text
  npm run verify-fixtures -- --input-dir tests/fixtures/synthetic --report-dir reports/fixture-verification
  ```

- Repair the owning layer first. After changes or a human merge, re-read
  remote branches, PR states and bases before acting. Preserve local work;
  do not assume automatic retargeting. For a squash merge isolate only the
  remaining upper changes on current main. Never rewrite shared history or
  recreate a closed PR without reconciliation and authorization.
- Recheck affected diffs, tests, walkthroughs, approvals and CI even when
  only the base changed. Report each layer and the remaining owner decision
  in bottom-up order. Never merge or mark the whole issue delivered early.

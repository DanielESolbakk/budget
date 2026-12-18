# Local desktop journey exploration

## Product requirement

Help an agent explore the real Budget desktop application as a household user,
inspect rendered screens, and report visual and interaction problems. A green
test or source inspection is not evidence that an agent reviewed the user
experience. The tool is for development and does not add a runtime feature or
network connection to Budget.

The initial journey starts with an empty synthetic household, creates an account,
selects a synthetic CSV through the native Windows file dialog, reviews and
confirms the import, and opens the ledger. The user goal is fixed; the agent
chooses and evaluates each interaction rather than replaying a fixed script.

## Technical breakdown

- Provide a local MCP server with a versioned, narrow interface for launching
  and closing a run, inspecting a screen, acting on a current control, waiting
  for changes, and reporting state. No arbitrary shell, renderer evaluation, or
  desktop-wide input is exposed through that interface.
- Reuse Playwright Electron for the renderer and Windows UI Automation for
  native dialogs where their capabilities are verified. The server owns the
  session across calls and connects each action to the launched instance.
- Use a fresh run directory, an explicit `BUDGET_DB_PATH`, an isolated Electron
  user-data directory, production-like settings, and approved synthetic input
  copies. Test-dialog overrides must not be used for native-dialog evidence.
- Validate the current process, window, dialog ownership, element identity and
  freshness, and applicable file paths before actions. Stop on uncertainty,
  unexpected windows, disconnection, or an unknown action outcome. Do not retry
  an uncertain save without checking the visible result.
- Within an approved synthetic run, normal application actions, including
  import, editing, export, backup, restore, and deletion of run-owned data, do
  not need separate approvals. Actions outside the run, real-data access, and
  external sharing require explicit approval. Do not expose unrestricted
  access to other Windows applications or unrelated files.
- These checks are safeguards, not a hard sandbox. Shared-desktop focus and
  same-user process races remain possible; use an isolated Windows account
  or VM when a stronger boundary is needed. The tool must not elevate.
- Capture only approved synthetic screens and bounded observations. Keep
  artifacts local and out of version control; disable telemetry and automatic
  upload. Local MCP transport does not make an external model local. Before
  sending synthetic observations to an external model, obtain explicit approval
  for that destination. Do not send real financial data or screenshots
  containing it to external services.

## Implementation plan

1. Establish the Story and concrete unit and integration Test plans before
   implementation. Keep the product change and test-only work separate.
2. Implement and test run isolation and the bounded MCP interface, then the
   renderer and native-dialog adapters. Preserve the existing application and
   Playwright tests.
3. Perform the first journey on a visible Windows desktop with synthetic data.
   Record each observed screen and outcome, including a cancellation or
   validation state; distinguish native dialogs from simulated selection.
4. Add reusable agent guidance requiring visual journey inspection and honest
   findings. Reuse Impeccable when selected; do not modify its generated
   artifacts or treat automated checks as human usability evidence.
5. Prioritize further journeys from existing stories. Add a tool capability
   only when a real journey needs it; record confirmed product UX findings
   against the appropriate existing or new issue.

## Acceptance criteria

- AC-1: A new run launches the actual desktop app with a distinct synthetic
  database and profile, without seeding through a dialog selection hook.
- AC-2: An agent can observe, select an action, perform it and inspect a fresh
  result through separate MCP calls, including a verified owned native file
  dialog. Stale or ambiguous targets and unexpected dialogs stop the run.
- AC-3: The approved first journey reaches import preview, confirmation,
  receipt and ledger with synthetic data. Report cancellation or validation
  behavior separately and state any unverified requirement.
- AC-4: Normal actions remain available within the synthetic run; outside
  windows, unapproved files and unrelated databases are rejected. The report
  states the limits of these safeguards on a shared Windows desktop.
- AC-5: A review identifies specific visual and interaction strengths or
  findings from inspected screenshots and describes observed user impact.
  Evidence distinguishes observation from automated tests and human judgment.
- AC-6: Local-only defaults, artifact handling, privacy constraints, and setup
  are documented. No transaction content, screenshots or telemetry leave the
  machine by default.

## Test strategy

- Unit: validate run identity, action policy, stale targets and path decisions,
  including invalid or unapproved inputs.
- Integration: exercise the MCP session lifecycle, isolated profile and
  database, errors, cleanup, and policy rejections against synthetic fixtures.
  Verify that no inherited dialog override silently replaces native selection.
- Windows desktop acceptance: observe the real app and owned file chooser using
  synthetic data, including cancellation and an unexpected-dialog stop.
  Verify actual window ownership and behavior on the target Windows version;
  automation cannot prove a shared desktop is a security boundary.
- Playwright: #681 validates the native-dialog adapter against real Windows
  controls through the MCP server. Its fixed functional checks do not replace
  the independently explored journey or the agent's visual review.
- Existing Playwright, integration and no-network suites remain unchanged and
  continue to own product behavior. This tooling does not introduce a new
  product renderer feature; existing Playwright tests are not a substitute for
  native-dialog exploration. No screenshot or pixel-comparison assertions are
  added to the Playwright suite.
- Human comprehension, screen-reader use, visual judgment by a person, rare
  failures, and financial correctness require separate evidence.

## Project plan and issue checklist

- [x] Create feature #677 under the Foundations epic for this capability.
- [x] Create self-contained implementation Story #678 with a first-journey scope.
- [x] Create concrete unit Test #679, integration Test #680 and native-dialog
  Playwright Test #681 before implementation.
- [x] Link Test #681 to the Story and Feature.
- [x] Reconcile issue references and obtain fresh planning validation; do not
  assign blocked Test work or describe a planned test as passing.
- [ ] Deliver the smallest safe, reusable implementation and complete the
  synthetic Windows desktop acceptance journey.
- [ ] Review other existing stories based on user value and documented evidence.

## Existing journey evidence

- First-run setup (#303) and first import (#306) have functional coverage.
  The existing first-import test selects a file through a test dialog behavior;
  it does not establish that the agent operated the native chooser.
- Category editing (#598), monthly review (#68), and backup/restore (#155)
  provide further candidate journeys; their issue bodies alone do not establish
  complete visual review.
- Mortgage evidence (#545) has bounded desktop and Impeccable observations.
  Its native-dialog cancellation and single-file selection were user-operated;
  other recorded walkthroughs used a selection hook. Full sign-off remains open.
- Reporting comprehension (#521) requires separate human-participant evidence.
  The post-launch decorative polish decision in #320 remains separate; an
  agent critique is not post-launch user feedback.

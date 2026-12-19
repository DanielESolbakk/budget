# VM-isolated desktop journey exploration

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

## VM execution boundary

- Provision a dedicated interactive Windows VM manually. Run the project,
  Copilot agent and MCP server inside the guest; the server uses local stdio
  and does not expose a host-to-guest network or MCP bridge.
- Keep the guest free of real financial data. Disable host-shared folders,
  drives, clipboard, drag-and-drop and enhanced-session file transfer before
  acceptance runs. Install or update tools and copy the sanitized project
  checkout into the guest as explicit setup steps.
- Use Microsoft's [Windows 11 Enterprise Evaluation Center](https://www.microsoft.com/en-us/evalcenter/evaluate-windows-11-enterprise)
  media for the guest. The page describes a 90-day evaluation, requires
  registration and Microsoft-account sign-in, and states that an expired or
  unactivated system shuts down hourly. The owner reports that Microsoft
  Support confirmed fresh evaluation installations may be used after expiry;
  the public page does not specify repeat-install limits. Keep that Support
  confirmation outside the repository. After expiry, rebuild from official
  media rather than using rearm or a snapshot to extend the evaluation. Keep
  the project checkout, synthetic data and evidence inside the guest; do not
  use shared folders.
- Budget for a full guest rebuild: Windows updates, tool installation, project
  checkout, and interactive reauthentication. A new guest loses its Windows
  profile, AppData, registry, installed applications, local evidence and
  potentially device-bound authentication. Recreate the environment from
  project documentation and synthetic fixtures; do not copy host credentials
  or VM-specific tokens into the repository. A snapshot may be used for
  recovery within the same evaluation period, never to extend or restart it.
- Before installing each third-party tool or signing into a service in the
  guest, confirm its VM and repeated-activation terms. Do not assume an
  account, subscription or activation seat permits repeated fresh guests.
  Resolve reactivation with the provider or stop using that tool in the VM.
- Start each journey with a fresh run-owned database, Electron profile and
  synthetic input copy. Retain evidence only in the guest by default; transfer
  a report or screenshot to the host only after explicit user approval.
- Reset the VM to its clean snapshot after a run when the user requests it.
  VM lifecycle and snapshot automation are not part of this Story.
- A VM isolates host focus and shared files only when its integration settings
  are correctly configured. It does not prove resistance to hypervisor escape,
  and guest process/window checks remain required. If Windows refuses to focus
  the verified Budget window or its owned dialog, stop and report the blocker;
  never direct input to the host as a fallback.

## Technical breakdown

- Provide an in-guest local MCP server with a versioned, narrow interface for
  launching and closing a run, inspecting a screen, acting on a current
  control, waiting for changes, focusing the verified Budget window, and
  reporting state. Use local stdio; expose no arbitrary shell, renderer
  evaluation, host desktop control, or host-to-guest network bridge.
- Reuse Playwright Electron for the renderer and Windows UI Automation for
  native dialogs where their capabilities are verified. The server runs inside
  the VM, owns the session across calls, and connects each action to the
  launched instance.
- Use a fresh run directory, an explicit `BUDGET_DB_PATH`, an isolated Electron
  user-data directory, production-like settings, and approved synthetic input
  copies inside the guest. Test-dialog overrides must not be used for
  native-dialog evidence.
- Validate the current process, window, dialog ownership, element identity and
  freshness, and applicable file paths before actions. Stop on uncertainty,
  unexpected windows, disconnection, or an unknown action outcome. Do not retry
  an uncertain save without checking the visible result.
- Within an approved synthetic run, normal application actions, including
  import, editing, export, backup, restore, and deletion of run-owned data, do
  not need separate approvals. Actions outside the run, real-data access, and
  external sharing require explicit approval. Do not expose unrestricted
  access to other guest applications, host applications, or unrelated files.
- The VM is the host-desktop boundary; process, window and path checks are
  additional safeguards inside the guest, not a replacement for correct VM
  configuration. The tool must not elevate or fall back to host input.
- Capture only approved synthetic screens and bounded observations. Keep
  artifacts local to the guest and out of version control; disable telemetry
  and automatic upload. The agent may use an external model only after explicit
  approval of the destination and synthetic-only output. Do not send real
  financial data or screenshots containing it to external services.
- The VM adds setup, Windows licensing where applicable, disk and memory use,
  tool updates, and project-checkout maintenance. It avoids host focus changes
  and reduces shared-desktop interference, but does not make subjective UX
  judgments or automatically provision/recover the VM.
- Rebuilding the evaluation guest after its 90-day period is a manual
  maintenance step. The setup procedure relies on the owner's reported
  Microsoft Support guidance for repeated fresh evaluations; it does not claim
  that snapshots or activation behavior reset or extend an evaluation.
- Measure the first complete rebuild time before estimating ongoing
  maintenance. The public evaluation page specifies 90 days, not a 90-to-360
  day interval. Export only explicitly approved evidence before disposing of a
  guest; regenerate synthetic app state and do not preserve real financial data.

## Implementation plan

1. Establish the Story and concrete unit and integration Test plans before
   implementation. Keep the product change and test-only work separate.
2. Implement and test run isolation and the bounded in-guest MCP interface,
   then the renderer and native-dialog adapters. Preserve the existing
   application and Playwright tests.
3. Perform the first journey on the VM's visible interactive Windows desktop
   with synthetic data. Record each observed screen and outcome, including a
   cancellation or validation state; distinguish native dialogs from simulated
   selection and report any focus or ownership blocker.
4. Add reusable agent guidance requiring visual journey inspection and honest
   findings. Reuse Impeccable when selected; do not modify its generated
   artifacts or treat automated checks as human usability evidence.
5. Prioritize further journeys from existing stories. Add a tool capability
   only when a real journey needs it; record confirmed product UX findings
   against the appropriate existing or new issue.

## Acceptance criteria

- AC-1: A new run in the dedicated Windows VM launches the actual desktop app
  with a distinct synthetic database and profile, without seeding through a
  dialog selection hook.
- AC-2: An agent can observe, select an action, perform it and inspect a fresh
  result through separate in-guest MCP calls, including a verified owned native
  file dialog. Stale or ambiguous targets, unexpected dialogs and host-control
  attempts stop the run.
- AC-3: The approved first journey reaches import preview, confirmation,
  receipt and ledger with synthetic data. Report cancellation or validation
  behavior separately and state any unverified requirement.
- AC-4: Normal actions remain available within the synthetic run; foreign guest
  windows, unapproved files and unrelated databases are rejected. VM setup
  disables host shares and clipboard integration; the report distinguishes
  that environment boundary from the tool's own checks.
- AC-5: A review identifies specific visual and interaction strengths or
  findings from inspected screenshots and describes observed user impact.
  Evidence distinguishes observation from automated tests and human judgment.
- AC-6: Guest setup, local-only artifact handling and privacy constraints are
  documented. No transaction content, screenshots or telemetry leave the VM
  by default; transferring evidence requires explicit approval.

## Test strategy

- Unit: validate run identity, action policy, stale targets and path decisions,
  including invalid or unapproved inputs.
- Integration: exercise the MCP session lifecycle, isolated profile and
  database, errors, cleanup, and policy rejections against synthetic fixtures.
  Verify that no inherited dialog override silently replaces native selection.
- Windows VM acceptance: run the agent, MCP server and app in the same
  dedicated interactive guest; observe the real app and owned file chooser
  using synthetic data, including cancellation and an unexpected-dialog stop.
  Verify actual window ownership, no host-sharing configuration, and behavior
  on the target Windows version. Stop if the verified guest window cannot be
  focused; do not switch to host control.
- Playwright: #681 validates the native-dialog adapter against real Windows
  controls through the in-guest MCP server. Its fixed functional checks do not
  replace the independently explored journey or the agent's visual review.
- Existing Playwright, integration and no-network suites remain unchanged and
  continue to own product behavior. This tooling does not introduce a new
  product renderer feature; existing Playwright tests are not a substitute for
  native-dialog exploration. No screenshot or pixel-comparison assertions are
  added to the Playwright suite.
- Human comprehension, screen-reader use, visual judgment by a person, rare
  failures, hypervisor security and financial correctness require separate
  evidence.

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

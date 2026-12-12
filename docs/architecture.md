# Architecture overview

This is a maintained, simplified view of the runtime boundaries. The
[GitDiagram image](https://gitdiagram.com/danielesolbakk/budget/diagram.png)
in the README is generated independently and may not reflect these corrections.
The [application and renderer boundaries](../README.md#application-and-renderer-boundaries)
document the authoritative rules.

The product-level capability, ownership, and financial-truth boundaries are
defined by
[ADR-003](ways-of-work/plan/budget-planner/adr-003-household-finance-suite-boundaries.md).
This diagram is a runtime view; it does not imply that every represented or
planned capability belongs to one release.
For the product view, see the [capability map](capability-map.md), which
shows who owns financial records, who uses them, and what recovery preserves.

```mermaid
flowchart TD

subgraph renderer["Renderer workspaces"]
  desktop["Desktop renderer<br/>[App.tsx]"]
  import_ui["Import workspace<br/>[ImportWorkspace.tsx]"]
  preview["Synthetic browser preview API"]
end

subgraph bridge["Electron bridge"]
  main["Electron main process<br/>[main.ts]"]
  preload["Preload API bridge<br/>[preload.ts]"]
  channels["IPC channel groups<br/>[imports, review, registries, reports, recovery]"]
  context["Typed IPC dependency contracts<br/>[context.ts]"]
  coordinator["Ledger operation coordinator"]
end

subgraph import_review["Import and review"]
  import_workflows["CSV/PDF import workflows<br/>[importCsv.ts, importPdf.ts]"]
  preflight_contract["Import progress contract<br/>[importPreflight.ts]"]
  review_service["Review service<br/>[reviewService.ts]"]
  categorization["Transaction categorization"]
end

subgraph ledger["Local ledger"]
  sqlite[("SQLite ledger facade")]
  contracts["Ledger contracts"]
  query["Ledger queries<br/>[queryLedger.ts]"]
  backup["Backup and restore"]
  setup["Household setup"]
  account_lifecycle["Account lifecycle"]
end

subgraph planning["Dashboard and planning"]
  dashboard["Shared dashboard calculations<br/>[dashboard.ts]"]
  periods["Reporting periods"]
  dates["Calendar date validation"]
  preferences["Application preferences"]
  forecast["Forecast and recurring"]
  mortgage_cash["Mortgage cash events"]
end

subgraph mortgage["Mortgage and registries"]
  mortgage_channels["Mortgage import IPC"]
  mortgage_import["Mortgage bank import service"]
  mortgage_html["Rogaland mortgage HTML"]
  evidence["Mortgage evidence lifecycle"]
  reconcile["Mortgage reconciliation"]
  decisions["Mortgage payment decisions"]
  identity["Mortgage identity fingerprint"]
  registries["Loan, holding, and property registries"]
  loan_changes["Loan change events"]
end

user(("Household user"))

user -.->|"uses"| desktop
user -.->|"uses synthetic data"| preview
desktop -->|"renders"| import_ui
desktop -->|"uses"| preload
import_ui -->|"calls through"| preload
preload -->|"invokes"| channels
main -->|"registers with explicit dependencies"| channels
channels -.->|"typed by"| context
main -->|"creates and owns connection lifetime"| sqlite
main -->|"creates and shares"| coordinator
channels -->|"serializes writes with"| coordinator
channels -->|"invokes import workflows"| import_workflows
channels -->|"emits progress using"| preflight_contract
import_workflows -->|"persists via injected ledger operations"| sqlite
channels -->|"calls"| review_service
review_service -->|"categorizes with"| categorization
review_service -->|"reads and updates"| sqlite
query -->|"uses"| contracts
sqlite -->|"implements"| contracts
backup -.->|"snapshots and restores"| sqlite
setup -->|"seeds household and account"| sqlite
contracts -->|"uses"| account_lifecycle
dashboard -->|"resolves period using"| periods
dashboard -->|"validates dates using"| dates
periods -->|"uses"| dates
periods -->|"reads"| preferences
dashboard -->|"computes"| forecast
dashboard -->|"includes"| mortgage_cash
preview -.->|"reuses shared calculations"| dashboard
main -->|"registers"| mortgage_channels
mortgage_channels -->|"invokes"| mortgage_import
mortgage_channels -->|"calls reconciliation operations"| reconcile
mortgage_import -->|"parses"| mortgage_html
mortgage_import -->|"tracks"| evidence
mortgage_import -->|"uses"| decisions
mortgage_import -->|"persists via ledger"| sqlite
mortgage_import -->|"applies"| loan_changes
reconcile -.->|"uses"| decisions
reconcile -.->|"reads"| sqlite
registries -.->|"tracks"| loan_changes
evidence -.->|"identifies loans with"| identity

click desktop "https://github.com/danielesolbakk/budget/blob/main/src/renderer/App.tsx"
click import_ui "https://github.com/danielesolbakk/budget/blob/main/src/renderer/workspaces/ImportWorkspace.tsx"
click preview "https://github.com/danielesolbakk/budget/blob/main/src/renderer/browserPreviewApi.ts"
click main "https://github.com/danielesolbakk/budget/blob/main/electron/main.ts"
click preload "https://github.com/danielesolbakk/budget/blob/main/src/renderer/preload.ts"
click channels "https://github.com/danielesolbakk/budget/tree/main/electron/ipc"
click context "https://github.com/danielesolbakk/budget/blob/main/electron/ipc/context.ts"
click coordinator "https://github.com/danielesolbakk/budget/blob/main/src/app/ledgerOperationCoordinator.ts"
click import_workflows "https://github.com/danielesolbakk/budget/blob/main/src/app/import/importCsv.ts"
click preflight_contract "https://github.com/danielesolbakk/budget/blob/main/src/app/import/importPreflight.ts"
click review_service "https://github.com/danielesolbakk/budget/blob/main/src/app/reviewService.ts"
click categorization "https://github.com/danielesolbakk/budget/blob/main/src/domain/categorization/categorizeTransaction.ts"
click sqlite "https://github.com/danielesolbakk/budget/blob/main/src/app/backup/localLedgerSqlite.ts"
click contracts "https://github.com/danielesolbakk/budget/blob/main/src/app/backup/localLedgerContracts.ts"
click query "https://github.com/danielesolbakk/budget/blob/main/src/app/queryLedger.ts"
click backup "https://github.com/danielesolbakk/budget/blob/main/src/app/backup/restoreBackupSnapshot.ts"
click setup "https://github.com/danielesolbakk/budget/blob/main/src/app/onboarding/householdSetup.ts"
click account_lifecycle "https://github.com/danielesolbakk/budget/blob/main/src/shared/accountLifecycle.ts"
click dashboard "https://github.com/danielesolbakk/budget/blob/main/src/shared/dashboard.ts"
click periods "https://github.com/danielesolbakk/budget/blob/main/src/domain/date/reportingPeriods.ts"
click dates "https://github.com/danielesolbakk/budget/blob/main/src/domain/date/calendarDate.ts"
click preferences "https://github.com/danielesolbakk/budget/blob/main/src/shared/applicationPreferences.ts"
click forecast "https://github.com/danielesolbakk/budget/blob/main/src/domain/forecast/simpleForecast.ts"
click mortgage_cash "https://github.com/danielesolbakk/budget/blob/main/src/shared/mortgageCashEvents.ts"
click mortgage_channels "https://github.com/danielesolbakk/budget/blob/main/electron/ipc/mortgageImportChannels.ts"
click mortgage_import "https://github.com/danielesolbakk/budget/blob/main/src/app/mortgageBankImportService.ts"
click mortgage_html "https://github.com/danielesolbakk/budget/blob/main/src/domain/import/rogalandMortgageHtml.ts"
click evidence "https://github.com/danielesolbakk/budget/blob/main/src/domain/import/mortgageEvidenceLifecycle.ts"
click reconcile "https://github.com/danielesolbakk/budget/blob/main/src/app/mortgageReconciliationService.ts"
click decisions "https://github.com/danielesolbakk/budget/blob/main/src/domain/import/mortgagePaymentDecisions.ts"
click identity "https://github.com/danielesolbakk/budget/blob/main/src/domain/import/mortgageIdentityFingerprint.ts"
click registries "https://github.com/danielesolbakk/budget/blob/main/src/app/loanRegistry.ts"
click loan_changes "https://github.com/danielesolbakk/budget/blob/main/src/domain/loanChangeEvents.ts"
```

The renderer calls desktop capabilities through the preload API and IPC; it
does not call application services or SQLite directly. `context.ts` describes
the dependencies passed to IPC channel groups—it does not construct or own
those services. The main process constructs shared runtime services and owns
the ledger connection lifecycle. Browser preview behavior remains synthetic
and reuses shared calculations rather than invoking desktop operations.

# Budget capability map

Budget is a local-first household-finance suite. Budgeting is the primary
workflow; household net worth is an intentional domain, not a promise that
every net-worth feature ships together. This map records logical ownership
inside one desktop application, not services to deploy, tables to split, or
current release commitments. See [ADR-003](ways-of-work/plan/budget-planner/adr-003-household-finance-suite-boundaries.md)
for the charter and the [runtime view](architecture.md) for process boundaries.

```mermaid
flowchart TD
  user["Household user"]
  desktop["Desktop delivery infrastructure"]
  ledger["Household ledger"]
  intake["Import and review"]
  planning["Budgeting and forecasting"]
  registry["Asset and liability registry"]
  mortgage["Mortgage evidence and reconciliation"]
  recovery["Data safety and recovery"]

  user --> desktop
  desktop -->|"exposes workflows"| intake
  desktop -->|"exposes workflows"| planning
  desktop -->|"exposes workflows"| registry
  desktop -->|"exposes workflows"| recovery
  desktop -->|"exposes workflows"| ledger
  desktop -->|"exposes workflows"| mortgage
  intake -->|"checks and submits ledger entries"| ledger
  planning -->|"reads booked activity, pending observations, and coverage"| ledger
  planning -->|"reads scheduled obligations for reporting"| mortgage
  mortgage -->|"uses booked activity and coverage for matching"| ledger
  mortgage -->|"uses loan identity and history"| registry
```

Arrows point from a consumer to a capability it uses. The diagram shows the
main user-facing dependencies, not every call. Household identity, currency,
local persistence, and recovery span multiple capabilities; the table
describes those dependencies rather than drawing them all.

## Ownership and dependencies

“Owner” identifies the capability responsible for a record's meaning and the
existing implementation entry point, not a new team or issue assignment.
“Used by” lists incoming dependencies; “Uses” lists outgoing dependencies.

| Capability and owner | Authoritative records and semantics | Used by | Uses | Backup and recovery |
| --- | --- | --- | --- | --- |
| **Household ledger** — [account lifecycle](../src/app/accountLifecycleService.ts), [ledger query](../src/app/queryLedger.ts), and [category management](../src/app/categoryManagementService.ts) | Owns household and account identity, booked and manually entered activity, persisted pending observations, statement coverage, account balance checkpoints, and the current category catalog and merchant rules. Pending observations are not booked activity, and incomplete coverage does not prove a complete period. | Desktop, import and review, budgeting and forecasting, mortgage reconciliation, recovery | Local ledger persistence; it does not need a forecast, valuation, or mortgage plan to represent a transaction. | Preserve accounts, transactions, pending observations, categories, rules, coverage and checkpoints with their IDs and references. |
| **Import and review** — [statement import workflows](../src/app/import/) and [review service](../src/app/reviewService.ts) | Owns source interpretation, preview, duplicate and review decisions, import jobs, and import/correction/undo provenance. Accepted transaction rows become ledger activity. Imported pending observations are stored separately from transactions; candidates and unresolved rows are not booked entries. Corrections use ledger operations rather than a second transaction store. | Desktop, recovery | Ledger account/category/rule context, existing activity for duplicate and review decisions, and atomic ledger writes. | Preserve durable job and recovery history, including undo baselines. Preview receipts and in-flight requests are runtime state, not portable records. |
| **Budgeting and forecasting** — [dashboard composition](../src/app/dashboardApi.ts), [shared dashboard calculations](../src/shared/dashboard.ts), and [recurring commitment service](../src/app/recurringCommitmentService.ts) | Owns planning inputs such as user-set targets and recurring commitments. Recurring commitments can link to either a booked transaction or a pending observation; the latter does not count as a booked actual. Reports and calculated forecasts are outputs, not booked activity. Monthly expenditure reporting can show lender-scheduled obligations separately from booked totals; this does not imply mortgage-aware forecasting. | Desktop, recovery for durable inputs | Ledger transactions, pending observations and period coverage, reporting-period and currency inputs, and mortgage schedule/association results for the relevant reporting view. | Preserve durable targets, commitments, decisions and payment links, and the reporting-period rule. Recalculate derived views from restored inputs. |
| **Asset and liability registry** — [property](../src/app/propertyRegistry.ts), [holding](../src/app/holdingRegistry.ts), and [loan](../src/app/loanRegistry.ts) registries | Owns property, holding and loan records, household shares, actual loan balance checkpoints, and dated valuation/change histories. A user-entered valuation is neither a live quote nor a transaction. An incomplete loan can retain unknown terms or balances. | Desktop, mortgage evidence and reconciliation, recovery | Household identity, local persistence, and shared money/currency contracts. | Preserve original amounts and currencies, dates, shares and correction history, and both complete and source-only loan records. |
| **Mortgage evidence and reconciliation** — [bank import](../src/app/mortgageBankImportService.ts) and [payment reconciliation](../src/app/mortgageReconciliationService.ts) | Owns accepted bank-plan versions, evidence lifecycle, stable obligation identities, and payment decisions. A lender schedule is projected evidence, not an actual balance or payment. A link associates records without changing the booked transaction's amount or booking date. | Desktop, monthly expenditure reporting, recovery | Registry loan identity and history; ledger accounts, booked activity and coverage for matching. Accepted import can update loan-domain records through the local workflow without promoting a projected balance to an actual. | Preserve accepted evidence, version and lifecycle history, mappings, and payment decisions. Do not package raw source HTML or the installation's protected fingerprint key. |
| **Data safety and recovery** — [recovery channels](../electron/ipc/recoveryChannels.ts) and [snapshot contract](../src/domain/backup/snapshotContract.ts) | Owns portable snapshot format, validation and replacement workflow. A snapshot contains domain records; it is not a parallel source of live financial truth. Transaction CSV and loan-history JSON exports are not restorable full backups. | Desktop; all persisted domains rely on the recovery contract | Versioned records across the local ledger, shared write coordination, and runtime rehydration after replacement. | Validate the incoming snapshot, create a pre-restore backup, replace ledger data, refresh runtime metadata, and invalidate stale import previews. |
| **Desktop delivery infrastructure** — [Electron main](../electron/main.ts), [preload](../src/renderer/preload.ts), and [IPC groups](../electron/ipc/) | Owns the application process, local connection lifetime, trust checks, write coordination, and transient session state. The renderer owns interaction, not financial records. The browser preview uses synthetic state only. | Household user | Invokes application capabilities through typed IPC and shares runtime resources with registered channel groups; the renderer does not access SQLite directly. | Runtime generations, open connections, and requests do not travel in backups. Main rehydrates runtime state after restore. |

## Shared exchange-rate records

The local [exchange-rate repository](../src/app/backup/exchangeRateRepository.ts)
owns saved rate records. The [reporting channels](../electron/ipc/reportsChannels.ts)
validate and record user-entered or locally imported rates. Monthly and valuation
reports and recurring commitment views consume those rates without rewriting
original transaction or valuation amounts. Recovery preserves saved rates,
including their effective dates and provenance, in the household snapshot.

## Keeping the map current

See the [architecture risk register](architecture-risks.md) for current
checks, coverage limits, and containment criteria at these boundaries.

- Update it when a change adds a capability dependency, moves record authority,
  or changes which records survive backup and restore. Routine file movement
  needs link maintenance, not a new domain.
- Compare ownership changes with ADR-003, the [project plan](ways-of-work/plan/budget-planner/project-plan.md),
  and the affected service and snapshot contracts. Use planning issues for
  release commitments; an arrow here is not acceptance evidence.

# Budget

**Budget** is a Windows-first, local-first household-finance suite for one
household user managing multiple accounts on one machine. Budgeting is the
primary entry point; the product also has explicit domains for household
assets, liabilities, mortgage evidence, and recovery.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 18 or later
- npm (included with Node.js)

### Install dependencies

```bash
npm install
```

### Start the desktop application

```bash
npm start
```

This starts Electron in development mode and opens the desktop window. The ledger is stored locally under `data/local/`; transaction content is not sent to a server.

### Start the browser preview

```bash
npm run start:browser
```

Open `http://127.0.0.1:5173/` in the VS Code integrated browser. The command binds to loopback and fails clearly if port 5173 is already in use.

The preview supports the synthetic monthly dashboard, sample household/account context, expanded category-catalog reads, and category-target edits. Its category catalog uses the shared default seeding logic. Saved targets update Target vs Actual and monthly checks using the same shared calculations as the desktop app. Targets stay in memory for that preview instance and reset on page reload; they never change a desktop ledger. Statement coverage and recurring commitments start empty.

Import, manual transaction entry, category creation/rename, ledger/review operations, registries, exchange-rate management, backup, export, and file dialogs require the desktop app. Unsupported calls reject with "This action requires the desktop app." Import progress subscription returns safe cleanup but emits no events because preview imports cannot start.

**Preview maintenance:** Avoid building a second implementation of every desktop feature. Reuse shared validation and calculations for supported synthetic interactions, keep desktop-only actions explicit, and check the complete preview object against `BudgetApi` so API additions require a deliberate preview decision.

### Bring in transactions

Use **Import statement** in the application header from any workspace, or open **Activity** > **Import**, then use **New import**. Choose **Choose statement file** to select a local `.csv`, `.txt`, or digital `.pdf`; the app routes it to the matching import flow. Check the destination account and preview the dates, merchants, amounts, and any duplicate or excluded rows before confirming. Nothing is added from a statement until confirmation. The completion receipt names the source file and account and summarizes what was added or skipped. The original statement stays in its folder; the ledger stores imported rows and a history record, not a copy of the file.

On first launch, create your household and initial account; setup opens **Import** and moves keyboard focus to its heading. Setup errors identify the field to correct, and your entries are kept if saving fails. The workspace shows your household name and destination account/currency before you choose a statement. First-import guidance reduces competing navigation; **Explore other workspaces** restores the full navigation at any time. Each preview also lets you change the destination account without losing CSV profile mappings. After confirmation, use **Return to ledger** or **Review category decisions**; returning to **Import** keeps the completion receipt until you start another import. Returning users skip setup and open the normal monthly review.

While reviewing an unconfirmed statement, use **Hide preview** to fold the rows without losing duplicate choices or acknowledgements; **Show preview** restores them. **Cancel import** discards the unconfirmed statement and returns to file selection without saving transactions. During a long file check, **Cancel preview** stops that check.

CSV column mapping is collapsed when rows are recognized; expand **Match your CSV columns** to adjust it. CSV and digital-statement confirmation follows the preview evidence and duplicate decisions, rather than preceding the rows.

Use **Import row review** to correct unresolved source rows into transactions or dismiss them with a reason. Correction drafts are saved on this device and restored after an app restart; draft data is temporary and is not included in backup snapshots. A changed file must be previewed again before confirmation. If the app says the import was saved but could not prepare its result, check **Import history** before trying again; the old confirmation cannot save anything again. Use **Import history** to review completed jobs and undo an import. Undo removes only unchanged transactions from that import; transactions changed after import, or whose original values cannot be verified, are kept and listed with the reason. The completed undo result is brought into view and receives keyboard focus after history reloads. Categorization rules are not removed. Manual entry is a separate **Enter transaction manually** action, and uncategorized transactions appear in **Review what needs attention**.

The current text/PDF adapter reads Rogaland Sparebank statements, including binary digital PDFs. Scanned images and unknown bank layouts are not supported yet; more bank adapters can be added later. For a safe trial, use the synthetic fixtures in this repository:

- `tests/fixtures/synthetic/rogaland-2026-05-synthetic.csv`
- `tests/fixtures/synthetic/rogaland-2026-05-binary.pdf`
- `tests/fixtures/synthetic/rogaland-2026-05-statement.txt`

**Enter transaction manually** opens a dedicated transaction-entry view without statement controls. Enter signed NOK amounts (for example `-12,50` for an expense); field errors clear when the affected field changes. **Back to statement imports** keeps the current transaction input while you switch tasks. If saving cannot be confirmed, check the ledger before retrying; your input remains available and **Error details** explains the local failure.

In **Review**, monthly checks prioritize category decisions, over-target categories, and incomplete currency checks. Healthy category and budget checks share one compact confirmation; account-coverage warnings remain visible. **Activity** opens the ledger, where you can clear filters to see transactions across all months. Use **Manage category targets** below the spending comparison to open saved targets and **Add target**. The target form repeats the selected month and keeps the month selector locked while a draft is open. Months with no transactions show one activity notice without a redundant comparison; missing previous-period activity never becomes a zero-spending trend. **Plan ahead** contains the forecast and secondary cash-planning tools. The forecast uses the latest recorded history independently of the review month selector.

The totals panel always shows the exact dates being reviewed. **Change period** opens a native month input and previous/next buttons with destination dates. Choose any month, including one with no recorded activity or future dates. For a two-date rule, choose the starting month and then one of its two exact ranges. These controls update recorded totals, comparisons, categories, and period checks; calendar target comparisons also follow the selected month. **Current month** or **Current payday period** returns to today's period without changing the reporting basis. The current period is marked **In progress**; future dates are labeled **Future period**, not presented as a forecast. Authored report dates use English consistently with the interface; the native month input follows Chromium's platform locale.

The less common calendar/payday override is inside **Reporting basis**. When calendar reporting replaces a saved payday rule, a plain-language notice identifies that difference. **Use saved payday periods** restores the saved basis while retaining the selected starting month (two-date rules start with its earlier period). Review selection does not edit transactions or save a new preference: set the default under **Household > Settings > Reporting period**.

Empty periods retain zero recorded totals without implying no spending occurred. Spending changes are not inferred when either compared period has no records. Comparisons lead with one spending-change sentence; **Comparison details** expands the separate **Selected period** and **Previous period** spending amounts with exact dates. An in-progress period explicitly says this is not a like-for-like comparison outside that disclosure; it does not claim spending improved. Missing-rate, future-period, loading, and error guidance also remains visible. **Ended** means the dates have elapsed, not that statements are complete. The amounts still cover each whole displayed date range, including any future-dated recorded entries, rather than silently switching to elapsed-days calculations. One coverage note explains that recorded activity does not prove complete statement coverage. Targets remain calendar-month-based; planning tools retain their independent basis under **Plan ahead**, rather than competing with recorded totals.

**View transactions for this period** opens the ledger with the report's exact inclusive date filters and calendar/payday context, replacing previous ledger filters so unrelated filters cannot hide contributing transactions. If the report fails to refresh after a change, this action stays disabled until a successful retry. An already-open ledger can show current transactions, but does not claim they reconcile with the stale report; retry the visible report-refresh error to verify the relationship. The ledger continues to support editing, clearing, and saving those filters. If you select another report and return through **Activity**, the ledger retains its originating dates, identifies **Review period changed**, and does not claim to produce the newly selected report's totals. **Back to period review** restores the originating report's exact dates and reporting basis, including the second period of a two-date rule. A changed saved preference is not rewritten; the restored review identifies its different basis and offers a return to the saved basis under **Change period > Reporting basis**. All transactions remain accessible through **Activity**.

Review places recorded totals first, followed by **Needs attention** only when there are findings: missing dated rates, account-wide statement-coverage flags, category decisions, or exceeded targets. Each finding has a relevant recovery action. **Review categories** opens the category-review queue; coverage explicitly includes all recorded periods, not only the selected month. Clear checks use a compact neutral **Review status**, and no targets is not represented as being within budget. Category spending and target details follow; when no targets are configured, an explanation replaces the redundant target table. Target management and planning remain collapsed until requested.

**Filtered transaction totals** summarizes income, expenses, and net for all matching ledger transactions across all pages, not only the visible rows. Sorting and paging do not change these amounts. With the original report-date filters, the amounts reconcile to that report using the same transaction-date local FX selection and per-transaction rounding. Missing dated rates produce explicitly partial NOK totals and excluded-currency warnings; native net subtotals remain available separately. Original transaction amounts are never rewritten. Empty results show zero recorded amounts, not proof of no spending.

The ledger query distinguishes complete `totals` from partial `knownTotals` with missing currencies. A zero subtotal when none of the matching transactions could be converted is not a complete zero.

Ledger exact/minimum/maximum amount filters and **Large transactions** compare signed, per-transaction rounded NOK conversions using those same dated rates; the large-transaction threshold uses absolute NOK magnitude. Transactions without a usable dated rate cannot match an amount filter. A separate warning reports their count and currencies, even when no transactions match, so zero matching totals never silently imply that missing-rate transactions passed the check. Recording a local rate makes them eligible on the next query; saved views retain the NOK limits, not frozen conversion results.

Report drill-down uses **Recorded booking dates**, matching the report even when a timestamp's offset crosses a UTC day boundary. This date basis is visible in the filter chips and retained in saved views. Ordinary ledger date filters retain their existing UTC-day/inclusive-instant behavior. Clearing filters or removing the date-basis chip restores that ordinary behavior; **Restore report dates** reapplies the report's recorded-date basis.

Editing a ledger filter shows **Filters changed**, so a filtered subset is not mistaken for the original report. **Restore report dates** reapplies the original dates, clears all other filters and amount drafts, returns to page one, and focuses the merchant field. Sorting and paging alone do not mark filters changed. Totals are withheld while filters are invalid, updating, or failed; previous rows can remain visible with explicit updating/error guidance until current results arrive. A retry reloads rows and totals together.

Reversed From/To dates mark both fields invalid with an inline correction message. They do not query or display zero totals; the previous rows remain until corrected or cleared, and saving the invalid draft is disabled.

If refreshed matches no longer fill the current page, the ledger moves to the last available page and loads its transactions and totals together. An in-flight query invalidated by a filter draft still finishes its loading state without replacing the previous rows with obsolete results.

#### Human comprehension check

Use synthetic transactions with recorded activity in the selected and preceding periods. Ask a person unfamiliar with this feature to perform the following without coaching:

1. Find the previous reporting period's spending.
2. Explain the two comparison amounts, their dates, and whether an in-progress period is directly comparable with an ended one.
3. Open the contributing transactions and explain how their all-pages income, expenses, and net relate to the report.
4. Add a merchant filter and explain why the results no longer represent the original report.
5. Restore the report's transactions and return to the same period in Review.

Record independent completion, hesitation, requests for help, and incorrect financial interpretations for each task. Success means all tasks are completed without coaching and no critical misunderstanding: zero recorded amounts are not proof of no spending, ended dates do not prove complete statements, partial NOK totals exclude missing-rate currencies, and future recorded entries are not forecasts. Repeat with missing-rate/empty states when checking those interpretations. Human comprehension evidence is **pending** until an actual participant completes this protocol; automated UI tests cannot establish it.

Targets accept zero or positive NOK amounts with up to two decimals, using a comma or period. Invalid amounts are explained beside the input; changing another field does not hide the amount error. **Save target** and **Cancel** return keyboard focus to the Add/Edit button that opened the form. If saving cannot be confirmed, the draft stays available with recovery guidance and optional technical details.

While a target form is open, finish it with **Save target** or **Cancel** before changing the review month or opening another target. Those controls are temporarily disabled to prevent accidental draft replacement. After an uncertain save, **Refresh saved targets** reloads the saved list without changing your draft; check that list before retrying.

**Over/under target** uses plain-language amounts rather than signed deltas: **5,00 kr under target**, **5,00 kr over target**, or **At target**. Actual is the recorded category amount for the selected month; categories without a target still show **No target**, and comparisons with missing dated rates remain **Incomplete**.

Repeat imports of an unchanged source are skipped, and import jobs retain local provenance. When statements overlap or contain indistinguishable rows without a stable bank reference, the app cannot prove that rows from different files are the same purchase; check the ledger after importing overlapping exports. Back up locally before restoring another snapshot, since restore replaces the current ledger and learned categorization rules.

When a preview finds possible duplicates, choose **Skip all duplicate candidates** or **Import all duplicate candidates**, then change any individual row that needs a different decision. Confirm the import only after reviewing those choices; importing a candidate may add a transaction already in your ledger.

The reconciliation receipt separates added, deliberately skipped, pending, and unresolved rows. Skipped duplicates and pending rows can explain a difference between the source and newly added transactions without requiring another correction. The signed totals remain visible; unresolved rows and unexplained differences still need review.

### Review categories, statement coverage, and currency

The main navigation groups daily work into **Review**, **Activity** (Transactions, Pending, and Import), **Accounts** (statement coverage), and **Household** (Properties, Loans, Exchange rates, and Data safety).

The daylight workspace uses the same controls and financial states throughout setup, review, imports, and household records. Monthly totals and checks appear before the detailed targets, categories, and forecast. On narrow windows, navigation becomes a compact top row and content stacks vertically; wide tables retain their own horizontal scrolling. Keyboard users can use the first **Skip to workspace** link to bypass navigation.

An empty category-review queue uses a compact confirmation; expand it for an explanation of what appears there. Secondary row actions stay visually quieter than statement import. Workspace descriptions sit below their titles, financial comparisons align amounts, and empty household registries group their message with the existing creation action.

Transactions puts ledger search before the all-month category queue. **Review category decisions** moves keyboard focus to the first decision; the queue has a bounded scroll area so a long backlog cannot stretch the workspace indefinitely.

In **Activity** > **Transactions**, open **Manage categories** to create a household category or rename an existing one. Names are trimmed and repeated whitespace is collapsed; blank names and case/whitespace-equivalent duplicates are rejected with field-linked guidance while preserving your draft and returning focus to the name field. Renaming retains the category's identity and its linked transactions, allocations, merchant rules, and monthly targets. The dialog supports Escape and returns focus to its opener; Close stays visible while its body scrolls within narrow or zoomed windows.

**Manage categories** is also available beside category choices in manual entry, category review, and budget targets, and once below the rows in a transaction split. Opening it preserves the current draft; adding a category does not select it or save a transaction or target. Closing returns focus to the category choice (or the amount when editing a target with a locked category), or to the split's management button. A temporarily disabled origin regains focus after recovery unless you have already moved elsewhere. **Find a category** searches names without changing the catalog or submitting a draft. It ignores capitalization and repeated whitespace, retains the query after saves while the dialog stays open, and offers **Clear search** when no names match. Finish or cancel an active rename before changing the search. Name examples and uniqueness guidance appear before submission; expand **How categories work** for assignment, renaming, and local backup consequences.

The household catalog supplies category review, ledger filters and labels, manual entry, allocations, and category targets. Its 14 defaults retain the original six categories and add Dining, Health, Insurance, Subscriptions, Shopping, Fuel, Public transit, and Fees without moving existing transactions. Custom names survive restart and local backup/restore. Loading failures offer **Retry categories** rather than substituting a fixed list; saved-category feedback is separate from refresh errors. Category merging is not yet available.

Statement previews, duplicate comparisons, pending items, category review, and ledger rows identify missing currencies as unknown. Correcting a statement row without recorded currency requires you to enter it. The simple Rogaland PDF adapter records a currency only when the statement explicitly provides one. The import receipt marks totals as provisional when currency is missing; those totals currently group unknown amounts under a default currency. CSV exports leave unknown currency and NOK conversion fields empty. Monthly and filtered-ledger NOK totals exclude unknown-currency transactions and show that the result is incomplete; historical forecasts and spendable-cash estimates also report incomplete data. Recurring payments with unknown currency cannot be newly linked. Older links are retained but flagged for review if their currency is missing or different, and a relevant spendable-cash estimate is incomplete rather than counting the payment twice. Currency confirmation is currently available only for eligible booked debits in mortgage payment review, not for every transaction or pending payment. Foreign amounts with recorded currencies include an explicit currency code, so currencies such as SEK and DKK cannot be mistaken for NOK. In-page navigation keeps local actions available without trusting another renderer document or window.

Monthly category checks include both uncategorized transactions and low-confidence category decisions for the selected month. **Open all-month queue** opens and focuses the full category-review queue, regardless of ledger filters. In **Activity** > **Transactions**, use the category in any ledger row to open its inline editor. Choose one category and save without changing the source amount; for a non-empty matching merchant alias, **Remember for this merchant** is checked by default. The editor explains that remembering affects future matching transactions only, while unchecking it leaves remembered categories unchanged. **Split across categories** opens the validated allocation editor, starting a new split with the selected category; saving a split does not change remembered merchant categories. Switching modes preserves both drafts, and **Use one category** explicitly replaces a saved split only when saved. If the transaction, remembered category, or ledger changes while you edit, refresh the latest state to keep your draft, review it, and save again to apply it. If the refreshed transaction no longer matches your active filters, the draft moves to a temporary recovery area while the filters stay unchanged; save explicitly to apply it or cancel to discard it. If the transaction no longer exists, refreshing removes it and discards the draft. Saving a budget target refreshes the selected month's comparison and checks. If that refresh fails, the saved target remains available and an explicit review error offers a retry.

Split one booked transaction across categories from its inline category editor. Allocation amounts keep the source transaction's sign and currency and must sum exactly to its amount. Category totals use the allocations; household cashflow and CSV export retain the source transaction once.

The inline **Split transaction** editor shows the merchant, booking date and source amount once. Its draft status distinguishes unfinished rows, a remaining/excess amount, and **Ready to save**; a balanced total alone is not enough when amounts are zero or have the wrong sign. Leaving an amount or category field announces validity along with the balance. **Split details** exposes totals and the original description in normal document flow; only the short status stays in view on compact or zoomed windows, so expanded details cannot cover focused inputs. **Split details** and **Row actions** have 44px minimum hit areas. Use **Row actions** for reordering or removing a row; finish all rows before reordering. Field errors appear beside their input and focus the first invalid field after submission. **Save split** applies a complete validated replacement, and **Cancel** discards the draft. To remove a saved split, use **Use one category**, choose a category, and save the explained whole-transaction replacement. Accessible action names retain these visible phrases with transaction context. Category management never submits the split.

In **Review**, check the account-coverage summary before relying on monthly totals. This summary covers all recorded periods, not only the selected month; it is not proof that the month is complete. Open **Accounts** to record statement periods and dated opening/closing balances. A period remains **Unknown** until you confirm it. Empty periods, overlapping periods, late imports, stale or missing checkpoints, and reconciliation differences are shown as distinct states. Checkpoints and coverage history are stored locally and included in backups.

In **Household** > **Exchange rates**, record a foreign-currency rate as NOK per one unit of currency or import a local CSV with `currencyCode,rateNokPerUnit,effectiveDate,kind` columns. Reports keep native-currency subtotals and show the dated NOK conversion and rate provenance. Missing rates leave the NOK subtotal incomplete; they are never treated as zero or a 1:1 rate. Monthly reference rates are used only after explicit selection. Latest-rate restatement is an isolated scenario and does not change historical actual reports. The app does not fetch rates or send transaction data to a service.

Monthly review uses those same dated conversions for totals, category amounts, and target actuals. When a rate is missing, it prominently labels the known NOK subtotal **Incomplete**, keeps native net subtotals separate, and withholds definitive target deltas. Recording or importing local rates refreshes the monthly review and historical NOK series without changing native ledger amounts. Split conversions reconcile rounding to their source amount.

Use **Filter overview** to narrow the displayed reporting period's totals, category breakdown, native subtotals, and previous-period comparison by account and recorded currency. Unknown-currency transactions remain separately visible when a currency is selected and are excluded from currency and NOK totals. Household target comparisons are hidden while filters are active; planning tools remain household-wide. The filters do not change ledger filters or stored records, persist across review months, and reset after backup restore.

The forecast is a monthly **net** outlook, not an account balance. It states its latest recorded history month and does not follow the review month selector. Bank repayment plans are not included, so upcoming mortgage payments may differ from this historical outlook. Without recorded history, it shows **Not enough history for an outlook** and explains how to build history instead of presenting zero-value predictions. The forecast and cashflow scenario baseline use up to the three latest calendar months with booked history. A missing dated rate in that input window prevents projections; missing rates in older periods still affect those actuals but do not by themselves block the outlook. The scenario's optional latest-rate setting does not substitute rates for historical bookings.

A cashflow scenario also needs a forecast that starts in the current month or later. When recorded history is too old for that, the scenario reports an incomplete baseline rather than shifting the dates or calculating against an expired schedule.

In **Household** > **Properties**, create a local property label and add dated valuations in the currency you record. Valuation history preserves recorded timestamps and corrections.

In **Household** > **Loans**, add loan or mortgage terms and optionally link an existing property. Append dated actual balance snapshots as statements arrive; recorded timestamps and original currency are preserved in local storage and backups. These actual balances remain separate from forecast projections. The registry does not fetch or substitute exchange rates.

For a new Rogaland mortgage, choose **Import loan from file** in **Household** > **Loans**, then select one or both saved loan-details and repayment-plan HTML files. No loan name, currency, or financial figures are required to choose the files. After reading, enter a recognizable loan name and check the currency extracted from the source; if currency is missing, supply it explicitly. Nothing is saved until you review and accept the evidence. Missing terms and actual balances remain unknown. PDF and CSV loan files are not supported by this workflow. To attach evidence to an existing loan, use **Import mortgage evidence** on that loan instead.

The new-loan review identifies which pages were found and brings the planned payment, original amount, nominal rate and bank-supplied payoff information together. **Choose different files** lets you replace the selection; to include both pages, select both files together. Confirm the named loan, then review and explicitly allow a partial import when required before choosing **Import loan**. Source checkpoints, exact included/excluded periods and provenance remain available under **View source details and checks**. Annual summaries and monthly instalments are checked separately, never counted as duplicate payments. Missing opening balances still exclude unverifiable periods. Saved rate cards support explicit decimal-point or decimal-comma percentages; ambiguous rates remain unknown. Month-only payoff information is retained as supplied, not converted into an invented exact date.

### Review and refresh a mortgage

For an existing loan, choose **Import mortgage evidence** and select saved Rogaland loan-details and/or repayment-plan HTML files. PDF and CSV loan files are not supported. The app reads the figures; you do not retype them.

1. **Check the summary.** Confirm the loan identity, source date, currency, and schedule coverage. Nothing is saved until you accept the review.
2. **Review what changed.** Choose **See what changed** to see key before-and-after values. Open the changed-details and changed-period sections for the full comparison. Bank projections remain separate from booked transactions and actual balances.
3. **Choose how the file relates to the loan.** Select **This updates the existing plan for this loan** for an updated plan, or **Start a new plan history for this loan** for a separate plan history. If this is a replacement or second mortgage, cancel the review, add the other loan, then reopen the import and choose the files again. If dates or comparable overlap are unavailable, start a new history instead of connecting it to the existing plan.
4. **Map an unfamiliar schedule.** Use the sample rows and field explanations, name the layout, then assign the required period, principal, interest, payment, and closing-balance columns. Each selected column also shows its sample values beside the field. The fee column is optional. Saved mappings help with the same layout again; each file is still revalidated, and amounts are never retyped.
5. **Record real-world changes separately.** Enter the effective date for rate changes, extra repayments, refinancing, or early payoff. The rate-change field uses the nominal annual rate; the effective rate is recorded separately. Corrections append to history rather than replacing earlier records.
6. **Review before undo.** Undo changes which bank-evidence version is selected; it does not change loan terms, actual balances, booked payments, account checkpoints, or recorded loan changes. Linked payments may need review after undo; expand **Detailed undo impact** for the affected payments and periods. After undo, affected links that still need review remain visible after restart. Use **Review payments in** the affected account, then find payment proposals again to check their current status. If undo is blocked, follow the displayed review steps and request a fresh undo review. Correct loan changes only if they are inaccurate; correcting one does not guarantee undo is safe. A newer download alone does not reconcile a recorded loan change or confirm a payment.

Older or undated evidence remains separate when newer dated evidence is active. Reimporting the same evidence with the same interpretation and accepted scope does not create another version. Annual totals are not compared when their covered intervals are unknown. Recorded payoff or replacement changes retire old plan periods on or after their effective date; overlapping periods remain uncertain. Correcting a recorded change recalculates affected periods. Bank repayment plans are not included in the household forecast, so upcoming mortgage payments may not appear there.

**Review mortgage payments** automatically links a unique, strongly referenced booked payment when a current payment account is saved, the lender supplied the due date, the payment is within three calendar days and has the matching amount and currency, and statement coverage is confirmed around the due date. Automatically created links are labeled and remain available to review or unlink. If later evidence makes such a link ambiguous, it needs review. Possible payments with weaker or ambiguous evidence, including different amounts or statement references, can be explicitly linked, rejected or relinked to a bank period; these are not automatic matches, may be unrelated and are paginated. A statement KID may differ from the bank plan's loan number without being a contradiction; the reference and comparison are shown for review. A linked amount difference is shown without changing the booked transaction or the bank plan; the plan may be outdated, but the difference does not establish why. Previously rejected or unlinked pairs are marked as such, never silently proposed as automatic matches. To classify an older booked debit without a bank period, choose its account and booking month and explicitly link it to the loan. A reference shared with another currently linked historical payment is highlighted for review, not treated as proof. No historical installment or principal/interest split is invented. Neither a link nor the absence of one proves payment or arrears. Confirmed links stay with their booked transactions, require review after relevant source or transaction changes, and can be unlinked without deleting a transaction. Later loan changes and coverage edits outside a payment's due-date window do not invalidate new, unaffected links. Older links may require review after a coverage edit even outside that window. Recovery of older evidence revisions is bounded and may also require review after backup restore, extensive or reordered history, or many older links in one preview; only an exact revision match preserves the link automatically. When current evidence still supports a possible link, review it again explicitly; unavailable evidence remains unresolved. Split or combined payments remain in review without an arbitrary allocation; the review shows each original bank obligation alongside its booked transaction or transactions. If import undo removes transaction evidence, the review identity and original obligation and transaction IDs remain available with the missing evidence marked unavailable; this record contains no transaction copy or allocation and is included in household backups. An explicitly linked reversal preserves both booked transactions and reopens the original obligation for review. Loan review and the monthly expenditure overview display the same scheduled obligations, imported principal, interest and fees as **planned**, separately from booked transaction totals; a payment remains in its actual booking period. A uniquely matching pending observation is marked as not booked and is never added to actual transaction totals. Mortgage-aware forecasts are not yet available.

Nearby booked debits with missing currency can be confirmed in mortgage payment review using the account and source context. Select **Search within 14 days** to review a wider set of possible payments, including those with unknown currency; unrelated purchases can appear and automatic matching remains limited to three days. Confirmation changes the transaction throughout the app, retains the original import evidence, and can be corrected from the review while it remains in the review window. Previous confirmations are retained in backups. Only currencies with two decimal places are supported by this confirmation.

In mortgage payment review, save the payment account and say whether it pays the whole scheduled amount, only part, or you are unsure. This answer is separate from the household's debt-responsibility share. It stays with the loan across routine bank-plan updates and backups; changes to the account or loan identity require review again. After importing a statement, a reminder can point to possible mortgage payments near a due date, including an equal payment from another account. It can also use previously imported payments when an identical statement is skipped as a duplicate. These are possibilities, not proof that the statement or plan is wrong; a missing reminder does not prove that review is unnecessary.

In the monthly overview, open **Filter mortgages** to narrow the scheduled mortgage list by account or currency within the selected overview scope; the collapsed control shows the number of active filters. Mortgage filters do not change income and expense totals, and transaction-ledger filters are independent. Obligations with unknown or partial account scope and unresolved split or combined payments remain visible under an account filter because their full account membership is uncertain. Open **Payment details** for planned components, booked transactions, remaining amounts and differences. Filters do not change transactions or payment links and reset when a backup is restored.

Unchanged rejected or unlinked payments are available under **Show rejected payments**, separately from ordinary possibilities. If the underlying payment or obligation evidence changes, the payment returns to the ordinary review list with its previous decision marked; it is not automatically relinked.

If a reversal was linked by mistake, unlink the payment association and explicitly review and relink the payment. The original decision and reversal remain visible as historical evidence; neither booked transaction is changed.

Run `npm run benchmark:mortgage-association` to measure local synthetic 10,000-transaction automatic and user-confirmed association workflows, each with 24 links, and whole-process peak memory. The owner-approved limits apply only to the reference PC described in the [PRD](docs/ways-of-work/plan/budget-planner/budget-planner.md); the command reports measurements, not performance guarantees for other machines.

The integration test allows up to 15 seconds for the entire check, including
SQLite fixture setup and cleanup. That timeout does not change the
reference-PC performance limits.

On each property, edit the household ownership share; on each loan, edit the household responsibility share separately. Enter a percentage from 0 to 100 with up to two decimal places (for example, `75.25` or `75,25`). Both default to 100% and are saved locally and in backup snapshots using exact whole basis points internally. Shares do not change recorded amounts or currencies and do not determine legal ownership or liability.

In **Household** > **Data safety**, create a local backup, export ledger data, or restore a saved backup snapshot.
Restore failures show a next step first, with wrapped technical diagnostics available on demand. A failed restore requires snapshot review again before another replacement attempt.
If the backup was restored to disk but the app cannot reopen the ledger in the current session, ledger operations are blocked. Quit and reopen Budget before making changes; do not retry the restore in the blocked session.
Version 9 backups missing a property ownership share or loan responsibility share are rejected rather than restoring an incorrect share. Older backups without these shares restore them as 100%.

If a restore or undo replaces the ledger while adding an account, confirming a recurring commitment, or importing exchange rates from CSV, the app rejects the pending write instead of applying it to the replacement ledger. Review the current data and start the action again.

### Build for production

```bash
npm run build
```

Electron Vite writes the build to `out/` (`out/main`, `out/preload`, and `out/renderer`). This is a build artifact, not an installer.

### Run checks

```bash
# Type checking
npm run typecheck

# Unit tests
npm run test:unit

# Integration tests
npm run test:integration

# Fresh-build static artifact checks (not native E2E)
npm run test:artifacts

# Compatibility alias for the same artifact lane
npm run test:e2e:vitest

# Playwright runtime tests
npm run test:e2e:playwright

# No-network verification
npm run verify:no-network
```

The artifact lane rebuilds Electron main, preload, and renderer outputs before static
contract inspection, even if outputs already exist. It does not launch Electron or
prove IPC behavior. Pure workflow, dashboard view-model, fingerprint, and static
markup checks run in the unit lane; persistence-backed imports run in integration.
Playwright remains the native runtime lane.

On GitHub Actions, `Playwright Windows Runtime` reports the combined result
of two Windows shards and is the only Windows check in the
[branch protection baseline](.github/branch-protection/README.md).
When extended CI is in scope, both shards must pass.
Open `playwright-windows-artifacts-shard-1` or `playwright-windows-artifacts-shard-2`
on the workflow run for the failing shard's HTML report and any saved traces.
The local Playwright command still runs the full suite without sharding.

Relocated cases (none discarded):

| Previous lane/file | Current unit file | Cases |
| --- | --- | --- |
| E2E `workflow-smoke` | [local-workflow](tests/unit/local-workflow.test.ts) | 1 |
| E2E `dashboard-month-switch-smoke` | [dashboard-month-switch](tests/unit/dashboard-month-switch.test.ts) | 1 |
| E2E `forecast-display-smoke` | [forecast-static-markup](tests/unit/forecast-static-markup.test.ts) | 4 |
| E2E `target-vs-actual-display-smoke` | [target-vs-actual-static-markup](tests/unit/target-vs-actual-static-markup.test.ts) | 2 |
| Integration `buildTransactionFingerprint` | [date-only fingerprint cases](tests/unit/buildTransactionFingerprint.date-only.test.ts) | 3 |

## Mission

Shared cleanup primitives retain caller policies: strict calendar dates do not
trim or accept timestamps; manual/import date parsers remain separate. Month
increment does not choose a local/UTC default. Import source identity uses native
lexical path resolution (Windows case-insensitive, POSIX case-sensitive), not
symlink equivalence. Safe minor-unit addition guards the sum while callers own
input validation and error messages. Digital PDF extraction uses `pdfjs-dist`;
the unused `pdf-parse` and font packages are not runtime dependencies.

Budget is a local-first household-finance suite whose core product is
budgeting. It:

- runs locally with a graphical user interface
- keeps transaction content on-device by default
- supports digital PDF bank statements, CSV imports, and manual transaction entry
- categorizes transactions using merchant normalization and deterministic rules before any smarter local automation is introduced
- provides budgeting, forecasting, search, review, backup, and export workflows
- keeps ledger transactions, bank projections, imported mortgage evidence, and manually recorded valuations as distinct sources of financial truth

## Current Direction

- Stack: Electron, React, TypeScript, and SQLite
- Product boundary: one local household user managing multiple accounts through budgeting, household registries, mortgage evidence, and data-safety workflows
- Release boundary: product positioning does not make every planned suite feature part of one release; Epic/Feature/Story planning and readiness still govern delivery
- Import model: digital text PDFs, CSVs, and manual entry first
- Categorization strategy: rules-first with confidence scoring and review flows
- Privacy model: no bank APIs, no cloud processing of transaction content, no telemetry by default

### Persistence Boundaries

- `src/app/backup/localLedgerSqlite.ts` remains the public ledger facade and owns the SQLite connection, initialization, snapshot replacement, and close lifetime. It re-exports public types from `localLedgerContracts.ts`; repository and reader types derive from those contracts without facade import cycles.
- A new ledger is initialized in a separate file and published only after initialization succeeds. On interrupted transactions, recovery validates a local copy of the ledger and journal before opening the original for SQLite rollback. Recovery rejects super-journals, unsupported files and changes detected during validation rather than modifying them. An interruption can leave `.initializing` files or a `.budget-recovery-*` directory beside the ledger. Publishing a new ledger requires filesystem hard-link support.
- `ledgerSchema.ts` owns the existing DDL and additive upgrade/backfill sequence; `ledgerSnapshot.ts` owns snapshot reads and insertion using that same connection.
- `ledgerRowMappers.ts` and `ledgerTransactionRows.ts` retain typed row conversion, optional-field omission, correction history, and transaction serialization.
- Transaction/query, import-ledger, import-history/undo, import-review, correction/propagation, registry, account-coverage, exchange-rate, and recurring-commitment repositories use the facade's connection. They preserve their existing operation-specific transaction boundaries; callers do not wrap them in additional transactions. Shared import history/baseline persistence stays in `importJobPersistence.ts`, and the facade runs history backfill once after initialization.
- CSV and PDF workflow callers must provide `appendImportJobAndTransactions` to save each import job, booked transactions, review items, pending observations, and undo baselines atomically. PDF imports no longer support separate job/transaction writes, including booked-only statements. This is an internal workflow dependency change, not a backup-format change; the ledger's separate append methods remain available for other callers.
- `restoreBackupSnapshot.ts` owns file reading and hash review. `validateBackupSnapshot.ts` owns historical version capabilities and snapshot-level validation orchestration; `snapshotRecordValidation.ts` retains record and reference checks, separately from UI input validation.
- `categoryRepository.ts` persists household category IDs, display names, and timestamps. Initialization adds missing defaults without overwriting saved names. Create and rename are atomic; rename preserves category IDs, amounts, targets, and rules. Category IDs cannot contain surrounding whitespace. Startup does not scan transaction or archived evidence to invent categories.
- `src/app/categoryManagementService.ts` resolves the current household for every operation, including after restore. It owns category identity/timestamp generation; category IPC handlers in `reviewLedgerChannels.ts` validate input and serialize writes through the shared ledger-operation coordinator.
- Activity category management distinguishes failed writes from saved changes awaiting a catalog refresh. Retry reloads the catalog without repeating a committed write, preserves a newly edited create draft, and refreshes dependent views when recovery succeeds or the saved-change dialog is dismissed.

New backups use version 32 and retain automatic-link provenance and review requirements, source-only loan changes and actual balances, manual mortgage term corrections, separately held mortgage evidence, explicit lender payment dates, mortgage payment decisions, payment-account cash scope, user currency-confirmation history, and unresolved grouped-payment review IDs without changing the active plan or copying transaction details. Versions 27 through 31 remain readable; version 26 and earlier are not supported. Older applications cannot restore version 32. Backups also require the category catalog, including custom names and timestamps, plus correction, same-merchant propagation, and import-operation history. Original import-undo baselines remain byte-identical, including split allocations: after restore, undo can remove unchanged imported transactions while protecting changed transactions and retaining completed undo outcomes. Malformed history or category references fail before replacement; rename never rewrites historical evidence or saved snapshot files.

The database migrates to ledger format generation 5 for persistent automatic-link review requirements. Older applications reject the migrated database. Keep a version 32 backup and restore it with this version or newer.

Data safety also offers a separate versioned JSON export of loan records, balance history, loan changes, mortgage evidence and lifecycle history, and payment decisions. It includes retained parsed source context, not original bank HTML. It can contain sensitive financial information, excludes transactions, and is not a restorable full backup. Replacing an existing file requires confirmation; the replacement is staged and the destination is checked again before it is replaced. If a restore replaces the ledger, start the export again instead of reusing an earlier confirmation. The active database and its journal files cannot be export destinations. Replacements are serialized across app processes using the same ledger. The transaction CSV export remains separate.

A successful restore (including undo restore) clears unsaved property, loan, and investment drafts and resets the exchange-rate views. The rate book reloads from the restored ledger; open a report again to recalculate it. Ordinary refreshes do not reset those drafts.

Restore also clears unsaved recurring commitment edits and removes the previous schedule's actions until the restored schedule loads. Refreshing commitments without restoring keeps the current draft.

Historical versions 1-12 remain readable with their existing capabilities; restoring them initializes default categories without inferring custom categories from old references or inventing missing undo evidence. Split allocations are validated against the household catalog rather than a fixed category list. Version 1 discards merchant rules; versions 2+ require them. Coverage/rates are required from version 3, properties from 4, loans from 6, holdings from 7, household shares from 9, and recurring collections from 10. Earlier absent registry collections normalize to empty arrays; pending observations remain optional. Snapshot and list queries deliberately retain their different ordering and household scopes, and financial data remains local.

## AI Oversight Snapshot

- We use AI to speed delivery, but every important change is checked by automated quality gates before merge.
  Learn more: [.github/workflows/ci.yml](.github/workflows/ci.yml), [.github/workflows/check-dor-dod.yml](.github/workflows/check-dor-dod.yml)
- A deterministic performance harness validates import and packaging behavior against a known baseline to catch drift early.
  Learn more: [scripts/run-skill-evals.ts](scripts/run-skill-evals.ts), [tests/fixtures/synthetic/backup-restore-performance-contract.json](tests/fixtures/synthetic/backup-restore-performance-contract.json)
- CI runs unit coverage in place of plain unit tests, and integration coverage in place of plain integration tests when extended CI is selected. Reports include explicit domain/shared source paths (plus application source for integration), so unexecuted files remain visible. Unit and integration reports stay separate; the existing unit thresholds are unchanged, and integration coverage has no percentage gate. Percentages are a signal, not proof of correctness; type-only contracts have no executable behavior to measure.
  Learn more: [vitest.unit.config.ts](vitest.unit.config.ts), [vitest.integration.config.ts](vitest.integration.config.ts), [.github/workflows/ci.yml](.github/workflows/ci.yml)
- Run `npm run test:mutation:quality:signal` locally or manually dispatch **Advisory Test Quality** for shared financial composition and import-history recovery. The workflow has a 30-minute limit and is not a PR gate. A low mutation score is advisory; runner errors, failing initial test runs and workflow timeouts remain failures, not passing evidence. A timed-out run may not have a final report or usable score. The broader `npm run test:mutation:unit-integration:signal` also targets extracted schema/import repositories rather than relying on wrapper coverage, but remains an opt-in local command.
  Learn more: [stryker.quality.config.json](stryker.quality.config.json), [stryker.unit-integration.config.json](stryker.unit-integration.config.json), [.github/workflows/test-quality-signals.yml](.github/workflows/test-quality-signals.yml)
- The focused mutation profile uses an explicit [financial/recovery contract pack](vitest.quality.config.ts), not every transitive Electron/import consumer. Its uncovered/surviving mutants describe this bounded pack, not the strength of the entire suite. Full unit/integration coverage remains the regular CI evidence; use the broader mutation command when investigating a gap outside this pack.
- Mutation profiles use Stryker 10's supported `forks` pool. Use current Node 22 LTS (22.18 or later) or a supported newer LTS for its tooling dependencies. PDF.js initialization crashes a native Windows worker thread in the tested Node 24 runtime; importing SQLite alone does not reproduce it. Process isolation retains the real PDF/import tests rather than excluding them or mocking application behavior.
- A consolidated AI failure feedback report summarizes unresolved failures and warnings into a single actionable checklist.
  Learn more: [scripts/ai-failure-feedback-loop.ts](scripts/ai-failure-feedback-loop.ts), [reports/ai-feedback/ai-failure-feedback.md](reports/ai-feedback/ai-failure-feedback.md)
- A skill pruning loop reviews AI skill packs and flags optional or stale packs to reduce maintenance overhead.
  Learn more: [scripts/ai-skill-pruning-loop.ts](scripts/ai-skill-pruning-loop.ts), [reports/ai-skill-pruning/ai-skill-pruning.md](reports/ai-skill-pruning/ai-skill-pruning.md)
- A high-risk judgment checkpoint classifies release risk and requires explicit tradeoff and rollback rationale for high-blast-radius changes.
  Learn more: [scripts/high-risk-judgment-checkpoint.ts](scripts/high-risk-judgment-checkpoint.ts), [reports/high-risk-checkpoint/high-risk-checkpoint.md](reports/high-risk-checkpoint/high-risk-checkpoint.md), [.github/PULL_REQUEST_TEMPLATE/default.md](.github/PULL_REQUEST_TEMPLATE/default.md)
- CI attempts to upload produced unit/integration coverage even after a failure; the manual advisory workflow does the same for mutation reports. Artifacts are retained for 14 days. Dependency governance, AI feedback, skill pruning and risk-checkpoint commands are local tools, not automatically executed or uploaded by these workflows.
  Learn more: [.github/workflows/ci.yml](.github/workflows/ci.yml), [.github/workflows/test-quality-signals.yml](.github/workflows/test-quality-signals.yml), [scripts/check-dependency-governance.ts](scripts/check-dependency-governance.ts)
- Planning and policy source of truth for AI work lives in plan and repository AI instructions.
  Learn more: [plan.md](plan.md), [.github/copilot-instructions.md](.github/copilot-instructions.md), [.github/instructions/style.instructions.md](.github/instructions/style.instructions.md), [.github/instructions/planning.instructions.md](.github/instructions/planning.instructions.md), [.github/instructions/testing.instructions.md](.github/instructions/testing.instructions.md), [.github/instructions/playwright.instructions.md](.github/instructions/playwright.instructions.md)

## Architecture at a glance

Start with the [capability map](docs/capability-map.md) for product boundaries,
record ownership, and dependencies. The diagram below is a generated technical
overview.

[![Architecture diagram of danielesolbakk/budget](https://gitdiagram.com/danielesolbakk/budget/diagram.png)](https://gitdiagram.com/danielesolbakk/budget?utm_source=readme&utm_medium=picture)

This generated diagram is an overview, not the source of truth for runtime
boundaries. See the [maintained architecture diagram and notes](docs/architecture.md)
and the boundary details below.

## Application and renderer boundaries

- [Shared modules](src/shared/) own pure household setup validation, spendable-cash request types, and deterministic dashboard contracts/composition. They do not load Electron, files, or SQLite. The old application setup/dashboard entry points re-export these contracts for compatibility; setup validation retains a single error-class identity.
- Renderer code imports shared/domain runtime logic and may use application **types only**. ESLint rejects runtime application imports and re-exports, including dynamic renderer imports. Browser preview remains synthetic and does not invoke desktop services.
- [Electron startup](electron/main.ts) owns the window, trusted-renderer assertion, ledger connection, coordinator, and runtime hydration. [Channel groups](electron/ipc/) register reports, dialogs, setup/accounts, recurring commitments, registries, imports, recovery, and ledger/review handlers using only their declared context dependencies. Registration itself performs no service/file/database work.
- Each handler keeps its original trust check before payload validation or side effects. Restore replaces data through the **same ledger facade/connection**, refreshes shared household/account/target/rule objects in place, increments the shared import generation counter, and invalidates preview receipts. Channel modules do not own connections or copy mutable runtime values.
- Registry component and renderer import-lifecycle refactoring are separate from these boundaries; no appearance, input policy, coordinator semantics, or persistence format changes are introduced here.

## Renderer feature ownership

`src/renderer/app.css` is the ordered stylesheet entry point. Its imports under
`src/renderer/styles/` preserve the existing cascade: foundation, shell, import,
ledger, review/planning, recovery/review, responsive rules, registry bases, shell
overrides, household registries, then workflow overrides. Edit the relevant owner
file rather than appending new overrides to the entry point. The two registry
layers live together under `styles/registries/`; base layout and household-scoped
presentation remain separate because moving them across the intervening shell
layer can change precedence. Keep media/container queries with their current
layer; do not collect or reorder them merely because selectors repeat.

The stylesheet unit check parses the complete local import graph and rejects
missing, cyclic, repeated, conditional, external, or late imports, as well as
unreferenced renderer stylesheets. The fresh-build artifact check compares the
flattened ordered rules/declarations with the shipped CSS. These checks do not
replace desktop/narrow-window visual and focus checks when consolidating rules.

- Registry sections, create forms, history views, and draft/formatting helpers live under [holding](src/renderer/workspaces/holding/), [property](src/renderer/workspaces/property/), and [loan](src/renderer/workspaces/loan/). Registry sections retain loading, saving, drafts, focus refs, and refresh ownership; extracted presentation components receive typed props. [Data safety](src/renderer/workspaces/DataSafetyWorkspace.tsx) contains backup, export, and restore only.
- [Import preflight](src/renderer/import/useImportPreflight.ts) owns preview request identity, progress subscriptions, cancellation, and finalization. File selection, account, or CSV mapping changes invalidate and cancel pending previews; late responses and progress cannot overwrite newer context, and unmount removes the subscription and cancels pending work. Explicit cancellation failures remain visible; failures during obsolete-request cleanup are logged locally.
- [Shared preflight status](src/renderer/import/ImportPreflightStatus.tsx) preserves the existing progress/cancel presentation. CSV profiles/mapping and PDF parser evidence/exclusions remain in their format-specific sections. Mapping changes release only pending preview state; CSV mapping is locked while a confirmed import is saving. Import confirmation, persistence, styling, and registry validation policies otherwise remain unchanged.
- Renderer preflight component-contract tests use the existing Playwright browser server with a controlled bridge to schedule responses; they are not native import-to-ledger evidence. Existing Electron journeys separately cover real import and registry persistence.

## Agent Readiness

Product CI runs for non-draft pull requests targeting any branch, including stacked feature branches. Existing changed-file gates select extended validation; pushes and merge-queue validation remain scoped to `main`.

- Universal entrypoint for agents: [AGENTS.md](AGENTS.md)
- Repo-wide policy: [.github/copilot-instructions.md](.github/copilot-instructions.md)
- Agent bootstrap workflow: [.github/workflows/copilot-setup-steps.yml](.github/workflows/copilot-setup-steps.yml)
- Path-scoped instruction packs: [.github/instructions](.github/instructions)
- Custom reviewer assets: [.github/agents/reviewer.agent.md](.github/agents/reviewer.agent.md), [.github/prompts/review.prompt.md](.github/prompts/review.prompt.md)
- Dependabot updates and alerts are managed in GitHub repository settings.
- Optional local hooks: [.github/hooks/README.md](.github/hooks/README.md)

## Public Repository Handling

This repository is public.

- Never commit secrets, tokens, credentials, private keys, or `.env` files with real values.
- Never commit raw bank statements, unsanitized financial exports, backups, or local databases.
- Only commit sanitized or synthetic fixtures that are safe for public distribution.
- Use repository-relative paths in committed documentation instead of machine-specific absolute paths.
- Keep sensitive local-only files in gitignored paths such as `local/`, `private/`, `data/local/`, `backups/local/`, and `fixtures/private/`.

### Fixture tooling contracts

- [Strict transaction builders](src/tooling/fixtures/fixtureTransactions.ts) reject invalid, empty and pending inputs rather than silently dropping rows. Errors include bounded error codes/fields and zero-based **mapper row indexes**, not physical CSV line numbers; empty rows use index `-1`. Use `importFixtureCsv` (files) or `mapCsvRows` (row objects) when inspecting the full result. The mapper returns no transactions when any row is invalid.
- [Fixture CSV serialization](src/tooling/fixtures/fixtureCsv.ts) validates row widths and quotes headers/cells containing semicolons, quotes, line breaks or outer whitespace. It keeps semicolon delimiters and a final LF. Parsing intentionally removes blank/bank-summary rows and trims outer file text; this is not a universal lossless CSV API.
- The mixed-status Rogaland fixture contains **14 booked transactions and 2 pending observations**. Import/export tests assert both collections before taking a booked projection. Dashboard/no-network tests use an explicitly named [synthetic booked projection](tests/helpers/buildBookedDashboardFixture.ts) of all 16 rows to preserve their independent reporting totals and category assignments. That projection is not evidence of real pending-to-booked import behavior.
- [Synthetic PDF writers](tests/helpers/pdfObjectWriter.ts) share object/xref serialization only. Text, pagination, rotation and malformed scenarios remain distinct; byte hashes and actual extraction/import tests protect them.
- For sanitizer experiments, provide explicit input/output/map paths and a fixed seed, for example:

  ```bash
  npm run sanitizer -- --input tests/fixtures/synthetic/rogaland-2026-05-synthetic.csv --output local/sanitized-fixture.csv --map local/sanitization-map.json --seed fixture-check
  npm run verify-fixture -- --input local/sanitized-fixture.csv
  ```

  Writes require distinct resolved input/output/map paths (case-insensitive on Windows); dry runs write nothing. Do not use default output paths for experiments or overwrite tracked fixtures. Token maps contain source values and must stay private/gitignored when sanitizing real data. Only synthetic or independently reviewed sanitized output is eligible for public fixtures.

## Planning Files

The planning work for this project is centered around:

- `plan.md`
- `.github/copilot-instructions.md`
- `.github/instructions/style.instructions.md`
- `.agents/skills/issue-planning-governor/SKILL.md`

For the approved offline household SIFO reference, expenditure/income comparison
and separate forecast scenario, start with the
[SIFO implementation handoff](docs/ways-of-work/plan/budget-planner/sifo-reference-budget-plan.md).
It links the existing Stories and Tests, source caveats and delivery order;
its two follow-on roadmap proposals are not approved implementation scope.

The docs tree under `docs/ways-of-work/plan/` will hold the feature PRD, technical breakdown, implementation plan, project plan, and issue checklist as those artifacts are created.

import React from "react";

type ExportState =
  | { status: "idle" }
  | { status: "choosing" }
  | { status: "pending" }
  | { status: "cancelled" }
  | { status: "success"; outputPath: string; transactionCount: number }
  | { status: "error"; message: string };

export function ExportSection(): React.JSX.Element {
  const [outputPath, setOutputPath] = React.useState("");
  const [exportState, setExportState] = React.useState<ExportState>({ status: "idle" });

  async function chooseOutputPath(): Promise<string | null> {
    const selectedPath = await window.budgetApi.dialogs.chooseCsvExportPath();
    if (selectedPath !== null) {
      setOutputPath(selectedPath);
    }
    return selectedPath;
  }

  async function handleExport(): Promise<void> {
    const selectedPath = outputPath.trim();
    if (!selectedPath) return;

    setExportState({ status: "pending" });

    try {
      const result = await window.budgetApi.export.writeLedgerCsv(selectedPath);
      setExportState({
        status: "success",
        outputPath: result.outputPath,
        transactionCount: result.rowCount,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown export error.";
      setExportState({ status: "error", message });
    }
  }

  async function handleBrowse(): Promise<void> {
    setExportState({ status: "choosing" });

    try {
      const selectedPath = await chooseOutputPath();
      setExportState(selectedPath ? { status: "idle" } : { status: "cancelled" });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unable to choose an export path.";
      setExportState({ status: "error", message });
    }
  }

  return (
    <>
    <section aria-label="Export">
      <h2>Export Ledger</h2>
      <label htmlFor="export-output-path">Destination path</label>
      <input
        id="export-output-path"
        type="text"
        value={outputPath}
        onChange={(event) => {
          setOutputPath(event.target.value);
          setExportState({ status: "idle" });
        }}
        placeholder="Choose a CSV destination"
        disabled={exportState.status === "pending" || exportState.status === "choosing"}
      />
      <p id="export-output-help" className="field-help">
        Choose or enter a destination before exporting.
      </p>
      <div className="action-row">
        <button
          type="button"
          className="action-secondary"
          onClick={() => void handleBrowse()}
          disabled={exportState.status === "pending" || exportState.status === "choosing"}
        >
          {exportState.status === "choosing" ? "Choosing destination..." : "Choose destination"}
        </button>
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={!outputPath.trim() || exportState.status === "pending" || exportState.status === "choosing"}
          aria-describedby="export-output-help"
        >
          {exportState.status === "pending" ? "Exporting..." : "Export CSV"}
        </button>
      </div>
      {exportState.status === "choosing" && <p role="status" aria-live="polite">Choosing CSV destination...</p>}
      {exportState.status === "pending" && <p role="status" aria-live="polite">Exporting ledger...</p>}
      {exportState.status === "cancelled" && <p role="status">Export cancelled.</p>}
      {exportState.status === "success" && (
        <p role="status">
          Export saved to {exportState.outputPath} ({exportState.transactionCount} transactions).
        </p>
      )}
      {exportState.status === "error" && <p role="alert">Export failed: {exportState.message}</p>}
    </section>
    <LoanHistoryExportSection />
    </>
  );
}

function LoanHistoryExportSection(): React.JSX.Element {
  const [outputPath, setOutputPath] = React.useState("");
  const [state, setState] = React.useState<
    | { status: "idle" | "choosing" | "pending" | "cancelled" }
    | { status: "confirm-overwrite"; outputPath: string; fileIdentity: string }
    | { status: "success"; outputPath: string; loanCount: number }
    | { status: "error"; message: string }
  >({ status: "idle" });
  const busy = state.status === "choosing" || state.status === "pending";

  async function chooseDestination(): Promise<void> {
    setState({ status: "choosing" });
    try {
      const path = await window.budgetApi.dialogs.chooseLoanHistoryExportPath();
      if (path === null) {
        setState({ status: "cancelled" });
      } else {
        setOutputPath(path);
        setState({ status: "idle" });
      }
    } catch (error: unknown) {
      setState({ status: "error", message: error instanceof Error ? error.message : "Unable to choose a destination." });
    }
  }

  async function exportHistory(expectedFileIdentity?: string): Promise<void> {
    if (!outputPath.trim() || busy) return;
    setState({ status: "pending" });
    try {
      const result = await window.budgetApi.export.writeLoanHistoryJson(outputPath.trim(), expectedFileIdentity);
      if ("destinationExists" in result) {
        setState({ status: "confirm-overwrite", outputPath: result.outputPath, fileIdentity: result.fileIdentity });
      } else {
        setState({ status: "success", ...result });
      }
    } catch (error: unknown) {
      setState({ status: "error", message: error instanceof Error ? error.message : "Unable to export loan history." });
    }
  }

  return (
    <section aria-label="Loan and mortgage history export">
      <h2>Export loan and mortgage history</h2>
      <p className="field-help">
        This JSON file contains loan records, changes and bank evidence. It may contain sensitive
        financial information. It is not a full backup and does not include transactions.
      </p>
      <label htmlFor="loan-history-export-path">Destination path</label>
      <input
        id="loan-history-export-path"
        value={outputPath}
        onChange={(event) => {
          setOutputPath(event.currentTarget.value);
          setState({ status: "idle" });
        }}
        placeholder="Choose a JSON destination"
        disabled={busy}
      />
      <div className="action-row">
        <button type="button" className="action-secondary" onClick={() => void chooseDestination()} disabled={busy}>
          {state.status === "choosing" ? "Choosing destination..." : "Choose destination"}
        </button>
        <button type="button" onClick={() => void exportHistory()} disabled={busy || !outputPath.trim() || state.status === "confirm-overwrite"}>
          {state.status === "pending" ? "Exporting..." : "Export loan history JSON"}
        </button>
      </div>
      {state.status === "cancelled" && <p role="status">Export cancelled.</p>}
      {state.status === "pending" && <p role="status">Exporting loan history...</p>}
      {state.status === "confirm-overwrite" && (
        <div role="group" aria-label="Replace existing file">
          <p>Replace the existing file at {state.outputPath}? Its current contents will be lost.</p>
          <button type="button" onClick={() => void exportHistory(state.fileIdentity)}>Replace existing file</button>
          <button type="button" className="action-secondary" onClick={() => setState({ status: "cancelled" })}>
            Cancel replacement
          </button>
        </div>
      )}
      {state.status === "success" && (
        <p role="status">Loan history exported to {state.outputPath} ({state.loanCount} loans).</p>
      )}
      {state.status === "error" && <p role="alert">Export failed: {state.message}</p>}
    </section>
  );
}
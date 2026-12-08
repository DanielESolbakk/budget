import React from "react";
import type { ImportPreflightProgress } from "../../app/import/importPreflight.js";

type PreviewLifecycleFormat = "csv" | "pdf" | "mortgage";
type CancelPreview = (requestId: string) => Promise<boolean>;

const cancelImportPreview: CancelPreview = (requestId) =>
  window.budgetApi.import.cancelPreview(requestId);

export function useImportPreflight(
  format: PreviewLifecycleFormat,
  contextKey: string,
  cancelPreview: CancelPreview = cancelImportPreview
) {
  const activeRequest = React.useRef<string | undefined>();
  const mounted = React.useRef(false);
  const [requestId, setRequestId] = React.useState<string | undefined>();
  const [progress, setProgress] = React.useState<ImportPreflightProgress | null>(null);
  const [cancellationError, setCancellationError] = React.useState<string | null>(null);

  React.useLayoutEffect(() => {
    mounted.current = true;
    const unsubscribe = window.budgetApi.import.onPreflightProgress((next) => {
      if (format === "mortgage" ||
          next.format !== format ||
          next.requestId !== activeRequest.current) return;
      setProgress(next);
    });
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [format]);

  React.useLayoutEffect(() => {
    setRequestId(undefined);
    setProgress(null);
    setCancellationError(null);
    return () => {
      const previous = activeRequest.current;
      activeRequest.current = undefined;
      if (previous !== undefined) {
        void cancelPreview(previous).catch((error: unknown) => {
          console.error("Unable to cancel an obsolete import preview.", error);
        });
      }
    };
  }, [cancelPreview, contextKey, format]);

  function begin(): string {
    const next = crypto.randomUUID();
    activeRequest.current = next;
    setRequestId(next);
    setCancellationError(null);
    setProgress(format === "mortgage"
      ? null
      : { requestId: next, format, phase: "Reading statement", completedRows: 0, totalRows: 0 });
    return next;
  }

  function resume(id: string): void {
    activeRequest.current = id;
    setRequestId(id);
    setProgress(null);
    setCancellationError(null);
  }

  function isCurrent(id: string): boolean {
    return mounted.current && activeRequest.current === id;
  }

  function finish(id: string, wasCancelled: boolean): void {
    if (!isCurrent(id)) return;
    activeRequest.current = undefined;
    setRequestId(undefined);
    setCancellationError(null);
    setProgress(wasCancelled && format !== "mortgage"
      ? { requestId: id, format, phase: "Preview cancelled", completedRows: 0, totalRows: 0 }
      : null);
  }

  async function cancel(): Promise<void> {
    const current = activeRequest.current;
    if (current === undefined) return;
    try {
      await cancelPreview(current);
    } catch (error: unknown) {
      if (isCurrent(current)) {
        setCancellationError(error instanceof Error ? error.message : "Unable to cancel the preview.");
      } else {
        console.error("Unable to cancel an obsolete import preview.", error);
      }
    }
  }

  return { requestId, progress, cancellationError, begin, resume, isCurrent, finish, cancel };
}

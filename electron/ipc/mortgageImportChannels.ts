import type {
  MortgageEvidenceContinuityDecision,
  MortgageImportTarget,
} from "../../src/shared/mortgageBankEvidence.js";
import { isIsoCalendarDate } from "../../src/domain/date/calendarDate.js";
import { isCurrencyCode } from "../../src/domain/types.js";
import { validateMortgageScheduleHeaderMapping } from "../../src/domain/import/rogalandMortgageHtml.js";
import type { LedgerChannelContext } from "./context.js";
import { parseNonEmptyString } from "./validation.js";
import type { MortgageScheduleHeaderMapping } from "../../src/shared/mortgageBankEvidence.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTarget(value: unknown): MortgageImportTarget {
  if (!isRecord(value)) throw new Error("Mortgage import target must be an object.");
  if (value["kind"] === "existing") {
    return {
      kind: "existing",
      loanId: parseNonEmptyString(value["loanId"], "loanId"),
    };
  }
  if (value["kind"] === "new-source-only") {
    const currencyCode = parseNonEmptyString(value["currencyCode"], "currencyCode");
    if (!isCurrencyCode(currencyCode)) {
      throw new Error("currencyCode must be a three-letter currency code.");
    }
    const propertyId = value["propertyId"];
    if (propertyId !== undefined && (typeof propertyId !== "string" || propertyId.trim() === "")) {
      throw new Error("propertyId must be a non-empty string when provided.");
    }
    return {
      kind: "new-source-only",
      label: parseNonEmptyString(value["label"], "label"),
      currencyCode,
      ...(propertyId === undefined ? {} : { propertyId }),
    };
  }
  throw new Error("Mortgage import target kind is unsupported.");
}

function parsePreviewInput(value: unknown): {
  requestId: string;
  target: MortgageImportTarget;
} {
  if (!isRecord(value)) throw new Error("Mortgage preview request must be an object.");
  if (Object.hasOwn(value, "filePaths")) {
    throw new Error("Mortgage file paths must be chosen by the desktop dialog.");
  }
  if (Object.hasOwn(value, "attachmentConfirmed")) {
    throw new Error("Attachment confirmation must use its dedicated action.");
  }
  return {
    requestId: parseNonEmptyString(value["requestId"], "requestId"),
    target: parseTarget(value["target"]),
  };
}

function parseAcceptInput(value: unknown): {
  previewId: string;
  acceptPartial: boolean;
  acknowledgeTermDifferences: boolean;
  continuityDecision?: MortgageEvidenceContinuityDecision;
} {
  if (!isRecord(value)) throw new Error("Mortgage acceptance request must be an object.");
  const acceptPartial = value["acceptPartial"] ?? false;
  if (typeof acceptPartial !== "boolean") throw new Error("acceptPartial must be a boolean.");
  const acknowledgeTermDifferences = value["acknowledgeTermDifferences"] ?? false;
  if (typeof acknowledgeTermDifferences !== "boolean") {
    throw new Error("acknowledgeTermDifferences must be a boolean.");
  }
  const continuityDecision = parseContinuityDecision(value["continuityDecision"]);
  return {
    previewId: parseNonEmptyString(value["previewId"], "previewId"),
    acceptPartial,
    acknowledgeTermDifferences,
    ...(continuityDecision === undefined ? {} : { continuityDecision }),
  };
}

function parseContinuityDecision(value: unknown): MortgageEvidenceContinuityDecision | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("continuityDecision must be an object.");
  if (value["kind"] === "new-baseline" || value["kind"] === "same-loan") {
    return { kind: value["kind"] };
  }
  if (value["kind"] === "replacement") {
    const effectiveDateIso = parseNonEmptyString(value["effectiveDateIso"], "effectiveDateIso");
    if (!isIsoCalendarDate(effectiveDateIso)) {
      throw new Error("effectiveDateIso must be a calendar date.");
    }
    return {
      kind: "replacement",
      replacedLoanId: parseNonEmptyString(value["replacedLoanId"], "replacedLoanId"),
      effectiveDateIso,
    };
  }
  if (value["kind"] === "additional-borrowing") {
    return {
      kind: "additional-borrowing",
      relatedLoanId: parseNonEmptyString(value["relatedLoanId"], "relatedLoanId"),
    };
  }
  throw new Error("continuityDecision kind is unsupported.");
}

function parseLoanIdInput(value: unknown): { loanId: string } {
  if (!isRecord(value)) throw new Error("Mortgage undo preview request must be an object.");
  return { loanId: parseNonEmptyString(value["loanId"], "loanId") };
}

function parseUndoPreviewIdInput(value: unknown): { previewId: string } {
  if (!isRecord(value)) throw new Error("Mortgage undo confirmation request must be an object.");
  return { previewId: parseNonEmptyString(value["previewId"], "previewId") };
}

function parseAttachmentConfirmationInput(value: unknown): {
  previewId: string;
  acknowledgeUnavailableIdentity: boolean;
} {
  if (!isRecord(value)) throw new Error("Mortgage attachment confirmation must be an object.");
  const acknowledgeUnavailableIdentity = value["acknowledgeUnavailableIdentity"] ?? false;
  if (typeof acknowledgeUnavailableIdentity !== "boolean") {
    throw new Error("acknowledgeUnavailableIdentity must be a boolean.");
  }
  return {
    previewId: parseNonEmptyString(value["previewId"], "previewId"),
    acknowledgeUnavailableIdentity,
  };
}

function parseScheduleMappingInput(value: unknown): {
  previewId: string;
  sourceIndex: number;
  variantName: string;
  mapping: MortgageScheduleHeaderMapping;
} {
  if (!isRecord(value)) throw new Error("Mortgage schedule mapping request must be an object.");
  const sourceIndex = value["sourceIndex"];
  if (
    typeof sourceIndex !== "number" ||
    !Number.isSafeInteger(sourceIndex) ||
    sourceIndex < 0
  ) {
    throw new Error("sourceIndex must be a non-negative safe integer.");
  }
  return {
    previewId: parseNonEmptyString(value["previewId"], "previewId"),
    sourceIndex,
    variantName: parseNonEmptyString(value["variantName"], "variantName"),
    mapping: validateMortgageScheduleHeaderMapping(value["mapping"]),
  };
}

export function registerMortgageImportChannels({
  ipcMain,
  assertTrustedRenderer,
  mortgageBankImportService,
  mortgageHtmlImportDialog,
  ledgerOperationCoordinator,
  runtimeState,
}: Pick<LedgerChannelContext,
  | "ipcMain"
  | "assertTrustedRenderer"
  | "mortgageBankImportService"
  | "mortgageHtmlImportDialog"
  | "ledgerOperationCoordinator"
  | "runtimeState"
>): void {
  ipcMain.handle("mortgageImport:previewFiles", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parsePreviewInput(input);
    mortgageBankImportService.beginPreviewRequest(request.requestId);
    try {
      const result = await mortgageHtmlImportDialog({
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "Mortgage HTML documents", extensions: ["html", "htm"] }],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      return await mortgageBankImportService.previewFiles({
        requestId: request.requestId,
        filePaths: result.filePaths,
        target: request.target,
        attachmentConfirmed: false,
      });
    } finally {
      mortgageBankImportService.finishPreviewRequest(request.requestId);
    }
  });

  ipcMain.handle("mortgageImport:revealAttachmentIdentity", (event, previewId: unknown) => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.revealAttachmentIdentity(
      parseNonEmptyString(previewId, "previewId")
    );
  });

  ipcMain.handle("mortgageImport:confirmAttachment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseAttachmentConfirmationInput(input);
    return mortgageBankImportService.confirmAttachmentPreview(
      request.previewId,
      request.acknowledgeUnavailableIdentity
    );
  });

  ipcMain.handle("mortgageImport:applyScheduleMapping", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseScheduleMappingInput(input);
    return ledgerOperationCoordinator.runExclusive(async () => {
      const preview = await mortgageBankImportService.applyScheduleMapping(request);
      runtimeState.ledgerGeneration += 1;
      return preview;
    });
  });

  ipcMain.handle("mortgageImport:acceptPreview", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseAcceptInput(input);
    return ledgerOperationCoordinator.runExclusive(async () => {
      await mortgageBankImportService.revalidatePreview(request.previewId);
      const evidence = mortgageBankImportService.acceptPreview(
        request.previewId,
        request.acceptPartial,
        request.acknowledgeTermDifferences,
        request.continuityDecision
      );
      runtimeState.ledgerGeneration += 1;
      const summary = mortgageBankImportService.listEvidenceSummaries()
        .find((candidate) => candidate.id === evidence.id);
      if (summary === undefined) {
        throw new Error("Mortgage evidence was saved but its summary could not be loaded.");
      }
      return summary;
    });
  });

  ipcMain.handle("mortgageImport:cancelPreview", (event, previewId: unknown): boolean => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.cancelPreview(
      parseNonEmptyString(previewId, "previewId")
    );
  });

  ipcMain.handle("mortgageImport:previewUndo", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseLoanIdInput(input);
    return mortgageBankImportService.previewUndo(request.loanId);
  });

  ipcMain.handle("mortgageImport:confirmUndo", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseUndoPreviewIdInput(input);
    return ledgerOperationCoordinator.runExclusive(() => {
      const undo = mortgageBankImportService.confirmUndo(request.previewId);
      runtimeState.ledgerGeneration += 1;
      return undo;
    });
  });

  ipcMain.handle("mortgageImport:cancelUndoPreview", (event, previewId: unknown): boolean => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.cancelUndoPreview(
      parseNonEmptyString(previewId, "previewId")
    );
  });

  ipcMain.handle("mortgageImport:listEvidenceSummaries", (event) => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.listEvidenceSummaries();
  });
}

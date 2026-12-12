import { constants as bufferConstants } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { TextDecoder } from "node:util";
import { extname } from "node:path";
import { DEFAULT_HOUSEHOLD_SHARE_BASIS_POINTS } from "../domain/householdShareValidation.js";
import { getEffectiveLoanChangeRecords } from "../domain/loanChangeEvents.js";
import { selectReviewedMortgageTerms, validateSourceOnlyLoanRecordInput } from "../domain/loanRecordValidation.js";
import { getActiveMortgagePaymentDecisions } from "../domain/import/mortgagePaymentDecisions.js";
import {
  compareMortgageBankRefreshSnapshots,
  type MortgageBankRefreshSnapshot,
} from "../domain/import/mortgageBankRefresh.js";
import {
  assessMortgageDocumentPairing,
  assessMortgagePayoffConsistency,
  buildMortgageScheduleSourceExcerpt,
  discoverMortgageScheduleMappingCandidates,
  maskMortgageIdentifier,
  parseRogalandMortgageHtml,
  redactMortgageEvidenceText,
  ROGALAND_MORTGAGE_PARSER_VERSION,
  validateMortgageScheduleHeaderMapping,
  validateRogalandMortgageSchedule,
} from "../domain/import/rogalandMortgageHtml.js";
import type { LocalLedgerDatabase } from "./backup/localLedgerSqlite.js";
import type {
  MortgageBankImportPreview,
  MortgageBankImportPreviewDocument,
  MortgageBankImportReviewState,
  MortgageDocumentIdentityEvidence,
  MortgageDocumentPairingResult,
  MortgageEvidenceVersion,
  MortgageEvidenceVersionInput,
  MortgageEvidenceAcceptanceSummary,
  MortgageEvidenceAcceptanceEvent,
  MortgageEvidenceContinuityDecision,
  MortgageEvidencePeriodReconciliationCandidate,
  MortgageEvidencePeriodReconciliationEvent,
  MortgageEvidencePeriodReconciliationRequest,
  MortgageEvidenceUndoPreview,
  MortgageEvidenceUndoEvent,
  MortgageBankLayoutMapping,
  MortgageImportMappingCandidate,
  MortgageHtmlParseLimits,
  MortgageHtmlParseResult,
  MortgageImportTarget,
  MortgageImportPreviewTarget,
  MortgagePayoffConsistency,
  MortgageIdentityReferenceDisclosure,
  MortgageSourceRole,
  MortgageSchedulePreviewDocument,
  MortgageScheduleHeaderMapping,
  MortgageScheduleValidationResult,
  MortgageTermComparison,
  SaveReviewedMortgageTermsRequest,
} from "../shared/mortgageBankEvidence.js";
import {
  getActiveMortgageReplacementEffectiveDates,
  getMortgageEvidenceLifecycleState,
  getInvalidatedMortgageSchedulePeriodKeys,
  getRetiredMortgageSchedulePeriodKeys,
  getMortgageSchedulePeriodReconciliationCandidates,
  getMortgageUndoConflicts,
  mortgageSchedulePeriodKey,
  validateMortgageEvidenceContinuityDecision,
} from "../domain/import/mortgageEvidenceLifecycle.js";
import {
  PROVISIONAL_MORTGAGE_HTML_MAX_BYTES,
  PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS,
} from "../shared/mortgageBankEvidence.js";
import type {
  SourceOnlyLoanRecord,
  SourceOnlyLoanRecordInput,
} from "../domain/types.js";
import { parseRogalandMortgageDetailsPdfText } from "../domain/import/rogalandMortgageDetailsPdf.js";
import { extractSourceDocumentFromBuffer } from "./import/extractPdfText.js";

const READ_CHUNK_BYTES = 64 * 1024;

export interface MortgageSchedulePreviewInput {
  readonly filePath: string;
  readonly maxBytes: number;
  readonly parserLimits: MortgageHtmlParseLimits;
  readonly loanIdentity: MortgageDocumentIdentityEvidence;
  readonly attachmentConfirmed: boolean;
  readonly signal?: AbortSignal;
}

export interface MortgageDocumentPairPreviewInput {
  readonly detailsFilePath: string;
  readonly scheduleFilePath: string;
  readonly maxBytesPerFile: number;
  readonly parserLimits: MortgageHtmlParseLimits;
  readonly attachmentConfirmed: boolean;
  readonly signal?: AbortSignal;
}

export interface MortgageSchedulePreview {
  readonly reviewState:
    | "schedule-checks-passed"
    | "review-required"
    | "invalid"
    | "unsupported"
    | "attachment-confirmation-required"
    | "identity-conflict";
  readonly parsedDocument: MortgageSchedulePreviewDocument;
  readonly validation: MortgageScheduleValidationResult | null;
  readonly pairing: MortgageDocumentPairingResult | null;
}

export interface MortgageDocumentPairPreview {
  readonly reviewState:
    | "paired-schedule-checks-passed"
    | "review-required"
    | "invalid"
    | "unsupported"
    | "attachment-confirmation-required"
    | "identity-conflict";
  readonly detailsDocument: MortgageSchedulePreviewDocument;
  readonly scheduleDocument: MortgageSchedulePreviewDocument;
  readonly validation: MortgageScheduleValidationResult | null;
  readonly payoffConsistency: MortgagePayoffConsistency;
  readonly pairing: MortgageDocumentPairingResult | null;
}

export interface MortgageBankImportService {
  beginPreviewRequest: (requestId: string) => void;
  finishPreviewRequest: (requestId: string) => void;
  previewFiles: (input: {
    readonly requestId?: string;
    readonly filePaths: readonly string[];
    readonly target: MortgageImportPreviewTarget;
    readonly attachmentConfirmed: boolean;
  }) => Promise<MortgageBankImportPreview>;
  addFile: (input: {
    readonly previewId: string;
    readonly requestId: string;
    readonly filePath: string;
  }) => Promise<MortgageBankImportPreview>;
  assignTarget: (input: {
    readonly previewId: string;
    readonly target: MortgageImportTarget;
  }) => Promise<MortgageBankImportPreview>;
  revealAttachmentIdentity: (previewId: string) => MortgageBankImportPreview;
  confirmAttachmentPreview: (
    previewId: string,
    acknowledgeUnavailableIdentity?: boolean
  ) => MortgageBankImportPreview;
  acceptPreview: (
    previewId: string,
    acceptPartial?: boolean,
    acknowledgeTermDifferences?: boolean,
    continuityDecision?: MortgageEvidenceContinuityDecision
  ) => MortgageEvidenceVersion;
  cancelPreview: (previewId: string) => boolean;
  reconcileInvalidatedPeriod: (
    input: MortgageEvidencePeriodReconciliationRequest
  ) => MortgageEvidencePeriodReconciliationEvent;
  previewUndo: (loanId: string) => MortgageEvidenceUndoPreview;
  confirmUndo: (previewId: string) => MortgageEvidenceUndoEvent;
  cancelUndoPreview: (previewId: string) => boolean;
  listEvidenceSummaries: () => MortgageEvidenceAcceptanceSummary[];
  saveReviewedTerms: (input: SaveReviewedMortgageTermsRequest) => void;
  applyScheduleMapping: (input: {
    readonly previewId: string;
    readonly sourceIndex: number;
    readonly variantName: string;
    readonly mapping: MortgageScheduleHeaderMapping;
  }) => Promise<MortgageBankImportPreview>;
  revalidatePreview: (previewId: string) => Promise<void>;
}

export interface MortgageBankImportServiceOptions {
  readonly maxBytesPerFile?: number;
  readonly parserLimits?: MortgageHtmlParseLimits;
  readonly createId?: () => string;
  readonly now?: () => Date;
  readonly getDatabaseGeneration?: () => number;
}

interface MortgageScheduleAcceptanceScope {
  readonly acceptedSchedulePeriodKeys: readonly string[];
  readonly excludedSchedulePeriodKeys: readonly string[];
  readonly missingSchedulePeriodKeys: readonly string[];
  readonly unidentifiedScheduleRowCount: number;
}

function getMortgageScheduleAcceptanceScope(
  documents: readonly {
    readonly role: Exclude<MortgageSourceRole, "unknown">;
    readonly parsedDocument: MortgageHtmlParseResult;
  }[],
  validation: MortgageScheduleValidationResult | null
): MortgageScheduleAcceptanceScope {
  const schedule = documents.find((document) => document.role === "schedule");
  if (schedule === undefined) {
    return {
      acceptedSchedulePeriodKeys: [],
      excludedSchedulePeriodKeys: [],
      missingSchedulePeriodKeys: [],
      unidentifiedScheduleRowCount: 0,
    };
  }

  const rows = schedule.parsedDocument.scheduleRows;
  const issueRows = new Set(validation?.issues.map((issue) => issue.rowIndex) ?? []);
  const duplicatedPeriods = new Set(
    validation?.issues.flatMap((issue) => {
      if (issue.code !== "duplicate-period") return [];
      const row = rows[issue.rowIndex];
      const key = row === undefined ? null : mortgageSchedulePeriodKey(row);
      return key === null ? [] : [key];
    }) ?? []
  );
  const accepted = new Set<string>();
  const excluded = new Set<string>();
  let unidentifiedScheduleRowCount = 0;

  rows.forEach((row, rowIndex) => {
    const key = mortgageSchedulePeriodKey(row);
    if (key === null) {
      unidentifiedScheduleRowCount += 1;
      return;
    }
    if (
      validation !== null &&
      !issueRows.has(rowIndex) &&
      !duplicatedPeriods.has(key)
    ) {
      accepted.add(key);
    } else {
      excluded.add(key);
    }
  });

  const missing = new Set<string>();
  for (const issue of validation?.issues ?? []) {
    if (issue.code !== "period-gap") continue;
    const current = rows[issue.rowIndex];
    if (current === undefined || current.period.granularity === "unknown") continue;
    const previous = rows.slice(0, issue.rowIndex).reverse().find((row) =>
      row.period.granularity === current.period.granularity &&
      row.period.granularity !== "unknown"
    );
    if (previous === undefined || previous.period.granularity === "unknown") continue;
    if (current.period.granularity === "monthly" && previous.period.granularity === "monthly") {
      const previousIndex = previous.period.year * 12 + previous.period.month;
      const currentIndex = current.period.year * 12 + current.period.month;
      for (let index = previousIndex + 1; index < currentIndex; index += 1) {
        const year = Math.floor((index - 1) / 12);
        const month = (index - 1) % 12 + 1;
        missing.add(`${year}-${String(month).padStart(2, "0")}`);
      }
    } else if (
      current.period.granularity === "annual" &&
      previous.period.granularity === "annual"
    ) {
      for (let year = previous.period.year + 1; year < current.period.year; year += 1) {
        missing.add(String(year));
      }
    }
  }

  return {
    acceptedSchedulePeriodKeys: [...accepted].sort(),
    excludedSchedulePeriodKeys: [...excluded].sort(),
    missingSchedulePeriodKeys: [...missing].sort(),
    unidentifiedScheduleRowCount,
  };
}

export function createMortgageEvidenceAcceptanceSummary(
  version: MortgageEvidenceVersion,
  invalidatedSchedulePeriodKeys: readonly string[] = [],
  isActive = true,
  reconciliationCandidates: readonly MortgageEvidencePeriodReconciliationCandidate[] = [],
  retiredSchedulePeriodKeys: readonly string[] = []
): MortgageEvidenceAcceptanceSummary {
  const invalidatedPeriodKeys = new Set([...invalidatedSchedulePeriodKeys, ...retiredSchedulePeriodKeys]);
  const scheduleScope = getMortgageScheduleAcceptanceScope(version.documents, version.scheduleValidation);
  const acceptedSchedulePeriodKeys = new Set(scheduleScope.acceptedSchedulePeriodKeys);
  const monthlyObligationIdentities: MortgageEvidenceAcceptanceSummary["monthlyObligationIdentities"][number][] = [];
  const seenPeriods = new Set<string>();
  for (const document of version.documents) {
    for (const row of document.parsedDocument.scheduleRows) {
      if (row.period.granularity !== "monthly") continue;
      const { year, month } = row.period;
      const schedulePeriodKey = mortgageSchedulePeriodKey(row);
      if (
        schedulePeriodKey === null ||
        !acceptedSchedulePeriodKeys.has(schedulePeriodKey) ||
        invalidatedPeriodKeys.has(schedulePeriodKey)
      ) {
        continue;
      }
      const periodKey = `${year}:${month}`;
      if (seenPeriods.has(periodKey)) {
        throw new Error("Mortgage evidence contains ambiguous monthly obligations.");
      }
      seenPeriods.add(periodKey);
      monthlyObligationIdentities.push({ loanId: version.loanId, year, month });
    }
  }
  return {
    id: version.id,
    loanId: version.loanId,
    versionNumber: version.versionNumber,
    isActive,
    monthlyObligationIdentities,
    sourceAsOfDateIso: version.sourceAsOfDateIso,
    importedAtIso: version.importedAtIso,
    documentRoles: version.documents.map((document) => document.role),
    documents: version.documents.map((document) => ({
      role: document.role,
      parsedDocument: toMortgageSchedulePreviewDocument(document.parsedDocument),
    })),
    excludedSchedulePeriodKeys: scheduleScope.excludedSchedulePeriodKeys,
    attachment: version.attachment,
    termDifferenceCount: version.termComparisons.filter((comparison) =>
      comparison.status === "differs"
    ).length,
    termDifferencesAcknowledged: version.termDifferencesAcknowledged,
    scheduleValidationStatus: version.scheduleValidation?.status ?? null,
    invalidatedSchedulePeriodKeys,
    retiredSchedulePeriodKeys,
    reconciliationCandidates,
  };
}

function toMortgageSchedulePreviewDocument(
  document: MortgageHtmlParseResult
): MortgageSchedulePreviewDocument {
  const references = document.identityEvidence.loanReferenceValues;
  const partReferences = document.identityEvidence.loanPartReferenceValues ?? [];
  const redact = (value: string): string =>
    redactMortgageEvidenceText(value, [...references, ...partReferences]);
  const { identityEvidence, ...documentWithoutIdentity } = document;
  return {
    ...documentWithoutIdentity,
    detailsFields: documentWithoutIdentity.detailsFields.map((field) => ({
      ...field,
      sourceLabel: redact(field.sourceLabel),
      sourceValue: redact(field.sourceValue),
    })),
    identityDisplay: {
      maskedLoanReference: identityEvidence.loanReference === null
        ? null
        : maskMortgageIdentifier(identityEvidence.loanReference),
      maskedLoanReferenceValues: references.map(maskMortgageIdentifier),
      maskedLoanPartReference:
        identityEvidence.loanPartReference === undefined ||
        identityEvidence.loanPartReference === null
          ? null
          : maskMortgageIdentifier(identityEvidence.loanPartReference),
      maskedLoanPartReferenceValues: partReferences.map(maskMortgageIdentifier),
      currencyCode: identityEvidence.currencyCode,
      currencyValues: identityEvidence.currencyValues,
      conflicts: identityEvidence.conflicts,
    },
    openingBalanceEvidence: documentWithoutIdentity.openingBalanceEvidence === null
      ? null
      : {
          ...documentWithoutIdentity.openingBalanceEvidence,
          sourceLabel: redact(documentWithoutIdentity.openingBalanceEvidence.sourceLabel),
          sourceValue: redact(documentWithoutIdentity.openingBalanceEvidence.sourceValue),
        },
    scheduleRows: documentWithoutIdentity.scheduleRows.map((row) => {
      const sourceExcerpt = buildMortgageScheduleSourceExcerpt(row);
      const {
        sourceHeaders: _sourceHeaders,
        sourceValues: _sourceValues,
        sourceYearGroupLabel: _sourceYearGroupLabel,
        ...previewRow
      } = row;
      return {
        ...previewRow,
        periodLabel: redact(row.periodLabel),
        sourceExcerpt: {
          yearGroupLabel: sourceExcerpt.yearGroupLabel === null
            ? null
            : redact(sourceExcerpt.yearGroupLabel),
          cells: sourceExcerpt.cells.map((cell) => ({
            sourceLabel: redact(cell.sourceLabel),
            sourceValue: redact(cell.sourceValue),
          })),
        },
      };
    }),
  };
}

async function readBoundedMortgageBytes(
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes >= bufferConstants.MAX_LENGTH) {
    throw new RangeError("Mortgage HTML byte limit must be a positive safe integer.");
  }
  signal?.throwIfAborted();

  const file = await open(filePath, "r");
  try {
    const initialStat = await file.stat({ bigint: true });
    if (initialStat.size > BigInt(maxBytes)) {
      throw new RangeError("Mortgage HTML file exceeds the configured byte limit.");
    }

    const initialSize = Number(initialStat.size);
    const bytes = Buffer.allocUnsafe(initialSize + 1);
    let totalBytesRead = 0;
    while (totalBytesRead < bytes.length) {
      signal?.throwIfAborted();
      const readSize = Math.min(READ_CHUNK_BYTES, bytes.length - totalBytesRead);
      const { bytesRead } = await file.read(bytes, totalBytesRead, readSize, null);
      if (bytesRead === 0) break;
      totalBytesRead += bytesRead;
      if (totalBytesRead > maxBytes) {
        throw new RangeError("Mortgage HTML file exceeds the configured byte limit.");
      }
    }

    const finalStat = await file.stat({ bigint: true });
    if (finalStat.size !== initialStat.size ||
        finalStat.mtimeNs !== initialStat.mtimeNs ||
        finalStat.ctimeNs !== initialStat.ctimeNs ||
        totalBytesRead !== initialSize) {
      throw new RangeError("Mortgage HTML file changed while being read.");
    }

    return bytes.subarray(0, totalBytesRead);
  } finally {
    await file.close();
  }
}

export async function readBoundedMortgageHtmlFile(
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    await readBoundedMortgageBytes(filePath, maxBytes, signal)
  );
}

async function readBoundedMortgageSourceFile(
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<string> {
  const bytes = await readBoundedMortgageBytes(filePath, maxBytes, signal);
  const isPdf = bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (extname(filePath).toLowerCase() === ".pdf" && !isPdf) {
    throw new Error("The selected PDF does not have a valid PDF signature.");
  }
  if (isPdf) return bytes.toString("latin1");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function mortgageSourceHash(source: string): string {
  return createHash("sha256").update(source, source.startsWith("%PDF-") ? "latin1" : "utf8").digest("hex");
}

export async function previewMortgageScheduleFile(
  input: MortgageSchedulePreviewInput
): Promise<MortgageSchedulePreview> {
  const source = await readBoundedMortgageHtmlFile(input.filePath, input.maxBytes, input.signal);
  const parsedDocument = parseRogalandMortgageHtml(source, input.parserLimits);
  return createMortgageSchedulePreview(
    parsedDocument,
    input.loanIdentity,
    input.attachmentConfirmed
  );
}

function createMortgageSchedulePreview(
  parsedDocument: MortgageHtmlParseResult,
  loanIdentity: MortgageDocumentIdentityEvidence,
  attachmentConfirmed: boolean
): MortgageSchedulePreview {
  const previewDocument = toMortgageSchedulePreviewDocument(parsedDocument);
  if (parsedDocument.role !== "schedule" ||
      parsedDocument.parseStatus === "unsupported" ||
      parsedDocument.scheduleRows.length === 0) {
    return { reviewState: "unsupported", parsedDocument: previewDocument, validation: null, pairing: null };
  }

  const pairing = assessMortgageDocumentPairing(
    loanIdentity,
    parsedDocument.identityEvidence,
    attachmentConfirmed
  );
  if (pairing.status === "conflict") {
    return {
      reviewState: "identity-conflict",
      parsedDocument: previewDocument,
      validation: null,
      pairing,
    };
  }

  if (pairing.status === "confirmation-required") {
    return {
      reviewState: "attachment-confirmation-required",
      parsedDocument: previewDocument,
      validation: null,
      pairing,
    };
  }

  const validation = validateRogalandMortgageSchedule(parsedDocument);
  if (validation.status === "invalid") {
    const scope = getMortgageScheduleAcceptanceScope(
      [{ role: "schedule", parsedDocument }],
      validation
    );
    return {
      reviewState: scope.acceptedSchedulePeriodKeys.length > 0 ? "review-required" : "invalid",
      parsedDocument: previewDocument,
      validation,
      pairing,
    };
  }
  if (parsedDocument.parseStatus === "partial" || validation.status === "partial") {
    return { reviewState: "review-required", parsedDocument: previewDocument, validation, pairing };
  }
  return {
    reviewState: "schedule-checks-passed",
    parsedDocument: previewDocument,
    validation,
    pairing,
  };
}

function createMortgageDetailsPreview(
  parsedDocument: MortgageHtmlParseResult,
  loanIdentity: MortgageDocumentIdentityEvidence,
  attachmentConfirmed: boolean
): {
  reviewState: MortgageBankImportReviewState;
  parsedDocument: MortgageSchedulePreviewDocument;
  pairing: MortgageDocumentPairingResult | null;
} {
  const previewDocument = toMortgageSchedulePreviewDocument(parsedDocument);
  if (parsedDocument.role !== "details" ||
      parsedDocument.parseStatus === "unsupported" ||
      parsedDocument.detailsFields.length === 0) {
    return { reviewState: "unsupported", parsedDocument: previewDocument, pairing: null };
  }

  const pairing = assessMortgageDocumentPairing(
    loanIdentity,
    parsedDocument.identityEvidence,
    attachmentConfirmed
  );
  if (pairing.status === "conflict") {
    return { reviewState: "identity-conflict", parsedDocument: previewDocument, pairing };
  }
  if (pairing.status === "confirmation-required") {
    return {
      reviewState: "attachment-confirmation-required",
      parsedDocument: previewDocument,
      pairing,
    };
  }
  return {
    reviewState: parsedDocument.parseStatus === "partial" ? "review-required" : "details-checks-passed",
    parsedDocument: previewDocument,
    pairing,
  };
}

export async function previewMortgageDocumentPair(
  input: MortgageDocumentPairPreviewInput
): Promise<MortgageDocumentPairPreview> {
  const detailsSource = await readBoundedMortgageHtmlFile(
    input.detailsFilePath,
    input.maxBytesPerFile,
    input.signal
  );
  const detailsDocument = parseRogalandMortgageHtml(detailsSource, input.parserLimits);
  const scheduleSource = await readBoundedMortgageHtmlFile(
    input.scheduleFilePath,
    input.maxBytesPerFile,
    input.signal
  );
  const scheduleDocument = parseRogalandMortgageHtml(scheduleSource, input.parserLimits);
  return createMortgageDocumentPairPreview(
    detailsDocument,
    scheduleDocument,
    input.attachmentConfirmed
  );
}

function createMortgageDocumentPairPreview(
  detailsDocument: MortgageHtmlParseResult,
  scheduleDocument: MortgageHtmlParseResult,
  attachmentConfirmed: boolean
): MortgageDocumentPairPreview {
  const detailsPreview = toMortgageSchedulePreviewDocument(detailsDocument);
  const schedulePreview = toMortgageSchedulePreviewDocument(scheduleDocument);

  if (detailsDocument.role !== "details" ||
      detailsDocument.parseStatus === "unsupported" ||
      scheduleDocument.role !== "schedule" ||
      scheduleDocument.parseStatus === "unsupported" ||
      scheduleDocument.scheduleRows.length === 0) {
    return {
      reviewState: "unsupported",
      detailsDocument: detailsPreview,
      scheduleDocument: schedulePreview,
      validation: null,
      payoffConsistency: { status: "unverified" },
      pairing: null,
    };
  }

  const pairing = assessMortgageDocumentPairing(
    detailsDocument.identityEvidence,
    scheduleDocument.identityEvidence,
    attachmentConfirmed
  );
  if (pairing.status === "conflict") {
    return {
      reviewState: "identity-conflict",
      detailsDocument: detailsPreview,
      scheduleDocument: schedulePreview,
      validation: null,
      payoffConsistency: { status: "unverified" },
      pairing,
    };
  }
  if (pairing.status === "confirmation-required") {
    return {
      reviewState: "attachment-confirmation-required",
      detailsDocument: detailsPreview,
      scheduleDocument: schedulePreview,
      validation: null,
      payoffConsistency: { status: "unverified" },
      pairing,
    };
  }

  const payoffConsistency = assessMortgagePayoffConsistency(detailsDocument, scheduleDocument);
  const scheduleValidation = validateRogalandMortgageSchedule(scheduleDocument);
  const validation: MortgageScheduleValidationResult = payoffConsistency.status === "mismatch"
    ? {
        status: scheduleValidation.status === "invalid" ? "invalid" : "partial",
        issues: [
          ...scheduleValidation.issues,
          { code: "payoff-date-closing-balance-mismatch", rowIndex: payoffConsistency.rowIndex },
        ],
      }
    : scheduleValidation;
  if (validation.status === "invalid") {
    const scope = getMortgageScheduleAcceptanceScope(
      [{ role: "schedule", parsedDocument: scheduleDocument }],
      validation
    );
    return {
      reviewState: scope.acceptedSchedulePeriodKeys.length > 0 ||
          detailsDocument.detailsFields.length > 0
        ? "review-required"
        : "invalid",
      detailsDocument: detailsPreview,
      scheduleDocument: schedulePreview,
      validation,
      payoffConsistency,
      pairing,
    };
  }
  if (detailsDocument.parseStatus === "partial" ||
      scheduleDocument.parseStatus === "partial" ||
      validation.status === "partial") {
    return {
      reviewState: "review-required",
      detailsDocument: detailsPreview,
      scheduleDocument: schedulePreview,
      validation,
      payoffConsistency,
      pairing,
    };
  }
  return {
    reviewState: "paired-schedule-checks-passed",
    detailsDocument: detailsPreview,
    scheduleDocument: schedulePreview,
    validation,
    payoffConsistency,
    pairing,
  };
}

interface StoredMortgageImportPreview {
  readonly preview: MortgageBankImportPreview;
  readonly householdId: string;
  readonly databaseGeneration: number;
  readonly expectedLoanRevision: string | null;
  readonly expectedVersionNumber: number;
  readonly sourceOnlyLoanInput: SourceOnlyLoanRecordInput | null;
  readonly parserLimits: MortgageHtmlParseLimits;
  readonly filePaths: readonly string[];
  readonly sourceHtml: readonly string[];
  readonly attachmentConfirmed: boolean;
  readonly appliedMapping?: MortgageBankLayoutMapping;
  readonly sourceDocuments: readonly {
    readonly role: Exclude<MortgageSourceRole, "unknown">;
    readonly sourceHtml: string;
    readonly parsedDocument: MortgageHtmlParseResult;
  }[];
  readonly expiresAtMs: number;
}

interface StoredMortgageUndoPreview {
  readonly preview: MortgageEvidenceUndoPreview;
  readonly targetAcceptanceEventId: string;
  readonly restoredAcceptanceEventId: string | null;
  readonly expectedLoanRevision: string;
  readonly databaseGeneration: number;
  readonly expiresAtMs: number;
}

interface CompletedMortgageUndoPreview {
  readonly event: MortgageEvidenceUndoEvent;
  readonly databaseGeneration: number;
  readonly expiresAtMs: number;
}

const MORTGAGE_PREVIEW_TTL_MS = 5 * 60 * 1000;
const MAX_MORTGAGE_PREVIEWS = 16;

function getNextLifecycleEventTimestamp(
  history: readonly { readonly recordedAtIso: string }[],
  proposedTimestamp: string
): string {
  const latestRecordedAt = history.reduce(
    (latest, event) => Math.max(latest, Date.parse(event.recordedAtIso)),
    Number.NEGATIVE_INFINITY
  );
  const proposedTime = Date.parse(proposedTimestamp);
  if (Number.isNaN(proposedTime)) throw new Error("Mortgage evidence event timestamp is invalid.");
  return new Date(Math.max(proposedTime, latestRecordedAt + 1)).toISOString();
}

interface AcceptedMortgagePreview {
  readonly evidence: MortgageEvidenceVersion;
  readonly databaseGeneration: number;
  readonly expiresAtMs: number;
}

function currentLoanIdentity(
  database: LocalLedgerDatabase,
  householdId: string,
  loanId: string
): MortgageTargetIdentity {
  const completeLoan = database.listLoanRecords(householdId)
    .find((loan) => loan.id === loanId);
  const sourceOnlyLoan = database.listSourceOnlyLoanRecords(householdId)
    .find((loan) => loan.id === loanId);
  const loan = completeLoan ?? sourceOnlyLoan;
  if (loan === undefined) throw new Error(`Loan not found: ${loanId}`);
  const historicalVersions = database.listMortgageEvidenceVersions(householdId, loanId);
  const historicalFingerprints = new Set<string>();
  const historicalPartFingerprints = new Set<string>();
  const conflicts = new Set<MortgageDocumentIdentityEvidence["conflicts"][number]>();
  let hasForeignFingerprint = false;
  for (const version of historicalVersions) {
    for (const document of version.documents) {
      const identity = document.parsedDocument.identityEvidence;
      if (identity.conflicts.includes("loan-reference-mismatch")) {
        conflicts.add("loan-reference-mismatch");
      }
      if (identity.conflicts.includes("loan-part-mismatch")) {
        conflicts.add("loan-part-mismatch");
      }
      if (identity.conflicts.includes("currency-mismatch")) {
        conflicts.add("currency-mismatch");
      }
      if (
        identity.currencyCode !== null &&
        identity.currencyCode.toUpperCase() !== loan.currencyCode
      ) {
        conflicts.add("currency-mismatch");
      }
      const fingerprint = document.identityFingerprint;
      if (fingerprint !== undefined) {
        if (fingerprint.keyId === database.mortgageIdentityFingerprinter.keyId) {
          for (const reference of fingerprint.references) {
            historicalFingerprints.add(reference);
          }
          for (const reference of fingerprint.partReferences ?? []) {
            historicalPartFingerprints.add(reference);
          }
        } else {
          hasForeignFingerprint = true;
        }
      }
    }
  }
  if (historicalFingerprints.size > 1) conflicts.add("loan-reference-mismatch");
  if (historicalPartFingerprints.size > 1) conflicts.add("loan-part-mismatch");
  return {
    evidence: {
      loanReference: null,
      loanPartReference: null,
      currencyCode: loan.currencyCode,
      loanReferenceValues: [],
      currencyValues: [loan.currencyCode],
      conflicts: [...conflicts],
    },
    historicalFingerprints,
    historicalPartFingerprints,
    identityCheckUnavailable: hasForeignFingerprint && historicalFingerprints.size === 0,
  };
}

interface MortgageTargetIdentity {
  readonly evidence: MortgageDocumentIdentityEvidence;
  readonly historicalFingerprints: ReadonlySet<string>;
  readonly historicalPartFingerprints: ReadonlySet<string>;
  readonly identityCheckUnavailable: boolean;
}

function uniqueSourceCurrency(
  documents: readonly { readonly parsedDocument: MortgageHtmlParseResult }[]
): string | null | undefined {
  const currencies = new Set(documents.flatMap(({ parsedDocument }) =>
    parsedDocument.identityEvidence.currencyCode === null
      ? []
      : [parsedDocument.identityEvidence.currencyCode.toUpperCase()]
  ));
  return currencies.size > 1 ? undefined : [...currencies][0] ?? null;
}

function emptyMortgageRefreshComparison(
  status: "identity-unavailable" | "identity-conflict"
): ReturnType<typeof compareMortgageBankRefreshSnapshots> {
  return {
    status,
    unchangedPeriods: [],
    changedPeriods: [],
    addedFutureCoverage: [],
    expiredPriorCoverage: [],
    missingFutureCoverage: [],
    granularityChanges: [],
  };
}

function getMortgageRefreshComparison(
  database: LocalLedgerDatabase,
  householdId: string,
  loanId: string,
  targetIdentity: MortgageTargetIdentity,
  candidateDocuments: readonly {
    readonly role: Exclude<MortgageSourceRole, "unknown">;
    readonly parsedDocument: MortgageHtmlParseResult;
  }[],
  sourceAsOfDateIso: string | null,
  candidateAttachment: MortgageDocumentPairingResult | null
): {
  readonly previousAcceptedVersionId: string | null;
  readonly continuityDecisionRequired: boolean;
  readonly comparison: ReturnType<typeof compareMortgageBankRefreshSnapshots> | null;
} {
  const lifecycleHistory = database.listMortgageEvidenceLifecycleEvents(householdId, loanId);
  const lifecycle = getMortgageEvidenceLifecycleState(lifecycleHistory, loanId);
  const continuityDecisionRequired = lifecycleHistory.some((event) => event.kind === "accept");
  if (lifecycle.selectedVersionId === null) {
    return {
      previousAcceptedVersionId: null,
      continuityDecisionRequired,
      comparison: null,
    };
  }

  const previous = database.listMortgageEvidenceVersions(householdId, loanId)
    .find((version) => version.id === lifecycle.selectedVersionId);
  const previousAcceptance = lifecycleHistory.find(
    (event): event is MortgageEvidenceAcceptanceEvent =>
      event.kind === "accept" && event.id === lifecycle.activeAcceptanceEventId
  );
  if (previous === undefined || previousAcceptance === undefined) {
    throw new Error("Active mortgage evidence version was not found.");
  }

  const attachmentIsConfirmed = (attachment: MortgageDocumentPairingResult): boolean =>
    attachment.status === "verified" || attachment.status === "confirmed";
  const previousAttached = attachmentIsConfirmed(previous.attachment);
  const candidateAttached = candidateAttachment !== null && attachmentIsConfirmed(candidateAttachment);
  const selectedLoanReference = `selected-loan:${loanId}`;

  const previousFingerprints = new Set(previous.documents.flatMap((document) => {
    const fingerprint = document.identityFingerprint;
    return fingerprint?.keyId === database.mortgageIdentityFingerprinter.keyId
      ? fingerprint.references
      : [];
  }));
  const previousPartFingerprints = new Set(previous.documents.flatMap((document) => {
    const fingerprint = document.identityFingerprint;
    return fingerprint?.keyId === database.mortgageIdentityFingerprinter.keyId
      ? fingerprint.partReferences ?? []
      : [];
  }));
  const previousHasForeignFingerprint = previous.documents.some((document) =>
    document.identityFingerprint !== undefined &&
    document.identityFingerprint.keyId !== database.mortgageIdentityFingerprinter.keyId
  );
  const previousReference = previousHasForeignFingerprint || previousFingerprints.size > 1
    ? null
    : [...previousFingerprints][0] ?? (previousAttached ? selectedLoanReference : null);
  const previousPartReference = previousHasForeignFingerprint ||
      previousPartFingerprints.size > 1
    ? null
    : [...previousPartFingerprints][0] ?? null;

  const candidateFingerprints = new Set(candidateDocuments.flatMap(({ parsedDocument }) => [
    ...parsedDocument.identityEvidence.loanReferenceValues,
    ...(parsedDocument.identityEvidence.loanReference === null
      ? []
      : [parsedDocument.identityEvidence.loanReference]),
  ].filter((reference) => reference.trim() !== "")
    .map(database.mortgageIdentityFingerprinter.fingerprint)));
  const candidateReference = candidateFingerprints.size > 1
    ? null
    : [...candidateFingerprints][0] ?? (candidateAttached ? selectedLoanReference : null);
  const candidatePartFingerprints = new Set(
    candidateDocuments.flatMap(({ parsedDocument }) =>
      (parsedDocument.identityEvidence.loanPartReferenceValues ?? [])
        .map(database.mortgageIdentityFingerprinter.fingerprint)
    )
  );
  const candidatePartReference = candidatePartFingerprints.size === 1
    ? [...candidatePartFingerprints][0] ?? null
    : null;

  const previousSourceCurrency = uniqueSourceCurrency(previous.documents);
  const candidateSourceCurrency = uniqueSourceCurrency(candidateDocuments);
  if (
    candidateAttachment?.status === "conflict" ||
    previousSourceCurrency === undefined ||
    candidateSourceCurrency === undefined
  ) {
    return {
      previousAcceptedVersionId: previous.id,
      continuityDecisionRequired,
      comparison: emptyMortgageRefreshComparison("identity-conflict"),
    };
  }
  const previousCurrency = previousSourceCurrency === null
    ? (previousAttached ? targetIdentity.evidence.currencyCode : null)
    : previousSourceCurrency;
  const candidateCurrency = candidateSourceCurrency === null
    ? (candidateAttached ? targetIdentity.evidence.currencyCode : null)
    : candidateSourceCurrency;
  const priorScope = new Set(previousAcceptance.acceptanceScope.schedulePeriodKeys);
  const previousRows = previousAcceptance.acceptanceScope.documentRoles.includes("schedule")
    ? previous.documents
        .filter((document) => document.role === "schedule")
        .flatMap((document) => document.parsedDocument.scheduleRows)
        .filter((row) => {
          const key = mortgageSchedulePeriodKey(row);
          return key !== null && priorScope.has(key);
        })
    : [];
  const candidateRows = candidateDocuments
    .filter((document) => document.role === "schedule")
    .flatMap((document) => document.parsedDocument.scheduleRows);

  const previousSnapshot: MortgageBankRefreshSnapshot = {
    identity: {
      householdId: previousAttached ? previous.householdId : null,
      loanId: previousAttached ? previous.loanId : null,
      loanReference: previousReference,
      loanPartReference: previousPartReference,
      currencyCode: previousAttached ? previousCurrency : null,
    },
    sourceAsOfDateIso: previous.sourceAsOfDateIso,
    detailsFields: previousAcceptance.acceptanceScope.documentRoles.includes("details")
      ? previous.documents.filter((document) => document.role === "details")
        .flatMap((document) => document.parsedDocument.detailsFields)
      : [],
    rows: previousRows,
  };
  const candidateSnapshot: MortgageBankRefreshSnapshot = {
    identity: {
      householdId: candidateAttached ? householdId : null,
      loanId: candidateAttached ? loanId : null,
      loanReference: candidateReference,
      loanPartReference: candidatePartReference,
      currencyCode: candidateAttached ? candidateCurrency : null,
    },
    sourceAsOfDateIso,
    detailsFields: candidateDocuments.filter((document) => document.role === "details")
      .flatMap((document) => document.parsedDocument.detailsFields),
    rows: candidateRows,
  };
  return {
    previousAcceptedVersionId: previous.id,
    continuityDecisionRequired,
    comparison: compareMortgageBankRefreshSnapshots(previousSnapshot, candidateSnapshot),
  };
}

function evidenceReviewState(
  previewState: MortgageBankImportReviewState,
  targetPairing: MortgageDocumentPairingResult
): MortgageBankImportReviewState {
  if (previewState === "invalid" ||
      previewState === "unsupported" ||
      previewState === "identity-conflict") {
    return previewState;
  }
  if (targetPairing.status === "conflict") return "identity-conflict";
  if (targetPairing.status === "identity-check-unavailable") {
    return "identity-check-unavailable";
  }
  if (targetPairing.status === "confirmation-required") {
    return "attachment-confirmation-required";
  }
  return previewState;
}

function assessMortgageTargetAttachment(
  targetIdentity: MortgageTargetIdentity,
  documentIdentities: readonly MortgageDocumentIdentityEvidence[],
  fingerprinter: LocalLedgerDatabase["mortgageIdentityFingerprinter"],
  explicitlyConfirmed: boolean,
  acknowledgeUnavailableIdentity = false
): MortgageDocumentPairingResult {
  const documentPairings = documentIdentities.map((identity) =>
    assessMortgageDocumentPairing(targetIdentity.evidence, identity, false)
  );
  const conflict = documentPairings.find((pairing) => pairing.status === "conflict");
  if (conflict !== undefined) return conflict;
  if (targetIdentity.historicalFingerprints.size > 1) {
    return { status: "conflict", reason: "loan-reference-mismatch" };
  }
  if (targetIdentity.historicalPartFingerprints.size > 1) {
    return { status: "conflict", reason: "loan-part-mismatch" };
  }
  if (targetIdentity.identityCheckUnavailable) {
    return explicitlyConfirmed && acknowledgeUnavailableIdentity
      ? {
          status: "confirmed",
          verification: "explicit-user-attachment",
          identityCheck: "unavailable",
        }
      : { status: "identity-check-unavailable" };
  }

  const sourceFingerprints = new Set(documentIdentities.flatMap((identity) => [
    ...identity.loanReferenceValues,
    ...(identity.loanReference === null ? [] : [identity.loanReference]),
  ].filter((reference) => reference.trim() !== "").map(fingerprinter.fingerprint)));
  if (sourceFingerprints.size > 1) {
    return { status: "conflict", reason: "loan-reference-mismatch" };
  }
  const sourcePartFingerprints = new Set(documentIdentities.flatMap((identity) => [
    ...(identity.loanPartReferenceValues ?? []),
    ...(identity.loanPartReference === undefined || identity.loanPartReference === null
      ? []
      : [identity.loanPartReference]),
  ].filter((reference) => reference.trim() !== "").map(fingerprinter.fingerprint)));
  if (sourcePartFingerprints.size > 1) {
    return { status: "conflict", reason: "loan-part-mismatch" };
  }

  const historicalFingerprint = [...targetIdentity.historicalFingerprints][0];
  const historicalPartFingerprint = [...targetIdentity.historicalPartFingerprints][0];
  if (
    historicalFingerprint !== undefined &&
    sourceFingerprints.size === 1 &&
    (
      historicalPartFingerprint === undefined
        ? sourcePartFingerprints.size === 0
        : sourcePartFingerprints.size === 1
    )
  ) {
    if (!sourceFingerprints.has(historicalFingerprint)) {
      return { status: "conflict", reason: "loan-reference-mismatch" };
    }
    if (
      historicalPartFingerprint !== undefined &&
      !sourcePartFingerprints.has(historicalPartFingerprint)
    ) {
      return { status: "conflict", reason: "loan-part-mismatch" };
    }
    const allDocumentsIdentified = documentIdentities.every((identity) =>
      identity.loanReferenceValues.length > 0 || identity.loanReference !== null
    );
    const allCurrenciesVerified = documentIdentities.every((identity) => {
      const values = [
        ...identity.currencyValues,
        ...(identity.currencyCode === null ? [] : [identity.currencyCode]),
      ];
      return values.length > 0 && values.every((value) =>
        value.trim().toUpperCase() === targetIdentity.evidence.currencyCode
      );
    });
    if (allDocumentsIdentified && allCurrenciesVerified) {
      return { status: "verified", verification: "matching-identifiers" };
    }
  }

  return explicitlyConfirmed
    ? { status: "confirmed", verification: "explicit-user-attachment" }
    : { status: "confirmation-required" };
}

function compareMortgageTerms(
  database: LocalLedgerDatabase,
  householdId: string,
  target: MortgageImportPreviewTarget,
  sourceDocuments: StoredMortgageImportPreview["sourceDocuments"],
  sourceAsOfDateIso: string | null,
  useSavedCurrencyForUnidentifiedSource: boolean
): MortgageTermComparison[] {
  if (target.kind !== "existing") return [];
  const loan = database.listLoanRecords(householdId)
    .find((candidate) => candidate.id === target.loanId);
  if (loan === undefined) return [];

  const comparisons: MortgageTermComparison[] = [];
  for (const document of sourceDocuments) {
    const sourceCurrency = document.parsedDocument.identityEvidence.currencyCode;
    const canCompareAmounts = sourceCurrency === loan.currencyCode ||
      (sourceCurrency === null && useSavedCurrencyForUnidentifiedSource);
    for (const field of document.parsedDocument.detailsFields) {
      if (
        canCompareAmounts &&
        field.field === "originalPrincipalMinor" &&
        field.amountMinor !== null
      ) {
        comparisons.push({
          field: field.field,
          sourceLabel: field.sourceLabel,
          sourceValueMinor: field.amountMinor,
          savedValueMinor: loan.principalMinor,
          currencyCode: loan.currencyCode,
          status: field.amountMinor === loan.principalMinor ? "matches" : "differs",
        });
      } else if (
        field.field === "nominalAnnualRateBasisPoints" &&
        field.valueBasisPoints !== null
      ) {
        comparisons.push({
          field: field.field,
          sourceLabel: field.sourceLabel,
          sourceValueBasisPoints: field.valueBasisPoints,
          savedValueBasisPoints: loan.annualInterestRateBasisPoints,
          status: field.valueBasisPoints === loan.annualInterestRateBasisPoints
            ? "matches"
            : "differs",
        });
      } else if (
        canCompareAmounts &&
        field.field === "remainingPrincipalMinor" &&
        field.amountMinor !== null &&
        sourceAsOfDateIso !== null
      ) {
        const savedBalance = database.listLoanBalanceSnapshots(loan.id)
          .filter((balance) => balance.effectiveDateIso === sourceAsOfDateIso)
          .at(-1);
        if (savedBalance !== undefined) {
          comparisons.push({
            field: field.field,
            sourceLabel: field.sourceLabel,
            sourceValueMinor: field.amountMinor,
            savedValueMinor: savedBalance.amountMinor,
            currencyCode: loan.currencyCode,
            savedEffectiveDateIso: savedBalance.effectiveDateIso,
            status: field.amountMinor === savedBalance.amountMinor ? "matches" : "differs",
          });
        }
      }
    }
  }
  return comparisons;
}

export function createMortgageBankImportService(
  database: LocalLedgerDatabase,
  options: MortgageBankImportServiceOptions = {}
): MortgageBankImportService {
  const maxBytesPerFile = options.maxBytesPerFile ?? PROVISIONAL_MORTGAGE_HTML_MAX_BYTES;
  const parserLimits = options.parserLimits ?? PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS;
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? (() => new Date());
  const previews = new Map<string, StoredMortgageImportPreview>();
  const acceptedPreviews = new Map<string, AcceptedMortgagePreview>();
  const undoPreviews = new Map<string, StoredMortgageUndoPreview>();
  const completedUndoPreviews = new Map<string, CompletedMortgageUndoPreview>();
  const activePreviewRequests = new Map<string, AbortController>();

  function removeExpiredPreviews(nowMs: number): void {
    for (const [previewId, stored] of previews) {
      if (stored.expiresAtMs <= nowMs) previews.delete(previewId);
    }
    for (const [previewId, accepted] of acceptedPreviews) {
      if (accepted.expiresAtMs <= nowMs) acceptedPreviews.delete(previewId);
    }
    for (const [previewId, stored] of undoPreviews) {
      if (stored.expiresAtMs <= nowMs) undoPreviews.delete(previewId);
    }
    for (const [previewId, completed] of completedUndoPreviews) {
      if (completed.expiresAtMs <= nowMs) completedUndoPreviews.delete(previewId);
    }
  }

  function beginPreviewRequest(requestId: string): void {
    if (requestId.trim() === "" ||
        activePreviewRequests.has(requestId) ||
        previews.has(requestId)) {
      throw new Error("Mortgage preview request ID is invalid or already active.");
    }
    activePreviewRequests.set(requestId, new AbortController());
  }

  function finishPreviewRequest(requestId: string): void {
    activePreviewRequests.delete(requestId);
  }

  async function previewFiles(input: {
    readonly requestId?: string;
    readonly filePaths: readonly string[];
    readonly target: MortgageImportPreviewTarget;
    readonly attachmentConfirmed: boolean;
  }, mappingApplication?: {
    readonly sourceIndex: number;
    readonly mapping: MortgageBankLayoutMapping;
    readonly expectedSourceHashes: readonly string[];
  }): Promise<MortgageBankImportPreview> {
    if ((input.filePaths.length !== 1 && input.filePaths.length !== 2) ||
        input.filePaths.some((filePath) => typeof filePath !== "string" || filePath.trim() === "") ||
        (input.filePaths.length === 2 && input.filePaths[0] === input.filePaths[1])) {
      throw new Error("Choose one supported mortgage HTML file or a details and repayment-plan pair.");
    }
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage import.");

    const previewId = input.requestId ?? randomUUID();
    let cancellation = activePreviewRequests.get(previewId);
    if (cancellation === undefined) {
      if (input.requestId !== undefined) {
        throw new Error("Mortgage preview request was not initialized.");
      }
      cancellation = new AbortController();
      activePreviewRequests.set(previewId, cancellation);
    }

    let sources: string[];
    try {
      cancellation.signal.throwIfAborted();
      sources = await Promise.all(input.filePaths.map((filePath) =>
        readBoundedMortgageSourceFile(filePath, maxBytesPerFile, cancellation.signal)
      ));
      cancellation.signal.throwIfAborted();
    } catch (error) {
      activePreviewRequests.delete(previewId);
      throw error;
    }
    let autoAppliedMapping: MortgageBankLayoutMapping | undefined;
    let parsedDocuments: MortgageHtmlParseResult[];
    try {
      if (mappingApplication !== undefined) {
        if (mappingApplication.expectedSourceHashes.length !== sources.length ||
            sources.some((source, index) =>
              mortgageSourceHash(source) !== mappingApplication.expectedSourceHashes[index]
            )) {
          throw new Error("Mortgage source files changed after the mapping preview.");
        }
      }
      const savedMappings = database.listMortgageBankLayoutMappings(metadata.household.id);
      parsedDocuments = await Promise.all(sources.map(async (source, sourceIndex) => {
        if (source.startsWith("%PDF-")) {
          cancellation.signal.throwIfAborted();
          const document = await extractSourceDocumentFromBuffer(
            Buffer.from(source, "latin1"),
            "pdf",
            { maxPages: 20, maxTextCharacters: parserLimits.maxSourceCharacters }
          );
          cancellation.signal.throwIfAborted();
          return parseRogalandMortgageDetailsPdfText(document.text, parserLimits);
        }
        const explicitMapping = mappingApplication?.sourceIndex === sourceIndex
          ? mappingApplication.mapping
          : undefined;
        if (explicitMapping !== undefined) {
          return parseRogalandMortgageHtml(source, parserLimits, explicitMapping);
        }
        const matchingMappings = savedMappings.flatMap((mapping) => {
          const parsed = parseRogalandMortgageHtml(source, parserLimits, mapping);
          return parsed.role === "schedule" && parsed.scheduleRows.length > 0
            ? [{ mapping, parsed }]
            : [];
        });
        if (matchingMappings.length === 1) {
          autoAppliedMapping ??= matchingMappings[0]?.mapping;
          return matchingMappings[0]!.parsed;
        }
        return parseRogalandMortgageHtml(source, parserLimits);
      }));
      cancellation.signal.throwIfAborted();
    } finally {
      activePreviewRequests.delete(previewId);
    }
    const targetIdentity = input.target.kind === "existing"
      ? currentLoanIdentity(database, metadata.household.id, input.target.loanId)
      : null;
    const mappingCandidates: MortgageImportMappingCandidate[] = sources.flatMap((source, sourceIndex) => {
      if (source.startsWith("%PDF-")) return [];
      const parsed = parsedDocuments[sourceIndex];
      if (parsed?.role !== "unknown" &&
          !(parsed?.role === "schedule" && parsed.parseStatus === "unsupported")) {
        return [];
      }
      return discoverMortgageScheduleMappingCandidates(source, parserLimits).map((candidate) => ({
        sourceIndex,
        candidate,
      }));
    });
    if (parsedDocuments.some((document) => document.role === "unknown")) {
      if (mappingCandidates.length === 0) {
        throw new Error(sources.length === 1
          ? "The selected file is not a supported mortgage-details or repayment-plan page."
          : "Select one supported loan-details page and one repayment-plan page.");
      }
      const importTime = now();
      const expectedLoanRevision = input.target.kind === "existing"
        ? database.getMortgageEvidenceRevision(input.target.loanId, metadata.household.id)
        : null;
      if (input.target.kind === "existing" && expectedLoanRevision === null) {
        throw new Error(`Loan not found: ${input.target.loanId}`);
      }
      const preview: MortgageBankImportPreview = {
        previewId,
        loanId: input.target.kind === "existing" ? input.target.loanId : null,
        target: input.target,
        reviewState: "unsupported",
        sourceAsOfDateIso: null,
        importedAtIso: importTime.toISOString(),
        documents: [],
        validation: null,
        acceptedSchedulePeriodKeys: [],
        excludedSchedulePeriodKeys: [],
        missingSchedulePeriodKeys: [],
        unidentifiedScheduleRowCount: 0,
        payoffConsistency: { status: "unverified" },
        pairing: null,
        attachment: null,
        previousAcceptedVersionId: null,
        continuityDecisionRequired: false,
        refreshComparison: null,
        termComparisons: [],
        mappingCandidates,
      };
      const currentTime = importTime.getTime();
      removeExpiredPreviews(currentTime);
      while (previews.size >= MAX_MORTGAGE_PREVIEWS) {
        const oldest = previews.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        previews.delete(oldest);
      }
      previews.set(previewId, {
        preview,
        householdId: metadata.household.id,
        databaseGeneration: options.getDatabaseGeneration?.() ?? 0,
        expectedLoanRevision,
        expectedVersionNumber: input.target.kind === "existing"
          ? database.listMortgageEvidenceVersions(metadata.household.id, input.target.loanId).length
          : 0,
        sourceOnlyLoanInput: null,
        parserLimits,
        filePaths: [...input.filePaths],
        sourceHtml: [...sources],
        attachmentConfirmed: input.attachmentConfirmed,
        sourceDocuments: [],
        expiresAtMs: currentTime + MORTGAGE_PREVIEW_TTL_MS,
      });
      return preview;
    }
    let reviewState: MortgageBankImportReviewState;
    let documents: MortgageBankImportPreviewDocument[];
    let pairing: MortgageDocumentPairingResult | null;
    let attachment: MortgageDocumentPairingResult | null;
    let validation: MortgageScheduleValidationResult | null;
    let payoffConsistency: MortgagePayoffConsistency = { status: "unverified" };
    let sourceDocuments: StoredMortgageImportPreview["sourceDocuments"];

    if (parsedDocuments.length === 1) {
      const parsedDocument = parsedDocuments[0];
      const sourceHtml = sources[0];
      if (parsedDocument === undefined || sourceHtml === undefined ||
          parsedDocument.role === "unknown") {
        throw new Error("The selected file is not a supported mortgage-details or repayment-plan page.");
      }

      const targetPairing = targetIdentity === null
        ? null
        : assessMortgageTargetAttachment(
            targetIdentity,
            [parsedDocument.identityEvidence],
            database.mortgageIdentityFingerprinter,
            input.attachmentConfirmed
          );
      const attachmentVerified = input.attachmentConfirmed ||
        input.target.kind === "new-source-only" || targetPairing?.status === "verified";
      const singlePreview = parsedDocument.role === "schedule"
        ? createMortgageSchedulePreview(
            parsedDocument,
            targetIdentity?.evidence ?? parsedDocument.identityEvidence,
            attachmentVerified
          )
        : createMortgageDetailsPreview(
            parsedDocument,
            targetIdentity?.evidence ?? parsedDocument.identityEvidence,
            attachmentVerified
          );
      reviewState = targetPairing === null
        ? singlePreview.reviewState
        : evidenceReviewState(singlePreview.reviewState, targetPairing);
      documents = [{
        role: parsedDocument.role,
        parsedDocument: singlePreview.parsedDocument,
      }];
      pairing = null;
      attachment = input.target.kind === "existing"
        ? targetPairing
        : input.attachmentConfirmed
          ? { status: "confirmed", verification: "explicit-user-attachment" }
          : { status: "confirmation-required" };
      validation = "validation" in singlePreview ? singlePreview.validation : null;
      sourceDocuments = [{
        role: parsedDocument.role,
        sourceHtml,
        parsedDocument,
      }];
    } else {
      const detailsIndex = parsedDocuments.findIndex((document) => document.role === "details");
      const scheduleIndex = parsedDocuments.findIndex((document) => document.role === "schedule");
      if (detailsIndex < 0 || scheduleIndex < 0 || detailsIndex === scheduleIndex) {
        throw new Error("Select one supported loan-details page and one repayment-plan page.");
      }

      const detailsDocument = parsedDocuments[detailsIndex];
      const scheduleDocument = parsedDocuments[scheduleIndex];
      const detailsSource = sources[detailsIndex];
      const scheduleSource = sources[scheduleIndex];
      if (detailsDocument === undefined || scheduleDocument === undefined ||
          detailsSource === undefined || scheduleSource === undefined) {
        throw new Error("Mortgage HTML files could not be paired.");
      }

      const pairPreview = createMortgageDocumentPairPreview(
        detailsDocument,
        scheduleDocument,
        input.attachmentConfirmed
      );
      const targetPairing = targetIdentity === null
        ? null
        : assessMortgageTargetAttachment(
            targetIdentity,
            [detailsDocument.identityEvidence, scheduleDocument.identityEvidence],
            database.mortgageIdentityFingerprinter,
            input.attachmentConfirmed,
          );
      reviewState = targetPairing === null
        ? pairPreview.reviewState
        : evidenceReviewState(pairPreview.reviewState, targetPairing);
      documents = [
        { role: "details", parsedDocument: pairPreview.detailsDocument },
        { role: "schedule", parsedDocument: pairPreview.scheduleDocument },
      ];
      pairing = pairPreview.pairing;
      attachment = targetPairing ?? (
        input.attachmentConfirmed
          ? { status: "confirmed", verification: "explicit-user-attachment" }
          : { status: "confirmation-required" }
      );
      validation = pairPreview.validation;
      payoffConsistency = pairPreview.payoffConsistency;
      sourceDocuments = [
        { role: "details", sourceHtml: detailsSource, parsedDocument: detailsDocument },
        { role: "schedule", sourceHtml: scheduleSource, parsedDocument: scheduleDocument },
      ];
    }

    const sourceDates = new Set(sourceDocuments.flatMap((document) => (
      document.parsedDocument.sourceDateEvidence.dateIso === null
        ? []
        : [document.parsedDocument.sourceDateEvidence.dateIso]
    )));
    const sourceDateConflict = sourceDocuments.some((document) =>
      document.parsedDocument.sourceDateEvidence.conflict
    ) || sourceDates.size > 1;
    const sourceAsOfDateIso = sourceDateConflict ? null : [...sourceDates][0] ?? null;
    if (sourceDateConflict) reviewState = "source-date-conflict";
    const importTime = now();
    const importedAtIso = importTime.toISOString();
    const currentTime = importTime.getTime();
    const termComparisons = compareMortgageTerms(
      database,
      metadata.household.id,
      input.target,
      sourceDocuments,
      sourceAsOfDateIso,
      input.attachmentConfirmed && input.target.kind === "existing"
    );
    const refresh = input.target.kind === "existing"
      ? getMortgageRefreshComparison(
          database,
          metadata.household.id,
          input.target.loanId,
          targetIdentity ?? currentLoanIdentity(
            database,
            metadata.household.id,
            input.target.loanId
          ),
          sourceDocuments,
          sourceAsOfDateIso,
          attachment
        )
      : {
          previousAcceptedVersionId: null,
          continuityDecisionRequired: false,
          comparison: null,
        };
    const targetLoanId = input.target.kind === "existing" ? input.target.loanId : null;
    const hasRelatedMortgageTargets = [
      ...database.listLoanRecords(metadata.household.id).map((loan) => loan.id),
      ...database.listSourceOnlyLoanRecords(metadata.household.id).map((loan) => loan.id),
    ].some((loanId) => loanId !== targetLoanId);
    const preview: MortgageBankImportPreview = {
      previewId,
      loanId: input.target.kind === "existing" ? input.target.loanId : null,
      target: input.target,
      reviewState,
      sourceAsOfDateIso,
      importedAtIso,
      documents,
      validation,
      ...getMortgageScheduleAcceptanceScope(sourceDocuments, validation),
      payoffConsistency,
      pairing,
      attachment,
      previousAcceptedVersionId: refresh.previousAcceptedVersionId,
      continuityDecisionRequired:
        refresh.continuityDecisionRequired || hasRelatedMortgageTargets,
      refreshComparison: refresh.comparison,
      termComparisons,
      mappingCandidates,
      ...((mappingApplication?.mapping ?? autoAppliedMapping) === undefined
        ? {}
        : {
            appliedMapping: {
              id: (mappingApplication?.mapping ?? autoAppliedMapping)!.id,
              variantName: (mappingApplication?.mapping ?? autoAppliedMapping)!.variantName,
            },
          }),
    };

    let expectedLoanRevision: string | null = null;
    let expectedVersionNumber = 0;
    let sourceOnlyLoanInput: SourceOnlyLoanRecordInput | null = null;
    if (input.target.kind === "existing") {
      expectedLoanRevision = database.getMortgageEvidenceRevision(
        input.target.loanId,
        metadata.household.id
      );
      if (expectedLoanRevision === null) throw new Error(`Loan not found: ${input.target.loanId}`);
      expectedVersionNumber = database.listMortgageEvidenceVersions(
        metadata.household.id,
        input.target.loanId
      ).length;
    } else if (input.target.kind === "new-source-only") {
      const currencies = new Set(sourceDocuments.flatMap((document) => (
        document.parsedDocument.identityEvidence.currencyCode === null
          ? []
          : [document.parsedDocument.identityEvidence.currencyCode]
      )));
      const sourceConflicts = sourceDocuments.some((document) =>
        document.parsedDocument.identityEvidence.conflicts.includes("currency-mismatch")
      );
      const sourceCurrencyCode = [...currencies][0];
      if (
        sourceConflicts ||
        currencies.size > 1 ||
        (sourceCurrencyCode !== undefined && sourceCurrencyCode !== input.target.currencyCode)
      ) {
        throw new Error(
          "Source currency conflicts with the selected currency for this incomplete loan."
        );
      }
      sourceOnlyLoanInput = validateSourceOnlyLoanRecordInput({
        label: input.target.label,
        currencyCode: input.target.currencyCode,
        ...(input.target.propertyId === undefined ? {} : { propertyId: input.target.propertyId }),
      }, database.listPropertyRecords(metadata.household.id).map((property) => property.id));
      if (
        input.target.kind === "new-source-only" &&
        !input.attachmentConfirmed &&
        !["invalid", "unsupported", "identity-conflict", "source-date-conflict"].includes(reviewState)
      ) {
        reviewState = "attachment-confirmation-required";
        attachment = { status: "confirmation-required" };
      }
    }

    const acceptedPreview: MortgageBankImportPreview = { ...preview, reviewState, attachment };
    const appliedMapping = mappingApplication?.mapping ?? autoAppliedMapping;
    removeExpiredPreviews(currentTime);
    while (previews.size >= MAX_MORTGAGE_PREVIEWS) {
      const oldest = previews.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      previews.delete(oldest);
    }
    previews.set(previewId, {
      preview: acceptedPreview,
      householdId: metadata.household.id,
      databaseGeneration: options.getDatabaseGeneration?.() ?? 0,
      expectedLoanRevision,
      expectedVersionNumber,
      sourceOnlyLoanInput,
      parserLimits,
      filePaths: [...input.filePaths],
      sourceHtml: [...sources],
      attachmentConfirmed: input.attachmentConfirmed,
      ...(appliedMapping === undefined ? {} : { appliedMapping }),
      sourceDocuments,
      expiresAtMs: currentTime + MORTGAGE_PREVIEW_TTL_MS,
    });
    return acceptedPreview;
  }

  async function applyScheduleMapping(input: {
    readonly previewId: string;
    readonly sourceIndex: number;
    readonly variantName: string;
    readonly mapping: MortgageScheduleHeaderMapping;
  }): Promise<MortgageBankImportPreview> {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const stored = previews.get(input.previewId);
    if (stored === undefined) throw new Error("Mortgage import preview was not found or has expired.");
    if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
      previews.delete(input.previewId);
      throw new Error("Mortgage import context changed after preview.");
    }
    if (!Number.isSafeInteger(input.sourceIndex) ||
        input.sourceIndex < 0 ||
        input.sourceIndex >= stored.filePaths.length) {
      throw new Error("Mortgage schedule mapping source is not part of this preview.");
    }
    if (stored.preview.mappingCandidates?.some((entry) => entry.sourceIndex === input.sourceIndex) !== true) {
      throw new Error("The selected source no longer has a mappable schedule table.");
    }
    const mapping = validateMortgageScheduleHeaderMapping(input.mapping);
    const variantName = input.variantName.trim();
    if (variantName === "" || variantName.length > 100) {
      throw new Error("Mortgage schedule mapping name must contain 1 to 100 characters.");
    }
    const sourceCandidate = stored.preview.mappingCandidates.find((entry) => {
      if (entry.sourceIndex !== input.sourceIndex) return false;
      const candidate = entry.candidate;
      return candidate.periodGrouping === mapping.periodGrouping &&
        JSON.stringify([...candidate.sourceHeaders].map((header) => header.trim()).sort()) ===
          JSON.stringify([...mapping.sourceHeaders].map((header) => header.trim()).sort());
    })?.candidate;
    if (sourceCandidate === undefined) {
      throw new Error("Mortgage schedule mapping does not match the selected source table.");
    }
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null || metadata.household.id !== stored.householdId) {
      throw new Error("Mortgage import context changed after preview.");
    }
    if (stored.preview.target.kind === "existing") {
      const currentRevision = database.getMortgageEvidenceRevision(
        stored.preview.target.loanId,
        stored.householdId
      );
      const currentVersionCount = database.listMortgageEvidenceVersions(
        stored.householdId,
        stored.preview.target.loanId
      ).length;
      if (
        currentRevision !== stored.expectedLoanRevision ||
        currentVersionCount !== stored.expectedVersionNumber
      ) {
        previews.delete(input.previewId);
        throw new Error("Mortgage evidence changed after the mapping preview.");
      }
    }

    const timestamp = now().toISOString();
    const persistedMapping: MortgageBankLayoutMapping = {
      ...mapping,
      id: createId(),
      householdId: stored.householdId,
      variantName,
      createdAtIso: timestamp,
      updatedAtIso: timestamp,
    };
    const expectedSourceHashes = stored.sourceHtml.map(mortgageSourceHash);
    previews.delete(input.previewId);
    beginPreviewRequest(input.previewId);
    try {
      const mappedPreview = await previewFiles({
        requestId: input.previewId,
        filePaths: stored.filePaths,
        target: stored.preview.target,
        attachmentConfirmed: stored.attachmentConfirmed,
      }, {
        sourceIndex: input.sourceIndex,
        mapping: persistedMapping,
        expectedSourceHashes,
      });
      if (
        mappedPreview.reviewState === "unsupported" ||
        !mappedPreview.documents.some((document) =>
          document.role === "schedule" && document.parsedDocument.scheduleRows.length > 0
        )
      ) {
        throw new Error("The schedule mapping did not produce a supported repayment schedule.");
      }
      const refreshed = previews.get(input.previewId);
      if (
        refreshed === undefined ||
        refreshed.expectedLoanRevision !== stored.expectedLoanRevision ||
        refreshed.expectedVersionNumber !== stored.expectedVersionNumber ||
        refreshed.databaseGeneration !== stored.databaseGeneration
      ) {
        throw new Error("Mortgage evidence changed while applying the schedule mapping.");
      }
      database.saveMortgageBankLayoutMapping(persistedMapping);
      return mappedPreview;
    } catch (error) {
      previews.delete(input.previewId);
      previews.set(input.previewId, stored);
      throw error;
    } finally {
      finishPreviewRequest(input.previewId);
    }
  }

  async function addFile(input: {
    readonly previewId: string;
    readonly requestId: string;
    readonly filePath: string;
  }): Promise<MortgageBankImportPreview> {
    await revalidatePreview(input.previewId);
    const stored = previews.get(input.previewId);
    if (stored === undefined || stored.filePaths.length !== 1) {
      throw new Error("Add a second file only to a preview containing one file.");
    }
    let next: MortgageBankImportPreview | undefined;
    try {
      next = await previewFiles({
        requestId: input.requestId,
        filePaths: [stored.filePaths[0]!, input.filePath],
        target: stored.preview.target,
        attachmentConfirmed: false,
      });
      await revalidatePreview(input.previewId);
      if (previews.get(input.previewId) !== stored || !previews.has(next.previewId)) {
        throw new Error("Mortgage import context changed while adding the file.");
      }
      previews.delete(input.previewId);
      return next;
    } catch (error) {
      if (next !== undefined) previews.delete(next.previewId);
      throw error;
    }
  }

  async function revalidatePreview(previewId: string): Promise<void> {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const stored = previews.get(previewId);
    if (stored === undefined) throw new Error("Mortgage import preview was not found or has expired.");
    if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
      previews.delete(previewId);
      throw new Error("Mortgage import context changed after preview.");
    }
    if (stored.filePaths.length !== stored.sourceHtml.length) {
      previews.delete(previewId);
      throw new Error("Mortgage import source context changed after preview.");
    }

    let currentSources: string[];
    try {
      currentSources = await Promise.all(stored.filePaths.map((filePath) =>
        readBoundedMortgageSourceFile(filePath, maxBytesPerFile)
      ));
    } catch (error) {
      previews.delete(previewId);
      throw error;
    }
    if (currentSources.some((source, index) =>
      mortgageSourceHash(source) !== mortgageSourceHash(stored.sourceHtml[index] ?? "")
    )) {
      previews.delete(previewId);
      throw new Error("Mortgage source file changed after preview.");
    }

    if (stored.appliedMapping !== undefined) {
      const currentMapping = database.listMortgageBankLayoutMappings(stored.householdId)
        .find((mapping) => mapping.id === stored.appliedMapping?.id);
      if (
        currentMapping === undefined ||
        JSON.stringify(currentMapping) !== JSON.stringify(stored.appliedMapping)
      ) {
        previews.delete(previewId);
        throw new Error("Mortgage schedule mapping changed after preview.");
      }
    }
    if (stored.preview.target.kind === "existing") {
      const currentRevision = database.getMortgageEvidenceRevision(
        stored.preview.target.loanId,
        stored.householdId
      );
      const currentVersionCount = database.listMortgageEvidenceVersions(
        stored.householdId,
        stored.preview.target.loanId
      ).length;
      if (
        currentRevision !== stored.expectedLoanRevision ||
        currentVersionCount !== stored.expectedVersionNumber
      ) {
        previews.delete(previewId);
        throw new Error("Mortgage evidence changed after preview.");
      }
    }

    const currentScope = getMortgageScheduleAcceptanceScope(
      stored.sourceDocuments,
      stored.preview.validation
    );
    if (
      JSON.stringify(currentScope.acceptedSchedulePeriodKeys) !==
        JSON.stringify(stored.preview.acceptedSchedulePeriodKeys) ||
      JSON.stringify(currentScope.excludedSchedulePeriodKeys) !==
        JSON.stringify(stored.preview.excludedSchedulePeriodKeys) ||
      JSON.stringify(currentScope.missingSchedulePeriodKeys) !==
        JSON.stringify(stored.preview.missingSchedulePeriodKeys) ||
      currentScope.unidentifiedScheduleRowCount !== stored.preview.unidentifiedScheduleRowCount
    ) {
      previews.delete(previewId);
      throw new Error("Mortgage schedule acceptance scope changed after preview.");
    }
  }

  async function assignTarget(input: {
    readonly previewId: string;
    readonly target: MortgageImportTarget;
  }): Promise<MortgageBankImportPreview> {
    await revalidatePreview(input.previewId);
    const stored = previews.get(input.previewId);
    if (stored === undefined) throw new Error("Mortgage import preview was not found or has expired.");
    if (stored.preview.target.kind !== "unassigned") {
      throw new Error("This mortgage import already has a loan. Choose the files again to change it.");
    }
    const metadata = database.loadRuntimeMetadata();
    if (
      metadata === null || metadata.household.id !== stored.householdId ||
      stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)
    ) {
      previews.delete(input.previewId);
      throw new Error("Mortgage import context changed after preview.");
    }
    if (activePreviewRequests.has(input.previewId)) {
      throw new Error("Mortgage loan setup is already in progress.");
    }
    activePreviewRequests.set(input.previewId, new AbortController());
    try {
      const preview = await previewFiles({
        requestId: input.previewId,
        filePaths: stored.filePaths,
        target: input.target,
        attachmentConfirmed: false,
      });
      if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
        previews.delete(input.previewId);
        throw new Error("Mortgage import context changed after preview.");
      }
      return preview;
    } finally {
      finishPreviewRequest(input.previewId);
    }
  }

  function revealAttachmentIdentity(previewId: string): MortgageBankImportPreview {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const stored = previews.get(previewId);
    if (stored === undefined) throw new Error("Mortgage import preview was not found or has expired.");
    if (stored.preview.target.kind === "unassigned") {
      throw new Error("Choose a loan and confirm its missing details before reviewing the attachment.");
    }
    if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
      previews.delete(previewId);
      throw new Error("Mortgage import context changed after preview.");
    }
    if (stored.preview.attachment?.status !== "identity-check-unavailable") {
      throw new Error("Mortgage import preview has no unavailable identity check to reveal.");
    }

    const identityReferenceDisclosure: MortgageIdentityReferenceDisclosure = {
      documents: stored.sourceDocuments.map((document) => ({
        role: document.role,
        references: [
          ...document.parsedDocument.identityEvidence.loanReferenceValues,
          ...(document.parsedDocument.identityEvidence.loanPartReferenceValues ?? []),
          ...(document.parsedDocument.identityEvidence.loanReference === null
            ? []
            : [document.parsedDocument.identityEvidence.loanReference]),
          ...(document.parsedDocument.identityEvidence.loanPartReference === undefined ||
              document.parsedDocument.identityEvidence.loanPartReference === null
            ? []
            : [document.parsedDocument.identityEvidence.loanPartReference]),
        ].filter((reference, index, references) => references.indexOf(reference) === index),
      })),
    };
    const preview = { ...stored.preview, identityReferenceDisclosure };
    previews.set(previewId, { ...stored, preview });
    return preview;
  }

  function confirmAttachmentPreview(
    previewId: string,
    acknowledgeUnavailableIdentity = false
  ): MortgageBankImportPreview {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const stored = previews.get(previewId);
    if (stored === undefined) throw new Error("Mortgage import preview was not found or has expired.");
    if (stored.preview.target.kind === "unassigned") {
      throw new Error("Choose a loan and confirm its missing details before reviewing the attachment.");
    }
    if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
      previews.delete(previewId);
      throw new Error("Mortgage import context changed after preview.");
    }
    const identityCheckUnavailable =
      stored.preview.reviewState === "identity-check-unavailable" &&
      stored.preview.attachment?.status === "identity-check-unavailable";
    const ordinaryConfirmationRequired =
      stored.preview.reviewState === "attachment-confirmation-required" &&
      stored.preview.attachment?.status === "confirmation-required";
    if (!identityCheckUnavailable && !ordinaryConfirmationRequired) {
      throw new Error("Mortgage import preview does not require attachment confirmation.");
    }
    if (
      identityCheckUnavailable &&
      (stored.preview.identityReferenceDisclosure === undefined ||
        !acknowledgeUnavailableIdentity)
    ) {
      throw new Error(
        "Review and acknowledge the unavailable identity check before confirmation."
      );
    }
    if (
      stored.preview.target.kind === "existing" &&
      database.getMortgageEvidenceRevision(
        stored.preview.target.loanId,
        stored.householdId
      ) !== stored.expectedLoanRevision
    ) {
      previews.delete(previewId);
      throw new Error("Loan changed after mortgage evidence preview.");
    }

    const targetIdentity = stored.preview.target.kind === "existing"
      ? currentLoanIdentity(database, stored.householdId, stored.preview.target.loanId)
      : null;
    let reviewState: MortgageBankImportReviewState;
    let documents: MortgageBankImportPreviewDocument[];
    let pairing: MortgageDocumentPairingResult | null;
    let attachment: MortgageDocumentPairingResult | null;
    let validation: MortgageScheduleValidationResult | null;
    let payoffConsistency: MortgagePayoffConsistency = { status: "unverified" };

    if (stored.sourceDocuments.length === 1) {
      const source = stored.sourceDocuments[0];
      if (source === undefined) throw new Error("Mortgage preview source was not found.");
      const singlePreview = source.role === "schedule"
        ? createMortgageSchedulePreview(
            source.parsedDocument,
            targetIdentity?.evidence ?? source.parsedDocument.identityEvidence,
            true
          )
        : createMortgageDetailsPreview(
            source.parsedDocument,
            targetIdentity?.evidence ?? source.parsedDocument.identityEvidence,
            true
          );
      const targetPairing = targetIdentity === null
        ? null
        : assessMortgageTargetAttachment(
            targetIdentity,
            [source.parsedDocument.identityEvidence],
            database.mortgageIdentityFingerprinter,
            true,
            acknowledgeUnavailableIdentity
          );
      reviewState = targetPairing === null
        ? singlePreview.reviewState
        : evidenceReviewState(singlePreview.reviewState, targetPairing);
      documents = [{ role: source.role, parsedDocument: singlePreview.parsedDocument }];
      pairing = null;
      attachment = targetIdentity === null
        ? { status: "confirmed", verification: "explicit-user-attachment" }
        : targetPairing;
      validation = "validation" in singlePreview ? singlePreview.validation : null;
    } else {
      const details = stored.sourceDocuments.find((document) => document.role === "details");
      const schedule = stored.sourceDocuments.find((document) => document.role === "schedule");
      if (details === undefined || schedule === undefined) {
        throw new Error("Mortgage preview source documents could not be paired.");
      }
      const pairPreview = createMortgageDocumentPairPreview(
        details.parsedDocument,
        schedule.parsedDocument,
        true
      );
      const targetPairing = targetIdentity === null
        ? null
        : assessMortgageTargetAttachment(
            targetIdentity,
            [
              details.parsedDocument.identityEvidence,
              schedule.parsedDocument.identityEvidence,
            ],
            database.mortgageIdentityFingerprinter,
            true,
            acknowledgeUnavailableIdentity
          );
      reviewState = targetPairing === null
        ? pairPreview.reviewState
        : evidenceReviewState(pairPreview.reviewState, targetPairing);
      documents = [
        { role: "details", parsedDocument: pairPreview.detailsDocument },
        { role: "schedule", parsedDocument: pairPreview.scheduleDocument },
      ];
      pairing = pairPreview.pairing;
      attachment = targetPairing ?? {
        status: "confirmed",
        verification: "explicit-user-attachment",
      };
      validation = pairPreview.validation;
      payoffConsistency = pairPreview.payoffConsistency;
    }

    const termComparisons = compareMortgageTerms(
      database,
      stored.householdId,
      stored.preview.target,
      stored.sourceDocuments,
      stored.preview.sourceAsOfDateIso,
      true
    );
    const refresh = stored.preview.target.kind === "existing" && targetIdentity !== null
      ? getMortgageRefreshComparison(
          database,
          stored.householdId,
          stored.preview.target.loanId,
          targetIdentity,
          stored.sourceDocuments,
          stored.preview.sourceAsOfDateIso,
          attachment
        )
      : null;
    const preview: MortgageBankImportPreview = {
      ...stored.preview,
      reviewState,
      documents,
      pairing,
      attachment,
      validation,
      ...getMortgageScheduleAcceptanceScope(stored.sourceDocuments, validation),
      payoffConsistency,
      termComparisons,
      ...(refresh === null ? {} : {
        previousAcceptedVersionId: refresh.previousAcceptedVersionId,
        continuityDecisionRequired:
          stored.preview.continuityDecisionRequired || refresh.continuityDecisionRequired,
        refreshComparison: refresh.comparison,
      }),
    };
    previews.set(previewId, { ...stored, preview });
    return preview;
  }

  function acceptPreview(
    previewId: string,
    acceptPartial = false,
    acknowledgeTermDifferences = false,
    requestedContinuityDecision?: MortgageEvidenceContinuityDecision
  ): MortgageEvidenceVersion {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const accepted = acceptedPreviews.get(previewId);
    if (accepted !== undefined) {
      if (accepted.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
        acceptedPreviews.delete(previewId);
        throw new Error("Mortgage import context changed after preview.");
      }
      return accepted.evidence;
    }
    const stored = previews.get(previewId);
    if (stored === undefined) throw new Error("Mortgage import preview was not found or has expired.");
    if (stored.preview.target.kind === "unassigned") {
      throw new Error("Choose a loan and confirm its missing details before accepting the import.");
    }
    if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
      previews.delete(previewId);
      throw new Error("Mortgage import context changed after preview.");
    }
    const isComplete = [
      "schedule-checks-passed",
      "details-checks-passed",
      "paired-schedule-checks-passed",
    ].includes(stored.preview.reviewState);
    if (!isComplete && !(acceptPartial && stored.preview.reviewState === "review-required")) {
      throw new Error("Mortgage import preview is not ready for acceptance.");
    }
    const hasTermDifferences = stored.preview.termComparisons.some((comparison) =>
      comparison.status === "differs"
    );
    if (hasTermDifferences && !acknowledgeTermDifferences) {
      throw new Error("Review and acknowledge imported differences before acceptance.");
    }
    const importedAtIso = stored.preview.importedAtIso;
    const sourceOnlyLoan: SourceOnlyLoanRecord | undefined = stored.sourceOnlyLoanInput === null
      ? undefined
      : {
          ...stored.sourceOnlyLoanInput,
          id: createId(),
          householdId: stored.householdId,
          createdAtIso: importedAtIso,
          responsibilityShareBasisPoints: DEFAULT_HOUSEHOLD_SHARE_BASIS_POINTS,
          recordStatus: "source-only",
        };
    const loanId = stored.preview.loanId ?? sourceOnlyLoan?.id;
    if (loanId === undefined) throw new Error("Mortgage import target was not resolved.");
    const versionInput: MortgageEvidenceVersionInput = {
      id: createId(),
      loanId,
      householdId: stored.householdId,
      sourceAsOfDateIso: stored.preview.sourceAsOfDateIso,
      importedAtIso,
      documents: stored.sourceDocuments.map(({ role, sourceHtml, parsedDocument }) => ({
        role,
        sourceHashSha256: mortgageSourceHash(sourceHtml),
        parserVersion: sourceHtml.startsWith("%PDF-")
          ? "rogaland-mortgage-details-pdf-1"
          : ROGALAND_MORTGAGE_PARSER_VERSION,
        parserLimits: stored.parserLimits,
        parsedDocument,
      })),
      pairing: stored.preview.pairing,
      attachment: stored.preview.attachment ?? {
        status: "confirmed",
        verification: "explicit-user-attachment",
      },
      termComparisons: stored.preview.termComparisons,
      termDifferencesAcknowledged: hasTermDifferences && acknowledgeTermDifferences,
      scheduleValidation: stored.preview.validation,
    };

    try {
      const lifecycleHistory = database.listMortgageEvidenceLifecycleEvents(stored.householdId, loanId);
      const lifecycleState = getMortgageEvidenceLifecycleState(lifecycleHistory, loanId);
      if (
        stored.preview.continuityDecisionRequired &&
        requestedContinuityDecision === undefined
      ) {
        throw new Error("Choose how this mortgage evidence relates to the current accepted version.");
      }
      const continuityDecision: MortgageEvidenceContinuityDecision =
        requestedContinuityDecision === undefined
          ? { kind: "new-baseline" }
          : validateMortgageEvidenceContinuityDecision(
              requestedContinuityDecision,
              loanId,
              new Set([
                ...database.listLoanRecords(stored.householdId).map((loan) => loan.id),
                ...database.listSourceOnlyLoanRecords(stored.householdId)
                  .map((loan) => loan.id),
              ])
            );
      if (
        continuityDecision.kind === "same-loan" &&
        stored.preview.refreshComparison?.status !== "comparable"
      ) {
        throw new Error("Review and start a new evidence baseline when comparable overlap is unavailable.");
      }
      const acceptedScope = getMortgageScheduleAcceptanceScope(
        stored.sourceDocuments,
        stored.preview.validation
      );
      const documentRoles = stored.sourceDocuments.flatMap((document) => {
        if (document.role === "details" && document.parsedDocument.detailsFields.length > 0) {
          return ["details" as const];
        }
        if (
          document.role === "schedule" &&
          acceptedScope.acceptedSchedulePeriodKeys.length > 0
        ) {
          return ["schedule" as const];
        }
        return [];
      });
      if (documentRoles.length === 0) {
        throw new Error("No independently valid mortgage evidence remains to accept.");
      }
      const acceptanceEvent: MortgageEvidenceAcceptanceEvent = {
        kind: "accept",
        id: createId(),
        loanId,
        householdId: stored.householdId,
        versionId: versionInput.id,
        previousVersionId: lifecycleState.selectedVersionId,
        previousAcceptanceEventId: lifecycleState.activeAcceptanceEventId,
        recordedAtIso: getNextLifecycleEventTimestamp(lifecycleHistory, importedAtIso),
        continuityDecision,
        acceptanceScope: {
          documentRoles: [...new Set(documentRoles)],
          schedulePeriodKeys: [...acceptedScope.acceptedSchedulePeriodKeys],
        },
      };
      const result = database.appendMortgageEvidenceVersion(
        versionInput,
        stored.expectedLoanRevision,
        stored.expectedVersionNumber,
        sourceOnlyLoan,
        acceptanceEvent
      );
      while (acceptedPreviews.size >= MAX_MORTGAGE_PREVIEWS) {
        const oldest = acceptedPreviews.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        acceptedPreviews.delete(oldest);
      }
      acceptedPreviews.set(previewId, {
        evidence: result,
        databaseGeneration: stored.databaseGeneration,
        expiresAtMs: currentTime + MORTGAGE_PREVIEW_TTL_MS,
      });
      previews.delete(previewId);
      return result;
    } catch (error) {
      if (error instanceof Error &&
          error.message === "Loan changed after mortgage evidence preview.") {
        previews.delete(previewId);
      }
      throw error;
    }
  }

  function cancelPreview(previewId: string): boolean {
    const activeRequest = activePreviewRequests.get(previewId);
    if (activeRequest !== undefined) {
      activeRequest.abort();
      return true;
    }
    return previews.delete(previewId);
  }

  function previewUndo(loanId: string): MortgageEvidenceUndoPreview {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage import.");
    const householdId = metadata.household.id;
    const history = database.listMortgageEvidenceLifecycleEvents(householdId, loanId);
    const lifecycle = getMortgageEvidenceLifecycleState(history, loanId);
    if (lifecycle.activeAcceptanceEventId === null || lifecycle.selectedVersionId === null) {
      throw new Error("No accepted mortgage evidence version is active for this loan.");
    }

    const acceptance = history.find((event): event is MortgageEvidenceAcceptanceEvent =>
      event.kind === "accept" && event.id === lifecycle.activeAcceptanceEventId
    );
    if (acceptance === undefined) {
      throw new Error("Active mortgage evidence acceptance was not found.");
    }
    const selectedVersion = database.listMortgageEvidenceVersions(householdId, loanId)
      .find((version) => version.id === lifecycle.selectedVersionId);
    if (selectedVersion === undefined) {
      throw new Error("Active mortgage evidence version was not found.");
    }
    const expectedLoanRevision = database.getMortgageEvidenceRevision(loanId, householdId);
    if (expectedLoanRevision === null) {
      throw new Error(`Loan not found for mortgage evidence: ${loanId}`);
    }
    const ledgerSnapshot = database.loadLedgerSnapshotData();

    const previewId = createId();
    const preview: MortgageEvidenceUndoPreview = {
      previewId,
      loanId,
      householdId,
      selectedVersionId: selectedVersion.id,
      restoredVersionId: acceptance.previousVersionId,
      documentRoles: acceptance.acceptanceScope.documentRoles,
      schedulePeriodKeys: acceptance.acceptanceScope.schedulePeriodKeys,
      linkedPayments: getActiveMortgagePaymentDecisions(database.listMortgagePaymentDecisions(householdId))
        .filter((decision) => decision.loanId === loanId)
        .map((decision) => {
          const transaction = database.getTransactionById(decision.transactionId);
          const reversal = decision.action !== "reverse"
            ? null
            : (() => {
                if (decision.reversalOfDecisionId === undefined || decision.reversalTransactionId === undefined) {
                  throw new Error("Mortgage payment reversal decision is incomplete.");
                }
                const reversalTransaction = database.getTransactionById(decision.reversalTransactionId);
                return {
                  reversalOfDecisionId: decision.reversalOfDecisionId,
                  transactionId: decision.reversalTransactionId,
                  bookedTransaction: reversalTransaction === undefined ? null : {
                    bookedAtIso: reversalTransaction.bookedAtIso,
                    amountMinor: reversalTransaction.amountMinor,
                    currencyCode: reversalTransaction.currencyCode ?? null,
                    merchantRaw: reversalTransaction.merchantRaw,
                  },
                };
              })();
          const account = ledgerSnapshot.accounts.find((entry) => entry.id === decision.accountId);
          if (account === undefined) throw new Error("Linked mortgage payment account was not found.");
          return {
            decisionId: decision.id,
            transactionId: decision.transactionId,
            accountId: decision.accountId,
            accountName: account.name,
            periodStartIso: decision.periodStartIso,
            periodEndExclusiveIso: decision.periodEndExclusiveIso,
            bookedTransaction: transaction === undefined ? null : {
              bookedAtIso: transaction.bookedAtIso,
              amountMinor: transaction.amountMinor,
              currencyCode: transaction.currencyCode ?? null,
              merchantRaw: transaction.merchantRaw,
            },
            reversal,
          };
        }),
      conflicts: getMortgageUndoConflicts(
        acceptance,
        history,
        database.listMortgageEvidenceVersions(householdId, loanId),
        database.listLoanChangeEvents(householdId, loanId),
        getActiveMortgageReplacementEffectiveDates(
          database.listMortgageEvidenceLifecycleEvents(householdId),
          loanId
        )
      ),
      protectedRecordCounts: {
        bookedTransactions: ledgerSnapshot.transactions.filter((transaction) =>
          transaction.householdId === householdId
        ).length,
        accountCheckpoints: (ledgerSnapshot.accountBalanceCheckpoints ?? []).filter((checkpoint) =>
          ledgerSnapshot.accounts.some((account) =>
            account.householdId === householdId && account.id === checkpoint.accountId
          )
        ).length,
      },
    };
    while (undoPreviews.size >= MAX_MORTGAGE_PREVIEWS) {
      const oldest = undoPreviews.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      undoPreviews.delete(oldest);
    }
    undoPreviews.set(previewId, {
      preview,
      targetAcceptanceEventId: acceptance.id,
      restoredAcceptanceEventId: acceptance.previousAcceptanceEventId,
      expectedLoanRevision,
      databaseGeneration: options.getDatabaseGeneration?.() ?? 0,
      expiresAtMs: currentTime + MORTGAGE_PREVIEW_TTL_MS,
    });
    return preview;
  }

  function confirmUndo(previewId: string): MortgageEvidenceUndoEvent {
    const currentTime = now().getTime();
    removeExpiredPreviews(currentTime);
    const completed = completedUndoPreviews.get(previewId);
    if (completed !== undefined) {
      if (completed.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
        completedUndoPreviews.delete(previewId);
        throw new Error("Mortgage import context changed after undo preview.");
      }
      return completed.event;
    }

    const stored = undoPreviews.get(previewId);
    if (stored === undefined) {
      throw new Error("Mortgage evidence undo preview was not found or has expired.");
    }
    if (stored.databaseGeneration !== (options.getDatabaseGeneration?.() ?? 0)) {
      undoPreviews.delete(previewId);
      throw new Error("Mortgage import context changed after undo preview.");
    }
    const history = database.listMortgageEvidenceLifecycleEvents(
      stored.preview.householdId,
      stored.preview.loanId
    );
    const event: MortgageEvidenceUndoEvent = {
      kind: "undo",
      id: createId(),
      loanId: stored.preview.loanId,
      householdId: stored.preview.householdId,
      targetAcceptanceEventId: stored.targetAcceptanceEventId,
      restoredVersionId: stored.preview.restoredVersionId,
      restoredAcceptanceEventId: stored.restoredAcceptanceEventId,
      recordedAtIso: getNextLifecycleEventTimestamp(history, now().toISOString()),
    };

    try {
      const result = database.undoMortgageEvidenceVersion(event, stored.expectedLoanRevision);
      while (completedUndoPreviews.size >= MAX_MORTGAGE_PREVIEWS) {
        const oldest = completedUndoPreviews.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        completedUndoPreviews.delete(oldest);
      }
      completedUndoPreviews.set(previewId, {
        event: result,
        databaseGeneration: stored.databaseGeneration,
        expiresAtMs: currentTime + MORTGAGE_PREVIEW_TTL_MS,
      });
      undoPreviews.delete(previewId);
      return result;
    } catch (error) {
      if (error instanceof Error && error.message === "Mortgage evidence changed after undo preview.") {
        undoPreviews.delete(previewId);
      }
      throw error;
    }
  }

  function cancelUndoPreview(previewId: string): boolean {
    return undoPreviews.delete(previewId);
  }

  function getCurrentPeriodReconciliationCandidate(
    householdId: string,
    input: MortgageEvidencePeriodReconciliationRequest
  ): MortgageEvidencePeriodReconciliationCandidate | undefined {
    const history = database.listMortgageEvidenceLifecycleEvents(householdId, input.loanId);
    const lifecycle = getMortgageEvidenceLifecycleState(history, input.loanId);
    if (lifecycle.selectedVersionId !== input.sourceVersionId) return undefined;
    const acceptance = history.find((event): event is MortgageEvidenceAcceptanceEvent =>
      event.kind === "accept" && event.id === lifecycle.activeAcceptanceEventId
    );
    const version = database.listMortgageEvidenceVersions(householdId, input.loanId)
      .find((entry) => entry.id === input.sourceVersionId);
    if (acceptance === undefined || version === undefined) return undefined;

    return getMortgageSchedulePeriodReconciliationCandidates(
      version,
      acceptance,
      getEffectiveLoanChangeRecords(database.listLoanChangeEvents(householdId, input.loanId)),
      getActiveMortgageReplacementEffectiveDates(
        database.listMortgageEvidenceLifecycleEvents(householdId),
        input.loanId
      ),
      history.filter((event): event is MortgageEvidencePeriodReconciliationEvent =>
        event.kind === "period-reconciled"
      )
    ).find((candidate) =>
      candidate.schedulePeriodKey === input.schedulePeriodKey &&
      candidate.sourceVersionId === input.sourceVersionId &&
      candidate.changeRevision === input.changeRevision
    );
  }

  function reconcileInvalidatedPeriod(
    input: MortgageEvidencePeriodReconciliationRequest
  ): MortgageEvidencePeriodReconciliationEvent {
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage import.");
    const householdId = metadata.household.id;
    const expectedLoanRevision = database.getMortgageEvidenceRevision(input.loanId, householdId);
    if (expectedLoanRevision === null ||
        getCurrentPeriodReconciliationCandidate(householdId, input) === undefined) {
      throw new Error("Mortgage period changed or is not eligible for explicit reconciliation.");
    }

    const history = database.listMortgageEvidenceLifecycleEvents(householdId, input.loanId);
    const event: MortgageEvidencePeriodReconciliationEvent = {
      kind: "period-reconciled",
      id: createId(),
      loanId: input.loanId,
      householdId,
      sourceVersionId: input.sourceVersionId,
      schedulePeriodKey: input.schedulePeriodKey,
      changeRevision: input.changeRevision,
      recordedAtIso: getNextLifecycleEventTimestamp(history, now().toISOString()),
    };
    return database.appendMortgageEvidencePeriodReconciliationEvent(
      event,
      expectedLoanRevision,
      () => {
        if (getCurrentPeriodReconciliationCandidate(householdId, input) === undefined) {
          throw new Error("Mortgage period changed or is not eligible for explicit reconciliation.");
        }
      }
    );
  }

  function reviewedTermsRevision(loanRevision: string, version: MortgageEvidenceVersion): string {
    return createHash("sha256").update(JSON.stringify({ loanRevision, version })).digest("hex");
  }

  function saveReviewedTerms(input: SaveReviewedMortgageTermsRequest): void {
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage import.");
    if (!Array.isArray(input.fields) || input.fields.some((field) =>
      field !== "originalPrincipalMinor" && field !== "nominalAnnualRateBasisPoints"
    )) throw new Error("Select supported mortgage fields.");
    const householdId = metadata.household.id;
    const revision = database.getMortgageEvidenceRevision(input.loanId, householdId);
    const loan = database.listSourceOnlyLoanRecords(householdId).find((candidate) => candidate.id === input.loanId);
    const history = database.listMortgageEvidenceLifecycleEvents(householdId, input.loanId);
    if (revision === null || loan === undefined ||
        getMortgageEvidenceLifecycleState(history, input.loanId).selectedVersionId !== input.sourceVersionId) {
      throw new Error("Loan or selected mortgage source changed; review it again.");
    }
    const version = database.listMortgageEvidenceVersions(householdId, input.loanId)
      .find((candidate) => candidate.id === input.sourceVersionId);
    if (version === undefined || reviewedTermsRevision(revision, version) !== input.expectedReviewRevision) {
      throw new Error("Loan evidence changed; review the source again.");
    }
    const details = version?.documents.filter((document) => document.role === "details") ?? [];
    if (details.length !== 1 || details[0]?.parsedDocument.parseStatus === "unsupported" ||
        details[0]?.parsedDocument.identityEvidence.conflicts.length !== 0 ||
        (details[0]?.parsedDocument.identityEvidence.currencyCode != null &&
          details[0].parsedDocument.identityEvidence.currencyCode !== loan.currencyCode)) {
      throw new Error("The loan details source is unavailable or conflicts with this loan.");
    }
    const terms = selectReviewedMortgageTerms(details[0]!.parsedDocument.detailsFields, version.id, input.fields);
    database.saveReviewedMortgageTerms(householdId, input.loanId, revision, terms, () => {
      const currentVersion = database.listMortgageEvidenceVersions(householdId, input.loanId)
        .find((candidate) => candidate.id === input.sourceVersionId);
      if (currentVersion === undefined ||
          reviewedTermsRevision(revision, currentVersion) !== input.expectedReviewRevision) {
        throw new Error("Loan evidence changed; review the source again.");
      }
    });
  }

  function listEvidenceSummaries(): MortgageEvidenceAcceptanceSummary[] {
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage import.");
    const householdId = metadata.household.id;
    const versions = database.listMortgageEvidenceVersions(householdId);
    const sourceOnlyLoanIds = new Set(database.listSourceOnlyLoanRecords(householdId).map((loan) => loan.id));
    const householdLifecycleEvents =
      database.listMortgageEvidenceLifecycleEvents(householdId);
    const acceptanceEventsByLoan = new Map<string, MortgageEvidenceAcceptanceEvent[]>();
    const lifecycleStatesByLoan = new Map<
      string,
      ReturnType<typeof getMortgageEvidenceLifecycleState>
    >();
    const effectiveChangesByLoan = new Map<
      string,
      ReturnType<typeof getEffectiveLoanChangeRecords>
    >();
    for (const version of versions) {
      if (!acceptanceEventsByLoan.has(version.loanId)) {
        const history = database.listMortgageEvidenceLifecycleEvents(householdId, version.loanId);
        acceptanceEventsByLoan.set(
          version.loanId,
          history.filter((event): event is MortgageEvidenceAcceptanceEvent =>
            event.kind === "accept"
          )
        );
        lifecycleStatesByLoan.set(
          version.loanId,
          getMortgageEvidenceLifecycleState(history, version.loanId)
        );
      }
      if (!effectiveChangesByLoan.has(version.loanId)) {
        effectiveChangesByLoan.set(
          version.loanId,
          getEffectiveLoanChangeRecords(
            database.listLoanChangeEvents(householdId, version.loanId)
          )
        );
      }
    }

    return versions.map((version) => {
      const acceptanceEvents = acceptanceEventsByLoan.get(version.loanId);
      const effectiveChanges = effectiveChangesByLoan.get(version.loanId);
      const lifecycleState = lifecycleStatesByLoan.get(version.loanId);
      if (
        acceptanceEvents === undefined ||
        effectiveChanges === undefined ||
        lifecycleState === undefined
      ) {
        throw new Error("Mortgage evidence lifecycle history was not loaded.");
      }
      const acceptance = acceptanceEvents.find((event) => event.versionId === version.id);
      const reconciliationEvents = householdLifecycleEvents.filter(
        (event): event is MortgageEvidencePeriodReconciliationEvent =>
          event.loanId === version.loanId && event.kind === "period-reconciled"
      );
      const replacementEffectiveDateIsos = getActiveMortgageReplacementEffectiveDates(
        householdLifecycleEvents,
        version.loanId
      );
      const invalidatedSchedulePeriodKeys = acceptance === undefined
        ? []
        : getInvalidatedMortgageSchedulePeriodKeys(
            version,
            acceptance,
            effectiveChanges,
            replacementEffectiveDateIsos,
            reconciliationEvents
          );
      const activeAcceptance = lifecycleState.selectedVersionId !== version.id
        ? undefined
        : acceptanceEvents.find((event) => event.id === lifecycleState.activeAcceptanceEventId);
      const reconciliationCandidates = activeAcceptance === undefined
        ? []
        : getMortgageSchedulePeriodReconciliationCandidates(
            version,
            activeAcceptance,
            effectiveChanges,
            replacementEffectiveDateIsos,
            reconciliationEvents
          );
      const retiredSchedulePeriodKeys = acceptance === undefined
        ? []
        : getRetiredMortgageSchedulePeriodKeys(
            version, acceptance, effectiveChanges, replacementEffectiveDateIsos
          );
      const summary = createMortgageEvidenceAcceptanceSummary(
        version,
        invalidatedSchedulePeriodKeys,
        lifecycleState.selectedVersionId === version.id,
        reconciliationCandidates,
        retiredSchedulePeriodKeys
      );
      if (!summary.isActive || !sourceOnlyLoanIds.has(version.loanId)) return summary;
      const revision = database.getMortgageEvidenceRevision(version.loanId, householdId);
      if (revision === null) throw new Error("Mortgage evidence loan was not found.");
      return { ...summary, reviewedTermsRevision: reviewedTermsRevision(revision, version) };
    });
  }

  return {
    beginPreviewRequest,
    finishPreviewRequest,
    previewFiles,
    addFile,
    assignTarget,
    revealAttachmentIdentity,
    confirmAttachmentPreview,
    acceptPreview,
    cancelPreview,
    reconcileInvalidatedPeriod,
    previewUndo,
    confirmUndo,
    cancelUndoPreview,
    listEvidenceSummaries,
    saveReviewedTerms,
    applyScheduleMapping,
    revalidatePreview,
  };
}

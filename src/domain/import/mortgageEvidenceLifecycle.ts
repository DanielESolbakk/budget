import type {
  MortgageEvidenceAcceptanceEvent,
  MortgageEvidenceContinuityDecision,
  MortgageEvidenceLifecycleEvent,
  MortgageEvidenceUndoConflict,
  MortgageEvidenceVersion,
  MortgageScheduleRowEvidence,
} from "../../shared/mortgageBankEvidence.js";
import { isIsoCalendarDate } from "../date/calendarDate.js";
import type { LoanChangeHistoryEntry } from "../types.js";
import { getEffectiveLoanChangeRecords, getLoanChangeAffectedPeriodIndices } from "../loanChangeEvents.js";

export function areMortgageEvidenceContinuityDecisionsEquivalent(
  left: MortgageEvidenceContinuityDecision,
  right: MortgageEvidenceContinuityDecision
): boolean {
  if (
    (left.kind === "new-baseline" || left.kind === "same-loan") &&
    (right.kind === "new-baseline" || right.kind === "same-loan")
  ) {
    return true;
  }
  if (left.kind === "replacement" && right.kind === "replacement") {
    return left.replacedLoanId === right.replacedLoanId &&
      left.effectiveDateIso === right.effectiveDateIso;
  }
  if (left.kind === "additional-borrowing" && right.kind === "additional-borrowing") {
    return left.relatedLoanId === right.relatedLoanId;
  }
  return false;
}

export function validateMortgageEvidenceContinuityDecision(
  decision: MortgageEvidenceContinuityDecision,
  loanId: string,
  availableLoanIds: ReadonlySet<string>
): MortgageEvidenceContinuityDecision {
  if (decision.kind === "new-baseline" || decision.kind === "same-loan") return decision;
  if (decision.kind === "replacement") {
    if (
      decision.replacedLoanId === loanId ||
      !availableLoanIds.has(decision.replacedLoanId) ||
      !isIsoCalendarDate(decision.effectiveDateIso)
    ) {
      throw new Error("Choose an existing loan to replace and a valid effective date.");
    }
    return decision;
  }
  if (decision.relatedLoanId === loanId || !availableLoanIds.has(decision.relatedLoanId)) {
    throw new Error("Choose a different existing loan for additional borrowing.");
  }
  return decision;
}

export function mortgageSchedulePeriodKey(row: MortgageScheduleRowEvidence): string | null {
  if (row.period.granularity === "monthly") {
    return `${row.period.year}-${String(row.period.month).padStart(2, "0")}`;
  }
  if (row.period.granularity === "annual") return String(row.period.year);
  return null;
}

export function getInvalidatedMortgageSchedulePeriodKeys(
  version: MortgageEvidenceVersion,
  acceptance: MortgageEvidenceAcceptanceEvent,
  changes: ReadonlyArray<ReturnType<typeof getEffectiveLoanChangeRecords>[number]>,
  replacementEffectiveDateIsos: readonly string[] = []
): string[] {
  const acceptedPeriodKeys = new Set(acceptance.acceptanceScope.schedulePeriodKeys);
  const invalidatedPeriodKeys = new Set<string>();
  const scheduleRows = version.documents
    .filter((document) => document.role === "schedule")
    .flatMap((document) => document.parsedDocument.scheduleRows);

  for (const change of changes) {
    for (const row of scheduleRows) {
      const periodKey = mortgageSchedulePeriodKey(row);
      if (periodKey === null || !acceptedPeriodKeys.has(periodKey)) continue;
      const affected = getLoanChangeAffectedPeriodIndices([row.period], change.effectiveDateIso);
      if (affected.affectedPeriodIndices.includes(0)) invalidatedPeriodKeys.add(periodKey);
    }
  }
  for (const effectiveDateIso of replacementEffectiveDateIsos) {
    for (const row of scheduleRows) {
      const periodKey = mortgageSchedulePeriodKey(row);
      if (periodKey === null || !acceptedPeriodKeys.has(periodKey)) continue;
      const affected = getLoanChangeAffectedPeriodIndices([row.period], effectiveDateIso);
      if (affected.affectedPeriodIndices.includes(0)) invalidatedPeriodKeys.add(periodKey);
    }
  }
  return [...invalidatedPeriodKeys].sort((left, right) => left.localeCompare(right));
}

export function getMortgageUndoConflicts(
  acceptance: MortgageEvidenceAcceptanceEvent,
  history: readonly MortgageEvidenceLifecycleEvent[],
  versions: readonly MortgageEvidenceVersion[],
  changes: readonly LoanChangeHistoryEntry[],
  replacementEffectiveDateIsos: readonly string[] = []
): MortgageEvidenceUndoConflict[] {
  const effectiveChanges = getEffectiveLoanChangeRecords(changes);
  const conflicts: MortgageEvidenceUndoConflict[] = effectiveChanges
    .filter((change) => change.recordedAtIso >= acceptance.recordedAtIso)
    .map((change) => ({
      kind: "loan-change",
      eventId: change.id,
      effectiveDateIso: change.effectiveDateIso,
    }));
  if (acceptance.previousVersionId !== null) {
    const predecessor = versions.find((version) => version.id === acceptance.previousVersionId);
    const predecessorAcceptance = history.find(
      (event): event is MortgageEvidenceAcceptanceEvent =>
        event.kind === "accept" && event.id === acceptance.previousAcceptanceEventId
    );
    if (predecessor === undefined || predecessorAcceptance === undefined ||
        predecessorAcceptance.versionId !== predecessor.id) {
      throw new Error("Previous mortgage evidence and its acceptance were not found.");
    }
    const periodKeys = getInvalidatedMortgageSchedulePeriodKeys(
      predecessor,
      predecessorAcceptance,
      effectiveChanges,
      replacementEffectiveDateIsos
    );
    if (periodKeys.length > 0) conflicts.push({ kind: "predecessor-invalid", periodKeys });
  }
  return conflicts;
}

export interface MortgageEvidenceLifecycleState {
  readonly selectedVersionId: string | null;
  readonly activeAcceptanceEventId: string | null;
  readonly undoneAcceptanceEventIds: readonly string[];
}

export function getMortgageEvidenceLifecycleState(
  events: readonly MortgageEvidenceLifecycleEvent[],
  loanId: string
): MortgageEvidenceLifecycleState {
  const orderedEvents = events
    .filter((event) => event.loanId === loanId)
    .sort((left, right) =>
      left.recordedAtIso.localeCompare(right.recordedAtIso) || left.id.localeCompare(right.id)
    );
  const acceptanceEvents = new Map(
    orderedEvents
      .filter((event) => event.kind === "accept")
      .map((event) => [event.id, event])
  );
  const undoneAcceptanceEventIds: string[] = [];
  let selectedVersionId: string | null = null;
  let activeAcceptanceEventId: string | null = null;

  for (const event of orderedEvents) {
    if (event.kind === "accept") {
      if (
        event.previousVersionId !== selectedVersionId ||
        event.previousAcceptanceEventId !== activeAcceptanceEventId
      ) {
        continue;
      }
      if (event.retainedSeparately === true) continue;
      selectedVersionId = event.versionId;
      activeAcceptanceEventId = event.id;
      continue;
    }

    if (
      event.targetAcceptanceEventId !== activeAcceptanceEventId ||
      undoneAcceptanceEventIds.includes(event.targetAcceptanceEventId)
    ) {
      continue;
    }
    const acceptance = acceptanceEvents.get(event.targetAcceptanceEventId);
    if (
      acceptance === undefined ||
      acceptance.previousVersionId !== event.restoredVersionId ||
      acceptance.previousAcceptanceEventId !== event.restoredAcceptanceEventId
    ) {
      continue;
    }
    selectedVersionId = event.restoredVersionId;
    activeAcceptanceEventId = event.restoredAcceptanceEventId;
    undoneAcceptanceEventIds.push(event.targetAcceptanceEventId);
  }

  return {
    selectedVersionId,
    activeAcceptanceEventId,
    undoneAcceptanceEventIds,
  };
}

export function getActiveMortgageReplacementEffectiveDates(
  events: readonly MortgageEvidenceLifecycleEvent[],
  replacedLoanId: string
): string[] {
  const eventsByLoan = new Map<string, MortgageEvidenceLifecycleEvent[]>();
  for (const event of events) {
    const loanEvents = eventsByLoan.get(event.loanId) ?? [];
    loanEvents.push(event);
    eventsByLoan.set(event.loanId, loanEvents);
  }

  const dates = new Set<string>();
  for (const [loanId, loanEvents] of eventsByLoan) {
    const state = getMortgageEvidenceLifecycleState(loanEvents, loanId);
    const activeAcceptance = loanEvents.find(
      (event): event is MortgageEvidenceAcceptanceEvent =>
        event.kind === "accept" && event.id === state.activeAcceptanceEventId
    );
    if (
      activeAcceptance?.continuityDecision.kind === "replacement" &&
      activeAcceptance.continuityDecision.replacedLoanId === replacedLoanId
    ) {
      dates.add(activeAcceptance.continuityDecision.effectiveDateIso);
    }
  }
  return [...dates].sort((left, right) => left.localeCompare(right));
}

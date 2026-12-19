import type {
  MortgageEvidenceAcceptanceEvent,
  MortgageEvidenceContinuityDecision,
  MortgageEvidenceLifecycleEvent,
  MortgageEvidencePeriodReconciliationCandidate,
  MortgageEvidencePeriodReconciliationEvent,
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

function getMortgageSchedulePeriodInvalidations(
  version: MortgageEvidenceVersion,
  acceptance: MortgageEvidenceAcceptanceEvent,
  changes: ReadonlyArray<ReturnType<typeof getEffectiveLoanChangeRecords>[number]>,
  replacementEffectiveDateIsos: readonly string[]
): Array<{
  schedulePeriodKey: string;
  changeRevision: string;
  canReconcile: boolean;
  retired: boolean;
}> {
  const acceptedPeriodKeys = new Set(acceptance.acceptanceScope.schedulePeriodKeys);
  const invalidations = new Map<string, {
    schedulePeriodKey: string;
    changeRevision: string;
    canReconcile: boolean;
    retired: boolean;
  }>();
  const scheduleRows = version.documents
    .filter((document) => document.role === "schedule")
    .flatMap((document) => document.parsedDocument.scheduleRows);

  for (const row of scheduleRows) {
    const schedulePeriodKey = mortgageSchedulePeriodKey(row);
    if (schedulePeriodKey === null || !acceptedPeriodKeys.has(schedulePeriodKey)) continue;
    const period = [row.period];
    const affectingChanges = changes.filter((change) =>
      getLoanChangeAffectedPeriodIndices(period, change.effectiveDateIso).affectedPeriodIndices.includes(0)
    );
    const affectingReplacementDates = replacementEffectiveDateIsos.filter((date) =>
      getLoanChangeAffectedPeriodIndices(period, date).affectedPeriodIndices.includes(0)
    ).sort((left, right) => left.localeCompare(right));
    if (affectingChanges.length === 0 && affectingReplacementDates.length === 0) continue;

    const changeRevision = JSON.stringify({
      sourceVersionId: version.id,
      acceptanceEventId: acceptance.id,
      schedulePeriodKey,
      changes: affectingChanges.map((change) => ({
        id: change.id,
        effectiveDateIso: change.effectiveDateIso,
      })),
      replacementEffectiveDateIsos: affectingReplacementDates,
    });
    const sourceDate = version.sourceAsOfDateIso;
    const closureDates = [
      ...affectingChanges
        .filter((change) => change.change.kind === "early-payoff" || change.change.kind === "refinancing")
        .map((change) => change.effectiveDateIso),
      ...affectingReplacementDates,
    ];
    const periodStartIso = row.period.granularity === "monthly"
      ? `${schedulePeriodKey}-01`
      : `${schedulePeriodKey}-01-01`;
    const retired = closureDates.some((date) => date <= periodStartIso);
    const canReconcile = closureDates.length === 0 && sourceDate !== null &&
      affectingChanges.every((change) => sourceDate > change.effectiveDateIso) &&
      affectingReplacementDates.every((date) => sourceDate > date);
    invalidations.set(schedulePeriodKey, { schedulePeriodKey, changeRevision, canReconcile, retired });
  }
  return [...invalidations.values()].sort((left, right) =>
    left.schedulePeriodKey.localeCompare(right.schedulePeriodKey)
  );
}

function isMortgageSchedulePeriodReconciled(
  invalidation: { readonly schedulePeriodKey: string; readonly changeRevision: string },
  version: MortgageEvidenceVersion,
  reconciliations: readonly MortgageEvidencePeriodReconciliationEvent[]
): boolean {
  return reconciliations.some((event) =>
    event.sourceVersionId === version.id &&
    event.schedulePeriodKey === invalidation.schedulePeriodKey &&
    event.changeRevision === invalidation.changeRevision
  );
}

export function getMortgageSchedulePeriodReconciliationCandidates(
  version: MortgageEvidenceVersion,
  acceptance: MortgageEvidenceAcceptanceEvent,
  changes: ReadonlyArray<ReturnType<typeof getEffectiveLoanChangeRecords>[number]>,
  replacementEffectiveDateIsos: readonly string[] = [],
  reconciliations: readonly MortgageEvidencePeriodReconciliationEvent[] = []
): MortgageEvidencePeriodReconciliationCandidate[] {
  return getMortgageSchedulePeriodInvalidations(
    version, acceptance, changes, replacementEffectiveDateIsos
  ).filter((invalidation) =>
    invalidation.canReconcile &&
    !isMortgageSchedulePeriodReconciled(invalidation, version, reconciliations)
  ).map((invalidation) => ({
    schedulePeriodKey: invalidation.schedulePeriodKey,
    sourceVersionId: version.id,
    changeRevision: invalidation.changeRevision,
  }));
}

export function getInvalidatedMortgageSchedulePeriodKeys(
  version: MortgageEvidenceVersion,
  acceptance: MortgageEvidenceAcceptanceEvent,
  changes: ReadonlyArray<ReturnType<typeof getEffectiveLoanChangeRecords>[number]>,
  replacementEffectiveDateIsos: readonly string[] = [],
  reconciliations: readonly MortgageEvidencePeriodReconciliationEvent[] = []
): string[] {
  return getMortgageSchedulePeriodInvalidations(
    version, acceptance, changes, replacementEffectiveDateIsos
  ).filter((invalidation) =>
    !invalidation.retired &&
    (!invalidation.canReconcile || !isMortgageSchedulePeriodReconciled(invalidation, version, reconciliations))
  ).map((invalidation) => invalidation.schedulePeriodKey);
}

export function getRetiredMortgageSchedulePeriodKeys(
  version: MortgageEvidenceVersion,
  acceptance: MortgageEvidenceAcceptanceEvent,
  changes: ReadonlyArray<ReturnType<typeof getEffectiveLoanChangeRecords>[number]>,
  replacementEffectiveDateIsos: readonly string[] = []
): string[] {
  return getMortgageSchedulePeriodInvalidations(
    version, acceptance, changes, replacementEffectiveDateIsos
  ).filter((invalidation) => invalidation.retired)
    .map((invalidation) => invalidation.schedulePeriodKey);
}

export function getMortgageUndoConflicts(
  acceptance: MortgageEvidenceAcceptanceEvent,
  history: readonly MortgageEvidenceLifecycleEvent[],
  versions: readonly MortgageEvidenceVersion[],
  changes: readonly LoanChangeHistoryEntry[],
  replacementEffectiveDateIsos: readonly string[] = [],
  householdHistory: readonly MortgageEvidenceLifecycleEvent[] = history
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
      replacementEffectiveDateIsos,
      history.filter((event): event is MortgageEvidencePeriodReconciliationEvent =>
        event.kind === "period-reconciled"
      )
    );
    if (periodKeys.length > 0) conflicts.push({ kind: "predecessor-invalid", periodKeys });
  }
  const acceptances = new Map(householdHistory
    .filter((event): event is MortgageEvidenceAcceptanceEvent => event.kind === "accept")
    .map((event) => [event.id, event]));
  const currentReplacement = getReplacementDecision(acceptance, acceptances);
  const predecessor = acceptance.previousAcceptanceEventId === null
    ? undefined : acceptances.get(acceptance.previousAcceptanceEventId);
  const previousReplacement = predecessor === undefined
    ? undefined : getReplacementDecision(predecessor, acceptances);
  const replacementChanges = currentReplacement === undefined
    ? previousReplacement !== undefined
    : previousReplacement === undefined ||
      !areMortgageEvidenceContinuityDecisionsEquivalent(currentReplacement, previousReplacement);
  if (replacementChanges) {
    for (const replacement of getActiveMortgageReplacements(householdHistory)) {
      if (replacement.decision.replacedLoanId === acceptance.loanId) {
        conflicts.push({ kind: "dependent-replacement", loanId: replacement.loanId });
      }
    }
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

    if (event.kind !== "undo") continue;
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

type ReplacementDecision = Extract<MortgageEvidenceContinuityDecision, { kind: "replacement" }>;

function getReplacementDecision(
  acceptance: MortgageEvidenceAcceptanceEvent,
  acceptances: ReadonlyMap<string, MortgageEvidenceAcceptanceEvent>
): ReplacementDecision | undefined {
  let current = acceptance;
  const visited = new Set<string>();
  while (current.continuityDecision.kind === "same-loan") {
    if (visited.has(current.id)) throw new Error("Mortgage evidence acceptance history contains a cycle.");
    visited.add(current.id);
    if (current.previousAcceptanceEventId === null) return undefined;
    const previous = acceptances.get(current.previousAcceptanceEventId);
    if (previous === undefined || previous.loanId !== current.loanId) {
      throw new Error("Previous mortgage evidence acceptance was not found.");
    }
    current = previous;
  }
  return current.continuityDecision.kind === "replacement" ? current.continuityDecision : undefined;
}

function getActiveMortgageReplacements(
  events: readonly MortgageEvidenceLifecycleEvent[]
): Array<{ loanId: string; decision: ReplacementDecision }> {
  const eventsByLoan = new Map<string, MortgageEvidenceLifecycleEvent[]>();
  for (const event of events) {
    const loanEvents = eventsByLoan.get(event.loanId) ?? [];
    loanEvents.push(event);
    eventsByLoan.set(event.loanId, loanEvents);
  }

  const replacements: Array<{ loanId: string; decision: ReplacementDecision }> = [];
  for (const [loanId, loanEvents] of eventsByLoan) {
    const state = getMortgageEvidenceLifecycleState(loanEvents, loanId);
    const acceptances = new Map(loanEvents
      .filter((event): event is MortgageEvidenceAcceptanceEvent => event.kind === "accept")
      .map((event) => [event.id, event]));
    const activeAcceptance = state.activeAcceptanceEventId === null
      ? undefined : acceptances.get(state.activeAcceptanceEventId);
    if (activeAcceptance === undefined) continue;
    const decision = getReplacementDecision(activeAcceptance, acceptances);
    if (decision !== undefined) replacements.push({ loanId, decision });
  }
  return replacements;
}

export function getActiveMortgageReplacementEffectiveDates(
  events: readonly MortgageEvidenceLifecycleEvent[],
  replacedLoanId: string
): string[] {
  const dates = new Set(getActiveMortgageReplacements(events)
    .filter(({ decision }) => decision.replacedLoanId === replacedLoanId)
    .map(({ decision }) => decision.effectiveDateIso));
  return [...dates].sort((left, right) => left.localeCompare(right));
}

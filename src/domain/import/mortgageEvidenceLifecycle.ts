import type { MortgageEvidenceLifecycleEvent } from "../../shared/mortgageBankEvidence.js";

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

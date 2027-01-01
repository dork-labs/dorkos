/**
 * The permission gate for a call a connected app may be behind: the owner's connected-app rows
 * first (`core/prompts/app-row-decision.ts`), then {@link resolveCallPermission}.
 *
 * @module services/core/capabilities/approval-card/app-row-gate
 */
import type { AppRowChoice, AppRowKind } from '@dorkos/shared/permissions';
import {
  appRowDecision,
  permissionGateSources,
  resolveCallPermission,
  takeHandedOnRowCall,
  type CallPermission,
} from '../permission-enforcement.js';

export { connectorGateFacts } from '../permission-enforcement.js';

/** What each row is called in a sentence an agent reads. */
const ROW_WORDS: Record<AppRowKind, string> = {
  read: 'Reading from',
  change: 'Adding to or changing',
  send: 'Sending or sharing from',
  delete: 'Deleting from',
  spend: 'Spending money in',
};

/** An Ask that reads as a built-in one, so its card offers no "Always allow" for every app. */
const ROW_ASK: CallPermission = Object.freeze({
  area: 'connections',
  state: 'ask',
  source: 'always-asks',
  layer: 'floor',
  appRowAsks: true,
});

/** The sentence an agent reads for a Blocked row. */
function blockedRowSentence(by: AppRowChoice): string {
  return (
    `${ROW_WORDS[by.kind]} this connected app is blocked for this agent, so nothing ran. ` +
    'The person can change it in Settings, under Permissions.'
  );
}

/**
 * The permission for one call, the connected-app rows first.
 *
 * An Allowed that still has to wait is left to {@link resolveCallPermission}: the wait comes before
 * the gate, so a call that reaches it here never started one, and keeps its card.
 *
 * @param request - What {@link resolveCallPermission} takes.
 * @param approvalToken - The approval the call brings. A card was shown for it, so the person's
 *   answer decides the call, whatever the rows were changed to since. Blocked still refuses.
 */
export async function resolveCallWithAppRows(
  request: Parameters<typeof resolveCallPermission>[0],
  approvalToken?: string
): Promise<CallPermission | null> {
  const decision = await appRowDecision(request, permissionGateSources());
  const nobodyAsked = takeHandedOnRowCall(request);
  const cardShown = request.appRows !== undefined && approvalToken !== undefined;
  const byToday = async (): Promise<CallPermission | null> => {
    const today = await resolveCallPermission(request);
    // The runtime showed no card because a row decided this call, and none lets it run here.
    if ((!nobodyAsked && !cardShown) || today?.state === 'blocked') return today;
    return today?.state === 'ask' ? { ...today, appRowAsks: true } : ROW_ASK;
  };
  switch (decision.outcome) {
    case 'today':
      return byToday();
    case 'unreadable':
      return {
        area: 'connections',
        state: 'blocked',
        source: 'default-action',
        layer: 'default',
        unreadable: true,
      };
    case 'blocked':
      return {
        ...savedBy(decision.by),
        state: 'blocked',
        keeperRefusal: blockedRowSentence(decision.by),
      };
    case 'ask':
      return ROW_ASK;
    case 'allowed':
      if (decision.waits) return byToday();
      if (cardShown) return ROW_ASK;
      return { ...savedBy(decision.by[0]!), state: 'allowed', appRowAllows: true };
  }
}

/** Where a saved row's answer came from, in the gate's own words. */
function savedBy(by: AppRowChoice): Omit<CallPermission, 'state'> {
  return by.savedFor === 'agent'
    ? { area: 'connections', source: 'agent-action', layer: 'agent', actionLevel: true }
    : { area: 'connections', source: 'default-action', layer: 'default', actionLevel: true };
}

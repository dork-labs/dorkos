/**
 * Name the action an approval is about, for its card and its answer records:
 * a registered capability by its title (found by its own id, or by the old
 * tool name it is gated by, C9a), else one of the asks that are not
 * capabilities anyone can invoke. Without this a card shows the raw id.
 *
 * @module startup/describe-approval-capability
 */
import type { CapabilityRegistry } from '../services/core/capabilities/index.js';
import { capabilityByActionId } from '../services/core/capabilities/declarations/gate-action.js';
import { describeAgentRaiseCapability } from '../services/core/approvals/agent-raise/agent-raise-cards.js';
import { setSettableActionLookup } from '../services/core/approvals/always-offered.js';
import { permissionActions } from '../services/core/permissions/index.js';
import { describeComputerAskCapability } from '../services/core/approvals/computer-asks/index.js';
import type { ApprovalService } from '../services/core/approvals/index.js';
import { describeNativeAskCapability } from './computers/native-card-approvals.js';
import { describeGlobalActivationCapability } from '../services/marketplace/consent/ask-withheld-global-plugins.js';
import {
  describeTemplateCreationCapability,
  describeWorkspaceCreationCapability,
} from '../services/marketplace-mcp/confirmation-provider.js';

/**
 * The card DorkOS no longer raises, asking to start a chat without its starting chat's mark
 * (DOR-3349): the cards and answers an earlier version saved still read by this title.
 */
const RETIRED_CLEAN_START = {
  id: 'chat.start_spin_off.clear_mark',
  described: { title: 'An agent wants to start a new chat', tier: 'act' as const },
};

/**
 * End every clean-start card an earlier version left open, or allowed and never used: a yes to
 * one would do nothing now. The chat that asked is told its request ended, so it can start the
 * new chat again, which asks nobody.
 *
 * @param approvals - The approval service.
 * @returns How many cards this ended.
 */
export function endCleanStartCards(
  approvals: Pick<ApprovalService, 'retireRenamedActions'>
): number {
  return approvals.retireRenamedActions([RETIRED_CLEAN_START.id]);
}

/**
 * Describe the action an approval names.
 *
 * @param registry - The composed registry, or `undefined` before it exists.
 * @param capabilityId - The approval's action id: a capability id, or a moved tool's old name.
 */
export function describeApprovalCapability(
  registry: CapabilityRegistry | undefined,
  capabilityId: string
) {
  const capability = registry ? capabilityByActionId(registry, capabilityId) : undefined;
  if (capability) {
    return {
      title: capability.title,
      tier: capability.tier,
      // An extension's tool names its extension, so its card can say so.
      ...(capability.source ? { source: capability.source } : {}),
    };
  }
  // The ids that are not capabilities anyone can invoke: a package's hook-file write
  // (DOR-522), a global package's activation (DOR-2306), the template and workspace
  // creation cards, an agent's front-door raise, the retired clean-start card, and another
  // computer's native ask (W16).
  return (
    describeComputerAskCapability(capabilityId) ??
    describeGlobalActivationCapability(capabilityId) ??
    describeTemplateCreationCapability(capabilityId) ??
    describeWorkspaceCreationCapability(capabilityId) ??
    describeAgentRaiseCapability(capabilityId) ??
    (capabilityId === RETIRED_CLEAN_START.id ? RETIRED_CLEAN_START.described : undefined) ??
    describeNativeAskCapability(capabilityId)
  );
}

/**
 * The human title of an action a person reads in a list or a history line:
 * the capability's (by its own id, or the old tool name it is gated by), else
 * the hand tool table's, else the id itself. A reader that held a gate id and
 * asked `registry.get` alone named a moved tool by its raw name (C9a; C9b).
 *
 * @param registry - The composed registry, or `undefined` before it exists.
 * @param actionId - A capability id, or a moved tool's old name.
 */
export function actionTitleFor(registry: CapabilityRegistry | undefined, actionId: string): string {
  return describeApprovalCapability(registry, actionId)?.title ?? actionId;
}

/**
 * Point a card's Always allow offer at the live permission catalog, the list the Always allow
 * write validates against, read at each call so an extension's tool that registers later counts.
 *
 * @param registry - The composed registry, read lazily: it is composed after the routes.
 */
export function wireSettableActionLookup(registry: () => CapabilityRegistry | undefined): void {
  setSettableActionLookup((capabilityId) =>
    permissionActions(registry()).find((action) => action.id === capabilityId)
  );
}

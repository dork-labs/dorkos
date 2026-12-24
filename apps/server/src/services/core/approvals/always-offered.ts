/**
 * Whether an approval card may offer "Always allow".
 *
 * @module services/core/approvals/always-offered
 */
import { isExtensionCapabilityId } from '@dorkos/shared/capabilities';
import { isFloorArea } from '@dorkos/shared/permissions';

const WORK_QUEUE_CAPABILITY = /^work-queue\./;

/** What the permission catalog says about one action, as the Always allow write checks it. */
export interface SettableActionInfo {
  /** The action's own area, or `null` for an action with no permission of its own. */
  area: string | null;
  /** Whether the action asks every time, so it is never Allowed. */
  alwaysAsks?: boolean;
}

/** The live permission catalog, by action id; unset in a process that has none. */
let actionLookup: ((capabilityId: string) => SettableActionInfo | undefined) | undefined;

/**
 * Hand over (or clear) the live permission catalog the Always allow write validates against
 * (`PermissionService.setAgent`), so a card offers it only for an action that write accepts.
 *
 * @param next - The action's catalog entry by id, read at each call; `undefined` clears it.
 */
export function setSettableActionLookup(
  next: ((capabilityId: string) => SettableActionInfo | undefined) | undefined
): void {
  actionLookup = next;
}

/**
 * Whether the Always allow write would accept this action: in the catalog, with an area of its own
 * that is not a floor area, and not one that asks every time. A card filed under a marked turn's
 * hold for an action with no area of its own (a room post) is not one. With no catalog wired, the
 * write still validates, so the rules above decide alone.
 */
function actionTakesASetting(capabilityId: string): boolean {
  if (!actionLookup) return true;
  const action = actionLookup(capabilityId);
  return (
    action !== undefined &&
    action.area !== null &&
    !isFloorArea(action.area) &&
    action.alwaysAsks !== true
  );
}

/**
 * Whether a card may offer "Always allow" (spec `agent-permissions` D7): DorkOS
 * knows which agent asked, the action has an area, that area is not a floor
 * area, and the approval is not bound to a connector's live authority. The
 * grant route refuses `answer: 'always'` by the same rules, from the same row,
 * so what a card offers and what the route accepts cannot drift.
 *
 * The last rule does not rest on connector actions having no area today. A
 * connector approval is bound to one connection, one operation revision and
 * one session (`connectorAuthority`); a standing yes would outlive every one of
 * them, which is what the old standing grants refused for connector preflight
 * too. So a card carrying that binding never offers it, whatever area a future
 * connector action is given.
 *
 * A card that shows a change to read, old → new (`describeApprovalChange`,
 * DOR-2328) or a text in full (`approvalDetailField`), never offers it either:
 * the promise of those cards is that a person sees every such change before it
 * happens, and a standing yes would let the next change through unseen.
 * A config patch's detail is the exception (DOR-4775): it only lists the
 * settings its sentence names, and the rule below offers Always allow on it
 * only in DorkOS settings and only when no setting on it is a person's.
 *
 * Nor does a card for an extension's destructive tool (DOR-2685): every call
 * asks, because the tool's tier is its author's to change and a standing yes
 * keyed by its id would outlive the version it was given for.
 *
 * @param row - The stored approval.
 */
export function isAlwaysOffered(row: {
  requestedByPath: string | null;
  area: string | null;
  authorityBindingDigest: string | null;
  detail?: string | null;
  /** Whether the call reached a floor area; a config patch without it never offers Always allow. */
  raisesPermissions?: boolean;
  /** Required: the extension rule reads it, and a caller must not be able to forget it. */
  capabilityId: string;
  /** Required for the same reason. */
  tier: string;
}): boolean {
  return (
    row.requestedByPath !== null &&
    row.area !== null &&
    !isFloorArea(row.area) &&
    row.authorityBindingDigest === null &&
    ((row.detail ?? null) === null || row.capabilityId === 'operator.config_patch') &&
    !(row.tier === 'destructive' && isExtensionCapabilityId(row.capabilityId)) &&
    // A config patch asks outside its own area only for a setting a person
    // must decide each time (`areasForInput`). Permissions stopped being a
    // floor area under Trusted (DOR-2739), so this keeps that card from
    // offering Always allow, as a floor area's never does.
    // Nor a patch filed in DorkOS settings that still touches a person's
    // setting (DOR-4778): Careful files a mixed patch under its own area first.
    // A row that does not say is treated as one that does.
    !(
      row.capabilityId === 'operator.config_patch' &&
      (row.area !== 'settings' || row.raisesPermissions !== false)
    ) &&
    // An agent's permission change asks on every call that could loosen
    // anything (DOR-3107), so an Always allow on its card would change nothing.
    row.capabilityId !== 'permissions.change' &&
    // Work-queue cards bind one exact change, so a standing yes would skip the
    // person on the next one. A regex, because a caller may omit the id.
    !WORK_QUEUE_CAPABILITY.test(row.capabilityId) &&
    // The card's area is where the gate filed it; the write checks the action's own.
    actionTakesASetting(row.capabilityId)
  );
}

/**
 * The person's own reads pass an area a person Blocked for agents (DOR-4978).
 *
 * A caller with no agent identity is decided on the install's default
 * permissions (spec `agent-permissions` D11), and Blocked refuses every tier,
 * reads included. The app is such a caller, so blocking an area for agents
 * stopped the person's own page for it from loading once its reads moved onto
 * the capability mount. A capability's own REST path mints the person proof
 * for every `observe` call (`routes/capability-dispatch.ts`, tagged
 * `rest-proof`), and this is the one thing that proof changes in the gate.
 *
 * @module services/core/capabilities/context/person-read
 */
import type { CapabilityDefinition } from '../capability-definition.js';
import type { CallPermission } from '../permission-enforcement.js';
import { isPersonCaller, type SuppliedCallerProofs } from '../trusted-caller.js';

// The audit observer's grouping key travels with the proof (DOR-4978).
export { personReadGroup } from '../trusted-caller.js';

/**
 * Whether the person's own read passes an area a person Blocked for agents
 * (DOR-4978): an `observe` call, no agent identity, and a REST-path person
 * proof. Only the area's own Blocked default (or the preset's for the area) is
 * skipped; a floor, an action-level setting (the preset's own included) and an
 * unreadable config still refuse, and an `act` or `destructive` call never
 * counts. `/invoke` never mints the REST proof.
 *
 * @param capability - The capability's tier.
 * @param supplied - The call's proofs.
 * @param permission - What the gate resolved for the call.
 * @returns True when the area's Blocked should not apply to this read.
 */
export function personReadsPastArea(
  capability: Pick<CapabilityDefinition, 'tier'>,
  supplied: SuppliedCallerProofs,
  permission: CallPermission | null
): boolean {
  return (
    capability.tier === 'observe' &&
    !supplied.identity &&
    isPersonCaller(supplied.person) &&
    supplied.person.from === 'rest-proof' &&
    permission?.state === 'blocked' &&
    (permission.source === 'default-area' || permission.source === 'preset') &&
    !permission.actionLevel &&
    !permission.unreadable &&
    permission.keeperRefusal === undefined
  );
}

/**
 * What the owner is never asked about when they do it themself. Each one's web
 * door is the owner's own button, and a card would ask them about their own click.
 */
const OWNER_NEVER_ASKED: ReadonlySet<string> = new Set([
  'page.update',
  'page.take_down',
  'page.share_password',
  'page.new_password',
  'page.share_link',
  'page.list_add',
  'page.unshare',
]);

/**
 * Whether an Ask is skipped because the owner is the one acting: an action in
 * {@link OWNER_NEVER_ASKED}, no agent identity, and a request that proves the
 * owner in person (`personProof`). Blocked still refuses.
 *
 * @param id - The capability id.
 * @param supplied - The call's agent identity and request facts.
 * @param permission - What the gate resolved for the call.
 * @returns True when no card should be raised.
 */
export function ownerSkips(
  id: string,
  supplied: { readonly identity?: unknown; readonly request?: { readonly ownerProven: boolean } },
  permission: CallPermission | null
): boolean {
  return (
    permission?.state === 'ask' &&
    OWNER_NEVER_ASKED.has(id) &&
    !supplied.identity &&
    supplied.request?.ownerProven === true
  );
}

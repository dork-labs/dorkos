/**
 * Linking this computer to the hub a code names (`POST /api/session-relay/hub-link`), as the
 * capability the mount serves on that path (DOR-4978): `session-relay.link_hub`. The owner's only,
 * behind the `front-door` bar, and always held for "Confirm it's you". The code goes to the hub
 * alone: the held action names it by hash. It is one of the session-relay doors
 * (`session-relay-capabilities.ts`).
 *
 * @module services/core/session-relay-doors/link-hub-capability
 */
import { createHash } from 'node:crypto';
import {
  SessionRelayLinkBodySchema,
  SessionRelayStatusSchema,
} from '@dorkos/shared/session-relay-link';
import { CapabilityToolError, defineCapability } from '../capabilities/capability-definition.js';
import { audit, depsOf, door, PERSON_NOTE, refuse, statusOf } from './session-relay-door-parts.js';
import {
  linkProblem,
  SESSION_RELAY_LINK_REFUSALS,
  SESSION_RELAY_LINK_REFUSED,
  SESSION_RELAY_SAYS,
} from './session-relay-refusals.js';

/** `session-relay.link_hub`: link this computer to a hub. */
export const linkHubCapability = defineCapability({
  id: 'session-relay.link_hub',
  title: 'Link this computer to a hub',
  description:
    'Sends a signed link request to the hub the code names (https only, no redirects, 15 s), ' +
    'checks the hub’s signed answer, and pins the hub’s key. Needs an owner account and the ' +
    'owner to confirm it’s them (`428`). A code naming this computer or a private address is ' +
    'refused, and a computer linked to a DorkOS account accepts only a hub naming that ' +
    'account as its owner. The owner’s only.',
  tier: 'act',
  area: null,
  areaNote: PERSON_NOTE,
  input: SessionRelayLinkBodySchema,
  output: SessionRelayStatusSchema,
  surfaces: {
    http: {
      ...door('post', '/hub-link'),
      precheck: 'session-relay',
      callerBar: 'front-door',
      frontDoorSubject: 'chatting from the web',
      inputRefusal: { detail: 'That isn’t a link code. Copy it again from your hub.' },
      stepUp: { kind: 'setting', subject: 'chatting from the web' },
    },
  },
  httpErrors: {
    400: {
      description: '`invalid_request`: not a link code, or it names a private address.',
      rebuilds: { [SESSION_RELAY_LINK_REFUSED]: linkProblem },
    },
    409: {
      description:
        '`conflict`: no owner account, already linked, the hub said no or is too old, or a ' +
        'different DorkOS account.',
    },
    502: { description: '`temporarily_unavailable`: the hub couldn’t be reached or verified.' },
  },
  stepUpHold: {
    action: 'session-relay.link',
    when: (_input, deps) => {
      // The relay serves only an owner, so there must be one to serve.
      if (!depsOf(deps).ownerExists()) {
        refuse('SESSION_RELAY_NO_OWNER', SESSION_RELAY_SAYS.noOwnerToLink);
      }
      return true;
    },
    statement: (deps, { linkCode, computerName }) => ({
      target: 'web-access',
      input: {
        linkCodeHash: createHash('sha256').update(linkCode).digest('hex'),
        computerName: computerName ?? depsOf(deps).suggestedName(),
      },
      reason: 'Create a link for chatting from the web.',
    }),
  },
  invoke: async (deps, { linkCode, computerName }) => {
    const relay = depsOf(deps);
    if (!relay.enabled() || relay.isHub() || !relay.ownerExists()) {
      refuse('SESSION_RELAY_UNAVAILABLE', SESSION_RELAY_SAYS.unavailable);
    }
    const input = { linkCode, computerName: computerName ?? relay.suggestedName() };
    const result = await relay.withPinLock(() => relay.link(input));
    if (!result.ok) {
      audit(relay, 'link', 'create', 'Could not link this computer to a hub', result.reason);
      throw new CapabilityToolError({
        code: SESSION_RELAY_LINK_REFUSED,
        error: SESSION_RELAY_LINK_REFUSALS[result.reason].detail,
        reason: result.reason,
      });
    }
    audit(relay, 'link', 'create', `Linked this computer to ${result.pin.hubOrigin}`);
    return statusOf(relay);
  },
});

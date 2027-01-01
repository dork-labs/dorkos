/**
 * The owner's space connections, as the capabilities the mount serves on
 * `/api/community-connections` (DOR-4978): list, connect, read, check, cancel and disconnect.
 *
 * An answer carries only descriptors and approval links; all pairing proof and bearer material
 * stays inside this computer's encrypted store. Every one is the owner's own (the `space-owner`
 * bar), on its path and by id, and answers `404 spaces_disabled` for any space but the official
 * one while spaces are off. Connecting always waits for "Confirm it's you" (DOR-4355), because a
 * connection lets the space reach this install.
 *
 * @module services/communities/doors/space-connection-capabilities
 */
import { z } from 'zod';
import {
  CommunityConnectionCodeRequestSchema,
  CommunityConnectionCodeResponseSchema,
  CommunityConnectionListResponseSchema,
  CommunityConnectionPollResponseSchema,
  CommunityConnectionStartRequestSchema,
  CommunityConnectionStartResponseSchema,
  CommunityConnectionStatusResponseSchema,
  CommunityDisconnectImpactSchema,
  CommunityDisconnectResponseSchema,
} from '@dorkos/shared/community-connections';

import {
  defineCapability,
  spaceOwnerOf,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { spacesEnabled } from '../spaces-config.js';
import {
  CONNECTION_ERRORS,
  OWNER_NOTE,
  OWNER_ONLY,
  connectionDoor,
  connectionRefOf,
  spaceConnectionsOf,
  withConnectionProblems,
} from './space-connections.js';
import { spaceNavigationCapabilities } from './space-navigation-capabilities.js';

/** The connection a call is about. Checked by the handler, so a bad one answers 404. */
const RefInputSchema = z.object({
  ref: z.string().describe('The connection’s local ref, as the connection list gives it.'),
});

/** The owner's space connections and where the app last was in each, on every server. */
export const spaceConnectionsDomain: CapabilityDomain = {
  name: 'space-connections',
  capabilities: [
    defineCapability({
      id: 'space-connections.list',
      title: 'List your space connections',
      description:
        'Every connection: pending, connected, or needing a reconnect. A connection that may ' +
        'read its space carries unread and mention counts. A space that does not answer in ' +
        'time keeps its last confirmed counts (`stale`) or none (`unavailable`), so one slow ' +
        'space never fails the list. With spaces off, only the official DorkOS space is listed.' +
        OWNER_ONLY,
      tier: 'observe',
      area: null,
      areaNote: OWNER_NOTE,
      input: z.object({}),
      output: CommunityConnectionListResponseSchema,
      surfaces: { http: connectionDoor('get', '', 'official-only') },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, _input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        return withConnectionProblems(async () =>
          CommunityConnectionListResponseSchema.parse({
            // With spaces off the gate let this through for the official space alone, so its row
            // is the only one listed (spec `official-community-space` D5).
            connections: await spaceConnectionsOf(deps).directory.list(owner, !spacesEnabled()),
          })
        );
      },
    }),
    defineCapability({
      id: 'space-connections.connect',
      title: 'Connect a space',
      description:
        'Starts connecting this DorkOS to a space, and answers the page on the space’s own ' +
        'site where the person approves it. Always waits for the owner to confirm it’s them ' +
        '(`428`), and is refused from the network. With spaces off, only the official DorkOS ' +
        'space can be connected.' +
        OWNER_ONLY,
      tier: 'act',
      area: null,
      areaNote: OWNER_NOTE,
      input: CommunityConnectionStartRequestSchema,
      output: CommunityConnectionStartResponseSchema,
      surfaces: {
        http: {
          ...connectionDoor('post', '', 'official-link'),
          success: 201,
          stepUp: { kind: 'setting', subject: 'which spaces this DorkOS is connected to' },
          inputRefusal: { detail: 'Enter a valid space address and install name.' },
        },
      },
      httpErrors: {
        ...CONNECTION_ERRORS,
        404: {
          description:
            '`spaces_disabled` (spaces are off, and this is not the official space) or ' +
            '`space_name_not_found` (no space uses that short address there)',
        },
        409: {
          description:
            '`space_choice_required`: that address has more than one space. Use one space’s own link',
        },
        426: {
          description: '`space_server_outdated`: the space’s server is too old to connect',
        },
        429: {
          description:
            '`rate_limited`: the space’s host asked this DorkOS to wait (`Retry-After` when it ' +
            'said how long)',
        },
      },
      stepUpHold: {
        action: 'community.connect',
        statement: (_deps, { url, installName }) => ({
          target: url,
          input: { url, installName },
          reason: `Connect this DorkOS to the space at ${new URL(url).host}.`,
        }),
      },
      invoke: async (deps, { url, installName }, context) => {
        const owner = spaceOwnerOf(context.personBar);
        return withConnectionProblems(async () =>
          CommunityConnectionStartResponseSchema.parse(
            await spaceConnectionsOf(deps).connections.start(owner, url, installName)
          )
        );
      },
    }),
    defineCapability({
      id: 'space-connections.get',
      title: 'Read one space connection',
      description:
        'One connection, after its space confirms what this connection may still do there. ' +
        'Unlike the list, it waits for the space’s full answer.' +
        OWNER_ONLY,
      tier: 'observe',
      area: null,
      areaNote: OWNER_NOTE,
      input: RefInputSchema,
      output: CommunityConnectionStatusResponseSchema,
      surfaces: { http: { ...connectionDoor('get', '/{ref}', 'ref'), params: { ref: 'ref' } } },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        const ref = connectionRefOf(input.ref);
        return withConnectionProblems(async () =>
          CommunityConnectionStatusResponseSchema.parse({
            connection: await spaceConnectionsOf(deps).directory.status(ref, owner),
          })
        );
      },
    }),
    defineCapability({
      id: 'space-connections.poll',
      title: 'Check whether a space approved this connection',
      description:
        'Asks the space once whether the person approved the pending connection on the space’s ' +
        'own page. On approval this computer keeps the credential, which never leaves it, and ' +
        'the answer carries the connected connection. `code-required` means the space’s page ' +
        'shows a code to send next. On `expired` or `cancelled` the pending connection is ' +
        'removed and `connection` is null.' +
        OWNER_ONLY,
      tier: 'act',
      area: null,
      areaNote: OWNER_NOTE,
      network: 'handler-rules',
      input: RefInputSchema,
      output: CommunityConnectionPollResponseSchema,
      surfaces: {
        http: { ...connectionDoor('post', '/{ref}/poll', 'ref'), params: { ref: 'ref' } },
      },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        const ref = connectionRefOf(input.ref);
        return withConnectionProblems(async () =>
          CommunityConnectionPollResponseSchema.parse(
            await spaceConnectionsOf(deps).connections.poll(ref, owner)
          )
        );
      },
    }),
    defineCapability({
      id: 'space-connections.submit_code',
      title: 'Finish connecting a space with its code',
      description:
        'Sends the code the space’s own page showed after the person approved there. When it ' +
        'matches, this computer keeps the credential and the connection is connected. After ' +
        '`wrong-code` the connection still waits, and `codeTriesLeft` says how many tries ' +
        'remain. On `too-many-tries`, `expired` or `cancelled` the pending connection is ' +
        'removed and `connection` is null.' +
        OWNER_ONLY,
      tier: 'act',
      area: null,
      areaNote: OWNER_NOTE,
      network: 'handler-rules',
      input: RefInputSchema.extend(CommunityConnectionCodeRequestSchema.shape),
      output: CommunityConnectionCodeResponseSchema,
      surfaces: {
        http: {
          ...connectionDoor('post', '/{ref}/code', 'ref'),
          params: { ref: 'ref' },
          inputRefusal: { detail: 'Enter the code from the space’s page.' },
        },
      },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        const ref = connectionRefOf(input.ref);
        return withConnectionProblems(async () =>
          CommunityConnectionCodeResponseSchema.parse(
            await spaceConnectionsOf(deps).connections.submitCode(ref, owner, input.code)
          )
        );
      },
    }),
    defineCapability({
      id: 'space-connections.cancel_pairing',
      title: 'Cancel a pending space connection',
      description:
        'Tells the space to drop the pending approval request, and removes the pending ' +
        'connection here even when the space does not answer. A connection that is not pending ' +
        'answers `502` and is left alone.' +
        OWNER_ONLY,
      tier: 'act',
      area: null,
      areaNote: OWNER_NOTE,
      network: 'handler-rules',
      input: RefInputSchema,
      output: z.unknown(),
      surfaces: {
        http: {
          ...connectionDoor('delete', '/{ref}/pairing', 'ref'),
          params: { ref: 'ref' },
          success: 204,
        },
      },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        const ref = connectionRefOf(input.ref);
        await withConnectionProblems(() => spaceConnectionsOf(deps).connections.cancel(ref, owner));
        return undefined;
      },
    }),
    defineCapability({
      id: 'space-connections.get_disconnect_impact',
      title: 'See what disconnecting would remove',
      description:
        'The agents this DorkOS added to the space, which disconnecting removes from it. Read ' +
        'from this computer’s own records, so it answers while the space cannot be reached. A ' +
        'pending connection has none.' +
        OWNER_ONLY,
      tier: 'observe',
      area: null,
      areaNote: OWNER_NOTE,
      input: RefInputSchema,
      output: CommunityDisconnectImpactSchema,
      surfaces: {
        http: {
          ...connectionDoor('get', '/{ref}/disconnect-impact', 'ref'),
          params: { ref: 'ref' },
        },
      },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        const ref = connectionRefOf(input.ref);
        return withConnectionProblems(async () =>
          CommunityDisconnectImpactSchema.parse(
            await spaceConnectionsOf(deps).connections.disconnectImpact(ref, owner)
          )
        );
      },
    }),
    defineCapability({
      id: 'space-connections.disconnect',
      title: 'Disconnect from a space',
      description:
        'Removes the agents this DorkOS added to the space, ends this DorkOS’s access there, ' +
        'then removes the local copy and credential whatever the space answers. ' +
        '`remoteRevoked` is false when the space could not be told; `agentsNotRemoved` names ' +
        'the agents still there.' +
        OWNER_ONLY,
      tier: 'act',
      area: null,
      areaNote: OWNER_NOTE,
      network: 'handler-rules',
      input: RefInputSchema,
      output: CommunityDisconnectResponseSchema,
      surfaces: { http: { ...connectionDoor('delete', '/{ref}', 'ref'), params: { ref: 'ref' } } },
      httpErrors: CONNECTION_ERRORS,
      invoke: async (deps, input, context) => {
        const owner = spaceOwnerOf(context.personBar);
        const ref = connectionRefOf(input.ref);
        return withConnectionProblems(async () =>
          CommunityDisconnectResponseSchema.parse(
            await spaceConnectionsOf(deps).directory.disconnect(ref, owner)
          )
        );
      },
    }),
    ...spaceNavigationCapabilities,
  ],
};

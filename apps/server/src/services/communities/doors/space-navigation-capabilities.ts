/**
 * The order the app shows the owner's spaces in, and the last place opened in each, as the
 * capabilities the mount serves on `/api/community-connections/navigation` (DOR-4978). The
 * owner's own, like the connections they are about (`space-connection-capabilities.ts`).
 *
 * @module services/communities/doors/space-navigation-capabilities
 */
import { z } from 'zod';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  CommunityNavigationMoveRequestSchema,
  CommunityNavigationRememberInstallationRequestSchema,
  CommunityNavigationRememberRequestSchema,
  CommunityNavigationResolveResponseSchema,
  CommunityNavigationStateSchema,
} from '@dorkos/shared/community-navigation';

import { defineCapability, spaceOwnerOf } from '../../core/capabilities/capability-definition.js';
import { getOfficialSpace } from '../remote/state.js';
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

/** The navigation capabilities, part of the `space-connections` domain. */
export const spaceNavigationCapabilities = [
  defineCapability({
    id: 'space-connections.get_navigation',
    title: 'Read the order of your spaces',
    description:
      'The saved order of spaces in the app, the last page opened in this DorkOS, and the last ' +
      'room opened in each space. Spaces whose connection is gone or still pending are dropped ' +
      'first. With spaces off, only the official DorkOS space is in the answer.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({}),
    output: CommunityNavigationStateSchema,
    surfaces: { http: connectionDoor('get', '/navigation', 'official-only') },
    httpErrors: CONNECTION_ERRORS,
    invoke: async (deps, _input, context) => {
      const owner = spaceOwnerOf(context.personBar);
      return withConnectionProblems(async () => {
        const state = await spaceConnectionsOf(deps).navigation.get(owner);
        if (spacesEnabled()) return CommunityNavigationStateSchema.parse(state);
        // With spaces off this answers for the official space alone, so the saved order and
        // destinations name no other space (spec `official-community-space` D5).
        const reachable = (ref: string) => getOfficialSpace().reachable(ref as CommunityRef);
        return CommunityNavigationStateSchema.parse({
          ...state,
          order: state.order.filter(reachable),
          destinations: state.destinations.filter((item) => reachable(item.ref)),
        });
      });
    },
  }),
  defineCapability({
    id: 'space-connections.move_in_navigation',
    title: 'Move a space up or down',
    description:
      'Moves one connected space one place up or down in the saved order, and answers the order ' +
      'as it now stands.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: CommunityNavigationMoveRequestSchema,
    output: CommunityNavigationStateSchema,
    surfaces: {
      http: {
        ...connectionDoor('patch', '/navigation/order', 'ref'),
        inputRefusal: { detail: 'Choose a connected space and move direction.' },
      },
    },
    httpErrors: CONNECTION_ERRORS,
    invoke: async (deps, { ref, direction }, context) => {
      const owner = spaceOwnerOf(context.personBar);
      return withConnectionProblems(async () =>
        CommunityNavigationStateSchema.parse(
          await spaceConnectionsOf(deps).navigation.move(owner, ref, direction)
        )
      );
    },
  }),
  defineCapability({
    id: 'space-connections.save_last_page',
    title: 'Remember the last page opened in this DorkOS',
    description:
      'Saves the last page opened in this DorkOS, to return to when leaving a space.' + OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: CommunityNavigationRememberInstallationRequestSchema,
    output: CommunityNavigationStateSchema,
    surfaces: {
      http: {
        ...connectionDoor('put', '/navigation/installation', 'official-only'),
        inputRefusal: { detail: 'Choose a valid local installation destination.' },
      },
    },
    httpErrors: CONNECTION_ERRORS,
    invoke: async (deps, { destination }, context) => {
      const owner = spaceOwnerOf(context.personBar);
      return withConnectionProblems(async () =>
        CommunityNavigationStateSchema.parse(
          await spaceConnectionsOf(deps).navigation.rememberInstallation(owner, destination)
        )
      );
    },
  }),
  defineCapability({
    id: 'space-connections.save_last_room',
    title: 'Remember the last room opened in a space',
    description:
      'Saves the room, thread and scroll place last opened in one space. It is saved only while ' +
      'the connection is live and the owner can still read that room; otherwise the saved state ' +
      'comes back unchanged.' +
      OWNER_ONLY,
    tier: 'act',
    area: null,
    areaNote: OWNER_NOTE,
    network: 'handler-rules',
    input: CommunityNavigationRememberRequestSchema,
    output: CommunityNavigationStateSchema,
    surfaces: {
      http: {
        ...connectionDoor('put', '/navigation/destination', 'ref'),
        inputRefusal: { detail: 'Choose a valid space to open.' },
      },
    },
    httpErrors: CONNECTION_ERRORS,
    invoke: async (deps, input, context) => {
      const owner = spaceOwnerOf(context.personBar);
      return withConnectionProblems(async () =>
        CommunityNavigationStateSchema.parse(
          await spaceConnectionsOf(deps).navigation.remember(owner, input)
        )
      );
    },
  }),
  defineCapability({
    id: 'space-connections.get_last_room',
    title: 'Read where to reopen a space',
    description:
      'The place saved for one space, checked again first: it is answered only while the ' +
      'connection is live and the owner can still read its room. Otherwise `destination` is ' +
      'null and the saved place is forgotten.' +
      OWNER_ONLY,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({
      ref: z.string().describe('The connection’s local ref, as the connection list gives it.'),
    }),
    output: CommunityNavigationResolveResponseSchema,
    surfaces: {
      http: {
        ...connectionDoor('get', '/navigation/{ref}/destination', 'ref'),
        params: { ref: 'ref' },
      },
    },
    httpErrors: CONNECTION_ERRORS,
    invoke: async (deps, input, context) => {
      const owner = spaceOwnerOf(context.personBar);
      const ref = connectionRefOf(input.ref);
      return withConnectionProblems(async () =>
        CommunityNavigationResolveResponseSchema.parse({
          destination: await spaceConnectionsOf(deps).navigation.resolve(owner, ref),
        })
      );
    },
  }),
];

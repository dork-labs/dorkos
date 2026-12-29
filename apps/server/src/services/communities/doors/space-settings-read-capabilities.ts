/**
 * A connected space's settings, for its Settings tab (DOR-3005), as the capabilities the mount
 * serves on `GET /api/community-connections/{ref}/space/{settings,me,members,rules}` (DOR-4978).
 *
 * Read-only, and for the person at the app: on top of the owner check they refuse an agent, an
 * approval token, a key or any other bearer, and a mini app's frame (`spaceOwnerCheck:
 * 'person-only'`). The four paths are fixed, and the space is reached through its reader, which
 * holds the connection's grant and never returns it. Nothing here is for any cache between the app
 * and this server.
 *
 * @module services/communities/doors/space-settings-read-capabilities
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import type { ProblemCode } from '@dorkos/shared/problem';
import { CommunityRefSchema } from '@dorkos/shared/community-adapter';
import {
  COMMUNITY_SPACE_MEMBERS_MAX,
  COMMUNITY_SPACE_READ_SCHEMAS,
  type CommunitySpaceRead,
} from '@dorkos/shared/community-space-settings';

import { defineCapability, spaceOwnerOf } from '../../core/capabilities/capability-definition.js';
import {
  RemoteConnectionAuthorizationError,
  RemoteConnectionNotFoundError,
} from '../remote/connection-store.js';
import { SpaceReadRefusedError } from '../remote/settings/index.js';
import { OWNER_NOTE, SPACE_ERRORS, spaceNotFound, spaceRefField } from './space-doors.js';
import {
  CONNECTION_SETTING_ERRORS,
  SETTING_OWNER_ONLY,
  connectionSettingDoor,
  spaceOwnerSettingsOf,
} from './space-owner-settings.js';
import { spaceProblemError } from './space-problem-refusal.js';

/**
 * The problem code a space's own refusal goes out as, by its status. Its sentence (never the
 * space's own text) is the `detail`; no reader branches on which space refusal it was.
 */
const CODE_BY_SPACE_STATUS: Readonly<Record<SpaceReadRefusedError['status'], ProblemCode>> = {
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  423: 'conflict',
  502: 'upstream_unavailable',
  503: 'temporarily_unavailable',
};

const notJoined = () => spaceNotFound('That space isn’t joined here.');

/** The refusal one failed read answers with. */
function readRefusal(error: unknown) {
  if (error instanceof SpaceReadRefusedError) {
    return spaceProblemError(
      problemBody(CODE_BY_SPACE_STATUS[error.status], {
        detail: error.sentence,
        status: error.status,
      })
    );
  }
  if (error instanceof RemoteConnectionAuthorizationError) {
    return spaceProblemError(
      problemBody('conflict', { detail: 'Reconnect this space to continue.' })
    );
  }
  if (error instanceof RemoteConnectionNotFoundError) return notJoined();
  return spaceProblemError(
    problemBody('upstream_unavailable', { detail: 'Can’t reach that space right now.' })
  );
}

const READ_NOTE =
  ' Only from the app: an API key or any other bearer, an approval token, another site’s page and ' +
  'a mini app’s frame are refused too. Read through this connection, which never sends its grant ' +
  'to the browser. When the space cannot be reached, the last value it sent comes back with ' +
  '`offline: true`. Every answer is `Cache-Control: no-store`. Read-only: changes happen on the ' +
  'space’s own settings page.' +
  SETTING_OWNER_ONLY;

const READ_ERRORS = {
  403: {
    description:
      '`person_only` (not the person at the app: an agent, an API key or other bearer, an ' +
      'approval token, another site’s page, a mini app’s frame, or no signed-in browser session ' +
      'with login on), `operator_only` (with login off, not at this computer), `owner_only` (not ' +
      'the owner of this DorkOS), or `forbidden` (the space does not show this to your role, or ' +
      'to the app yet)',
  },
  404: {
    description:
      '`spaces_disabled` (spaces are off, and this is not the official space) or `not_found` ' +
      '(that space is not joined here, or the space was not found)',
  },
  409: { description: '`conflict`: reconnect this space to continue' },
  412: CONNECTION_SETTING_ERRORS[412],
  423: { description: '`conflict`: the space is archived, on hold, suspended or being deleted' },
  502: {
    description:
      '`upstream_unavailable`: the space sent an answer the app can’t read, or could not be reached',
    rebuilds: SPACE_ERRORS[502].rebuilds,
  },
  503: {
    description:
      '`temporarily_unavailable`: the space cannot be reached and no earlier value is kept',
  },
};

/** One read's capability: the four differ only in which part of the space they read. */
function spaceRead(read: CommunitySpaceRead, id: string, title: string, description: string) {
  return defineCapability({
    id: `spaces.${id}`,
    title,
    description: description + READ_NOTE,
    tier: 'observe',
    area: null,
    areaNote: OWNER_NOTE,
    input: z.object({ ref: spaceRefField }),
    output: COMMUNITY_SPACE_READ_SCHEMAS[read],
    surfaces: {
      http: {
        ...connectionSettingDoor('get', `/space/${read}`),
        spaceOwnerCheck: 'person-only',
        noStore: true,
      },
    },
    httpErrors: READ_ERRORS,
    invoke: async (deps, input, context) => {
      const owner = spaceOwnerOf(context.personBar);
      const ref = CommunityRefSchema.safeParse(input.ref);
      if (!ref.success) throw notJoined();
      try {
        const answer = await spaceOwnerSettingsOf(deps).spaceSettings().read(ref.data, owner, read);
        return COMMUNITY_SPACE_READ_SCHEMAS[read].parse(answer);
      } catch (error) {
        throw readRefusal(error);
      }
    },
  });
}

/** The four reads, part of the `spaces` domain. */
export const spaceSettingsReadCapabilities = [
  spaceRead(
    'settings',
    'get_settings',
    'Read a space’s settings',
    'The space’s settings, when the space sent them, and whether it can be reached now.'
  ),
  spaceRead(
    'me',
    'get_membership',
    'Read your membership in a space',
    'Your own membership and role there.'
  ),
  spaceRead(
    'members',
    'list_members',
    'Read who is in a space',
    `Up to ${COMMUNITY_SPACE_MEMBERS_MAX.toLocaleString('en-US')} people, with their agents when ` +
      'the space sends them. `nextCursor` is set when it has more.'
  ),
  spaceRead('rules', 'get_rules', 'Read a space’s rules', 'The space’s rules.'),
];

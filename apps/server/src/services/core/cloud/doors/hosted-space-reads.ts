/**
 * The hosted spaces' reads as capabilities the mount serves, on the paths the app always used
 * (ADR 261123-170830, DOR-4978):
 *
 * | Capability                         | Path                                          |
 * | ---------------------------------- | --------------------------------------------- |
 * | `cloud.list_hosted_communities` | `GET /api/cloud/communities`                |
 * | `cloud.check_move_room`         | `GET /api/cloud/communities/moves/room`     |
 * | `cloud.get_move`                | `GET /api/cloud/communities/moves/{moveId}` |
 *
 * Like the hand routes, they ask nobody who is calling, get no MCP tool, and are refused on an
 * agent computer (`HUB_ACCOUNT_READS`). Every answer is sent `no-store`. While spaces are off,
 * `gateCloudCommunities` answered first with `404 spaces_disabled`; they keep that as their
 * `hosted-spaces` precheck. The sign-in hint stays a hand route: the gate's official-space
 * exception lets a `GET` through but refuses a `HEAD`, which the mount cannot tell apart.
 *
 * What goes back is built from the contract client's parsed values, field by field, plus this
 * process's upload progress; a move the service says has ended lets its local upload go.
 *
 * @module services/core/cloud/doors/hosted-space-reads
 */
import { z } from 'zod';
import type { CommunityMove } from '@dork-labs/cloud-api';
import type {
  CloudCommunityMove,
  CloudCommunityMovePollResponse,
  CloudCommunityMoveRoomResponse,
  CloudHostedCommunitiesResponse,
} from '@dorkos/shared/cloud-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { readHostedCommunities, readMove } from '../hosted-communities.js';
import { checkRoom, StagingError, type CommunityMoveUploads } from '../community-move-upload.js';
import { isCloudLinked } from '../v1-client.js';
import { SPACE_NOT_LINKED } from '../cloud-write-refusals.js';
import { CLOUD_READ_SENTENCES as SAYS } from '../cloud-read-refusals.js';
import { readFailed } from '../cloud-read-capabilities.js';
import { roomCheckMessage } from '../staging-refusals.js';
import {
  CloudHostedSpacesSchema,
  CloudMovePollSchema,
  CloudMoveRoomSchema,
} from './cloud-door-schemas.js';

/** What the hosted-space reads take, handed over at the composition root. */
export interface HostedSpacePorts {
  /** Where moves' uploads run: the process-wide registry, or a test's own. */
  uploads: CommunityMoveUploads;
}

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading the DorkOS account’s own hosted spaces and moves';

/** The hosted-space reads' shared HTTP declaration: off while spaces are off, `no-store`. */
const SPACE_READ = { precheck: 'hosted-spaces', noStore: true } as const;

/** Move states in which the export can no longer be of use to anyone. */
const FINISHED_MOVE_STATES: ReadonlySet<string> = new Set([
  'ready',
  'failed',
  'cancelled',
  'claimed',
]);

/**
 * One move as the browser sees it: the service's parsed move, field by field,
 * plus this process's upload progress.
 *
 * @param move - The parsed move.
 * @param uploads - Where its upload runs.
 */
export function withUpload(move: CommunityMove, uploads: CommunityMoveUploads): CloudCommunityMove {
  return {
    moveId: move.moveId,
    communityId: move.communityId,
    communityUrl: move.communityUrl,
    name: move.name,
    state: move.state,
    failureCode: move.failureCode,
    report: move.report,
    pollAfterMs: move.pollAfterMs,
    updatedAt: move.updatedAt,
    upload: uploads.progress(move.moveId),
  };
}

/**
 * Let go of a move's local upload once the service says it can no longer use one.
 *
 * @param move - The move as the service now reports it.
 * @param uploads - Where its upload runs.
 */
function settleUpload(move: CommunityMove, uploads: CommunityMoveUploads): void {
  // Known end states only: a state this release does not know might still be
  // waiting for the file, and dropping it then would strand the move.
  if (FINISHED_MOVE_STATES.has(move.state)) uploads.discard(move.moveId);
}

/** The room check's size, as the hand route read it: digits, a safe integer. */
const RoomBytesSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .refine((bytes) => Number.isSafeInteger(bytes));

/**
 * The hosted spaces' reads, in the cloud domain.
 *
 * @param ports - What they take from other domains; see {@link HostedSpacePorts}.
 */
export function createHostedSpaceReadDomain(ports: HostedSpacePorts): CapabilityDomain {
  const { uploads } = ports;

  /** `cloud.list_hosted_communities`: the account's hosted spaces, its moves and its allowance. */
  const listCapability = defineCapability({
    id: 'cloud.list_hosted_communities',
    title: 'List the DorkOS account’s hosted spaces and moves',
    description:
      'Every hosted space, every move the service still lists, and how many spaces the account ' +
      'may keep when the service says. No owner-claim link is ever in it. `{ "available": false }` ' +
      'when this computer is not linked or the service does not serve them. Off while spaces are off.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: CloudHostedSpacesSchema,
    surfaces: { http: { method: 'get', path: '/api/cloud/communities', ...SPACE_READ } },
    invoke: async (): Promise<CloudHostedCommunitiesResponse> => {
      if (!isCloudLinked()) return { available: false };
      try {
        const overview = await readHostedCommunities();
        if (overview === null) return { available: false };
        overview.moves.forEach((move) => settleUpload(move, uploads));
        return {
          available: true,
          communities: overview.communities,
          moves: overview.moves.map((move) => withUpload(move, uploads)),
          allowance: overview.allowance,
        };
      } catch (err) {
        return readFailed(err, 'hosted communities', SAYS.spaceUnreachable);
      }
    },
  });

  /** `cloud.check_move_room`: whether an export of this size fits here, asked before sending. */
  const roomCapability = defineCapability({
    id: 'cloud.check_move_room',
    title: 'Check that a space export of this size fits on this computer',
    description:
      'Asked before the export is sent. Nothing is held back for it: sending the file checks ' +
      'again. No room answers 200 with `ok: false` and a sentence a person can act on. Off while ' +
      'spaces are off.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({
      // Kept raw: a size that is not digits refuses with the hand route's sentence.
      bytes: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('The export’s size in bytes.'),
    }),
    output: CloudMoveRoomSchema,
    surfaces: { http: { method: 'get', path: '/api/cloud/communities/moves/room', ...SPACE_READ } },
    invoke: async (_deps, input): Promise<CloudCommunityMoveRoomResponse> => {
      if (!isCloudLinked()) return { ok: false, message: SPACE_NOT_LINKED };
      const bytes = RoomBytesSchema.safeParse(input.bytes);
      if (!bytes.success) {
        throw new CapabilityToolError({
          code: 'CLOUD_MOVE_SIZE_INVALID',
          error: SAYS.notAFileSize,
        });
      }
      try {
        await checkRoom(bytes.data);
      } catch (error) {
        if (!(error instanceof StagingError)) throw error;
        return { ok: false, message: roomCheckMessage(error) };
      }
      return { ok: true };
    },
  });

  /** `cloud.get_move`: one move, read from the service every time. */
  const getMoveCapability = defineCapability({
    id: 'cloud.get_move',
    title: 'Read one space move',
    description:
      'One move of a space to the DorkOS account, read from the service every time, with how ' +
      'the upload from this computer is going. `{ "available": false }` when this computer is ' +
      'not linked or the service does not have it. Off while spaces are off.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({ moveId: z.string().describe('The move’s id.') }),
    output: CloudMovePollSchema,
    surfaces: {
      http: { method: 'get', path: '/api/cloud/communities/moves/{moveId}', ...SPACE_READ },
    },
    invoke: async (_deps, { moveId }): Promise<CloudCommunityMovePollResponse> => {
      if (!isCloudLinked()) return { available: false };
      try {
        const move = await readMove(moveId);
        if (move === null) return { available: false };
        settleUpload(move, uploads);
        return { available: true, move: withUpload(move, uploads) };
      } catch (err) {
        return readFailed(err, 'a move', SAYS.spaceUnreachable);
      }
    },
  });

  return {
    name: 'cloud',
    capabilities: [listCapability, roomCapability, getMoveCapability],
  };
}

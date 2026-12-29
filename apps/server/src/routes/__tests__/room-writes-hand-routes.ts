/**
 * The hand routes for opening and changing a room, its members and handles, and talking in one,
 * as they were before they moved onto the capability mount (DOR-4978), word for word
 * (`git show dd79369a90:apps/server/src/routes/rooms.ts` and `room-reseat.ts`), for
 * `room-membership-mount.test.ts` and `room-talk-mount.test.ts` to compare the mount against;
 * and what those two share.
 *
 * @module routes/__tests__/room-writes-hand-routes
 */
import { Hono } from 'hono';
import { problem, readJsonBody } from '@dorkos/http-kit';
import type { Test } from '@dorkos/test-utils/supertest';
import {
  AddRoomMemberRequestSchema,
  CreateRoomRequestSchema,
  PostThreadReplyRequestSchema,
  PostToRoomRequestSchema,
  ReseatSeatRequestSchema,
  SetAuthorHandleRequestSchema,
  ToggleReactionRequestSchema,
  UpdateMembershipRequestSchema,
  UpdateRoomRequestSchema,
  type PostToRoomResponse,
} from '@dorkos/shared/room-schemas';
import {
  getRoomService,
  RoomError,
  toAuthorRef,
  tryGetRoomRepoService,
  type PostedEntry,
} from '../../services/rooms/index.js';
import { renameAuthorHandle } from '../../services/rooms/handles/rename-author-handle.js';
import { isFromNetwork } from '../../services/core/auth/sessions/network-level.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { roomPostBound } from '../room-post-bound.js';
import { parseOrRefuse, roomRoute, type RoomCaller } from '../room-route.js';
import type { CallerKind, RoomAuthorInstall } from './room-author-harness.js';

/** The nine deleted hand routes, as they were. */
export function deletedRoomWrites(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const accepted = (entry: PostedEntry): PostToRoomResponse => ({
    accepted: true,
    entryId: entry.id,
    seq: entry.seq,
    ...(entry.dispatch
      ? { triggered: entry.dispatch.triggered, skipped: entry.dispatch.skipped }
      : {}),
  });
  const postBound = (
    roomId: string,
    facts: Parameters<typeof roomPostBound>[0],
    caller: RoomCaller
  ) => roomPostBound(facts, getRoomService().getRoom(roomId, caller.viewer())?.kind, caller().kind);

  router.post('/', (c) => {
    const body = parseOrRefuse(c, CreateRoomRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /', async (caller) => {
      const { created, ...room } = getRoomService().createRoom(body, caller.viewer());
      if (created) await tryGetRoomRepoService()?.setUpForNewRoom(room.id, caller.viewer());
      return c.json(room, created ? 201 : 200);
    });
  });
  router.patch('/:id', (c) => {
    const body = parseOrRefuse(c, UpdateRoomRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'PATCH /:id', (caller) =>
      c.json(getRoomService().updateRoom(c.req.param('id'), caller.viewer(), body))
    );
  });
  router.post('/:id/entries', (c) => {
    const body = parseOrRefuse(c, PostToRoomRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/entries', (caller) => {
      const entry = getRoomService().post(
        c.req.param('id'),
        caller.viewer(),
        {
          authorId: caller().id,
          text: body.text,
          sessionId: body.sessionId,
          attachmentIds: body.attachmentIds,
        },
        caller().kind === 'agent',
        postBound(c.req.param('id'), honoRequestFacts(c), caller)
      );
      return c.json(accepted(entry), 202);
    });
  });
  router.post('/:id/entries/:entryId/reactions', (c) => {
    const body = parseOrRefuse(c, ToggleReactionRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/entries/:entryId/reactions', (caller) => {
      const entryId = c.req.param('entryId');
      const { reacted, frequents } = getRoomService().toggleReaction(
        c.req.param('id'),
        entryId,
        caller.viewer(),
        body.emoji,
        body.on
      );
      return c.json({ accepted: true, entryId, emoji: body.emoji, reacted, frequents }, 202);
    });
  });
  router.post('/:id/members', (c) => {
    const body = parseOrRefuse(c, AddRoomMemberRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/members', (caller) =>
      c.json(getRoomService().addMember(c.req.param('id'), caller.viewer(), body), 201)
    );
  });
  router.patch('/:id/members/:authorId', (c) => {
    const body = parseOrRefuse(c, UpdateMembershipRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'PATCH /:id/members/:authorId', (caller) =>
      c.json(
        getRoomService().updateMembership(
          c.req.param('id'),
          caller.viewer(),
          c.req.param('authorId'),
          body.responseMode
        )
      )
    );
  });
  router.patch('/authors/:authorId/handle', (c) => {
    const body = parseOrRefuse(c, SetAuthorHandleRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'PATCH /authors/:authorId/handle', (caller) => {
      if (caller().kind !== 'human') {
        throw new RoomError('OPERATOR_ONLY', 'Only a person can change a handle.');
      }
      const service = getRoomService();
      const authorId = c.req.param('authorId');
      const facts = honoRequestFacts(c);
      const target = service.authorRegistry.getById(authorId);
      if (target && target.kind !== 'human' && isFromNetwork(facts) && !facts.connectionEncrypted) {
        return problem(c, 'not_from_network', {
          detail: 'Renaming an agent needs a secure connection.',
        });
      }
      return c.json(toAuthorRef(renameAuthorHandle(service, caller().id, authorId, body.handle)));
    });
  });
  router.post('/:id/threads', (c) => {
    const body = parseOrRefuse(c, PostThreadReplyRequestSchema, readJsonBody(c));
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/threads', (caller) => {
      const entry = getRoomService().post(
        c.req.param('id'),
        caller.viewer(),
        {
          authorId: caller().id,
          text: body.text,
          sessionId: body.sessionId,
          replyTo: body.rootEntryId,
          attachmentIds: body.attachmentIds,
        },
        caller().kind === 'agent',
        postBound(c.req.param('id'), honoRequestFacts(c), caller)
      );
      return c.json(accepted(entry), 202);
    });
  });
  router.post('/:id/members/:authorId/reseat', (c) => {
    const body = parseOrRefuse(c, ReseatSeatRequestSchema, readJsonBody(c) ?? {});
    if (body instanceof Response) return body;
    return roomRoute(c, 'POST /:id/members/:authorId/reseat', async (caller) =>
      c.json(
        await getRoomService().reseatAgent(
          c.req.param('id'),
          c.req.param('authorId'),
          caller.viewer(),
          { ...(body.account !== undefined ? { accountId: body.account } : {}) }
        )
      )
    );
  });
  return router;
}

/** Who asks, as the rows name them. */
export const ROWS = [
  'owner',
  'person, login off',
  'agent seat',
  'program key',
  'network',
  'unverified',
  'revoked agent',
] as const;
/** One row. */
export type Row = (typeof ROWS)[number];
const KIND: Record<Exclude<Row, 'revoked agent'>, CallerKind> = {
  owner: 'person, login on',
  'person, login off': 'person, login off',
  'agent seat': 'verified agent',
  'program key': 'program key',
  network: 'network',
  unverified: 'unverified token',
};

/** One write: its method, its path under `/api/rooms`, its body, and the ids its path names. */
export interface Write {
  readonly id: string;
  readonly method: 'post' | 'put' | 'patch' | 'delete';
  readonly path: string;
  readonly params: object;
  readonly body: object;
}

/** What one door answered. */
export interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** A body with what differs between two runs of one write taken out: ids it made, and times. */
function settled(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value ?? null, (key, field: unknown) => {
      if (key === 'seq' || key === 'joinedSeq' || key === 'lastReadSeq') return 0;
      if (typeof field !== 'string') return field;
      if (/^[0-9A-HJKMNP-TV-Z]{26}$/.test(field)) return '<id>';
      return /^\d{4}-\d\d-\d\dT/.test(field) ? '<time>' : field;
    })
  );
}

async function answerOf(req: Test, body: object): Promise<Answer> {
  const res = await req.send(body);
  return { status: res.status, body: settled(res.body) as Record<string, unknown> };
}

/**
 * The doors of one install: the deleted hand route (`/api/twin`), the REST path and `/invoke`.
 *
 * @param install - The install, serving all three.
 */
export function doorsOf(install: RoomAuthorInstall) {
  const ask = (row: Row, method: Write['method'], url: string): Test =>
    row === 'revoked agent'
      ? install.asRevokedAgent(method, url)
      : install.as(KIND[row], method, url);
  const hand = (row: Row, w: Write) => answerOf(ask(row, w.method, `/api/twin${w.path}`), w.body);
  const rest = (row: Row, w: Write) => answerOf(ask(row, w.method, `/api/rooms${w.path}`), w.body);
  const invoke = (row: Row, w: Write) =>
    answerOf(ask(row, 'post', `/api/capabilities/${w.id}/invoke`), { ...w.params, ...w.body });
  return { hand, rest, invoke };
}

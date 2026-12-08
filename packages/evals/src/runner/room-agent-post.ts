/**
 * Posting into a room AS AN AGENT, through the agent's own `post_to_room` tool
 * path (`rooms.post`), the way an injected `dorkos` server would from inside a
 * turn.
 *
 * Split out of `room-drive.ts` after the two rooms tool-post evals went red on
 * Linux CI only: the post answered `200 { posted: false }` and the cases
 * read that as success, so the log never said why.
 *
 * @module runner/room-agent-post
 */
import { mintAgentToken, roomFetch, RoomDriveError } from './room-drive.js';

/**
 * Post AS AN AGENT through the capability route with a real identity header.
 *
 * @param opts.baseUrl - The running harness server.
 * @param opts.roomId - The room to post in.
 * @param opts.agentPath - The posting agent's registered directory.
 * @param opts.text - What to say.
 * @returns Whether the call was accepted and, when it was, whether the post landed
 *   (`posted`), and why not (`reason`, `handedOff`).
 */
export async function postAsAgent(opts: {
  baseUrl: string;
  roomId: string;
  agentPath: string;
  text: string;
}): Promise<{
  ok: boolean;
  code?: string;
  posted?: boolean;
  reason?: string;
  handedOff?: boolean;
}> {
  const token = await mintAgentToken({ baseUrl: opts.baseUrl, agentPath: opts.agentPath });
  const res = await fetch(`${opts.baseUrl}/api/capabilities/rooms.post/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DorkOS-Agent': token },
    body: JSON.stringify({ roomId: opts.roomId, text: opts.text }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    code?: string;
    posted?: boolean;
    reason?: string;
    handedOff?: boolean;
  };
  if (!res.ok) return { ok: false, ...(body.code ? { code: body.code } : {}) };
  // A 200 can still say the post did not land (a stale read, a hand-off).
  return {
    ok: true,
    ...(body.posted !== undefined ? { posted: body.posted } : {}),
    ...(body.reason ? { reason: body.reason } : {}),
    ...(body.handedOff !== undefined ? { handedOff: body.handedOff } : {}),
  };
}

/**
 * Wait until the room's agent has read the newest entry the person posted.
 *
 * A room turn's run moves its agent's read cursor to the trigger when it records
 * `started` (`waiting-runs.ts` `markStarted`), and an in-turn `post_to_room` always
 * comes after that. A harness post made from outside the turn can beat it: the
 * working indicator shows before `started` on a slow runner, and the stale-post
 * check then holds the post (`reason: 'new_messages'`). Linux CI hit exactly that.
 *
 * Reads the room's FIRST agent member: right for the one-agent rooms that post
 * this way today; a two-agent room would need the posting agent's author id.
 *
 * @param opts.baseUrl - The running harness server.
 * @param opts.roomId - The room.
 * @param opts.timeoutMs - How long to wait; defaults to 15 s.
 * @throws When the agent's cursor does not reach the person's newest entry in time.
 */
export async function waitForAgentRead(opts: {
  baseUrl: string;
  roomId: string;
  timeoutMs?: number;
}): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
  for (;;) {
    const room = await roomFetch<{
      viewerAuthorId?: string;
      members?: { lastReadSeq: number; author?: { kind?: string } }[];
    }>(opts.baseUrl, `/api/rooms/${opts.roomId}`, { method: 'GET' });
    const page = await roomFetch<{ entries?: { seq: number; authorId: string }[] }>(
      opts.baseUrl,
      `/api/rooms/${opts.roomId}/entries`,
      { method: 'GET' }
    );
    const mine = (page?.entries ?? []).filter((e) => e.authorId === room?.viewerAuthorId);
    // Nothing from the person yet: there is no trigger to have read.
    if (mine.length === 0) return;
    const target = Math.max(...mine.map((e) => e.seq));
    const last = room?.members?.find((m) => m.author?.kind === 'agent')?.lastReadSeq ?? -1;
    if (last >= target) return;
    if (Date.now() > deadline) {
      throw new RoomDriveError(
        `the agent's read cursor stayed at ${last}, short of the trigger at ${target}`,
        'TURN_NOT_STARTED'
      );
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}

/**
 * Post AS AN AGENT from mid-turn, and fail loudly unless the post landed.
 *
 * Waits first until the turn has read its trigger ({@link waitForAgentRead}), as a
 * post from inside the turn always has, then posts and throws on a refusal or a
 * `posted: false`, naming `reason` and `handedOff`.
 *
 * @param opts - As {@link postAsAgent}.
 */
export async function postAsAgentOrThrow(opts: Parameters<typeof postAsAgent>[0]): Promise<void> {
  await waitForAgentRead({ baseUrl: opts.baseUrl, roomId: opts.roomId });
  const r = await postAsAgent(opts);
  if (r.ok && r.posted !== false) return;
  throw new RoomDriveError(
    `post_to_room did not land: ok=${r.ok} code=${r.code ?? '-'} posted=${String(r.posted)} ` +
      `reason=${r.reason ?? '-'} handedOff=${String(r.handedOff)}`,
    'POST_REJECTED'
  );
}

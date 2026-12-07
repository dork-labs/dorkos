/**
 * Targeted rows for the places a read of the code could not settle alone (CLD-578): lookups by
 * id without the space (a reply's parent, a thread's root, an upload's pre-check, the files of a
 * list of entries), the space router mounted under `/communities/:communityId`, a live stream
 * while another space posts, and a signed file link. The census covers each route as a whole;
 * these pin the exact case.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachmentsForEntries } from '../../routes/community/attachments.js';
import { expectStatus } from '../tenancy-test-harness.js';
import { seededIds, spacePath, startIsolationWorld, type IsolationWorld } from './fixture.js';
import { buildFingerprinter, changedTables, send, type Fingerprinter } from './probe.js';

let world: IsolationWorld;
let prints: Fingerprinter;

beforeAll(async () => {
  world = await startIsolationWorld('isolation_sweep');
  prints = await buildFingerprinter(world, []);
}, 300_000);

afterAll(async () => {
  await world?.close();
});

function expectNothingOf(text: string) {
  for (const marker of [world.B.marker, world.C.marker]) expect(text).not.toContain(marker);
  for (const id of seededIds(world)) expect(text).not.toContain(id);
}

async function entryCount(communityId: string) {
  const { rows } = await world.h.pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM entries WHERE community_id=$1',
    [communityId]
  );
  return rows[0].n;
}

describe('lookups by id without the space', () => {
  it('refuses a reply whose parent is in another space, and writes nothing', async () => {
    // Purpose: fails if a reply in A can hang off, or land beside, an entry of B or C.
    const { A, aChannel, B, C, callers } = world;
    const before = await prints.take();
    const aEntries = await entryCount(A);
    for (const caller of [callers.member, callers.agent]) {
      for (const parent of [B.ids.entry!, B.ids.reply!, C.ids.entry!]) {
        const res = await send(
          world,
          'POST',
          `${spacePath(A)}/channels/${aChannel}/entries`,
          caller,
          {
            body: { text: 'census reply', parentEntryId: parent, idempotencyKey: randomUUID() },
          }
        );
        expect(res.status).toBe(404);
        expectNothingOf(res.text.replace(parent, ''));
      }
    }
    expect(await entryCount(A)).toBe(aEntries);
    expect(changedTables(before, await prints.take())).toEqual([]);
  });

  it('refuses a thread of another space, and shows nothing of it', async () => {
    // Purpose: fails if A's caller can read any entry of a B or C thread through A's channel.
    const { A, aChannel, B, C, callers } = world;
    const path = (thread: string) =>
      `${spacePath(A)}/channels/${aChannel}/entries?thread=${thread}`;
    for (const caller of [callers.member, callers.agent]) {
      for (const root of [B.ids.entry!, C.ids.entry!, randomUUID()]) {
        const res = await send(world, 'GET', path(root), caller);
        expect(res.status).toBe(404);
        expectNothingOf(res.text.replace(root, ''));
      }
    }
  });

  it("refuses an upload aimed at another space's channel, and stores nothing", async () => {
    // Purpose: fails if the upload's pre-check by channel id lets a file land in B, or counts
    // against B's storage, or says anything about B's channel.
    const { A, B, callers } = world;
    const before = await prints.take();
    const keys = (await world.h.blobStore.listNamespace()).keys.length;
    for (const caller of [callers.member, callers.agent]) {
      for (const path of [
        `${spacePath(A)}/channels/${B.ids.channel}/attachments`,
        `${spacePath(B.id)}/channels/${B.ids.channel}/attachments`,
      ]) {
        const bytes = 'census foreign upload';
        const res = await send(world, 'POST', path, caller, {
          raw: bytes,
          headers: {
            'content-type': 'text/plain',
            // B's own upload's idempotency key, so the pre-check would find B's row if unscoped.
            'idempotency-key': `${B.marker}-file`,
            'x-file-name': 'census.txt',
            'x-file-size': String(Buffer.byteLength(bytes)),
          },
        });
        expect([401, 403, 404]).toContain(res.status);
        expectNothingOf(res.text.replaceAll(B.ids.channel!, '').replaceAll(B.id, ''));
      }
    }
    expect((await world.h.blobStore.listNamespace()).keys.length).toBe(keys);
    expect(changedTables(before, await prints.take())).toEqual([]);
  });

  it('lists only the files of the entries it is given, which callers scope first', async () => {
    // Purpose: fails if the files-of-entries helper returns a file for an entry it was not given.
    const { h, B, C } = world;
    const client = await h.pool.connect();
    try {
      const files = await attachmentsForEntries(client, [B.ids.entry!]);
      const ids = [...files.values()].flat().map((file) => file.id);
      expect(ids).toEqual([B.ids.attachment]);
      expect(ids).not.toContain(C.ids.attachment);
      expect((await attachmentsForEntries(client, [])).size).toBe(0);
    } finally {
      client.release();
    }
  });
});

describe('the space router under /communities/:communityId', () => {
  it('resolves the space from the path for every caller kind', async () => {
    // Purpose: fails if the mounted router does not see the space id in its path, so a caller
    // in A could act in B by naming it, or A's own path stopped working.
    const { A, B, C, aChannel, callers } = world;
    for (const caller of [callers.member, callers.owner, callers.agent, callers.grant]) {
      const own = await send(world, 'GET', `${spacePath(A)}/channels/${aChannel}/entries`, caller);
      expect(own.status).toBe(200);
      for (const other of [B, C]) {
        const res = await send(world, 'GET', `${spacePath(other.id)}/channels`, caller);
        expect([401, 403, 404]).toContain(res.status);
        expectNothingOf(res.text.replaceAll(other.id, ''));
      }
    }
    // Three spaces: the unqualified form must make every caller choose one.
    const bare = await send(world, 'GET', '/api/v1/channels', callers.member);
    expect(bare.status).toBe(409);
  });
});

describe('live streams', () => {
  it("never carries another space's posts to A's open stream", async () => {
    // Purpose: fails if a stream A's caller holds open delivers anything B or C posts meanwhile.
    const { h, A, aChannel, B, C, callers } = world;
    const controller = new AbortController();
    const stream = await fetch(`${h.baseUrl}${spacePath(A)}/channels/${aChannel}/events`, {
      headers: { cookie: callers.member.cookie!, origin: h.config.publicUrl },
      signal: controller.signal,
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const reading = (async () => {
      for (;;) {
        const part = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (part.done) return;
        seen += decoder.decode(part.value, { stream: true });
      }
    })();
    for (const t of [B, C]) {
      await expectStatus(
        await h.call(`${spacePath(t.id)}/channels/${t.ids.channel}/entries`, {
          cookie: t.people.memberCookie,
          body: { text: `${t.marker} live text`, idempotencyKey: randomUUID() },
        }),
        201,
        'post in other space'
      );
    }
    // A's own post is the proof the stream was live while B and C posted.
    const mine = `census-own-${randomUUID()}`;
    await expectStatus(
      await h.call(`${spacePath(A)}/channels/${aChannel}/entries`, {
        cookie: callers.owner.cookie,
        body: { text: mine, idempotencyKey: randomUUID() },
      }),
      201,
      'post in A'
    );
    for (let i = 0; i < 50 && !seen.includes(mine); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    controller.abort();
    await reading;
    expect(seen).toContain(mine);
    expectNothingOf(seen);
  });
});

describe('signed file links', () => {
  it("mints no link to another space's file or export", async () => {
    // Purpose: fails if A's caller can get a signed download address for a file or export of B.
    const { A, B, callers } = world;
    for (const caller of [callers.member, callers.owner, callers.agent]) {
      for (const path of [
        `${spacePath(A)}/attachments/${B.ids.attachment}/link`,
        `${spacePath(B.id)}/attachments/${B.ids.attachment}/link`,
        `${spacePath(A)}/exports/${B.ids.export}/link`,
      ]) {
        const res = await send(world, 'POST', path, caller, { body: {} });
        expect([401, 403, 404]).toContain(res.status);
        expect(res.text).not.toContain('/u/');
      }
    }
  });
});

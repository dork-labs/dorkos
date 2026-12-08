/**
 * Targeted checks beside the census, each on one case: a reply's parent, a thread's root, an
 * upload's pre-check and the files of a list of entries stay in the caller's space; the space
 * router under `/communities/:communityId` takes its space from the path; a live stream carries
 * only its own space; and file links are only for the caller's space.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachmentsForEntries } from '../../routes/community/attachments.js';
import { expectStatus } from '../tenancy-test-harness.js';
import {
  otherSecrets,
  seededIds,
  spacePath,
  startIsolationWorld,
  type Caller,
  type IsolationWorld,
} from './fixture.js';
import { buildFingerprinter, changedTables, send, type Fingerprinter } from './probe.js';

let world: IsolationWorld;
let prints: Fingerprinter;

beforeAll(async () => {
  world = await startIsolationWorld('isolation_sweep');
  expect(world.unseeded).toEqual([]);
  prints = await buildFingerprinter(world);
}, 300_000);

afterAll(async () => {
  await world?.close();
});

function expectNothingOf(text: string) {
  for (const t of [world.B, world.C]) {
    expect(text).not.toContain(t.marker);
    expect(text).not.toContain(t.nameMarker);
  }
  for (const needle of [...seededIds(world), ...otherSecrets(world)]) {
    expect(text).not.toContain(needle);
  }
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

  it('answers a thread of another space exactly as one that does not exist', async () => {
    // Purpose: fails if A's caller can read any entry of a B or C thread through A's channel, or
    // tell a real entry id of another space from a made-up one by the answer.
    const { A, aChannel, B, C, callers } = world;
    const path = (thread: string) =>
      `${spacePath(A)}/channels/${aChannel}/entries?thread=${thread}`;
    const bodyOf = async (thread: string, caller: Caller) => {
      const res = await world.h.call(path(thread), {
        cookie: caller.cookie,
        bearer: caller.bearer,
      });
      expect(res.status).toBe(404);
      return res.text();
    };
    for (const caller of [callers.member, callers.agent]) {
      const missing = await bodyOf(randomUUID(), caller);
      for (const root of [B.ids.entry!, B.ids.reply!, C.ids.entry!]) {
        const foreign = await bodyOf(root, caller);
        expect(foreign).toBe(missing);
        expectNothingOf(foreign);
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
            // The same key B's own upload used: the pre-check must look only in the caller's space.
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
    const post = async (communityId: string, channelId: string, cookie: string, text: string) =>
      expectStatus(
        await h.call(`${spacePath(communityId)}/channels/${channelId}/entries`, {
          cookie,
          body: { text, idempotencyKey: randomUUID() },
        }),
        201,
        'post'
      );
    const arrives = async (text: string) => {
      for (let i = 0; i < 50 && !seen.includes(text); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(seen).toContain(text);
    };
    // A's first post arriving proves the stream is listening before B and C post; A's second
    // arriving proves it still was after they had.
    const first = `census-own-${randomUUID()}`;
    await post(A, aChannel, callers.owner.cookie!, first);
    await arrives(first);
    for (const t of [B, C]) {
      await post(t.id, t.ids.channel!, t.people.memberCookie, `${t.marker} live text`);
    }
    const second = `census-own-${randomUUID()}`;
    await post(A, aChannel, callers.owner.cookie!, second);
    await arrives(second);
    controller.abort();
    await reading;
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

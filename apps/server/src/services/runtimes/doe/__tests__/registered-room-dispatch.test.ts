/** @vitest-environment node */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { HistoryMessage } from '@dorkos/shared/types';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import {
  ROOM_RECEIPT_EMOJI,
  type RoomEntry,
  type RoomSignalEvent,
  type RoomWithRoster,
} from '@dorkos/shared/room-schemas';
import { collectDurableEventsAt, type SseFrame } from '@dorkos/test-utils/sse-test-helpers';
import { protocolFixture } from '../../../../../../../packages/doe/src/__tests__/protocol-fixture.js';
import { openRoomStream } from '../../../../../../../packages/evals/src/runner/room-drive.js';
import {
  BOOT_HOOK_TIMEOUT_MS,
  CLOSE_HOOK_TIMEOUT_MS,
  bootComposedServer,
  type ComposedServer,
} from '../../../../http/__tests__/contract/harness.js';

const PUBLIC_REPLY = 'The fixture has three ordered tasks.';
const PRIVATE_REPLY = 'Private fixture planning stays in the session.';
const ROOM_SETTLEMENT_MS = 55_000;
const CASE_TIMEOUT_MS = 90_000;

function progressFor(frames: SseFrame[], authorId: string, entryId: string) {
  return frames
    .filter(({ event }) => event === 'signal')
    .map(({ data }) => data as RoomSignalEvent)
    .filter(
      (signal) =>
        signal.signal === 'progress' && signal.authorId === authorId && signal.entryId === entryId
    );
}

// The unrelated startup probe is isolated with a POSIX executable.
describe.skipIf(process.platform === 'win32')('registered Doe room dispatch', () => {
  let server: ComposedServer | undefined;
  let root: string;
  let agentPath: string;
  let data: string;
  const client = randomUUID();

  async function call<T>(method: string, path: string, status: number, body?: object): Promise<T> {
    const origin = server!.baseUrl;
    const res = await fetch(origin + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Client-Id': client },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    expect(res.status, method + ' ' + path + ': ' + text.slice(0, 300)).toBe(status);
    return JSON.parse(text) as T;
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'doe-room-dispatch-')));
    agentPath = join(root, 'doe-proof');
    await mkdir(agentPath);
    // This contract uses the ordinary runtime registration and capability listener.
    // The only inference choice the fixture makes is the private scripted wire.
    const warmupFixture = join(root, 'claude-startup-fixture');
    await writeFile(
      warmupFixture,
      [
        '#!/bin/sh',
        'case "${HOME-}" in */dorkos-contract-*/home) ;; *) exit 97 ;; esac',
        '[ "${CLAUDE_CONFIG_DIR-}" = "${HOME%/home}/claude" ] || exit 98',
        'printf "%s\\n" "isolated startup no-op" >> "${0%/*}/claude-startup.receipt"',
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o700, flag: 'wx' }
    );
    // The contract harness discards each process home on close. Keep only
    // the DorkOS data inside this suite's private root across the two boots.
    data = join(root, 'dork');
    await mkdir(data, { mode: 0o700 });
    await writeFile(
      join(data, 'config.json'),
      JSON.stringify({
        runtimes: {
          codex: { enabled: false },
          opencode: { enabled: false },
          doe: { enabled: true },
        },
      })
    );
    await boot();
    const registered = await call<{ runtime: string; name: string }>(
      'POST',
      '/api/mesh/agents',
      201,
      {
        path: agentPath,
        scanRoot: root,
        overrides: { name: 'doe-proof', runtime: 'doe', behavior: { responseMode: 'silent' } },
      }
    );
    expect(registered).toMatchObject({ name: 'doe-proof', runtime: 'doe' });
  }, BOOT_HOOK_TIMEOUT_MS);

  async function boot() {
    await rm(join(root, 'claude-startup.receipt'), { force: true });
    const denyNetwork = 'http://127.0.0.1:9';
    server = await bootComposedServer({
      DORK_HOME: data,
      DORKOS_TEST_RUNTIME: 'false',
      DORKOS_CLAUDE_CLI_PATH: join(root, 'claude-startup-fixture'),
      DORKOS_NO_ROOM_INTRODUCTIONS: 'true',
      DORKOS_CLOUD_CREDITS: '0',
      DORKOS_BOUNDARY: root,
      CODEX_HOME: join(root, 'codex'),
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_CACHE_HOME: join(root, 'cache'),
      XDG_STATE_HOME: join(root, 'state'),
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      OPENAI_API_KEY: '',
      OPENROUTER_API_KEY: '',
      CODEX_API_KEY: '',
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: denyNetwork,
      HTTPS_PROXY: denyNetwork,
      ALL_PROXY: denyNetwork,
      NO_PROXY: '127.0.0.1,localhost',
      http_proxy: denyNetwork,
      https_proxy: denyNetwork,
      all_proxy: denyNetwork,
      no_proxy: '127.0.0.1,localhost',
    });
    await vi.waitFor(
      async () => {
        const receipt = await readFile(join(root, 'claude-startup.receipt'), 'utf8');
        expect(receipt.split('\n')).toContain('isolated startup no-op');
      },
      { timeout: 10_000 }
    );
    console.info('Confirmed isolated no-op startup executable in the contract test home.');
    const config = await call<{ dorkHome: string }>('GET', '/api/config', 200);
    expect(await realpath(config.dorkHome)).toBe(data);
  }

  async function close() {
    await server?.close();
    server = undefined;
  }

  afterAll(async () => {
    // Keep the shared data if the harness cannot confirm the child's exit.
    await close();
    if (root) await rm(root, { recursive: true, force: true });
  }, CLOSE_HOOK_TIMEOUT_MS);

  async function configure(endpoint: string) {
    const inference: DoeInferenceConfig = {
      source: 'local',
      provider: 'room-proof-fixture',
      protocol: 'openai-chat-completions',
      endpoint,
      model: 'fixture-model',
      contextWindow: 32_000,
      maxOutputTokens: 512,
    };
    await call('PUT', '/api/runtimes/doe/inference', 200, inference);
    const saved = await call<{ inference: DoeInferenceConfig; hasKey: boolean }>(
      'GET',
      '/api/runtimes/doe/inference',
      200
    );
    expect(saved).toMatchObject({ inference, hasKey: false });
  }

  async function drive(addressed: boolean) {
    if (!server) await boot(); // The restart case retires both hosts even in a shuffled run.
    const room = await call<RoomWithRoster>('POST', '/api/rooms', 201, {
      kind: 'channel',
      title: addressed ? 'Addressed Doe proof' : 'Quiet Doe proof',
      slug: addressed ? 'doe-addressed-proof' : 'doe-quiet-proof',
      agentPaths: [agentPath],
    });
    const members = room.members.filter(({ author }) => author.kind === 'agent');
    expect(members).toHaveLength(1);
    const seat = members[0]!;
    expect(seat.author.handle).toBeTruthy();
    const prefix = '/api/rooms/' + room.id;
    await call('PATCH', prefix + '/members/' + seat.authorId, 200, {
      responseMode: addressed ? 'mention-only' : 'always',
    });
    const entries = async () =>
      (await call<{ entries: RoomEntry[] }>('GET', prefix + '/entries?limit=30', 200)).entries;
    const before = await entries();

    const wire = await protocolFixture('openai-completions', {
      holdFirst: true,
      textChunks: [PRIVATE_REPLY],
      ...(addressed
        ? {
            tool: 'post_to_room',
            toolOnRequest: 2,
            toolArguments: { roomId: room.id, text: PUBLIC_REPLY },
          }
        : {}),
    });
    let stream: ReturnType<typeof openRoomStream> | undefined;
    try {
      await configure(wire.endpoint);
      const roomStream = openRoomStream({
        baseUrl: server!.baseUrl,
        roomId: room.id,
        timeoutMs: ROOM_SETTLEMENT_MS,
      });
      stream = roomStream;
      await roomStream.ready;
      // Send a burst after setup. Only the trigger belongs on the user channel.
      const prior = 'The plan needs a weather backup.';
      const earlier = addressed
        ? await call<{ entryId: string }>('POST', prefix + '/entries', 202, { text: prior })
        : undefined;
      const text = addressed
        ? '@' + seat.author.handle + ' Please give the room a short plan.'
        : 'The planning window is tomorrow.';
      const accepted = await call<{ accepted: boolean; entryId: string }>(
        'POST',
        prefix + '/entries',
        202,
        { text }
      );
      expect(accepted.accepted).toBe(true);

      await vi.waitFor(
        () => {
          expect(wire.bodies).toHaveLength(1);
          expect(
            progressFor(roomStream.frames(), seat.authorId, accepted.entryId).map(
              ({ state }) => state
            )
          ).toContain('working');
        },
        { timeout: ROOM_SETTLEMENT_MS }
      );
      expect(wire.paths).toEqual(['/v1/chat/completions']);
      const messages = wire.bodies[0]?.messages as Array<{ role: string; content: unknown }>;
      const blocks = messages.flatMap(({ role, content }) =>
        role === 'system' && typeof content === 'string'
          ? (content.match(/^<room_context>$[\s\S]*?^<\/room_context>$/gm) ?? [])
          : []
      );
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.includes(accepted.entryId)).toBe(true);
      if (earlier) expect(blocks[0]?.includes(prior)).toBe(true);
      expect(messages.filter(({ role }) => role === 'user')).toMatchObject([{ content: text }]);
      const busy = await call<RoomWithRoster>('GET', prefix, 200);
      expect(busy.workingAgents).toEqual([expect.objectContaining({ authorId: seat.authorId })]);
      wire.release();

      const roomFrames = await roomStream.settle({
        quietMs: ROOM_SETTLEMENT_MS,
        settleWhen: (frames) =>
          progressFor(frames, seat.authorId, accepted.entryId).some(
            ({ state }) => state === 'done'
          ),
      });
      expect(
        progressFor(roomFrames, seat.authorId, accepted.entryId).filter(
          ({ state }) => state === 'done'
        )
      ).toEqual([expect.objectContaining({ outcome: addressed ? 'answered' : 'silent' })]);
      await vi.waitFor(
        async () => {
          expect((await call<RoomWithRoster>('GET', prefix, 200)).workingAgents).toEqual([]);
        },
        { timeout: 10_000 }
      );

      const { bindings } = await call<{ bindings: Array<{ authorId: string; sessionId: string }> }>(
        'GET',
        prefix + '/sessions',
        200
      );
      expect(bindings).toEqual([expect.objectContaining({ authorId: seat.authorId })]);
      const sessionId = bindings[0]!.sessionId;
      const session = await call<{ id: string; runtime: string }>(
        'GET',
        '/api/sessions/' + sessionId + '?cwd=' + encodeURIComponent(agentPath),
        200
      );
      expect(session).toMatchObject({ id: sessionId, runtime: 'doe' });

      const durable = await collectDurableEventsAt(server!.baseUrl, sessionId, {
        after: 0,
        cwd: agentPath,
        until: (frames) => frames.some(({ event }) => event === 'turn_end' || event === 'snapshot'),
      });
      expect(durable.status).toBe(200);
      expect(durable.frames.filter(({ event }) => event === 'turn_start')).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            roomMessage: expect.objectContaining({ roomId: room.id, entryId: accepted.entryId }),
          }),
        }),
      ]);
      expect(
        durable.frames.filter(({ event }) => event === 'error' || event === 'snapshot')
      ).toEqual([]);
      expect(durable.frames.filter(({ event }) => event === 'turn_end')).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ terminalReason: 'completed' }) }),
      ]);
      const privateDeltas = durable.frames.filter(({ event }) => event === 'text_delta');
      expect(JSON.stringify(privateDeltas)).toContain(PRIVATE_REPLY);
      const calls = durable.frames.filter(({ event }) => event === 'tool_call');
      if (addressed) {
        expect(calls).toEqual([
          expect.objectContaining({ data: expect.objectContaining({ toolName: 'post_to_room' }) }),
        ]);
      } else {
        expect(calls).toEqual([]);
      }

      const timeline = await entries();
      const trigger = timeline.find(({ id }) => id === accepted.entryId);
      expect(trigger).toMatchObject({ body: expect.objectContaining({ text }), reactions: [] });
      expect(trigger?.mentions).toEqual(addressed ? [seat.authorId] : []);
      expect(JSON.stringify(timeline)).not.toContain(PRIVATE_REPLY);
      const sent = timeline.filter(({ id }) => !before.some((entry) => entry.id === id));
      const received = earlier ? [earlier.entryId, accepted.entryId] : [accepted.entryId];
      const roomToolReplies = sent.filter(({ id }) => !received.includes(id));
      // Each gathered post gets its own receipt. Both clear before the turn's done signal.
      expect(
        roomStream
          .frames()
          .filter(({ event }) => event === 'reaction')
          .map(({ data }) => data)
      ).toEqual([
        ...received.map((entryId) => ({
          type: 'reaction',
          entryId,
          reactions: [
            { emoji: ROOM_RECEIPT_EMOJI, authorIds: [seat.authorId], firstAt: expect.any(String) },
          ],
        })),
        ...received.map((entryId) => ({ type: 'reaction', entryId, reactions: [] })),
      ]);
      if (addressed) {
        expect(roomToolReplies).toEqual([
          expect.objectContaining({
            kind: 'post',
            authorId: seat.authorId,
            sessionId,
            cascadeRoot: accepted.entryId,
            body: expect.objectContaining({ text: PUBLIC_REPLY, answersEntryId: accepted.entryId }),
          }),
        ]);
        expect(
          roomFrames.filter(
            ({ event, data }) =>
              event === 'entry' &&
              (data as { entry?: RoomEntry }).entry?.id === roomToolReplies[0]!.id
          )
        ).toHaveLength(1);
        expect(wire.requests()).toBe(3);
        expect(JSON.stringify(wire.bodies[1]?.messages)).toContain(
          'If your answer is for the room, use post_to_room'
        );
      } else {
        expect(roomToolReplies).toEqual([]);
        expect(timeline.filter(({ id }) => id !== accepted.entryId)).toEqual(before);
        expect(wire.requests()).toBe(1);
      }
    } finally {
      stream?.close();
      wire.release();
      await wire.close();
    }
  }

  it(
    'persists exactly one addressed Doe room reply from the ordinary dispatcher',
    { timeout: CASE_TIMEOUT_MS },
    async () => {
      await drive(true);
    }
  );

  it(
    'settles an unaddressed Doe room turn privately and clears its working claim',
    { timeout: CASE_TIMEOUT_MS },
    async () => {
      await drive(false);
    }
  );

  it(
    'RT-SES-03: resumes the same Doe conversation across API hosts and keeps a fresh chat separate',
    { timeout: BOOT_HOOK_TIMEOUT_MS + CLOSE_HOOK_TIMEOUT_MS + CASE_TIMEOUT_MS },
    async () => {
      const seed = { role: 'user', content: 'Please remember the cedar box.' };
      const follow = { role: 'user', content: 'Please continue the list.' };
      const answer = { role: 'assistant', content: 'The item is recorded.' };
      const exchange = [seed, answer];
      const wire = await protocolFixture('openai-completions', { textChunks: [answer.content] });

      async function send(content: string, previous?: { chat: string; runId: string }) {
        const chat = previous?.chat ?? randomUUID();
        const prefix = '/api/sessions/' + chat;
        const result = await call<{ sessionId: string }>('POST', prefix + '/messages', 202, {
          cwd: agentPath,
          content,
          ...(!previous && { create: true, runtime: 'doe' }),
        });
        expect(result.sessionId).toBe(chat);
        const run = await vi.waitFor(
          async () => {
            const { runs } = await call<{ runs: ChatRun[] }>('GET', prefix + '/runs', 200);
            const last = runs.at(-1);
            expect(last?.id).not.toBe(previous?.runId);
            expect(last?.ending).toBeTruthy();
            return last!;
          },
          { timeout: ROOM_SETTLEMENT_MS }
        );
        expect(run).toMatchObject({
          ending: 'completed',
          openedBy: 'caller',
          attempt: 1,
          waitingOnPerson: false,
        });
        return { chat, runId: run.id };
      }

      async function history(chat: string) {
        const prefix = '/api/sessions/' + chat;
        expect(await call('GET', prefix, 200)).toMatchObject({ id: chat, runtime: 'doe' });
        const { messages } = await call<{ messages: HistoryMessage[] }>(
          'GET',
          prefix + '/messages',
          200
        );
        return messages.map(({ role, content, toolCalls }) => {
          expect(toolCalls?.length ?? 0).toBe(0);
          return { role, content };
        });
      }

      function nativeRoles(chat: string) {
        const db = new Database(join(data, 'runtimes', 'doe', 'models.sqlite'), {
          readonly: true,
          fileMustExist: true,
        });
        try {
          return db
            .prepare(
              "SELECT json_extract(payload, '$.role') FROM messages WHERE session_id = ? AND scope = 'main' ORDER BY seq"
            )
            .pluck()
            .all(chat)
            .filter((role) => role !== 'system');
        } finally {
          db.close();
        }
      }
      try {
        await configure(wire.endpoint);
        const first = await call<{ version: string }>('GET', '/api/health', 200);
        const original = await send(seed.content);
        expect(await history(original.chat)).toEqual(exchange);
        await close();
        expect(nativeRoles(original.chat)).toEqual(['user', 'assistant']);

        await boot();
        expect((await call<{ version: string }>('GET', '/api/health', 200)).version).not.toBe(
          first.version
        );
        expect(await history(original.chat)).toEqual(exchange);
        await send(follow.content, original);
        const fresh = await send(follow.content);
        expect(fresh.chat).not.toBe(original.chat);
        expect(await history(original.chat)).toEqual([...exchange, follow, answer]);
        expect(await history(fresh.chat)).toEqual([follow, answer]);
        await close();
        expect(nativeRoles(original.chat)).toEqual(['user', 'assistant', 'user', 'assistant']);
        expect(nativeRoles(fresh.chat)).toEqual(['user', 'assistant']);

        expect(wire.paths).toEqual(Array(3).fill('/v1/chat/completions'));
        const inputs = wire.bodies.map(({ messages }) =>
          (messages as Array<{ role: string; content: unknown }>)
            .filter(({ role }) => role === 'user' || role === 'assistant')
            .map(({ role, content }) => ({ role, content }))
        );
        expect(inputs).toEqual([[seed], [...exchange, follow], [follow]]);
        for (const { content } of exchange)
          expect(JSON.stringify(wire.bodies[2])).not.toContain(content);
      } finally {
        await wire.close();
      }
    }
  );
});

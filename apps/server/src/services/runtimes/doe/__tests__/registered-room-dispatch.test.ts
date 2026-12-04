/** @vitest-environment node */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

  async function call<T>(method: string, path: string, status: number, body?: object): Promise<T> {
    const origin = server!.baseUrl;
    const res = await fetch(origin + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { Origin: origin, 'Content-Type': 'application/json' },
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
    const denyNetwork = 'http://127.0.0.1:9';
    server = await bootComposedServer({
      DORKOS_TEST_RUNTIME: 'false',
      DORKOS_CLAUDE_CLI_PATH: warmupFixture,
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
    expect(await realpath(config.dorkHome)).toBe(await realpath(server.dorkHome));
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

  afterAll(async () => {
    try {
      await server?.close();
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  }, CLOSE_HOOK_TIMEOUT_MS);

  async function drive(addressed: boolean) {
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
      const inference: DoeInferenceConfig = {
        source: 'local',
        provider: 'room-proof-fixture',
        protocol: 'openai-chat-completions',
        endpoint: wire.endpoint,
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
      const roomStream = openRoomStream({
        baseUrl: server!.baseUrl,
        roomId: room.id,
        timeoutMs: ROOM_SETTLEMENT_MS,
      });
      stream = roomStream;
      await roomStream.ready;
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
      expect(JSON.stringify(wire.bodies[0]?.messages)).toContain(text);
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
      const roomToolReplies = sent.filter(({ id }) => id !== accepted.entryId);
      // The room adds its own receipt and clears it before the turn's done signal.
      expect(
        roomStream
          .frames()
          .filter(({ event }) => event === 'reaction')
          .map(({ data }) => data)
      ).toEqual([
        {
          type: 'reaction',
          entryId: accepted.entryId,
          reactions: [
            { emoji: ROOM_RECEIPT_EMOJI, authorIds: [seat.authorId], firstAt: expect.any(String) },
          ],
        },
        { type: 'reaction', entryId: accepted.entryId, reactions: [] },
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
});

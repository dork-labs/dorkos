/**
 * T6c (DOR-5510, spec `turns-survive-restarts` §3.8): the chat box starts its
 * turn through the turn port. Driven through the route's own hand-over
 * (`handOverChatBox`) over the real run record, computer face, launch path,
 * dispatcher and SQLite queue; only the runtime underneath is a double.
 *
 * The parity cases hold the port to the route's direct call
 * (`directLaunchOf`, what the route handed the launch path before), field by
 * field, for a person and for an agent (F38).
 */
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { sessionDraftSources, sessionMetadata } from '@dorkos/db';
import type { SendMessageRequest } from '@dorkos/shared/schemas';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { RequestFacts } from '../../http/request-facts.js';
import { AccountNotAllowedError } from '../../services/core/usage/account-eligibility.js';
import { readDraftSource } from '../../services/core/runtime-seam/person-draft-settings.js';
import { initAgentPause, resetAgentPause } from '../../services/mesh/pause/agent-pause.js';
import type { AgentHome } from '@dorkos/shared/agent-facts';
import {
  sessionAgentFacts,
  setSessionAgentFacts,
} from '../../services/session/turn-port/agent-facts.js';
import { fillPauseSet } from '../../services/session/turn-port/pause/pause-set.js';
import { dispatchSessionMessage } from '../../services/session/launch/launch-session.js';
import { endSession } from '../../services/core/auth/sessions/live-connections.js';
import { resetSignedInTurnsForTests } from '../../services/core/auth/sessions/signed-in-turns.js';
import {
  AGENT,
  LEVEL,
  answered,
  chat,
  chats,
  db,
  fillMachine,
  freeMachine,
  inner,
  launched,
  record,
  releases,
  useHandOverNow,
} from '../../services/runs/__tests__/hand-over-now.fixture.js';
import {
  continueOnModel,
  MODEL_CONTINUE_PROMPT,
} from '../../services/session/fleet/continue-on-model.js';
import { isPersonChatWriteRefusal } from '../session-person-birth.js';
import { launchRefusalReply } from '../session-route-replies.js';
import {
  assertChatBoxTurns,
  STILL_STARTING,
  chatBoxStart,
  directLaunchOf,
  handOverChatBox,
  type ChatBoxMessage,
} from '../session-chat-box.js';

useHandOverNow();

const turns = {
  handOver: (input: Parameters<typeof record.handOver>[0]) => record.handOver(input),
  port: () => record.port,
};
const mesh = {
  listWithPaths: () => [{ id: AGENT.id, name: 'relay-scout', projectPath: AGENT.home }] as never,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const WINDOW = 'web-7d1c2f00-0000-4000-8000-000000000001';
const AS_PERSON = { launcher: { kind: 'person' as const } };
const AS_AGENT = {
  launcher: { kind: 'agent' as const, agentPath: AGENT.home },
  permissionCeiling: LEVEL as TurnPermissionLevel,
  carriedMarks: { outsider: true as const },
};

/** A message the route checked, from a person unless a case says otherwise. */
function message(
  sessionId: string,
  request: Partial<SendMessageRequest>,
  over: Partial<ChatBoxMessage> = {}
): ChatBoxMessage {
  return {
    sessionId,
    request: { content: 'hello', cwd: AGENT.home, ...request },
    origin: { kind: 'interactive' },
    launch: AS_PERSON,
    clientId: WINDOW,
    workspaceCaller: { trusted: true },
    facts: { headers: {} } as unknown as RequestFacts,
    meshCore: mesh,
    ...over,
  };
}

/** An agent's message, as the route checks one from an agent's token. */
function fromAgent(sessionId: string, request: Partial<SendMessageRequest> = {}): ChatBoxMessage {
  return message(sessionId, request, {
    origin: { kind: 'agent-launch' },
    launch: AS_AGENT,
    workspaceCaller: { trusted: false, requestedBy: 'Scout' },
  });
}

/** Answer one message through the route's hand-over, as the route answers it. */
async function send(
  msg: ChatBoxMessage
): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = new Hono();
  app.post('/m', async (c) => (await handOverChatBox(c as never, turns, msg)) ?? c.body(null, 500));
  const res = await app.request('/m', { method: 'POST' });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The fields the launch path reads from a chat box message, as handed. */
function launchFacts(opts: (typeof launched)[number]) {
  const { request } = opts;
  return {
    origin: opts.origin,
    launcher: opts.launcher,
    permissionCeiling: opts.permissionCeiling,
    carriedMarks: opts.carriedMarks,
    unattended: opts.unattended,
    clientId: opts.clientId,
    chatBirthSource: opts.chatBirthSource,
    create: request.create,
    content: request.content,
    cwd: request.cwd,
    agentPath: request.agentPath,
    seedContext: request.seedContext,
    runtime: request.runtime,
    account: request.account,
    disposition: request.disposition,
    context: request.context,
    workspaceKey: request.workspaceKey,
    workspaceProvider: request.workspaceProvider,
  };
}

describe('F38: the launch path is handed what the direct call gave, field by field', () => {
  it('for a person: window, disposition, client context, folder, agent and hints', async () => {
    // Purpose: fails if the port drops or changes a field the route handed the launch path.
    const id = chat();
    const msg = message(id, {
      agentPath: AGENT.home,
      create: true,
      seedContext: 'Opened from the board.',
      runtime: inner.type,
      disposition: 'queue',
      context: { queued: true },
    });
    const { status, body } = await send(msg);
    expect(status).toBe(202);
    const [port] = launched;
    const direct = directLaunchOf(msg, { meshCore: undefined, roomSessionPlace: undefined });
    expect(launchFacts(port!)).toEqual(launchFacts(direct));
    // A person's own message is never counted toward the cap.
    expect(port!.countsTowardLaunchCap).toBe(false);
    expect(body).toMatchObject({ sessionId: id, messageId: port!.messageId });
    // The receipt's id stays a UUID, as the public contract pins it; the run's is its own.
    expect(port!.messageId).toMatch(UUID);
    expect(record.store.get(port!.runId!)?.queueMessageId).toBe(port!.messageId);
    await vi.waitFor(() => expect(answered).toEqual(['hello']));
  });
  it('for an agent: its launcher, ceiling, marks and the workspace caller it was read as', async () => {
    const id = chat();
    const msg = fromAgent(id, { workspaceKey: 'fix-tests', workspaceProvider: 'worktree' });
    expect((await send(msg)).status).toBe(202);
    const [port] = launched;
    const direct = directLaunchOf(msg, { meshCore: undefined, roomSessionPlace: undefined });
    expect(launchFacts(port!)).toEqual(launchFacts(direct));
    expect(port!.workspaceCaller).toEqual(direct.workspaceCaller);
    // Into an idle chat it would start a turn, so it counts (the direct call never did).
    expect(port!.countsTowardLaunchCap).toBe(true);
  });
  it('a spin-off’s first message carries no chat box and is handed over as before', async () => {
    const id = chat();
    const answer = await record.handOver({
      sessionId: id,
      content: 'From Scout: tidy up',
      origin: { kind: 'agent-launch' },
      tier: 'owner',
      cwd: AGENT.home,
      agentId: AGENT.id,
      launcher: { kind: 'agent', agentPath: AGENT.home },
    });
    expect(answer.kind).toBe('handed');
    expect(launched[0]).toMatchObject({
      wordsAtSource: true,
      clientId: `turn-port:${answer.runId}`,
    });
  });
});

describe('F39: the computer face refuses a chat box it may not take', () => {
  it.each([
    ['on another origin', { origin: { kind: 'session-relay' } }, {}],
    ['with trusted: true from an agent', { origin: { kind: 'agent-launch' } }, { trusted: true }],
    ['naming a window DorkOS writes', {}, { window: 'chat:3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e' }],
    [
      'with a person’s source from an agent',
      { origin: { kind: 'agent-launch' } },
      { source: true },
    ],
  ] as const)('%s: nothing is queued and the run is cancelled', async (_name, start, box) => {
    const id = chat();
    const input = chatBoxStart(message(id, { workspaceKey: 'k' }), null);
    const request = {
      ...input,
      ...start,
      chatBox: {
        ...input.chatBox!,
        ...('window' in box ? { window: box.window } : {}),
        workspace: { key: 'k', caller: { trusted: 'trusted' in box } },
        ...('source' in box
          ? {
              personSource: {
                draft: {
                  sessionId: id,
                  ownerId: 'local',
                  sourceKind: 'person-location' as const,
                  locationId: 'loc-1',
                  registeredAgentId: null,
                  sourcePath: AGENT.home,
                  sourceCreatedAt: '2026-11-28T10:00:00.000Z',
                },
              },
            }
          : {}),
      },
    };
    await expect(record.handOver(request)).rejects.toThrow();
    expect(launched).toEqual([]);
    expect(record.store.listForChat(id)[0]).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'start_failed' },
    });
  });
  it('a client context that is not its schema’s JSON ends the run start_failed', async () => {
    const id = chat();
    const input = chatBoxStart(message(id, {}), null);
    await expect(
      record.handOver({ ...input, chatBox: { ...input.chatBox!, clientContext: '{not json' } })
    ).rejects.toThrow();
    expect(launched).toEqual([]);
    expect(record.store.listForChat(id)[0]).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'start_failed' },
    });
  });
  it('the route refuses a window DorkOS writes before anything is saved', async () => {
    const id = chat();
    const { status } = await send(message(id, {}, { clientId: 'extension:app-1' }));
    expect(status).toBe(400);
    expect(record.store.listForChat(id)).toEqual([]);
  });
});

describe('F40: a steer or a stage that lands without a turn ends its run', () => {
  it.each([
    ['a native steer', 'steer', { supportsSteer: true }],
    ['a native stage', 'stage', { supportsContextStaging: true }],
    ['a folded stage', 'stage', {}],
  ] as const)(
    '%s: superseded in the same step, its start done, none queued',
    async (_n, how, can) => {
      // Purpose: fails if a landed rung leaves a queued run that would run its words again.
      inner.getCapabilities.mockReturnValue({ ...inner.getCapabilities(), ...can });
      const id = chat();
      const { status, body } = await send(message(id, { disposition: how }));
      expect(status).toBe(202);
      expect(body).toMatchObject({ outcome: { applied: how }, queuePosition: 0 });
      const [run] = record.store.listForChat(id);
      expect(run).toMatchObject({ status: 'superseded', queueMessageId: null });
      expect(record.effects.byKey(`start:${run!.id}:1`)).toMatchObject({ state: 'done' });
      expect(record.effects.byKey(`start:${run!.id}:1`)?.payload).not.toHaveProperty('chatBox');
      expect(answered).toEqual([]);
    }
  );
});

describe('F41: a person’s chat source crosses as stored, and the launch path still checks it', () => {
  it('equals its stored row after the round trip; a stale one cancels the run and answers 404', async () => {
    // Purpose: fails if the source changes on the way, or a stale one is not caught by the write.
    const id = crypto.randomUUID();
    db.insert(sessionMetadata).values({ sessionId: id, createdAt: new Date().toISOString() }).run();
    db.insert(sessionDraftSources)
      .values({
        sessionId: id,
        ownerId: 'local',
        sourceKind: 'person-location',
        locationId: 'a-saved-folder-since-removed',
        registeredAgentId: null,
        sourcePath: AGENT.home,
        sourceCreatedAt: '2026-11-28T10:00:00.000Z',
      })
      .run();
    chats.push(id);
    const stored = readDraftSource(db, id)!;
    const binding = { draft: stored } as NonNullable<ChatBoxMessage['personSource']>;
    const { status, body } = await send(message(id, {}, { personSource: binding }));
    expect(launched[0]!.chatBirthSource).toEqual(JSON.parse(JSON.stringify({ draft: stored })));
    expect(launched[0]!.chatBirthSource).toEqual({ draft: stored });
    expect(status).toBe(404);
    expect(body).toMatchObject({ detail: 'No chat with that id.' });
    expect(record.store.listForChat(id)[0]).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'start_failed' },
    });
    await expect(
      dispatchSessionMessage(
        directLaunchOf(message(id, {}, { personSource: binding }), {
          meshCore: undefined,
          roomSessionPlace: undefined,
        })
      ).catch((err: unknown) => {
        throw isPersonChatWriteRefusal(err) ? new Error('refused by the write') : err;
      })
    ).rejects.toThrow('refused by the write');
  });
});

describe('F42: an account refusal answers the same body as the direct call', () => {
  it('ACCOUNT_NOT_ALLOWED, with its project by name and its account', async () => {
    const refusal = new AccountNotAllowedError(
      { name: 'acme', root: AGENT.home } as never,
      'work',
      { reason: 'none-eligible' } as never,
      'The work account can’t work in acme. Choose another account.'
    );
    Object.assign(inner, {
      checkLaunchAccount: vi.fn(async () => ({ ok: false, error: refusal })),
    });
    const id = crypto.randomUUID();
    chats.push(id);
    const msg = message(id, { account: 'work' });
    const viaPort = await send(msg);
    const app = new Hono();
    app.post('/d', async (c) => {
      const result = await dispatchSessionMessage(
        directLaunchOf(msg, { meshCore: undefined, roomSessionPlace: undefined })
      );
      return 'refused' in result ? launchRefusalReply(c as never, result) : c.body(null, 500);
    });
    const res = await app.request('/d', { method: 'POST' });
    expect(viaPort.status).toBe(res.status);
    expect(viaPort.body).toEqual(await res.json());
    expect(viaPort.body).toMatchObject({ projectName: 'acme', accountId: 'work' });
  });
});

describe('F43: a paused agent', () => {
  const pause = (paused: boolean) =>
    initAgentPause({
      pausedAgentOfTurn: () => (paused ? { id: AGENT.id, name: 'relay-scout' } : undefined),
      pausedAgentOfStart: () => (paused ? { id: AGENT.id, name: 'relay-scout' } : undefined),
      recordHeld: () => undefined,
      onResumed: () => () => undefined,
    } as never);

  it('refuses a person’s message with today’s sentence, and keeps nothing', async () => {
    pause(true);
    // The launch's own check reads the computer's pause set, its agent by the facts port's home.
    const facts = sessionAgentFacts();
    setSessionAgentFacts({
      ...facts,
      home: () => ({ kind: 'home', home: AGENT.home as AgentHome, via: 'exact' }),
    });
    fillPauseSet([
      { agentId: AGENT.id, name: 'relay-scout', pausedAt: '2026-12-01T09:00Z', home: AGENT.home },
    ]);
    try {
      const id = chat();
      const { status, body } = await send(message(id, {}));
      expect(status).toBe(409);
      expect(body).toMatchObject({ detail: 'relay-scout is paused.', agentId: AGENT.id });
      expect(record.store.listForChat(id)[0]).toMatchObject({ status: 'cancelled' });
    } finally {
      fillPauseSet([]);
      setSessionAgentFacts(facts);
      resetAgentPause();
    }
  });
});

describe('F44: an agent’s message to a busy machine waits instead of failing', () => {
  it('waits machine_full with its place, its words in its start, and runs when a slot frees', async () => {
    // Purpose: fails if an agent's chat box message is refused LAUNCH_CAP_FULL or kept in memory only.
    fillMachine();
    const id = chat();
    const { status, body } = await send(fromAgent(id, { content: 'run the checks' }));
    expect(status).toBe(202);
    const [run] = record.store.listForChat(id);
    expect(body).toMatchObject({
      sessionId: id,
      messageId: expect.stringMatching(UUID),
      queuePosition: 1,
    });
    expect(run).toMatchObject({ status: 'queued', waitReason: 'machine_full' });
    expect(record.effects.byKey(`start:${run!.id}:1`)?.payload).toMatchObject({
      content: 'run the checks',
      chatBox: { window: WINDOW },
    });
    expect(launched).toEqual([]);
    await freeMachine();
    await vi.waitFor(() => expect(answered).toEqual(['run the checks']));
    // Its queue row, once it has one, is the message the receipt named.
    expect(record.store.get(run!.id)?.queueMessageId).toBe(body.messageId);
    expect(launched[0]).toMatchObject({ clientId: WINDOW, countsTowardLaunchCap: true });
  });
  it('a person’s message at a full machine is handed over at once', async () => {
    fillMachine();
    const id = chat();
    expect((await send(message(id, { content: 'mine' }))).status).toBe(202);
    await vi.waitFor(() => expect(answered).toEqual(['mine']));
    releases.shift()?.();
  });
  it('signing the sending device out takes back its waiting run', async () => {
    // Purpose: fails if a sign-out reaches only queue rows and leaves a waiting run to start.
    fillMachine();
    const id = chat();
    const signIn = 'sign-in-chat-box-1';
    const facts = {
      headers: {},
      user: { userId: 'person-1', credential: 'cookie', sessionId: signIn },
    } as unknown as RequestFacts;
    try {
      await send({ ...fromAgent(id, { content: 'later' }), facts });
      const [run] = record.store.listForChat(id);
      expect(run).toMatchObject({ status: 'queued', queueMessageId: null });
      endSession(signIn);
      expect(record.store.get(run!.id)).toMatchObject({
        status: 'cancelled',
        endingDetail: { cancelledBecause: 'signed_out' },
      });
      await freeMachine();
      expect(answered).toEqual([]);
    } finally {
      resetSignedInTurnsForTests();
    }
  });
});

describe('continue on another model goes through the same call', () => {
  it('a person’s continue turn: interactive, under its window, with its ceiling', async () => {
    // Purpose: fails if the continue turn loses its window or ceiling on the port.
    const id = chat();
    const stored = { sessionId: id, cwd: AGENT.home, limit: { accountId: 'work' } } as never;
    const deps = {
      meshCore: undefined,
      roomSessionPlace: undefined,
      clientId: WINDOW,
      checkModel: async () => null,
      permissionCeiling: LEVEL,
    };
    const answer = await continueOnModel(stored, 'other-model', { ...deps, turns }, inner);
    expect(answer).toEqual({ sessionId: id });
    expect(launched[0]).toMatchObject({
      origin: { kind: 'interactive' },
      clientId: WINDOW,
      permissionCeiling: LEVEL,
      countsTowardLaunchCap: false,
      request: { content: MODEL_CONTINUE_PROMPT, cwd: AGENT.home },
    });
    expect(launched[0]!.launcher).toBeUndefined();
    await vi.waitFor(() => expect(answered).toEqual([MODEL_CONTINUE_PROMPT]));
  });
});

describe('F47: only a test server takes the launch path directly', () => {
  it('a full server composed without the turn port does not boot', () => {
    // Purpose: fails if a server could serve the chat box off the port by mistake.
    for (const nodeEnv of ['production', 'development']) {
      expect(() => assertChatBoxTurns(undefined, nodeEnv)).toThrow(/without the turn port/u);
    }
    expect(() => assertChatBoxTurns(turns, 'production')).not.toThrow();
    expect(() => assertChatBoxTurns(undefined, 'test')).not.toThrow();
  });
  it('a message before the run record is wired hands nothing over, and nothing is saved', async () => {
    // The route answers this `undefined` with 503 `temporarily_unavailable` and STILL_STARTING.
    const id = chat();
    const unwired = { handOver: () => undefined, port: () => undefined };
    const app = new Hono();
    let result: Response | undefined | 'unset' = 'unset';
    app.post('/m', async (c) => {
      result = await handOverChatBox(c as never, unwired, message(id, {}));
      return c.body(null, 204);
    });
    await app.request('/m', { method: 'POST' });
    expect(result).toBeUndefined();
    expect(STILL_STARTING).toBe('DorkOS is still starting. Try again in a moment.');
    expect(launched).toEqual([]);
    expect(record.store.listForChat(id)).toEqual([]);
  });
});

describe('F48: a message past the port’s size limit is refused, and nothing is saved', () => {
  it('answers 400 invalid_request with the sentence the composer shows', async () => {
    // Purpose: fails if a pasted log past the cap is saved, or refused without a sentence.
    const id = chat();
    const { status, body } = await send(message(id, { content: 'x'.repeat(200_001) }));
    expect(status).toBe(400);
    expect(body).toMatchObject({
      code: 'invalid_request',
      detail: 'Keep the message under 200,000 characters.',
    });
    expect(record.store.listForChat(id)).toEqual([]);
    expect(launched).toEqual([]);
  });
});

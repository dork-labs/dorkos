/**
 * `agent.send`'s handler (spec `send-to-an-agent` §4.5, D7): who the caller
 * is and what that decides (P3, P4, P6, §7.3), the seat rule from a caller's
 * side (P2), what a refused caller learns (P7, P22), the person's pause
 * (P15), a repeat (P9, P36) and the limits (P21). Real SQLite and the real run
 * record; the agent registry, the pause and an agent's running turns are the
 * edges.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSends } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { LOWEST_LEVEL } from '../../../../lib/program-reach/program-reach.js';
import { writeSendPolicy } from '../../../mesh/send-policy/send-policy-store.js';
import { TurnStartRefusedError } from '../../intents/start-door.js';
import { sendToAgent } from '../send-capability.js';
/** The limits of §10.4. */
const SENDS_PER_MINUTE = 30;
const OPEN_RUNS_PER_CALLER = 50;
import {
  AGENT,
  OTHER_AGENT,
  OWNER,
  ceilingOf,
  contextFor,
  refusalOf,
  runRow,
  sendWorld,
  type SendWorld,
} from './send-fixture.js';

const KEY = 'key-build-bot';
const OTHER_KEY = 'key-docs-bot';
const program = (keyId = KEY) => ({ kind: 'program', accountId: OWNER, keyId }) as const;
const person = { kind: 'person', accountId: OWNER } as const;
const EDIT_WHEN_RISKY = { asks: 'when-risky', reach: 'edit' } as const;

let world: SendWorld;

beforeEach(() => {
  world = sendWorld([{ id: KEY }, { id: OTHER_KEY }]);
});

/** Send as a caller through the handler. */
function send(
  caller: Parameters<typeof contextFor>[0],
  input: Partial<Parameters<typeof sendToAgent>[1]> = {},
  extra: Parameters<typeof contextFor>[1] = {}
) {
  return sendToAgent(
    { logger: noopLogger, directSendDeps: world.deps },
    { to: AGENT, words: 'Draft the release notes.', ...input },
    contextFor(caller, extra)
  );
}

describe('the level and the marks, by caller (§7.3)', () => {
  it('holds a program with no row to the lowest level, marked, its words fenced (P3)', async () => {
    const answer = await send(program());
    expect(answer.caller).toEqual({ kind: 'program', name: `Bot ${KEY}`, level: LOWEST_LEVEL });
    const row = runRow(world.db, answer.runId);
    expect(row.origin).toEqual({
      kind: 'direct-send',
      caller: 'program',
      wordsTrusted: false,
      marked: false,
    });
    expect(row.marks).toEqual({ outsider: true });
    expect(ceilingOf(world, answer.runId)).toEqual({ ...LOWEST_LEVEL, byKey: true });
    const content = world.store.ofRun(answer.runId)!.content;
    expect(content).toMatch(/^This message was sent by a program, not typed by the person\./u);
    expect(content).toContain('--- BEGIN UNTRUSTED PROGRAM MESSAGE');
    expect(content).toContain(`From Bot ${KEY}, a program.`);
  });

  it('runs a trusted program at its own level, unmarked, with the Sent by line (P4)', async () => {
    world = sendWorld([
      {
        id: KEY,
        row: { reach: 'own', levelJson: JSON.stringify(EDIT_WHEN_RISKY), wordsTrusted: true },
      },
    ]);
    const answer = await send(program());
    expect(runRow(world.db, answer.runId).marks).toBeNull();
    expect(ceilingOf(world, answer.runId)).toEqual({ ...EDIT_WHEN_RISKY, byKey: true });
    expect(world.store.ofRun(answer.runId)!.content).toBe(
      `Sent by Bot ${KEY}, a program.\nDraft the release notes.`
    );
  });

  it('holds the command line’s saved key to the lowest level, marked, whatever its row says (P34)', async () => {
    world = sendWorld(
      [
        {
          id: KEY,
          row: { reach: 'own', levelJson: JSON.stringify(EDIT_WHEN_RISKY), wordsTrusted: true },
        },
      ],
      KEY
    );
    const answer = await send(program());
    expect(runRow(world.db, answer.runId).marks).toEqual({ outsider: true });
    expect(ceilingOf(world, answer.runId)).toEqual({ ...LOWEST_LEVEL, byKey: true });
  });

  it('gives the person the agent’s own level, unmarked, the words as typed', async () => {
    const answer = await send(person);
    expect(runRow(world.db, answer.runId).marks).toBeNull();
    expect(ceilingOf(world, answer.runId)).toBeUndefined();
    expect(world.store.ofRun(answer.runId)!.content).toBe('Draft the release notes.');
    const held = await send(person, {}, { request: { networkTurnHeld: true } as never });
    expect(ceilingOf(world, held.runId)).toBe('runtime-default');
  });

  it('carries an agent’s running turn’s bound and mark onto its send (P6)', async () => {
    writeSendPolicy(
      world.db,
      AGENT,
      {
        programs: { mode: 'all' },
        agents: { mode: 'listed', ids: [OTHER_AGENT] },
        outsidePeers: false,
      },
      OWNER
    );
    const fox = { kind: 'agent', agentId: OTHER_AGENT } as const;
    const identity = { identity: { agentPath: '/agents/fox' } as never };
    world.agentHold = { ceiling: EDIT_WHEN_RISKY, marked: true };
    const marked = await send(fox, {}, identity);
    expect(runRow(world.db, marked.runId)).toMatchObject({
      origin: { kind: 'direct-send', caller: 'agent', wordsTrusted: false, marked: true },
      marks: { outsider: true },
    });
    expect(ceilingOf(world, marked.runId)).toEqual(EDIT_WHEN_RISKY);
    expect(world.store.ofRun(marked.runId)!.content).toContain(`From: Fox (agent ${OTHER_AGENT})`);
    world.agentHold = { marked: false };
    const clean = await send(fox, {}, identity);
    expect(runRow(world.db, clean.runId).marks).toBeNull();
    expect(ceilingOf(world, clean.runId)).toBeUndefined();
  });

  it('hands an agent’s calling chat’s record to the chat before its run, and nobody else’s', async () => {
    writeSendPolicy(
      world.db,
      AGENT,
      {
        programs: { mode: 'all' },
        agents: { mode: 'listed', ids: [OTHER_AGENT] },
        outsidePeers: false,
      },
      OWNER
    );
    const fox = { kind: 'agent', agentId: OTHER_AGENT } as const;
    const identity = { identity: { agentPath: '/agents/fox' } as never };
    await send(person);
    await send(program());
    expect(world.carried).toEqual([]);
    world.deps = {
      ...world.deps,
      callingChat: async () => ({ chatId: 'fox-chat', agentPath: '/agents/fox' }),
    };
    const known = await send(fox, {}, identity);
    world.deps = { ...world.deps, callingChat: async () => undefined };
    const unknown = await send(fox, {}, identity);
    expect(world.carried).toEqual([
      { from: 'fox-chat', to: runRow(world.db, known.runId).sessionId, started: false },
      { from: undefined, to: runRow(world.db, unknown.runId).sessionId, started: false },
    ]);
  });

  it('holds a peer to the lowest level, marked, once its owner lets peers in (P22)', async () => {
    const peer = { kind: 'peer', credential: 'local-token' } as const;
    expect((await refusalOf(send(peer))).code).toBe('SEND_AGENT_NOT_FOUND');
    writeSendPolicy(
      world.db,
      AGENT,
      {
        programs: { mode: 'all' },
        agents: { mode: 'none' },
        outsidePeers: true,
      },
      OWNER
    );
    // Each peer credential is a caller of its own (P42).
    for (const credential of ['local-token', 'override-key'] as const) {
      const answer = await send({ kind: 'peer', credential });
      expect(world.store.ofRun(answer.runId)!.caller.key).toBe(`peer:${credential}`);
      expect(runRow(world.db, answer.runId).marks).toEqual({ outsider: true });
      expect(ceilingOf(world, answer.runId)).toEqual({ ...LOWEST_LEVEL, byKey: true });
    }
  });
});

describe('which chat (P2)', () => {
  it('keeps one chat for one caller’s key, and apart from another caller’s', async () => {
    const first = await send(program(), { conversationKey: 'launch' });
    const again = await send(program(), { conversationKey: 'launch' });
    const other = await send(program(OTHER_KEY), { conversationKey: 'launch' });
    expect(again.chat).toBe(first.chat);
    expect(other.chat).not.toBe(first.chat);
    expect(again.conversationKey).toBe('launch');
  });

  it('keeps one chat for two sends at once, for a new key and for a chat that is gone (P35)', async () => {
    const both = () =>
      Promise.all([
        send(program(), { conversationKey: 'launch' }),
        send(program(), { conversationKey: 'launch' }),
      ]);
    const [a, b] = await both();
    expect(b.chat).toBe(a.chat);
    // Bound where the agent no longer runs: both sends read it as gone.
    const gone = a.chat;
    world.deps = {
      ...world.deps,
      describeChat: async () => ({ bound: true, agentPath: '/demo/agents/moved' }),
    };
    const [c, d] = await both();
    expect(c.chat).not.toBe(gone);
    expect(d.chat).toBe(c.chat);
  });

  it('opens a new chat when the kept one stays on a computer the agent has left', async () => {
    const { chat } = await send(program(), { conversationKey: 'launch' });
    vi.spyOn(world.record.port, 'agentHomeOf').mockReturnValue('/demo/agents/owl');
    let left = false;
    world.deps = {
      ...world.deps,
      describeChat: async () => ({ bound: true, agentPath: '/demo/agents/owl' }),
      staysOn: () => (left ? { computerName: 'Garage box' } : undefined),
    };
    expect((await send(program(), { conversationKey: 'launch' })).chat).toBe(chat);
    left = true;
    expect((await send(program(), { conversationKey: 'launch' })).chat).not.toBe(chat);
  });

  it('opens a new chat for every send with no key', async () => {
    const first = await send(program());
    const second = await send(program());
    expect(second.chat).not.toBe(first.chat);
    expect(first).toMatchObject({ status: 'queued', queuePosition: 1, repeat: false });
    expect(first.stream).toBe(`/api/runs/${first.runId}/events`);
  });
});

describe('refusals, before anything is saved (§4.4, §5.3)', () => {
  it('answers a caller the policy refuses exactly as an agent that does not exist (P7)', async () => {
    writeSendPolicy(
      world.db,
      AGENT,
      {
        programs: { mode: 'listed', ids: [OTHER_KEY] },
        agents: { mode: 'none' },
        outsidePeers: false,
      },
      OWNER
    );
    const refused = await refusalOf(send(program()));
    const missing = await refusalOf(send(program(), { to: '01JZAGENTCCC0000000000000C' }));
    expect(refused).toEqual(missing);
    expect(refused.code).toBe('SEND_AGENT_NOT_FOUND');
    expect((await refusalOf(send(program(), { to: `dork:chat:${AGENT}` }))).code).toBe(
      'SEND_INVALID_TARGET'
    );
    expect(world.db.select().from(agentSends).all()).toHaveLength(0);
  });

  it('refuses a call with no caller, and an agent sending to itself', async () => {
    expect((await refusalOf(send(undefined))).code).toBe('SEND_CALLER_UNIDENTIFIED');
    const self = { kind: 'agent', agentId: AGENT } as const;
    writeSendPolicy(
      world.db,
      AGENT,
      {
        programs: { mode: 'all' },
        agents: { mode: 'all' },
        outsidePeers: false,
      },
      OWNER
    );
    expect((await refusalOf(send(self))).code).toBe('SEND_AGENT_NOT_FOUND');
  });

  it('refuses the person for a paused agent, and lets a program’s run wait (P15)', async () => {
    world.paused = true;
    expect((await refusalOf(send(person))).code).toBe('SEND_AGENT_PAUSED');
    expect(world.db.select().from(agentSends).all()).toHaveLength(0);
    const waiting = await send(program());
    expect(waiting.status).toBe('queued');
  });

  it.each([
    ['agent_paused', 'SEND_AGENT_PAUSED'],
    ['invalid_agent_path', 'SEND_AGENT_NOT_FOUND'],
    ['too_large', 'SEND_TOO_LARGE'],
  ] as const)('answers the space face’s own %s as %s, saving nothing', async (reason, code) => {
    const port = world.record.port;
    const refusing = Object.create(port, {
      start: {
        value: () => {
          throw new TurnStartRefusedError(reason, 'No.');
        },
      },
    }) as typeof port;
    world.deps = { ...world.deps, port: () => refusing };
    expect((await refusalOf(send(program(), { conversationKey: 'k' }))).code).toBe(code);
    expect(world.store.keptSeat(AGENT, `program:${KEY}`, 'k')).toBeUndefined();
  });
});

describe('a repeat (§4.6)', () => {
  it('answers the first run for the same request, and 422 for another (P9)', async () => {
    const first = await send(program(), { idempotencyKey: 'k1', conversationKey: 'launch' });
    world.deps = { ...world.deps, programName: () => 'Renamed bot' } as never;
    const again = await send(program(), { idempotencyKey: 'k1', conversationKey: 'launch' });
    expect(again).toMatchObject({ runId: first.runId, repeat: true, conversationKey: 'launch' });
    expect((await refusalOf(send(program(), { idempotencyKey: 'k1', words: 'Other' }))).code).toBe(
      'SEND_KEY_REUSED'
    );
    expect(
      (await refusalOf(send(program(), { idempotencyKey: 'k1', conversationKey: 'other' }))).code
    ).toBe('SEND_KEY_REUSED');
    expect(world.db.select().from(agentSends).all()).toHaveLength(1);
  });

  it('starts one run for two calls with one key at once (P36)', async () => {
    for (let i = 0; i < 5; i++) {
      const key = `burst-${i}`;
      const [a, b] = await Promise.all([
        send(program(), { idempotencyKey: key }),
        send(program(), { idempotencyKey: key }),
      ]);
      expect(a.runId).toBe(b.runId);
      expect([a.repeat, b.repeat].sort()).toEqual([false, true]);
    }
    expect(world.db.select().from(agentSends).all()).toHaveLength(5);
  });
});

describe('limits for each caller (§10.4, P21)', () => {
  it('refuses the send past the minute’s limit, with when to retry', async () => {
    for (let i = 0; i < SENDS_PER_MINUTE; i++) {
      await send(program(), { conversationKey: 'one' });
    }
    const over = await refusalOf(send(program(), { conversationKey: 'one' }));
    expect(over.code).toBe('SEND_RATE_LIMITED');
    expect(over.retryAfterMs).toBeGreaterThan(0);
    expect((await send(program(OTHER_KEY))).status).toBe('queued');
    world.now += 61_000;
    expect((await send(program(), { conversationKey: 'one' })).status).toBe('queued');
  });

  it('refuses a caller with too many runs not yet ended', async () => {
    for (let i = 0; i < OPEN_RUNS_PER_CALLER; i++) {
      await send(program(), { conversationKey: 'one' });
      if ((i + 1) % SENDS_PER_MINUTE === 0) world.now += 61_000;
    }
    const over = await refusalOf(send(program(), { conversationKey: 'one' }));
    expect(over).toMatchObject({
      code: 'SEND_RATE_LIMITED',
      error: 'Wait for one of your runs to finish.',
    });
  });
});

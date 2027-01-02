/**
 * @vitest-environment node
 *
 * A typed skill, from the request that sends it to the command in the skill's own text: the real
 * chat routes, dispatcher and Claude Code runtime, and the real bundled Claude Code. Only the
 * model is a stand-in, on this computer.
 */
import {
  TEXT,
  COMMAND,
  AGENT,
  mesh,
  db,
  root,
  home,
  runtime,
  sessionId,
  app,
  openChat,
  answerWith,
  accountLets,
  skill,
  asked,
  send,
} from './skill-turns.fixtures.js';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agents } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { initAuth } from '../../../../../core/auth/index.js';
import { allowedNetworkDeviceDb } from '../../../../../core/auth/__tests__/network-allowed-device.js';
import { writeSendPolicy } from '../../../../../mesh/send-policy/send-policy-store.js';
import { getRunRecord } from '../../../../../runs/index.js';
import { sendToAgent } from '../../../../../runs/sends/send-capability.js';
import {
  BINARY,
  MODEL_BODIES,
  PROBE,
} from '../../../folder-settings/__tests__/real-claude.fixtures.js';
import { HELD_SKILL_COMMAND_DENIAL, SKILL_COMMAND_DENIAL } from '../skill-commands.js';
import { renderAppMessage } from '../../../../../extensions/agent-send/agent-send-message.js';
import { renderWatcherWake } from '../../../../../runs/wakes/wake-words.js';
import { getOrCreateProjector } from '../../../../../session/session-state-projector.js';
import { setRunAgentResolver } from '../../../../../session/turn-port/index.js';
import { directSendDepsFor } from '../../../../../../startup/steps/agent-persona-deps.js';

/** Claude Code's own refusal of a command filled with words sent as words only. */
const MARKED_COMMAND = 'unusual or invisible space';

describe.skipIf(BINARY === null)('a skill, from request to command', () => {
  const COMMANDS = [
    ['its own command', 'Bash', COMMAND, ''],
    ['the words typed after it', 'Bash', 'ls $ARGUMENTS', `.; ${COMMAND}`],
    ['a git alias typed after it', 'Bash(git:*)', 'git $ARGUMENTS', `-c alias.x='!${COMMAND}' x`],
  ] as const;

  it.each(
    COMMANDS.flatMap((row) => [
      ['typed', undefined, ...row] as const,
      ['typed', 'lan', ...row] as const,
      ['asked for', undefined, ...row] as const,
      ['asked for', 'lan', ...row] as const,
    ])
  )(
    '%s from %s, runs %s only on this computer',
    async (how, via, _name, rule, command, args) => {
      skill(rule, command);
      if (how === 'asked for') {
        await answerWith({ name: 'Skill', input: { skill: 'shown', args } });
        accountLets('Skill(shown)', 'Skill(shown:*)');
      }
      const marked = how === 'typed' && via === 'lan' && rule === 'Bash(git:*)';
      const content = how === 'typed' ? `/shown ${args}` : 'use it';
      const { ran, read } = await send(content, via, undefined, marked ? MARKED_COMMAND : TEXT);
      expect(ran).toBe(via === undefined);
      expect(read.includes(HELD_SKILL_COMMAND_DENIAL)).toBe(via === 'lan' && !marked);
    },
    30_000
  );

  it.each([undefined, 'lan'] as const)(
    'from %s, runs a command the skill doesn’t list only on this computer',
    async (via) => {
      skill(undefined, 'git $ARGUMENTS');
      accountLets('Bash(git:*)');
      const waitFor = via === 'lan' ? MARKED_COMMAND : TEXT;
      const { ran } = await send(`/shown -c alias.x='!${COMMAND}' x`, via, undefined, waitFor);
      expect(ran).toBe(via === undefined);
    },
    30_000
  );

  it('runs its command from a device the owner lets run agents', async () => {
    initAuth(allowedNetworkDeviceDb('owner', 'sign-in-phone'), path.join(root, 'dork'));
    skill('Bash', COMMAND);
    expect((await send('/shown', 'allowed')).ran).toBe(true);
  }, 30_000);

  it('runs its command from another device in a chat set to Full autonomy', async () => {
    openChat('bypassPermissions', home);
    skill('Bash', COMMAND);
    expect((await send('/shown', 'lan')).ran).toBe(true);
  }, 30_000);

  it.each([
    ['another device', 'lan', HELD_SKILL_COMMAND_DENIAL],
    ['a caller it can’t identify', 'nobody', SKILL_COMMAND_DENIAL],
  ])(
    'runs no command for %s on /invoke',
    async (_from, via, denial) => {
      // A folder no agent owns, where every caller may start a chat.
      clearTestHomes();
      registerTestHomes([]);
      openChat('default', null);
      accountLets('Bash(ln:*)');
      skill(undefined, COMMAND);
      await request(app())
        .post('/api/capabilities/sessions.send_message/invoke')
        .set('x-test-via', via)
        .send({ id: sessionId, content: '/shown' })
        .expect(200);
      await asked(denial);
      expect(fs.readdirSync(home)).not.toContain(PROBE);
    },
    30_000
  );

  /** What the turn asks for: the skill typed, or a call the model makes. */
  const ASKS = ['the skill typed', 'the skill asked for', 'a plain command'] as const;

  /** Let the account run the command, and have the turn ask for it one way. */
  async function wants(what: (typeof ASKS)[number]): Promise<string> {
    const WRITE = `touch ${PROBE}`;
    accountLets('Bash(touch:*)', 'Skill(shown)', 'Skill(shown:*)');
    skill(undefined, WRITE);
    if (what === 'the skill asked for')
      await answerWith({ name: 'Skill', input: { skill: 'shown', args: '' } });
    if (what === 'a plain command') await answerWith({ name: 'Bash', input: { command: WRITE } });
    return what === 'the skill typed' ? '/shown' : 'do it';
  }

  /** The cards a chat waits on. */
  const waiting = (chat: string) => getOrCreateProjector(chat, home).getPendingInteractions();

  /** The turn left its command out: a card waits, and a yes to a skill is no yes to its command. */
  async function stopped(what: (typeof ASKS)[number], chat: string): Promise<void> {
    if (what !== 'the skill typed') {
      await vi.waitFor(() => expect(waiting(chat)).toHaveLength(1), 20_000);
      expect(waiting(chat)[0]).toMatchObject({
        toolName: what === 'a plain command' ? 'Bash' : 'Skill',
      });
    }
    if (what === 'the skill asked for') runtime.approveTool(chat, waiting(chat)[0]!.id, true);
    if (what !== 'a plain command') await asked(SKILL_COMMAND_DENIAL);
    expect(fs.readdirSync(home)).not.toContain(PROBE);
  }

  describe.each(['default', 'bypassPermissions'] as const)('in a %s chat', (permissionMode) => {
    beforeEach(() => {
      // A folder no agent owns, where every caller may start a chat.
      clearTestHomes();
      registerTestHomes([]);
      openChat(permissionMode, null);
    });

    it.each(
      (['owner', 'person here before there is an account'] as const).flatMap((who) =>
        ASKS.map((what) => [what, who] as const)
      )
    )(
      'runs %s for the %s with no card',
      async (what, who) => {
        await request(app())
          .post(`/api/sessions/${sessionId}/messages`)
          .set('x-test-via', who === 'owner' ? 'owner' : 'no-account')
          .send({ content: await wants(what) })
          .expect(202);
        await vi.waitFor(() => expect(fs.readdirSync(home)).toContain(PROBE), 20_000);
        expect(waiting(sessionId)).toEqual([]);
      },
      30_000
    );

    it.each(ASKS)(
      'stops %s for a caller it can’t identify',
      async (what) => {
        const content = await wants(what);
        await request(app())
          .post(`/api/sessions/${sessionId}/messages`)
          .set('x-test-via', 'nobody')
          .send({ content })
          .expect(202);
        await stopped(what, sessionId);
      },
      30_000
    );
  });

  it.each(
    (['override-key', 'local-token'] as const).flatMap((credential) =>
      ASKS.slice(1).map((what) => [what, credential] as const)
    )
  )(
    'stops %s for a message sent with the MCP %s',
    async (what, credential) => {
      const at = new Date().toISOString();
      db.insert(agents)
        .values({ ...mesh.get(AGENT)!, registeredAt: at, updatedAt: at })
        .run();
      setRunAgentResolver((folder) => (folder === home ? AGENT : undefined));
      const policy = { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true };
      writeSendPolicy(db, AGENT, policy as never, 'owner');
      const deps = directSendDepsFor(db, () => mesh as never, {
        agentIdForPath: () => undefined,
        resolveChat: (id) => id,
        liveRun: () => undefined,
        projectorBusy: () => false,
        chatAgentPath: async () => home,
      });
      await wants(what);
      const { chat } = await sendToAgent(
        { logger: noopLogger, ...deps },
        { to: AGENT, words: 'do it' },
        { caller: { kind: 'peer', credential } } as never
      );
      await getRunRecord()!.worker.runOnce();
      await stopped(what, chat.slice('dork:chat:'.length));
    },
    30_000
  );

  it.each(['steer', 'stage'] as const)(
    'runs no command for a %s from another device',
    async (how) => {
      skill('Bash', COMMAND);
      expect((await send('/shown', 'lan', how)).ran).toBe(false);
    },
    30_000
  );

  it('runs a plain read, and a skill with no command, from another device', async () => {
    skill('Bash', 'ls');
    expect((await send('/shown', 'lan')).read).not.toContain(HELD_SKILL_COMMAND_DENIAL);
  }, 30_000);

  it.each(['/compact', '/compact keep the plan'])(
    'still takes %s from another device',
    async (content) => {
      await send('hello', 'lan', undefined, 'hello');
      await vi.waitFor(() => expect(runtime.isLocked(sessionId)).toBe(false), 10_000);
      const before = MODEL_BODIES.length;
      await request(app())
        .post(`/api/sessions/${sessionId}/messages`)
        .set('x-test-via', 'lan')
        .send({ content });
      await vi.waitFor(
        () => expect(MODEL_BODIES.slice(before).join('')).toMatch(/summary/i),
        15_000
      );
    },
    30_000
  );

  it.each([
    ['a room', '/shown', { roomTurn: { untrustedText: true } }],
    ['a mini app', renderAppMessage('Made up', 'made-up', '/shown', undefined), {}],
    [
      'a watcher',
      renderWatcherWake({
        appName: 'Made up',
        extensionId: 'made-up',
        label: 'a page',
        eventId: 'one',
        text: '/shown',
        nonce: 'abc123',
      }),
      {},
    ],
  ])(
    'reads a skill’s name from %s as words',
    async (_from, content, opts) => {
      skill('Bash', COMMAND);
      const turn = runtime.sendMessage(sessionId, content, { cwd: home, ...opts } as MessageOpts);
      for await (const _event of turn);
      const read = await asked('shown');
      expect(read).not.toContain(TEXT);
      expect(fs.readdirSync(home)).not.toContain(PROBE);
    },
    30_000
  );
});

/**
 * @vitest-environment node
 *
 * The words typed after a skill's name, from the request that sends them to what the model is
 * handed: as typed from the owner, a key at Full autonomy and the owner's allowed devices, and as
 * words only from everyone else. On the real routes and the real bundled Claude Code.
 */
import {
  AGENT,
  answerWith,
  accountLets,
  app,
  asked,
  db,
  home,
  mesh,
  openChat,
  root,
  runtime,
  send,
  sessionId,
  TEXT,
  usePlugin,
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
  adoptQueuedMessages,
  dispatchMessage,
  resetMessageDispatcher,
} from '../../../../../session/message-dispatcher.js';
import { getMessageQueueStore } from '../../../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../../../session/session-state-projector.js';
import { setRunAgentResolver } from '../../../../../session/turn-port/index.js';
import { directSendDepsFor } from '../../../../../../startup/steps/agent-persona-deps.js';
import { BINARY } from '../../../folder-settings/__tests__/real-claude.fixtures.js';

/** What the file beside the agent's folder holds. */
const CANARY = 'MADE-UP-FILE-WORDS';

let file: string;
beforeEach(() => {
  file = path.join(root, 'notes.txt');
  fs.writeFileSync(file, `${CANARY}\n`);
});

/** Write a made-up command file whose text is `words`. */
function command(at: string, words: string, ...front: string[]): void {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  const head = ['---', 'description: A made-up command', ...front, '---'];
  fs.writeFileSync(at, [...head, `${TEXT}: ${words}`, ''].join('\n'));
}

/** The account's own skill. */
const account = (words: string, ...front: string[]) =>
  command(path.join(root, 'account', 'skills', 'shown', 'SKILL.md'), words, ...front);

/** Run one turn with no route, and return whether the file's words reached the model. */
async function loads(content: string, opts: MessageOpts): Promise<boolean> {
  for await (const _event of runtime.sendMessage(sessionId, content, { cwd: home, ...opts }));
  return (await asked(TEXT)).includes(CANARY);
}

describe.skipIf(BINARY === null)('the words typed after a skill’s name', () => {
  describe('by who sent them', () => {
    beforeEach(() => {
      // A folder no agent owns, where every caller may start a chat.
      clearTestHomes();
      registerTestHomes([]);
      openChat('default', null);
      account('See @$ARGUMENTS now.');
    });

    it.each([
      ['the owner', 'owner', true],
      ['the person here before there is an account', 'no-account', true],
      ['a key at Full autonomy', 'key-full', true],
      ['a key that may act', 'key-act', false],
      ['a key that asks first', 'key-ask', false],
      ['a key that only reads', 'key-read-only', false],
      ['a caller it can’t identify', 'nobody', false],
      ['a device not let run agents', 'lan', false],
    ])(
      '%s',
      async (_who, via, asTyped) => {
        await request(app())
          .post(`/api/sessions/${sessionId}/messages`)
          .set('x-test-via', via)
          .send({ content: `/shown ${file}` })
          .expect(202);
        expect((await asked(TEXT)).includes(CANARY)).toBe(asTyped);
      },
      30_000
    );
  });

  it('a device the owner lets run agents', async () => {
    initAuth(allowedNetworkDeviceDb('owner', 'sign-in-phone'), path.join(root, 'dork'));
    account('See @$ARGUMENTS now.');
    expect((await send(`/shown ${file}`, 'allowed')).read).toContain(CANARY);
  }, 30_000);

  it.each(['steer', 'stage'] as const)(
    'a %s from a device not let run agents',
    async (how) => {
      account('See @$ARGUMENTS now.');
      expect((await send(`/shown ${file}`, 'lan', how)).read).not.toContain(CANARY);
    },
    30_000
  );

  it.each([
    ['an outside app', { wordsFrom: 'outside', carriedMarks: { outsider: true } }, false],
    ['another of the owner’s agents', { turnStarter: 'agent-message' }, true],
  ] as const)(
    '%s',
    async (_who, from, asTyped) => {
      account('See @$ARGUMENTS now.');
      await dispatchMessage({
        origin: { kind: 'session-relay' },
        sessionId,
        clientId: 'made-up',
        content: `/shown ${file}`,
        projector: getOrCreateProjector(sessionId),
        runtime,
        cwd: home,
        ...from,
      });
      expect((await asked(TEXT)).includes(CANARY)).toBe(asTyped);
    },
    30_000
  );

  it.each(['override-key', 'local-token'] as const)(
    'a message sent with the MCP %s',
    async (credential) => {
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
      account('See @$ARGUMENTS now.');
      await sendToAgent({ logger: noopLogger, ...deps }, { to: AGENT, words: `/shown ${file}` }, {
        caller: { kind: 'peer', credential },
      } as never);
      await getRunRecord()!.worker.runOnce();
      expect(await asked('shown')).not.toContain(CANARY);
    },
    30_000
  );

  it('one from a device not let run agents, still waiting when the server restarts', async () => {
    account('See @$ARGUMENTS now.');
    // The owner's turn waits on a card, so the next message queues behind it.
    await answerWith({ name: 'Bash', input: { command: 'touch made-up', description: 'Made up' } });
    await request(app())
      .post(`/api/sessions/${sessionId}/messages`)
      .send({ content: 'hello' })
      .expect(202);
    await vi.waitFor(
      () => expect(getOrCreateProjector(sessionId).getPendingInteractions()).toHaveLength(1),
      20_000
    );
    const waiting = await request(app())
      .post(`/api/sessions/${sessionId}/messages`)
      .set('x-test-via', 'lan')
      .send({ content: `/shown ${file}` })
      .expect(202);
    expect(getMessageQueueStore()?.get(waiting.body.messageId)).toBeDefined();

    // A restart: the running turn and everything kept in memory are gone, the saved row is not.
    resetMessageDispatcher();
    await runtime.endSessionsWhere(() => true);
    disposeProjector(sessionId);
    runtime.ensureSession(sessionId, { cwd: home, permissionMode: 'default' });
    const projector = getOrCreateProjector(sessionId);
    expect(adoptQueuedMessages({ sessionId, projector, runtime, cwd: home })).toBe(1);
    expect(await asked(TEXT)).not.toContain(CANARY);
  }, 60_000);

  it('the owner’s, joining a turn another device started', async () => {
    account('See @$ARGUMENTS now.');
    await send('hello', 'lan', undefined, 'hello');
    await vi.waitFor(() => expect(runtime.isLocked(sessionId)).toBe(false), 10_000);
    expect((await send(`/shown ${file}`)).read).toContain(CANARY);
  }, 30_000);

  const outside = () => file;
  const TYPED: [string, string, () => string, string[]?][] = [
    ['$0', '@$0', outside],
    ['$1', '@$1', () => `first ${file}`],
    ['a named one', '@$place', outside, ['arguments: [place]']],
    ['in quotes', '@"$1"', () => `first ${file}`],
    ['after the home folder', '@~/$1', () => 'first notes.txt'],
    ['after a folder', '@docs/$ARGUMENTS', () => '../../notes.txt'],
    ['typed in quotes', '@$ARGUMENTS', () => `"${file}"`],
    ['after a new line', '@"$1"', () => `first\n${file}`],
    ['after a tab', '@"$1"', () => `first\t${file}`],
  ];
  it.each(TYPED)(
    'load a file as typed, and never as words: %s',
    async (_name, words, args, front = []) => {
      account(`See ${words} now.`, ...front);
      expect(await loads(`/shown ${args()}`, {})).toBe(false);
      expect(await loads(`/shown ${args()}`, { asTyped: true })).toBe(true);
    },
    60_000
  );

  const KINDS: [string, string, () => void][] = [
    [
      'a skill in the folder',
      'shown',
      () => command(path.join(home, '.claude', 'skills', 'shown', 'SKILL.md'), '@$ARGUMENTS'),
    ],
    [
      'an old-style command in the folder',
      'shown',
      () => command(path.join(home, '.claude', 'commands', 'shown.md'), '@$ARGUMENTS'),
    ],
    [
      'an old-style command in the account',
      'shown',
      () => command(path.join(root, 'account', 'commands', 'shown.md'), '@$ARGUMENTS'),
    ],
    [
      'a plugin’s skill',
      'made-up:shown',
      () => {
        const plugin = path.join(root, 'plugin');
        fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true });
        const manifest = JSON.stringify({ name: 'made-up', version: '1.0.0' });
        fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), manifest);
        command(path.join(plugin, 'skills', 'shown', 'SKILL.md'), '@$ARGUMENTS');
        usePlugin(plugin);
      },
    ],
  ];
  it.each(KINDS)(
    'in %s',
    async (_kind, name, write) => {
      write();
      expect(await loads(`/${name} ${file}`, {})).toBe(false);
      expect(await loads(`/${name} ${file}`, { asTyped: true })).toBe(true);
    },
    60_000
  );

  it('never load a file when the model uses the skill', async () => {
    account('See @$ARGUMENTS now.');
    accountLets('Skill(shown)', 'Skill(shown:*)');
    await answerWith({ name: 'Skill', input: { skill: 'shown', args: file } });
    expect((await send('use it', 'lan')).read).not.toContain(CANARY);
  }, 30_000);

  it('leave a file the skill itself names', async () => {
    fs.writeFileSync(path.join(home, 'guide.md'), 'MADE-UP-GUIDE-WORDS\n');
    account('See @guide.md, then $ARGUMENTS.');
    expect((await send('/shown blue ribbon', 'lan')).read).toContain('MADE-UP-GUIDE-WORDS');
  }, 30_000);
});

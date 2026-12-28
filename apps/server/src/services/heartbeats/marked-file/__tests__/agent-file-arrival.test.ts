/**
 * The files of an agent as it is registered or found by a scan, over a real Mesh: who counts as the
 * first version's editor, which history a folder registered again goes on from, and what a folder
 * nobody asked for starts with.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MeshCore } from '@dorkos/mesh';
import { noopLogger } from '@dorkos/shared/logger';
import {
  followAgentArrivals,
  heartbeatMarks,
  wireAgentFiles,
} from '../../../../startup/records/agent-file-wiring.js';
import { runWithAuditActor } from '../../../record/audit/audit-context.js';
import { AFTER, BEFORE, db, editTurn, FILE, home, JUNO, start, stop } from './agent-file-world.js';

let mesh: MeshCore;

beforeEach(async () => {
  await start();
  mesh = new MeshCore({ db, logger: noopLogger, defaultScanRoot: path.dirname(home) });
  wireAgentFiles(db, () => mesh);
  followAgentArrivals(mesh);
});
afterEach(async () => {
  mesh.close();
  await stop();
});

/** Do something as one of Juno's chats does with a tool. */
const asChat = <T>(sessionId: string, act: () => T): T =>
  runWithAuditActor(
    {
      actor: { kind: 'agent', accountId: JUNO, displayName: 'Juno' },
      surface: 'mcp',
      sessionId,
    },
    act
  );
/** Register a folder as one of Juno's chats. */
const register = (chat: string, folder: string) =>
  asChat(chat, () =>
    mesh.registerByPath(folder, { name: 'nova', runtime: 'claude-code' }, 'mcp-tool')
  );
/** Scan the folder every agent's home is in. */
const scan = async () => {
  for await (const _ of mesh.discover([path.dirname(home)], { maxDepth: 2 })) void _;
};
const markedNow = (id: string, text = AFTER) =>
  heartbeatMarks().fileVersions!.versionOf(id, text)?.marked;

it.each([
  ['read outside text', true],
  ['clean', false],
] as const)('a chat that %s registers an agent: marked is %s', async (how, marked) => {
  const { chat } = await editTurn(how, 'the shell');
  const folder = path.join(path.dirname(home), 'nova');
  fs.mkdirSync(path.join(folder, '.dork'), { recursive: true });
  fs.writeFileSync(path.join(folder, FILE), AFTER);
  const nova = await register(chat, folder);
  expect(markedNow(nova.id)).toBe(marked);
});

it('a folder registered again under a new id goes on from its version', async () => {
  await editTurn('read outside text', 'the shell');
  const { chat } = await editTurn('clean', 'a file tool', `${AFTER}- One more.\n`);
  await editTurn('clean', 'a file tool');
  await mesh.unregister(JUNO);
  fs.rmSync(path.join(home, '.dork', 'agent.json'), { force: true });
  const again = await register(chat, home);
  expect(again.id).not.toBe(JUNO);
  expect(markedNow(again.id)).toBe(true);
});

const NOVA = '01KBEATAGENTN0000000000000';

it.each([
  {
    what: 'the same agent in a copy with new text',
    id: JUNO,
    text: AFTER,
    by: 'nobody',
    marked: true,
  },
  {
    what: 'the same agent in a copy with its own text',
    id: JUNO,
    text: BEFORE,
    by: 'nobody',
    marked: false,
  },
  { what: 'a new agent', id: NOVA, text: AFTER, by: 'nobody', marked: true },
  {
    what: 'a new agent, in a clean chat’s scan',
    id: NOVA,
    text: AFTER,
    by: 'a chat',
    marked: true,
  },
  { what: 'a new agent, in a person’s scan', id: NOVA, text: AFTER, by: 'a person', marked: false },
] as const)(
  'a folder the scan finds, holding $what: marked is $marked',
  async ({ id, text, by, marked }) => {
    const { chat } = await editTurn('clean', 'the shell', BEFORE);
    const copy = path.join(path.dirname(home), 'copy');
    fs.cpSync(home, copy, { recursive: true });
    fs.writeFileSync(path.join(copy, FILE), text);
    if (id === JUNO) fs.rmSync(path.join(home, '.dork', 'agent.json'));
    else {
      const manifest = path.join(copy, '.dork', 'agent.json');
      const juno = JSON.parse(fs.readFileSync(manifest, 'utf8')) as object;
      fs.writeFileSync(manifest, JSON.stringify({ ...juno, id, name: 'nova' }));
    }
    if (by === 'a chat') await asChat(chat, scan);
    else if (by === 'a person') {
      const person = { kind: 'person', accountId: 'owner', displayName: 'Ada' } as const;
      await runWithAuditActor({ actor: person, surface: 'app' }, scan);
    } else await scan();
    expect(mesh.getProjectPath(id)).toBe(copy);
    expect(markedNow(id, text)).toBe(marked);
  }
);

/**
 * Which folder a program's key may name for a chat (spec `send-to-an-agent`
 * §8.7, DOR-5325): one without files names only a registered agent's. How the
 * send route asks it is in `sessions-unknown-id.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshCore } from '@dorkos/mesh';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { RequestFacts } from '../../http/request-facts.js';
import { initBoundary } from '../../lib/boundary.js';
import { filesRefusal } from '../../lib/program-reach/file-doors.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import {
  chatProcessCapabilities,
  setChatProcessControl,
} from '../../services/core/runtime-doors/chat-doors/chat-process-capabilities.js';
import {
  sessionAgentFacts,
  setSessionAgentFacts,
} from '../../services/session/turn-port/agent-facts.js';
import { callerFactsFor } from '../capability-caller-facts.js';
import { keyFolderRefusal } from '../key-folder.js';
import { sessionProcessControl } from '../session-process-control.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'key-folder-')));
const AGENT = path.join(ROOT, 'scout');
const ELSEWHERE = path.join(ROOT, 'elsewhere');
fs.mkdirSync(path.join(AGENT, 'inside'), { recursive: true });
fs.mkdirSync(path.join(ELSEWHERE, 'deep'), { recursive: true });
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const meshCore = { listWithPaths: () => [{ projectPath: AGENT }] } as unknown as MeshCore;
const FULL = JSON.stringify(PROGRAM_LEVELS['Full autonomy']);
const unwired = sessionAgentFacts();

beforeEach(async () => {
  await initBoundary(ROOT);
  setSessionAgentFacts({ ...unwired, home: () => ({ kind: 'none' }) });
  installPrograms([
    { id: 'off', row: { reach: 'all', files: false } },
    { id: 'on', row: { reach: 'all', files: true } },
    { id: 'full', row: { reach: 'all', levelJson: FULL } },
    { id: 'own-full', row: { reach: 'own', levelJson: FULL } },
  ]);
});
afterEach(() => {
  vi.restoreAllMocks();
  installProgramReach(null);
  setSessionAgentFacts(undefined);
});

const facts = (user: unknown) =>
  ({
    headers: { host: 'localhost' },
    peerAddress: '127.0.0.1',
    method: 'POST',
    ingress: 'direct',
    user,
  }) as unknown as RequestFacts;
const says = async (user: unknown, ...folders: (string | undefined)[]) =>
  (await keyFolderRefusal(facts(user), meshCore, folders))?.detail;

describe('the folder a key names', () => {
  it('is a registered agent’s, for a key without files', async () => {
    for (const [key, hold] of [
      ['off', 'all'],
      ['own-full', 'own'],
    ] as const) {
      expect(await says(keyUser(key), AGENT, path.join(AGENT, 'inside'))).toBeUndefined();
      expect(await says(keyUser(key), undefined, '')).toBeUndefined();
      expect(await says(keyUser(key), AGENT, ELSEWHERE)).toBe(filesRefusal('folder', hold).error);
      // A name that only starts like the agent's folder, and a way back out of it.
      expect(await says(keyUser(key), `${AGENT}-two`)).toBeDefined();
      expect(await says(keyUser(key), `${AGENT}/../elsewhere`)).toBeDefined();
    }
  });

  it('is a full path, judged by the real folder behind it', async () => {
    const link = path.join(AGENT, 'link');
    fs.symlinkSync(path.join(ELSEWHERE, 'deep'), link);
    fs.symlinkSync(AGENT, path.join(ROOT, 'way-in'));
    vi.spyOn(process, 'cwd').mockReturnValue(AGENT);
    for (const folder of ['~', '~/notes', '.', 'inside', link, `${link}/..`, `${AGENT}/./inside`]) {
      expect(await says(keyUser('off'), folder), folder).toBeDefined();
    }
    for (const folder of [`${AGENT}/`, path.join(ROOT, 'way-in'), path.join(AGENT, 'new')]) {
      expect(await says(keyUser('off'), folder), folder).toBeUndefined();
    }
  });

  it('is any folder for a key with files, or a person', async () => {
    for (const user of [keyUser('on'), keyUser('full'), { userId: 'o', credential: 'cookie' }]) {
      expect(await says(user, ELSEWHERE)).toBeUndefined();
    }
  });

  it('is no agent’s when whose it is can’t be settled', async () => {
    setSessionAgentFacts({ ...unwired, home: () => ({ kind: 'refused' }) as never });
    expect(await says(keyUser('off'), AGENT)).toBe(filesRefusal('folder', 'all').error);
  });
});

it('is held to the same rule when a key forks a chat', async () => {
  const door = chatProcessCapabilities.find((c) => c.id === 'sessions.fork')!;
  setChatProcessControl(
    sessionProcessControl(
      meshCore,
      () => true,
      () => false
    )
  );
  const fork = async (keyId: string, cwd: string) => {
    const callerFacts = callerFactsFor(facts(keyUser(keyId)), door.surfaces.http);
    const input = { id: '00000000-0000-4000-8000-0000000000a1', cwd, request: {} };
    const said = door.invoke({} as never, input, { request: { callerFacts } } as never);
    return Promise.resolve(said).then(
      () => 'forked',
      (err: unknown) => JSON.stringify(err)
    );
  };
  const held = filesRefusal('folder', 'own').error;
  vi.spyOn(process, 'cwd').mockReturnValue(AGENT);
  for (const folder of [ELSEWHERE, '~/notes', `${AGENT}/link/../notes`]) {
    expect(await fork('own-full', folder), folder).toContain(held);
  }
  expect(await fork('own-full', AGENT)).not.toContain(held);
  expect(await fork('full', ELSEWHERE)).not.toContain('This key can’t use that folder');
  setChatProcessControl(undefined);
});

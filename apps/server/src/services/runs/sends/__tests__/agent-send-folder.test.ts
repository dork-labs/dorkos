/**
 * Where `agent.send` may start a turn (DOR-5325): a key below Full autonomy
 * messages an agent whose folder holds nothing that runs on its own, judged by
 * where that folder leads. Real folders and links in a made-up home, over the
 * real run record and send store.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSends, turnRuns } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { writeSendPolicy } from '../../../mesh/send-policy/send-policy-store.js';
import { sendToAgent } from '../send-capability.js';
import {
  AGENT,
  OTHER_AGENT,
  OWNER,
  contextFor,
  refusalOf,
  sendWorld,
  type SendWorld,
} from './send-fixture.js';

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'send-folder-')));
const PROJECT = path.join(HOME, 'code', 'project');

const key = (keyId: string) => ({ kind: 'program', accountId: OWNER, keyId }) as const;
const PERSON = { kind: 'person', accountId: OWNER } as const;
const FOX = { kind: 'agent', agentId: OTHER_AGENT } as const;
const row = (asks: string, reach: string) => ({
  reach: 'own' as const,
  levelJson: JSON.stringify({ asks, reach }),
});

let world: SendWorld;

beforeAll(() => {
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  fs.mkdirSync(path.join(HOME, 'Library', 'LaunchAgents'), { recursive: true });
  fs.mkdirSync(PROJECT, { recursive: true });
  fs.symlinkSync(path.join(HOME, 'Library', 'LaunchAgents'), path.join(PROJECT, 'link'));
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(HOME, { recursive: true, force: true });
});

beforeEach(() => {
  world = sendWorld([
    { id: 'key-unset' },
    { id: 'key-act', row: row('when-risky', 'edit') },
    { id: 'key-full', row: row('never', 'everything') },
  ]);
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
});

/** Send to the agent, at home in `folder`. */
function send(caller: Parameters<typeof contextFor>[0], folder: string) {
  vi.spyOn(world.record.port, 'agentHomeOf').mockReturnValue(folder);
  return sendToAgent(
    { logger: noopLogger, directSendDeps: world.deps },
    { to: AGENT, words: 'Draft the release notes.' },
    contextFor(caller)
  );
}

describe('the folder a send’s turn stands in', () => {
  it.each([
    ['login items', path.join(HOME, 'Library', 'LaunchAgents')],
    ['the folder that holds them', path.join(HOME, 'Library')],
    ['a project link to them', path.join(PROJECT, 'link')],
  ])('needs a key at Full autonomy: %s', async (_name, folder) => {
    for (const keyId of ['key-unset', 'key-act']) {
      expect(await refusalOf(send(key(keyId), folder)), keyId).toMatchObject({
        code: 'SEND_FOLDER_NEEDS_FULL',
        error: 'A key needs Full autonomy to message an agent in that folder.',
      });
    }
    expect(world.db.select().from(agentSends).all()).toEqual([]);
    expect(world.db.select().from(turnRuns).all()).toEqual([]);
    for (const caller of [key('key-full'), PERSON, FOX]) {
      expect((await send(caller, folder)).status, caller.kind).toBe('queued');
    }
  });

  it('is an ordinary project’s for every caller', async () => {
    for (const caller of [key('key-unset'), key('key-act'), key('key-full'), PERSON, FOX]) {
      expect((await send(caller, PROJECT)).status, caller.kind).toBe('queued');
    }
  });
});

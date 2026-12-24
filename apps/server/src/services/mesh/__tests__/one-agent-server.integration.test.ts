/**
 * A server with DorkBot off and one agent (spec `send-to-an-agent` §13, P13's
 * boot half): a data folder whose config says `agents.dorkBot: off` boots its
 * DorkBot step without making DorkBot, takes one agent the owner adds as its
 * default, and the features that need DorkBot answer their lines.
 *
 * Real config, a real `MeshCore` and the real creation pipeline, sealed in one
 * temp tree like `owner-made-creation.integration.test.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MeshCore } from '@dorkos/mesh';
import { RelayCore } from '@dorkos/relay';
import { createTestDb } from '@dorkos/test-utils/db';
import { configManager, initConfigManager } from '../../core/config-manager.js';
import { createAgentWorkspace } from '../../core/agent-creator.js';
import { initBoundary } from '../../../lib/boundary.js';
import { postFirstRunWelcome } from '../../core/onboarding/welcome.js';
import { guardRunPlacement } from '../../tasks/execution/run-place-guard.js';
import { DORKBOT_OFF_MESSAGE } from '@dorkos/shared/dorkbot-templates';
import { NO_AGENT_DORKBOT_OFF_MESSAGE, isDorkBotOn } from '../../../lib/dorkbot/dorkbot-switch.js';
import { ensureDorkBotUnlessOff } from '../dorkbot/dorkbot-switch.js';

let tmpRoot: string;
let dorkHome: string;
let relay: RelayCore;
let mesh: MeshCore;

beforeEach(async () => {
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'one-agent-server-')));
  dorkHome = path.join(tmpRoot, 'dork-home');
  await fs.mkdir(dorkHome);
  await fs.mkdir(path.join(tmpRoot, 'fake-home'));
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', path.join(tmpRoot, 'fake-home'));
  // The first boot of a data folder written with DorkBot off.
  await fs.writeFile(
    path.join(dorkHome, 'config.json'),
    JSON.stringify({
      version: 1,
      agents: {
        defaultDirectory: path.join(dorkHome, 'agents'),
        defaultAgent: 'dorkbot',
        dorkBot: 'off',
      },
    })
  );
  initConfigManager(dorkHome);
  await initBoundary(tmpRoot);
  relay = new RelayCore({ dataDir: path.join(tmpRoot, 'relay') });
  mesh = new MeshCore({ db: createTestDb(), relayCore: relay, defaultScanRoot: tmpRoot });
});

afterEach(async () => {
  mesh.close();
  await relay.close();
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('a server with DorkBot off and one agent', () => {
  it('boots without DorkBot and takes the one agent the owner adds as its default', async () => {
    expect(isDorkBotOn()).toBe(false);
    await expect(ensureDorkBotUnlessOff(mesh, dorkHome)).resolves.toBe('off');
    await expect(fs.stat(path.join(dorkHome, 'agents', 'dorkbot'))).rejects.toThrow();

    const scoutDir = path.join(dorkHome, 'agents', 'scout');
    await createAgentWorkspace({ name: 'scout', directory: scoutDir }, mesh, {
      madeByPerson: true,
    });
    expect(mesh.list().map((agent) => agent.name)).toEqual(['scout']);
    expect(configManager.get('agents').defaultAgent).toBe('scout');
  });

  it('answers its lines where a feature needs DorkBot', () => {
    // A background task with no agent of its own.
    expect(() => guardRunPlacement({ cwd: tmpRoot })).toThrow(NO_AGENT_DORKBOT_OFF_MESSAGE);

    // The onboarding welcome, with only the owner's own agent in #team.
    const rooms = {
      findWellKnownRoom: () => ({ id: 'team-room' }) as never,
      listAgentMembers: () => [
        { authorId: 'scout-author', agentPath: path.join(dorkHome, 'agents', 'scout') },
      ],
      postAgentGreeting: vi.fn(),
      hasEntry: () => false,
    };
    expect(() =>
      postFirstRunWelcome({
        config: configManager,
        rooms,
        dorkbotPath: path.join(dorkHome, 'agents', 'dorkbot'),
        personName: () => null,
        dorkBotOn: isDorkBotOn,
      })
    ).toThrow(DORKBOT_OFF_MESSAGE);
    expect(rooms.postAgentGreeting).not.toHaveBeenCalled();
  });
});

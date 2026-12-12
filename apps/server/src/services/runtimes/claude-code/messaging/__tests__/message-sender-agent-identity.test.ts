import { isolatedRequiredLaunchOwner } from './required-launch-fixture.js';
/**
 * Who the Claude adapter mints a session's identity token FOR (spec
 * `agent-trust` §3.1, DOR-1264).
 *
 * The token rides the SDK subprocess env, and the name it carries is not
 * bookkeeping: `describeAgent` replays it to every in-session tool call, and the
 * rooms domain writes it straight onto the agent's author row
 * (`room-capabilities.ts` → `AuthorRegistry.resolveAgent`). So a token minted
 * under `agents.name` — the SLUG that addresses an agent, not the label that
 * renders it — renamed a live agent to `docs-writer` in every room message it
 * wrote and in the member list, and did it again on its next tool call.
 *
 * These tests mint against a REAL `AgentIdentityService` over a test DB and
 * resolve the token back out of the options handed to `query()`, so a token that
 * carries the wrong name fails here rather than in a room.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../../core/agent-identity/index.js';
import { AGENT_TOKEN_ENV_VAR } from '@dorkos/shared/agent-facts';
import { setProcessTokenPort } from '../../../shared/references/process-token-port.js';
import { wireProcessTokenPort } from '../../../../../startup/steps/work-graph.js';
import { executeSdkQuery, type MessageSenderOpts } from '../message-sender.js';
import { resolveLaunch } from '../launch-resolver.js';
import type { AgentSession } from '../../agent-types.js';
import {
  SPACE_ID_FILENAME,
  resetLocalSpaceIdForTests,
  loadLocalSpaceId,
} from '../../../../../lib/identity/space-id.js';
import { INSTANCE_ID_FILENAME } from '../../../../../lib/instance-id.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';

const requiredLaunches = isolatedRequiredLaunchOwner();

// Every scratch folder counts as a registered home here, so this suite's
// mocked mesh decides who is an agent, as it did before homes (DOR-2355).
beforeEach(() => registerEveryFolderAsHome());
afterEach(() => clearTestHomes());

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: vi.fn(),
}));
vi.mock('../context-builder.js', () => ({
  buildSystemPromptAppend: vi
    .fn()
    .mockResolvedValue({ text: '<env>mock</env>', stable: '<env>mock</env>' }),
  renderContextEntry: vi.fn((entry: { kind: string }) => `<${entry.kind}>mock</${entry.kind}>`),
}));
vi.mock('../../../../../lib/boundary.js', () => ({
  validateBoundary: vi.fn().mockResolvedValue('/mock/project'),
  validateBoundaryOrDorkHome: vi.fn().mockResolvedValue('/mock/project'),
}));
vi.mock('../../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../../relay/relay-state.js', () => ({
  isRelayEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../tasks/task-state.js', () => ({
  isTasksEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(undefined) },
}));
vi.mock('../../../../core/credential-env.js', () => ({
  resolveClaudeCredentialEnv: vi.fn().mockResolvedValue({}),
}));

const AGENT_CWD = '/mock/project';

function makeSession(): AgentSession {
  return {
    sdkSessionId: 'sdk-1',
    lastActivity: Date.now(),
    permissionMode: 'default',
    hasStarted: false,
    pendingInteractions: new Map(),
    eventQueue: [],
  };
}

/**
 * A mesh that reports one agent at {@link AGENT_CWD}.
 *
 * The default carries the pair a real manifest has and the whole bug turned on:
 * a slug that addresses the agent and a different string that renders it. A fake
 * where the two are equal cannot tell which one was minted.
 */
function meshWithAgent(
  agent: { name: string; displayName?: string } = {
    name: 'docs-writer',
    displayName: 'Docs Writer',
  }
): AgentRegistryPort {
  return {
    getByPath: (cwd: string) =>
      cwd === AGENT_CWD ? { id: '01JAGENT0000000000000000', ...agent } : undefined,
    listWithPaths: () => [],
    updateLastSeen: () => {},
  } as unknown as AgentRegistryPort;
}

/** Drive one turn and return the options the SDK was launched with. */
async function launchWith(meshCore: AgentRegistryPort | null): Promise<Options> {
  let captured: Options | undefined;
  vi.mocked(query).mockImplementation((args) => {
    captured = args.options;
    return { [Symbol.asyncIterator]: async function* () {} } as unknown as ReturnType<typeof query>;
  });
  const opts: MessageSenderOpts = {
    cwd: AGENT_CWD,
    meshCore,
    requiredLaunches,
    onSdkSessionRebind: async () => {},
  };
  for await (const _event of executeSdkQuery('s1', 'hello', makeSession(), opts)) {
    // The launch options are what these tests read.
  }
  return captured!;
}

describe('executeSdkQuery — who the session token is minted for', () => {
  let db: ReturnType<typeof createTestDb>;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createTestDb();
    initAgentIdentityService(db);
  });

  afterEach(() => {
    resetAgentIdentityService();
  });

  it('mints under the name a person reads, never the agent addressing slug', async () => {
    const options = await launchWith(meshWithAgent());

    const token = (options.env as Record<string, string>)[AGENT_TOKEN_ENV_VAR]!;
    const identity = await initAgentIdentityService(db).resolve(token);

    // `docs-writer` here is what the rooms domain writes onto the author row,
    // so this assertion is the rename the room showed (DOR-1264).
    expect(identity?.displayName).not.toBe('docs-writer');
    expect(identity?.displayName).toBe('Docs Writer');
    expect(identity?.agentPath).toBe(AGENT_CWD);
  });

  it('falls back to the slug for an agent that has no display name of its own', async () => {
    const options = await launchWith(meshWithAgent({ name: 'docs-writer' }));

    const token = (options.env as Record<string, string>)[AGENT_TOKEN_ENV_VAR]!;
    const identity = await initAgentIdentityService(db).resolve(token);

    // Nothing is invented: the slug is the only name this agent has.
    expect(identity?.displayName).toBe('docs-writer');
  });

  it('names its chat with the token only while the per-message turn runs (DOR-5264)', async () => {
    const identities = initAgentIdentityService(db);
    wireProcessTokenPort();
    try {
      let during: string | undefined;
      let token = '';
      vi.mocked(query).mockImplementation((args) => {
        token = (args.options!.env as Record<string, string>)[AGENT_TOKEN_ENV_VAR]!;
        return {
          async *[Symbol.asyncIterator]() {
            during = (await identities.resolve(token))?.chatId;
          },
        } as unknown as ReturnType<typeof query>;
      });
      const opts: MessageSenderOpts = {
        cwd: AGENT_CWD,
        meshCore: meshWithAgent(),
        requiredLaunches,
        onSdkSessionRebind: async () => {},
      };
      for await (const _event of executeSdkQuery('s1', 'hello', makeSession(), opts)) {
        // The token's chat is read during the turn and after it.
      }
      expect(during).toBe('s1');
      expect((await identities.resolve(token))?.chatId).toBeUndefined();
    } finally {
      setProcessTokenPort(undefined);
    }
  });

  it('leaves a directory that hosts no agent unattributed, exactly as before', async () => {
    const options = await launchWith(null);

    expect((options.env as Record<string, string>)[AGENT_TOKEN_ENV_VAR]).toBeUndefined();
  });
});

describe('executeSdkQuery — the references a signature carries (DOR-5138)', () => {
  let dorkHome: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    initAgentIdentityService(createTestDb());
    dorkHome = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-refs-'));
    // Where a turn WOULD mint, if it read the file itself: it must not.
    vi.stubEnv('DORK_HOME', dorkHome);
    // Ambient values from the server's own environment must never ride through.
    vi.stubEnv('DORKOS_AGENT_ID', 'ambient-agent');
    vi.stubEnv('DORKOS_SPACE_ID', 'ambient-space');
  });

  afterEach(async () => {
    resetLocalSpaceIdForTests();
    vi.unstubAllEnvs();
    resetAgentIdentityService();
    await fs.rm(dorkHome, { recursive: true, force: true });
  });

  it('names the chat’s Mesh agent and the space boot loaded, never the install id', async () => {
    const installId = '11111111-2222-3333-4444-555555555555';
    await fs.writeFile(path.join(dorkHome, INSTANCE_ID_FILENAME), installId);
    const spaceId = await loadLocalSpaceId(dorkHome);

    const env = (await launchWith(meshWithAgent())).env as Record<string, string>;

    expect(env.DORKOS_AGENT_ID).toBe('01JAGENT0000000000000000');
    expect(spaceId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(env.DORKOS_SPACE_ID).toBe(spaceId);
    expect(Object.values(env)).not.toContain(installId);
  });

  it('leaves the agent out when the folder hosts no agent, and keeps the space', async () => {
    const spaceId = await loadLocalSpaceId(dorkHome);
    const env = (await launchWith(null)).env as Record<string, string>;

    expect(env).not.toHaveProperty('DORKOS_AGENT_ID');
    expect(env.DORKOS_SPACE_ID).toBe(spaceId);
  });

  it('pins the same Mesh id on the launch, so a changed id relaunches the warm process', async () => {
    const resolved = await resolveLaunch({
      sessionId: 's1',
      content: 'hello',
      session: makeSession(),
      opts: {
        cwd: AGENT_CWD,
        meshCore: meshWithAgent(),
        requiredLaunches,
        onSdkSessionRebind: async () => {},
      },
      effectiveCwd: AGENT_CWD,
    });

    expect(resolved.launch.agentIdentity?.agentId).toBe('01JAGENT0000000000000000');
    expect((resolved.launch.options.env as Record<string, string>).DORKOS_AGENT_ID).toBe(
      resolved.launch.agentIdentity?.agentId
    );
  });

  it('carries no space id and writes no file when the server never booted', async () => {
    const env = (await launchWith(meshWithAgent())).env as Record<string, string>;

    expect(env).not.toHaveProperty('DORKOS_SPACE_ID');
    expect(await fs.readdir(dorkHome)).not.toContain(SPACE_ID_FILENAME);
  });
});

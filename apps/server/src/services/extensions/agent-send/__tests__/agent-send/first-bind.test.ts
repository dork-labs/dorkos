import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { agents, eq, sessionBirthAllocations, sessionMetadata } from '@dorkos/db';
import { build, EXT, h, heldTurn, runOfMessage } from './harness.js';
import {
  localBirthGuard,
  pendingAgentRunBirth,
} from '../../../../../startup/computers/agent-run-starts.js';
import { AgentSendStore } from '../../agent-send-store.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { runtimeRegistry } from '../../../../core/runtime-registry.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../../runs/index.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
} from '../../../../conversations/chat-origin/session-started-by-store.js';
import { createComputerTurnPort } from '../../../../session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../../../session/turn-port/index.js';
import { setStartWorkService, StartWorkService } from '../../../start-work.js';
import { describeSessionFor, liveSessionCwd, reserveKeptChat } from '../../agent-send-defaults.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../../rooms/reseat/required-launch-store.js';

it('binds the opening message after restart and preserves the chosen model on the next send', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-send-')));
  const agentId = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
  const now = new Date().toISOString();
  const agent = { id: agentId, name: 'Fern', projectPath: home, runtime: h.runtime.type };
  const starter = new SessionStartedByStore(h.db);
  const getProjectPath = (id: string) => h.agents.get(id);
  async function boot(epoch: string) {
    h.service.stop();
    uninstallRunRecord();
    h.store = new AgentSendStore(h.db, undefined, localBirthGuard());
    const computer = createComputerTurnPort({
      meshCore: () => ({ getProjectPath, listWithPaths: () => [agent] }),
      roomSessionPlace: () => undefined,
      agentRunBirth: (request, path) => pendingAgentRunBirth(h.db, request, path),
    });
    installRunRecord(h.db, { epoch, agentHome: () => getProjectPath, computer: () => computer });
    setStartWorkService(
      new StartWorkService({
        store: starter,
        projects: {
          rootWithin: async () => null,
          list: async () => [],
          listForExtension: async () => [],
        },
        extensionName: () => 'Sample app',
      })
    );
    h.service = build({
      describeSession: describeSessionFor(undefined),
      sessionCwd: liveSessionCwd,
      reserveChat: reserveKeptChat,
    });
    await h.service.start();
  }
  try {
    registerTestHomes([home]);
    h.agents.set(agentId, home);
    setRunAgentResolver((folder) => (folder === home ? agentId : undefined));
    h.db
      .insert(agents)
      .values({ ...agent, registeredAt: now, updatedAt: now })
      .run();
    setSessionStartedByStore(starter);
    runtimeRegistry.setDb(h.db);
    runtimeRegistry.register(h.runtime);
    runtimeRegistry.setDefault(h.runtime.type);
    const answer = heldTurn(Promise.resolve());
    h.runtime.withScenarios([answer, answer]);
    await boot('01BOOTEPOCHAGENTSEND000001');
    const send = (idempotencyKey: string) =>
      h.service.send(EXT, { to: agentId, text: 'Hello Fern', idempotencyKey });
    const first = await send('opening');
    const id = first.sessionId;
    if (!id) throw new Error('Expected a new agent chat');
    h.projectors.push(id);
    const allocation = () =>
      h.db
        .select()
        .from(sessionBirthAllocations)
        .where(eq(sessionBirthAllocations.sessionId, id))
        .get();
    const saved = () =>
      h.db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();
    expect(starter.get(id)?.originExtensionId).toBe(EXT);
    expect(allocation()?.internalSource).toEqual({
      kind: 'server-mint',
      owner: 'agent-send',
      mintedSessionId: id,
    });
    expect(saved()).toBeUndefined();

    await boot('01BOOTEPOCHAGENTSEND000002');
    expect(await send('opening')).toMatchObject({ messageId: first.messageId, sessionId: id });
    await getRunRecord()!.worker.runOnce();
    await vi.waitFor(() => expect(runOfMessage(first.messageId)?.ending).toBe('completed'));
    expect(h.runtime.sendMessage).toHaveBeenCalledTimes(1);
    expect(runOfMessage(first.messageId)?.agentId).toBe(agentId);
    expect(saved()).toMatchObject({
      agentPath: home,
      runtime: h.runtime.type,
      launchOrigin: 'extension-message',
      modelLaunchState: 'pending-v1',
    });
    expect(allocation()).toBeUndefined();

    const chosen = { model: 'sample-model', modelLaunchState: 'established-v1' } as const;
    h.db.update(sessionMetadata).set(chosen).where(eq(sessionMetadata.sessionId, id)).run();
    const second = await send('follow-up');
    expect(second.sessionId).toBe(id);
    expect(allocation()).toBeUndefined();
    await getRunRecord()!.worker.runOnce();
    await vi.waitFor(() => expect(runOfMessage(second.messageId)?.ending).toBe('completed'));
    expect(h.runtime.sendMessage).toHaveBeenCalledTimes(2);
    expect(saved()).toMatchObject(chosen);
  } finally {
    setStartWorkService(undefined);
    setSessionStartedByStore(undefined);
    setRunAgentResolver(undefined);
    clearTestHomes();
    rmSync(home, { recursive: true, force: true });
  }
});

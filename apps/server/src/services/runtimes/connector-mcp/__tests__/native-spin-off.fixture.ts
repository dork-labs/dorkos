import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { initBoundary } from '../../../../lib/boundary.js';
import { createCoreToolReach } from '../../../../startup/agent-tool-reach/core-tool-reach.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
} from '../../../conversations/chat-origin/__tests__/starter-rows.fixture.js';
import { setSpinOffTurnPort } from '../../../conversations/chat-messages/startup/spin-off-startup.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { createChatRiseFacts, setChatRiseFacts } from '../../../core/turn-power/chat-rise-facts.js';
import { StartWorkService, setStartWorkService } from '../../../extensions/start-work.js';
import { ProjectRegistry } from '../../../projects/project-registry.js';
import { installReads, realComputerReads } from '../../../runs/__tests__/computer-reads.fixture.js';
import { getRunRecord, handOverTurn, turnPort } from '../../../runs/index.js';
import { dispatchSessionMessage } from '../../../session/launch/launch-session.js';
import { resetMessageDispatcher } from '../../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';
import { disposeProjector } from '../../../session/session-state-projector.js';
import { createComputerTurnPort } from '../../../session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../../session/turn-port/index.js';
import { WITNESS_AGENT_ID } from './agent-directory-witness.fixture.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../claude-code/runtime-constants.js';
import {
  CODEX_APP_SERVER_CAPABILITIES,
  CODEX_CAPABILITIES,
} from '../../codex/runtime-constants.js';
import { DOE_CAPABILITIES } from '../../doe/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../opencode/runtime-constants.js';
import type { OperatorCall } from './operator-tools-answers.fixture.js';
import { toolAnswer } from './relay-tool-answers.fixture.js';

const capabilities = {
  'claude-code': CLAUDE_CODE_CAPABILITIES,
  codex: { ...CODEX_CAPABILITIES, ...CODEX_APP_SERVER_CAPABILITIES },
  opencode: OPENCODE_CAPABILITIES,
  doe: DOE_CAPABILITIES,
};

/** Exercise the ordinary spin-off path through the dispatcher. Only the child runtime is scripted. */
export async function spinOffWitness(
  db: Db,
  mesh: MeshCore,
  home: string,
  parent: string,
  runtime: keyof typeof capabilities
) {
  await initBoundary(home);
  const dispatched: string[] = [];
  const child = new FakeAgentRuntime(runtime).withScenarios([
    async function* () {
      yield { type: 'text_delta', data: { text: 'The blue pieces are sorted.' } };
      yield { type: 'done', data: { sessionId: dispatched[0]! } };
    },
  ]);
  child.getCapabilities.mockReturnValue(capabilities[runtime]);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(child);
  await runtimeRegistry.persistSessionRuntime(parent, runtime, { kind: 'interactive' }, home);
  installReads(realComputerReads());
  setRunAgentResolver((folder) => mesh.getByPath(folder)?.id);
  const starts = new SessionStartedByStore(db);
  setSessionStartedByStore(starts);
  setStartWorkService(
    new StartWorkService({
      store: starts,
      projects: new ProjectRegistry(),
      extensionName: (id) => id,
      runningSessionIds: () => [],
    })
  );
  setChatRiseFacts(createChatRiseFacts(db));
  setMessageQueueStore(new MessageQueueStore(db));
  setSpinOffTurnPort({ handOver: handOverTurn, port: turnPort });
  const computer = createComputerTurnPort({
    meshCore: () => mesh,
    roomSessionPlace: () => undefined,
    dispatch: (opts) => {
      dispatched.push(opts.sessionId);
      return dispatchSessionMessage(opts);
    },
  });

  return {
    tools: { coreReach: createCoreToolReach(), runtimeRegistry },
    run: {
      computer: () => computer,
      agentHome: () => (id: string) => mesh.getProjectPath(id),
    },
    async check(call: OperatorCall) {
      const start = async (permissionMode: string) =>
        toolAnswer(
          await call('session_start', {
            prompt: 'Sort the blue pieces.',
            cwd: home,
            runtime,
            permissionMode,
          })
        );
      const refused = await start('bypassPermissions');
      expect(refused.isError).toBe(true);
      expect(refused.payload).toMatchObject({
        code: 'ABOVE_YOUR_LEVEL',
        error: expect.any(String),
      });
      expect(starts.startsBy([parent])).toEqual([]);
      expect(dispatched).toEqual([]);

      const accepted = await start('default');
      expect(accepted.isError, JSON.stringify(accepted.payload)).not.toBe(true);
      const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(accepted.payload);
      expect(sessionId).not.toBe(parent);
      expect(accepted.payload).toMatchObject({
        runtime,
        status: 'started',
        permission: { mode: 'default', callerMode: 'default', sameAsCaller: true },
      });
      expect(starts.startsBy([parent])).toMatchObject([
        {
          sessionId,
          startedBySessionId: parent,
          permissionMode: 'default',
          starterPermissionMode: 'default',
          permissionSameAsStarter: true,
        },
      ]);
      expect(dispatched).toEqual([sessionId]);
      await vi.waitFor(
        () => {
          expect(getRunRecord()?.port.list(sessionId)).toMatchObject([
            { ending: 'completed', agentId: WITNESS_AGENT_ID },
          ]);
        },
        { timeout: 3000 }
      );
      expect(child.sendMessage).toHaveBeenCalledTimes(1);
      const [sentId, prompt, opts] = child.sendMessage.mock.calls[0]!;
      expect(sentId).toBe(sessionId);
      expect(prompt).toBe('Sort the blue pieces.');
      expect(await runtimeRegistry.getSessionAgentPath(sessionId)).toBe(home);
      expect(await runtimeRegistry.resolveSessionRuntime(sessionId)).toMatchObject({
        type: runtime,
        bound: true,
      });
      const stored = runtimeRegistry.storedPermissionModeOf(sessionId);
      expect(stored).toBe('default');
      // Runtimes differ in which field they read first. Check each supplied mode.
      expect(opts?.permissionMode ?? stored).toBe('default');
      expect(opts?.levelPermissionMode ?? stored).toBe('default');
    },
    dispose() {
      installReads(undefined);
      setRunAgentResolver(undefined);
      setSpinOffTurnPort(undefined);
      resetMessageDispatcher();
      setMessageQueueStore(undefined);
      setStartWorkService(undefined);
      setSessionStartedByStore(undefined);
      setChatRiseFacts(null);
      for (const id of dispatched) disposeProjector(id);
    },
  };
}

import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import { CapabilityApprovalRequiredEventSchema } from '@dorkos/shared/schemas';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loopbackHold } from '../../../../startup/agent-tool-reach/loopback-hold.js';
import { registryToolSource } from '../../../../startup/agent-tool-reach/registry-tool-source.js';
import {
  createTaskToolReach,
  scheduleHistoryTurns,
} from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import { describeApprovalCapability } from '../../../../startup/describe-approval-capability.js';
import { liveTurnFixture } from '../../../connectors/principal/__tests__/runtime-tool-turn.fixture.js';
import { clearTestHomes } from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import { composeRegistry, type CapabilityDeps } from '../../../core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import { permissionsDomain } from '../../../core/permissions/permission-capabilities.js';
import { noteRoomTurnWords, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { OPENCODE_CAPABILITIES } from '../../../runtimes/opencode/runtime-constants.js';
import { TaskStore } from '../../task-store.js';
import { tasksAgentToolsDomain } from '../task-agent-capabilities.js';

const history = 'tasks_get_run_history';
const summary = 'Weekly fixture report';
let turn: Awaited<ReturnType<typeof liveTurnFixture>>;
let approvals: ApprovalService;
let store: TaskStore;
let source: ReturnType<typeof registryToolSource>;

beforeEach(async () => {
  // A history read marks the chat. Each case needs its own real turn record.
  turn = await liveTurnFixture(crypto.randomUUID());
  store = new TaskStore(turn.db);
  const deps: CapabilityDeps = {
    logger: noopLogger,
    operatorDeps: {
      taskStore: store,
      tasksReach: createTaskToolReach(),
      defaultCwd: turn.home,
      dorkHome: turn.home,
      transcriptReader: { listSessions: async () => [] },
      meshCore: {
        listWithPaths: () => [{ id: 'agent-a', projectPath: turn.home }],
      } as unknown as AgentToolDeps['meshCore'],
    },
    ...scheduleHistoryTurns(turn.service, {
      has: (type) => type === 'opencode',
      getDefaultType: () => 'opencode',
      getAllCapabilities: () => ({ opencode: OPENCODE_CAPABILITIES }),
    }),
  };
  const registry = composeRegistry([tasksAgentToolsDomain, permissionsDomain], deps);
  deps.registry = registry;
  approvals = new ApprovalService(turn.db, {
    describeCapability: (id) => describeApprovalCapability(registry, id),
  });
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  source = registryToolSource(
    registry,
    loopbackHold(turn.service, approvals, (p) => turn.service.isPrincipalCurrent(p))
  );
});

afterEach(() => {
  turn.abort.abort();
  resetPermissionGate();
  resetCapabilityTierGate();
  noteRoomTurnWords(turn.input.canonicalSessionId, false);
  clearTestHomes();
  turn.db.$client.close();
});

/** Record the mode as the schedule's cross-agent rule reads it, alongside the live owner. */
async function runAt(mode: string) {
  turn.facts = { ...turn.facts!, chosenMode: mode, effectiveMode: mode };
  const runtime = recordTurnLevels(
    {
      type: 'opencode',
      getCapabilities: () => OPENCODE_CAPABILITIES,
      async *sendMessage() {
        yield { type: 'done', data: {} };
      },
    } as unknown as AgentRuntime,
    () => mode
  );
  for await (const _ of runtime.sendMessage(
    turn.input.canonicalSessionId,
    'Show schedule history'
  )) {
    // Finish recording this synthetic turn.
  }
}

function schedule(agentId: string | null) {
  const task = store.createTask({
    name: 'Fixture summary',
    description: 'Weekly update',
    prompt: 'Prepare the weekly update.',
    cron: '0 2 * * *',
    agentId,
    filePath: '/test/live-tool-agent/SKILL.md',
  });
  const run = store.createRun(task.id, 'scheduled');
  store.updateRun(run.id, { status: 'completed', outputSummary: summary });
  return task.id;
}

async function read(id: string, viaRequest = false) {
  const args = { schedule_id: id };
  const response = await source.invoke(
    viaRequest ? 'request_permission' : history,
    viaRequest ? { action: history, arguments: args, reason: 'Check the last run.' } : args,
    {
      principal: turn.principal,
      identity: {
        agentPath: turn.home,
        displayName: 'Fixture agent',
        createdAt: '2026-11-17T12:00:00Z',
      },
      transport: 'loopback',
      hiddenToolNames: new Set(),
      runtimeHiddenToolNames: new Set(),
    },
    turn.abort.signal
  );
  const payload: unknown = JSON.parse(
    z.object({ text: z.string() }).parse(response.content[0]).text
  );
  return payload;
}

it.each([
  ['agent-a', false],
  [null, true],
] as const)('reads %s status below Full, forwarding=%s', async (agentId, forwarded) => {
  await runAt('default');
  const answer = await read(schedule(agentId), forwarded);
  expect(answer).toMatchObject({ runs: [{ status: 'completed' }], count: 1 });
  expect(answer).not.toHaveProperty('runs.0.outputSummary');
  expect(turn.facts!.session.eventQueue).toEqual([]);
});

it('requires live Full to read another schedule, even after a Full turn was recorded', async () => {
  await runAt('bypassPermissions');
  const id = schedule('agent-b');
  turn.facts = { ...turn.facts!, effectiveMode: 'default' };
  expect(await read(id, true)).toMatchObject({ code: 'not_your_schedule' });
  turn.facts = { ...turn.facts!, effectiveMode: 'bypassPermissions' };
  expect(await read(id)).toMatchObject({ runs: [{ outputSummary: summary }] });
  turn.setCurrent(false);
  expect(await read(id)).toMatchObject({ reason: 'permission_blocked' });
});

it.each([false, true])('holds a marked read for one approval, forwarding=%s', async (forwarded) => {
  await runAt('default');
  noteRoomTurnWords(turn.input.canonicalSessionId, true);
  const id = schedule('agent-a');
  const actual = vi.spyOn(store, 'listRuns');
  const confirm = async () => {
    const event = await vi.waitFor(() => {
      const row = turn.facts!.session.eventQueue.find(
        (item) => item.type === 'capability_approval_required'
      );
      expect(row).toBeDefined();
      return row!;
    });
    const { approval } = CapabilityApprovalRequiredEventSchema.parse(event.data);
    expect(approval).toMatchObject({ capabilityId: history, area: 'tasks', hasAgentPath: true });
    expect(actual).not.toHaveBeenCalled();
    approvals.grant(approval.approvalId);
  };
  const [answer] = await Promise.all([read(id, forwarded), confirm()]);
  expect(answer).toMatchObject({ runs: [{ status: 'completed' }] });
  expect(answer).not.toHaveProperty('runs.0.outputSummary');
  expect(actual).toHaveBeenCalledTimes(1);
  turn.facts = { ...turn.facts!, unattended: true };
  expect(await read(id, forwarded)).toMatchObject({ reason: 'permission_blocked' });
  expect(actual).toHaveBeenCalledTimes(1);
  expect(approvals.listPending()).toEqual([]);
});

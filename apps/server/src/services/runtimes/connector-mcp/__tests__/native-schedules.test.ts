import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CapabilityApprovalRequiredEventSchema } from '@dorkos/shared/schemas';
import { expect, it, vi } from 'vitest';
import { nativeToolsWitness, WITNESS_AGENT_ID } from './native-tools-witness.fixture.js';
import { toolAnswer } from './relay-tool-answers.fixture.js';
import { useRealComputerReads } from '../../../runs/__tests__/computer-reads.fixture.js';

useRealComputerReads();

it('manages one local schedule through the live chat and holds deletion for the person', async () => {
  const fixture = await nativeToolsWitness('opencode');
  const client = new Client({ name: 'schedule-witness', version: '1' });
  const { agentToolsUrl, headers } = fixture.injection;
  const { taskStore } = fixture;
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(agentToolsUrl!), { requestInit: { headers } })
    );
    async function call(name: string, args: Record<string, unknown>) {
      const answer = toolAnswer(await client.callTool({ name, arguments: args }));
      expect(answer.isError, JSON.stringify(answer.payload)).not.toBe(true);
      return answer.payload;
    }
    const created = await call('tasks_create', {
      target: WITNESS_AGENT_ID,
      name: 'weekly-update',
      cron: '0 9 * * 1',
      prompt: 'Write a weekly update.',
      reason: 'Prepare the weekly update.',
    });
    const [task] = taskStore.getTasks();
    const id = task!.id;
    expect(created).toMatchObject({ schedule: { id, agentId: WITNESS_AGENT_ID } });
    await call('tasks_update', { id, enabled: false });
    expect(await call('tasks_list', {})).toMatchObject({
      count: 1,
      schedules: [{ id, enabled: false }],
    });
    const run = taskStore.createRun(id, 'scheduled');
    taskStore.updateRun(run.id, { status: 'completed', outputSummary: 'Weekly fixture report' });
    const history = await call('tasks_get_run_history', { schedule_id: id });
    expect(history).toMatchObject({ count: 1, runs: [{ status: 'completed' }] });
    expect(history).not.toHaveProperty('runs.0.outputSummary');
    async function approveDeletion() {
      const event = await vi.waitFor(() => {
        const card = fixture.session.eventQueue.find(
          (e) => e.type === 'capability_approval_required'
        );
        expect(card).toBeDefined();
        return card!;
      });
      const { approval } = CapabilityApprovalRequiredEventSchema.parse(event.data);
      expect(approval).toMatchObject({
        capabilityId: 'tasks_delete',
        area: 'tasks',
        tier: 'destructive',
      });
      expect(taskStore.getTask(id)).toBeDefined();
      fixture.approvals.grant(approval.approvalId);
    }
    const [removed] = await Promise.all([call('tasks_delete', { id }), approveDeletion()]);
    expect(removed).toMatchObject({ id, success: true });
    expect(taskStore.getTasks()).toEqual([]);
    fixture.endRun();
    expect((await client.callTool({ name: 'tasks_list', arguments: {} })).isError).toBe(true);
  } finally {
    try {
      await client.close();
    } finally {
      await fixture.dispose();
    }
  }
});

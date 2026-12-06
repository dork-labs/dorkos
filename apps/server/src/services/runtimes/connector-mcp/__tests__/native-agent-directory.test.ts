import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CapabilityApprovalRequiredEventSchema } from '@dorkos/shared/schemas';
import { expect, it, vi } from 'vitest';
import { noteChosenTurn, resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import { PEER_AGENT_ID } from './agent-directory-witness.fixture.js';
import { nativeToolsWitness } from './native-tools-witness.fixture.js';
import { toolAnswer } from './relay-tool-answers.fixture.js';

it.each([false, true])(
  'keeps the teammate when removal needs approval, unattended=%s',
  async (unattended) => {
    const fixture = await nativeToolsWitness('opencode', 'running', { unattended });
    const client = new Client({ name: 'directory-witness', version: '1' });
    const { agentToolsUrl, headers } = fixture.injection;
    try {
      // As recordTurnLevels does before the live runtime opens its tools.
      noteChosenTurn(fixture.chatId, { asks: 'when-risky', reach: 'edit' }, unattended);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(agentToolsUrl!), { requestInit: { headers } })
      );
      const args = { agentId: PEER_AGENT_ID };
      const cards = () =>
        fixture.session.eventQueue.filter((e) => e.type === 'capability_approval_required');
      async function decline() {
        await vi.waitFor(() => expect(cards()).toHaveLength(1));
        const { approval } = CapabilityApprovalRequiredEventSchema.parse(cards()[0]!.data);
        expect(approval).toMatchObject({
          capabilityId: 'mesh_unregister',
          area: 'agents',
          tier: 'destructive',
        });
        expect(JSON.stringify(approval)).toContain(PEER_AGENT_ID);
        fixture.approvals.deny(approval.approvalId);
      }
      const [result] = await Promise.all([
        client.callTool({ name: 'mesh_unregister', arguments: args }),
        unattended ? undefined : decline(),
      ]);
      expect(toolAnswer(result).payload).toMatchObject({
        status: 'denied',
        reason: unattended ? 'enforcement_unavailable' : 'operator_denied',
      });
      if (unattended) expect(cards()).toEqual([]);
      expect(fixture.approvals.listPending()).toEqual([]);
      const peer = toolAnswer(await client.callTool({ name: 'mesh_inspect', arguments: args }));
      expect(peer.payload).toMatchObject({ agent: { id: PEER_AGENT_ID, name: 'ranger' } });
      expect(peer.payload).not.toHaveProperty('agent.persona');
      expect(JSON.stringify(peer.payload)).not.toContain('peer-folder');
    } finally {
      try {
        await client.close();
      } finally {
        resetChosenTurns();
        await fixture.dispose();
      }
    }
  }
);

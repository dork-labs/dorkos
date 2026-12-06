import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CapabilityApprovalRequiredEventSchema } from '@dorkos/shared/schemas';
import { TOOLS_PORT_REFUSALS } from '@dorkos/shared/tools-port';
import { expect, it, vi } from 'vitest';
import {
  initSessionVisibility,
  resetSessionVisibility,
  sessionVisibilities,
} from '../../../record/audit/session-visibility.js';
import { BINDING_TOOL_NAMES } from '../../../core/tool-names/tool-names.js';
import { noteChosenTurn, resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import { noteRoomTurnWords, setOutsideWordsDb } from '../../../core/turn-power/outside-words.js';
import { nativeToolsWitness, WITNESS_AGENT_ID } from './native-tools-witness.fixture.js';
import { WITNESS_RELAY_MESSAGE, WITNESS_ROUTE_CHATS } from './relay-messaging-witness.fixture.js';
import { toolAnswer } from './relay-tool-answers.fixture.js';

const [list, create, remove, listChats] = BINDING_TOOL_NAMES;
const route = {
  adapterId: WITNESS_RELAY_MESSAGE.adapterId,
  agentId: WITNESS_AGENT_ID,
  chatId: 'fixture-new-route',
};

async function liveRoutes(options: { unattended?: boolean } = {}) {
  const fixture = await nativeToolsWitness('opencode', 'running', options);
  const client = new Client({ name: 'chat-route-witness', version: '1' });
  const { agentToolsUrl, headers } = fixture.injection;
  const close = async () => {
    try {
      await client.close();
    } finally {
      resetSessionVisibility();
      resetChosenTurns();
      setOutsideWordsDb(undefined);
      await fixture.dispose();
    }
  };
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(agentToolsUrl!), { requestInit: { headers } })
    );
  } catch (error) {
    await close();
    throw error;
  }
  return {
    fixture,
    close,
    call: (name: (typeof BINDING_TOOL_NAMES)[number], args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args }),
  };
}

it('lists the routes and only the chat IDs the route reader may see', async () => {
  const { call, close, fixture } = await liveRoutes();
  try {
    initSessionVisibility((ids) =>
      sessionVisibilities(ids, {
        launchOriginsOf: () =>
          new Map([
            [WITNESS_ROUTE_CHATS.private, 'interactive'],
            [WITNESS_ROUTE_CHATS.shared, 'schedule'],
            [WITNESS_ROUTE_CHATS.room, 'room'],
          ]),
        resolveRoomVisibility: () =>
          new Map([[WITNESS_ROUTE_CHATS.room, { members: [WITNESS_AGENT_ID] }]]),
      })
    );
    const [first, other] = fixture.bindingStore.getAll();
    expect(toolAnswer(await call(list)).payload).toMatchObject({
      count: 2,
      bindings: [{ id: first!.id }, { id: other!.id }],
    });
    const response = await call(listChats);
    expect(toolAnswer(response)).toMatchObject({
      payload: {
        count: 3,
        sessions: [
          { bindingId: first!.id, subject: WITNESS_RELAY_MESSAGE.subject },
          { bindingId: other!.id, sessionId: WITNESS_ROUTE_CHATS.shared },
          { bindingId: other!.id, chatId: 'room-recipient' },
        ],
      },
    });
    expect(JSON.stringify(response)).not.toContain(WITNESS_ROUTE_CHATS.private);
    expect(JSON.stringify(response)).not.toContain(WITNESS_ROUTE_CHATS.room);
  } finally {
    await close();
  }
});

it('refuses widening and holds marked route creation until the person answers', async () => {
  const { call, close, fixture } = await liveRoutes();
  try {
    const before = fixture.bindingStore.getAll();
    expect(toolAnswer(await call(create, { ...route, canInitiate: true }))).toMatchObject({
      isError: true,
      payload: { code: 'RELAY_CHAT_ROUTE_WIDENS' },
    });
    expect(fixture.bindingStore.getAll()).toEqual(before);
    noteRoomTurnWords(fixture.chatId, true);
    async function approveRoute() {
      const event = await vi.waitFor(() => {
        const card = fixture.session.eventQueue.find(
          (e) => e.type === 'capability_approval_required'
        );
        expect(card).toBeDefined();
        return card!;
      });
      const { approval } = CapabilityApprovalRequiredEventSchema.parse(event.data);
      expect(approval).toMatchObject({ capabilityId: create, area: 'connections', tier: 'act' });
      expect(fixture.bindingStore.getAll()).toEqual(before);
      fixture.approvals.grant(approval.approvalId);
    }
    const [result] = await Promise.all([call(create, route), approveRoute()]);
    expect(toolAnswer(result)).toMatchObject({ payload: { binding: route } });
    const records = fixture.bindingStore.getAll();
    expect(records).toHaveLength(before.length + 1);
    const created = records.find(({ chatId }) => chatId === route.chatId)!;
    expect(created).toMatchObject(route);
    expect(toolAnswer(await call(remove, { id: created.id })).payload).toEqual({ ok: true });
    expect(fixture.bindingStore.getAll()).toEqual(before);
    fixture.endRun();
    expect(await call(listChats)).toMatchObject({
      isError: true,
      content: [{ text: TOOLS_PORT_REFUSALS.not_your_run }],
    });
  } finally {
    await close();
  }
});

it('refuses a marked route change below Full when nobody can answer', async () => {
  const { call, close, fixture } = await liveRoutes({ unattended: true });
  try {
    const before = fixture.bindingStore.getAll();
    noteRoomTurnWords(fixture.chatId, true);
    noteChosenTurn(fixture.chatId, { asks: 'when-risky', reach: 'edit' }, true);
    expect(toolAnswer(await call(create, route)).payload).toMatchObject({
      status: 'denied',
      reason: 'enforcement_unavailable',
      approvable: false,
    });
    expect(
      fixture.session.eventQueue.some((event) => event.type === 'capability_approval_required')
    ).toBe(false);
    expect(fixture.approvals.listPending()).toEqual([]);
    expect(fixture.bindingStore.getAll()).toEqual(before);
  } finally {
    await close();
  }
});

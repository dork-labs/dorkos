import { CapabilityApprovalRequiredEventSchema } from '@dorkos/shared/schemas';
import { RELAY_SETTINGS_TOOL_NAMES } from '../../../core/tool-names/tool-names.js';
import { TOOLS_PORT_REFUSALS } from '@dorkos/shared/tools-port';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import type { NativeToolsWitness } from './native-tools-witness.fixture.js';
import { WITNESS_RELAY_MESSAGE } from './relay-messaging-witness.fixture.js';

/** Decode one JSON response from an actual MCP tool. */
export function toolAnswer(result: unknown) {
  const response = z
    .object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })) })
    .parse(result);
  const payload: unknown = JSON.parse(response.content[0]!.text);
  return { isError: response.isError, payload };
}

/** Check the published endpoint view through any of the three native transports. */
export function expectEndpoints(result: unknown) {
  const answer = toolAnswer(result);
  expect(answer.isError).not.toBe(true);
  expect(answer.payload).toMatchObject({
    count: 1,
    endpoints: [{ subject: WITNESS_RELAY_MESSAGE.endpoint, type: 'persistent' }],
  });
  expect(answer.payload).not.toHaveProperty('endpoints.0.owner');
}

/** Expected delivery to the fixture's one linked chat. */
export const expectedNoteDelivery = {
  subject: WITNESS_RELAY_MESSAGE.subject,
  payload: WITNESS_RELAY_MESSAGE.text,
  from: WITNESS_RELAY_MESSAGE.from,
};

/** Verify the one notification through its actual handler and local publisher. */
export function expectNote(result: unknown, fixture: NativeToolsWitness) {
  const answer = toolAnswer(result);
  expect(answer.isError).not.toBe(true);
  expect(answer.payload).toMatchObject({
    sent: true,
    subject: WITNESS_RELAY_MESSAGE.subject,
    deliveredTo: 1,
  });
  expect(fixture.deliveries).toEqual([expectedNoteDelivery]);
}

/** Call an existing settings tool through the runtime's active transport. */
export type SettingsCall = (
  name: (typeof RELAY_SETTINGS_TOOL_NAMES)[number],
  args: Record<string, string>
) => Promise<unknown>;

/** Confirm the one request through the same service the person's answer reaches. */
async function confirmConnection(fixture: NativeToolsWitness) {
  await vi.waitFor(() =>
    expect(
      fixture.session.eventQueue.filter((e) => e.type === 'capability_approval_required')
    ).toHaveLength(1)
  );
  const event = fixture.session.eventQueue.find((e) => e.type === 'capability_approval_required')!;
  const { approval } = CapabilityApprovalRequiredEventSchema.parse(event.data);
  expect(approval).toMatchObject({
    capabilityId: RELAY_SETTINGS_TOOL_NAMES[1],
    tier: 'act',
    area: 'connections',
    hasAgentPath: true,
  });
  expect(JSON.stringify(approval)).toContain(WITNESS_RELAY_MESSAGE.connectionName);
  expect(fixture.connectionChanges).toEqual(['disable']);
  fixture.approvals.grant(approval.approvalId);
}

/** Exercise one connection's state and its bound approval through the runtime's actual tool caller. */
export async function expectConnectionSettings(fixture: NativeToolsWitness, send: SettingsCall) {
  const [list, enable, disable, reload] = RELAY_SETTINGS_TOOL_NAMES;
  const id = WITNESS_RELAY_MESSAGE.adapterId;
  const expectEnabled = async (enabled: boolean) => {
    const answer = toolAnswer(await send(list, {}));
    expect(answer.isError).not.toBe(true);
    expect(answer.payload).toMatchObject({ count: 1, adapters: [{ config: { id, enabled } }] });
  };
  await expectEnabled(true);
  const off = toolAnswer(await send(disable, { id }));
  expect(off.isError).not.toBe(true);
  expect(off.payload).toEqual({ ok: true, id, action: 'disabled' });
  await expectEnabled(false);
  const [result] = await Promise.all([send(enable, { id }), confirmConnection(fixture)]);
  const on = toolAnswer(result);
  expect(on.isError).not.toBe(true);
  expect(on.payload).toEqual({ ok: true, id, action: 'enabled' });
  await expectEnabled(true);
  const refreshed = toolAnswer(await send(reload, {}));
  expect(refreshed.isError).not.toBe(true);
  expect(refreshed.payload).toEqual({ ok: true, adapterCount: 1 });
  expect(fixture.connectionChanges).toEqual(['disable', 'enable', 'reload']);
}

/** A trace read marks this turn, so a disabled connection cannot be re-enabled from it. */
export async function expectMarkedSettings(
  fixture: NativeToolsWitness,
  call: SettingsCall,
  readTrace: () => Promise<void>
) {
  const [, enable, disable] = RELAY_SETTINGS_TOOL_NAMES;
  const id = WITNESS_RELAY_MESSAGE.adapterId;
  expect(toolAnswer(await call(disable, { id })).payload).toEqual({
    ok: true,
    id,
    action: 'disabled',
  });
  await readTrace();
  const cards = () =>
    fixture.session.eventQueue.filter((e) => e.type === 'capability_approval_required').length;
  const previousCards = cards();
  const denied = toolAnswer(await call(enable, { id }));
  expect(denied).toMatchObject({ isError: true, payload: { code: 'ENABLE_NEEDS_YES' } });
  expect(cards()).toBe(previousCards);
  expect(fixture.approvals.listPending()).toEqual([]);
  expect(fixture.connectionChanges).toEqual(['disable', 'enable', 'reload', 'disable']);
}

/** The same connection call on the ended run returns the port's lifecycle refusal. */
export async function expectEndedSettings(fixture: NativeToolsWitness, call: SettingsCall) {
  const before = [...fixture.connectionChanges];
  const [, , disable] = RELAY_SETTINGS_TOOL_NAMES;
  const result = await call(disable, { id: WITNESS_RELAY_MESSAGE.adapterId });
  expect(result).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: TOOLS_PORT_REFUSALS.not_your_run }],
  });
  expect(fixture.connectionChanges).toEqual(before);
}

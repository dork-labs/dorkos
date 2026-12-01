/**
 * Delivery requires the chat's binding to point at the room (chats-as-channels
 * §3.5, §6.4): the live path, the catch-up scan and the presence forwarder send
 * nothing to a chat whose binding is off or bridged to another room, and the
 * server wires every bridged sender through that one resolver.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRoomHarness, scriptedRunner } from '../../../rooms/__tests__/room-test-harness.js';
import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';
import { BridgeCatchUp, ChatBridgePresence, subjectWhileBound } from '../index.js';
import {
  BINDING_ID,
  agentLookup,
  bindingRow,
  subjectFor,
  useDeliveryFixture,
} from './deliver.fixtures.js';

describe('delivery requires the chat binding to point at the room', () => {
  const t = useDeliveryFixture();
  const { bridgeRequest, makeDelivery, seedInbound, agentPost } = t;

  beforeEach(() => {
    t.harness = createRoomHarness({ agents: agentLookup, runner: scriptedRunner(() => null) });
  });

  /** A bridged DM on chat 555 with one inbound message, its delivery and its scan. */
  function bridgedDm() {
    const room = t.harness.service.createBridgedRoom(bridgeRequest('555'));
    const delivery = makeDelivery(bindingRow(room.id, '555'));
    const catchUp = new BridgeCatchUp({
      bridges: t.harness.bridges,
      entries: t.harness.store,
      delivery,
    });
    const inbound = seedInbound(room.id, '555', 'q', 'pm-1');
    return { room, delivery, catchUp, inbound };
  }

  const setBinding = (bridge: 'off' | 'room', roomId: string | null) =>
    t.bindingRows.set(BINDING_ID, { ...t.bindingRows.get(BINDING_ID)!, bridge, roomId });

  it('binding turned off with the room not yet archived: the catch-up scan sends nothing', async () => {
    const { room, catchUp, inbound } = bridgedDm();
    setBinding('off', null);
    const answer = agentPost(room.id, 'written before the binding went off', inbound.id);
    expect(t.harness.bridges.findBridgeByRoom(room.id)?.archivedAt).toBeNull();
    t.publish.mockClear();

    await catchUp.scanRoom(room.id);

    expect(t.publish).not.toHaveBeenCalled();
    expect(t.harness.bridges.findRefByEntry(answer.id)).toBeNull();
  });

  it('binding turned off: the live path sends nothing', async () => {
    const { room, delivery, inbound } = bridgedDm();
    setBinding('off', null);
    t.publish.mockClear();
    const answer = agentPost(room.id, 'a live answer', inbound.id);

    expect(await delivery.deliverEntry(answer)).toBe('no_bridge');
    expect(t.publish).not.toHaveBeenCalled();
  });

  it('binding moved to another room: the old room sends nothing to the chat', async () => {
    const { room, delivery, catchUp, inbound } = bridgedDm();
    setBinding('room', 'room-elsewhere');
    t.publish.mockClear();
    const answer = agentPost(room.id, 'from the old room', inbound.id);

    expect(await delivery.deliverEntry(answer)).toBe('no_bridge');
    await catchUp.scanRoom(room.id);
    expect(t.publish).not.toHaveBeenCalled();
  });

  it('a bound binding still delivers', async () => {
    const { room, delivery, inbound } = bridgedDm();
    t.publish.mockClear();
    const answer = agentPost(room.id, 'a bound answer', inbound.id);

    expect(await delivery.deliverEntry(answer)).toBe('delivered');
    expect(t.publish).toHaveBeenCalledTimes(1);
  });

  it('binding turned off: presence sends no typing signal, and does once it is bound', () => {
    const room = t.harness.service.createBridgedRoom(bridgeRequest('555'));
    const rows = new Map([[BINDING_ID, { ...bindingRow(room.id, '555'), bridge: 'off' }]]);
    const signal = vi.fn();
    const presence = new ChatBridgePresence({
      bridges: t.harness.bridges,
      resolveSubject: subjectWhileBound(subjectFor, { getById: (id) => rows.get(id) }),
      publisher: { signal },
    });

    const working = {
      state: 'working',
      entryId: 'entry-1',
      since: '2026-01-01T00:00:00Z',
    } as const;

    presence.forward(room.id, 'author-1', working);
    expect(signal).not.toHaveBeenCalled();
    rows.set(BINDING_ID, bindingRow(room.id, '555'));
    presence.forward(room.id, 'author-2', working);
    expect(signal).toHaveBeenCalledTimes(1);
  });

  it('the server hands every bridged sender the bound resolver, never the bare one', () => {
    const path = fileURLToPath(new URL('../../binding-subsystem.ts', import.meta.url));
    const { code, parseErrors } = lexWithoutComments(readFileSync(path, 'utf8'), path);
    expect(parseErrors).toBe(0);
    const bare = code.split('deps.resolveBridgeSubject').length - 1;
    const wrapped =
      code.split('subjectWhileBound(deps.resolveBridgeSubject, bindingStore)').length - 1;
    // One read in the guard, one inside the wrap; no sender gets the bare resolver.
    expect(wrapped).toBe(1);
    expect(bare).toBe(2);
    expect(code).not.toMatch(/resolveSubject:\s*deps\.resolveBridgeSubject/);
  });

  it('no server file but that one builds a bridged sender, so a new one cannot take the bare resolver', () => {
    const src = fileURLToPath(new URL('../../../../', import.meta.url));
    const senders = /new (ChatBridgeDelivery|ChatBridgePresence|BridgedAskDelivery)\(/;
    const builders = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && !f.includes('__tests__'))
      .filter((f) => {
        const text = readFileSync(join(src, f), 'utf8');
        // Lexing every file is slow; a file whose raw text never names a sender cannot build one.
        if (!senders.test(text)) return false;
        const { code, parseErrors } = lexWithoutComments(text, f);
        expect(parseErrors, `${f} did not parse`).toBe(0);
        return senders.test(code);
      })
      .map((f) => relative(src, join(src, f)));
    expect(builders).toEqual(['services/relay/binding-subsystem.ts']);
  });
});

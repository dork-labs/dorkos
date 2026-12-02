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
import { BridgeCatchUp, ChatBridgePresence, signalSubjectWhileBound } from '../index.js';
import type { LifecycleBinding } from '../lifecycle.js';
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
    const room = t.harness.service.createBridgedRoom(bridgeRequest('555'), t.harness.viewer);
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

  it('binding re-pointed at another chat: the old chat gets nothing', async () => {
    const { room, delivery, inbound } = bridgedDm();
    t.bindingRows.set(BINDING_ID, bindingRow(room.id, '777'));
    t.publish.mockClear();
    const answer = agentPost(room.id, 'for the old chat', inbound.id);

    expect(await delivery.deliverEntry(answer)).toBe('no_bridge');
    expect(t.publish).not.toHaveBeenCalled();
  });

  it('binding turned off while a failed send waits to retry: the retry sends nothing', async () => {
    const { room, delivery, inbound } = bridgedDm();
    t.nextAdapterResult = () => {
      setBinding('off', null);
      return { success: false, error: 'ECONNRESET' };
    };
    t.publish.mockClear();
    const answer = agentPost(room.id, 'sent once, then unbound', inbound.id);

    expect(await delivery.deliverEntry(answer)).toBe('no_bridge');
    expect(t.publish).toHaveBeenCalledTimes(1);
    // The entry is not marked sent; it waits with every other unsent entry.
    expect(t.harness.bridges.findRefByEntry(answer.id)).toBeNull();
  });

  it('a paused binding still reaches the consent gate, which refuses it for good', async () => {
    const { room, delivery, inbound } = bridgedDm();
    // One binding, paused: the gate and the resolver both read it.
    t.binding = { ...t.binding, enabled: false };
    const paused: LifecycleBinding & { enabled: boolean } = {
      ...t.bindingRows.get(BINDING_ID)!,
      enabled: false,
    };
    t.bindingRows.set(BINDING_ID, paused);
    t.publish.mockClear();
    const answer = agentPost(room.id, 'to a paused chat', inbound.id);

    // Not held back as unbound: held, it would go out as a surprise once the chat is resumed.
    expect(await delivery.deliverEntry(answer)).toBe('blocked');
    expect(t.publish).toHaveBeenCalledTimes(1);
  });

  const working = { state: 'working', entryId: 'entry-1', since: '2026-01-01T00:00:00Z' } as const;

  it.each([
    ['turned off', { bridge: 'off', roomId: null }],
    ['moved to another room', { roomId: 'room-elsewhere' }],
    ['paused', { enabled: false }],
  ])('binding %s: presence sends no typing signal, and does once it is bound', (_l, change) => {
    const room = t.harness.service.createBridgedRoom(bridgeRequest('555'), t.harness.viewer);
    const rows = new Map<string, LifecycleBinding & { enabled?: boolean }>([
      [BINDING_ID, { ...bindingRow(room.id, '555'), ...change }],
    ]);
    const signal = vi.fn();
    const presence = new ChatBridgePresence({
      bridges: t.harness.bridges,
      resolveSubject: signalSubjectWhileBound(subjectFor, { getById: (id) => rows.get(id) }),
      publisher: { signal },
    });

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
    const count = (s: string) => code.split(s).length - 1;
    // Two guards and two wraps: delivery and the card take one, presence the other.
    expect(count('subjectWhileBound(deps.resolveBridgeSubject, bindingStore)')).toBe(1);
    expect(count('signalSubjectWhileBound(deps.resolveBridgeSubject, bindingStore)')).toBe(1);
    expect(count('deps.resolveBridgeSubject')).toBe(4);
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

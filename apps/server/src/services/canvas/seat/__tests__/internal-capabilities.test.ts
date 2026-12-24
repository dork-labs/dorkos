/**
 * The browser seat's internal capabilities (spec `computer-side-starts-alone`
 * §5.11): registry entries no agent's tool list, no `/mcp` listing and no
 * catalog names, which refuse any call that did not come through the tools
 * port's sub-call door.
 */
import { describe, expect, it } from 'vitest';
// The frozen list where production reads it; the registry and the port both hold this one.
import {
  TOOLS_PORT_INNER_TOOLS as INTERNAL_CAPABILITY_IDS,
  TOOLS_PORT_INNER_TOOLS_OF,
} from '@dorkos/shared/tools-port';
import { isInternalCapability } from '../../../core/capabilities/declarations/internal-capabilities.js';
import { capabilitiesForMcpServer } from '../../../core/capabilities/mcp-projection.js';
import { composeCapabilityRegistryForDocs } from '../../../core/self-description/dorkos-registry.js';
import { SUB_CALL_TOOLS } from '../../../tools-port/index.js';

const registry = composeCapabilityRegistryForDocs();

describe('internal capabilities', () => {
  it('are a closed, frozen list, the one the sub-call door may reach, all in the registry', () => {
    // Pinned exactly (Security, §5.11): an entry joins only by editing this line on purpose.
    expect(INTERNAL_CAPABILITY_IDS).toEqual([
      'canvas.read_session_document',
      'canvas.read_session_state',
      'rooms.read_room_canvas_state',
      'rooms.read_canvas_folders',
      'rooms.apply_canvas_command',
    ]);
    expect(Object.isFrozen(INTERNAL_CAPABILITY_IDS)).toBe(true);
    expect(SUB_CALL_TOOLS).toBe(INTERNAL_CAPABILITY_IDS);
    for (const id of INTERNAL_CAPABILITY_IDS) {
      expect(registry.get(id)).toBeDefined();
      expect(isInternalCapability(id)).toBe(true);
    }
    expect(isInternalCapability('ui.read_canvas_document')).toBe(false);
  });

  it('are each pinned to one outer tool, which is in the registry', () => {
    // Pinned exactly (Security, §5.11): a tool reaches only its own inner tools.
    expect(TOOLS_PORT_INNER_TOOLS_OF).toEqual({
      'ui.control': ['rooms.read_canvas_folders', 'rooms.apply_canvas_command'],
      'ui.state': ['rooms.read_room_canvas_state', 'canvas.read_session_state'],
      'ui.read_canvas_document': ['canvas.read_session_document'],
    });
    expect(Object.isFrozen(TOOLS_PORT_INNER_TOOLS_OF)).toBe(true);
    const pinned = Object.values(TOOLS_PORT_INNER_TOOLS_OF).flat();
    expect([...pinned].sort()).toEqual([...INTERNAL_CAPABILITY_IDS].sort());
    for (const [outer, inner] of Object.entries(TOOLS_PORT_INNER_TOOLS_OF)) {
      expect(registry.get(outer)).toBeDefined();
      expect(Object.isFrozen(inner)).toBe(true);
    }
  });

  it('carry no surface, so no agent tool list, /mcp listing or catalog names them', () => {
    const inSession = capabilitiesForMcpServer(registry, 'in-session').map((c) => c.id);
    const external = capabilitiesForMcpServer(registry, 'external').map((c) => c.id);
    const catalog = registry.catalog().capabilities.map((entry) => entry.id);
    for (const id of INTERNAL_CAPABILITY_IDS) {
      expect(registry.get(id)!.surfaces).toEqual({});
      expect(inSession).not.toContain(id);
      expect(external).not.toContain(id);
      expect(catalog).not.toContain(id);
    }
  });

  it('each refuses a call that did not come through the sub-call door', async () => {
    const inputs: Record<string, unknown> = {
      'canvas.read_session_document': { documentId: 'doc-demo' },
      'canvas.read_session_state': {},
      'rooms.read_room_canvas_state': { roomId: 'room-demo' },
      'rooms.read_canvas_folders': { roomId: 'room-demo' },
      'rooms.apply_canvas_command': { roomId: 'room-demo', command: { action: 'close_canvas' } },
    };
    for (const id of INTERNAL_CAPABILITY_IDS) {
      const capability = registry.get(id)!;
      const input = capability.input.parse(inputs[id]);
      await expect(
        capability.invoke({} as never, input, { sessionId: 'chat-demo' })
      ).rejects.toMatchObject({ payload: { code: 'INTERNAL_CAPABILITY' } });
      // Through the door it runs: an answer, or a refusal of its own (no room here), never this one.
      const through = await capability
        .invoke({} as never, input, { sessionId: 'chat-demo', subCallOf: 'call-demo' })
        .catch((error: { payload?: { code?: string } }) => error.payload);
      expect(through).toBeDefined();
      expect((through as { code?: string }).code).not.toBe('INTERNAL_CAPABILITY');
    }
  });
});

/**
 * The browser seat's internal capabilities (spec `computer-side-starts-alone`
 * §5.11): registry entries no agent's tool list, no `/mcp` listing and no
 * catalog names, which refuse any call that did not come through the tools
 * port's sub-call door.
 */
import { describe, expect, it } from 'vitest';
import { INTERNAL_CAPABILITY_IDS } from '../../../core/capabilities/declarations/internal-capabilities.js';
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
    ]);
    expect(Object.isFrozen(INTERNAL_CAPABILITY_IDS)).toBe(true);
    expect(SUB_CALL_TOOLS).toBe(INTERNAL_CAPABILITY_IDS);
    for (const id of INTERNAL_CAPABILITY_IDS) expect(registry.get(id)).toBeDefined();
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
      'rooms.read_room_canvas_state': { roomId: 'room-demo', authorId: 'author-demo' },
    };
    for (const id of INTERNAL_CAPABILITY_IDS) {
      const capability = registry.get(id)!;
      const input = capability.input.parse(inputs[id]);
      await expect(
        capability.invoke({} as never, input, { sessionId: 'chat-demo' })
      ).rejects.toMatchObject({ payload: { code: 'INTERNAL_CAPABILITY' } });
      await expect(
        capability.invoke({} as never, input, { sessionId: 'chat-demo', subCallOf: 'call-demo' })
      ).resolves.toMatchObject({ kind: expect.any(String) });
    }
  });
});

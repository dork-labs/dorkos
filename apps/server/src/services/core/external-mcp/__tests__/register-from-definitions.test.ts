/**
 * Tests for the external-registration projection (DOR-499).
 *
 * The behavior worth pinning is the refusal: a config entry naming a tool no
 * definition provides means a rename or removal on the in-session side, and
 * without the throw that tool would just stop being registered on `/mcp` with
 * nothing reporting it.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolRegistrar, SdkMcpTool } from '../../mcp-tool-gate.js';
import { ToolAnnotationPresets } from '../../mcp-tool-metadata.js';
import { registerFromDefinitions, type ExternalToolConfigs } from '../register-from-definitions.js';

/** A registrar that records what it was asked to register. */
function createRecordingRegistrar() {
  const registered: { name: string; config: Record<string, unknown> }[] = [];
  const registrar = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>) => {
      registered.push({ name, config });
    }),
  } as unknown as ToolRegistrar;
  return { registrar, registered };
}

/** A definition shaped like the SDK's `tool()` output. */
function definition(name: string, description: string, inputSchema: z.ZodRawShape): SdkMcpTool {
  return {
    name,
    description,
    inputSchema,
    handler: async (): Promise<CallToolResult> => ({ content: [] }),
  };
}

// Examples use `session_start`, the hand table's last tool (C9b moved the rest).
describe('registerFromDefinitions', () => {
  it('carries the definition description and input schema onto the registrar', () => {
    const { registrar, registered } = createRecordingRegistrar();
    const schema = { id: z.string() };
    registerFromDefinitions(registrar, [definition('session_start', 'Start a chat.', schema)], {
      session_start: { annotations: ToolAnnotationPresets.mutateUpdateLocal },
    });

    expect(registered).toHaveLength(1);
    expect(registered[0].name).toBe('session_start');
    expect(registered[0].config.description).toBe('Start a chat.');
    expect(registered[0].config.inputSchema).toBe(schema);
    expect(registered[0].config.annotations).toBe(ToolAnnotationPresets.mutateUpdateLocal);
  });

  it('skips definitions with no config, keeping them in-session-only', () => {
    const { registrar, registered } = createRecordingRegistrar();
    registerFromDefinitions(
      registrar,
      [
        definition('session_start', 'Start a chat.', {}),
        definition('in_session_only', 'Stays in session.', {}),
      ],
      { session_start: { annotations: ToolAnnotationPresets.mutateUpdateLocal } }
    );

    expect(registered.map((entry) => entry.name)).toEqual(['session_start']);
  });

  it('attaches an output schema only when one is declared', () => {
    const outputSchema = { count: z.number() };
    const withOutput = createRecordingRegistrar();
    registerFromDefinitions(withOutput.registrar, [definition('session_start', 'Start.', {})], {
      session_start: { annotations: ToolAnnotationPresets.mutateUpdateLocal, outputSchema },
    });
    const without = createRecordingRegistrar();
    registerFromDefinitions(without.registrar, [definition('session_start', 'Start.', {})], {
      session_start: { annotations: ToolAnnotationPresets.mutateUpdateLocal },
    });

    expect(withOutput.registered[0].config.outputSchema).toBe(outputSchema);
    expect(without.registered[0]).not.toHaveProperty('config.outputSchema');
  });

  it('throws when a config names a tool no definition provides', () => {
    // The drift this exists to catch: the tool was renamed or removed in
    // `runtimes/claude-code/mcp-tools/`, so the external server must refuse to
    // build rather than quietly drop it.
    const { registrar } = createRecordingRegistrar();
    const configs: ExternalToolConfigs = {
      session_start: { annotations: ToolAnnotationPresets.mutateUpdateLocal },
    };

    expect(() =>
      registerFromDefinitions(registrar, [definition('in_session_only', 'Other.', {})], configs)
    ).toThrow(/session_start/);
  });
});

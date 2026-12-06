/**
 * An agent's extension tools reach the extension system (DOR-2858's eval found
 * them cut off). Every extension tool answers that the extension system is not
 * available when its deps carry no `extensionManager`, and both MCP servers read
 * the same deps, so a deps object built without it leaves no agent able to
 * create, test or reload an extension. Boot composes the MCP surfaces after
 * the extension system has started.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compositionRootSource } from './composition-root.js';

const source = compositionRootSource();

describe('extension tools startup wiring', () => {
  it('builds the session tool deps with the extension manager, after it starts', () => {
    const start = source.indexOf('extensionManager = await startExtensions(');
    const wire = source.indexOf('wireMcpToolSurfaces(refs, built)');
    const deps = readFileSync(
      new URL('../startup/agent-tool-reach/mcp-tool-surfaces.ts', import.meta.url),
      'utf8'
    );

    expect(start).toBeGreaterThan(-1);
    expect(wire).toBeGreaterThan(start);
    expect(deps).toContain(
      '...(refs.extensionManager && { extensionManager: refs.extensionManager })'
    );
    expect(deps).toContain('announceExtensionsReloaded: broadcastExtensionReloaded,');
  });
});

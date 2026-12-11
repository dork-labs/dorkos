/**
 * The anonymous `extension_installed` usage event (DOR-5002) from the
 * create_extension tool: `local` once a mini app is actually created here,
 * and nothing when creation fails. Same manager stand-in and reach wiring as
 * `extension-tools.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { createCreateExtensionHandler } from '../builder-tools/create-extension-tool.js';
import { createBuilderToolReach } from '../../../startup/agent-tool-reach/builder-tool-reach.js';
import type { ExtensionManager } from '../extension-manager.js';
import { setProductEventSink } from '../../../lib/telemetry-events/product-events.js';

function depsWith(createExtension: ExtensionManager['createExtension']): AgentToolDeps {
  return {
    transcriptReader: {} as AgentToolDeps['transcriptReader'],
    defaultCwd: '/test',
    dorkHome: '/test/.dork',
    extensionManager: { createExtension } as unknown as ExtensionManager,
    extensionsReach: createBuilderToolReach(),
  };
}

describe('extension_installed usage event from create_extension', () => {
  let events: TelemetryEventInput[];

  beforeEach(() => {
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(() => setProductEventSink(null));

  it('reports a mini app created here as local', async () => {
    const createExtension = vi.fn(async () => ({
      id: 'weather-card',
      path: '/fake/extensions/weather-card',
      scope: 'global' as const,
      template: 'dashboard-card',
      status: 'compiled' as const,
      bundleReady: true,
      files: ['extension.json', 'index.ts'],
    }));
    const handler = createCreateExtensionHandler(
      depsWith(createExtension as unknown as ExtensionManager['createExtension'])
    );

    const result = await handler({ name: 'weather-card' });

    expect(result.isError).toBeFalsy();
    expect(events).toEqual([{ event: 'extension_installed', properties: { source: 'local' } }]);
  });

  it('sends nothing when creating it fails', async () => {
    const createExtension = vi.fn(async () => {
      throw new Error('An extension with that id already exists');
    });
    const handler = createCreateExtensionHandler(
      depsWith(createExtension as unknown as ExtensionManager['createExtension'])
    );

    const result = await handler({ name: 'weather-card' });

    expect(result.isError).toBe(true);
    expect(events).toEqual([]);
  });
});

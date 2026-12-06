/** @vitest-environment node */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ExtensionManifestSchema } from '@dorkos/extension-api';
import { checkDeclaredTools } from '@dorkos/extension-api/tool-check';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  nativeToolsWitness,
  type NativeToolsWitness,
} from '../../connector-mcp/__tests__/native-tools-witness.fixture.js';
import { assembleDoeHost } from '../tools.js';

async function listTools(fixture: NativeToolsWitness) {
  const host = await assembleDoeHost({
    cwd: fixture.home,
    sessionId: fixture.chatId,
    mesh: fixture.mesh,
    connectorInjection: fixture.injection,
    signal: fixture.signal,
  });
  try {
    expect(host.agentPath).toBe(fixture.home);
    expect(host.trustedHostToolNames.has('list_capabilities')).toBe(true);
    const names: string[] = [];
    let offset: number | undefined = 0;
    do {
      const page = host.registry.inventory({ offset, limit: 100 });
      names.push(...page.items.map(({ name }) => name));
      offset = page.nextOffset;
    } while (offset !== undefined);
    const initiallyLoaded = host.registry.selected().map(({ name }) => name);
    const matches = host.registry.search('echo').map(({ name }) => name);
    return { names: names.sort(), initiallyLoaded, matches };
  } finally {
    await host.dispose();
  }
}

it('keeps Doe built-ins and discovers only accepted extension tools until unregistration', async () => {
  const fixture = await nativeToolsWitness('doe');
  onTestFinished(async () => {
    try {
      await fixture.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  // Host assembly discovers user-scope skills and plugins in the fixture's empty home.
  vi.stubEnv('HOME', fixture.home);
  vi.stubEnv('USERPROFILE', fixture.home);
  vi.stubEnv('DORK_HOME', path.join(fixture.home, 'test-config'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);

  const raw = JSON.parse(
    await readFile(
      new URL('../../../extensions/__fixtures__/agent-tools-ext/extension.json', import.meta.url),
      'utf8'
    )
  ) as { tools: unknown[] };
  raw.tools.push({
    name: 'freeform',
    title: 'Freeform fixture',
    description: 'A free-form map the tool declaration checker refuses.',
    tier: 'observe',
    inputSchema: { type: 'object', additionalProperties: { type: 'string' } },
  });
  const manifest = ExtensionManifestSchema.parse(raw);
  const checks = checkDeclaredTools(manifest);
  expect(checks.find(({ name }) => name === 'freeform')?.ok).toBe(false);
  const before = await listTools(fixture);
  expect(before.initiallyLoaded).toEqual(
    expect.arrayContaining([
      'read',
      'write',
      'load_skill',
      'builder',
      'tool_search',
      'list_capabilities',
    ])
  );
  expect(before.names.filter((name) => name.startsWith('ext_'))).toEqual([]);

  const invoke = vi.fn(async () => {
    throw new Error('This fixture lists tools without invoking them.');
  });
  const contribution = fixture.registry.contribute({
    owner: manifest.id,
    displayName: manifest.name,
    tools: checks.flatMap((check) => (check.ok ? [{ ...check, invoke }] : [])),
  });
  if (!contribution.ok) throw new Error(contribution.reason);
  try {
    const withExtension = await listTools(fixture);
    expect(withExtension.names).toEqual(
      [
        ...before.names,
        'ext_agent_tools_ext__bump_counter',
        'ext_agent_tools_ext__delete_note',
        'ext_agent_tools_ext__echo',
      ].sort()
    );
    expect(withExtension.initiallyLoaded).toEqual(before.initiallyLoaded);
    expect(withExtension.matches).toContain('ext_agent_tools_ext__echo');
  } finally {
    contribution.remove();
  }
  expect(await listTools(fixture)).toEqual(before);
  expect(invoke).not.toHaveBeenCalled();
});

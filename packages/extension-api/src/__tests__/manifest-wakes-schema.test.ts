/**
 * The two wake grants in `extension.json` (spec `one-wake-and-watchers` §7.3):
 * `allow.wakes`, only beside `runtime: "subprocess"` like every `allow` list,
 * and `registersWatches` on a tool, which must be `act` or higher with fields
 * for its approval card.
 */
import { describe, expect, it } from 'vitest';
import { ExtensionManifestSchema } from '../manifest-schema.js';

/** A tool that registers watches and passes, for cases to bend one field of. */
function watchTool(overrides: Record<string, unknown> = {}) {
  return {
    name: 'watch_thing',
    title: 'Watch a thing',
    description: 'Wakes this chat when the thing changes.',
    tier: 'act',
    inputSchema: {
      type: 'object',
      properties: { thing: { type: 'string' } },
      additionalProperties: false,
    },
    approvalDisplayFields: ['thing'],
    registersWatches: true,
    ...overrides,
  };
}

/** A manifest that runs separately with these `allow` lists and tools. */
function manifest(allow: object, tools: object[] = []) {
  return {
    id: 'pr-pal',
    name: 'PR Pal',
    version: '1.0.0',
    serverCapabilities: { serverEntry: './server.ts', runtime: 'subprocess', allow },
    tools,
  };
}

/** Every issue message. */
function messages(input: unknown): string[] {
  const result = ExtensionManifestSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('ExtensionManifestSchema and wakes', () => {
  // Purpose: the watcher an author writes parses, and a manifest without either is unchanged.
  it('parses allow.wakes and a watch tool, and leaves both out when absent', () => {
    const parsed = ExtensionManifestSchema.parse(manifest({ wakes: true }, [watchTool()]));
    expect(parsed.serverCapabilities?.allow?.wakes).toBe(true);
    expect(parsed.tools?.[0]?.registersWatches).toBe(true);
    const { registersWatches: _omitted, ...plainTool } = watchTool();
    const plain = ExtensionManifestSchema.parse(manifest({}, [plainTool]));
    expect(plain.serverCapabilities?.allow).not.toHaveProperty('wakes');
    expect(plain.tools?.[0]).not.toHaveProperty('registersWatches');
  });

  // Purpose: a tool that asks DorkOS to wake a chat later changes something, so it is never observe.
  it('refuses an observe tool that registers watches', () => {
    expect(messages(manifest({ wakes: true }, [watchTool({ tier: 'observe' })]))).toEqual([
      'Tool "watch_thing" registers watches, so it changes something: use tier "act" or higher',
    ]);
  });

  // Purpose: a person sees what is being watched on the card, so the fields are required.
  it('refuses a watch tool with no approval display fields', () => {
    for (const fields of [undefined, []]) {
      expect(
        messages(manifest({ wakes: true }, [watchTool({ approvalDisplayFields: fields })]))
      ).toEqual([
        'Tool "watch_thing" registers watches, so its approval card needs approvalDisplayFields',
      ]);
    }
  });

  // Purpose: allow.wakes is an allow list's sibling: only for a copy that runs separately.
  it('refuses allow.wakes inside DorkOS', () => {
    const inProcess = {
      ...manifest({ wakes: true }),
      serverCapabilities: { allow: { wakes: true } },
    };
    expect(ExtensionManifestSchema.safeParse(inProcess).success).toBe(false);
  });
});

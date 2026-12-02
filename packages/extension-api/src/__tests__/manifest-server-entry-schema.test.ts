/**
 * `serverCapabilities.serverEntry` names a file in the extension's own folder
 * (DOR-5638).
 */
import { describe, expect, it } from 'vitest';
import { ExtensionManifestSchema } from '../manifest-schema.js';

/** Parse a manifest whose server entry is `serverEntry`. */
function withEntry(serverEntry: string) {
  return ExtensionManifestSchema.safeParse({
    id: 'mail-app',
    name: 'Mail',
    version: '1.0.0',
    serverCapabilities: { serverEntry },
  });
}

describe('serverCapabilities.serverEntry', () => {
  it.each(['./server.ts', 'server.js', './server/index.ts', './a..b/server.ts'])(
    'accepts %s',
    (entry) => {
      expect(withEntry(entry).success).toBe(true);
    }
  );

  it.each([
    '../server.ts',
    './server/../../x.ts',
    '/srv/server.ts',
    'C:/server.ts',
    '.\\server.ts',
    '',
  ])('refuses %j', (entry) => {
    expect(withEntry(entry).success).toBe(false);
  });
});

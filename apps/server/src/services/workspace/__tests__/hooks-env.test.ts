/**
 * A workspace hook runs project files, so it gets the person's environment
 * without any name DorkOS owns (DOR-5481), plus the ports DorkOS hands it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { runHooks } from '../hooks.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-hook-env-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a workspace hook’s environment', () => {
  it.skipIf(process.platform === 'win32')(
    'sees none of the server’s own names, and still runs with PATH and its ports',
    async () => {
      const serverOnly = {
        MCP_API_KEY: 'fixture-mcp',
        NANGO_ENCRYPTION_KEY: 'fixture-nango',
        NGROK_AUTHTOKEN: 'fixture-ngrok',
        BETTER_AUTH_SECRET: 'fixture-secret',
        DORKOS_HUB_INSTANCE_KEY: 'fixture-hub',
      };
      for (const [name, value] of Object.entries(serverOnly)) vi.stubEnv(name, value);
      vi.stubEnv('WORKSPACE_HOOK_TEST_VALUE', 'fixture-workspace');

      // Check whether each name is set, even to an empty value, without printing it.
      const checks = [
        ...Object.keys(serverOnly).map((name) => `test -z "\${${name}+x}"`),
        'test "$WORKSPACE_HOOK_TEST_VALUE" = fixture-workspace',
        'test "$DORKOS_PORT" = 6100',
        'test -n "$PATH"',
        'command -v sh >/dev/null',
      ];
      await runHooks(
        'after_create',
        {
          hooks: {
            after_create: [checks.join(' && ')],
            before_run: [],
            after_run: [],
            before_remove: [],
          },
        },
        { cwd: dir, env: { DORKOS_PORT: '6100' } }
      );
    }
  );
});

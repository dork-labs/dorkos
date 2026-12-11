import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkClaude } from '../check-claude.js';

// A cold `claude --version` once held `dorkos` start-up for ~8 s, because the
// check ran synchronously before the server import. This drives a REAL slow
// binary (no child_process mock) and proves start-up code keeps running while
// the probe is still out.
describe('checkClaude with a slow binary', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-slow-claude-'));
    const binary = path.join(dir, 'claude');
    fs.writeFileSync(binary, '#!/bin/sh\n/bin/sleep 1\necho "9.9.9 (Claude Code)"\n', {
      mode: 0o755,
    });
    vi.stubEnv('DORKOS_CLAUDE_CLI_PATH', binary);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')(
    'returns at once and lets the event loop run while --version is out',
    async () => {
      const started = performance.now();
      const probe = checkClaude();
      expect(performance.now() - started).toBeLessThan(500);

      let settled = false;
      void probe.then(() => (settled = true));
      // A timer fires while the 1 s binary is still running: nothing blocked.
      await new Promise((r) => setTimeout(r, 50));
      expect(settled).toBe(false);

      expect(await probe).toBe(true);
    },
    10_000
  );
});

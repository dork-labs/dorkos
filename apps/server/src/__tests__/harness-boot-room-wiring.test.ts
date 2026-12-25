/**
 * The in-process test server wires what a room needs the way `start()` does
 * (`harness-boot.ts`'s KEEP IN SYNC contract): the member directory (DOR-5334),
 * without which every room call answers 401, and the room turn door (T10,
 * DOR-5221), without which no message in a room starts a turn, and the settings
 * write (DOR-4978), which the burst eval sets its gathering window through. The rooms
 * structural evals (`pnpm evals -- --suite rooms --tier test-mode`) drive the
 * rest of the room path; they run nightly, not on a pull request.
 */
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootInProcessTestServer } from '../harness-boot.js';
import { COLD_START_TIMEOUT_MS } from './cold-start.js';
import { configManager } from '../services/core/config-manager.js';
import {
  memberDirectoryWired,
  setMemberDirectory,
} from '../services/core/member-checks/member-directory.js';
import { roomTurnDoor } from '../services/rooms/turn-door/door.js';

const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-boot-rooms-')));

// A throwaway home: nothing here reads the real data folder or Claude folders.
beforeAll(() => {
  vi.stubEnv('HOME', sandbox);
  vi.stubEnv('DORK_HOME', path.join(sandbox, '.dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(sandbox, '.claude'));
});

afterAll(() => {
  setMemberDirectory(undefined);
  vi.unstubAllEnvs();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

describe('bootInProcessTestServer', { timeout: COLD_START_TIMEOUT_MS }, () => {
  it('wires the member directory and the room turn door, and takes the door away on dispose', async () => {
    // Purpose: fails if the harness boot drifts from start() on either, which turned
    // every rooms structural eval red from Nov 29 to Dec 7 with nothing else failing.
    setMemberDirectory(undefined);
    expect(memberDirectoryWired()).toBe(false);
    const server = await bootInProcessTestServer(path.join(sandbox, '.dork'));
    try {
      expect(memberDirectoryWired()).toBe(true);
      expect(roomTurnDoor()).toBeDefined();
    } finally {
      server.dispose();
    }
    expect(roomTurnDoor()).toBeUndefined();
  });

  it('saves a room setting through PATCH /api/config', async () => {
    // Purpose: fails if a route the rooms evals call moves onto the capability mount and
    // the harness is not handed it, which 404ed the burst eval on Dec 25.
    const server = await bootInProcessTestServer(path.join(sandbox, '.dork'));
    const http = createServer(server.listener);
    try {
      await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
      const { port } = http.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rooms: { collectDebounceMs: 1500 } }),
      });
      expect(res.status, await res.text()).toBe(200);
      expect(configManager.get('rooms').collectDebounceMs).toBe(1500);
    } finally {
      await new Promise((resolve) => http.close(resolve));
      server.dispose();
    }
  });
});

/**
 * The in-process test server wires what a room needs the way `start()` does
 * (`harness-boot.ts`'s KEEP IN SYNC contract): the member directory (DOR-5334),
 * without which every room call answers 401, and the room turn door (T10,
 * DOR-5221), without which no message in a room starts a turn. The rooms
 * structural evals (`pnpm evals -- --suite rooms --tier test-mode`) drive the
 * rest of the room path; they run nightly, not on a pull request.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootInProcessTestServer } from '../harness-boot.js';
import { COLD_START_TIMEOUT_MS } from './cold-start.js';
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
});

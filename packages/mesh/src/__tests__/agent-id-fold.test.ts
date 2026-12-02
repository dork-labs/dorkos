/**
 * An `agent.json` whose id is not a ULID (DOR-5604): registered under its
 * folded id, written back once, found by its old name at a local door, and
 * never allowed to take another agent's id.
 *
 * Driven through the real `MeshCore` over real temp directories, and over a
 * real `git init`ed repo for the tracked-file row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { Logger } from '@dorkos/shared/logger';
import { seedAgentFace } from '@dorkos/shared/agent-face';
import { installAgentIdFold } from '@dorkos/shared/agent-id-fold';
import { createHash } from 'node:crypto';
import { MeshCore } from '../mesh-core.js';
import type { AgentIdSet } from '../agent-id-write-back.js';
import { MANIFEST_DIR, MANIFEST_FILE } from '../manifest.js';

const OLD = 'support-bot';
const tempDirs: string[] = [];
let db: Db;

async function makeTempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-fold-')));
  tempDirs.push(dir);
  return dir;
}

function quietLogger(): Logger {
  return { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
}

/** Write an agent file by hand, the way a person or another tool would. */
async function handWritten(dir: string, extra: Record<string, unknown> = {}): Promise<void> {
  await fs.mkdir(path.join(dir, MANIFEST_DIR), { recursive: true });
  await fs.writeFile(
    path.join(dir, MANIFEST_DIR, MANIFEST_FILE),
    JSON.stringify({
      id: OLD,
      name: 'support-bot',
      runtime: 'claude-code',
      registeredAt: '2026-12-01T00:00:00.000Z',
      registeredBy: 'a-person',
      ...extra,
    })
  );
}

async function onDisk(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(path.join(dir, MANIFEST_DIR, MANIFEST_FILE), 'utf-8'));
}

beforeEach(() => {
  db = createTestDb();
  // A fold salted like the server's (`apps/server/src/lib/identity/agent-id-fold.ts`).
  installAgentIdFold(
    (id) =>
      '0000000000' +
      [
        ...createHash('sha256')
          .update(`install-made-up-for-mesh\u0000${id}`)
          .digest()
          .subarray(0, 16),
      ]
        .map((byte) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[byte % 32])
        .join('')
  );
});

afterEach(async () => {
  installAgentIdFold(undefined);
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe('a hand-written agent id', () => {
  it('registers under its folded id and writes it back once, with one activity line', async () => {
    const base = await makeTempDir();
    const dir = path.join(base, 'support');
    await handWritten(dir);
    const heard: AgentIdSet[] = [];
    const mesh = new MeshCore({
      db,
      defaultScanRoot: base,
      logger: quietLogger(),
      onAgentIdSet: (fact) => heard.push(fact),
    });

    const registered = await mesh.registerByPath(dir, {});
    expect(registered.id).toMatch(/^0{10}[0-9A-HJKMNP-TV-Z]{16}$/);
    const file = await onDisk(dir);
    expect(file).toMatchObject({ id: registered.id, localNames: [OLD] });
    // The face the app showed for the old id is the one the file keeps.
    expect({ color: file.color, icon: file.icon }).toEqual(seedAgentFace(OLD));
    expect(heard).toEqual([
      { id: registered.id, oldId: OLD, name: 'support-bot', projectPath: dir },
    ]);

    const bytes = await fs.readFile(path.join(dir, MANIFEST_DIR, MANIFEST_FILE), 'utf-8');
    await mesh.syncFromDisk(dir);
    expect(await fs.readFile(path.join(dir, MANIFEST_DIR, MANIFEST_FILE), 'utf-8')).toBe(bytes);
    expect(heard).toHaveLength(1);
    mesh.close();
  });

  it('writes the folded id back even when git tracks the file', async () => {
    const base = await makeTempDir();
    const dir = path.join(base, 'tracked');
    await fs.mkdir(dir, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
        cwd: dir,
        stdio: 'pipe',
      });
    git('init', '-q', '-b', 'main');
    await handWritten(dir);
    git('add', '.');
    git('commit', '-q', '-m', 'an agent');
    const mesh = new MeshCore({ db, defaultScanRoot: base, logger: quietLogger() });

    const registered = await mesh.registerByPath(dir, {});

    expect((await onDisk(dir)).id).toBe(registered.id);
    mesh.close();
  });

  it('is found by its old name at a local door, and only that agent answers to it', async () => {
    const base = await makeTempDir();
    const dir = path.join(base, 'support');
    await handWritten(dir);
    const mesh = new MeshCore({ db, defaultScanRoot: base, logger: quietLogger() });
    const registered = await mesh.registerByPath(dir, {});

    expect(mesh.get(OLD)?.id).toBe(registered.id);
    // A copy of the folder carries the same old name, so it folds to the same id:
    // the agent that holds it keeps it (A1), and the copy is refused, unwritten.
    const copy = path.join(base, 'copy');
    await handWritten(copy);
    await expect(mesh.registerByPath(copy, {})).rejects.toThrow(/already registered/);
    expect((await onDisk(copy)).id).toBe(OLD);
    expect(mesh.getProjectPath(registered.id)).toBe(dir);
    mesh.close();
  });

  it('drops a localNames list the file came with, keeping only what the fold writes', async () => {
    const base = await makeTempDir();
    const dir = path.join(base, 'shipped');
    await handWritten(dir, { id: '01JQXYZSHPPEDAGENTXXXXXXXX', localNames: ['someone-else'] });
    const mesh = new MeshCore({ db, defaultScanRoot: base, logger: quietLogger() });

    const registered = await mesh.registerByPath(dir, {});

    expect(registered.id).toBe('01JQXYZSHPPEDAGENTXXXXXXXX');
    expect(registered.localNames).toBeUndefined();
    expect(mesh.get('someone-else')).toBeUndefined();
    mesh.close();
  });
});

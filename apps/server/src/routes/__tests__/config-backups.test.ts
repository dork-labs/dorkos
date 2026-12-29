/**
 * Settings → Backups routes (DOR-4253) through the real request chain: a
 * person at this computer lists, removes and moves older copies; an agent, an
 * approval token or another site is refused before anything is read; a Move
 * stays inside the directory boundary; a symlink is never followed. Real files
 * in a throwaway data folder; made-up data only.
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../lib/boundary.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  listBackupsCapability,
  moveBackupCapability,
  removeBackupCapability,
  setBackupActions,
} from '../../services/core/config/backups/backup-capabilities.js';
import { logger } from '../../lib/logger.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents } from '@dorkos/db';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { installBackupActions } from '../config-backups.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';

const server = swappableServer();
const activity = vi.fn();
let root: string;
let home: string;
let backups: string;
let inside: string;
let outside: string;
/** Stands in for `/Volumes`, where macOS mounts external drives. */
let volumes: string;

const OLDER = 'dork-20260901-daily.db';
const OLDER_PRE = 'dork-20260815-101500-pre-0042_add_notes.db';
const MANAGED = 'dork-auto-20261119-daily.db';

/** A real, small SQLite copy. */
function sqliteCopy(file: string): void {
  const db = new Database(file);
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
  db.prepare('INSERT INTO notes (body) VALUES (?)').run('made-up row');
  db.close();
}

beforeEach(async () => {
  activity.mockReset();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'config-backups-')));
  home = path.join(root, 'boundary', 'dork-home');
  backups = path.join(home, 'backups');
  inside = path.join(root, 'boundary', 'saved');
  outside = path.join(root, 'past-the-boundary');
  volumes = path.join(root, 'Volumes');
  for (const dir of [backups, inside, outside, volumes]) fs.mkdirSync(dir, { recursive: true });
  vi.stubEnv('DORK_HOME', home);
  initConfigManager(home);
  configManager.set('auth', { enabled: false });
  await initBoundary(path.join(root, 'boundary'));
  const capabilities = [listBackupsCapability, removeBackupCapability, moveBackupCapability];
  installBackupActions({ volumesRoot: volumes });
  // Boot's own observer, so the audit trail reads as it does on a running server.
  const registry = composeRegistry(
    [{ name: 'config', capabilities }],
    { logger: noopLogger },
    createCapabilityAttributionObserver({ emit: activity } as never)
  );
  server.mount(
    honoGroupListener([
      { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    ])
  );
  for (const name of [OLDER, OLDER_PRE, MANAGED]) sqliteCopy(path.join(backups, name));
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAuditTrail();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'some-key', keyId: 'key-some-key', userId: 'user-program' }]);

describe('refuses every caller that is not a person', () => {
  const callers: Array<[string, Record<string, string>]> = [
    ['an agent', { 'x-dorkos-agent': 'agent-token' }],
    ['an approval token', { 'x-dorkos-approval': 'approval-token' }],
    ['another site', { origin: 'https://other.example' }],
    ['a program credential', { authorization: 'Bearer some-key' }],
  ];

  it.each(callers)('%s cannot list', async (_who, headers) => {
    const res = await request(server.server).get('/api/config/backups').set(headers);
    expect(res.status).toBe(403);
  });

  it.each(callers)('%s cannot remove or move, and nothing changes', async (_who, headers) => {
    const removed = await request(server.server)
      .delete(`/api/config/backups/${OLDER}`)
      .set(headers);
    const moved = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .set(headers)
      .send({ destination: inside });
    expect(removed.status).toBe(403);
    expect(moved.status).toBe(403);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
    expect(fs.readdirSync(inside)).toEqual([]);
  });
});

describe('another site’s page, behind the real /api chain', () => {
  it.each([
    ['another site', 'https://other.example'],
    ['Origin: null', 'null'],
  ])(
    '%s: the same answer on the list’s REST path, on /invoke and on Remove',
    async (_who, origin) => {
      const list = await request(server.server).get('/api/config/backups').set({ origin });
      const invoke = await request(server.server)
        .post('/api/capabilities/config.list_backups/invoke')
        .set({ origin })
        .send({});
      const removed = await request(server.server)
        .delete(`/api/config/backups/${OLDER}`)
        .set({ origin });
      const answer = (res: typeof list) => ({
        status: res.status,
        code: res.body.code,
        detail: res.body.detail,
      });
      expect(answer(list)).toEqual(answer(removed));
      expect(answer(invoke)).toEqual(answer(removed));
      expect(answer(removed)).toEqual({
        status: 403,
        code: 'origin_not_allowed',
        detail:
          'This instance does not answer to pages from this address. If that is how you reach ' +
          'DorkOS, list it in DORKOS_CORS_ORIGIN, or open DorkOS at its own address.',
      });
      expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
    }
  );
});

describe('a person at this computer', () => {
  it('lists every copy with kind, management, size, time and the total', async () => {
    const res = await request(server.server).get('/api/config/backups');
    expect(res.status).toBe(200);
    expect(res.body.folder).toBe(backups);
    expect(res.body.copies.map((c: { name: string }) => c.name)).toEqual([
      MANAGED,
      OLDER,
      OLDER_PRE,
    ]);
    expect(res.body.copies[1]).toMatchObject({
      name: OLDER,
      kind: 'daily',
      managed: false,
      createdAt: '2026-09-01T00:00:00.000Z',
      busy: false,
    });
    expect(res.body.totalBytes).toBeGreaterThan(0);
  });

  it('removes an older copy', async () => {
    const res = await request(server.server).delete(`/api/config/backups/${OLDER}`);
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(false);
  });

  it('removes on /invoke as on the REST path, and records each the same, never in Activity', async () => {
    const db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    const rest = await request(server.server).delete(`/api/config/backups/${OLDER}`);
    const invoked = await request(server.server)
      .post('/api/capabilities/config.remove_backup/invoke')
      .send({ name: OLDER_PRE });
    const gone = await request(server.server).delete(`/api/config/backups/${OLDER}`);
    expect([rest.status, rest.body]).toEqual([200, { success: true }]);
    expect([invoked.status, invoked.body]).toEqual([200, { success: true }]);
    expect(gone.status).toBe(404);
    expect(fs.readdirSync(backups)).toEqual([MANAGED]);
    const rows = db.select().from(auditEvents).all();
    // Backups' own row, then the one the mount writes for every person's change; a refused
    // removal has only the mount's.
    expect(rows.map((row) => [row.action, row.targetId, row.outcome])).toEqual([
      ['backups.copy.remove', OLDER, 'ok'],
      ['capability.invoked', 'config.remove_backup', 'ok'],
      ['backups.copy.remove', OLDER_PRE, 'ok'],
      ['capability.invoked', 'config.remove_backup', 'ok'],
      ['capability.failed', 'config.remove_backup', 'failed'],
    ]);
    expect(activity).not.toHaveBeenCalled();
  });

  it('answers a removal that fails with the server’s own sentence, and logs no error text', async () => {
    const logged = vi.spyOn(logger, 'error');
    vi.spyOn(fs, 'unlinkSync').mockImplementation(() => {
      throw new TypeError('made-up-secret-marker');
    });
    const res = await request(server.server).delete(`/api/config/backups/${OLDER}`);
    expect([res.status, res.body.code, res.body.detail]).toEqual([
      500,
      'internal_error',
      'DorkOS hit an error. It’s in the server log.',
    ]);
    expect(logged).toHaveBeenCalledWith(expect.any(String), {
      capabilityId: 'config.remove_backup',
      error: 'TypeError',
      code: 'UNEXPECTED_FAILURE',
    });
    expect(JSON.stringify([logged.mock.calls, res.body])).not.toContain('made-up-secret-marker');
  });

  it('cannot remove a copy DorkOS manages', async () => {
    const res = await request(server.server).delete(`/api/config/backups/${MANAGED}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('conflict');
    expect(fs.existsSync(path.join(backups, MANAGED))).toBe(true);
  });

  it('cannot reach outside the backup folder by name', async () => {
    sqliteCopy(path.join(home, 'dork.db'));
    for (const name of ['..%2Fdork.db', '%2E%2E', 'dork.db', 'notes.db']) {
      const res = await request(server.server).delete(`/api/config/backups/${name}`);
      expect(res.status).toBe(404);
    }
    expect(fs.existsSync(path.join(home, 'dork.db'))).toBe(true);
  });

  it('never follows a symlink in the backup folder', async () => {
    const target = path.join(inside, 'precious.db');
    sqliteCopy(target);
    fs.symlinkSync(target, path.join(backups, 'dork-20260903-daily.db'));
    const listed = await request(server.server).get('/api/config/backups');
    expect(listed.body.copies.map((c: { name: string }) => c.name)).not.toContain(
      'dork-20260903-daily.db'
    );
    expect(
      (await request(server.server).delete('/api/config/backups/dork-20260903-daily.db')).status
    ).toBe(404);
    expect(fs.existsSync(target)).toBe(true);
  });

  it('moves an older copy into a folder inside the boundary, checked, original gone', async () => {
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER_PRE}`)
      .send({ destination: inside });
    expect(res.status).toBe(200);
    expect(res.body.destinationPath).toBe(path.join(inside, OLDER_PRE));
    expect(fs.existsSync(path.join(inside, OLDER_PRE))).toBe(true);
    expect(fs.existsSync(path.join(backups, OLDER_PRE))).toBe(false);
  });

  it('moves on /invoke as on the REST path, and records where each copy went', async () => {
    const db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    const rest = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: inside });
    const invoked = await request(server.server)
      .post('/api/capabilities/config.move_backup/invoke')
      .send({ name: OLDER_PRE, move: { destination: inside } });
    expect([rest.status, rest.body]).toEqual([200, { destinationPath: path.join(inside, OLDER) }]);
    expect([invoked.status, invoked.body]).toEqual([
      200,
      { destinationPath: path.join(inside, OLDER_PRE) },
    ]);
    const rows = db.select().from(auditEvents).all();
    expect(rows.map((row) => [row.action, row.targetId, row.outcome])).toEqual([
      ['backups.copy.move', OLDER, 'ok'],
      ['capability.invoked', 'config.move_backup', 'ok'],
      ['backups.copy.move', OLDER_PRE, 'ok'],
      ['capability.invoked', 'config.move_backup', 'ok'],
    ]);
    expect(JSON.stringify(rows[0])).toContain(path.join(inside, OLDER));
    expect(activity).not.toHaveBeenCalled();
  });

  it('answers a bad name before a bad body, and every bad body in one sentence', async () => {
    const asked = async (name: string, body: unknown) => {
      const res = await request(server.server)
        .patch(`/api/config/backups/${name}`)
        .send(body as object);
      return [res.status, res.body.code, res.body.detail];
    };
    expect(await asked('a%20b', {})).toEqual([404, 'not_found', 'That backup is no longer there.']);
    for (const body of [{}, { destination: 7 }, { destination: inside, extra: true }, []]) {
      expect(await asked(OLDER, body)).toEqual([
        400,
        'invalid_request',
        'Pick a folder that exists.',
      ]);
    }
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('says a full disk at its own status, and keeps the original', async () => {
    setBackupActions({
      remove: () => 'not_found',
      move: async () => ({ refused: 'destination_full' }),
    });
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: inside });
    expect([res.status, res.body.code, res.body.detail]).toEqual([
      507,
      'internal_error',
      'That disk is full. The original stays.',
    ]);
  });

  it('refuses a destination outside the boundary, and keeps the original', async () => {
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: outside });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('refuses a symlinked destination that leads outside the boundary', async () => {
    const link = path.join(inside, 'link-out');
    fs.symlinkSync(outside, link);
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: link });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('cannot move a copy DorkOS manages', async () => {
    const res = await request(server.server)
      .patch(`/api/config/backups/${MANAGED}`)
      .send({ destination: inside });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('conflict');
    expect(fs.readdirSync(inside)).toEqual([]);
    expect(fs.existsSync(path.join(backups, MANAGED))).toBe(true);
  });

  it('lists and acts on nothing when the backup folder is a link', async () => {
    const real = path.join(root, 'real-backups');
    fs.renameSync(backups, real);
    fs.symlinkSync(real, backups);
    const listed = await request(server.server).get('/api/config/backups');
    expect(listed.body.copies).toEqual([]);
    expect((await request(server.server).delete(`/api/config/backups/${OLDER}`)).status).toBe(404);
    const moved = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: inside });
    expect(moved.status).toBe(404);
    expect(fs.existsSync(path.join(real, OLDER))).toBe(true);
    expect(fs.readdirSync(inside)).toEqual([]);
  });

  it('refuses the data folder itself and any folder inside it', async () => {
    const inData = path.join(home, 'kept-aside');
    fs.mkdirSync(inData);
    for (const destination of [home, inData]) {
      const res = await request(server.server)
        .patch(`/api/config/backups/${OLDER}`)
        .send({ destination });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    }
    expect(fs.readdirSync(inData)).toEqual([]);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('follows a link to a folder inside the boundary, and writes to the real folder', async () => {
    const link = path.join(root, 'boundary', 'link-to-saved');
    fs.symlinkSync(inside, link);
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: link });
    expect(res.status).toBe(200);
    expect(res.body.destinationPath).toBe(path.join(inside, OLDER));
    expect(fs.existsSync(path.join(inside, OLDER))).toBe(true);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(false);
  });

  it('refuses a link that points into the data folder', async () => {
    const inData = path.join(home, 'kept-aside');
    fs.mkdirSync(inData);
    const link = path.join(root, 'boundary', 'link-into-data');
    fs.symlinkSync(inData, link);
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: link });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(fs.readdirSync(inData)).toEqual([]);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('accepts a folder on an external drive, outside the boundary', async () => {
    const drive = path.join(volumes, 'Backup Drive', 'dorkos');
    fs.mkdirSync(drive, { recursive: true });
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: drive });
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(drive, OLDER))).toBe(true);
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(false);
  });

  it('refuses the volumes folder itself, the filesystem root and system folders', async () => {
    for (const destination of [volumes, '/', '/etc']) {
      const res = await request(server.server)
        .patch(`/api/config/backups/${OLDER}`)
        .send({ destination });
      expect(res.status, destination).toBe(400);
      expect(res.body.code, destination).toBe('invalid_request');
    }
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('refuses a drive entry that is a link back to the system disk', async () => {
    // macOS lists the start-up disk under /Volumes as a link to `/`.
    fs.symlinkSync('/', path.join(volumes, 'Macintosh HD'));
    const res = await request(server.server)
      .patch(`/api/config/backups/${OLDER}`)
      .send({ destination: path.join(volumes, 'Macintosh HD') });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(fs.existsSync(path.join(backups, OLDER))).toBe(true);
  });

  it('keeps the original when the copy fails its check', async () => {
    fs.writeFileSync(path.join(backups, 'dork-20260904-daily.db'), 'not a database at all');
    const res = await request(server.server)
      .patch('/api/config/backups/dork-20260904-daily.db')
      .send({ destination: inside });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('conflict');
    expect(fs.existsSync(path.join(backups, 'dork-20260904-daily.db'))).toBe(true);
    expect(fs.readdirSync(inside)).toEqual([]);
  });
});

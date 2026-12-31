/**
 * The record `dorkos config`, `dorkos init` and `dorkos telemetry` leave, run through the real
 * config store and a real database in a temp data directory.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { activityEvents, auditEvents, createDb, runMigrations } from '@dorkos/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfigManager } from '../../server/services/core/config-manager.js';
import { addPendingSettingsRecords } from '../../../../apps/server/src/lib/command-line/pending-settings-records.js';
import { AgentIdentityService } from '../../../../apps/server/src/services/core/agent-identity/agent-identity-service.js';
import { AccountIds } from '../../../../apps/server/src/services/record/audit/account-ids.js';
import { AuditLog } from '../../../../apps/server/src/services/record/audit/audit-log.js';
import { handleConfigCommand } from '../config-commands.js';
import { createServerConfigWriter } from '../config-write.js';
import { runInitWizard } from '../init-wizard.js';
import { runTelemetryDispatcher } from '../commands/telemetry/telemetry.js';

const STOP = 'runtimes.defaultTrustStop';
const PENDING = 'pending-settings-records.jsonl';

let home: string;
let store: ReturnType<typeof initConfigManager>;

const dbFile = () => path.join(home, 'dork.db');
const pendingFile = () => path.join(home, PENDING);

/** Use the database for one step, then close it, as another process would. */
async function withDb<T>(use: (db: ReturnType<typeof createDb>) => T | Promise<T>): Promise<T> {
  const db = createDb(dbFile());
  try {
    return await use(db);
  } finally {
    db.$client.close();
  }
}

const accountsOf = (db: ReturnType<typeof createDb>) =>
  new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null });

/** Every audit row, with its JSON columns read. */
const auditRows = () =>
  withDb((db) => {
    expect(new AuditLog(db).verify().ok).toBe(true);
    return db
      .select()
      .from(auditEvents)
      .all()
      .map((row) => ({
        ...row,
        surface: (JSON.parse(row.source) as { surface: string }).surface,
        details: JSON.parse(row.change ?? '[]') as { field: string; after?: unknown }[],
        activityId: (JSON.parse(row.links ?? '{}') as { activityId?: string }).activityId,
      }));
  });
const activityRows = () => withDb((db) => db.select().from(activityEvents).all());
const detail = (row: { details: { field: string; after?: unknown }[] }, field: string) =>
  row.details.find((entry) => entry.field === field)?.after;

const writer = () => createServerConfigWriter(home, 0);
const config = (...args: string[]) => handleConfigCommand(store, args, writer());

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-settings-record-'));
  vi.stubEnv('DORK_HOME', home);
  // A person's terminal, even when the suite itself runs inside an agent's shell.
  vi.stubEnv('DORKOS_AGENT_TOKEN', '');
  vi.stubEnv('DORKOS_SESSION_ID', '');
  store = initConfigManager(home);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('exit');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('with a database', () => {
  beforeEach(() => withDb((db) => runMigrations(db)));

  it('records a full reset from a terminal, naming settings and no values', async () => {
    store.setDot(STOP, 'ask');
    store.setDot('tunnel.authtoken', 'made-up-tunnel-value');
    await config('reset');

    const [row, ...others] = await auditRows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      action: 'config.reset',
      outcome: 'ok',
      surface: 'cli',
      actorId: 'unidentified',
    });
    expect(detail(row!, 'command')).toBe('dorkos config reset');
    expect(detail(row!, 'ranFrom')).toBe('terminal');
    expect(row!.details.map((entry) => entry.field)).toContain('tunnel.authtoken');
    // A full reset keeps an Ask a person set, so the record names it as kept.
    expect(store.getDot(STOP)).toBe('ask');
    expect(detail(row!, 'kept')).toContain(STOP);

    const [line, ...otherLines] = await activityRows();
    expect(otherLines).toEqual([]);
    expect(line).toMatchObject({ id: row!.activityId, category: 'permissions' });
    expect(line!.summary).toContain(STOP);
    expect(line!.actorType).toBe('system');
    expect(JSON.stringify([row, line])).not.toContain('made-up-tunnel-value');
  });

  it('records resets, sets and init from a terminal, one that changed nothing included', async () => {
    store.setDot(STOP, 'ask');
    await config('reset', 'runtimes');
    expect(store.getDot(STOP)).toBe('autonomy');
    await config('reset', 'runtimes');
    await config('set', STOP, 'ask');
    await config('set', STOP, 'autonomy');
    store.setDot('permissions.preset', 'careful');
    await config('reset', 'permissions');
    store.setDot('ui.theme', 'dark');
    await runInitWizard({ yes: true, dorkHome: home, store, writer: writer() });

    const rows = await auditRows();
    expect(rows.map((row) => [row.action, row.outcome, row.surface, row.actorId])).toEqual([
      ['config.reset', 'ok', 'cli', 'unidentified'],
      ['config.reset', 'ok', 'cli', 'unidentified'],
      ['config.changed', 'ok', 'cli', 'unidentified'],
      ['config.changed', 'ok', 'cli', 'unidentified'],
      ['config.reset', 'ok', 'cli', 'unidentified'],
      ['config.initialized', 'ok', 'cli', 'unidentified'],
    ]);
    const fields = rows.map((row) => row.details.map((entry) => entry.field));
    expect(fields[0]).toContain(STOP);
    expect(fields[1]).not.toContain(STOP);
    expect(rows[1]!.summary).toContain('Nothing changed.');
    expect(fields[2]).toEqual([STOP]);
    expect(fields[4]).toContain('permissions.preset');
    expect(fields[5]).toContain('ui.theme');
  });

  it('records turning telemetry on and off from a terminal, naming only what moved', async () => {
    store.setDot('ui.theme', 'dark');
    expect(await runTelemetryDispatcher(home, 'enable', ['--channel', 'heartbeat'])).toBe(0);
    expect(await runTelemetryDispatcher(home, 'disable', [])).toBe(0);

    const rows = await auditRows();
    expect(rows.map((row) => [detail(row, 'command'), detail(row, 'asked')])).toEqual([
      ['dorkos telemetry enable', ['telemetry.heartbeat']],
      ['dorkos telemetry disable', undefined],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ outcome: 'ok', action: 'config.changed' });
      expect(detail(row, 'ranFrom')).toBe('terminal');
      expect(row.details.map((entry) => entry.field)).toContain('telemetry.heartbeat');
      expect(row.summary).not.toContain('Kept as set');
    }
    expect(await activityRows()).toHaveLength(2);
  });

  it('refuses to turn telemetry on in an agent’s shell, and still turns it off', async () => {
    // A person turned everything on first, so turning it off has something to stop.
    expect(await runTelemetryDispatcher(home, 'enable', [])).toBe(0);
    store.setDot('telemetry.usage', false);
    vi.stubEnv('DORKOS_SESSION_ID', 'session-1');
    const flags = () => initConfigManager(home).get('telemetry');
    const before = flags();
    // The stubbed exit throws, which the dispatcher reports as a failure.
    expect(await runTelemetryDispatcher(home, 'enable', [])).toBe(1);
    expect(await runTelemetryDispatcher(home, 'enable', ['--channel', 'usage'])).toBe(1);
    expect(flags()).toEqual(before);
    expect(console.error).toHaveBeenCalledWith(
      "An agent can't run `dorkos telemetry enable`. Ask the person to run it."
    );

    expect(await runTelemetryDispatcher(home, 'status', [])).toBe(0);
    expect(await runTelemetryDispatcher(home, 'disable', [])).toBe(0);
    expect(before).toMatchObject({ install: true, heartbeat: true, errorReporting: true });
    expect(flags()).toMatchObject({
      install: false,
      heartbeat: false,
      usage: false,
      errorReporting: false,
    });
    expect((await auditRows()).map((row) => row.outcome)).toEqual([
      'ok',
      'refused',
      'refused',
      'ok',
    ]);
  });

  it('records what it refused in an agent’s shell, by the agent, and changes nothing', async () => {
    store.setDot(STOP, 'ask');
    store.setDot('permissions.preset', 'careful');
    const token = await withDb((db) =>
      new AgentIdentityService(db).mint({ agentPath: '/projects/foreman', displayName: 'Foreman' })
    );
    vi.stubEnv('DORKOS_AGENT_TOKEN', token);
    const before = store.getAll();

    await expect(config('reset', 'permissions')).rejects.toThrow('exit');
    await expect(config('reset')).rejects.toThrow('exit');
    await expect(config('set', STOP, 'autonomy')).rejects.toThrow('exit');
    await expect(config('edit')).rejects.toThrow('exit');
    await expect(
      runInitWizard({ yes: true, dorkHome: home, store, writer: writer() })
    ).rejects.toThrow('exit');
    expect(store.getAll()).toEqual(before);

    const rows = await auditRows();
    expect(rows.map((row) => [detail(row, 'command'), detail(row, 'asked')])).toEqual([
      ['dorkos config reset', ['permissions']],
      ['dorkos config reset', undefined],
      ['dorkos config set', [STOP]],
      ['dorkos config edit', undefined],
      ['dorkos init --yes', undefined],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ outcome: 'refused', actorKind: 'agent', actorName: 'Foreman' });
      expect(detail(row, 'ranFrom')).toBe('agent-shell');
    }
    expect(await activityRows()).toHaveLength(rows.length);

    // A long name is cut to fit, and the log still verifies (`auditRows` checks).
    const long = Array.from({ length: 8 }, () => '😀'.repeat(23)).join('.');
    await expect(config('reset', long)).rejects.toThrow('exit');
    expect(await auditRows()).toHaveLength(rows.length + 1);

    // A token that ended names nobody.
    await withDb((db) => new AgentIdentityService(db).revoke('/projects/foreman'));
    await expect(config('reset')).rejects.toThrow('exit');
    const all = await auditRows();
    expect(all.at(-1)).toMatchObject({ actorId: 'unidentified', outcome: 'refused' });
    expect(JSON.stringify([all, await activityRows()])).not.toContain(token);
  });
});

describe('when the database cannot take the row', () => {
  it('saves the record for the server, which adds it once and says who reported it', async () => {
    store.setDot('ui.theme', 'dark');
    await config('reset', 'ui');
    await config('set', STOP, 'ask');
    expect(fs.existsSync(dbFile())).toBe(false);
    expect(fs.statSync(pendingFile()).mode & 0o777).toBe(0o600);
    const saved = fs.readFileSync(pendingFile(), 'utf8');
    fs.appendFileSync(pendingFile(), 'not a record\n{"id":1}\n');

    await withDb((db) => {
      runMigrations(db);
      addPendingSettingsRecords(home, db, accountsOf(db));
      expect(fs.existsSync(pendingFile())).toBe(false);
      // The same records again, as after a start that stopped halfway.
      fs.writeFileSync(pendingFile(), saved);
      addPendingSettingsRecords(home, db, accountsOf(db));
    });

    const rows = await auditRows();
    expect(rows.map((row) => row.action)).toEqual(['config.reset', 'config.changed']);
    expect(rows[0]!.details.map((entry) => entry.field)).toContain('ui.theme');
    expect(rows[1]!.details[0]).toEqual({ field: STOP });
    for (const row of rows) expect(detail(row, 'reportedBy')).toBe('command line');
    expect(await activityRows()).toHaveLength(2);
  });

  it('saves the record beside a database with an older schema, and keeps the file until it fits', async () => {
    await withDb(() => {});
    await config('reset', 'ui');
    expect(fs.existsSync(pendingFile())).toBe(true);
    await withDb((db) => {
      addPendingSettingsRecords(home, db, accountsOf(db));
      runMigrations(db);
      addPendingSettingsRecords(home, db, accountsOf(db));
    });
    expect(await auditRows()).toHaveLength(1);
  });

  it('sets a leftover it cannot read aside, and still adds what waits', async () => {
    fs.mkdirSync(path.join(home, 'pending-settings-records.importing.jsonl'));
    await config('reset', 'ui');
    await withDb((db) => {
      runMigrations(db);
      addPendingSettingsRecords(home, db, accountsOf(db));
    });
    expect(await auditRows()).toHaveLength(1);
    expect(fs.readdirSync(home).filter((name) => name.includes('unreadable'))).toHaveLength(1);
  });

  it('warns instead of saving through a link', async () => {
    const elsewhere = path.join(home, 'elsewhere.txt');
    fs.writeFileSync(elsewhere, '');
    fs.symlinkSync(elsewhere, pendingFile());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await config('reset', 'ui');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe('');
  });

  it('warns once and still runs the command when nothing can be written', async () => {
    fs.mkdirSync(pendingFile());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    store.setDot('ui.theme', 'dark');
    await config('reset', 'ui');
    expect(store.getDot('ui.theme')).toBe('system');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

/**
 * The command line's side of the settings record: where one command's record
 * goes, and the scope `dorkos config set` writes under so its change reaches
 * the audit log.
 *
 * The CLI is its own process, with no audit trail wired and possibly no
 * database. It opens the database only when the file is already there, and
 * never migrates it: the server does that, after its snapshot.
 *
 * @module lib/command-line/run-settings-command
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { auditEvents, createDb, type Db } from '@dorkos/db';
import { readInstanceId } from '../instance-id.js';
import {
  AgentIdentityService,
  type AgentIdentity,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { configManager } from '../../services/core/config-manager.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { runWithAuditActor } from '../../services/record/audit/audit-context.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import type { GuardedConfigWriteResult } from '../../services/core/operator/config-write.js';
import { savePendingSettingsRecord } from './pending-settings-records.js';
import {
  buildSettingsRecord,
  writeSettingsRecord,
  type SettingsCommandReport,
  type SettingsRecord,
} from './settings-record.js';

/** Which shell a settings command runs in, and over which data directory. */
export interface CommandShell {
  /** The resolved data directory. */
  dorkHome: string;
  /** Whether an agent's shell or a terminal runs the command. */
  from: SettingsRecord['from'];
  /** The agent token in the shell, if any. Only ever resolved, never stored. */
  token?: string;
}

/** Where a record ended up: in the log, waiting for the server, or nowhere. */
export type SettingsRecordPlace = 'recorded' | 'pending' | 'lost';

/** How long a command waits for another process's write before it gives up. */
const BUSY_TIMEOUT_MS = 2_000;

/** The database as one command uses it, with who ran the command. */
interface CommandDatabase {
  db: Db;
  accounts: AccountIds;
  /** The agent whose token the shell holds, when it still resolves. */
  agent: AgentIdentity | undefined;
}

/** The agent a token names, or `undefined` when it names none that is still active. */
async function resolveAgent(db: Db, token: string | undefined): Promise<AgentIdentity | undefined> {
  if (!token) return undefined;
  try {
    const identity = await new AgentIdentityService(db).resolve(token);
    return identity?.inactive ? undefined : identity;
  } catch {
    // An older database may not have the table; then nobody is named.
    return undefined;
  }
}

/** Open the database for one command, or `undefined` when there is none to use. */
async function openCommandDatabase(shell: CommandShell): Promise<CommandDatabase | undefined> {
  const file = path.join(shell.dorkHome, 'dork.db');
  if (!existsSync(file)) return undefined;
  try {
    const db = createDb(file);
    db.$client.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const accounts = new AccountIds({
      db,
      installId: (await readInstanceId(shell.dorkHome)) ?? 'unknown',
    });
    return { db, accounts, agent: await resolveAgent(db, shell.token) };
  } catch {
    return undefined;
  }
}

/**
 * Record one settings command: in the database when it can be written, else in
 * the pending file. Never throws, so a command never fails for its record.
 *
 * @param shell - Where the command ran.
 * @param report - What it did.
 * @returns Where the record ended up.
 */
export async function recordSettingsCommand(
  shell: CommandShell,
  report: SettingsCommandReport
): Promise<SettingsRecordPlace> {
  const open = await openCommandDatabase(shell);
  try {
    const record = buildSettingsRecord(report, shell.from, open?.agent);
    if (open) {
      try {
        writeSettingsRecord(open.db, open.accounts, record);
        return 'recorded';
      } catch {
        // An older schema, a lock, a read-only disk: the pending file is next.
      }
    }
    savePendingSettingsRecord(shell.dorkHome, record);
    return 'pending';
  } catch {
    return 'lost';
  } finally {
    open?.db.$client.close();
  }
}

/** Whether this process can add audit rows to the database right now. */
function takesAuditRows(db: Db): boolean {
  try {
    db.transaction((tx) => tx.select().from(auditEvents).limit(1).all(), {
      behavior: 'immediate',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Run one `dorkos config set` write with the audit trail wired, so the guarded
 * write records its change exactly as it does on the server. A change the
 * database could not take, and a refusal in an agent's shell, are recorded
 * with {@link recordSettingsCommand}.
 *
 * @param shell - Where the command runs.
 * @param write - The guarded write.
 * @returns The write's own result, and where its record ended up when one was
 *   owed outside the trail.
 */
export async function runRecordedConfigSet(
  shell: CommandShell,
  write: () => GuardedConfigWriteResult
): Promise<{ result: GuardedConfigWriteResult; place?: SettingsRecordPlace }> {
  const before = configManager.getAll();
  let rows = 0;
  let result: GuardedConfigWriteResult;
  const open = await openCommandDatabase(shell);
  try {
    if (open && takesAuditRows(open.db)) {
      const log = new AuditLog(open.db);
      log.observe(() => {
        rows += 1;
      });
      initAuditTrail({ log, accounts: open.accounts });
      const actor = open.accounts.forAgentIdentity(open.agent);
      result = runWithAuditActor({ actor, surface: 'cli' }, write);
    } else {
      result = write();
    }
  } finally {
    resetAuditTrail();
    open?.db.$client.close();
  }

  const command = 'dorkos config set';
  if (!result.ok) {
    if (result.kind !== 'refused' || shell.from !== 'agent-shell') return { result };
    const asked = result.refusal.paths;
    return {
      result,
      place: await recordSettingsCommand(shell, { command, outcome: 'refused', asked }),
    };
  }
  const report: SettingsCommandReport = { command, outcome: 'ok', before, after: result.config };
  const owed = rows === 0 && buildSettingsRecord(report, shell.from, undefined).changed.length > 0;
  return owed ? { result, place: await recordSettingsCommand(shell, report) } : { result };
}

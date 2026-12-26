/**
 * How `dorkos config` writes.
 *
 * Split out of `config-commands.ts` because it is a different job: that file
 * routes subcommands and formats what they print, while this one owns the seam
 * to the server's guarded write.
 *
 * @module config-write
 */
import path from 'path';
// Types only — erased before the bundle, and resolved for tsc by the
// declaration mirror in `packages/cli/server/`.
import type {
  ConfigWriteAuthority,
  GuardedConfigWriteResult,
} from '../server/services/core/operator/config-write.js';
import type {
  CommandShell,
  SettingsRecordPlace,
} from '../server/lib/command-line/run-settings-command.js';
import type { SettingsCommandReport } from '../server/lib/command-line/settings-record.js';
import type { ConfigStore } from './config-commands.js';

/**
 * The refusal code for a permissions key sent through `dorkos config set`, as a
 * literal: the constant lives in the server bundle, which this file only reaches
 * through a specifier esbuild rewrites at bundle time. Pinned by value in `apps/server/src/services/core/operator/__tests__/config-write.test.ts`.
 */
export const USE_PERMISSIONS_API_CODE = 'USE_PERMISSIONS_API';

/**
 * How `dorkos config` reaches the server's config-write code.
 *
 * A seam, not indirection for its own sake: the function it wraps lives in the
 * server bundle, which the CLI reaches through a specifier that only resolves
 * once esbuild has rewritten it (`packages/cli/server/**.d.ts` explains the
 * arrangement). A test running from source cannot resolve it at all, so the
 * dependency is passed in and {@link createServerConfigWriter} builds the
 * production one.
 */
export interface CliConfigWriter {
  /**
   * Write through the same guarded step `PATCH /api/config` uses: the write
   * policy and the audit line.
   *
   * @param patch - The partial config to merge.
   * @param source - How this write should read in the audit line.
   * @param fromAgentShell - Whether an agent's shell runs the command ({@link runsInAgentShell}).
   */
  guarded(
    patch: Record<string, unknown>,
    source: string,
    fromAgentShell: boolean
  ): Promise<GuardedConfigWriteResult>;
  /**
   * Whether an agent's shell may put this key back to its default. A person's
   * terminal never asks.
   *
   * @param key - The dot-path to reset, or undefined for every setting.
   */
  agentMayReset(key: string | undefined): Promise<boolean>;
  /**
   * Leave a settings command's record in the audit log and Activity. Never
   * throws: a command goes ahead even when its record cannot be saved.
   *
   * @param report - What the command did.
   */
  record(report: SettingsCommandReport): Promise<void>;
}

/**
 * Whether this command runs in an agent's shell. Every runtime's turn puts
 * `DORKOS_SESSION_ID` in its shell, and Claude Code and Codex add
 * `DORKOS_AGENT_TOKEN` (`runtime-environment.ts`, the Doe and OpenCode turn
 * environments); a person's own terminal has neither. Such a write is the
 * agent's, not the person's: a raise of how many agent chats run at once is
 * refused and sent to its own action, so a turn that read outside words cannot
 * raise it through its shell (DOR-5752).
 *
 * It stops an agent that runs the command as given. One that strips its own
 * environment, or writes the file, is the login-off residual every local door
 * shares, which Require login closes (`lib/http/person-bar.ts`).
 */
export function runsInAgentShell(): boolean {
  // eslint-disable-next-line no-restricted-syntax -- both are injected into the spawned agent's env by the server, not CLI config
  const { DORKOS_AGENT_TOKEN, DORKOS_SESSION_ID } = process.env;
  return Boolean(DORKOS_AGENT_TOKEN?.trim() || DORKOS_SESSION_ID?.trim());
}

/**
 * What a terminal write adds to the guarded write: who wrote it, and, from an
 * agent's shell, the agent's door. An agent's write says an agent made it, as
 * its `config_patch` tool does, so a display name it saves is shown as an
 * agent's suggestion. That door lowers agent chats at once and
 * never raises it. This process holds no turn record, so the change's row
 * cannot say the turn was marked.
 *
 * @param fromAgentShell - Whether an agent's shell runs the command ({@link runsInAgentShell}).
 * @internal Exported for testing.
 */
export function terminalWriteFields(fromAgentShell: boolean): {
  writer: { kind: 'unattributed' } | { kind: 'agent'; agentName: null };
  agentTurn?: Record<string, never>;
} {
  if (fromAgentShell) return { writer: { kind: 'agent', agentName: null }, agentTurn: {} };
  return {
    // A person's terminal clears every AUTHORITY bar (see {@link terminalAuthority}),
    // and still cannot say who typed the command — a script an agent wrote
    // runs in the same shell. Authority and attribution are different
    // questions, and only the first one the terminal can answer. See
    // `display-name-provenance.ts`.
    writer: { kind: 'unattributed' },
  };
}

/**
 * Whose authority a terminal write carries: the owner's from a person's
 * terminal, an agent's from an agent's shell. So the same settings are a
 * person's here as in the `config_patch` tool: preferences yes, a person's
 * settings no. This picks the write policy and nothing else.
 *
 * @param fromAgentShell - Whether an agent's shell runs the command ({@link runsInAgentShell}).
 * @param authorities - The server's two authorities.
 * @internal Exported for testing.
 */
export function terminalAuthority(
  fromAgentShell: boolean,
  authorities: { person: ConfigWriteAuthority; agent: ConfigWriteAuthority }
): ConfigWriteAuthority {
  return fromAgentShell ? authorities.agent : authorities.person;
}

/**
 * Stop a command that only a person may run when an agent's shell runs it, and
 * record that it was refused.
 *
 * @param command - The command, for the message and the record.
 * @param writer - Where the record goes.
 */
export async function refuseInAgentShell(
  command: SettingsCommandReport['command'],
  writer: Pick<CliConfigWriter, 'record'>
): Promise<void> {
  if (!runsInAgentShell()) return;
  await writer.record({ command, outcome: 'refused' });
  console.error(`An agent can't run \`${command}\`. Ask the person to run it.`);
  process.exit(1);
}

/**
 * Make a change to the settings and record which ones moved. A change that
 * fails partway is recorded as failed, then its error carries on.
 *
 * @param writer - Where the record goes.
 * @param store - The config the change is made to.
 * @param command - The command, and the settings it names.
 * @param change - The change.
 */
export async function recordSettingsChange(
  writer: Pick<CliConfigWriter, 'record'>,
  store: Pick<ConfigStore, 'getAll'>,
  command: Pick<SettingsCommandReport, 'command' | 'asked'>,
  change: () => void
): Promise<void> {
  const before = store.getAll();
  try {
    change();
  } catch (err) {
    let after: unknown;
    try {
      after = store.getAll();
    } catch {
      // The config cannot be read back, so the record names no settings.
    }
    await writer.record({ ...command, outcome: 'failed', before, after });
    throw err;
  }
  await writer.record({ ...command, outcome: 'ok', before, after: store.getAll() });
}

/** Where this command runs, for its record. The token is only ever resolved, never stored. */
function commandShell(dorkHome: string): CommandShell {
  // eslint-disable-next-line no-restricted-syntax -- injected into the spawned agent's env by the server, not CLI config
  const token = process.env.DORKOS_AGENT_TOKEN?.trim();
  return {
    dorkHome,
    from: runsInAgentShell() ? 'agent-shell' : 'terminal',
    ...(token ? { token } : {}),
  };
}

/** Say so, once, when a command's record could be saved nowhere. */
function warnIfLost(place: SettingsRecordPlace | undefined): void {
  if (place === 'lost') console.warn('⚠  DorkOS could not save a record of this command.');
}

/**
 * Point the server's logger at this data directory, so the write about to happen
 * leaves its line in the same `~/.dork/logs/dorkos.log` the server writes to.
 *
 * ## Best-effort, and only on a WRITE (DOR-1247)
 *
 * Both halves are load-bearing, and both are fixes for one defect found in
 * review.
 *
 * **Only on a write.** This used to run for every `dorkos config` subcommand,
 * from inside `openConfigStore`. `initLogger` calls `mkdirSync(logDir)`, so
 * `dorkos config get` — the command somebody runs BECAUSE their install is
 * broken — died with a raw `EACCES` stack on any data directory it could not
 * write to, which is the normal shape of a root-owned `~/.dork` volume in the
 * Docker deployment. A pure read also has no business creating a `logs/`
 * directory as a side effect.
 *
 * **Best-effort.** A log DorkOS cannot open must never be the reason a setting
 * cannot be changed. A failure here degrades to one plain warning and the write
 * goes ahead unrecorded — worse than being recorded, far better than refusing a
 * person their own settings.
 *
 * @param dorkHome - The resolved data directory.
 * @param level - The operator's own `logging.level`, already a number.
 */
async function openAuditLog(dorkHome: string, level: number): Promise<void> {
  const logDir = path.join(dorkHome, 'logs');
  try {
    const { initLogger } = await import('../server/lib/logger.js');
    initLogger({ logDir, level });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(
      `⚠  Could not open the log at ${logDir}, so this change will not be recorded there: ${reason}`
    );
  }
}

/**
 * The production writer: the server's own guarded step, under the identity of
 * whoever runs the command ({@link terminalAuthority}).
 *
 * `LOCAL_OPERATOR_AUTHORITY` carries the reasoning for a person's — briefly,
 * a person at their own terminal is the same trust the app has in the
 * default posture.
 *
 * The specifier is written out in full rather than held in a constant. A dynamic
 * import whose specifier is a VARIABLE is invisible to every mechanism that keeps
 * this working — esbuild cannot rewrite it, tsc cannot resolve it, and
 * `__tests__/server-shims.test.ts` cannot see it — so it would survive the build
 * and only fail at a user's install.
 *
 * @param dorkHome - The resolved data directory, for the audit log.
 * @param logLevel - The operator's own `logging.level` as a number.
 * @returns The writer to hand {@link handleConfigCommand}.
 */
export function createServerConfigWriter(dorkHome: string, logLevel: number): CliConfigWriter {
  return {
    async guarded(patch, source, fromAgentShell) {
      await openAuditLog(dorkHome, logLevel);
      const { applyGuardedConfigWrite, LOCAL_OPERATOR_AUTHORITY, OPERATOR_TOOL_AUTHORITY } =
        await import('../server/services/core/operator/config-write.js');
      const { runRecordedConfigSet } =
        await import('../server/lib/command-line/run-settings-command.js');
      const { result, place } = await runRecordedConfigSet(commandShell(dorkHome), () =>
        applyGuardedConfigWrite({
          patch,
          authority: terminalAuthority(fromAgentShell, {
            person: LOCAL_OPERATOR_AUTHORITY,
            agent: OPERATOR_TOOL_AUTHORITY,
          }),
          source,
          ...terminalWriteFields(fromAgentShell),
        })
      );
      warnIfLost(place);
      return result;
    },
    async agentMayReset(key) {
      const { agentMayResetConfig } =
        await import('../server/services/core/operator/operator-only-refusal.js');
      return agentMayResetConfig(key);
    },
    async record(report) {
      let place: SettingsRecordPlace = 'lost';
      try {
        const { recordSettingsCommand } =
          await import('../server/lib/command-line/run-settings-command.js');
        place = await recordSettingsCommand(commandShell(dorkHome), report);
      } catch {
        // Said below: the command itself goes ahead.
      }
      warnIfLost(place);
    },
  };
}

/**
 * Run a guarded write, and turn a filesystem refusal into one plain line.
 *
 * The guarded write answers "may I, and is this valid" with a typed result, and
 * a refusal from either is already handled by the caller. What it cannot answer
 * is the operating system saying no: `conf` writes through a temp file beside
 * `config.json`, so a data directory that is readable but not writable throws an
 * `EACCES` from deep inside the store and sprayed a stack over the terminal.
 *
 * That is the other half of the same defect the read path had (DOR-1247), and it
 * is reached by exactly the person the read-path warning has just told that
 * saving will not work — so it must not be the one message that is a stack
 * trace.
 *
 * @param writer - The writer to run.
 * @param patch - The partial config to merge.
 * @param source - How the write should read in the audit line.
 * @returns The guarded write's result. Exits the process on a refusal by the
 *   filesystem, which is not something a caller can do anything about.
 */
export async function writeOrExplain(
  writer: CliConfigWriter,
  patch: Record<string, unknown>,
  source: string
): Promise<GuardedConfigWriteResult> {
  try {
    return await writer.guarded(patch, source, runsInAgentShell());
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`DorkOS could not save your settings: ${reason}`);
    console.error('Check that you can write to your DorkOS folder, then try again.');
    process.exit(1);
  }
}

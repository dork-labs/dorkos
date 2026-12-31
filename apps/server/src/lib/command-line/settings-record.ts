/**
 * The record a settings command leaves: `dorkos config reset`, `dorkos init`,
 * `dorkos telemetry enable` and `disable`, and a command refused in an agent's
 * shell.
 *
 * Each command leaves one Activity line and one audit row, linked and written
 * in one transaction. They are written straight to the tables rather than
 * through `ActivityService.emit`, whose copy into the audit log
 * (`record/audit/activity-tee.ts`) would drop where the command ran and which
 * settings moved, and would add a second audit row on the server.
 *
 * ## Names, never values
 *
 * A record holds the NAMES of the settings that changed. The config carries
 * secrets, and a reset touches all of it at once.
 *
 * ## Who ran it
 *
 * The agent, when its token still resolves. Otherwise `unidentified`: a
 * terminal cannot say who typed a command, so the record never says it was the
 * owner.
 *
 * ## When the database cannot take the row
 *
 * The CLI never creates or migrates the database. With none there, or one it
 * cannot write, the record waits in a file for the server's next start
 * (`pending-settings-records.ts`). `run-settings-command.ts` makes that choice.
 *
 * @module lib/command-line/settings-record
 */
import path from 'node:path';
import { activityEvents, eq, type Db } from '@dorkos/db';
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';
import { ulid } from 'ulidx';
import { z } from 'zod';
import type { AgentIdentity } from '../../services/core/agent-identity/agent-identity-service.js';
import { activityActorForIdentity } from '../../services/record/activity/activity-actor.js';
import type { AccountIds } from '../../services/record/audit/account-ids.js';
import { appendAuditRow } from '../../services/record/audit/audit-append.js';
import { redactAuditText, storableText } from '../../services/record/audit/audit-redaction.js';
import { changedConfigLeaves, renderSegment } from '../../services/core/operator/config-patch.js';
import { OPERATOR_ONLY_CONFIG_PATHS } from '../../services/core/operator/config-write-policy.js';
import { isOwnerOnlyAuditField } from '../../services/core/operator/config-write.js';

/** The commands that leave a record, each with the audit action it is recorded as. */
const COMMAND_ACTIONS = {
  'dorkos config reset': 'config.reset',
  'dorkos config set': 'config.changed',
  'dorkos config edit': 'config.edited',
  'dorkos init': 'config.initialized',
  'dorkos init --yes': 'config.initialized',
  'dorkos telemetry enable': 'config.changed',
  'dorkos telemetry disable': 'config.changed',
} as const;

/** A command that leaves a record. */
export type SettingsCommand = keyof typeof COMMAND_ACTIONS;

/** The commands that touch only the telemetry settings, so they never "keep" the rest. */
const TELEMETRY_COMMANDS: ReadonlySet<SettingsCommand> = new Set([
  'dorkos telemetry enable',
  'dorkos telemetry disable',
]);

/** One line of printable text: no control or line-breaking characters. */
const PlainText = z
  .string()
  .min(1)
  .max(4_096)
  .regex(/^[^\p{Cc}\u2028\u2029]*$/u)
  .refine((text) => storableText(text) === text);

/** Characters {@link PlainText} refuses, for a name DorkOS did not write. */
const UNPRINTABLE = /[\p{Cc}\u2028\u2029]/gu;

/** One command's record, as it is written to the database or waits in the pending file. */
export const SettingsRecordSchema = z.object({
  /** The Activity line's id, which is what makes adding a waiting record safe to repeat. */
  id: z.ulid(),
  /** When the command ran. ISO 8601 UTC. */
  at: z.iso.datetime(),
  /** The command. */
  command: z.enum(Object.keys(COMMAND_ACTIONS) as [SettingsCommand, ...SettingsCommand[]]),
  /** Whether it came from an agent's shell or a terminal. */
  from: z.enum(['agent-shell', 'terminal']),
  /** How it came out. */
  outcome: z.enum(['ok', 'failed', 'refused']),
  /** The settings it named; empty for every setting. */
  asked: z.array(PlainText),
  /** The settings that changed. */
  changed: z.array(PlainText),
  /** Settings a reset of everything left as they were, though not at their default. */
  kept: z.array(PlainText),
  /** The agent that ran it, when its token resolved. */
  agent: z
    .object({
      agentPath: PlainText.refine((file) => path.isAbsolute(file)),
      displayName: PlainText,
    })
    .optional(),
});

/** One settings command's record. */
export type SettingsRecord = z.infer<typeof SettingsRecordSchema>;

/** What a settings command did, before its names are cleaned for the record. */
export interface SettingsCommandReport {
  /** The command. */
  command: SettingsCommand;
  /** How it came out. */
  outcome: SettingsRecord['outcome'];
  /** The settings it named, as typed; empty or absent for every setting. */
  asked?: readonly string[];
  /** The stored config before the command. */
  before?: unknown;
  /** The stored config after it. */
  after?: unknown;
}

/** The longest one setting's name may be in a record. */
const MAX_NAME_CHARS = 300;

/** How many settings one summary names before it counts the rest. */
const SUMMARY_NAMES = 8;

/** A setting's name, made safe to store: part of a path can be whatever somebody typed. */
function cleanName(name: string): string {
  const rendered = redactAuditText(name).split('.').map(renderSegment).join('.');
  return rendered.length <= MAX_NAME_CHARS
    ? rendered
    : `${storableText(rendered.slice(0, MAX_NAME_CHARS))}…`;
}

/** An agent's name as one printable line, so its record can wait in the pending file. */
function cleanAgentName(name: string): string {
  const line = storableText(name.slice(0, MAX_NAME_CHARS)).replace(UNPRINTABLE, ' ').trim();
  return line || 'Unnamed agent';
}

/** The names of the settings that differ between two configs. */
function differingNames(before: unknown, after: unknown): string[] {
  return changedConfigLeaves(before, after)
    .map((entry) => entry.field)
    .filter((field) => !field.startsWith('__internal__'));
}

/**
 * Turn what a command did into its record.
 *
 * @param report - What the command did.
 * @param from - Whether an agent's shell or a terminal ran it.
 * @param agent - The agent that ran it, when known.
 * @returns The record, with every name made safe to store.
 */
export function buildSettingsRecord(
  report: SettingsCommandReport,
  from: SettingsRecord['from'],
  agent: AgentIdentity | undefined
): SettingsRecord {
  const asked = report.asked ?? [];
  const changed = differingNames(report.before, report.after);
  const moved = new Set(changed);
  const kept =
    asked.length === 0 && report.outcome === 'ok' && !TELEMETRY_COMMANDS.has(report.command)
      ? differingNames(USER_CONFIG_DEFAULTS, report.after).filter((name) => !moved.has(name))
      : [];
  return {
    id: ulid(),
    at: new Date().toISOString(),
    command: report.command,
    from,
    outcome: report.outcome,
    asked: asked.map(cleanName),
    changed: changed.map(cleanName),
    kept: kept.map(cleanName),
    ...(agent
      ? { agent: { agentPath: agent.agentPath, displayName: cleanAgentName(agent.displayName) } }
      : {}),
  };
}

/** Whether a setting is one only a person may change, so a summary names it first. */
function isPersonSetting(name: string): boolean {
  return OPERATOR_ONLY_CONFIG_PATHS.some((held) => name === held || name.startsWith(`${held}.`));
}

/** Names for a summary: a person's settings first, then a count of what is left out. */
function listNames(names: readonly string[]): string {
  const ordered = [
    ...names.filter(isPersonSetting),
    ...names.filter((name) => !isPersonSetting(name)),
  ];
  const shown = ordered.slice(0, SUMMARY_NAMES).join(', ');
  const rest = ordered.length - SUMMARY_NAMES;
  return rest > 0 ? `${shown}, and ${rest} more` : shown;
}

/** The one line Activity and the audit log show for a record. */
function summarize(record: SettingsRecord, fromFile: boolean): string {
  const command = [record.command, ...record.asked].join(' ');
  const where = record.from === 'agent-shell' ? "an agent's shell" : 'a terminal';
  const parts: string[] = [];
  if (record.outcome === 'refused') parts.push(`Refused ${command} in ${where}.`);
  else if (record.outcome === 'failed') parts.push(`${command} did not finish in ${where}.`);
  else parts.push(`Ran ${command} in ${where}.`);
  const changed = record.changed.filter((name) => !isOwnerOnlyAuditField(name));
  const kept = record.kept.filter((name) => !isOwnerOnlyAuditField(name));
  if (changed.length > 0) parts.push(`Changed: ${listNames(changed)}.`);
  else if (record.changed.length === 0 && record.outcome !== 'failed') {
    parts.push('Nothing changed.');
  }
  if (kept.length > 0) parts.push(`Kept as set: ${listNames(kept)}.`);
  if (fromFile) parts.push('Reported by the command line.');
  return redactAuditText(parts.join(' '));
}

/** The audit row's details: each changed setting by name, then the facts of the command. */
function auditDetails(record: SettingsRecord, fromFile: boolean): AuditChange[] {
  return [
    ...record.changed.map((field) => ({ field })),
    { field: 'command', after: record.command },
    { field: 'ranFrom', after: record.from },
    ...(record.asked.length > 0 ? [{ field: 'asked', after: record.asked }] : []),
    ...(record.kept.length > 0 ? [{ field: 'kept', after: record.kept }] : []),
    ...(fromFile ? [{ field: 'reportedBy', after: 'command line' }] : []),
  ];
}

/**
 * Write one record: its Activity line and its audit row, together or not at
 * all. A record already in the database is left alone.
 *
 * @param db - The database.
 * @param accounts - The account-id resolver.
 * @param record - The record.
 * @param fromFile - Whether the record waited in the pending file, which marks it so.
 * @throws {Error} When the database cannot take the rows.
 */
export function writeSettingsRecord(
  db: Db,
  accounts: Pick<AccountIds, 'forAgentIdentity'>,
  record: SettingsRecord,
  fromFile = false
): void {
  const summary = summarize(record, fromFile);
  const ownerOnly = [...record.changed, ...record.kept].some(isOwnerOnlyAuditField);
  const named = (names: string[]) => names.filter((name) => !isOwnerOnlyAuditField(name));
  db.transaction(
    (tx) => {
      const present = tx
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(eq(activityEvents.id, record.id))
        .get();
      if (present) return;
      const who = activityActorForIdentity(
        record.agent ? { ...record.agent, createdAt: record.at } : undefined
      );
      tx.insert(activityEvents)
        .values({
          id: record.id,
          occurredAt: record.at,
          createdAt: new Date().toISOString(),
          actorType: who.actorType,
          actorId: who.actorId ?? null,
          actorLabel: who.actorLabel,
          category: 'permissions',
          eventType: COMMAND_ACTIONS[record.command],
          resourceType: 'config',
          resourceId: 'config.json',
          resourceLabel: 'Settings',
          summary,
          linkPath: null,
          metadata: JSON.stringify({
            command: record.command,
            ranFrom: record.from,
            outcome: record.outcome,
            asked: record.asked,
            changed: named(record.changed),
            kept: named(record.kept),
            ...(fromFile ? { reportedBy: 'command line' } : {}),
          }),
        })
        .run();
      appendAuditRow(tx, {
        at: record.at,
        actor: accounts.forAgentIdentity(record.agent),
        source: { surface: 'cli' },
        action: COMMAND_ACTIONS[record.command],
        operation: 'modify',
        target: { type: 'config', id: 'config.json', name: 'Settings' },
        outcome: record.outcome,
        change: auditDetails(record, fromFile),
        links: { activityId: record.id },
        summary,
        ...(ownerOnly ? { visibility: 'admins' as const } : {}),
      });
    },
    { behavior: 'immediate' }
  );
}

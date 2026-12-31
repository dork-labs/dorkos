/**
 * An agent computer's half of what it notices outside any run (step W20 S4a):
 * an agent's own folder changed, a launch at Full loaded settings nobody
 * approved, the Full preset let an installed package's commands run or held
 * them back, a Codex home holds a Claude account, or a pause held a trigger
 * back. Each goes
 * home as a record of its own that needs no run, and its home finds the agent
 * and writes every word (`runs/records/setup-lines.ts`).
 *
 * The first three answer whether the record was saved here to go home, never more: the
 * look, the launch or the projection that found it tries again when it was not, so nothing
 * is kept in memory for them. The last two are noticed once, so one that could
 * not be saved is kept until it can be (`session-relay/wire-clients/outbox/kept-until-taken.ts`).
 *
 * @module services/core/record-producer/setup-records
 */
import path from 'node:path';
import {
  recordCount,
  SETUP_FILES_MAX,
  shownSetupFile,
  type ComputerRecord,
  type ComputerRecordOf,
  type FullLoadPart,
} from '@dorkos/shared/computer-records';
import type { PackageHooksAtFull } from '@dorkos/shared/space-turn-port';
import { recordProducer, THIS_COMPUTER, type NoticeWarn } from './record-producer.js';

/** The producers, declared as this module loads so boot's check sees them (R4). */
const OWN_FOLDER = 'own-folder-changes';
const PACKAGE_HOOKS = 'package-hooks';
const reportOwnFolder = recordProducer(OWN_FOLDER, ['own_folder_changed']);
const reportPackage = recordProducer(PACKAGE_HOOKS, ['package_hooks']);
const FULL_LOADS = 'full-loads';
const reportFullLoad = recordProducer(FULL_LOADS, ['full_load']);
const reportCodexFolder = recordProducer('codex-folder', ['codex_folder_nested']);
const reportTrigger = recordProducer('held-triggers', ['turn_held']);
const reportReload = recordProducer('plugin-reloads', ['plugin_reloaded']);

/** The computer itself, as these records' schema names it. */
const BY_THIS_COMPUTER = {
  kind: 'runtime',
  runtime: 'dorkos',
} as const satisfies typeof THIS_COMPUTER;

/** The most characters of a package's name, and of a folder's, a record carries. */
const NAME_MAX = 200;

/** One change to an agent's own folder, as the watch hands it over. */
export interface OwnFolderChange {
  /** The agent's home. */
  agentPath: string;
  /** The chat it was found in; none when nobody saw who made it. */
  sessionId?: string;
  /** How it was found, and every changed path, relative to the home. */
  finding: { kind: ComputerRecordOf<'own_folder_changed'>['found']; changed: readonly string[] };
}

/** What a launch at Full loaded, as the launch hands it over. */
interface FullLoad {
  actionId: ComputerRecordOf<'full_load'>['actionId'];
  parts: readonly FullLoadPart[];
  /** The repository folder's own name. */
  folder?: string;
  /** The home of the agent it launched for. */
  agentPath?: string;
}

/** A trigger a pause held back, as the computer's pause hands it over. */
interface HeldTrigger {
  via: ComputerRecordOf<'turn_held'>['via'];
  sessionId: string;
  runId?: string;
  runtime?: string;
}

/** A plugin reload that cost a chat something, as the runtime hands it over. */
interface PluginReload {
  sessionId: string;
  deferred: boolean;
  heldMs: number;
  release: ComputerRecordOf<'plugin_reloaded'>['release'];
  contextTokens: number | undefined;
  impact: {
    mcpServersAdded: readonly string[];
    mcpServersRemoved: readonly string[];
    lspToolChange: ComputerRecordOf<'plugin_reloaded'>['lspToolChange'];
  };
}

/** Hand one record over and say whether it was saved. */
function saved(
  report: (record: ComputerRecord) => void,
  record: ComputerRecord,
  producer: string,
  warn: NoticeWarn
): boolean {
  try {
    report(record);
    return true;
  } catch (error) {
    // The name only: a failed query's own text lists the values it was given.
    warn('[record-producer] a record was not saved; it is tried again', {
      producer,
      kind: record.kind,
      error: error instanceof Error ? error.name : 'unknown error',
    });
    return false;
  }
}

/**
 * The writer of an agent's changes to its own folder, on an agent computer.
 *
 * @param agentAt - The agent whose home a folder is, by this computer's synced facts.
 * @param warn - Where a record that was not saved is said.
 * @param now - The computer's clock.
 * @returns Whether the change was saved here to go home.
 */
export function ownFolderChangesHome(
  agentAt: (home: string) => Promise<string | undefined>,
  warn: NoticeWarn,
  now: () => number = Date.now
): (change: OwnFolderChange) => Promise<boolean> {
  return async ({ agentPath, sessionId, finding }) => {
    const agentId = await agentAt(agentPath);
    // A name that may not be shown is left out and still counted.
    const files = finding.changed.flatMap((name) => shownSetupFile(name) ?? []);
    return saved(
      reportOwnFolder,
      {
        kind: 'own_folder_changed',
        actor: BY_THIS_COMPUTER,
        at: now(),
        ...(sessionId !== undefined ? { chatId: sessionId } : {}),
        ...(agentId !== undefined ? { agentId } : {}),
        found: finding.kind,
        files: files.slice(0, SETUP_FILES_MAX),
        count: recordCount(finding.changed.length),
      },
      OWN_FOLDER,
      warn
    );
  };
}

/**
 * The writer of what a launch at Full loaded, on an agent computer.
 *
 * @param agentAt - The agent whose home a folder is, by this computer's synced facts.
 * @param warn - Where a record that was not saved is said.
 * @param now - The computer's clock.
 * @returns Whether the line was saved here to go home.
 */
export function fullLoadsHome(
  agentAt: (home: string) => Promise<string | undefined>,
  warn: NoticeWarn,
  now: () => number = Date.now
): (load: FullLoad) => Promise<boolean> {
  return async ({ actionId, parts, folder, agentPath }) => {
    const agentId = agentPath === undefined ? undefined : await agentAt(agentPath);
    return saved(
      reportFullLoad,
      {
        kind: 'full_load',
        actor: BY_THIS_COMPUTER,
        at: now(),
        ...(agentId !== undefined ? { agentId } : {}),
        actionId,
        parts: [...parts],
        ...(folder !== undefined
          ? { folder: path.basename(folder).slice(0, NAME_MAX) || '/' }
          : {}),
      },
      FULL_LOADS,
      warn
    );
  };
}

/**
 * The receiver of a Codex home that holds a Claude account, on an agent computer.
 *
 * @param now - The computer's clock.
 * @returns Report it; its home writes the sentence.
 */
export function codexFolderHome(now: () => number = Date.now): () => void {
  return () =>
    reportCodexFolder({ kind: 'codex_folder_nested', actor: BY_THIS_COMPUTER, at: now() });
}

/**
 * The port's `recordPackageHooks`, on an agent computer.
 *
 * @param warn - Where a record that was not saved is said.
 * @param now - The computer's clock.
 * @returns Whether the package's line was saved here to go home.
 */
export function packageHooksHome(
  warn: NoticeWarn,
  now: () => number = Date.now
): (hooks: PackageHooksAtFull) => boolean {
  return (hooks) =>
    saved(
      reportPackage,
      {
        kind: 'package_hooks',
        actor: BY_THIS_COMPUTER,
        at: now(),
        packageName: hooks.packageName.slice(0, NAME_MAX) || 'unnamed',
        // Its last segment is all its home shows, so the rest of the path is never sent.
        folder: path.basename(hooks.projectPath).slice(0, NAME_MAX) || '/',
        count: recordCount(hooks.count),
        outcome: !hooks.withheld
          ? 'allowed'
          : hooks.unpinnable
            ? 'held_back_unpinnable'
            : 'held_back',
        ...(hooks.moreChanges !== undefined ? { moreChanges: recordCount(hooks.moreChanges) } : {}),
      },
      PACKAGE_HOOKS,
      warn
    );
}

/**
 * The receiver of a trigger this computer's pause held back. The record says
 * what was held and where, never whose it was: its home stamps the agent.
 *
 * @param now - The computer's clock.
 * @returns Report one held trigger.
 */
export function heldTriggersHome(now: () => number = Date.now): (held: HeldTrigger) => void {
  return ({ via, sessionId, runId, runtime }) =>
    reportTrigger({
      kind: 'turn_held',
      actor: { kind: 'runtime', runtime: runtime ?? BY_THIS_COMPUTER.runtime },
      at: now(),
      via,
      chatId: sessionId,
      ...(runId !== undefined ? { runId } : {}),
    });
}

/** A size or a wait as a record carries it: whole, and never below zero. */
const whole = (value: number) => Math.max(0, Math.round(value));

/**
 * The receiver of a plugin reload that cost a chat something, on an agent computer. It counts the
 * servers that came and went and never names one.
 *
 * @param warn - Where a reload that could not be reported is said.
 * @param now - The computer's clock.
 * @returns Report one reload; never throws, since a timer may call it.
 */
export function pluginReloadsHome(
  warn: NoticeWarn,
  now: () => number = Date.now
): (reload: PluginReload) => void {
  return ({ sessionId, deferred, heldMs, release, contextTokens, impact }) =>
    void saved(
      reportReload,
      {
        kind: 'plugin_reloaded',
        actor: BY_THIS_COMPUTER,
        at: now(),
        chatId: sessionId,
        deferred,
        heldMs: whole(heldMs),
        ...(release !== undefined ? { release } : {}),
        ...(contextTokens !== undefined ? { contextTokens: whole(contextTokens) } : {}),
        mcpServersAdded: recordCount(impact.mcpServersAdded.length),
        mcpServersRemoved: recordCount(impact.mcpServersRemoved.length),
        lspToolChange: impact.lspToolChange,
      },
      'plugin-reloads',
      warn
    );
}

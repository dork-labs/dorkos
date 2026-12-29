/**
 * Everything outside the database that may name an agent by id, and what the
 * fold does with each (DOR-5604).
 *
 * The rule, from Security: a permission or a "still pending" moves with the
 * agent or fails closed, and nothing a fold touches ever widens. History stays
 * as written. {@link AGENT_ID_STORES} classifies every JSON file name the
 * server's source writes or reads, and {@link AGENT_ID_CONFIG_KEYS} every
 * `config.json` key whose description says it holds agent ids; a census test
 * fails when a new one is in neither list.
 *
 * Each mover reads what is on disk first, so running it again does nothing, and
 * throws when it cannot read or write, so the fold is tried again next boot.
 * A store marked `permission` is one whose loss would WIDEN the agent: when its
 * move fails, the boot step holds the agent pending in memory for this run. A
 * failed move anywhere else can only narrow, so it is logged and retried. A
 * store marked `grants` gives the agent something; with no install id to check
 * a fold against, it moves only on a fold its own folder backs (DOR-5632, P3).
 * A move not checked against the install id is carry-only for every store that
 * limits the agent: the entry is copied under the new id and the old one kept.
 * An install-id or own-folder fold may move a grant outright.
 *
 * @module startup/steps/boot-upgrades/agent-id-fold/stores
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { ExtensionSecretStore } from '../../../../lib/secret-store/extension-secrets.js';
import { BROWSER_PROFILES_FOLDER } from '../../../../services/session/local-browser/profile-folders.js';
import { ownProfileId } from './browser-grants.js';
import type { AgentIdDiskContext, FoldedAgentId } from './types.js';

/** What happens to one store when an agent's id is folded. */
type StoreOutcome = 'moved' | 'kept' | 'not keyed by agent id';

/** A mover: puts one store right for one fold, or throws. */
type Mover = (ctx: AgentIdDiskContext, fold: FoldedAgentId) => Promise<void>;

/** One store and what the fold does with it. */
export interface AgentIdStore {
  readonly outcome: StoreOutcome;
  readonly why: string;
  /** For `moved`: the move. */
  readonly move?: Mover;
  /** Its loss would widen the agent: when its move fails, the agent is held in memory. */
  readonly permission?: boolean;
  /**
   * It grants the agent something (a grant, a secret, an approval, its mail or
   * chats): moved only on a fold the install id or its own folder backs
   * (DOR-5632, P3), where its mover may move outright.
   */
  readonly grants?: boolean;
}

/** Read a JSON file, `undefined` when it is absent; any other failure throws. */
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Swap a key of `record`, keeping a value already under the new id. A
 * carry-only move adds the new key and keeps the old one.
 */
function moveKey(record: Record<string, unknown>, fold: FoldedAgentId): boolean {
  if (!(fold.oldId in record)) return false;
  const value = record[fold.oldId];
  if (fold.carryOnly) {
    if (fold.newId in record) return false;
    record[fold.newId] = value;
    return true;
  }
  delete record[fold.oldId];
  if (!(fold.newId in record)) record[fold.newId] = value;
  return true;
}

/**
 * Swap every element equal to the old id in a list, keeping each once. A
 * carry-only move adds the new id and keeps the old one.
 */
function moveInList(list: unknown[], fold: FoldedAgentId): unknown[] | undefined {
  if (!list.includes(fold.oldId)) return undefined;
  if (fold.carryOnly) return list.includes(fold.newId) ? undefined : [...list, fold.newId];
  return [...new Set(list.map((item) => (item === fold.oldId ? fold.newId : item)))];
}

/** A file holding an object keyed by agent id, at `at` inside it (the top when empty). */
function keyedFile(relative: string[], at: string[] = [], mode?: number): Mover {
  return async (ctx, fold) => {
    const file = path.join(ctx.dorkHome, ...relative);
    const raw = await readJson(file);
    if (raw === undefined) return;
    let target: unknown = raw;
    for (const key of at) target = isRecord(target) ? target[key] : undefined;
    if (!isRecord(target)) throw new Error(`${file} is not the shape it should be`);
    if (moveKey(target, fold)) await writeFileAtomic(file, JSON.stringify(raw, null, 2), { mode });
  };
}

/** The relay's subject for an agent ends in its id: the last token, nothing else, is swapped. */
function foldedSubject(subject: string, fold: FoldedAgentId): string {
  return subject.startsWith('relay.agent.') && subject.endsWith(`.${fold.oldId}`)
    ? subject.slice(0, subject.length - fold.oldId.length) + fold.newId
    : subject;
}

const moveMailboxes: Mover = async (ctx, fold) => {
  const mailboxes = path.join(ctx.relayDir, 'mailboxes');
  let names: string[];
  try {
    names = await fs.readdir(mailboxes);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  for (const name of names) {
    const target = foldedSubject(name, fold);
    if (target === name) continue;
    for (const sub of ['tmp', 'new', 'cur', 'failed']) {
      let files: string[];
      try {
        files = await fs.readdir(path.join(mailboxes, name, sub));
      } catch (err) {
        // Only a folder that is not there is skipped: any other failure keeps
        // the old mailbox, mail and all, for the next start.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      await fs.mkdir(path.join(mailboxes, target, sub), { recursive: true, mode: 0o700 });
      for (const file of files) {
        await fs.rename(
          path.join(mailboxes, name, sub, file),
          path.join(mailboxes, target, sub, file)
        );
      }
    }
    // The mailbox's recorded owner moves with it, so ownership is not reset (N1).
    const owner = path.join(mailboxes, name, '.owner');
    const targetOwner = path.join(mailboxes, target, '.owner');
    try {
      await fs.copyFile(owner, targetOwner, fs.constants.COPYFILE_EXCL);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'EEXIST') throw err;
    }
    await fs.rm(path.join(mailboxes, name), { recursive: true, force: true });
  }
};

const moveAccessRules: Mover = async (ctx, fold) => {
  const file = path.join(ctx.relayDir, 'access-rules.json');
  const rules = await readJson(file);
  if (rules === undefined) return;
  if (!Array.isArray(rules)) throw new Error(`${file} is not a list of rules`);
  let changed = false;
  const next = rules.map((rule: unknown) => {
    if (!isRecord(rule)) return rule;
    const from = typeof rule.from === 'string' ? foldedSubject(rule.from, fold) : rule.from;
    const to = typeof rule.to === 'string' ? foldedSubject(rule.to, fold) : rule.to;
    if (from === rule.from && to === rule.to) return rule;
    changed = true;
    return { ...rule, from, to };
  });
  if (changed) await writeFileAtomic(file, JSON.stringify(next, null, 2));
};

const moveRelaySessions: Mover = async (ctx, fold) => {
  const file = path.join(ctx.relayDir, 'agent-sessions.json');
  const raw = await readJson(file);
  if (raw === undefined) return;
  if (!isRecord(raw)) throw new Error(`${file} is not a record`);
  if (moveKey(raw, fold)) await writeFileAtomic(file, JSON.stringify(raw, null, 2));
};

const moveBindings: Mover = async (ctx, fold) => {
  const file = path.join(ctx.relayDir, 'bindings.json');
  const raw = await readJson(file);
  if (raw === undefined) return;
  if (!isRecord(raw) || !Array.isArray(raw.bindings)) throw new Error(`${file} has no bindings`);
  let changed = false;
  const bindings = raw.bindings.map((binding: unknown) => {
    if (!isRecord(binding) || binding.agentId !== fold.oldId) return binding;
    changed = true;
    return { ...binding, agentId: fold.newId };
  });
  if (changed) await writeFileAtomic(file, JSON.stringify({ ...raw, bindings }, null, 2));
};

const movePendingArrivals: Mover = async (ctx, fold) => {
  const file = path.join(ctx.dorkHome, 'permissions', 'pending-arrivals.json');
  const raw = await readJson(file);
  if (raw === undefined) return;
  if (!Array.isArray(raw)) throw new Error(`${file} is not a list`);
  const next = moveInList(raw, fold);
  if (next) await writeFileAtomic(file, JSON.stringify(next));
};

const moveDeclaredReaders: Mover = async (ctx, fold) => {
  const file = path.join(ctx.dorkHome, 'permissions', 'declared-outside-readers.json');
  const raw = await readJson(file);
  if (raw === undefined) return;
  if (!isRecord(raw) || !isRecord(raw.agents)) throw new Error(`${file} has no agents`);
  let changed = moveKey(raw.agents, fold);
  // A task is also kept by its agent and name, `JSON.stringify([agentId, name])`.
  if (isRecord(raw.taskNames)) {
    for (const key of Object.keys(raw.taskNames)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed) || parsed[0] !== fold.oldId) continue;
      const moved = JSON.stringify([fold.newId, parsed[1]]);
      if (fold.carryOnly && moved in raw.taskNames) continue;
      raw.taskNames[moved] = raw.taskNames[key];
      if (!fold.carryOnly) delete raw.taskNames[key];
      changed = true;
    }
  }
  if (changed) await writeFileAtomic(file, JSON.stringify(raw));
};

const moveAgentDms: Mover = async (ctx, fold) => {
  const file = path.join(ctx.dorkHome, 'communities', 'remote', 'agent-dms.json');
  const raw = await readJson(file);
  if (raw === undefined) return;
  if (!isRecord(raw)) throw new Error(`${file} is not a record`);
  let changed = false;
  for (const [key, list] of Object.entries(raw)) {
    const next = Array.isArray(list) ? moveInList(list, fold) : undefined;
    if (!next) continue;
    raw[key] = [...next].sort();
    changed = true;
  }
  if (changed) await writeFileAtomic(file, JSON.stringify(raw), { mode: 0o600 });
};

/** The encrypted MCP sign-ins, keyed `<agentId>:<server>:<kind>`. */
const moveMcpSignIns: Mover = async (ctx, fold) => {
  const store = new ExtensionSecretStore('mcp-oauth', ctx.dorkHome);
  for (const key of await store.keys()) {
    if (!key.startsWith(`${fold.oldId}:`)) continue;
    const value = await store.get(key);
    const moved = `${fold.newId}:${key.slice(fold.oldId.length + 1)}`;
    if (value !== null && !(await store.has(moved))) await store.set(moved, value);
    await store.delete(key);
  }
};

const moveOwnBrowserFolder: Mover = async (ctx, fold) => {
  const root = path.join(ctx.dorkHome, BROWSER_PROFILES_FOLDER);
  const from = path.join(root, ownProfileId(fold.oldId));
  const to = path.join(root, ownProfileId(fold.newId));
  try {
    await fs.access(from);
  } catch {
    return;
  }
  let there: string[] | undefined;
  try {
    there = await fs.readdir(to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  // A folder made empty under the new id after an earlier move failed holds
  // nothing to lose (N-b); one with anything in it is left, never merged.
  if (there !== undefined && there.length > 0) return;
  if (there !== undefined) await fs.rmdir(to);
  await fs.rename(from, to);
};

/** A `config.json` list of agent ids, or of `<agentId>@...` entries. */
function moveEntries(list: unknown, fold: FoldedAgentId): unknown[] | undefined {
  if (!Array.isArray(list)) return undefined;
  let changed = false;
  const next = list.map((item) => {
    if (item === fold.oldId) {
      changed = true;
      return fold.newId;
    }
    if (typeof item === 'string' && item.startsWith(`${fold.oldId}@`)) {
      changed = true;
      return fold.newId + item.slice(fold.oldId.length);
    }
    return item;
  });
  return changed ? [...new Set(next)] : undefined;
}

/** How a config leaf holds agent ids. */
type ConfigLeaf = 'list' | 'by-extension' | 'record';

/**
 * Each `config.json` leaf that holds agent ids, and its shape.
 *
 * @internal Exported for testing.
 */
export const AGENT_ID_CONFIG_LEAVES: Readonly<Record<string, ConfigLeaf>> = {
  'cloud.credits.agents': 'list',
  'extensions.forwardAgents': 'by-extension',
  'harness.approvedFolderConfig': 'list',
  'harness.refusedFolderConfig': 'list',
  'harness.approvedFolderConfigParts': 'record',
  'permissions.approvedFolderAllows': 'list',
  'permissions.refusedFolderAllows': 'list',
  'permissions.approvedFolderAllowRules': 'record',
};

/**
 * The `config.json` leaves that hold agent ids (see {@link AGENT_ID_CONFIG_KEYS}),
 * moved one leaf at a time through the config manager.
 */
const moveConfig: Mover = async (ctx, fold) => {
  for (const [key, shape] of Object.entries(AGENT_ID_CONFIG_LEAVES)) {
    const value = ctx.config.getDot(key);
    let next: unknown;
    if (shape === 'list') {
      next = moveEntries(value, fold);
    } else if (shape === 'record' && isRecord(value)) {
      const record = { ...value };
      next = moveKey(record, fold) ? record : undefined;
    } else if (shape === 'by-extension' && isRecord(value)) {
      let changed = false;
      const record: Record<string, unknown> = {};
      for (const [extensionId, list] of Object.entries(value)) {
        const moved = moveEntries(list, fold);
        record[extensionId] = moved ?? list;
        changed ||= moved !== undefined;
      }
      next = changed ? record : undefined;
    }
    if (next !== undefined) ctx.config.setDot(key, next);
  }
};

const NOT_KEYED = 'not keyed by agent id' as const;
const notKeyed = (why: string): AgentIdStore => ({ outcome: NOT_KEYED, why });
const moved = (
  why: string,
  move: Mover,
  flags: { permission?: true; grants?: true } = {}
): AgentIdStore => ({ outcome: 'moved', why, move, ...flags });
/** A store that grants the agent something (P3). */
const GRANTS = { grants: true } as const;
/** A store whose loss would widen the agent. */
const PERMISSION = { permission: true } as const;

/**
 * Every JSON file name the server's source names, by what the fold does with it.
 * Directories that name an agent by id are listed by a `<...>` key.
 *
 * @internal Exported for testing.
 */
export const AGENT_ID_STORES: Readonly<Record<string, AgentIdStore>> = {
  // Moved with the agent.
  'agent.json': {
    outcome: 'moved',
    why: "written back with the folded id, and other agents' reportsTo/createdBy patched (by the fold step itself)",
  },
  'relay/mailboxes/<subject>': moved(
    'mail moves to the folded subject, owner kept',
    moveMailboxes,
    GRANTS
  ),
  // Its allow rules grant, and its deny rules read through the fold meanwhile.
  'relay/access-rules.json': moved(
    'rules naming the old subject point at the folded one',
    moveAccessRules,
    { ...PERMISSION, ...GRANTS }
  ),
  'agent-sessions.json': moved("the agent's Relay session moves", moveRelaySessions, GRANTS),
  'bindings.json': moved(
    'chat bindings naming the old id point at the folded one',
    moveBindings,
    GRANTS
  ),
  // A floor can loosen an agent past the defaults: it moves only on a trusted
  // fold, and reads through any other one at no looser than the defaults.
  'person-set-agent-permissions.json': moved(
    "a person's floor for the agent's settings",
    keyedFile(['permissions', 'person-set-agent-permissions.json'], ['agents']),
    { ...PERMISSION, ...GRANTS }
  ),
  'pending-arrivals.json': moved(
    'an agent still waiting for its screen stays waiting',
    movePendingArrivals,
    PERMISSION
  ),
  'observed-agent-permissions.json': moved(
    'the last-seen settings an outside edit is told against; read through the fold meanwhile',
    keyedFile(['permissions', 'observed-agent-permissions.json'])
  ),
  'observed-agent-execution.json': moved(
    'the last-seen execution settings a schedule is held against; read through the fold meanwhile',
    keyedFile(['permissions', 'observed-agent-execution.json'])
  ),
  'declared-outside-readers.json': moved(
    'an agent that said it reads outside text stays marked',
    moveDeclaredReaders,
    PERMISSION
  ),
  'agent-seen-versions.json': moved(
    "what's new the agent has been told",
    keyedFile(['state', 'agent-seen-versions.json'])
  ),
  'agent-dms.json': moved(
    'whether the agent takes direct messages in a space',
    moveAgentDms,
    GRANTS
  ),
  'extension-secrets/mcp-oauth.json': moved(
    "the agent's MCP sign-ins, keyed <agentId>:<server>; a failed move only signs it out",
    moveMcpSignIns,
    GRANTS
  ),
  'browser-profiles/agent-<id>': moved(
    "the agent's own browser profile folder",
    moveOwnBrowserFolder,
    GRANTS
  ),
  'config.json': moved(
    'the keys in AGENT_ID_CONFIG_KEYS; a failed move only asks a person again',
    moveConfig,
    GRANTS
  ),

  // Kept, with the reason.
  'agent-id-folds.json': {
    outcome: 'kept',
    why: "the fold's own record of what it finished, by old id",
  },
  'leases.jsonl': {
    outcome: 'kept',
    why: 'a browser page lease ends when the server stops; history as written',
  },
  'actions.jsonl': { outcome: 'kept', why: "the browser's action audit: history as written" },
  'pages.json': {
    outcome: 'kept',
    why: "the app's half of each published page (DOR-4841): who saved a version is history as written, and a source under an old agent id only fails the next update closed",
  },
  '${agentId}.json': {
    outcome: 'kept',
    why: "an agent computer's synced copy of an agent's facts (W11): named only by a minted id, which a fold never changes",
  },
  '${runId}.json': {
    outcome: 'kept',
    why: "an agent computer's rules copy for one run (W10): write-only, and deleted unread at every boot, so nothing reads an old id from it",
  },
  'owner-made-agents.json': {
    outcome: 'kept',
    why: "which agents the owner made (spec fewer-asks §7.3): creation entries are keyed by minted ids, which a fold never changes; a person's mark may name any id, and a mark left under a folded agent's old id simply stops counting, so it fails closed and the person marks the agent again",
  },

  // Not keyed by agent id.
  '${channel}.json': notKeyed("a release build's channel stamp, read-only"),
  '.claude.json': notKeyed("a runtime's own file"),
  '.credentials.json': notKeyed("a runtime's sign-in"),
  '.dorkos-journal.json': notKeyed('a marketplace install journal, by package'),
  '.last-check.json': notKeyed('an update check time'),
  '.mcp.json': notKeyed("an agent folder's own MCP file, by path"),
  'account-signin-policy.json': notKeyed('sign-in policy, by account'),
  'agent-browser-guard.json': notKeyed('a browser guard setting, by path'),
  'agent-home-desk-transcripts.json': notKeyed('a one-time migration marker'),
  'agent-templates.json': notKeyed('templates, by name'),
  'answer-in.json': notKeyed('channels a space answers in, by owner and ref'),
  'app.json': notKeyed("a mini app's own file"),
  'application_default_credentials.json': notKeyed("a cloud SDK's sign-in"),
  'approval-keys.json': notKeyed('session relay keys, by device'),
  'auth.json': notKeyed("a runtime's sign-in"),
  'background-work.json': notKeyed('background work, by session'),
  'browsers.json': notKeyed('installed browsers'),
  'BUILD.json': notKeyed('build facts'),
  'ClientNotification.json': notKeyed('a protocol schema'),
  'ClientRequest.json': notKeyed('a protocol schema'),
  'codex-mount-targets.json': notKeyed('mount targets, by path'),
  'community-owner-notices.json': notKeyed('notices, by community'),
  'computer.json': notKeyed('a computer record'),
  'computers.json': notKeyed('computers, by computer id'),
  'connections.json': notKeyed('space connections; their agent ids are remote member ids'),
  'credentials.json': notKeyed('credentials, by service'),
  'credits-models.json': notKeyed('model prices'),
  'data.json': notKeyed("a mini app's data"),
  'devices.json': notKeyed('paired devices'),
  'dm-view-on.json': notKeyed('a one-time upgrade marker'),
  'dorkos.json': notKeyed('package metadata'),
  'ended-standing-grants.json': notKeyed('retired grants, by agent path'),
  'existing-chats-raised.json': notKeyed('a one-time upgrade marker'),
  'extension.json': notKeyed("a mini app's manifest"),
  'flow-state.json': notKeyed('a workflow state file, by path'),
  'global-server-tools.json': notKeyed('shared MCP server tools'),
  'global-servers.json': notKeyed('shared MCP servers'),
  'heartbeat-credits-offer.json': notKeyed('one offer for the install'),
  'home-refusals.json': notKeyed('session relay refusals, by home'),
  'hub-owner.json': notKeyed('the hub owner'),
  'install-metadata.json': notKeyed('package install metadata'),
  'installed-files.json': notKeyed('package files'),
  'jsconfig.json': notKeyed('a project file'),
  'kept-from-auto-moves.json': notKeyed('accounts kept out of automatic moves'),
  'last-backend-error.json': notKeyed('a computer backend error'),
  'last-seen-version.json': notKeyed('the last version seen'),
  'lefthook.json': notKeyed('a project file'),
  'lifecycle.jsonl': notKeyed('computer lifecycle history'),
  'manifest.json': notKeyed('a package manifest'),
  'marketplace.json': notKeyed('a marketplace index'),
  'marketplaces.json': notKeyed('marketplace sources'),
  'models_cache.json': notKeyed("a runtime's model cache"),
  'models.json': notKeyed("a runtime's models"),
  'not-found-since.json': notKeyed('space connection side record, by owner and ref'),
  'npm-shrinkwrap.json': notKeyed('a project file'),
  'official-space.json': notKeyed('the official space'),
  'openapi.json': notKeyed('the API document'),
  'opencode.json': notKeyed("OpenCode's config file, by path"),
  'opencode-owner-win32-arm64.json': notKeyed('a packaged Windows ARM64 build receipt'),
  'opencode-owner-win32-x64.json': notKeyed('a packaged Windows x64 build receipt'),
  'owner.json': notKeyed('the owner record'),
  'package-lock.json': notKeyed('a project file'),
  'package.json': notKeyed('a project file'),
  'passive-hook-rows.json': notKeyed('hook rows, by package'),
  'path-trust-seen.json': notKeyed('mini app path trust, by path'),
  'pin.json': notKeyed('a session relay pin, by device'),
  'pipes.json': notKeyed('Mac home pipes'),
  'pending-settings-records.importing.jsonl': notKeyed('settings records, by agent path'),
  'pending-settings-records.jsonl': notKeyed('settings records, by agent path'),
  'plugin.json': notKeyed('a plugin manifest'),
  'policy-limits.json': notKeyed("a runtime account's limits"),
  'prefs.json': notKeyed('mini app preferences, by extension'),
  'presets.json': notKeyed('task presets'),
  'project-installs.json': notKeyed('package installs, by project'),
  'record-anchors.json': notKeyed('marketplace install record anchors, by install folder'),
  'rekey-pending.json': notKeyed('a session relay re-key in flight, by device'),
  'remote-settings.json': notKeyed("a runtime's remote settings"),
  'risk-ledger.json': notKeyed('mini app step-up risk, by extension'),
  'room-repo.json': notKeyed('a room repository'),
  'runs.jsonl': notKeyed("an agent's memory tidy runs, under a hash of its path"),
  'schema-snapshot.json': notKeyed('a schema snapshot'),
  'secret-writes.json': notKeyed("a hub's ledger of saved secrets, by kind"),
  'seed.json': notKeyed('OpenCode guest archive digest and file fingerprints'),
  'ServerNotification.json': notKeyed('a protocol schema'),
  'ServerRequest.json': notKeyed('a protocol schema'),
  'sessions.json': notKeyed('relay sessions, by session'),
  'settings.json': notKeyed("a runtime's settings, or a memory tidy mode, by path"),
  'settings.local.json': notKeyed("a runtime's settings, by path"),
  'shape-schedule-receipts.json': notKeyed('Shape schedule receipts, by task'),
  'spin-off-chats-raised.json': notKeyed('a one-time upgrade marker'),
  'stop-outcome.json': notKeyed('a computer stop'),
  'stop-recovery.json': notKeyed('a computer stop'),
  'teammate-spend.json': notKeyed("a space's monthly limit, by owner and ref; never per agent"),
  'telemetry-funnel.json': notKeyed('telemetry steps'),
  'trusted-folders-notice.json': notKeyed('a one-time notice'),
  'tsconfig.json': notKeyed('a project file'),
  'undelivered-when-gone.json': notKeyed('space connection side record, by owner and ref'),
  'uninstalled-agent.json': notKeyed('a parked agent file; its id is folded when it is put back'),
  'update-notices.json': notKeyed('package update notices, by install folder'),
  'vapid.json': notKeyed('push keys'),
  'version.json': notKeyed("a kept package version's facts, by install folder"),
  'wake-agents-from.json': notKeyed('space connection side record, by owner and ref'),
  'wake-set-by-dorkos.json': notKeyed('space connection side record, by owner and ref'),
  'warm-processes.json': notKeyed('warm processes, by session'),
  'workspace.json': notKeyed('a workspace, by path'),
  '-${threadId}.jsonl': notKeyed("a Codex thread's file, by thread"),
  '${accountId}.json': notKeyed('a usage ledger, by runtime account'),
  '${contained}.jsonl': notKeyed('a debug read of a transcript, by path'),
  '${digest}.json': notKeyed("a mini app's project settings, by digest"),
  '${extensionId}.json': notKeyed("a mini app's secrets or settings, by extension"),
  '${folder}record.json': notKeyed("a space's takedown record"),
  '${id}.jsonl': notKeyed('a transcript, by session'),
  '${IMPLICIT_ACCOUNT_ID}.json': notKeyed('a usage ledger, by runtime account'),
  '${key}.json': notKeyed("a connection's app actions, by connector"),
  '${key}.workspace.json': notKeyed('a workspace sidecar, by workspace'),
  '${name}.json': notKeyed('a space settings cache, or a protocol schema, by name'),
  '${session.id}.jsonl': notKeyed('a transcript, by session'),
  '${sessionId}.json': notKeyed('a transcript index, by session'),
  '${sessionId}.jsonl': notKeyed('a transcript, by session'),
  'bindings.discarded-${stamp}.json': notKeyed(
    'a backup of discarded chat bindings, history as written'
  ),
  'room-<slug-or-id>-<YYYY-MM-DD>.jsonl': notKeyed("a room's export, by room"),
  'slot-${slot}.json': notKeyed('a load-gate slot'),
  'through-${id}.json': notKeyed('a load-gate ticket'),
  'trace-${stamp}.jsonl': notKeyed('a trace file, by time'),
};

/**
 * The `config.json` keys that hold agent ids, by section, and the outcome. The
 * census test finds every key whose comment says it holds agent ids.
 *
 * @internal Exported for testing.
 */
export const AGENT_ID_CONFIG_KEYS: Readonly<Record<string, string>> = {
  'cloud.credits.agents': 'moved: the agents a person allowed onto credits',
  'extensions.forwardAgents': "moved: the agents a mini app may forward a person's comments to",
  'harness.approvedFolderConfig': "moved: a person's yes to the agent folder's settings",
  'harness.refusedFolderConfig': "moved: a person's no to them",
  'harness.approvedFolderConfigParts': 'moved: the parts behind each yes',
  'permissions.approvedFolderAllows': "moved: a person's yes to the folder's allow list",
  'permissions.refusedFolderAllows': "moved: a person's no to it",
  'permissions.approvedFolderAllowRules': 'moved: the rules behind each yes',
};

/** The movers, in the order the disk half runs them. */
export function storeMovers(): readonly (readonly [string, AgentIdStore])[] {
  return Object.entries(AGENT_ID_STORES).filter(([, store]) => store.move !== undefined);
}

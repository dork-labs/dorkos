/**
 * The "Outside text" permission (spec `fewer-asks` §7.1): read and write the stop for everyone and
 * for one agent, set one back for an Undo, and answer which stop an agent's reads follow now.
 *
 * Everyone's stop lives in `config.json` under `permissions.outsideText`. One agent's lives in its
 * `.dork/agent.json` `permissions.outsideText` AND the person-set floor (DOR-3107), and is read as
 * the stricter of the two, so an agent that edits its own file can tighten itself and never loosen
 * itself. An agent the owner didn't make (§7.3, the owner-made record, never a manifest) inherits
 * Ask, whatever everyone's stop is, until a person sets one on its own page.
 *
 * Who may write is decided at the route (`routes/permissions.ts`, the person bars every permission
 * write clears); nothing an agent reaches writes here. The generic config doors refuse the whole
 * `permissions` section and the agent manifest write refuses `permissions`.
 *
 * Each change is ONE `permission.changed` history line with an Undo and ONE audit row. A stop that
 * already says so writes neither.
 *
 * @module services/core/permissions/outside-text-writes
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  OutsideTextStopValueSchema,
  resolveOutsideText,
  inheritedOutsideText,
  stricterOutsideText,
  outsideTextWord,
  type AgentOutsideTextResponse,
  type AgentPermissions,
  type OutsideTextResponse,
  type OutsideTextStop,
  type PermissionChange,
  type PermissionSurface,
  type PermissionUndoSkip,
} from '@dorkos/shared/permissions';
import { MANIFEST_DIR, MANIFEST_FILE } from '@dorkos/shared/manifest';

import type { ActivityService } from '../../record/activity/activity-service.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import { recordPermissionChange, type PermissionWriter } from './permission-history.js';
import type { PermissionServiceDeps } from './permission-service-deps.js';
import { compact, PermissionError } from './permission-values.js';
import { chose } from './person-set/person-set-write.js';

/** One registered agent, as these reads and writes name it. */
interface OutsideTextAgent {
  id: string;
  name: string;
  displayName?: string;
  projectPath: string;
}

/** Everything the reads and writes go through. Set once at boot. */
export interface OutsideTextDeps {
  /** Everyone's stored stop, as the file holds it. */
  readEveryone: () => unknown;
  /** Replace everyone's stop. */
  writeEveryone: (stop: OutsideTextStop) => void;
  /** Every registered agent. */
  agents: () => readonly OutsideTextAgent[];
  /** What a person last set for the agent, the floor under its file; `undefined` for none. */
  personSet: (agentId: string) => AgentPermissions | undefined;
  /** The agent's settings as its manifest holds them, for a write to build on. */
  readStored: (agentPath: string) => Promise<AgentPermissions | undefined>;
  /** Write the agent's settings: its manifest, and what the write chose to the person-set floor. */
  writeAgent: PermissionServiceDeps['agents']['writePermissions'];
  /** Record what a write chose when it leaves the agent's manifest as it is. */
  saveChoice: PermissionServiceDeps['agents']['saveChoice'];
  /** Whether the owner made the agent (the owner-made record, spec §7.3). */
  ownerMade: (agentId: string) => boolean;
  /** The Activity writer the permission history uses. */
  activity?: Pick<ActivityService, 'emit'>;
  /** Where each change's audit row goes (`recordAudit` at boot). */
  audit?: (input: RecordAuditInput) => unknown;
}

let deps: OutsideTextDeps | undefined;

/**
 * Set the readers and writers. Called once at boot; `undefined` (tests) makes every agent read as
 * Ask and refuses every write.
 *
 * @param next - The readers and writers.
 */
export function setOutsideTextWrites(next: OutsideTextDeps | undefined): void {
  deps = next;
}

/** One write at a time, so two writes never both read the stop before either writes it. */
let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function needDeps(): OutsideTextDeps {
  if (!deps) throw new Error('the Outside text setting is not set up');
  return deps;
}

/** A stored value as a stop, or `undefined` when it isn't one (a hand edit). */
function asStop(value: unknown): OutsideTextStop | undefined {
  const parsed = OutsideTextStopValueSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Everyone's stop; Ask when none is set or it can't be read. */
function everyone(d: OutsideTextDeps): OutsideTextStop {
  return asStop(d.readEveryone()) ?? 'ask';
}

/** The agent's own stop as its file holds it, read now; `undefined` when unreadable or unset. */
function fileStop(agentPath: string): OutsideTextStop | undefined {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(agentPath, MANIFEST_DIR, MANIFEST_FILE), 'utf-8')
    ) as { permissions?: { outsideText?: unknown } };
    return asStop(raw?.permissions?.outsideText);
  } catch {
    return undefined;
  }
}

/**
 * The agent's own stop, as every reader takes it (`arrival-narrowing.ts`, `stricterPermissions`):
 * what a person set stands and the file can only tighten it; the file's value alone stands only
 * at Ask.
 */
function ownStop(d: OutsideTextDeps, agent: OutsideTextAgent): OutsideTextStop | undefined {
  const person = asStop(d.personSet(agent.id)?.outsideText);
  // Ask can't be tightened, so the file need not be read.
  if (person === 'ask') return person;
  const file = fileStop(agent.projectPath);
  if (person && file) return stricterOutsideText(person, file);
  return person ?? (file === 'ask' ? file : undefined);
}

function agentAt(d: OutsideTextDeps, agentPath: string): OutsideTextAgent | undefined {
  const resolved = path.resolve(agentPath);
  return d.agents().find((a) => path.resolve(a.projectPath) === resolved);
}

function agentById(d: OutsideTextDeps, agentId: string): OutsideTextAgent {
  const agent = d.agents().find((a) => a.id === agentId);
  if (!agent) throw new PermissionError('UNKNOWN_AGENT', `No agent with id "${agentId}".`, 404);
  return agent;
}

/**
 * The stop the agent at this home follows now: its own, else what it inherits. Ask for a folder
 * that is no registered agent, before boot, or on any failure. The mark's switch reads this
 * (`turn-power/mark-record/outside-text-switch.ts`), so it is synchronous.
 *
 * @param agentPath - The agent's home, from its verified identity.
 */
export function outsideTextStopAt(agentPath: string): OutsideTextStop {
  if (!deps) return 'ask';
  const agent = agentAt(deps, agentPath);
  if (!agent) return 'ask';
  return resolveOutsideText({
    global: everyone(deps),
    own: ownStop(deps, agent),
    ownerMade: deps.ownerMade(agent.id),
  });
}

function agentName(agent: OutsideTextAgent): string {
  return agent.displayName ?? agent.name;
}

/** Everyone's stop and how many agents have one of their own. */
export function readOutsideTextOverview(): OutsideTextResponse {
  const d = needDeps();
  const agentsSetDifferently = d.agents().filter((agent) => ownStop(d, agent) !== undefined).length;
  return { stop: everyone(d), strangerTurns: 'ask', agentsSetDifferently };
}

/**
 * One agent's stop and where it came from.
 *
 * @param agentId - The agent.
 */
export function readAgentOutsideText(agentId: string): AgentOutsideTextResponse {
  const d = needDeps();
  const agent = agentById(d, agentId);
  const own = ownStop(d, agent);
  const ownerMade = d.ownerMade(agent.id);
  const global = everyone(d);
  return {
    stop: resolveOutsideText({ global, own, ownerMade }),
    own: own ?? null,
    inherited: inheritedOutsideText(global, ownerMade),
    everyone: global,
    ownerMade,
    strangerTurns: 'ask',
  };
}

/** One audit row for one change. */
function audit(change: PermissionChange, undo: boolean): void {
  const agent = change.target.kind === 'agent' ? change.target : undefined;
  deps?.audit?.({
    action: 'permissions.outside_text_changed',
    operation: 'modify',
    target: agent
      ? { type: 'agent', id: agent.agentId, name: agent.agentName }
      : { type: 'permission', id: 'outside-text' },
    outcome: 'ok',
    change: [{ field: 'outsideText', before: change.before, after: change.after }],
    summary: `${undo ? 'Undo: ' : ''}Outside text${agent ? ` for ${agent.agentName}` : ''} set to ${outsideTextWord(
      change.after,
      'the default'
    )}`,
  });
}

/** What everyone's write answers. */
export interface OutsideTextWriteResult {
  changes: PermissionChange[];
  outsideText: OutsideTextResponse;
}

/**
 * Set everyone's stop. One that already says so is answered as it is, with no change recorded.
 *
 * @param stop - The stop.
 * @param writer - Who is setting it.
 * @param surface - Where they set it.
 */
export function setEveryoneOutsideText(
  stop: OutsideTextStop,
  writer: PermissionWriter,
  surface: PermissionSurface = 'settings'
): Promise<OutsideTextWriteResult> {
  return exclusive(async () => {
    const d = needDeps();
    const before = everyone(d);
    if (before === stop) return { changes: [], outsideText: readOutsideTextOverview() };
    d.writeEveryone(stop);
    const change: PermissionChange = {
      target: { kind: 'default' },
      key: { kind: 'outside-text' },
      before,
      after: stop,
    };
    audit(change, false);
    await recordPermissionChange(d.activity, { changes: [change], surface, writer });
    return { changes: [change], outsideText: readOutsideTextOverview() };
  });
}

/** What one agent's write answers. */
export interface AgentOutsideTextWriteResult {
  changes: PermissionChange[];
  outsideText: AgentOutsideTextResponse;
}

/** Write one agent's own stop over the settings its manifest holds. */
async function writeAgentStop(
  d: OutsideTextDeps,
  agent: OutsideTextAgent,
  stop: OutsideTextStop | null
): Promise<void> {
  const stored = (await d.readStored(agent.projectPath)) ?? {};
  const { outsideText: _previous, ...rest } = stored;
  const next = compact({ ...rest, ...(stop ? { outsideText: stop } : {}) });
  await d.writeAgent(agent.id, next, chose({ outsideText: stop }));
}

/**
 * Set one agent's own stop, or `null` to follow what it inherits. One that already says so is
 * answered as it is, with no change in the history.
 *
 * @param agentId - The agent.
 * @param stop - Its own stop, or `null`.
 * @param writer - Who is setting it.
 * @param surface - Where they set it.
 */
export function setAgentOutsideText(
  agentId: string,
  stop: OutsideTextStop | null,
  writer: PermissionWriter,
  surface: PermissionSurface = 'agent-page'
): Promise<AgentOutsideTextWriteResult> {
  return exclusive(async () => {
    const d = needDeps();
    const agent = agentById(d, agentId);
    const before = ownStop(d, agent) ?? null;
    if (before === stop) {
      // Nothing moves, but the stop may have been the file's alone: now a person chose it.
      d.saveChoice(agentId, chose({ outsideText: stop }));
      return { changes: [], outsideText: readAgentOutsideText(agentId) };
    }
    await writeAgentStop(d, agent, stop);
    const change: PermissionChange = {
      target: {
        kind: 'agent',
        agentId: agent.id,
        agentPath: agent.projectPath,
        agentName: agentName(agent),
      },
      key: { kind: 'outside-text' },
      before,
      after: stop,
    };
    audit(change, false);
    await recordPermissionChange(d.activity, { changes: [change], surface, writer });
    return { changes: [change], outsideText: readAgentOutsideText(agentId) };
  });
}

/**
 * The stop a recorded change's key holds now, for an Undo's compare-and-set: everyone's, or the
 * agent's own (`null` when it inherits); `'gone'` for an agent no longer registered.
 *
 * @param change - The recorded `outside-text` change.
 */
export function outsideTextNow(change: PermissionChange): string | null | 'gone' {
  if (!deps) return 'gone';
  if (change.target.kind === 'default') return everyone(deps);
  const { agentId } = change.target;
  const agent = deps.agents().find((a) => a.id === agentId);
  return agent ? (ownStop(deps, agent) ?? null) : 'gone';
}

/**
 * Set stops back to what each change recorded as `before`, for an Undo. The Undo records the
 * history line; each stop it moves writes its own audit row. Called inside the Undo, which
 * already holds the permission writes.
 *
 * @param changes - The `outside-text` changes to set back, already checked by the Undo.
 * @returns What the Undo made (current → restored), and what it left.
 */
export async function setOutsideTextBack(changes: readonly PermissionChange[]): Promise<{
  made: PermissionChange[];
  skipped: PermissionUndoSkip[];
}> {
  const made: PermissionChange[] = [];
  const skipped: PermissionUndoSkip[] = [];
  const restore = (change: PermissionChange, before: string | null, after: string | null) => {
    const restored: PermissionChange = { ...change, before, after };
    made.push(restored);
    audit(restored, true);
  };
  for (const change of changes) {
    if (change.key.kind !== 'outside-text') continue;
    const current = outsideTextNow(change);
    if (!deps || current === 'gone') {
      skipped.push({ change, current: null, reason: 'gone' });
      continue;
    }
    const { target } = change;
    if (target.kind === 'default') {
      // Everyone's stop is never unset: a `before` that isn't a stop puts back the default.
      const back = asStop(change.before) ?? 'ask';
      if (current === back) continue;
      deps.writeEveryone(back);
      restore(change, current, back);
      continue;
    }
    const back = asStop(change.before) ?? null;
    if (current === back) {
      deps.saveChoice(target.agentId, {
        kind: 'set-back',
        keys: [{ key: { kind: 'outside-text' }, after: back }],
      });
      continue;
    }
    await writeAgentStop(deps, agentById(deps, target.agentId), back);
    restore(change, current, back);
  }
  return { made, skipped };
}

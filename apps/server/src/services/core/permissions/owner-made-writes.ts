/**
 * Every write to a person's own word on which agents they made (spec
 * `fewer-asks` §7.3): mark one agent, unmark it, answer the one-time question
 * after the update, and set a mark back for an Undo. The marks live in the
 * owner-made record (`owner-made-record.ts`), under DorkOS's `permissions/`
 * folder, which no agent's file or shell tool may write.
 *
 * Who may call it is decided at the route (`routes/permissions.ts`, the person
 * bars every permission write clears); nothing an agent reaches writes here.
 *
 * Each change is ONE `permission.changed` history line with an Undo, and one
 * `agent.owner_made` audit row per agent (the record writes it). A mark is tied
 * to the folder the registry has the agent in now: once it moves, the mark no
 * longer counts until a person marks it again.
 *
 * ## The one rule an Undo keeps
 *
 * An Undo runs only for a person (the route's bars). It never puts back a mark
 * in a folder the agent has since left, and it never marks an agent for an
 * agent's writer, so nothing but a person can turn a person's "I didn't make
 * this" back into "I did" (the #3572 rule).
 *
 * @module services/core/permissions/owner-made-writes
 */
import type {
  OwnerMadeAgent,
  OwnerMadeListResponse,
  OwnerMadeOrigin,
  OwnerMadeWriteResponse,
  PermissionChange,
  PermissionSurface,
  PermissionUndoSkip,
} from '@dorkos/shared/permissions';

import type { ActivityService } from '../../record/activity/activity-service.js';
import { recordPermissionChange, type PermissionWriter } from './permission-history.js';
import { PermissionError } from './permission-values.js';
import type { OwnerMadeMarkState, OwnerMadeRecord } from './owner-made-record.js';

/** One registered agent, as the writes need it. */
interface OwnerMadeAgentRef {
  id: string;
  name: string;
  /** The folder the registry has it in now. */
  projectPath: string;
}

/** Everything the writes read and write through. */
export interface OwnerMadeWriteDeps {
  /** The record the marks live in. */
  record: Pick<
    OwnerMadeRecord,
    | 'isOwnerMade'
    | 'markOf'
    | 'madeByOf'
    | 'madeCountOf'
    | 'setMark'
    | 'promptAnswer'
    | 'answerPrompt'
  >;
  /** Every registered agent, read per call. */
  agents: () => OwnerMadeAgentRef[];
  /** Whether this is DorkBot, DorkOS's own agent: once it counts, it can't be unmarked. */
  isSystemAgent: (agent: OwnerMadeAgentRef) => boolean;
  /** The marketplace package that installed the agent in this folder, if any; throws when it can't tell. */
  packageOf: (projectPath: string) => Promise<string | undefined>;
  /** The Activity writer the permission history uses. */
  activity?: Pick<ActivityService, 'emit'>;
}

let deps: OwnerMadeWriteDeps | undefined;

/**
 * Set the record, registry and history writers. Called once at boot;
 * `undefined` (tests) lists nothing and refuses every write.
 *
 * @param next - The writers.
 */
export function setOwnerMadeWrites(next: OwnerMadeWriteDeps | undefined): void {
  deps = next;
}

/** One write at a time, so two marks never both read the record before either writes. */
let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function needDeps(): OwnerMadeWriteDeps {
  if (!deps) {
    throw new PermissionError(
      'OWNER_MADE_UNAVAILABLE',
      'The record of which agents you made is not available right now.',
      503
    );
  }
  return deps;
}

/** Where an agent came from, as only the server recorded it. Package first, so a package always shows as one. */
async function originOf(d: OwnerMadeWriteDeps, agent: OwnerMadeAgentRef): Promise<OwnerMadeOrigin> {
  if (d.isSystemAgent(agent)) return { kind: 'dorkos' };
  // A lookup that fails can't rule a package out, so it never falls through
  // to "made here" or "from a folder": a package always shows as one.
  let packageName: string | undefined;
  try {
    packageName = await d.packageOf(agent.projectPath);
  } catch {
    return { kind: 'unknown' };
  }
  if (packageName) return { kind: 'package', packageName };
  const madeBy = d.record.madeByOf(agent.id);
  if (madeBy === 'dorkos') return { kind: 'dorkos' };
  if (madeBy) return { kind: 'made-here' };
  return { kind: 'folder' };
}

/** One agent as the list shows it. */
async function viewOf(d: OwnerMadeWriteDeps, agent: OwnerMadeAgentRef): Promise<OwnerMadeAgent> {
  const mark = d.record.markOf(agent.id);
  return {
    id: agent.id,
    name: agent.name,
    origin: await originOf(d, agent),
    ownerMade: d.record.isOwnerMade(agent.id),
    mark: mark?.state ?? null,
    moved: mark?.state === 'marked' && mark.folder !== agent.projectPath,
    madeAgents: d.record.madeCountOf(agent.id),
    canUnmark: !d.isSystemAgent(agent),
  };
}

/**
 * One page of the registered agents, by id, with where each came from and
 * whether it counts, and whether to ask the one-time question (judged over
 * every agent, not just this page).
 *
 * @param page - The last id of the page before, and how many this page holds.
 */
export async function listOwnerMade(page: {
  cursor?: string;
  limit: number;
}): Promise<OwnerMadeListResponse> {
  if (!deps) return { agents: [], askPerson: false, nextCursor: null };
  const d = deps;
  const all = [...d.agents()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const after = page.cursor === undefined ? all : all.filter((a) => a.id > page.cursor!);
  const shown = after.slice(0, page.limit);
  return {
    agents: await Promise.all(shown.map((agent) => viewOf(d, agent))),
    askPerson:
      d.record.promptAnswer() === undefined && all.some((a) => !d.record.isOwnerMade(a.id)),
    nextCursor: after.length > page.limit ? shown.at(-1)!.id : null,
  };
}

/** The history's target for one agent, at the folder it is in now. */
function targetOf(agent: OwnerMadeAgentRef): PermissionChange['target'] {
  return { kind: 'agent', agentId: agent.id, agentPath: agent.projectPath, agentName: agent.name };
}

/**
 * What a person's yes or no writes for one agent: the mark to set, or
 * `undefined` when the record already says so.
 */
function nextMark(
  d: OwnerMadeWriteDeps,
  agent: OwnerMadeAgentRef,
  made: boolean
): OwnerMadeMarkState | undefined {
  const mark = d.record.markOf(agent.id);
  if (made) {
    // Counted by its creation entry with no mark of the person's: already so.
    if (d.record.isOwnerMade(agent.id) && !mark) return undefined;
    if (mark?.state === 'marked' && mark.folder === agent.projectPath) return undefined;
    return 'marked';
  }
  if (mark?.state === 'unmarked') return undefined;
  // Nothing says it was made here, and the person never marked it: already "not made".
  if (!mark && !d.record.madeByOf(agent.id)) return undefined;
  return 'unmarked';
}

/** Write one agent's mark; the change it made, or none. */
function writeMark(
  d: OwnerMadeWriteDeps,
  agent: OwnerMadeAgentRef,
  made: boolean
): PermissionChange | undefined {
  if (!made && d.isSystemAgent(agent)) {
    throw new PermissionError(
      'OWNER_MADE_LOCKED',
      'DorkBot is DorkOS’s own agent, so it always counts as yours.',
      409
    );
  }
  const next = nextMark(d, agent, made);
  if (next === undefined) return undefined;
  const before = d.record.markOf(agent.id)?.state ?? null;
  if (!d.record.setMark(agent.id, next, agent.projectPath)) {
    throw new PermissionError(
      'OWNER_MADE_UNAVAILABLE',
      'The record of which agents you made could not be written.',
      503
    );
  }
  return { target: targetOf(agent), key: { kind: 'owner-made' }, before, after: next };
}

function findAgent(d: OwnerMadeWriteDeps, agentId: string): OwnerMadeAgentRef {
  const agent = d.agents().find((a) => a.id === agentId);
  if (!agent) throw new PermissionError('UNKNOWN_AGENT', 'No agent with that id.', 404);
  return agent;
}

/**
 * A person says they made one agent, or that they didn't.
 *
 * @param agentId - The agent.
 * @param made - True for "I made this agent".
 * @param writer - The person.
 * @param surface - Where they said it.
 */
export function setOwnerMade(
  agentId: string,
  made: boolean,
  writer: PermissionWriter,
  surface: PermissionSurface = 'agent-page'
): Promise<OwnerMadeWriteResponse> {
  return exclusive(async () => {
    const d = needDeps();
    const agent = findAgent(d, agentId);
    const change = writeMark(d, agent, made);
    const changes = change ? [change] : [];
    await recordPermissionChange(d.activity, { changes, surface, writer });
    return { changes, agents: [await viewOf(d, agent)] };
  });
}

/**
 * Answer the one-time "which of these agents did you make?" question. A
 * confirm marks each ticked agent as one history line (so one Undo takes it
 * back), one audit row per agent, and one `agent.owner_made_confirmed` row.
 * Agents left unticked are left as they are. A dismiss marks nothing.
 *
 * @param answer - Confirmed or dismissed.
 * @param agentIds - The ticked agents.
 * @param writer - The person.
 */
export function answerOwnerMadePrompt(
  answer: 'confirmed' | 'dismissed',
  agentIds: readonly string[],
  writer: PermissionWriter
): Promise<OwnerMadeWriteResponse> {
  return exclusive(async () => {
    const d = needDeps();
    const ticked =
      answer === 'confirmed' ? [...new Set(agentIds)].map((id) => findAgent(d, id)) : [];
    const changes = ticked.flatMap((agent) => writeMark(d, agent, true) ?? []);
    if (!d.record.answerPrompt(answer, changes.length)) {
      throw new PermissionError(
        'OWNER_MADE_UNAVAILABLE',
        'The record of which agents you made could not be written.',
        503
      );
    }
    await recordPermissionChange(d.activity, { changes, surface: 'settings', writer });
    return { changes, agents: await Promise.all(ticked.map((agent) => viewOf(d, agent))) };
  });
}

/**
 * The mark on an agent now, for an Undo's compare-and-set: `'gone'` when the
 * registry no longer has it.
 *
 * @param agentId - The agent.
 */
export function ownerMadeNow(agentId: string): string | null | 'gone' {
  if (!deps || !deps.agents().some((a) => a.id === agentId)) return 'gone';
  return deps.record.markOf(agentId)?.state ?? null;
}

/**
 * Set marks back to what each change recorded as `before`, for an Undo. A
 * `marked` goes back only while the agent is still in the folder the change
 * recorded, and never for an agent's writer. The Undo records the history
 * line; the record writes each agent's audit row.
 *
 * @param changes - The `owner-made` changes to set back, already checked by the Undo.
 * @param writer - Who is undoing.
 */
export function setOwnerMadeBack(
  changes: readonly PermissionChange[],
  writer: PermissionWriter
): { made: PermissionChange[]; skipped: PermissionUndoSkip[] } {
  const made: PermissionChange[] = [];
  const skipped: PermissionUndoSkip[] = [];
  const agentWriter =
    writer.attribution === 'agent' || writer.attribution === 'agent-request-approved';
  for (const change of changes) {
    const target = change.target;
    if (change.key.kind !== 'owner-made' || target.kind !== 'agent') continue;
    const agent = deps?.agents().find((a) => a.id === target.agentId);
    if (!deps || !agent) {
      skipped.push({ change, current: null, reason: 'gone' });
      continue;
    }
    const now = deps.record.markOf(agent.id)?.state ?? null;
    const back = change.before as OwnerMadeMarkState | null;
    if (now === back) continue;
    if (back === 'marked' && (agentWriter || agent.projectPath !== target.agentPath)) {
      skipped.push({ change, current: now, reason: 'changed-since' });
      continue;
    }
    if (back !== 'marked' && back !== 'unmarked' && back !== null) continue;
    if (!deps.record.setMark(agent.id, back, agent.projectPath)) {
      skipped.push({ change, current: now, reason: 'changed-since' });
      continue;
    }
    made.push({ ...change, target: targetOf(agent), before: now, after: back });
  }
  return { made, skipped };
}

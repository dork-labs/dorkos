/**
 * One shape for an agent id (DOR-5604): a ULID, on disk, in the registry and on
 * the wire.
 *
 * DorkOS mints a ULID for every agent it makes. An `agent.json` written by hand,
 * by another tool or shipped in a package may carry any other string; such an
 * id is folded, the moment the file is read, into a ULID derived from this
 * install's id and the old one. Every reader of the file gets the same answer,
 * a failed write-back or two racing scans give the same id again, and two
 * installs that meet one hand-written id give two different agents. The old id
 * is kept in the file as `localNames`, a record of what the agent was called;
 * a local door (the API, the CLI, a tool on this computer) handed that old name
 * folds it the same way and finds the agent. The wire never folds: there an id
 * is a ULID or it is refused.
 *
 * A folded id's time part is all zeros (Security's S1): no DorkOS mint makes
 * one, so a folded id is recognisable, nothing sorts it as newest, and nothing
 * may read a creation time from an agent id, folded or not.
 *
 * Until the server installs the fold with this install's id
 * (`configureAgentIdFold` in the server's `lib/identity/agent-id-fold.ts`), nothing is folded: a
 * non-ULID manifest then fails to read, so no reader ever holds an id another
 * reader would fold differently. This module holds no hashing of its own, so
 * the browser can import the schemas that use it.
 *
 * @module shared/agent-id-fold
 */
import { AGENT_ID_PATTERN, DORK_ID_PATTERN } from './dork-ref.js';
import { seedAgentFace } from './agent-face.js';

/** The time part of every folded id: ten zeros, which no DorkOS mint makes. */
export const FOLDED_AGENT_ID_PREFIX = '0000000000';

let foldOnThisInstall: ((id: string) => string) | undefined;

/** Old names that are still an agent's own id: a fold that could not happen. */
let liveOldNames: ReadonlySet<string> = new Set();

/** Bumped whenever what the fold answers changes, so a cache of its answers can tell. */
let generation = 0;

/**
 * Which version of the fold's answers is current: it changes when the fold is
 * installed or the live old names change, so a cache keyed by it stays true.
 */
export function agentIdFoldGeneration(): number {
  return generation;
}

/**
 * Install the fold. Called once by `configureAgentIdFold`; `undefined` removes
 * it (tests only).
 *
 * @param fold - Maps a non-ULID id to its folded ULID on this install.
 */
export function installAgentIdFold(fold: ((id: string) => string) | undefined): void {
  foldOnThisInstall = fold;
  liveOldNames = new Set();
  generation += 1;
}

/**
 * The ids that are not ULIDs and are still some agent's own id this run,
 * because its fold could not happen (its folded id was taken, or the move
 * failed). A record's entry under such a name is that agent's, so it never
 * reads through to the agent its name folds to (review N-a).
 *
 * @param names - The live agents' ids that are not ULIDs.
 */
export function keepLiveOldNames(names: Iterable<string>): void {
  liveOldNames = new Set(names);
  generation += 1;
}

/** Whether the fold has been installed. */
export function agentIdFoldConfigured(): boolean {
  return foldOnThisInstall !== undefined;
}

/**
 * One fold the boot step recorded in the audit log (DOR-5632): an agent's old
 * name, the id it was given, and whether the pair may carry what grants an
 * agent something (a grant, a secret, an approval) as well as what limits it.
 */
export interface RecordedAgentIdFold {
  /** The name the agent had. */
  readonly oldId: string;
  /** The id it was given. */
  readonly newId: string;
  /**
   * Checked against this install's id, or against the agent's own folder. A
   * pair that is not carries limits, holds and pending marks only (Security's P3).
   */
  readonly trusted: boolean;
}

/** The recorded folds, by old name. */
let recordedFolds: ReadonlyMap<string, RecordedAgentIdFold> = new Map();

/** Old names two recorded folds disagree about, and every id they were given. */
let disputedNames: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** An old name two of the boot step's records give different agents (Security's P2). */
export interface DisputedAgentName {
  /** The old name. */
  readonly oldId: string;
  /** Every id the records give it. */
  readonly newIds: readonly string[];
}

/**
 * Install the folds the boot step recorded, which hold with no install id: an
 * old name in a record still names its agent when the fold itself is off
 * (DOR-5632, M1). Only pairs the boot step checked come here (Security's P1);
 * an empty list removes them (tests).
 *
 * An old name two records disagree about is installed for every agent they
 * name, but only for what limits an agent: an entry under it still binds each
 * of them, and nothing under it grants either (P2).
 *
 * @param folds - Every recorded fold that passed the boot step's checks.
 * @param disputed - The old names two records disagree about.
 */
export function installRecordedFolds(
  folds: Iterable<RecordedAgentIdFold>,
  disputed: Iterable<DisputedAgentName> = []
): void {
  recordedFolds = new Map([...folds].map((fold) => [fold.oldId, fold]));
  disputedNames = new Map([...disputed].map((name) => [name.oldId, new Set(name.newIds)]));
  generation += 1;
}

/**
 * Every agent id an old name may stand for, for what limits an agent: the one
 * {@link currentAgentIdOf} gives, or each id two disagreeing records give it.
 *
 * @param name - An agent id or old name.
 */
export function agentIdsLimitedBy(name: string): string[] {
  const disputed = disputedNames.get(name);
  if (disputed && !AGENT_ID_PATTERN.test(name)) return [...disputed];
  const id = currentAgentIdOf(name);
  return id === null ? [] : [id];
}

/**
 * The id a name stands for now: a ULID as it is, an old name by the fold the
 * boot step recorded, else by the fold itself. With `grants`, a recorded fold
 * counts only when it is trusted (Security's P3). A disputed name has none.
 *
 * @param name - An agent id or old name.
 * @param opts.grants - What the answer is for grants the agent something.
 * @returns The id, or `null` when nothing knows the name.
 */
export function currentAgentIdOf(name: string, opts: { grants?: boolean } = {}): string | null {
  if (AGENT_ID_PATTERN.test(name)) return name;
  // Two records disagree about it: no one id is its (P2).
  if (disputedNames.has(name)) return null;
  const recorded = recordedFolds.get(name);
  if (recorded) return !opts.grants || recorded.trusted ? recorded.newId : null;
  return foldAgentId(name);
}

/**
 * The agent id an id names on this install: a ULID unchanged, anything else
 * folded into a ULID with a zero time part.
 *
 * @param id - An agent id as written anywhere.
 * @returns The ULID, or `null` when the id is not one and the fold is not
 *   installed yet.
 */
export function foldAgentId(id: string): string | null {
  if (AGENT_ID_PATTERN.test(id)) return id;
  return foldOnThisInstall ? foldOnThisInstall(id) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Settle the identity of a raw `agent.json` object before it is parsed.
 *
 * - An id that is not a ULID becomes its fold; the old id goes in `localNames`
 *   when it fits the id grammar, and the face the app showed for the old id is
 *   kept, so the agent looks the same.
 * - `localNames` is only ever what the fold wrote (Security's A2): an entry is
 *   kept only when it folds to the file's id, so a shipped or hand-written list
 *   is dropped.
 * - With no install id yet, a non-ULID id is left as it is, for the schema to
 *   refuse.
 *
 * @param raw - The parsed JSON of an `agent.json`.
 * @returns The object to parse.
 */
export function foldManifestIdentity(raw: unknown): unknown {
  if (!isRecord(raw) || typeof raw.id !== 'string') return raw;
  const { localNames: claimed, ...rest } = raw;
  if (AGENT_ID_PATTERN.test(raw.id)) {
    const kept = Array.isArray(claimed)
      ? claimed.filter(
          (name): name is string =>
            typeof name === 'string' &&
            DORK_ID_PATTERN.test(name) &&
            !AGENT_ID_PATTERN.test(name) &&
            foldAgentId(name) === raw.id
        )
      : [];
    return kept.length === 1 ? { ...rest, localNames: kept } : rest;
  }
  const folded = foldAgentId(raw.id);
  if (folded === null) return rest;
  const face = seedAgentFace(raw.id, {
    ...(typeof raw.color === 'string' ? { color: raw.color } : {}),
    ...(typeof raw.icon === 'string' ? { icon: raw.icon } : {}),
  });
  return {
    ...rest,
    id: folded,
    color: face.color,
    icon: face.icon,
    ...(DORK_ID_PATTERN.test(raw.id) ? { localNames: [raw.id] } : {}),
  };
}

/**
 * Whether `key` names `agentId`: it is that id, or an old name that folds to
 * it (by the recorded fold first, see {@link installRecordedFolds}) and is not
 * still another agent's own id (see {@link keepLiveOldNames}). With `grants`,
 * a recorded fold counts only when it is trusted (Security's P3).
 * How a record kept by agent id reads through the fold (DOR-5604), so an entry
 * still under the old name applies to the agent whether or not it was moved.
 *
 * @param key - A key a record holds.
 * @param agentId - The agent's id now.
 * @param opts.grants - The record grants the agent something, rather than limits it.
 */
export function namesAgent(key: string, agentId: string, opts: { grants?: boolean } = {}): boolean {
  if (key === agentId) return true;
  if (AGENT_ID_PATTERN.test(key) || liveOldNames.has(key)) return false;
  // A disputed name limits every agent it may be, and grants none (P2).
  const disputed = disputedNames.get(key);
  if (disputed) return !opts.grants && disputed.has(agentId);
  // A recorded fold decides, with or without the install id (DOR-5632).
  const recorded = recordedFolds.get(key);
  if (recorded) return recorded.newId === agentId && (!opts.grants || recorded.trusted);
  return foldAgentId(key) === agentId;
}

/**
 * The value a record keeps for `agentId`: under its id, else under an old name
 * that folds to it (see {@link namesAgent}).
 *
 * @param record - The record's entries.
 * @param agentId - The agent's id now.
 */
export function readThroughFold<T>(record: ReadonlyMap<string, T>, agentId: string): T | undefined {
  return readThroughFoldWithTrust(record, agentId)?.value;
}

/**
 * {@link readThroughFold}, saying whether the entry may grant: it is under the
 * agent's id, or under an old name a trusted fold names (Security's P3). An
 * entry that may not grant still limits the agent (DOR-5632, M1).
 *
 * @param record - The record's entries.
 * @param agentId - The agent's id now.
 */
export function readThroughFoldWithTrust<T>(
  record: ReadonlyMap<string, T>,
  agentId: string
): { value: T; trusted: boolean } | undefined {
  if (record.has(agentId)) return { value: record.get(agentId) as T, trusted: true };
  for (const [key, value] of record) {
    if (namesAgent(key, agentId)) {
      return { value, trusted: namesAgent(key, agentId, { grants: true }) };
    }
  }
  return undefined;
}

/**
 * Drop every key other than `agentId` itself that names it through the fold
 * (see {@link namesAgent}): what a write does first, so an entry left under an
 * old name by a move that failed can never read through, or move back, over
 * what was written under the new id.
 *
 * @param keys - The record's keys; a Map or Set, changed in place.
 * @param agentId - The agent's id now.
 * @returns Whether a key was dropped.
 */
export function dropOldNames(
  keys: { keys(): Iterable<string>; delete(key: string): boolean },
  agentId: string
): boolean {
  let dropped = false;
  for (const key of [...keys.keys()]) {
    // A disputed name's entry also binds the other agent it may be: it stays.
    if (key === agentId || disputedNames.has(key)) continue;
    if (namesAgent(key, agentId)) dropped = keys.delete(key) || dropped;
  }
  return dropped;
}

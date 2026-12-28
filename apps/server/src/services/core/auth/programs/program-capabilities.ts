/**
 * The owner's programs, on `/api/programs` (spec `send-to-an-agent` §8.3,
 * DOR-5313): `program.create`, `program.list`, `program.update` and
 * `program.revoke`.
 *
 * Each is the person's own: `audience: 'person'`, no MCP surface, behind the
 * person bar. A program's identity is an owner-only front-door setting, so a
 * caller the bar let through with a key (with login off, the bar admits one)
 * is refused here too: a key never manages keys. Every change is audited as
 * the person who made it, and no answer but `program.create`'s carries a key.
 *
 * ## What waits for "Confirm it's you"
 *
 * The front-door confirm-first hold (Security t1j, rounds 2 and 3) covers
 * `program.create` and any `program.update` that gives a program more. "More"
 * is decided here, comparing the stored program with the asked change, never
 * from anything the request claims ({@link givesMore}): a looser level,
 * turning Trust its words on, or widening the reach from `own` to `all`, each
 * on its own and in any mix. The hold binds to the exact input (the program
 * and its new values) and to the program as the sheet showed it, so a
 * confirmation cannot be spent on another program, a wider change, or a
 * program changed while the sheet was up. Revoking, and an update that only
 * lowers, narrows or renames, take the person bar alone.
 *
 * @module services/core/auth/programs/program-capabilities
 */
import {
  ProgramCreateInputSchema,
  ProgramCreatedSchema,
  ProgramListInputSchema,
  ProgramListPageSchema,
  ProgramRevokeInputSchema,
  ProgramUpdateInputSchema,
  ProgramViewSchema,
  PROGRAM_LEVELS,
  PROGRAM_NAME_MAX,
  programGains,
  programLevelName,
  type ProgramGain,
  type ProgramLevel,
  type ProgramUpdateInput,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import { isNoLooserThan } from '@dorkos/shared/permission-semantics';
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { z } from 'zod';
import type { Db } from '@dorkos/db';

import {
  defineCapability,
  invalidCursor,
  sealHeldState,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import { keysetPage } from '../../../../lib/paging/keyset-page.js';
import { logger } from '../../../../lib/logger.js';
import type { RecordAuditInput } from '../../../record/audit/audit-trail.js';
import {
  deleteProgram,
  getProgram,
  listPrograms,
  writeProgram,
  type ProgramChange,
  type StoredProgram,
} from './program-store.js';
import {
  noOwnerRefusal,
  programChanged,
  programNotFound,
  programPersonOnly,
  savedKeyRefusal,
} from './program-refusals.js';
import type { SavedKeyRef } from './saved-key.js';
import { closeForProgram, closeTerminalsAbove } from './live-program-connections.js';

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Present when the server holds its key store; gates the `program` domain. */
    programDeps?: ProgramDeps;
  }
}

/** What the programs' capabilities read and write. */
export interface ProgramDeps {
  /** The server's database: the key table and `program_callers`. */
  readonly db: Db;
  /** Which key is the command line's own. */
  readonly savedKey: SavedKeyRef;
  /** The install owner's account id, or `undefined` before one exists. */
  readonly ownerId: () => string | undefined;
  /** Make a key owned by `ownerId`, through Better Auth's server API. */
  readonly createKey: (ownerId: string, name: string) => Promise<{ id: string; key: string }>;
  /** Delete a key and its row: for a key made by a create that then failed. */
  readonly removeKey: (keyId: string) => void;
  /** Records one audit event in the request's scope: the person who made the change. */
  readonly audit: (input: RecordAuditInput) => void;
  /** Called after a program changes or goes, to raise or close the owner's carried-over notice. */
  readonly onChange?: () => void;
  /** Called after a program is revoked, with its key's id: its claims on work end (DOR-5463). */
  readonly onRevoked?: (keyId: string) => void;
  /** When a remote tool last used a key over MCP, from the audit trail (DOR-4206). */
  readonly lastRemoteUse?: (keyId: string) => string | null;
}

/** What the person bar's refusals say on these doors. */
const PERSON_COPY = {
  code: 'person_only',
  subject: 'programs',
  agent: 'Agents can’t manage programs. Programs are managed in the app, in Settings.',
} as const;

/** The person-only door every program capability takes. */
function door(method: HttpSurface['method'], path: string, success?: 201 | 204): HttpSurface {
  return {
    method,
    path,
    stability: 'preview',
    audience: 'person',
    callerBar: 'person',
    personCopy: PERSON_COPY,
    ...(success ? { success } : {}),
  };
}

/** Why no agent reaches these, for the catalog. */
const PERSON_ONLY_NOTE = 'a person’s own API keys and what each may do; no agent manages them';

/** What the front-door bar names in its refusal. */
const SUBJECT = 'programs';

/** The deps, or a wiring bug caught at boot by `assertDeps`. */
function programDepsOf(deps: CapabilityDeps): ProgramDeps {
  if (!deps.programDeps) {
    throw new Error('Program capability invoked without programDeps in the registry bag.');
  }
  return deps.programDeps;
}

/** The person, never a key: the person bar's own pass must say no program credential came. */
function requirePerson(context: CapabilityHandlerContext): void {
  if (context.personBar?.caller !== 'person') throw programPersonOnly();
}

/** The owner whose programs these are; none yet reads as an empty list or a refusal. */
function ownerOf(deps: ProgramDeps): string {
  const owner = deps.ownerId();
  if (owner === undefined) throw noOwnerRefusal();
  return owner;
}

/** The lowest level, Read only, standing in for none. */
const LOWEST: ProgramLevel = PROGRAM_LEVELS['Read only'];

/** A stored level, the lowest standing in for none. */
function effective(level: ProgramLevel | null): ProgramLevel {
  return level ?? LOWEST;
}

/**
 * Whether a change gives a program more than it has: any one gain is enough,
 * so a change that lowers one thing and raises another gives more.
 *
 * @param stored - The program as stored now.
 * @param change - The change asked for.
 */
function givesMore(stored: StoredProgram, change: ProgramChange): boolean {
  return programGains(stored, change).length > 0;
}

/** Whether a change would raise the command line's saved key or trust its words. */
function raisesSavedKey(stored: StoredProgram, change: ProgramChange): boolean {
  if (change.wordsTrusted === true) return true;
  return change.level !== undefined && !isNoLooserThan(LOWEST, effective(change.level));
}

/**
 * A name as the sheet and the audit show it: control and direction characters
 * removed, so a name made through any door can't reorder the line it sits in.
 *
 * @param name - The name as stored or asked for.
 */
function shownName(name: string): string {
  return sanitizeIdentity(name, PROGRAM_NAME_MAX) ?? 'Program';
}

/** A program as its owner sees it. */
function viewOf(program: StoredProgram, savedKeyId: string | undefined): ProgramView {
  return { ...program, savedKey: program.programId === savedKeyId };
}

/** What a stored program is, as the hold binds it: everything a change compares against. */
function fingerprintOf(program: StoredProgram): string {
  const { programId, name, level, wordsTrusted, reach, carriedOver, enabled } = program;
  return JSON.stringify({ programId, name, level, wordsTrusted, reach, carriedOver, enabled });
}

/** A change as a list of fields for the audit log: never a key. */
function auditChange(before: StoredProgram | undefined, change: ProgramChange): AuditChange[] {
  const out: AuditChange[] = [];
  if (change.name !== undefined) {
    out.push({ field: 'name', ...(before ? { before: before.name } : {}), after: change.name });
  }
  if (change.level !== undefined) {
    out.push({
      field: 'level',
      ...(before ? { before: before.level } : {}),
      after: change.level,
    });
  }
  if (change.wordsTrusted !== undefined) {
    out.push({
      field: 'wordsTrusted',
      ...(before ? { before: before.wordsTrusted } : {}),
      after: change.wordsTrusted,
    });
  }
  if (change.reach !== undefined) {
    out.push({ field: 'reach', ...(before ? { before: before.reach } : {}), after: change.reach });
  }
  return out;
}

/**
 * The sheet's quiet lines: what the program would be, in plain words, its
 * level by the name an agent's Files & commands picker gives it.
 */
function sheetNotes(change: ProgramChange): string[] {
  const notes: string[] = [];
  if (change.level !== undefined) notes.push(`Level: ${programLevelName(change.level)}.`);
  if (change.wordsTrusted !== undefined) {
    notes.push(
      change.wordsTrusted ? 'Its messages count as yours.' : 'Its messages show as a program’s.'
    );
  }
  if (change.reach !== undefined) {
    notes.push(
      change.reach === 'all'
        ? 'It can read every chat and the files DorkOS can open.'
        : 'It reads only its own chats.'
    );
  }
  return notes;
}

/** What each gain lets a program do, as the sheet's line says it. */
function gainText(gain: ProgramGain, change: ProgramChange): string {
  if (gain === 'level')
    return `work at the ${programLevelName(effective(change.level ?? null))} level`;
  return gain === 'wordsTrusted'
    ? 'count its messages as yours'
    : 'read every chat and the files DorkOS can open';
}

/**
 * The sheet's line for an update that gives more: the one thing it gives, or,
 * for several, that it gives more, with the notes saying what.
 *
 * @param stored - The program as stored now.
 * @param change - The change asked for.
 */
function updateReason(stored: StoredProgram, change: ProgramChange): string {
  const gains = programGains(stored, change);
  const name = shownName(stored.name);
  return gains.length === 1
    ? `Let ${name} ${gainText(gains[0]!, change)}.`
    : `Give ${name} more power.`;
}

/** The changed fields of an update, the program id left out. */
function changeOf(input: ProgramUpdateInput): ProgramChange {
  const { programId: _programId, ...change } = input;
  return change;
}

/** The program an update names, under the owner, or `undefined`. */
function storedFor(deps: CapabilityDeps, programId: string): StoredProgram | undefined {
  const programs = programDepsOf(deps);
  const owner = programs.ownerId();
  return owner === undefined ? undefined : getProgram(programs.db, owner, programId);
}

/** `program.create`: make a key, with its level, switch and reach, once the owner confirms. */
const createProgramCapability = defineCapability({
  id: 'program.create',
  title: 'Make a program',
  description:
    'Make an API key for a program, with a name, a level, whether its messages count as yours, ' +
    'and what it may read. The key is shown once, in `key`, and never again. Held until the ' +
    'owner confirms it’s them, at this computer.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  confirmFirst: {
    bar: 'front-door',
    kind: 'api-key.create',
    subject: SUBJECT,
    sheet: (deps, input) => {
      ownerOf(programDepsOf(deps));
      return {
        target: shownName(input.name),
        reason: `Make a program named ${shownName(input.name)}.`,
        notes: sheetNotes({
          level: input.level ?? null,
          wordsTrusted: input.wordsTrusted ?? false,
          reach: input.reach ?? 'own',
        }),
        bound: input,
      };
    },
  },
  input: ProgramCreateInputSchema,
  output: ProgramCreatedSchema,
  surfaces: { http: { ...door('post', '/api/programs', 201), noStore: true } },
  invoke: async (deps, input, context) => {
    requirePerson(context);
    const programs = programDepsOf(deps);
    const owner = ownerOf(programs);
    const created = await programs.createKey(owner, input.name);
    const change: ProgramChange = {
      level: input.level ?? null,
      wordsTrusted: input.wordsTrusted ?? false,
      reach: input.reach ?? 'own',
    };
    let made: StoredProgram | undefined;
    try {
      writeProgram(programs.db, created.id, change, owner);
      made = getProgram(programs.db, owner, created.id);
      if (!made) throw programNotFound();
      programs.audit({
        action: 'program.created',
        operation: 'create',
        target: { type: 'program', id: made.programId, name: made.name },
        outcome: 'ok',
        change: auditChange(undefined, { name: made.name, ...change }),
        summary: `Made the program ${shownName(made.name)}`,
      });
    } catch (error) {
      // Nobody saw this key: take it back rather than leave one with no settings.
      programs.removeKey(created.id);
      throw error;
    }
    return { ...viewOf(made, await programs.savedKey.id()), key: created.key };
  },
});

/** `program.list`: the owner's programs, newest made first, a page at a time. */
const listProgramsCapability = defineCapability({
  id: 'program.list',
  title: 'See your programs',
  description:
    'Your API keys and what each may do: its level, whether its messages count as yours, and ' +
    'what it may read. Never a key. Newest first, a page at a time: pass `nextCursor` back as ' +
    '`cursor` for the next. A key made or revoked while paging can repeat or be missed.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ProgramListInputSchema,
  output: ProgramListPageSchema,
  surfaces: { http: door('get', '/api/programs') },
  invoke: async (deps, query, context) => {
    requirePerson(context);
    const programs = programDepsOf(deps);
    const owner = programs.ownerId();
    const all = owner === undefined ? [] : listPrograms(programs.db, owner);
    const page = keysetPage(
      'programs',
      all,
      (program) => [program.createdAt, program.programId],
      query,
      invalidCursor
    );
    const savedKeyId = await programs.savedKey.id();
    return {
      programs: page.items.map((program) => ({
        ...viewOf(program, savedKeyId),
        lastUsedRemotelyAt: programs.lastRemoteUse?.(program.programId) ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  },
});

/**
 * `program.update`: rename a program, or change its level, switch or reach.
 *
 * @internal Exported for testing.
 */
export const updateProgramCapability = defineCapability({
  id: 'program.update',
  title: 'Change a program',
  description:
    'Rename a program, or change its level, whether its messages count as yours, or what it may ' +
    'read. A change that gives it more is held until the owner confirms it’s them; one that ' +
    'only lowers, narrows or renames runs at once. The command line’s own key is never raised.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  confirmFirst: {
    bar: 'front-door',
    kind: 'api-key.update',
    subject: SUBJECT,
    // Decided from the stored program, never from the request: a program that
    // is not the owner's is not held, and the handler answers it as missing.
    when: (input, deps) => {
      const stored = storedFor(deps, input.programId);
      return stored !== undefined && givesMore(stored, changeOf(input));
    },
    sheet: (deps, input) => {
      const stored = storedFor(deps, input.programId);
      if (!stored) throw programNotFound();
      const change = changeOf(input);
      // Nothing a password could change: the saved key is refused before any hold.
      if (
        stored.programId === programDepsOf(deps).savedKey.idNow() &&
        raisesSavedKey(stored, change)
      ) {
        throw savedKeyRefusal();
      }
      return {
        target: shownName(stored.name),
        reason: updateReason(stored, change),
        // The reason already says it when reading more is the one thing gained.
        notes: sheetNotes(
          programGains(stored, change).join() === 'reach' ? { ...change, reach: undefined } : change
        ),
        bound: input,
        heldState: fingerprintOf(stored),
      };
    },
  },
  input: ProgramUpdateInputSchema,
  output: ProgramViewSchema,
  surfaces: { http: door('patch', '/api/programs/{programId}') },
  invoke: async (deps, input, context) => {
    requirePerson(context);
    const programs = programDepsOf(deps);
    // Before the read, so nothing awaits between reading the program and writing it.
    const savedKeyId = await programs.savedKey.id();
    const owner = programs.ownerId();
    const stored =
      owner === undefined ? undefined : getProgram(programs.db, owner, input.programId);
    if (!owner || !stored) throw programNotFound();
    const change = changeOf(input);
    if (stored.programId === savedKeyId && raisesSavedKey(stored, change)) throw savedKeyRefusal();
    if (givesMore(stored, change)) {
      // The program must be the one the sheet showed (sealed by the registry).
      if (
        context.heldState === undefined ||
        sealHeldState(fingerprintOf(stored)) !== context.heldState
      ) {
        throw programChanged();
      }
    }
    writeProgram(programs.db, stored.programId, change, owner);
    // Its clients connect again under the narrower reach.
    if (stored.reach === 'all' && change.reach === 'own') {
      closeForProgram(stored.programId, 'changed');
    }
    const updated = getProgram(programs.db, owner, stored.programId);
    if (!updated) throw programNotFound();
    closeTerminalsAbove(updated.programId, updated.level);
    programs.audit({
      action: 'program.updated',
      operation: 'modify',
      target: { type: 'program', id: updated.programId, name: updated.name },
      outcome: 'ok',
      change: auditChange(stored, change),
      summary: `Changed the program ${shownName(updated.name)}`,
    });
    if (change.reach !== undefined) programs.onChange?.();
    return viewOf(updated, savedKeyId);
  },
});

/** `program.revoke`: delete a key and what was set for it; refused from the next request. */
const revokeProgramCapability = defineCapability({
  id: 'program.revoke',
  title: 'Revoke a program',
  description:
    'Delete a program’s key and what was set for it. Its next request is refused. This can’t ' +
    'be undone; make a new key to give it access again.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ProgramRevokeInputSchema,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: { http: door('delete', '/api/programs/{programId}', 204) },
  invoke: async (deps, { programId }, context) => {
    requirePerson(context);
    const programs = programDepsOf(deps);
    const owner = programs.ownerId();
    const stored = owner === undefined ? undefined : getProgram(programs.db, owner, programId);
    if (!stored) throw programNotFound();
    deleteProgram(programs.db, stored.programId);
    closeForProgram(stored.programId, 'ended');
    programs.audit({
      action: 'program.revoked',
      operation: 'remove',
      target: { type: 'program', id: stored.programId, name: stored.name },
      outcome: 'ok',
      summary: `Revoked the program ${shownName(stored.name)}`,
    });
    // The revoke already happened: a failure ending its claims never turns it into an error.
    // The claim sweep ends them by its next run at the latest.
    try {
      programs.onRevoked?.(stored.programId);
    } catch (err) {
      logger.warn('[Programs] Could not end a revoked program’s claims', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
    programs.onChange?.();
  },
});

/** The programs domain. */
export const programDomain: CapabilityDomain = {
  name: 'program',
  capabilities: [
    createProgramCapability,
    listProgramsCapability,
    updateProgramCapability,
    revokeProgramCapability,
  ],
};

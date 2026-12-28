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
 * turning Trust its words on, widening the reach from `own` to `all`, or
 * turning on Files on this computer, each on its own and in any mix. The hold binds to the exact input (the program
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
  programGains,
  type ProgramUpdateInput,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import { isNoLooserThan } from '@dorkos/shared/permission-semantics';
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
import { auditChange, shownName, sheetNotes, updateNotes, updateReason } from './program-words.js';
import {
  filesNeedAllChats,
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
  /** Called after a program changes or goes, to raise or close the owner's notices about keys. */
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
    stability: 'stable',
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
  const lowest = PROGRAM_LEVELS['Read only'];
  return change.level !== undefined && !isNoLooserThan(lowest, change.level ?? lowest);
}

/** A program as its owner sees it. */
function viewOf(program: StoredProgram, savedKeyId: string | undefined): ProgramView {
  return { ...program, savedKey: program.programId === savedKeyId };
}

/** What a stored program is, as the hold binds it: everything a change compares against. */
function fingerprintOf(program: StoredProgram): string {
  const { programId, name, level, wordsTrusted, reach, files, carriedOver, enabled } = program;
  return JSON.stringify({
    programId,
    name,
    level,
    wordsTrusted,
    reach,
    files,
    carriedOver,
    enabled,
  });
}

/**
 * What an update changes, the program id left out. Narrowing a program to its
 * own chats turns its files off, so the change says so and the audit shows it.
 */
function changeOf(input: ProgramUpdateInput, stored: StoredProgram): ProgramChange {
  const { programId: _programId, ...change } = input;
  return change.reach === 'own' && stored.files === true ? { ...change, files: false } : change;
}

/** Refuse files for a program that reads only its own chats once the change is made. */
function requireAllChatsForFiles(stored: StoredProgram, change: ProgramChange): void {
  if (change.files === true && (change.reach ?? stored.reach) === 'own') throw filesNeedAllChats();
}

/** The fields the owner's Inbox notices are worked out from. */
function movesNotices(change: ProgramChange): boolean {
  return change.reach !== undefined || change.files !== undefined || change.level !== undefined;
}

/** The program an update names, under the owner, or `undefined`. */
function storedFor(deps: CapabilityDeps, programId: string): StoredProgram | undefined {
  const programs = programDepsOf(deps);
  const owner = programs.ownerId();
  return owner === undefined ? undefined : getProgram(programs.db, owner, programId);
}

/** `program.create`: make a key, with its level, reach and switches, once the owner confirms. */
const createProgramCapability = defineCapability({
  id: 'program.create',
  title: 'Make a program',
  description:
    'Make an API key for a program, with a name, a level, whether its messages count as yours, ' +
    'what it may read, and whether it has files. The key is shown once, in `key`, and never again. Held until the ' +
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
          files: input.files ?? false,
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
      files: input.files ?? false,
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
    'Your API keys and what each may do: its level, whether its messages count as yours, ' +
    'what it may read, and whether it has files. Never a key. Newest first, a page at a time: pass `nextCursor` back as ' +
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
 * `program.update`: rename a program, or change its level, reach or switches.
 *
 * @internal Exported for testing.
 */
export const updateProgramCapability = defineCapability({
  id: 'program.update',
  title: 'Change a program',
  description:
    'Rename a program, or change its level, whether its messages count as yours, what it may ' +
    'read, or whether it has files. A change that gives it more is held until the owner confirms it’s them; one that ' +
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
      return stored !== undefined && givesMore(stored, changeOf(input, stored));
    },
    sheet: (deps, input) => {
      const stored = storedFor(deps, input.programId);
      if (!stored) throw programNotFound();
      const change = changeOf(input, stored);
      // Nothing a password could change: the saved key is refused before any hold.
      if (
        stored.programId === programDepsOf(deps).savedKey.idNow() &&
        raisesSavedKey(stored, change)
      ) {
        throw savedKeyRefusal();
      }
      requireAllChatsForFiles(stored, change);
      return {
        target: shownName(stored.name),
        reason: updateReason(stored, change),
        notes: updateNotes(stored, change),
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
    const change = changeOf(input, stored);
    if (stored.programId === savedKeyId && raisesSavedKey(stored, change)) throw savedKeyRefusal();
    requireAllChatsForFiles(stored, change);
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
    if (movesNotices(change)) programs.onChange?.();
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

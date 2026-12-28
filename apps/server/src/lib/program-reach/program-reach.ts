/**
 * A program's reach and level, as every door reads them (spec
 * `send-to-an-agent` §7.3, §8.7 and §12.1, DOR-5325).
 *
 * A key's reach is `own` (its own conversations) or `all` (all chats), set by
 * its owner beside its level in `program_callers`. For a key with `own` reach,
 * and for every peer, a door that takes a chat id or carries a chat's content
 * either checks the seat (the chat's `agent_send_seats` row holds the caller's
 * key) or is the person's only. This module answers the two facts those doors
 * need: whose seats bound this caller, and whether a chat is seated under it.
 * The table of doors is `chat-doors.ts`.
 *
 * Closed by default: until boot installs the store, and for a key with no row,
 * a key reads as `own` reach at the lowest level with its words marked, and no
 * chat is seated under anyone.
 *
 * @module lib/program-reach/program-reach
 */
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { ProgramLevelSchema, PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { agentSendSeats, and, eq, inArray, programCallers, type Db } from '@dorkos/db';
import { readCallerPrincipal } from '../caller-principal.js';
import { chatCapabilityAnswer, opensNamedChat } from './chat-doors.js';
import type { FilesHold } from './file-doors.js';
import { ownReachRefusal } from './no-key-doors.js';
import type { RequestFacts } from '../../http/request-facts.js';

/** What a key may read: its own conversations, or all chats. */
type ProgramReach = 'own' | 'all';

/** The lowest level, `{ asks: 'always', reach: 'read' }`: every action past reading waits. */
export const LOWEST_LEVEL: TurnPermissionLevel = PROGRAM_LEVELS['Read only'];

/** What the owner set for one key, as the doors read it. */
interface ProgramSetting {
  /** Its reach; `own` for a key with no row. */
  readonly reach: ProgramReach;
  /** Its level, or null for the lowest. */
  readonly level: TurnPermissionLevel | null;
  /** Whether its words count as the owner's own. */
  readonly wordsTrusted: boolean;
  /** Whether its owner turned on Files on this computer. Absent, never asked, counts as off. */
  readonly files?: boolean;
}

/** Where the doors read programs and seats from; boot installs the database's. */
export interface ProgramReachStore {
  /** The key's row, or `undefined` for a key with none. */
  setting(keyId: string): ProgramSetting | undefined;
  /** Which of these chats hold a seat under this caller key. */
  seated(callerKey: string, sessionIds: readonly string[]): Set<string>;
  /** The command line's saved key's record id, when known (§7.4). */
  savedKeyId(): string | undefined;
  /** The same, reading the key's file again first when it changed. */
  readSavedKeyId?(): Promise<string | undefined>;
}

let store: ProgramReachStore | null = null;

/**
 * Install where programs and seats are read, or `null` to read nothing (tests).
 *
 * @param next - The store; {@link programReachStoreFor} builds the database's.
 */
export function installProgramReach(next: ProgramReachStore | null): void {
  store = next;
}

/** A stored level, or null for the lowest: anything that does not parse is the lowest. */
function levelOf(json: string | null): TurnPermissionLevel | null {
  if (json === null) return null;
  try {
    const parsed = ProgramLevelSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The store over the server's database.
 *
 * @param db - The server's database, which holds `program_callers` and `agent_send_seats`.
 * @param savedKeyId - The command line's saved key's id as last read.
 * @param readSavedKeyId - The same, reading its file again first when it changed.
 */
export function programReachStoreFor(
  db: Db,
  savedKeyId: () => string | undefined,
  readSavedKeyId?: () => Promise<string | undefined>
): ProgramReachStore {
  return {
    setting(keyId) {
      const row = db
        .select({
          reach: programCallers.reach,
          levelJson: programCallers.levelJson,
          wordsTrusted: programCallers.wordsTrusted,
          files: programCallers.files,
        })
        .from(programCallers)
        .where(eq(programCallers.keyId, keyId))
        .get();
      if (!row) return undefined;
      return {
        reach: row.reach,
        level: levelOf(row.levelJson),
        wordsTrusted: row.wordsTrusted,
        files: row.files === true,
      };
    },
    seated(callerKey, sessionIds) {
      if (sessionIds.length === 0) return new Set();
      const rows = db
        .select({ sessionId: agentSendSeats.sessionId })
        .from(agentSendSeats)
        .where(
          and(
            eq(agentSendSeats.callerKey, callerKey),
            inArray(agentSendSeats.sessionId, [...sessionIds])
          )
        )
        .all();
      return new Set(rows.map((row) => row.sessionId));
    },
    savedKeyId,
    ...(readSavedKeyId ? { readSavedKeyId } : {}),
  };
}

/** The caller key a program's seats are written under (§6.2). */
function programCallerKey(keyId: string): string {
  return `program:${keyId}`;
}

/**
 * A program's reach: its row's, else `own`. A store that fails reads `own`.
 *
 * @param keyId - The key's record id.
 */
function programReachOf(keyId: string): ProgramReach {
  try {
    return store?.setting(keyId)?.reach ?? 'own';
  } catch {
    return 'own';
  }
}

/**
 * Whether a key may reach all chats, for noting what it holds open
 * (`services/core/auth/programs/live-program-connections.ts`), never for
 * letting it in. A row that can't be read counts as all chats, so a later look
 * at the key compares against the widest it could have had.
 *
 * @param keyId - The key's record id.
 */
function mayReachAllChats(keyId: string): boolean {
  try {
    return store?.setting(keyId)?.reach === 'all';
  } catch {
    return true;
  }
}

/** What a key could do as it was verified, for what it goes on to hold open. */
export interface VerifiedProgram {
  /**
   * Present when a key may have reached all chats as it was verified, for what it goes
   * on to hold open (`services/core/auth/programs/live-program-connections.ts`).
   * A record of that moment, never an authority: a door reads the reach itself.
   */
  readonly reachedAll?: true;
  /** The key's level at that moment, kept for the same use and no authority either. */
  readonly levelThen?: TurnPermissionLevel;
}

/**
 * What a key may do now, noted as it is verified. A row that can't be read
 * notes the most a key can have, as {@link mayReachAllChats} does.
 *
 * @param keyId - The key's record id.
 */
export function verifiedProgram(keyId: string): VerifiedProgram {
  let levelThen: TurnPermissionLevel;
  try {
    levelThen = store?.setting(keyId)?.level ?? LOWEST_LEVEL;
  } catch {
    levelThen = PROGRAM_LEVELS['Full autonomy'];
  }
  return { levelThen, ...(mayReachAllChats(keyId) && { reachedAll: true as const }) };
}

/**
 * The bound and mark a program's turn carries (§7.3, §12.1): its own level as
 * a bound (the lowest when unset), and the outside mark unless its owner
 * trusted its words. The command line's saved key is always the lowest level
 * and marked, whatever its row says (§7.4). A store that fails reads as the
 * lowest, marked.
 *
 * @param keyId - The key's record id.
 */
export function programTurnOf(keyId: string): {
  readonly bound: TurnPermissionLevel;
  readonly marked: boolean;
} {
  try {
    if (!store || store.savedKeyId() === keyId) return { bound: LOWEST_LEVEL, marked: true };
    const setting = store.setting(keyId);
    return { bound: setting?.level ?? LOWEST_LEVEL, marked: !(setting?.wordsTrusted ?? false) };
  } catch {
    return { bound: LOWEST_LEVEL, marked: true };
  }
}

/**
 * Whether a level is Full autonomy: any other, one added later included, is not.
 *
 * @param level - The level.
 */
export function isFullAutonomy({ asks, reach }: TurnPermissionLevel): boolean {
  return asks === 'never' && reach === 'everything';
}

/**
 * Why a key has no files, or `undefined` when it has them: it reads all chats,
 * and its owner turned on Files on this computer or set it to Full autonomy.
 * Full counts only while the key is at Full, so nothing is saved for it, and
 * the saved key never counts as Full (§7.4). Read on every question. A key with
 * no record id, or one whose settings can't be read, has none.
 *
 * @param keyId - The key's record id, when it has one.
 */
export function filesHoldOf(keyId: string | undefined): FilesHold | undefined {
  if (keyId === undefined) return 'own';
  try {
    const setting = store?.setting(keyId);
    if (setting?.reach !== 'all') return 'own';
    if (setting.files) return undefined;
    return isFullAutonomy(programTurnOf(keyId).bound) ? undefined : 'all';
  } catch {
    return 'own';
  }
}

/**
 * Whether a key is the command line's saved one (§7.4), so a key saved a moment
 * ago counts at once. A store that fails, or none, says no.
 *
 * @param keyId - The key's record id.
 */
export async function isSavedKey(keyId: string): Promise<boolean> {
  try {
    const saved = store?.readSavedKeyId ? await store.readSavedKeyId() : store?.savedKeyId();
    return saved === keyId;
  } catch {
    return false;
  }
}

/**
 * Whose seats bound a caller: the caller key a chat's seat must hold, and the
 * two answers every door asks of it. It carries its answers so the readers and
 * the registry's gate ask them without reaching into this module.
 */
export interface SeatScope {
  /** `program:<key id>` or `peer:<credential>`. */
  readonly callerKey: string;
  /** Which of these chats are seated under this caller. */
  seated(sessionIds: readonly string[]): Set<string>;
  /** Why this caller may not make this capability call, or `undefined` when it may. */
  refusal(capabilityId: string, input: unknown): SeatRefusal | undefined;
}

/**
 * A chat a seat-bound caller may not reach answers as one that does not exist:
 * the chat doors' own answer (`readableChatId`), unless the row names its own.
 */
const NO_SUCH_CHAT = { error: 'No chat with that id.', code: 'SESSION_NOT_FOUND' };

/** What a person-only chat capability tells a peer, whose reach nobody can widen (§8.7). */
const PEER_PERSON_ONLY = { error: 'Only the person can open this.', code: 'person_only' };

/** A capability call a seat-bound caller may not make, as the tool error it answers. */
interface SeatRefusal {
  /** A sentence for the caller. */
  readonly error: string;
  /** The chat doors' missing-chat code for a chat past its seats, `person_only` for the person's own. */
  readonly code: string;
}

/**
 * The scope for one caller key.
 *
 * @param callerKey - `program:<key id>` or `peer:<credential>`.
 */
function scopeFor(callerKey: string): SeatScope {
  const scope: SeatScope = {
    callerKey,
    seated: (sessionIds) => seatedChats(scope, sessionIds),
    refusal(capabilityId, input) {
      const answer = chatCapabilityAnswer(capabilityId);
      if (answer === undefined) return undefined;
      if (answer === 'person')
        return callerKey.startsWith('peer:')
          ? PEER_PERSON_ONLY
          : { error: ownReachRefusal(capabilityId), code: 'person_only' };
      if (answer.mayOpenChat && opensNamedChat(input)) return answer.missing ?? NO_SUCH_CHAT;
      const chatId = (input as Record<string, unknown> | null | undefined)?.[answer.seat];
      if (answer.ifNamed && chatId === undefined) return undefined;
      if (typeof chatId === 'string' && holdsSeat(scope, chatId)) return undefined;
      return answer.missing ?? NO_SUCH_CHAT;
    },
  };
  return scope;
}

/**
 * Whether an agent token resolved to a live agent: the one case where an
 * agent's own read rules replace a credential's seats. A token that did not
 * resolve, or one that is revoked or expired, leaves the credential's seats.
 *
 * @param identity - What the agent-identity step resolved, if anything.
 */
function isLiveAgent(identity: { readonly inactive?: unknown } | undefined): boolean {
  return identity !== undefined && identity.inactive === undefined;
}

/**
 * Whose seats bound this HTTP caller, or `undefined` when none do: a program
 * key with `own` reach is bound to its own seats, whatever else the request
 * carries, unless an agent token beside it resolved to a live agent (who has
 * its own read rules). A key with `all` reach and the person are not bound.
 *
 * @param facts - The request's facts.
 */
export function seatScopeOf(
  facts: Pick<RequestFacts, 'headers' | 'user' | 'agentIdentity'>
): SeatScope | undefined {
  if (isLiveAgent(facts.agentIdentity)) return undefined;
  // Read with no agent claim: an agent header alone never moves a key off its seats.
  const principal = readCallerPrincipal({ ...facts, headers: {}, agentIdentity: undefined });
  if (principal.kind !== 'program') return undefined;
  return programReachOf(principal.keyId) === 'all'
    ? undefined
    : scopeFor(programCallerKey(principal.keyId));
}

/**
 * Whose seats bound a caller on the outside MCP server (`/mcp`): a program key
 * with `own` reach, and every peer, which always has `own` (§8.7).
 *
 * @param caller - What the `/mcp` gate decided: the key's id, or the peer credential.
 *
 * @internal Exported for testing.
 */
export function mcpSeatScopeOf(caller: {
  readonly keyId?: string;
  readonly peer?: string;
}): SeatScope | undefined {
  if (caller.keyId !== undefined) {
    return programReachOf(caller.keyId) === 'all'
      ? undefined
      : scopeFor(programCallerKey(caller.keyId));
  }
  return caller.peer !== undefined ? scopeFor(`peer:${caller.peer}`) : undefined;
}

/**
 * Whose seats bound a caller on the outside MCP and A2A servers, from what
 * their credential check resolved: none for a live agent or a signed-in person,
 * else the key's or the peer's (`mcpSeatScopeOf`). A caller at this computer
 * with no token, or a key with no record id, is bound as the local token is.
 *
 * @param caller - The resolved agent, the session gate's user and the peer credential.
 */
export function outsideSeatScopeOf(caller: {
  readonly identity?: { readonly inactive?: unknown };
  readonly user?: { readonly credential?: string; readonly credentialId?: string | undefined };
  readonly peer?: string;
}): SeatScope | undefined {
  if (isLiveAgent(caller.identity)) return undefined;
  const { user, peer } = caller;
  if (user && user.credential !== 'api-key') return undefined;
  return mcpSeatScopeOf(
    user?.credentialId ? { keyId: user.credentialId } : { peer: peer ?? 'local-token' }
  );
}

/**
 * Which of these chats a seat-bound caller may reach. A store that fails, or
 * none installed, seats nothing.
 *
 * @param scope - Whose seats bound the caller.
 * @param sessionIds - The chats asked about.
 */
export function seatedChats(scope: SeatScope, sessionIds: readonly string[]): Set<string> {
  try {
    return store?.seated(scope.callerKey, sessionIds) ?? new Set();
  } catch {
    return new Set();
  }
}

/**
 * Whether a seat-bound caller may reach this chat.
 *
 * @param scope - Whose seats bound the caller.
 * @param sessionId - The chat.
 */
export function holdsSeat(scope: SeatScope, sessionId: string): boolean {
  return seatedChats(scope, [sessionId]).has(sessionId);
}

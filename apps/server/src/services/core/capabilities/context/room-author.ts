/**
 * The caller's room author, beside `context.caller` (ADR 261125-114705,
 * amendment 13; DOR-4978).
 *
 * A room author is the rooms-store row the caller writes and reads as: the id
 * a read cursor, a profile photo or a claimed identity is keyed on. It is NOT
 * the caller identity `context.caller` holds (spec `send-to-an-agent` §6.2);
 * it is the rooms store's answer for that same party, and it always names the
 * same party, or refuses. It says whose row a handler acts on, never whether
 * the caller may: the member gate stays the only judge of what is allowed.
 *
 * It is not a request fact. Those stay yes/no answers (amendment 5); this
 * carries an id, so it sits beside them, the same kind of server-made value as
 * `context.caller`:
 *
 * - **One ladder.** Only the HTTP dispatcher mints it, by handing
 *   {@link mintRoomAuthorPass} the room routes' own `resolveCaller` ladder
 *   (`routes/room-author-pass.ts`), so the member directory's `resolveMember`
 *   decides, with no second copy of its rungs.
 * - **Read or write comes from the declaration** (`roomAuthorAccess` on the
 *   capability), never from the handler, the input or the HTTP method. A
 *   capability that says nothing is a write.
 * - **Only on a capability's own REST path.** It is absent on `/invoke`, MCP,
 *   in-session and in-process calls, and absent means the handler refuses. It
 *   never falls back to the operator, the person or any default author.
 * - **The least.** A frozen `{ id, kind }`. Never a key, token, address,
 *   header, session or the registry.
 * - **Worked out once, and only when asked.** Resolving can bind the owner to
 *   the local author, so a handler that never reads it never triggers that.
 * - **The response is the refusal.** When resolving refuses (an agent
 *   token that doesn't verify, a write with no session once an owner exists),
 *   the pass keeps the refusal, and the dispatcher answers it with the room
 *   routes' own status and code whatever the handler did next
 *   ({@link roomAuthorRefusalOf}).
 *
 * A look-alike value built by hand, read off an input or a tool argument is
 * dropped: the registry opens only a pass this module minted.
 *
 * It is a bridge, not the target: once the profile and read state key on the
 * member rather than the rooms-store author (DOR-5536), this value is replaced
 * by the member the gate already hands a handler.
 *
 * @module services/core/capabilities/context/room-author
 */
import type { AuthorKind } from '@dorkos/shared/room-schemas';

/** Whose rooms-store row a call acts on: the author's id and kind, nothing else. */
export interface RoomAuthor {
  /** The rooms-store author id. */
  readonly id: string;
  /** Whether that author is a person or an agent, as the rooms store records it. */
  readonly kind: AuthorKind;
}

/** Whether the capability reads as the author or writes as them. */
export type RoomAuthorAccess = 'read' | 'write';

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * The caller's room author, minted only by {@link mintRoomAuthorPass}, and
     * only by the HTTP dispatcher on a capability's own REST path. A value that
     * is not a genuine pass is dropped by the registry.
     */
    roomAuthorPass?: RoomAuthorPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: the caller's room author, worked
     * out on the first call and the same on every later one. It says whose row
     * this is, never whether the caller may act on it. It throws the room
     * routes' refusal when the caller has none, and the HTTP door answers that
     * refusal whatever the handler does with it. Absent on every door but a
     * capability's own REST path, where a handler that needs it refuses.
     */
    readonly roomAuthor?: () => RoomAuthor;
  }
}

/** A minted room author: only this module constructs one. */
class RoomAuthorPassMarker {
  /** The reader a handler gets: resolves once, then answers or throws the same. */
  readonly read: () => RoomAuthor;
  #outcome: { readonly author: RoomAuthor } | { readonly refusal: unknown } | undefined;

  constructor(resolve: () => RoomAuthor) {
    this.read = Object.freeze(() => {
      if (this.#outcome === undefined) {
        try {
          const { id, kind } = resolve();
          this.#outcome = { author: Object.freeze({ id, kind }) };
        } catch (refusal) {
          this.#outcome = { refusal };
        }
      }
      if ('refusal' in this.#outcome) throw this.#outcome.refusal;
      return this.#outcome.author;
    });
    Object.freeze(this);
  }

  /** The refusal resolving threw, if a handler asked and it refused. */
  refusal(): unknown {
    const outcome = this.#outcome;
    return outcome && 'refusal' in outcome ? outcome.refusal : undefined;
  }
}

/** An opaque, frozen room author pass, minted by {@link mintRoomAuthorPass}. */
export type RoomAuthorPass = RoomAuthorPassMarker;

/**
 * Mint the pass for one call. Nothing resolves until a handler reads it.
 *
 * @param resolve - The room routes' caller resolution, bound to this request
 *   and the capability's declared access; it throws the room routes' refusal.
 */
export function mintRoomAuthorPass(resolve: () => RoomAuthor): RoomAuthorPass {
  return new RoomAuthorPassMarker(resolve);
}

/**
 * The refusal a handler met when it read the author, so the door answers it
 * even if the handler caught it and carried on; `undefined` when it met none
 * or never asked.
 *
 * @param pass - The pass the door minted for this call.
 */
export function roomAuthorRefusalOf(pass: RoomAuthorPass): unknown {
  return pass.refusal();
}

/**
 * The room author's half of the handler context: the reader inside a genuine
 * pass, and nothing for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function roomAuthorContext(supplied: { readonly roomAuthorPass?: unknown }): {
  readonly roomAuthor?: () => RoomAuthor;
} {
  const pass = supplied.roomAuthorPass;
  return pass instanceof RoomAuthorPassMarker ? { roomAuthor: pass.read } : {};
}

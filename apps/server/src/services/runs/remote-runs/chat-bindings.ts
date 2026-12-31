/**
 * Which computer each chat runs on (spec `space-computer-contract` §6.3; step
 * W15): `chat_computer_bindings`, written once by the `start_turn` handler in
 * the transaction that moves the chat's first remote run to `starting`, and
 * never moved (ADR-0255). After an agent moves, its old chats keep their
 * binding, so their runs wait `bound_elsewhere` rather than follow it.
 *
 * @module services/runs/remote-runs/chat-bindings
 */
import {
  chatComputerBindings,
  eq,
  isNull,
  sessionMetadata,
  type ChatComputerBindingRow,
  type Db,
} from '@dorkos/db';

/** One chat's binding, as it is written. */
export type ChatComputerBinding = Omit<ChatComputerBindingRow, 'settingsJson' | 'title'> &
  Partial<Pick<ChatComputerBindingRow, 'settingsJson' | 'title'>>;

/** The chats bound to another computer. */
export class ChatComputerBindings {
  /**
   * Read and write the bindings in one database.
   *
   * @param db - The machine store.
   */
  constructor(private readonly db: Db) {}

  /**
   * A chat's binding, or `undefined` when it is bound to no other computer.
   *
   * @param sessionId - The chat.
   */
  get(sessionId: string): ChatComputerBindingRow | undefined {
    return this.db
      .select()
      .from(chatComputerBindings)
      .where(eq(chatComputerBindings.sessionId, sessionId))
      .get();
  }

  /**
   * Every chat bound to a computer.
   *
   * @param hostId - The computer's record, as a `dork:host:` reference.
   */
  chatsOn(hostId: string): string[] {
    return this.db
      .select({ sessionId: chatComputerBindings.sessionId })
      .from(chatComputerBindings)
      .where(eq(chatComputerBindings.hostId, hostId))
      .all()
      .map((row) => row.sessionId);
  }

  /**
   * Bind a chat, unless it is bound already: the first write wins.
   *
   * @param binding - The chat, its computer, its agent and the runtime there.
   * @returns Whether this call bound it.
   */
  bind(binding: ChatComputerBinding): boolean {
    return (
      this.db.insert(chatComputerBindings).values(binding).onConflictDoNothing().run().changes > 0
    );
  }

  /**
   * Record a bound chat's runtime as its computer's forwarding runtime
   * (`session_metadata.runtime`), unless the chat already has one: the first
   * write wins (ADR-0255). Called in the binding's transaction.
   *
   * @param sessionId - The chat.
   * @param forwardingRuntime - `remote:<hostId>:<runtimeType>`.
   */
  bindRuntime(sessionId: string, forwardingRuntime: string): void {
    this.db
      .insert(sessionMetadata)
      .values({ sessionId, runtime: forwardingRuntime, createdAt: new Date().toISOString() })
      .onConflictDoUpdate({
        target: sessionMetadata.sessionId,
        set: { runtime: forwardingRuntime },
        setWhere: isNull(sessionMetadata.runtime),
      })
      .run();
  }
}

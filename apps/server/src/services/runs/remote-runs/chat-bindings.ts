/**
 * Which computer each chat runs on (spec `space-computer-contract` §6.3; step
 * W15): `chat_computer_bindings`, written once by the `start_turn` handler in
 * the transaction that moves the chat's first remote run to `starting`, and
 * never moved (ADR-0255). After an agent moves, its old chats keep their
 * binding, so their runs wait `bound_elsewhere` rather than follow it.
 *
 * @module services/runs/remote-runs/chat-bindings
 */
import { chatComputerBindings, eq, type ChatComputerBindingRow, type Db } from '@dorkos/db';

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
   * Bind a new chat once. A lost insert must roll back the first start
   * before its caller sends a turn to a computer that did not win it.
   *
   * @param binding - The chat, its computer, its agent and the runtime there.
   * @throws If the chat was already bound or the insert was ignored.
   */
  bind(binding: ChatComputerBinding): void {
    const saved = this.db.insert(chatComputerBindings).values(binding).onConflictDoNothing().run();
    if (saved.changes !== 1) throw new Error('Could not bind the chat to its computer');
  }
}

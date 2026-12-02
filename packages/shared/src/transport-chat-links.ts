/**
 * Continuing a started chat on another runtime, as the client reaches it
 * (ADR `261130-135004`). A slice of the `Transport` (`transport-slices.ts`).
 *
 * @module shared/transport-chat-links
 */
import type {
  ChatLinksResponse,
  ContinueOnRuntimeResponse,
  RuntimeMoveTarget,
} from './chat-links.js';

/** Which runtimes a chat can continue on, the move itself, and the links it leaves. */
export interface ChatLinkTransport {
  /**
   * Every other runtime on this computer, and whether this started chat can
   * continue there (`GET /api/sessions/:id/continue-on-runtime`).
   *
   * @param sessionId - The started chat.
   */
  getRuntimeMoveTargets(sessionId: string): Promise<RuntimeMoveTarget[]>;

  /**
   * Continue a started chat on another runtime, as a new chat with a summary
   * of this one (`POST /api/sessions/:id/continue-on-runtime`). Nothing runs
   * until the person sends a message there. Rejects with the server's
   * `message` and `status`.
   *
   * @param sessionId - The started chat.
   * @param runtime - The runtime to continue on.
   */
  continueOnRuntime(sessionId: string, runtime: string): Promise<ContinueOnRuntimeResponse>;

  /**
   * Where a chat came from and where it went (`GET /api/sessions/:id/links`).
   *
   * @param sessionId - The chat.
   */
  getChatLinks(sessionId: string): Promise<ChatLinksResponse>;
}

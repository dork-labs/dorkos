/**
 * Where a Codex turn launches (`AgentRuntime.launchFolders`), read the same way by the turn itself
 * and by the space before the turn starts.
 *
 * Resolution order (post-restart safe): per-send override, in-memory registry, the persisted
 * binding's cwd, a native thread's own folder, then the runtime's default root. The registry is empty
 * after a restart, so the persisted cwd is what keeps `codex exec` in the right dir. The default-root
 * floor guarantees the turn, the registry entry and the binding row always carry a real cwd: a
 * cwd-less session belongs to no project list and would be invisible in every sidebar (DOR-202).
 *
 * @module services/runtimes/codex/tool-turn/launch-folder
 */
import type { LaunchFolders } from '@dorkos/shared/session-folders';
import type { CodexNativeSessionReader } from '../native-session-reader.js';
import type { CodexSessionRegistry } from '../session-registry.js';
import type { CodexThreadMap } from '../thread-map.js';

/** Resolves a Codex turn's folder from the stores that can know it. */
export class CodexLaunchFolder {
  /**
   * Read from the runtime's own stores.
   *
   * @param registry - The chats this process tracks.
   * @param threadMap - The saved thread bindings.
   * @param native - Codex's own threads, for one DorkOS has not imported yet.
   * @param fallback - The runtime's default root.
   */
  constructor(
    private readonly registry: CodexSessionRegistry,
    private readonly threadMap: CodexThreadMap,
    private readonly native: CodexNativeSessionReader,
    private readonly fallback: string
  ) {}

  /**
   * The folder of a turn whose thread is already imported and seeded, as every turn does first.
   *
   * @param sessionId - The chat.
   * @param sent - The folder the turn is sent with, if any.
   */
  ofTurn(sessionId: string, sent: string | undefined): string {
    return this.known(sessionId, sent) ?? this.fallback;
  }

  /**
   * The folder a turn would launch in, before anything is imported. Writes nothing.
   *
   * @param sessionId - The chat.
   * @param sent - The folder the turn is sent with, if any.
   */
  async ahead(sessionId: string, sent: string | undefined): Promise<LaunchFolders> {
    const bound = this.known(sessionId, sent) ?? this.threadMap.get(sessionId);
    const native = bound ? undefined : await this.native.findSession(sessionId);
    return {
      cwd: native?.cwd ?? this.ofTurn(sessionId, sent),
      // A background command can finish in a later turn (`outside-text-reads.ts`).
      carriesReads: sent === undefined ? {} : { sentCwd: sent },
    };
  }

  /**
   * Bind only a verified imported thread; no SDK resume or model turn is started.
   *
   * @param sessionId - The chat.
   */
  async importNativeThread(sessionId: string): Promise<void> {
    if (this.threadMap.get(sessionId)) return;
    const native = await this.native.findSession(sessionId);
    if (!native?.cwd) return;
    this.registry.adoptNative(native);
    this.threadMap.setThreadId(sessionId, sessionId, native.cwd, {
      title: native.title,
      updatedAt: native.updatedAt,
    });
  }

  private known(sessionId: string, sent: string | undefined): string | undefined {
    return sent ?? this.registry.get(sessionId)?.cwd ?? this.threadMap.get(sessionId)?.cwd;
  }
}

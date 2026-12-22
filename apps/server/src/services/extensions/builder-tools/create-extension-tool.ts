/**
 * The `create_extension` tool's handler (DOR-3068): where an agent's new mini
 * app is created, whether its approval records the agent as its author, and
 * the Activity entry a Trusted approval leaves. The capability in
 * `./builder-tool-capabilities.ts` runs it (C9b). The deny helpers, the
 * proposer's name and the turn's marks come through
 * `AgentToolDeps.extensionsReach` (`./builder-tool-reach.ts`); with nothing
 * wired it refuses and creates nothing (Security S4).
 *
 * @module services/extensions/builder-tools/create-extension-tool
 */
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { reportExtensionInstalled } from '../../../lib/telemetry-events/product-events.js';
import { readyExtensionManager } from './builder-tools.js';

/**
 * Which session is creating an extension, read at CALL time (the SDK rekeys a
 * session mid-first-turn, as `TaskProvenanceResolver` explains).
 *
 * Present only on the in-session server, where the caller is one of our
 * agents. Absent on the external `/mcp` server, whose caller cannot be told
 * from an outsider, so nothing it creates is approved without a person.
 */
export type ExtensionCreatorResolver = () => {
  /** The calling agent's own folder, the key its agent's name resolves from. */
  agentPath?: string;
  /** The calling session, read for the turn's marks (DOR-3036). */
  sessionId?: string;
  /** Whether the calling turn, or background work it carries, runs under a ceiling. */
  ceilinged?: boolean;
  /** Whether the calling chat is set to Full autonomy. */
  chosenFull?: boolean;
  /** Set when neither the calling session nor a verified agent is known: an outsider's turn. */
  outsider?: boolean;
  /** Set when an agent identity was presented but DorkOS could not verify it. */
  unverified?: boolean;
};

/**
 * Handler factory for `create_extension` — scaffolds a new extension with
 * manifest, starter code, compiles, and enables it in one step.
 *
 * On the in-session server the caller is one of our agents, so a Trusted
 * install approves the new copy as it is created (ADR 261006-225605) and the
 * approval is recorded in Activity as `extension.auto_approved`, naming the
 * agent, the copy and the permissions it covers.
 *
 * An agent's extension is created in its own folder, at
 * `.dork/extensions/<name>` (DOR-3068), and the approval records that folder
 * as its author, so edits to its server half keep running without a click.
 * Not for a turn that read a stranger's words: that create keeps today's
 * approval rules and records no author, so every edit waits for a person. A
 * turn whose own folder is read-only (a mark that holds, or a ceiling) creates
 * nothing, and is told the rule and the personal-marketplace route instead
 * (DOR-4851).
 *
 * @param deps - Shared MCP tool dependencies
 * @param resolveCreator - Who is creating it; absent on the external `/mcp` server.
 */
export function createCreateExtensionHandler(
  deps: AgentToolDeps,
  resolveCreator?: ExtensionCreatorResolver
) {
  return async (args: {
    name: string;
    description?: string;
    template?: string;
    scope?: string;
  }) => {
    const ready = await readyExtensionManager(deps);
    if ('refusal' in ready) return ready.refusal;
    const { manager } = ready;
    // Unwired, the deny helpers cannot say whether the agent's own folder may be written:
    // refuse rather than create past them (Security S4).
    const reach = deps.extensionsReach;
    if (!reach) {
      return jsonContent(
        {
          error: 'Creating a mini app has nothing wired to check where it may go.',
          code: 'CREATE_EXTENSION_UNWIRED',
        },
        true
      );
    }

    const template = (args.template ?? 'dashboard-card') as
      'dashboard-card' | 'right-panel-tab' | 'command' | 'settings-panel' | 'data-provider';
    const scope = (args.scope ?? 'global') as 'global' | 'local';

    try {
      // The creating agent's folder: its extension is created there, and keeps
      // path trust only while it runs separately inside it (DOR-3068).
      const creator = resolveCreator?.();
      // An agent DorkOS could not verify has no folder it may be trusted with, and the scope
      // argument must not stand in for one: nothing is created and nothing approves (C9b-7).
      if (creator?.unverified === true) {
        return jsonContent({
          status: 'not_created',
          reason: 'agent_unverified',
          message:
            "DorkOS couldn't confirm which agent is asking, so it created nothing. Try again.",
        });
      }
      const agentPath = creator?.agentPath;
      // A turn whose file tools may not write the agent's own folder (DOR-4851) gets the rule and
      // the route that works instead: a copy made there now could never be changed this turn,
      // and its id would stand in the way of the same app published to the personal marketplace.
      if (
        agentPath &&
        reach.ownExtensionsDeniable(agentPath) &&
        (creator?.ceilinged === true ||
          reach.ownExtensionsHeldByMark(creator?.sessionId, agentPath))
      ) {
        if (creator?.ceilinged !== true) {
          const turn = { sessionId: creator?.sessionId, agentPath };
          reach.recordMarkRefused(turn, 'create_extension', 'create-extension');
        }
        return jsonContent({
          status: 'not_created',
          reason: 'own_folder_read_only',
          message: reach.ownExtensionsReadOnlyMessage(),
        });
      }
      // New code follows the agent's level (DOR-3440): at Full it approves itself with one
      // Activity line. Below Full, under a ceiling or holding a network mark (a raise, which a mark
      // still holds back), it waits for a person and is pinned to its files, so an edit waits again.
      // A turn that carries the outsider mark, or read outside words, or that nobody can name,
      // never approves its own mini app, at Full or not: it waits for a yes from someone other
      // than the asker (C9b-7). The mark is read by the session, or wide by the agent without one.
      const approves =
        creator?.chosenFull === true &&
        creator.ceilinged !== true &&
        creator.outsider !== true &&
        !reach.turnReadOutsideWords(creator.sessionId, agentPath);
      const result = await manager.createExtension({
        name: args.name,
        description: args.description,
        template,
        scope,
        approveIfTrusted: resolveCreator !== undefined && approves,
        ...(agentPath ? { agentHome: agentPath, recordAuthor: approves } : {}),
      });
      reportExtensionInstalled('local');
      if (result.autoApproved) {
        const name = (await reach.resolveProposerName(agentPath)) ?? 'An agent';
        await deps.activityService?.emit({
          actorType: 'agent',
          actorLabel: name,
          ...(agentPath ? { actorId: agentPath } : {}),
          category: 'config',
          eventType: 'extension.auto_approved',
          resourceType: 'extension',
          resourceId: result.id,
          resourceLabel: result.id,
          summary: `${name} created extension ${result.id}, approved to run because agents are trusted`,
          metadata: { path: result.path, permissions: result.autoApproved },
        });
      }
      return jsonContent(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Extension creation failed';
      return jsonContent({ error: message }, true);
    }
  };
}

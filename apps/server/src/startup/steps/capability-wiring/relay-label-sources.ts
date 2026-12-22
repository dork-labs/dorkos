/**
 * Where Relay's message exchanges (`relay.list_exchanges`, DOR-4978) read their
 * readable labels: a chat's folder through the runtime that owns it, and an
 * agent's manifest at its home. Built here, at boot, so the Relay doors import
 * nothing from the core services.
 *
 * @module startup/steps/capability-wiring/relay-label-sources
 */
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { readHomeManifest } from '../../../services/core/agent-identity/index.js';
import type { ResolverDeps } from '../../../services/relay/subject-resolver.js';

/**
 * The label sources the hand route read, unchanged: a chat whose runtime isn't
 * registered (a stored codex chat before its rollout, say) gets no label rather
 * than failing the whole list.
 *
 * @returns The sources.
 */
export function relayLabelSources(): ResolverDeps {
  return {
    getSession: async (id: string) => {
      try {
        const runtime = await runtimeRegistry.resolveForSession(id);
        return runtime.getSession(DEFAULT_CWD, id);
      } catch {
        return null;
      }
    },
    readManifest: readHomeManifest,
  };
}

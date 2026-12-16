/**
 * The agent-shell principal seam's reach (DOR-5645, Security's condition): who may hand out a live
 * turn's own connector principal, and who may read it. Spread into the gate-bypass scan's list
 * (`gate-bypass-scan.test.ts`, through `bypass-identity.ts`), which fails on any other module.
 *
 * @module services/core/capabilities/__tests__/agent-shell-seam
 */
import type { ProtectedEffect } from './bypass-identity.js';

const DOORS = 'services/connectors/agent-shell/agent-shell-capabilities.ts';
const WIRING = 'startup/steps/work-graph.ts';
const SEAM = 'services/runtimes/connectors/chat-principals.ts';

/** The seam's three effects. */
export const AGENT_SHELL_SEAM_EFFECTS: ProtectedEffect[] = [
  {
    what: 'reads a live turn’s own connector principal for a chat, which acts in that chat’s connected apps as its agent',
    call: 'chatPrincipalFor',
    allowed: {
      [SEAM]: 'the definition itself',
      [WIRING]:
        'hands the lookup to the registry as `agentShellPrincipals`, and nothing else; it never calls it',
    },
  },
  {
    what: 'reaches the agent-shell principal port, the only way a capability gets a turn’s principal from its chat',
    call: 'agentShellPrincipals',
    allowed: {
      [DOORS]:
        'the three agent-shell doors: the one read, for the chat the agent-shell bar resolved from the verified token’s live hold',
      'services/core/capabilities/context/agent-shell-bar.ts': 'declares the port, beside the bar',
      [WIRING]: 'composes the port from `chatPrincipalFor`',
    },
  },
  {
    what: 'says a call is a command in an agent’s own shell on this computer, the agent-shell bar’s door',
    call: 'agentShellDoor',
    allowed: {
      'routes/capability-dispatch.ts':
        'the HTTP dispatcher: the one place the fact is worked out, from the request’s own facts (`isAgentShellDoor`)',
      'services/core/capabilities/context/request-facts.ts': 'declares the fact',
      'services/core/capabilities/context/agent-shell-bar.ts': 'the bar: the one reader',
    },
  },
  {
    what: 'offers a turn’s principal to a command in its shell, until the turn ends',
    call: 'registerChatPrincipal(',
    allowed: {
      [SEAM]: 'the definition itself',
      'services/runtimes/claude-code/connector-turn-context.ts':
        'a Claude turn offers its own lazily opened principal, and leaves on revoke',
      'services/runtimes/connectors/open-connector-turn.ts':
        'a Codex or Doe turn offers the binding it opened, and leaves when it is revoked, cancelled or refused (OpenCode opens its own and offers none; Doe and OpenCode mint no chat-holding token, so the bar refuses them anyway)',
    },
  },
];

/**
 * The files in `sources` that reach `effect` without being on its list: the scan's own rule, on
 * an identifier boundary, for a test that feeds it a module that is not allowed.
 *
 * @param effect - One protected effect.
 * @param sources - `[path relative to apps/server/src, code]` pairs, comments already removed.
 */
export function unlistedCallers(
  effect: ProtectedEffect,
  sources: readonly (readonly [string, string])[]
): string[] {
  const escaped = effect.call.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![A-Za-z0-9_$])${escaped}`);
  return sources
    .filter(([file, code]) => pattern.test(code) && !(file in effect.allowed))
    .map(([file]) => file);
}

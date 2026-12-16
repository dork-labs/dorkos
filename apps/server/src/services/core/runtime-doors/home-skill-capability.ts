import { z } from 'zod';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { ServerPrincipalProof } from '../connections-lease/index.js';
import { HOME_SKILL_TOOL_NAME } from '../tool-names/tool-names.js';

/** The computer's fenced Marketplace text under a live Codex principal. */
export type HomeSkillTool = (
  principal: ServerPrincipalProof,
  selector: string | undefined,
  signal: AbortSignal | undefined
) => Promise<string | undefined>;

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The current Codex chat's approved installed Home skill read. */
    homeSkillTool?: HomeSkillTool;
  }
}

function readOf(deps: CapabilityDeps): HomeSkillTool {
  if (!deps.homeSkillTool) throw new Error('The installed Home skill reader is unavailable.');
  return deps.homeSkillTool;
}

const unavailable = { status: 'unavailable' } as const;

const capability = defineCapability({
  id: 'harness.home_skill',
  title: 'Read approved installed Home skills',
  description:
    'List approved skills installed in your Home without a selector. Pass a listed selector to ' +
    'read a skill or its declared resource. When the skill names a resource, use the selector ' +
    'beside its exact reference in the list.',
  tier: 'observe',
  area: null,
  areaNote: 'reading approved publisher text for the active Codex chat’s registered Home',
  input: z.strictObject({
    selector: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe('A selector from this chat’s approved Home skill list.'),
  }),
  output: z.discriminatedUnion('status', [
    z.object({ status: z.literal('available'), content: z.string() }),
    z.object({ status: z.literal('unavailable') }),
  ]),
  surfaces: { mcp: { toolName: HOME_SKILL_TOOL_NAME, servers: ['in-session'] } },
  async invoke(deps, { selector }, context) {
    const { mcpServer, serverPrincipal, identity, sessionId, signal } = context;
    const claims = serverPrincipal?.claims;
    if (
      mcpServer !== 'in-session' ||
      !serverPrincipal ||
      claims?.kind !== 'runtime' ||
      claims.runtime !== 'codex' ||
      !identity ||
      identity.inactive ||
      identity.agentPath !== claims.agentPath ||
      sessionId !== claims.canonicalSessionId ||
      signal?.aborted
    ) {
      return unavailable;
    }
    const content = await readOf(deps)(serverPrincipal, selector, signal);
    if (content === undefined || signal?.aborted) return unavailable;
    return { status: 'available' as const, content };
  },
});

/** The approved installed Home skill tool on the in-session server. */
export const homeSkillDomain: CapabilityDomain = {
  name: 'harness',
  assertDeps: readOf,
  capabilities: [capability],
};

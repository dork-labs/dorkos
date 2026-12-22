/**
 * `create_agent`'s handler and words, as a plain definition the capability in
 * `./account-agent-capabilities.ts` runs (spec `computer-side-starts-alone`
 * §5.1, C9b). It left Claude Code's folder: the agent creator comes through
 * `AgentToolDeps.coreReach` (`./core-tool-reach.ts`), and with nothing wired it
 * refuses.
 *
 * @module services/core/operator/agent-tools/create-agent-tool
 */
import { z } from 'zod';
import { HEARTBEAT_TEMPLATE_IDS } from '@dorkos/shared/heartbeat-schemas';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../agent-tool-kit/agent-tool-kit.js';
import {
  turnReadOutsideWords,
  type OutsideWordsTurn,
} from '../outside-words/outside-words-turn.js';

/** `create_agent`'s description, which the model reads. */
export const CREATE_AGENT_DESCRIPTION =
  'Create a new DorkOS agent workspace with scaffolded config files';

/** `create_agent`'s input. */
export const CREATE_AGENT_INPUT = {
  name: z.string().describe('Agent name (kebab-case, e.g. my-agent)'),
  directory: z.string().optional().describe('Optional workspace directory path'),
  description: z.string().optional().describe('Optional agent description'),
  runtime: z.string().optional().describe('Agent runtime (default: claude-code)'),
  heartbeatTemplate: z
    .enum(HEARTBEAT_TEMPLATE_IDS)
    .optional()
    .describe(
      'Which HEARTBEAT.md the agent starts with, by type: lead (timed beat, daily report), ' +
        'doer (light timed beat), coder (wakes on events). Omitted: lead on the doe ' +
        'runtime, otherwise none (wakes on events only).'
    ),
};

/**
 * Factory for the `create_agent` handler.
 *
 * @param deps - Shared MCP tool dependencies (the registry, for post-creation sync).
 */
export function createCreateAgentHandler(deps: AgentToolDeps) {
  return async (
    args: {
      name: string;
      directory?: string;
      description?: string;
      runtime?: string;
      heartbeatTemplate?: 'lead' | 'doer' | 'coder';
    },
    turn: OutsideWordsTurn = {}
  ) => {
    const reach = deps.coreReach;
    if (!reach) {
      return jsonContent(
        { error: 'Agent creation has nothing wired to reach.', code: 'CREATE_AGENT_UNWIRED' },
        true
      );
    }
    try {
      // A new agent counts as owner-made only when the calling agent's turn read
      // nothing from outside the team (spec `fewer-asks` §7.3); it is made either way.
      const clean = turn.agentPath !== undefined && !turnReadOutsideWords(turn);
      const result = await reach.createAgentWorkspace(
        args,
        deps.meshCore,
        clean ? { agentTurnClean: true } : {}
      );
      return jsonContent(result.manifest);
    } catch (err) {
      const refusal = reach.agentCreationRefusal(err);
      if (refusal) return jsonContent({ error: refusal.message, code: refusal.code }, true);
      const message = err instanceof Error ? err.message : 'Agent creation failed';
      return jsonContent({ error: message }, true);
    }
  };
}

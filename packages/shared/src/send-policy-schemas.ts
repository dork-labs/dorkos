/**
 * The wire shapes of an agent's send policy: who may send to it directly
 * (spec `send-to-an-agent` §10.1, DOR-5314). `agent.get_send_policy` and
 * `agent.set_send_policy` answer with these, and the agent's settings in the
 * app edit them.
 *
 * The owner, as the person, is always admitted and so has no field. The other
 * three parts each name a choice; an agent with no stored policy has
 * {@link DEFAULT_AGENT_SEND_POLICY}: only the owner and the owner's programs.
 *
 * @module shared/send-policy-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The most ids one listed choice may hold. */
export const SEND_POLICY_LIST_MAX = 200;

/** A listed choice's ids: unique, each one an id the owner picked. */
const IdList = z
  .array(z.string().trim().min(1).max(64))
  .max(SEND_POLICY_LIST_MAX)
  .refine((ids) => new Set(ids).size === ids.length, { error: 'List each id once.' });

/** Which of the owner's programs may send: all of them, or the ones listed by id. */
export const ProgramSendChoiceSchema = z
  .discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('all') }),
    z.strictObject({ mode: z.literal('listed'), ids: IdList }),
  ])
  .describe('Which of the owner’s programs may send: all, or the ones listed by program id.');

/** A send policy's choice for the owner's programs. */
export type ProgramSendChoice = z.infer<typeof ProgramSendChoiceSchema>;

/** Which other agents may send: none, all, or the ones listed by agent id. */
export const AgentSendChoiceSchema = z
  .discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('none') }),
    z.strictObject({ mode: z.literal('all') }),
    z.strictObject({ mode: z.literal('listed'), ids: IdList }),
  ])
  .describe('Which other agents may send: none, all, or the ones listed by agent id.');

/** A send policy's choice for other agents. */
export type AgentSendChoice = z.infer<typeof AgentSendChoiceSchema>;

/** Who may send to one agent directly, beside its owner (always admitted). */
export const AgentSendPolicySchema = z
  .strictObject({
    programs: ProgramSendChoiceSchema,
    agents: AgentSendChoiceSchema,
    outsidePeers: z
      .boolean()
      .describe('Whether outside peers (A2A) may send. They always run at the lowest level.'),
  })
  .openapi('AgentSendPolicy');

/** Who may send to one agent directly. */
export type AgentSendPolicy = z.infer<typeof AgentSendPolicySchema>;

/** The policy of an agent nobody has set one for: the owner and the owner's programs only. */
export const DEFAULT_AGENT_SEND_POLICY: AgentSendPolicy = {
  programs: { mode: 'all' },
  agents: { mode: 'none' },
  outsidePeers: false,
};

/** The agent a policy belongs to, as the path names it. */
export const AgentSendPolicyTargetSchema = z.strictObject({
  agentId: z.string().trim().min(1).max(64).describe('The mesh id of the agent.'),
});

/** `agent.set_send_policy`'s input: the agent and its whole new policy. */
export const SetAgentSendPolicyInputSchema = AgentSendPolicyTargetSchema.extend({
  policy: AgentSendPolicySchema,
});

/** What both send-policy capabilities answer: the agent's policy, and whether it is the default. */
export const AgentSendPolicyViewSchema = z
  .strictObject({
    agentId: z.string(),
    policy: AgentSendPolicySchema,
    isDefault: z.boolean().describe('True when nobody has set a policy for this agent.'),
    updatedAt: z.string().nullable().describe('When it was last set. ISO 8601, or null.'),
  })
  .openapi('AgentSendPolicyView');

/** An agent's send policy as the capabilities answer it. */
export type AgentSendPolicyView = z.infer<typeof AgentSendPolicyViewSchema>;

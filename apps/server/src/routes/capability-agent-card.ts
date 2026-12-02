/**
 * The owner's card for an agent's ask on a person's capability (DOR-4355 M4,
 * kept on the mount by A1 ruling R6): a port the composition root hands the
 * HTTP doors (`CapabilityDoorPorts.agentCards`), keyed by capability id.
 *
 * A person's capability (`audience: 'person'`) refuses every agent. One whose
 * hand route put an agent's ask on the owner's card instead keeps that: before
 * the registry answers `person_only`, the doors ask the port. It answers only
 * for a call that presented an agent token, and only when it can describe the
 * effect from stored state and re-check that state inside its write
 * (`agent-raise-cards.ts`); otherwise it answers nothing and the call goes on
 * to the registry as before.
 *
 * On an agent computer the hub owns the change: no card is raised, and the
 * registry answers with the hub's refusal, so `/invoke` and the REST path
 * answer alike.
 *
 * @module routes/capability-agent-card
 */
import type { Context } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import type { RequestFacts } from '../http/request-facts.js';
import type { AgentRaiseAnswer } from '../services/core/approvals/agent-raise/agent-raise-cards.js';
import { agentComputerActionRefusal } from '../services/core/agent-computer/hub-owned.js';
import type { CapabilityDefinition } from '../services/core/capabilities/index.js';

/** One card port: an agent's call, read for a card, or `undefined` for no card. */
export type AgentCardPort = (input: unknown, facts: RequestFacts) => AgentRaiseAnswer | undefined;

/**
 * The card's answer for one call, or `undefined` to go on to the registry.
 *
 * @param c - The request.
 * @param capability - The capability called.
 * @param port - Its card port, if the doors were handed one.
 * @param input - The call's raw input.
 * @param facts - The request's facts.
 */
export function agentCardAnswer(
  c: Context<ApiEnv>,
  capability: Pick<CapabilityDefinition, 'id' | 'title' | 'tier'>,
  port: AgentCardPort | undefined,
  input: unknown,
  facts: RequestFacts
): Response | undefined {
  // The hub's own change on an agent computer: no card, the registry refuses it as anywhere.
  if (!port || agentComputerActionRefusal(capability)) return undefined;
  const card = port(input, facts);
  if (!card) return undefined;
  return card.refused ? sendProblem(c, card.body) : c.json(card.body, card.status);
}

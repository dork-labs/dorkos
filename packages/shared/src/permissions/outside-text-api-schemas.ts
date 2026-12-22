/**
 * The HTTP shapes of the "Outside text" permission (spec `fewer-asks` §7.1): read it for everyone
 * or one agent, and set it. Both writes are person-only; an Undo goes through the permission
 * history's own route.
 *
 * @module shared/permissions/outside-text-api-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import {
  OutsideTextStopSchema,
  PermissionChangeSchema,
  PermissionSurfaceSchema,
} from './permission-schemas.js';
import { STRANGER_TURN_STOPS } from './outside-text.js';

extendZodWithOpenApiOnce();

/** A "Turns a stranger starts" stop: only Ask today (spec `fewer-asks` §11, Q1). */
export const StrangerTurnStopSchema = z.enum(STRANGER_TURN_STOPS).openapi('StrangerTurnStop');

/** `GET /api/permissions/outside-text`: the stop everyone has, and how many agents differ. */
export const OutsideTextResponseSchema = z
  .object({
    /** The stop everyone has. */
    stop: OutsideTextStopSchema,
    /** "Turns a stranger starts": always Ask today. */
    strangerTurns: StrangerTurnStopSchema,
    /** How many agents have a stop of their own; each agent's page names its own. */
    agentsSetDifferently: z.number().int().nonnegative(),
  })
  .openapi('OutsideTextResponse');

/** `GET /api/permissions/outside-text`. */
export type OutsideTextResponse = z.infer<typeof OutsideTextResponseSchema>;

/** `GET /api/agents/{agentId}/permissions/outside-text`: one agent's stop and where it came from. */
export const AgentOutsideTextResponseSchema = z
  .object({
    /** The stop this agent's reads follow. */
    stop: OutsideTextStopSchema,
    /** Its own stop, or `null` when it inherits. */
    own: OutsideTextStopSchema.nullable(),
    /** What it inherits: everyone's stop, or Ask for an agent the owner didn't make. */
    inherited: OutsideTextStopSchema,
    /** The stop everyone has. */
    everyone: OutsideTextStopSchema,
    /** Whether the owner made this agent (spec `fewer-asks` §7.3). */
    ownerMade: z.boolean(),
    /** "Turns a stranger starts": always Ask today. */
    strangerTurns: StrangerTurnStopSchema,
  })
  .openapi('AgentOutsideTextResponse');

/** `GET /api/agents/{agentId}/permissions/outside-text`. */
export type AgentOutsideTextResponse = z.infer<typeof AgentOutsideTextResponseSchema>;

/** `PUT /api/permissions/outside-text` body. */
export const SetOutsideTextBodySchema = z
  .object({
    stop: OutsideTextStopSchema,
    /** Where the person set it; `settings` when left out. */
    surface: PermissionSurfaceSchema.optional(),
  })
  .openapi('SetOutsideTextBody');

/** `PUT /api/permissions/outside-text` body. */
export type SetOutsideTextBody = z.infer<typeof SetOutsideTextBodySchema>;

/** `PUT /api/agents/{agentId}/permissions/outside-text` body. */
export const SetAgentOutsideTextBodySchema = z
  .object({
    /** The agent's own stop, or `null` to follow what it inherits. */
    stop: OutsideTextStopSchema.nullable(),
    /** Where the person set it; `agent-page` when left out. */
    surface: PermissionSurfaceSchema.optional(),
  })
  .openapi('SetAgentOutsideTextBody');

/** `PUT /api/agents/{agentId}/permissions/outside-text` body. */
export type SetAgentOutsideTextBody = z.infer<typeof SetAgentOutsideTextBodySchema>;

/** What the everyone write answers. */
export const OutsideTextChangeResponseSchema = z
  .object({
    /** The change recorded in the permission history; empty when nothing changed. */
    changes: z.array(PermissionChangeSchema),
    outsideText: OutsideTextResponseSchema,
  })
  .openapi('OutsideTextChangeResponse');

/** What the everyone write answers. */
export type OutsideTextChangeResponse = z.infer<typeof OutsideTextChangeResponseSchema>;

/** What the one-agent write answers. */
export const AgentOutsideTextChangeResponseSchema = z
  .object({
    /** The change recorded in the permission history; empty when nothing changed. */
    changes: z.array(PermissionChangeSchema),
    outsideText: AgentOutsideTextResponseSchema,
  })
  .openapi('AgentOutsideTextChangeResponse');

/** What the one-agent write answers. */
export type AgentOutsideTextChangeResponse = z.infer<typeof AgentOutsideTextChangeResponseSchema>;

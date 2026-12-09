/**
 * A person's yes, set once per agent and per connected app, that lets the agent change chosen
 * things there without a card each time (DOR-5645). Today the one scope is `linear-issues`:
 * issues and comments in the Linear teams the person picks.
 *
 * It is about asking only. It gives no access: the agent still needs its own grant for each
 * action, and anything outside the scope keeps asking. Only a person sets or lifts it.
 *
 * @module shared/connector-agent-allowance-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { nextCursorOutput } from './paging.js';

extendZodWithOpenApiOnce();

/** What an allowance covers: issues and comments in chosen Linear teams. */
export const ConnectorAgentAllowanceScopeSchema = z
  .enum(['linear-issues'])
  .openapi('ConnectorAgentAllowanceScope');
/** What an allowance covers. */
export type ConnectorAgentAllowanceScope = z.infer<typeof ConnectorAgentAllowanceScopeSchema>;

/** The one app an allowance covers today. */
export const AGENT_ALLOWANCE_TOOLKIT = 'linear';

/**
 * The writes an allowance covers, by exact operation name: issues and comments only. Everything
 * else asks, including a raw query, every project, team, label, cycle, attachment, relation,
 * reaction or webhook action, every delete, and any operation the app adds later.
 */
export const AGENT_ALLOWANCE_WRITE_OPERATIONS: readonly string[] = [
  'LINEAR_CREATE_LINEAR_ISSUE',
  'LINEAR_UPDATE_ISSUE',
  'LINEAR_CREATE_LINEAR_COMMENT',
  'LINEAR_UPDATE_LINEAR_COMMENT',
];

/** The most allowed writes one agent makes on one connection in a rolling hour. */
export const AGENT_ALLOWANCE_WRITES_PER_HOUR = 30;

/**
 * The one destructive action an allowance covers: archiving an issue, which Linear can undo. A
 * hard delete and every other destructive action always ask.
 */
export const AGENT_ALLOWANCE_ARCHIVE_OPERATION = 'LINEAR_ARCHIVE_ISSUE';

/** The most allowed archives one agent makes on one connection in a rolling hour. */
export const AGENT_ALLOWANCE_ARCHIVES_PER_HOUR = 10;

/** The two connector tools an allowance covers calls of: a write, or a destructive call. */
export type AgentAllowanceTool = 'connectors.execute_write' | 'connectors.execute_destructive';

/** The most teams one allowance names. */
export const AGENT_ALLOWANCE_MAX_TEAMS = 50;

/** The app's team ids an allowance covers: at least one, no repeats. */
export const ConnectorAgentAllowanceTeamsSchema = z
  .array(z.string().trim().min(1).max(100))
  .min(1)
  .max(AGENT_ALLOWANCE_MAX_TEAMS)
  .refine((teams) => new Set(teams).size === teams.length, 'Each team appears once.')
  .describe('The app’s team ids the agent may change things in.');

/** What a person sets for one agent on one connection. */
export const ConnectorAgentAllowanceRequestSchema = z
  .object({
    /** What it covers. */
    scope: ConnectorAgentAllowanceScopeSchema,
    /** The teams it covers. */
    teams: ConnectorAgentAllowanceTeamsSchema,
  })
  .strict()
  .openapi('ConnectorAgentAllowanceRequest');
/** What a person sets for one agent on one connection. */
export type ConnectorAgentAllowanceRequest = z.infer<typeof ConnectorAgentAllowanceRequestSchema>;

/** One agent's live allowance on one connection. */
export const ConnectorAgentAllowanceSchema = z
  .object({
    /** The agent. */
    agentId: z.string().min(1),
    /** Its name now, or null when it is no longer registered here. */
    displayName: z.string().min(1).nullable(),
    /** What it covers. */
    scope: ConnectorAgentAllowanceScopeSchema,
    /** The teams it covers. */
    teams: z.array(z.string().min(1)),
    /** When the person set it. */
    createdAt: z.string().datetime(),
  })
  .strict()
  .openapi('ConnectorAgentAllowance');
/** One agent's live allowance on one connection. */
export type ConnectorAgentAllowance = z.infer<typeof ConnectorAgentAllowanceSchema>;

/** One page of a connection's live allowances, newest first. */
export const ConnectorAgentAllowancePageSchema = z
  .object({
    connectionId: z.string().min(1),
    allowances: z.array(ConnectorAgentAllowanceSchema),
    nextCursor: nextCursorOutput,
  })
  .strict()
  .openapi('ConnectorAgentAllowancePage');
/** One page of a connection's live allowances. */
export type ConnectorAgentAllowancePage = z.infer<typeof ConnectorAgentAllowancePageSchema>;

/** What setting or lifting one agent's allowance did. */
export const ConnectorAgentAllowanceChangeSchema = z
  .object({
    connectionId: z.string().min(1),
    agentId: z.string().min(1),
    scope: ConnectorAgentAllowanceScopeSchema,
    /** The teams it covers after the change; empty once lifted. */
    teams: z.array(z.string().min(1)),
    /** Whether the agent is allowed after the change. */
    allowed: z.boolean(),
    /** False when it already was in that state. */
    changed: z.boolean(),
  })
  .strict()
  .openapi('ConnectorAgentAllowanceChange');
/** What setting or lifting one agent's allowance did. */
export type ConnectorAgentAllowanceChange = z.infer<typeof ConnectorAgentAllowanceChangeSchema>;

/** One team in the app an agent can see, for the person's team picker. */
export const ConnectorAllowanceTeamSchema = z
  .object({
    /** The app's team id, the value an allowance names. */
    id: z.string().min(1).max(100),
    /** The team's name, as the app shows it. */
    name: z.string().min(1).max(200),
    /** Its short key (`ENG`), when it has one. */
    key: z.string().min(1).max(200).nullable(),
  })
  .strict()
  .openapi('ConnectorAllowanceTeam');
/** One team in the app an agent can see. */
export type ConnectorAllowanceTeam = z.infer<typeof ConnectorAllowanceTeamSchema>;

/** The teams one agent can see on one connection, read through its own Read access. */
export const ConnectorAllowanceTeamsSchema = z
  .object({
    connectionId: z.string().min(1),
    agentId: z.string().min(1),
    /** False when they couldn't be read: no Read access, a paid read, or the app failed. */
    available: z.boolean(),
    /** One page of the teams, by name; empty when `available` is false. */
    teams: z.array(ConnectorAllowanceTeamSchema).max(250),
    nextCursor: nextCursorOutput,
  })
  .strict()
  .openapi('ConnectorAllowanceTeams');
/** The teams one agent can see on one connection. */
export type ConnectorAllowanceTeams = z.infer<typeof ConnectorAllowanceTeamsSchema>;

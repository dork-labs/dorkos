/**
 * The HTTP DTOs for "agents you made" (spec `fewer-asks` §7.3): the list, a
 * person's mark on one agent, and the one-time question after the update. Kept
 * apart from `permission-schemas.ts` for the reason `permission-api-schemas.ts`
 * gives.
 *
 * @module shared/permissions/owner-made-api-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import { nextCursorOutput } from '../paging.js';
import { PermissionChangeSchema } from './permission-schemas.js';

extendZodWithOpenApiOnce();

/**
 * Where an agent came from, as only the server recorded it:
 *
 * - `made-here`: a person, or an agent that passes the same test, made it in DorkOS;
 * - `package`: a marketplace package installed it (`packageName` names it);
 * - `folder`: it was added from a folder on this computer, by hand or by a scan;
 * - `dorkos`: DorkBot, which DorkOS itself made;
 * - `unknown`: the package lookup failed, so whether it came from a package
 *   can't be said. Never read as "made here".
 */
export const OwnerMadeOriginSchema = z
  .object({
    kind: z.enum(['made-here', 'package', 'folder', 'dorkos', 'unknown']),
    packageName: z.string().optional(),
  })
  .openapi('OwnerMadeOrigin');

/** Where an agent came from. */
export type OwnerMadeOrigin = z.infer<typeof OwnerMadeOriginSchema>;

/** A person's mark on one agent: made by them, not, or no mark. */
export const OwnerMadeMarkStateSchema = z.enum(['marked', 'unmarked']).nullable();

/** One agent, as the "Agents you made" list and its page show it. */
export const OwnerMadeAgentSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    origin: OwnerMadeOriginSchema,
    /** Whether it counts as made by the owner now, so it takes their global choices. */
    ownerMade: z.boolean(),
    /** The person's own mark, if they set one. */
    mark: OwnerMadeMarkStateSchema,
    /** It was marked, then moved to another folder, so the mark no longer counts. */
    moved: z.boolean(),
    /**
     * Whether to say so in the Inbox: `moved`, and the person hasn't left it as it is since
     * it moved to this folder. A later move asks again.
     */
    movedNotice: z.boolean(),
    /** The folder the registry has it in now. */
    folder: z.string(),
    /** How many agents it made: unmarking it stops them counting too. */
    madeAgents: z.number().int().min(0),
    /** False for DorkBot, which always counts once marked. */
    canUnmark: z.boolean(),
  })
  .openapi('OwnerMadeAgent');

/** One agent in the "Agents you made" list. */
export type OwnerMadeAgent = z.infer<typeof OwnerMadeAgentSchema>;

/** `GET /api/permissions/owner-made`. */
export const OwnerMadeListResponseSchema = z
  .object({
    agents: z.array(OwnerMadeAgentSchema),
    /**
     * Whether to ask, once, "Which of these agents did you make?": true until a
     * person confirms or dismisses it, while any agent does not count yet.
     */
    askPerson: z.boolean(),
    nextCursor: nextCursorOutput,
  })
  .openapi('OwnerMadeListResponse');

/** `GET /api/permissions/owner-made`. */
export type OwnerMadeListResponse = z.infer<typeof OwnerMadeListResponseSchema>;

/** `PUT /api/agents/:agentId/owner-made`. */
export const SetOwnerMadeBodySchema = z
  .object({
    /** True: "I made this agent". False: "I didn't". */
    made: z.boolean(),
    surface: z.enum(['agent-page', 'settings']).optional(),
  })
  .strict()
  .openapi('SetOwnerMadeBody');

/** `PUT /api/agents/:agentId/owner-made`. */
export type SetOwnerMadeBody = z.infer<typeof SetOwnerMadeBodySchema>;

/** What a mark, or the one-time question's answer, changed. */
export const OwnerMadeWriteResponseSchema = z
  .object({
    changes: z.array(PermissionChangeSchema),
    agents: z.array(OwnerMadeAgentSchema),
  })
  .openapi('OwnerMadeWriteResponse');

/** What a mark changed. */
export type OwnerMadeWriteResponse = z.infer<typeof OwnerMadeWriteResponseSchema>;

/** `POST /api/permissions/owner-made/answer`. */
export const AnswerOwnerMadePromptBodySchema = z
  .object({
    answer: z.enum(['confirmed', 'dismissed']),
    /** The agents the person ticked; ignored when dismissed. */
    agentIds: z.array(z.string().min(1)).max(500).default([]),
  })
  .strict()
  .openapi('AnswerOwnerMadePromptBody');

/** `POST /api/permissions/owner-made/answer`. */
export type AnswerOwnerMadePromptBody = z.infer<typeof AnswerOwnerMadePromptBodySchema>;

/** `POST /api/permissions/owner-made/moved`: the person's answer to "these moved, mark again?". */
export const AnswerOwnerMadeMovedBodySchema = z
  .object({
    /** Moved agents to mark again, in the folder each is in now. */
    marked: z.array(z.string().min(1)).max(500).default([]),
    /** Moved agents to leave as they are: the notice stops until the agent moves again. */
    left: z.array(z.string().min(1)).max(500).default([]),
  })
  .strict()
  .openapi('AnswerOwnerMadeMovedBody');

/** `POST /api/permissions/owner-made/moved`. */
export type AnswerOwnerMadeMovedBody = z.infer<typeof AnswerOwnerMadeMovedBodySchema>;

/** What answering the moved notice changed, and the history line to Undo it by. */
export const OwnerMadeMovedResponseSchema = OwnerMadeWriteResponseSchema.extend({
  /** The `permission.changed` event the marks were recorded as; `null` when nothing was marked. */
  eventId: z.string().nullable(),
}).openapi('OwnerMadeMovedResponse');

/** `POST /api/permissions/owner-made/moved`. */
export type OwnerMadeMovedResponse = z.infer<typeof OwnerMadeMovedResponseSchema>;

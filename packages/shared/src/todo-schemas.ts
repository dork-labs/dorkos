/**
 * Zod schemas for to-dos (DOR-3088): one thing someone has to do, assigned to one agent or one
 * person, on the same record as an agent's promises (`todo-promise-schemas.ts`).
 *
 * Field and state names follow the To-dos spec exactly (`what`, assignee, `assignedBy`, `to`,
 * `dueAt`, room, `sourceEntryId`, notes, `rank`; open / kept / dropped + note), so other views
 * (mini apps) can read the same record. Who assigned a to-do, its chain and its stored power are
 * set by the server and are never accepted from a caller.
 *
 * @module shared/todo-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import {
  TODO_NOTE_MAX,
  TODO_TO_MAX,
  TODO_WHAT_MAX,
  TodoStateSchema,
} from './todo-promise-schemas.js';

extendZodWithOpenApiOnce();

/** The longest a to-do's notes may be. */
export const TODO_NOTES_MAX = 2000;

/** The longest a sort key may be. */
export const TODO_RANK_MAX = 64;

/** The longest a to-do's folder path may be. */
export const TODO_FOLDER_MAX = 4096;

/** The longest a to-do's brief may be, the same as a work-queue item's prompt was. */
export const TODO_BRIEF_MAX = 20_000;

/** Who a to-do is assigned to. */
export const TodoAssigneeSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('agent'), agentId: z.string().min(1) }),
    z.object({ kind: z.literal('person'), account: z.string().min(1) }),
  ])
  .openapi('TodoAssignee');

/** A to-do's assignee. */
export type TodoAssignee = z.infer<typeof TodoAssigneeSchema>;

/** One to-do, as readers see it. Its stored power stays on the server. */
export const TodoSchema = z
  .object({
    id: z.string(),
    what: z.string(),
    assignee: TodoAssigneeSchema,
    /** Who made it: recorded once, never editable. */
    assignedBy: z.object({ kind: z.enum(['agent', 'person', 'outsider']), id: z.string() }),
    to: z.string().nullable(),
    dueAt: z.string().nullable(),
    /** The first due date it ever had, or null before one is set. */
    originalDueAt: z.string().nullable().describe('The first due date this to-do ever had.'),
    /** The date used to score whether it was kept on time, or null when it has none to be judged by. */
    scoreDueAt: z.string().nullable().describe('The due date used to score on-time completion.'),
    /** How many times an existing due date changed. */
    moveCount: z.number().int().describe('Changes made to an existing due date.'),
    state: TodoStateSchema,
    /** Open with a due date in the past. Computed on read, never stored. */
    overdue: z.boolean(),
    roomId: z.string().nullable(),
    sourceEntryId: z.string().nullable(),
    /** Who wrote the source message, when it came from one. */
    sourceAuthor: z.string().nullable(),
    /** Whether the title is still the source's words, unedited. */
    titleFromSource: z.boolean(),
    notes: z.string().nullable(),
    /** The folder its turn works in, or null for the agent's own. */
    folder: z.string().nullable(),
    /** How it ended, or why it was declined. */
    note: z.string().nullable(),
    rank: z.string().nullable(),
    chainDepth: z.number().int(),
    /**
     * True when it runs at the stranger's bound: an outsider touched it, or a request that did not
     * prove the person made or changed it. Shown on the to-do so the drop is never silent.
     */
    strangerBound: z.boolean(),
    createdAt: z.string(),
    closedAt: z.string().nullable(),
    /**
     * True when its latest run ended and no new one is waiting or running, so it waits for someone
     * to say what next: done, run it again, or drop it (DOR-5703). Only the app's list sets it.
     */
    awaitingRunAnswer: z
      .boolean()
      .optional()
      .describe('Its latest run ended and nothing new is waiting or running.'),
  })
  .openapi('Todo');

/** One to-do. */
export type Todo = z.infer<typeof TodoSchema>;

/**
 * One to-do as its card reads it (`GET /api/todos/:id`): the to-do, and the chat its latest turn
 * ran in, so the card can offer "Show work". Null before any turn.
 */
export const TodoCardSchema = TodoSchema.extend({
  workSessionId: z.string().nullable(),
}).openapi('TodoCard');

/** One to-do as its card reads it. */
export type TodoCard = z.infer<typeof TodoCardSchema>;

/** An ISO 8601 date-time with an offset. */
const DueAtSchema = z.string().datetime({ offset: true });

/** What a person sends to make a to-do. Who made it is never in the body. */
export const CreateTodoRequestSchema = z
  .object({
    what: z.string().trim().min(1).max(TODO_WHAT_MAX),
    assignee: TodoAssigneeSchema,
    to: z.string().trim().min(1).max(TODO_TO_MAX).optional(),
    dueAt: DueAtSchema.optional(),
    roomId: z.string().min(1).optional(),
    notes: z.string().trim().max(TODO_NOTES_MAX).optional(),
    rank: z.string().max(TODO_RANK_MAX).optional(),
    /**
     * The folder its turn works in, a full path; absent for the agent's own. Only for a to-do an
     * agent works on, and only from the owner's own sign-in.
     */
    folder: z.string().trim().min(1).max(TODO_FOLDER_MAX).optional(),
    /** A longer prompt for the turn. The person's own is an instruction; anyone else's is shown as text to read. */
    brief: z.string().trim().max(TODO_BRIEF_MAX).optional(),
    /**
     * The room message it is made from. The server reads its author, its marks, and whether the
     * title is still its words, itself.
     */
    sourceEntryId: z.string().min(1).optional(),
  })
  .strict()
  .openapi('CreateTodoRequest');

/** A create-to-do request. */
export type CreateTodoRequest = z.infer<typeof CreateTodoRequestSchema>;

/** What changes a to-do. Every field is optional; at least one must change something. */
export const UpdateTodoRequestSchema = z
  .object({
    state: z.enum(['open', 'kept', 'dropped']).optional(),
    note: z.string().trim().max(TODO_NOTE_MAX).optional(),
    what: z.string().trim().min(1).max(TODO_WHAT_MAX).optional(),
    notes: z.string().trim().max(TODO_NOTES_MAX).nullable().optional(),
    dueAt: DueAtSchema.nullable().optional(),
    assignee: TodoAssigneeSchema.optional(),
    rank: z.string().max(TODO_RANK_MAX).nullable().optional(),
    /** The state the caller believes it is in; a mismatch is refused (`CONFLICT`). */
    from: TodoStateSchema.optional(),
  })
  .strict()
  .openapi('UpdateTodoRequest');

/** An update-to-do request. */
export type UpdateTodoRequest = z.infer<typeof UpdateTodoRequestSchema>;

/**
 * What became of "run it again" (DOR-5703): a new run asked for (`queued`), or one already
 * waiting its turn (`waiting`) or working (`running`), so nothing more was asked.
 */
export const TodoRunAgainStatusSchema = z
  .enum(['queued', 'waiting', 'running'])
  .openapi('TodoRunAgainStatus');

/** One of {@link TodoRunAgainStatusSchema}. */
export type TodoRunAgainStatus = z.infer<typeof TodoRunAgainStatusSchema>;

/** The answer to "run it again": the to-do as it now stands, and what became of the run. */
export const TodoRunAgainResponseSchema = z
  .object({ todo: TodoSchema, run: TodoRunAgainStatusSchema })
  .openapi('TodoRunAgainResponse');

/** One {@link TodoRunAgainResponseSchema}. */
export type TodoRunAgainResponse = z.infer<typeof TodoRunAgainResponseSchema>;

/** Which to-dos a list shows. */
export const TodoViewSchema = z.enum(['mine', 'by-me', 'agents', 'everyone']).openapi('TodoView');

/** A list view. */
export type TodoView = z.infer<typeof TodoViewSchema>;

/** Filters for listing to-dos. */
export const ListTodosQuerySchema = z
  .object({
    /** `mine` (assigned to me, the default), `by-me`, `agents`, or `everyone`. */
    view: TodoViewSchema.optional(),
    /** Only to-dos assigned to this agent. */
    agentId: z.string().min(1).optional(),
    /** Only to-dos from this room. */
    roomId: z.string().min(1).optional(),
    /** `overdue`, `today`, `week` or `none`. */
    due: z.enum(['overdue', 'today', 'week', 'none']).optional(),
    /** Include done and declined ones. */
    showDone: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    /** `due` (soonest first, the default) or `rank` (the assignee's own order). */
    sort: z.enum(['due', 'rank']).optional(),
  })
  .openapi('ListTodosQuery');

/** A list-to-dos query. */
export type ListTodosQuery = z.infer<typeof ListTodosQuerySchema>;

/** The answer to a list request. */
export const ListTodosResponseSchema = z
  .object({
    todos: z.array(TodoSchema),
    /** How many done or declined to-dos the view hides. */
    doneCount: z.number().int(),
    /** The rail badge: the person's open to-dos due today or overdue. */
    badge: z.number().int(),
    /**
     * Whether this request may finish or run again an agent's to-do: only the owner's own sign-in
     * proves the person (Security, #3460). False on an install with no owner account or from a
     * held network device, so the app does not offer what would be refused. The HTTP list sets it;
     * a call with no request reads false.
     */
    answersAgentTodos: z
      .boolean()
      .optional()
      .describe("Whether this caller may finish or run again an agent's to-do."),
  })
  .openapi('ListTodosResponse');

/** A list-to-dos response. */
export type ListTodosResponse = z.infer<typeof ListTodosResponseSchema>;

/**
 * A new to-do's folder and brief (DOR-5704): anyone who may make a to-do may give it a brief, but
 * only the proven person, or an agent in a turn DorkOS can vouch for, may name the folder its turn
 * works in. Through the service, the agents' `todo_add` and the person's `POST /api/todos`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CreateTodoRequestSchema } from '@dorkos/shared/todo-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { todos as todoTable, eq, type Db } from '@dorkos/db';
import type { CapabilityDeps, CapabilityHandlerContext } from '../../core/capabilities/index.js';
import type { AgentIdentity } from '../../core/agent-identity/agent-identity-service.js';
import { recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import type { TodoActor } from '../todo-authority.js';
import { todosDomain } from '../todo-capabilities.js';
import { TodoPromiseError } from '../todo-promise-types.js';
import { TodoService, type NewTodo } from '../todo-service.js';
import { TodoStore } from '../todo-store.js';
import { todoRunsInDirectChat } from '../todo-turn-power.js';
import { buildTodoTurnPrompt } from '../todo-turn-prompt.js';
import { todoWriteDomain } from '../todo-write-capabilities.js';

const PERSON: TodoActor = { kind: 'person', proven: true };
const FULL = { asks: 'never', reach: 'everything' } as const;
const FOR_B = { what: 'Fix the build', assignee: { kind: 'agent', agentId: 'agent-b' } } as const;

/** Record a turn on a chat, so its level is known. */
async function ran(sessionId: string): Promise<void> {
  const seam = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of seam.sendMessage(sessionId, 'hi', {})) {
    // drain
  }
}

describe("a new to-do's folder and brief", () => {
  let db: Db;
  let todos: TodoService;
  let checkFolder: ReturnType<typeof vi.fn>;
  let deps: CapabilityDeps;

  const stored = (id: string) => db.select().from(todoTable).where(eq(todoTable.id, id)).get()!;

  /** The service's refusal code for a create, or 'made'. */
  function make(actor: TodoActor, input: Partial<NewTodo>): string {
    try {
      todos.create(actor, { ...FOR_B, ...input });
      return 'made';
    } catch (err) {
      if (err instanceof TodoPromiseError) return err.code;
      throw err;
    }
  }

  async function invoke(
    domain: typeof todosDomain,
    id: string,
    input: Record<string, unknown>,
    context: CapabilityHandlerContext
  ) {
    const capability = domain.capabilities.find((c) => c.id === id)!;
    return (await capability.invoke(deps, capability.input.parse(input), context)) as {
      ok?: boolean;
      code?: string;
      todo?: { id: string };
      id?: string;
    };
  }

  beforeEach(() => {
    db = createTestDb();
    const store = new TodoStore(db);
    todos = new TodoService({
      store,
      agentExists: (id) => ['agent-a', 'agent-b'].includes(id),
      mayAssign: () => true,
      rearm: () => {},
    });
    checkFolder = vi.fn().mockResolvedValue(undefined);
    deps = {
      logger: noopLogger,
      todoDeps: {
        todos,
        agentIdForPath: (path: string) => (path === '/agents/a' ? 'agent-a' : undefined),
        parentOf: () => undefined,
        readSource: () => undefined,
        agentInRoom: () => false,
        checkFolder,
      },
      todoWriteDeps: { todos, ownerExists: () => true, readSource: () => undefined, checkFolder },
    } as unknown as CapabilityDeps;
  });

  describe('the service', () => {
    it("stores the person's folder and trimmed brief, shows the folder and keeps the brief out of reads", () => {
      const made = todos.create(PERSON, { ...FOR_B, folder: '/work/site', brief: '  Run it.  ' });
      expect(stored(made.id)).toMatchObject({ folder: '/work/site', brief: 'Run it.' });
      // A person who did not prove it is told how to.
      expect(() =>
        todos.create({ kind: 'person', proven: false }, { ...FOR_B, folder: '/work/site' })
      ).toThrow(/Open DorkOS as the owner/);
      expect(made.folder).toBe('/work/site');
      expect(made).not.toHaveProperty('brief');
      // Never in the person's Direct chat (Security's Option A).
      expect(todoRunsInDirectChat(stored(made.id))).toBe(false);
      const blank = todos.create(PERSON, { ...FOR_B, brief: '   ' });
      expect(stored(blank.id)).toMatchObject({ folder: null, brief: null });
    });

    it("reads the person's own brief as an instruction, and a moved queue item's as data", () => {
      const made = todos.create(PERSON, { ...FOR_B, brief: 'Ship the fix.' });
      const own = buildTodoTurnPrompt(stored(made.id));
      expect(own).toContain('Their brief:\nShip the fix.');
      expect(own).not.toContain('TO-DO BRIEF');
      // The DOR-5704 move gives its to-dos this prefix; its words never proved the person.
      const moved = buildTodoTurnPrompt({ ...stored(made.id), id: 'wq-1' });
      expect(moved).toContain('TO-DO BRIEF');
      expect(moved).not.toContain('Their brief:');
      // An agent's brief is its words, so fenced; so is the person's once an agent edits it.
      const agent: TodoActor = { kind: 'agent', agentId: 'agent-a', level: FULL, marks: {} };
      const agents = todos.create(agent, { ...FOR_B, brief: 'Ship it now.' });
      expect(buildTodoTurnPrompt(stored(agents.id))).toContain('TO-DO BRIEF');
      todos.update({ ...agent, agentId: 'agent-b' }, made.id, { notes: 'On it.' });
      expect(buildTodoTurnPrompt(stored(made.id))).toContain('TO-DO BRIEF');
    });

    it('lets an agent in a turn it can vouch for name a folder', () => {
      const agent: TodoActor = { kind: 'agent', agentId: 'agent-a', level: FULL, marks: {} };
      expect(make(agent, { folder: '/work/site' })).toBe('made');
    });

    it('refuses a folder from a maker whose to-do would carry a mark or an unknown power', () => {
      const stranger = {
        entryId: 'e-1',
        author: 'guest-wren',
        marks: { outsider: true },
        passedOn: [{ kind: 'unknown' }],
        titleFromSource: false,
      } as const;
      const refused: Array<[string, TodoActor, Partial<NewTodo>]> = [
        ['an unproven request', { kind: 'person', proven: false }, {}],
        ['a guest', { kind: 'outsider', id: 'guest-wren' }, {}],
        ['an unread level', { kind: 'agent', agentId: 'agent-a', level: undefined, marks: {} }, {}],
        [
          'a marked turn',
          { kind: 'agent', agentId: 'agent-a', level: FULL, marks: { outsider: true } },
          {},
        ],
        ["a stranger's message", PERSON, { source: stranger }],
      ];
      for (const [why, actor, extra] of refused) {
        expect(make(actor, { ...extra, folder: '/work/site' }), why).toBe('NOT_YOURS');
        // The same maker may still give a brief.
        expect(make(actor, { ...extra, brief: 'Context.' }), why).toBe('made');
      }
    });

    it('refuses a folder that is not a full path, or on a to-do for the person', () => {
      expect(make(PERSON, { folder: 'work/site' })).toBe('NOTHING_TO_CHANGE');
      expect(
        make(PERSON, { folder: '/work/site', assignee: { kind: 'person', account: 'owner' } })
      ).toBe('NOTHING_TO_CHANGE');
    });
  });

  describe("an agent's todo_add", () => {
    const context = (sessionId: string) => ({
      identity: { agentPath: '/agents/a', displayName: 'A', createdAt: '' } as AgentIdentity,
      sessionId,
    });

    it('takes a folder and a brief from a turn DorkOS can vouch for, checked as the agent', async () => {
      await ran('chat-folder-ok');
      const made = await invoke(
        todosDomain,
        'todos.add',
        { what: 'Fix the build', assignee: 'agent-b', folder: '/work/site', brief: 'Steps.' },
        context('chat-folder-ok')
      );
      expect(made.ok).toBe(true);
      expect(stored(made.todo!.id)).toMatchObject({ folder: '/work/site', brief: 'Steps.' });
      expect(checkFolder).toHaveBeenCalledWith('agent-b', '/work/site');
    });

    it("refuses a folder the agent's own start would refuse, and makes nothing", async () => {
      await ran('chat-folder-bad');
      checkFolder.mockResolvedValue("it is inside a room's files.");
      const made = await invoke(
        todosDomain,
        'todos.add',
        { what: 'Fix the build', assignee: 'agent-b', folder: '/rooms/x' },
        context('chat-folder-bad')
      );
      expect(made).toMatchObject({ ok: false, code: 'FOLDER_REFUSED' });
      expect(db.select().from(todoTable).all()).toEqual([]);
    });

    it('refuses a folder from a turn whose level nobody can read, without asking about it', async () => {
      const made = await invoke(
        todosDomain,
        'todos.add',
        { what: 'Fix the build', assignee: 'agent-b', folder: '/work/site' },
        context('chat-never-ran')
      );
      expect(made).toMatchObject({ ok: false, code: 'NOT_YOURS' });
      expect(checkFolder).not.toHaveBeenCalled();
    });
  });

  describe("the person's POST /api/todos", () => {
    const body = { ...FOR_B, folder: '/work/site', brief: 'Steps.' };

    it('accepts a folder and a brief', () => {
      expect(CreateTodoRequestSchema.parse(body)).toMatchObject({ folder: '/work/site' });
    });

    it("takes them from the owner's own sign-in, and refuses a folder to anyone less", async () => {
      const proven = { request: { ownerProven: true } } as unknown as CapabilityHandlerContext;
      const made = await invoke(todoWriteDomain, 'todos.add_as_person', body, proven);
      expect(stored(made.id!)).toMatchObject({ folder: '/work/site', brief: 'Steps.' });

      const unproven = { request: { ownerProven: false } } as unknown as CapabilityHandlerContext;
      await expect(invoke(todoWriteDomain, 'todos.add_as_person', body, unproven)).rejects.toThrow(
        expect.objectContaining({ payload: expect.objectContaining({ code: 'TODO_NOT_YOURS' }) })
      );
      expect(checkFolder).toHaveBeenCalledOnce();
    });
  });
});

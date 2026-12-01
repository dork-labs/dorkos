/**
 * `todos.view_promises` a page at a time (DOR-4982): every promise, in the reading order, cut in
 * SQL with no cap, and a cursor works only for the filters and the view it was given under.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type {
  CapabilityHandlerContext,
  CapabilityRequestFacts,
} from '../../core/capabilities/index.js';
import type { CapabilityDeps } from '../../core/capabilities/capability-definition.js';
import { todoPromiseHttpDomain } from '../todo-http-capabilities.js';
import { TodoPromiseService } from '../todo-promise-service.js';
import { TodoPromiseStore } from '../todo-promise-store.js';

const read = todoPromiseHttpDomain.capabilities.find((c) => c.id === 'todos.view_promises')!;
// The owner in person, with the member and space the registry's gate hands on.
const OWNER = {
  request: { accountOwner: true } as CapabilityRequestFacts,
  member: { kind: 'person', level: 'owner' },
  space: { private: true },
} as CapabilityHandlerContext;

type Page = { todoPromises: { id: string }[]; nextCursor: string | null };

let service: TodoPromiseService;
let deps: CapabilityDeps;

/** One page, as the mount would read it. */
const page = (input: object, context: CapabilityHandlerContext = OWNER) =>
  read.invoke(deps, read.input.parse(input), context) as Promise<Page>;

beforeEach(() => {
  const store = new TodoPromiseStore(createTestDb());
  service = new TodoPromiseService({ store });
  deps = {
    logger: noopLogger,
    todoPromiseHttpDeps: {
      service,
      pages: store,
      agentExists: () => true,
      isOwner: () => true,
      personProven: () => true,
      ownerExists: () => true,
    },
  } as unknown as CapabilityDeps;
  const agent = { kind: 'agent', agentId: 'agent-a' } as const;
  service.create('agent-a', { what: 'Undated' });
  service.create('agent-a', { what: 'Later', dueAt: '2099-02-01T00:00:00.000Z' });
  service.create('agent-a', { what: 'Sooner', dueAt: '2099-01-01T00:00:00.000Z' });
  for (const what of ['Dropped one', 'Dropped two', 'Dropped three']) {
    const made = service.create('agent-a', { what });
    service.update(agent, made.id, { state: 'dropped' });
  }
});

describe('todos.view_promises paging', () => {
  it('reads every promise across pages in the reading order, open then closed', async () => {
    const whole = service.list({}).map((p) => p.id);
    expect(whole).toHaveLength(6);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const next = await page({ limit: 2, ...(cursor && { cursor }) });
      ids.push(...next.todoPromises.map((p) => p.id));
      cursor = next.nextCursor ?? undefined;
    } while (cursor && ids.length < 20);
    expect(ids).toEqual(whole);
  });

  it('refuses a cursor under other filters, or in the other view', async () => {
    const { nextCursor } = await page({ limit: 2 });
    expect(nextCursor).toEqual(expect.any(String));
    const refused = { payload: { code: 'INVALID_CURSOR' } };
    await expect(page({ limit: 2, state: 'open', cursor: nextCursor })).rejects.toMatchObject(
      refused
    );
    await expect(page({ limit: 2, cursor: nextCursor }, {})).rejects.toMatchObject(refused);
  });
});

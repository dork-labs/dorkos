/** The to-do calls send exactly the requests the hand-written ones did (DOR-5473). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answer, firstRequest } from './request-stub';
import { createTodoMethods } from '../todo-methods';

afterEach(() => vi.unstubAllGlobals());

describe('createTodoMethods', () => {
  const methods = createTodoMethods('/api');

  it('sends the list filters in order, showDone only when true, and pages of 200', async () => {
    let fetchMock = answer({ todos: [], nextCursor: null });
    await methods.listTodos({
      view: 'agents',
      agentId: 'a 1',
      roomId: 'r1',
      due: 'today',
      showDone: true,
      sort: 'due',
    });
    expect(firstRequest(fetchMock).url).toBe(
      '/api/todos?view=agents&agentId=a+1&roomId=r1&due=today&showDone=true&sort=due&limit=200'
    );

    fetchMock = answer({ todos: [], nextCursor: null });
    await methods.listTodos({ showDone: false });
    expect(firstRequest(fetchMock).url).toBe('/api/todos?limit=200');
  });

  it('reads every page in order, keeping the counts of the first', async () => {
    const pages = [
      { todos: [{ id: 'a' }], doneCount: 2, badge: 1, nextCursor: 'c1' },
      { todos: [{ id: 'b' }], doneCount: 2, badge: 1, nextCursor: null },
    ];
    const fetchMock = vi.fn(async (_url: unknown) => new Response(JSON.stringify(pages.shift())));
    vi.stubGlobal('fetch', fetchMock);
    const list = await methods.listTodos();
    expect(list).toEqual({ todos: [{ id: 'a' }, { id: 'b' }], doneCount: 2, badge: 1 });
    expect(String(fetchMock.mock.calls[1]![0])).toBe('/api/todos?limit=200&cursor=c1');
  });

  it('reads, creates and edits one to-do', async () => {
    let fetchMock = answer({});
    await methods.getTodo('t 1');
    expect(firstRequest(fetchMock)).toEqual({
      url: '/api/todos/t%201',
      method: 'GET',
      body: undefined,
    });

    fetchMock = answer({});
    await methods.createTodo({ what: 'Ship it', assignee: { kind: 'agent', agentId: 'a1' } });
    expect(firstRequest(fetchMock)).toEqual({
      url: '/api/todos',
      method: 'POST',
      body: '{"what":"Ship it","assignee":{"kind":"agent","agentId":"a1"}}',
    });

    fetchMock = answer({});
    await methods.updateTodo('t/1', { state: 'kept', notes: null });
    expect(firstRequest(fetchMock)).toEqual({
      url: '/api/todos/t%2F1',
      method: 'PATCH',
      body: '{"state":"kept","notes":null}',
    });
  });

  it('runs an agent’s to-do again on its runs path (DOR-5703)', async () => {
    const fetchMock = answer({ todo: {}, run: 'queued' });
    expect(await methods.runTodoAgain('t/1')).toEqual({ todo: {}, run: 'queued' });
    expect(firstRequest(fetchMock)).toMatchObject({ url: '/api/todos/t%2F1/runs', method: 'POST' });
  });
});

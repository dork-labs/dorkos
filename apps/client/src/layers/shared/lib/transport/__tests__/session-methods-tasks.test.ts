// @vitest-environment jsdom
/**
 * A failed task read throws (DOR-3154). It used to answer `{ tasks: [] }`,
 * which the task fold reads as "this session has no tasks" and wipes the list
 * on screen; throwing lets the query keep the last good list.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { createSessionMethods } from '../session-methods';

afterEach(() => vi.unstubAllGlobals());

describe('getTasks', () => {
  it('rejects when the server fails, never answers an empty list', async () => {
    const problem = { type: 'about:blank', title: 'Boom', status: 500, code: 'internal_error' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(problem, { status: 500 })));
    const methods = createSessionMethods('http://x/api', () => 'c', new Map(), new Map());

    await expect(methods.getTasks('s1')).rejects.toMatchObject({ status: 500 });
  });
});

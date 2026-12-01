/**
 * @vitest-environment node
 *
 * The hub's two lists page by cursor (DOR-4982): the linked computers in the
 * order they were linked, and an agent's chats on one computer newest first,
 * as the computer sends them. Reading every page gives the order the single
 * answer gave, and a cursor a list did not give is refused before anything is
 * read or sent.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { SESSION_RELAY_FEATURES, type RelayRequest } from '@dorkos/shared/session-relay';
import { problemBody } from '@dorkos/http-kit';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';

import { initConfigManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { LinkedComputer } from '../../services/core/hub-relay/index.js';
import {
  createHubComputerRoutes,
  type HubComputerRoutesDeps,
  type RelayedComputer,
} from '../hub-computers.js';

const COMPUTER = 'computer-1';
const AGENT = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const CHATS = `/api/hub/computers/${COMPUTER}/agents/${AGENT}/chats`;

/** Chats newest first, as a computer sends them; two share a time. */
const SENT = [
  ['0f8fad5b-d9cb-469f-a165-70867728950e', '2026-11-30T12:00:03.000Z'],
  ['7c9e6679-7425-40de-944b-e07fc1f90ae7', '2026-11-30T12:00:02.000Z'],
  ['a1a2a3a4-b1b2-4c1c-9d1d-e1e2e3e4e5e6', '2026-11-30T12:00:01.000Z'],
  ['16fd2706-8baf-433b-82eb-8c7fada847da', '2026-11-30T12:00:01.000Z'],
  ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', '2026-11-30T12:00:00.000Z'],
].map(([sessionId, updatedAt]) => ({ sessionId, title: `Chat ${sessionId}`, updatedAt }));

const computer = {
  connected: true,
  features: [...SESSION_RELAY_FEATURES] as readonly string[],
  request: vi.fn(async (_req: RelayRequest) => ({ ok: true, body: { chats: SENT } })),
  openStream: vi.fn(),
};
const deps = {
  isHub: vi.fn(() => true),
  linkedComputerIds: vi.fn((): readonly string[] => [COMPUTER]),
  connection: vi.fn((): RelayedComputer | null => computer as unknown as RelayedComputer),
  wake: vi.fn(),
  viewers: { open: vi.fn(() => vi.fn()) },
} satisfies HubComputerRoutesDeps;
const links = {
  servingOrigin: () => 'https://me.dorkos.app',
  mint: vi.fn(),
  forget: vi.fn(),
  record: (computerId: string) =>
    computerId === COMPUTER
      ? ({ computerName: 'Studio Mac', linkedAt: '2026-10-16T12:00:00.000Z' } as LinkedComputer)
      : null,
};

const server = listeningServer(
  honoGroupListener(
    { path: '/api/hub/computers', routes: createHubComputerRoutes(deps, links) },
    {
      before: async (c, next) => {
        c.set('user', { userId: 'user_owner', credential: 'cookie' });
        await next();
      },
    }
  )
);

const INVALID_CURSOR = problemBody('invalid_request', { detail: INVALID_CURSOR_DETAIL });

/** Every page of `path`, `limit` at a time, and the rows under `noun` in order. */
async function readAll(path: string, noun: string, limit: number): Promise<unknown[]> {
  const rows: unknown[] = [];
  let cursor: string | null = null;
  do {
    const query: Record<string, string | number> = { limit, ...(cursor ? { cursor } : {}) };
    const res = await request(server).get(path).query(query);
    expect(res.status).toBe(200);
    rows.push(...(res.body[noun] as unknown[]));
    cursor = res.body.nextCursor as string | null;
  } while (cursor);
  return rows;
}

let home = '';
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-hub-paging-'));
  initConfigManager(home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.clearAllMocks();
  deps.linkedComputerIds.mockReturnValue([COMPUTER]);
  deps.connection.mockImplementation(() => computer as unknown as RelayedComputer);
});

describe('GET /api/hub/computers', () => {
  it('lists linked computers with whether they are connected, and nothing secret', async () => {
    deps.linkedComputerIds.mockReturnValue([COMPUTER, 'computer-2']);
    deps.connection.mockImplementation(((id: string) =>
      id === COMPUTER ? computer : null) as never);
    const res = await request(server).get('/api/hub/computers');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      computers: [
        {
          computerId: COMPUTER,
          computerName: 'Studio Mac',
          linkedAt: '2026-10-16T12:00:00.000Z',
          connected: true,
          features: [...SESSION_RELAY_FEATURES],
        },
        {
          computerId: 'computer-2',
          computerName: null,
          linkedAt: null,
          connected: false,
          features: [],
        },
      ],
      nextCursor: null,
    });
  });

  it('reads every page in the order the computers were linked, not sorted by id', async () => {
    const linked = ['zeta', 'alpha', 'mid', 'beta', 'omega'];
    deps.linkedComputerIds.mockReturnValue(linked);
    const ids = (await readAll('/api/hub/computers', 'computers', 2)).map(
      (row) => (row as { computerId: string }).computerId
    );
    expect(ids).toEqual(linked);
  });

  it('refuses a cursor it did not give, and an unknown query field', async () => {
    const forged = await request(server).get('/api/hub/computers').query({ cursor: 'nope' });
    expect(forged.status).toBe(400);
    expect(forged.body).toEqual(INVALID_CURSOR);
    const other = await request(server).get('/api/hub/computers').query({ offset: 2 });
    expect(other.status).toBe(400);
    expect(other.body.code).toBe('invalid_request');
  });
});

describe('GET /api/hub/computers/{computerId}/agents/{agentId}/chats', () => {
  it('reads every page in the order the computer sent, ties included', async () => {
    const ids = (await readAll(CHATS, 'chats', 2)).map(
      (row) => (row as { sessionId: string }).sessionId
    );
    // The two chats at 12:00:01 come higher id first, the pager's one tie rule.
    expect(ids).toEqual([
      SENT[0]!.sessionId,
      SENT[1]!.sessionId,
      SENT[2]!.sessionId,
      SENT[3]!.sessionId,
      SENT[4]!.sessionId,
    ]);
    expect(computer.request).toHaveBeenCalledTimes(3);
  });

  it('answers the first page whole when it fits, with no next cursor', async () => {
    const res = await request(server).get(CHATS);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ chats: SENT, nextCursor: null });
  });

  it('refuses a cursor it did not give before the computer is asked', async () => {
    const res = await request(server).get(CHATS).query({ cursor: 'nope' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID_CURSOR);
    expect(computer.request).not.toHaveBeenCalled();
  });

  it("refuses another agent's cursor", async () => {
    const first = await request(server).get(CHATS).query({ limit: 2 });
    const other = `/api/hub/computers/${COMPUTER}/agents/01BRZ3NDEKTSV4RRFFQ69G5FAV/chats`;
    const res = await request(server).get(other).query({ cursor: first.body.nextCursor });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID_CURSOR);
  });
});

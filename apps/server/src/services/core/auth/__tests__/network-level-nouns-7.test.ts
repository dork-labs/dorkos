/**
 * DOR-4982 (A5): MCP server switches and checks, removing a connection from the
 * list, stopping a chat's task, the agent computer's power and sign-in, and a
 * package preview name a thing instead of an action. Each rename answers a
 * device on the network as its old path did, read through the real central list,
 * which no rule here needed editing for: the one rule that named an old path
 * (`/api/connectors/connections/...`) names the new one by the same prefix.
 * The one signed network reach row that moved keeps its values exactly.
 */
import { describe, expect, it } from 'vitest';

import { matchNetworkRefusedRoute, networkLevelRefusal } from '../sessions/network-level.js';
import reach from '../../../../http/hand-routes/network-reach.baseline.json' with { type: 'json' };

const split = (line: string) => line.split(' ') as [string, string];

/** What a request from the network gets, through the real refusal. */
function now(line: string) {
  const [method, path] = split(line);
  const facts = {
    headers: { host: '192.168.1.20:4243' },
    peerAddress: '192.168.1.31',
    ingress: 'wifi' as const,
  };
  const refusal = networkLevelRefusal({ method, paths: [path], facts });
  expect(refusal?.surface).toBe(matchNetworkRefusedRoute(method, [path], false)?.surface);
  return refusal?.surface;
}

describe('the network level after the A5 renames', () => {
  it.each([
    [
      undefined,
      'POST /api/agents/a1/mcp-servers/s1/enable',
      'PUT /api/agents/a1/mcp-servers/s1/enabled',
    ],
    [
      undefined,
      'POST /api/agents/a1/mcp-servers/s1/disable',
      'DELETE /api/agents/a1/mcp-servers/s1/enabled',
    ],
    [
      undefined,
      'POST /api/agents/a1/mcp-servers/s1/test',
      'POST /api/agents/a1/mcp-servers/s1/checks',
    ],
    [
      'front-door',
      'POST /api/connectors/connections/c1/remove',
      'DELETE /api/connectors/connections/c1/listing',
    ],
    [undefined, 'POST /api/sessions/s1/tasks/t1/stop', 'DELETE /api/sessions/s1/tasks/t1'],
    [undefined, 'POST /api/computers/start', 'PUT /api/computers/running'],
    [undefined, 'POST /api/computers/stop', 'DELETE /api/computers/running'],
    [undefined, 'POST /api/computers/sign-in', 'POST /api/computers/sign-in-window'],
    [
      undefined,
      'POST /api/marketplace/packages/p1/preview',
      'POST /api/marketplace/packages/p1/previews',
    ],
  ])('answered the network with %s for %s, as %s answers now', (surface, old, renamed) => {
    expect(now(old)).toBe(surface);
    expect(now(renamed)).toBe(surface);
  });

  it('moves the one signed reach row old to new with its values unchanged', () => {
    const routes = reach.routes as Record<string, unknown>;
    const moved: Record<string, [string, unknown]> = {
      'POST /api/marketplace/packages/:name/preview': [
        'POST /api/marketplace/packages/:name/previews',
        {
          reach: 'handler-rules',
          rules: ['none'],
          reason: 'A read-ish mark, preview or report that changes no power.',
        },
      ],
    };
    for (const [old, [renamed, row]] of Object.entries(moved)) {
      expect(routes).not.toHaveProperty([old]);
      expect(routes[renamed]).toEqual(row);
    }
  });
});

/**
 * The census of chat doors (spec `send-to-an-agent` §8.7, P51, DOR-5325):
 * every route the server answers and every outside MCP tool that takes a chat
 * id or carries a chat's content must have a stated answer for a key with
 * `own` reach (seat check, or the person's only), or be named as no chat door
 * with why. A new door with no answer fails here, so it is closed until
 * someone states one.
 *
 * Routes come from the route census baseline, which `http/__tests__/route-census.test.ts`
 * keeps equal to what the real server serves; tools from the registry.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { capabilityMcpInputObject } from '../../../services/core/capabilities/mcp-projection.js';
import {
  chatDoorOf,
  MCP_CHAT_TOOLS,
  NEW_CHAT_DOOR,
  doorMatches,
  NOT_CHAT_DOORS,
  NOT_CHAT_TOOLS,
  PERSON_DOORS,
  SEAT_DOORS,
} from '../chat-doors.js';

const BASELINE = path.resolve(__dirname, '../../../http/__tests__/route-census.baseline.json');

/** A route that looks like a chat door by what its path names. */
const LOOKS_LIKE_A_CHAT = /session|chat|transcript|approvals|^GET \/api\/events$/i;

/** A tool that looks like a chat door: it names a chat, or reads one. */
const TOOL_NAMES_A_CHAT = /^(sessionId|sessionIds|chatId|session)$/;

/** Whether a route is named as no chat door. */
function notAChatDoor(method: string, routePath: string): boolean {
  return Object.keys(NOT_CHAT_DOORS).some((door) =>
    doorMatches({ door, answer: 'person' }, method, routePath)
  );
}

/** Every chat-looking route this list has no answer for. */
function unanswered(routes: readonly string[]): string[] {
  return routes
    .filter((route) => LOOKS_LIKE_A_CHAT.test(route))
    .filter((route) => {
      const [method, routePath] = route.split(' ') as [string, string];
      if (notAChatDoor(method, routePath)) return false;
      return chatDoorOf(method, routePath) === undefined;
    });
}

describe('chat doors census', () => {
  const routes = (JSON.parse(readFileSync(BASELINE, 'utf8')) as { routes: string[] }).routes;

  it('answers every route that takes a chat id or carries a chat', () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(unanswered(routes)).toEqual([]);
  });

  it('fails a new chat route with no answer', () => {
    expect(unanswered([...routes, 'GET /api/chat-exports/:sessionId'])).toEqual([
      'GET /api/chat-exports/:sessionId',
    ]);
  });

  it('names no door twice and lists nothing that is not served', () => {
    const named = [...PERSON_DOORS, ...SEAT_DOORS, NEW_CHAT_DOOR].map((door) => door.door);
    expect(new Set(named).size).toBe(named.length);
    // Every no-chat entry answers a route the server serves, so a stale one is noticed.
    const served = routes.map((route) => route.split(' ') as [string, string]);
    expect(
      Object.keys(NOT_CHAT_DOORS).filter(
        (door) => !served.some(([m, p]) => doorMatches({ door, answer: 'person' }, m, p))
      )
    ).toEqual([]);
    // Every door answers at least one served route, so a stale one is noticed.
    const unused = [...PERSON_DOORS, ...SEAT_DOORS].filter(
      (door) =>
        !routes.some((route) => {
          const [method, routePath] = route.split(' ') as [string, string];
          return chatDoorOf(method, routePath) === door;
        })
    );
    expect(unused.map((door) => door.door)).toEqual([]);
  });

  it('answers every outside MCP tool that names a chat', () => {
    const registry = composeCapabilityRegistryForDocs();
    const chatTools = registry.capabilities
      .filter((capability) => capability.surfaces.mcp?.servers.includes('external'))
      .filter((capability) =>
        Object.keys(capabilityMcpInputObject(capability).shape).some((key) =>
          TOOL_NAMES_A_CHAT.test(key)
        )
      )
      .map((capability): string => capability.id)
      .sort();
    expect(
      chatTools.filter((id) => MCP_CHAT_TOOLS[id] === undefined && NOT_CHAT_TOOLS[id] === undefined)
    ).toEqual([]);
    const named = [...Object.keys(MCP_CHAT_TOOLS), ...Object.keys(NOT_CHAT_TOOLS)];
    expect(named.filter((id) => !chatTools.includes(id))).toEqual([]);
  });
});

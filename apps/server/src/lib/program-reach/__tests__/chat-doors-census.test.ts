/**
 * The census of chat doors (spec `send-to-an-agent` §8.7, P51, DOR-5325):
 * every route the server answers and every capability (on any door: its REST
 * path, `/invoke` and `/mcp`) that takes a chat id or carries a chat's content must have a stated answer for a key with
 * `own` reach (seat check, or the person's only), or be named as no chat door
 * with why. A new door with no answer fails here, so it is closed until
 * someone states one.
 *
 * Routes come from the route census baseline, which `http/__tests__/route-census.test.ts`
 * keeps equal to what the real server serves; capabilities from the registry, by
 * what their input and output name.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import {
  CHAT_CAPABILITIES,
  chatCapabilityAnswer,
  chatDoorOf,
  MCP_CHAT_RESOURCES,
  NEW_CHAT_DOOR,
  doorMatches,
  NOT_CHAT_CAPABILITIES,
  NOT_CHAT_DOMAINS,
  NOT_CHAT_DOORS,
  PERSON_DOMAINS,
  PERSON_DOORS,
  SEAT_DOORS,
} from '../chat-doors.js';

const BASELINE = path.resolve(__dirname, '../../../http/__tests__/route-census.baseline.json');

/** A route that looks like a chat door by what its path names. */
const LOOKS_LIKE_A_CHAT =
  /session|chat|transcript|approvals|rooms|relay|inbox|messages|history|^GET \/api\/events$/i;

/** A field that names a chat or carries one: in a capability's input or anywhere in its output. */
const NAMES_A_CHAT = /^(sessionId|sessionIds|chatId|chatIds|session|sessions|chats|transcript)$/;

/** Every property name anywhere in a schema, read off its JSON Schema. */
function fieldNames(schema: z.ZodType, io: 'input' | 'output'): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (record.properties && typeof record.properties === 'object') {
      for (const key of Object.keys(record.properties)) names.add(key);
    }
    Object.values(record).forEach(walk);
  };
  walk(z.toJSONSchema(schema, { io, unrepresentable: 'any' }));
  return names;
}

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

  const registry = composeCapabilityRegistryForDocs();
  const domainOf = (id: string) => id.split('.')[0]!;
  const namesAChat = (capability: (typeof registry.capabilities)[number]) =>
    capability.surfaces.http?.path.includes('{sessionId}') ||
    [...fieldNames(capability.input, 'input'), ...fieldNames(capability.output, 'output')].some(
      (key) => NAMES_A_CHAT.test(key)
    );

  it('answers every capability a key can reach, on every door', () => {
    const reachable = registry.capabilities.filter((c) => c.surfaces.http?.audience !== 'person');
    expect(reachable.length).toBeGreaterThan(100);
    const answered = (id: string) =>
      CHAT_CAPABILITIES[id] !== undefined ||
      NOT_CHAT_CAPABILITIES[id] !== undefined ||
      PERSON_DOMAINS[domainOf(id)] !== undefined ||
      NOT_CHAT_DOMAINS[domainOf(id)] !== undefined;
    expect(reachable.map((c) => c.id).filter((id) => !answered(id))).toEqual([]);
    // A capability that names a chat needs a row or a person domain, never a no-chat domain alone.
    expect(
      reachable
        .filter(namesAChat)
        .map((c) => c.id)
        .filter(
          (id) =>
            CHAT_CAPABILITIES[id] === undefined &&
            NOT_CHAT_CAPABILITIES[id] === undefined &&
            PERSON_DOMAINS[domainOf(id)] === undefined
        )
    ).toEqual([]);
  });

  it('leaves every door made for a program key open to one', () => {
    const programDoors = registry.capabilities
      .filter((c) => c.surfaces.http?.callerBar === 'program')
      .map((c): string => c.id);
    expect(programDoors.length).toBeGreaterThan(0);
    expect(programDoors.filter((id) => chatCapabilityAnswer(id) !== undefined)).toEqual([]);
    // The chats' own claims beside them stay the person's.
    expect(chatCapabilityAnswer('work-claims.claim')).toBe('person');
  });

  it('checks each seat row on a field its input declares, and names only what exists', () => {
    const byId = new Map<string, (typeof registry.capabilities)[number]>(
      registry.capabilities.map((c) => [c.id, c])
    );
    const misread = Object.entries(CHAT_CAPABILITIES).flatMap(([id, answer]) => {
      if (answer === 'person') return [];
      const schema = z.toJSONSchema(byId.get(id)!.input, {
        io: 'input',
        unrepresentable: 'any',
      }) as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      const declared = schema.properties?.[answer.seat] !== undefined;
      const required = schema.required?.includes(answer.seat) ?? false;
      return declared && (required || answer.ifNamed) ? [] : [id];
    });
    expect(misread).toEqual([]);
    const ids = new Set<string>(byId.keys());
    const domains = new Set([...ids].map(domainOf));
    const named = [...Object.keys(CHAT_CAPABILITIES), ...Object.keys(NOT_CHAT_CAPABILITIES)];
    expect(named.filter((id) => !ids.has(id))).toEqual([]);
    const domainNames = [...Object.keys(PERSON_DOMAINS), ...Object.keys(NOT_CHAT_DOMAINS)];
    expect(domainNames.filter((d) => !domains.has(d))).toEqual([]);
    expect(new Set(domainNames).size).toBe(domainNames.length);
    // A person row inside a person domain says nothing the domain does not.
    expect(
      Object.entries(CHAT_CAPABILITIES)
        .filter(([id, answer]) => answer === 'person' && PERSON_DOMAINS[domainOf(id)] !== undefined)
        .map(([id]) => id)
    ).toEqual([]);
  });

  it('answers every outside MCP resource that lists or reads a chat', () => {
    const dir = path.resolve(__dirname, '../../../services/core/mcp-resources');
    const uris = readdirSync(dir)
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) => [
        ...readFileSync(path.join(dir, file), 'utf8').matchAll(/'(dorkos:\/\/[^']+)'/g),
      ])
      .map((match) => match[1]!)
      .filter((uri) => /session|chat|transcript/i.test(uri));
    expect(new Set(uris)).toEqual(new Set(Object.keys(MCP_CHAT_RESOURCES)));
  });
});

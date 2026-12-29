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
  PROGRAM_CAPABILITIES,
  SEAT_DOORS,
  UPGRADE_DOORS,
} from '../chat-doors.js';

const BASELINE = path.resolve(__dirname, '../../../http/__tests__/route-census.baseline.json');

/**
 * Every `/api` route with no row, where a key with `own` reach meets the route's
 * own rules. Adding a route here is a decision, made in the PR that adds it.
 */
const OPEN_ROUTES = path.resolve(__dirname, 'open-routes.baseline.json');

/** A route that looks like a chat door by what its path names. */
const LOOKS_LIKE_A_CHAT =
  /session|chat|transcript|approvals|rooms|relay|inbox|messages|history|^GET \/api\/events$/i;

/** A field that names a chat or carries one: in a capability's input or anywhere in its output. */
const NAMES_A_CHAT = /^(sessionId|sessionIds|chatId|chatIds|session|sessions|chats|transcript)$/;

/** An input that names a folder or a file on this computer. */
const NAMES_A_PATH = /^(cwd|dir|directory|folder|roots?|path|source|.*Paths?|.*Root)$/;

/**
 * Those a key with `own` reach still meets by their own rules: they answer
 * names, statuses and an agent's setup, or act behind their own gate. The two
 * page doors read a folder for a person or an agent only.
 */
const PATHS_LEFT_OPEN: readonly string[] = [
  'agents.create_agent',
  'extensions.follow_folder',
  'harness.status',
  'marketplace.apply_updates',
  'marketplace.check_files',
  'marketplace.check_updates',
  'marketplace.create_dev_link',
  'marketplace.create_dev_link_preview',
  'marketplace.create_update_check',
  'marketplace.install',
  'marketplace.install_package',
  'marketplace.link',
  'marketplace.list_installations',
  'marketplace.preview_package',
  'marketplace.uninstall',
  'marketplace.uninstall_package',
  'marketplace.update',
  'mcp.config',
  'mesh.deny_path',
  'mesh.discover_agents',
  'mesh.register_folder',
  'operator.sidebar_add_to_group',
  'operator.sidebar_remove_from_group',
  'page.preview',
  'page.publish',
  'sessions.list',
  'templates.create',
];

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

  it('keeps everything a mini app serves the person’s, under any path or name', () => {
    for (const routePath of ['/api/ext', '/api/ext/made-up', '/api/ext/made-up/proxy/a/b']) {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        expect(chatDoorOf(method, routePath)?.answer, `${method} ${routePath}`).toBe('person');
      }
    }
    expect(chatCapabilityAnswer('ext_not_registered.anything')).toBe('person');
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

  it('states an answer for every /api route, whatever its name', () => {
    const answeredAsCapability = new Set(
      registry.capabilities
        .filter((c) => c.surfaces.http && chatCapabilityAnswer(c.id) !== undefined)
        .map(
          ({ surfaces: { http } }) =>
            `${http!.method.toUpperCase()} ${http!.path.replace(/\{(\w+)\}/g, ':$1')}`
        )
    );
    const open = routes.filter((route) => {
      const [method, routePath] = route.split(' ') as [string, string];
      // The test runtime's own doors are never mounted in production.
      if (!routePath.startsWith('/api/') || routePath.startsWith('/api/test/')) return false;
      if (notAChatDoor(method, routePath) || chatDoorOf(method, routePath)) return false;
      // A capability's REST path answers as the capability does.
      return !answeredAsCapability.has(route);
    });
    const stated = JSON.parse(readFileSync(OPEN_ROUTES, 'utf8')) as { routes: string[] };
    expect(open).toEqual(stated.routes);
  });

  it('answers every capability a key can reach, on every door', () => {
    const reachable = registry.capabilities.filter((c) => c.surfaces.http?.audience !== 'person');
    expect(reachable.length).toBeGreaterThan(100);
    const answered = (id: string) =>
      CHAT_CAPABILITIES[id] !== undefined ||
      PROGRAM_CAPABILITIES[id] !== undefined ||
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

  it('leaves the doors made for programs open to a key, each held as its row says', () => {
    const heldBy = (kind: string) =>
      Object.keys(PROGRAM_CAPABILITIES)
        .filter((id) => PROGRAM_CAPABILITIES[id]!.heldBy === kind)
        .sort();
    // Pinned by name: a new row is a decision about what a key may reach.
    expect(heldBy('program-bar')).toEqual([
      'work-claims.create_program_claim',
      'work-claims.delete_program_claim',
      'work-claims.list_program_claims',
    ]);
    expect(heldBy('handler')).toEqual(['agent.send', 'runs.get', 'runs.halt']);
    // A `program-bar` row carries that bar, and every door with the bar has a row.
    const barred = registry.capabilities
      .filter((c) => c.surfaces.http?.callerBar === 'program')
      .map((c): string => c.id);
    expect(barred.sort()).toEqual(heldBy('program-bar'));
    expect(barred.filter((id) => chatCapabilityAnswer(id) !== undefined)).toEqual([]);
    // The chats' own claims beside them stay the person's.
    expect(chatCapabilityAnswer('work-claims.claim')).toBe('person');
  });

  it('pins every capability a key can reach that is handed a folder or a file', () => {
    // By what it is handed, not by its path: a new one is decided here.
    const handedAPath = registry.capabilities
      .filter((c) => c.surfaces.http?.audience !== 'person')
      .filter((c) => chatCapabilityAnswer(c.id) === undefined)
      .filter((c) => [...fieldNames(c.input, 'input')].some((key) => NAMES_A_PATH.test(key)))
      .map((c): string => c.id);
    expect(handedAPath.sort()).toEqual(PATHS_LEFT_OPEN);
  });

  it('answers every WebSocket upgrade by name', () => {
    const src = path.resolve(__dirname, '../../..');
    const names = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
      .map((file) => readFileSync(path.join(src, file), 'utf8'))
      .flatMap((text) => [
        ...text.matchAll(/: UpgradeRoute(?: = |\s*\{\s*return )\{\s*name: '([^']+)'/g),
      ])
      .map((match) => match[1]!);
    expect(names.sort()).toEqual(Object.keys(UPGRADE_DOORS).sort());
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

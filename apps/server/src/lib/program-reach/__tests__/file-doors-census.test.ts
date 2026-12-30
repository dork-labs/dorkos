/**
 * The census of doors that read files or take a folder (spec
 * `send-to-an-agent` §8.7, DOR-5325): each tool a key can reach that is handed
 * a path has a stated answer in `file-doors.ts`, and each row names a door and
 * an input that exist. A new tool with no answer fails here, and is refused to
 * a key without files when its call names a path.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mountedCapabilities } from '../../../routes/capability-http.js';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { chatCapabilityAnswer, chatDoorOf, doorMatches } from '../chat-doors.js';
import {
  FILE_CAPABILITIES,
  FILE_DOMAINS,
  FILE_ROUTES,
  NO_KEY,
  NAMES_A_PATH,
  fileCapabilityAnswer,
} from '../file-doors.js';
import { keyWriteAnswer } from '../key-writes.js';

const BASELINE = path.resolve(__dirname, '../../../http/__tests__/route-census.baseline.json');
const routes = (JSON.parse(readFileSync(BASELINE, 'utf8')) as { routes: string[] }).routes;
const capabilities = composeCapabilityRegistryForDocs().capabilities;

/** Every input name anywhere in what a tool is sent: its input, and a body it reads itself. */
function inputNames({ input, httpBody }: (typeof capabilities)[number]): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const { properties } = node as { properties?: unknown };
    if (properties && typeof properties === 'object') {
      Object.keys(properties).forEach((key) => names.add(key));
    }
    Object.values(node).forEach(walk);
  };
  for (const schema of [input, httpBody]) {
    if (schema) walk(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
  }
  return names;
}

/** The hand-written trees that read or list what is on this computer's disk. */
const FILE_TREES =
  /^\w+ \/api\/(files|uploads|diff|git|directory|projects|workspaces|workbench|rooms\/:\w+\/files)(\/|$)/;

/** Under those trees and open: each checks something else. */
const ANSWERED_ELSEWHERE: Readonly<Record<string, string>> = {
  'GET /api/workbench/serve/:token':
    'the link carries its own proof, made by `sign`, which is held',
  'GET /api/workbench/serve/:token/:splat{.+}': 'the same',
  'PATCH /api/rooms/:id/files': 'a room refuses every key’s write',
  'POST /api/rooms/:id/files': 'a room refuses every key’s write',
};

/** Inputs a held row leaves alone, by tool. */
const LEFT_ALONE: readonly string[] = [
  // A place inside the agent's folder, not a folder.
  'operator.update_agent_config path',
  // One of the installations in view: everybody's, a registered agent's, or the held `projectPath`'s.
  'marketplace.apply_updates installPath',
];

describe('file doors census', () => {
  it('answers every tool a key can reach that is handed a path', () => {
    const unanswered = capabilities
      .filter((c) => c.surfaces.http?.audience !== 'person')
      .filter((c) => [...inputNames(c)].some((name) => NAMES_A_PATH.test(name)))
      .map((c): string => c.id)
      .filter((id) => fileCapabilityAnswer(id) === undefined);
    expect(unanswered).toEqual([]);
  });

  it('says no key only of a tool that refuses every key', () => {
    const refused = Object.entries(FILE_CAPABILITIES)
      .filter(([, row]) => 'open' in row && row.open === NO_KEY.open)
      .map(([id]) => id);
    expect(refused.length).toBeGreaterThan(5);
    expect(refused.filter((id) => keyWriteAnswer(id) !== 'person')).toEqual([]);
    const observed = capabilities.filter((c) => refused.includes(c.id) && c.tier === 'observe');
    expect(observed.map((c) => c.id)).toEqual([]);
  });

  it('names only tools, domains and inputs that exist', () => {
    const byId = new Map(capabilities.map((c) => [c.id as string, c]));
    const domains = new Set([...byId.keys()].map((id) => id.split('.')[0]));
    expect(FILE_DOMAINS.filter((domain) => !domains.has(domain))).toEqual([]);
    const wrong = Object.entries(FILE_CAPABILITIES).flatMap(([id, row]) => {
      const tool = byId.get(id);
      if (!tool) return [id];
      if ('open' in row) return [];
      // `projectPath` and the rest are one list the package tools share: each uses some of it.
      const fields = [...(row.named ?? []), ...(row.local ?? [])];
      const declared = inputNames(tool);
      const used = fields.length === 0 || fields.some((field) => declared.has(field));
      // Every path the tool takes is one its row looks at.
      const missed =
        fields.length > 0 && !row.settings
          ? [...declared].filter((name) => NAMES_A_PATH.test(name) && !fields.includes(name))
          : [];
      return used && missed.length === 0 ? [] : [`${id} ${missed.join()}`];
    });
    expect(wrong).toEqual(LEFT_ALONE);
  });

  it('holds only routes that are served', () => {
    const served = routes.map((route) => route.split(' ') as [string, string]);
    const gone = Object.keys(FILE_ROUTES).filter(
      (door) => !served.some(([method, at]) => doorMatches({ door }, method, at))
    );
    expect(gone).toEqual([]);
  });

  it('answers every hand-written route under a tree of files, or leaves it to its tool', () => {
    const tools = new Set(
      mountedCapabilities().flatMap(({ id, surfaces: { http } }) =>
        http && fileCapabilityAnswer(id)
          ? [`${http.method.toUpperCase()} ${http.path.replace(/\{([^}]+)\}/g, ':$1')}`]
          : []
      )
    );
    const open = routes
      .filter((route) => FILE_TREES.test(route) && !tools.has(route))
      .filter((route) => {
        const [method, at] = route.split(' ') as [string, string];
        return !Object.keys(FILE_ROUTES).some((door) => doorMatches({ door }, method, at));
      });
    expect(open.sort()).toEqual(Object.keys(ANSWERED_ELSEWHERE).sort());
  });

  it('knows every outside MCP resource, none of which reads a file', () => {
    const dir = path.resolve(__dirname, '../../../services/core/mcp-resources');
    const uris = readdirSync(dir)
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) => [
        ...readFileSync(path.join(dir, file), 'utf8').matchAll(/'(dorkos:\/\/[^']+)'/g),
      ])
      .map((match) => match[1]!);
    expect([...new Set(uris)].sort()).toEqual([
      'dorkos://agents',
      'dorkos://agents/{id}',
      'dorkos://capabilities',
      'dorkos://sessions',
      'dorkos://sessions/{id}',
      'dorkos://skills',
      'dorkos://skills/{name}',
    ]);
  });

  it('knows every tool A2A runs, none of which takes a path', () => {
    const port = path.resolve(__dirname, '../../../routes/a2a-send-port.ts');
    const ran = [...readFileSync(port, 'utf8').matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]!);
    expect(ran.sort()).toEqual(['agent.send', 'runs.get', 'runs.halt']);
    const takesAPath = capabilities
      .filter((c) => ran.includes(c.id))
      .filter((c) => [...inputNames(c)].some((name) => NAMES_A_PATH.test(name)));
    expect(takesAPath.map((c) => c.id)).toEqual([]);
  });

  it('keeps a terminal and a scan by route the person’s for a key that reads its own chats', () => {
    expect(chatDoorOf('POST', '/api/terminal')?.answer).toBe('person');
    expect(chatCapabilityAnswer('terminal.create')).toBe('person');
    expect(keyWriteAnswer('terminal.create')).toBe('full');
    expect(chatDoorOf('POST', '/api/discovery/scans')?.answer).toBe('person');
  });
});

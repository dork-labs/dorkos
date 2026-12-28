/**
 * @vitest-environment node
 *
 * R1's two censuses (spec `space-computer-contract` §15.4, W5; Security, t2d):
 *
 * 1. Every capability that writes under `computers.*`, `space-computers.*`,
 *    `agents.place*` or `machine.*`, or that this domain declares, takes the
 *    person or account-owner bar and the person audience, and has no MCP surface: no agent
 *    reaches a write to the computer record or a placement on any door.
 * 2. Only `services/space-computers/` names the three tables, and only the link
 *    and unlink routes, startup and the composition root import the domain:
 *    nothing else can write a record or a placement.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { composeCapabilityRegistryForDocs } from '../../core/self-description/dorkos-registry.js';
import { writesComputerRecord } from '../record-writes.js';
import { spaceComputersDomain } from '../space-computer-capabilities.js';

const SRC = fileURLToPath(new URL('../../../', import.meta.url));

/** Every non-test source file under `apps/server/src`, relative to it. */
function sources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      out.push(...sources(full));
    } else if (/\.ts$/.test(name) && !/\.(test|spec)\.ts$/.test(name)) {
      out.push(path.relative(SRC, full).split(path.sep).join('/'));
    }
  }
  return out;
}

/** Whether a capability id is one the record's writes go under: the rule the wire table reads too. */
const governed = writesComputerRecord;

describe('census 1: no agent reaches a write to the record or a placement', () => {
  const domainIds = new Set(spaceComputersDomain.capabilities.map((c) => c.id));
  const all = composeCapabilityRegistryForDocs().capabilities.filter(
    (c) => governed(c.id) || domainIds.has(c.id)
  );

  it('finds the domain’s doors', () => {
    expect(all.map((c) => c.id).sort()).toEqual(
      expect.arrayContaining([
        'agents.place',
        'agents.placement',
        'space-computers.get',
        'space-computers.list',
        'space-computers.rename',
      ])
    );
  });

  // Whatever its tier says: a person's write (the bar, the audience, no MCP),
  // or a plain read (a GET and nothing else, no MCP).
  it.each(all.map((c) => [c.id, c] as const))(
    '%s is a person’s write or a plain read, with no MCP surface',
    (_id, capability) => {
      const { http, mcp } = capability.surfaces;
      expect(mcp).toBeUndefined();
      // The computers.* writes take the stricter owner bar, and have no MCP door either.
      const personWrite =
        http?.audience === 'person' &&
        (http.callerBar === 'person' || http.callerBar === 'account-owner');
      const plainRead =
        capability.tier === 'observe' &&
        http?.method === 'get' &&
        Object.keys(capability.surfaces).length === 1;
      expect({ id: capability.id, held: personWrite || plainRead }).toEqual({
        id: capability.id,
        held: true,
      });
    }
  );
});

describe('census 2: only the domain writes its tables', () => {
  const files = sources();

  it('names `spaceComputers`, `spaceComputerAgents` and `spaceComputerAgentMoves` only inside the domain', () => {
    const naming = files.filter((file) => {
      const text = readFileSync(path.join(SRC, file), 'utf8');
      return (
        /@dorkos\/db/.test(text) &&
        /\b(spaceComputers|spaceComputerAgents|spaceComputerAgentMoves)\b/.test(text)
      );
    });
    expect(naming).toContain('services/space-computers/record-store.ts');
    expect(naming.every((file) => file.startsWith('services/space-computers/'))).toBe(true);
  });

  it('names the tables by their SQL names nowhere in the server outside the domain', () => {
    const raw = files.filter(
      (file) =>
        !file.startsWith('services/space-computers/') &&
        /\bspace_computers?\b|\bspace_computer_agents\b|\bspace_computer_agent_moves\b/.test(
          readFileSync(path.join(SRC, file), 'utf8')
        )
    );
    expect(raw).toEqual([]);
  });

  it('is imported only by the link and unlink routes, startup and the composition root', () => {
    const importers = files.filter(
      (file) =>
        !file.startsWith('services/space-computers/') &&
        /from '\.[^']*\/space-computers\/[^']*'/.test(readFileSync(path.join(SRC, file), 'utf8'))
    );
    expect(importers.sort()).toEqual([
      'routes/hub-computer-links.ts',
      'routes/hub-link.ts',
      'services/core/self-description/dorkos-registry.ts',
      'startup/mac-home/mac-home.ts',
      'startup/space-computers.ts',
    ]);
  });
});

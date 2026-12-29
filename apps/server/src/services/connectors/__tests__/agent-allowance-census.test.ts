/**
 * Only a person can let an agent change an app without asking (DOR-5645, Security's condition 1).
 * An allowance is an agent's power to skip cards, so if anything an agent reaches could set,
 * widen or move one, an agent could raise its own power. So:
 *
 * - its three doors are person-only, behind the account-decision bar, with no MCP surface, and
 *   the one that sets it waits for the owner to confirm it's them;
 * - no other capability in the whole composed registry takes an input that names teams or an
 *   allowance scope;
 * - the service is built in one place, only the doors and the composition root reach it, its
 *   writers are called from the doors alone, and only its own file names the table.
 *
 * These are tripwires, not proofs: a name pattern can miss a renamed field or an alias. The door
 * test (`routes/__tests__/connector-agent-allowances.test.ts`) proves the refusal itself.
 *
 * Adding a file here means an agent still can't reach an allowance through it. Say why.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OWNER_READS } from '../principal/owner-read-principals.js';
import { composeCapabilityRegistryForDocs } from '../../core/self-description/dorkos-registry.js';
import { serializeCapability } from '../../core/capabilities/registry.js';

const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** The person-only doors, and which one waits for "Confirm it's you". */
const DOORS: Record<string, { confirmFirst: boolean }> = {
  'connectors.list_agent_allowances': { confirmFirst: false },
  'connectors.allow_agent_writes': { confirmFirst: true },
  'connectors.stop_agent_allowance': { confirmFirst: false },
  // The team picker's read: person-only too, so no agent learns which teams it could be given.
  'connectors.list_allowance_teams': { confirmFirst: false },
};

/** The only files that may call the writers, each with why. */
const WRITER_FILES: Record<string, string> = {
  'services/connectors/owner-access/agent-allowance-capabilities.ts':
    'the person-only doors: account-decision bar, no MCP surface, a confirm to set one',
};

/** The only file that may name the table. */
const TABLE_FILES: Record<string, string> = {
  'services/connectors/access/agent-allowances.ts': 'the service: reads and writes it',
};

/** The only file that builds the service. */
const BUILDER_FILES: Record<string, string> = {
  'services/connectors/access/connector-access.ts':
    'the composition of the connector access services',
};

/** The only files that reach the service through the door deps (`.allowances`), each with why. */
const READER_FILES: Record<string, string> = {
  'services/connectors/owner-access/agent-allowance-capabilities.ts': 'the person-only doors',
  'startup/steps/connector-services.ts': 'hands the built service to the door deps',
};

/** An input key that would let a call carry an allowance: its teams, or its scope's value. */
const ALLOWANCE_INPUT = /"(teams?|team_?ids?|agent_?allowances?)"\s*:|"linear-issues"/i;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/** Server source files, relative and sorted, whose text matches `pattern`. */
function filesMatching(pattern: RegExp): string[] {
  return sourceFiles(SERVER_SRC)
    .filter((file) => pattern.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(SERVER_SRC, file).split(path.sep).join('/'))
    .sort();
}

describe('an allowance is a person’s alone (DOR-5645)', () => {
  const registry = composeCapabilityRegistryForDocs();

  it.each(Object.entries(DOORS))(
    '%s is person-only, with no MCP surface',
    (id, { confirmFirst }) => {
      const capability = registry.capabilities.find((candidate) => candidate.id === id);
      expect(capability, id).toBeDefined();
      expect(capability!.surfaces.mcp).toBeUndefined();
      expect(capability!.surfaces.http).toMatchObject({
        audience: 'person',
        callerBar: 'account-decision',
      });
      if (confirmFirst) expect(capability!.confirmFirst).toMatchObject({ bar: 'front-door' });
      else expect(capability!.confirmFirst).toBeUndefined();
    }
  );

  it('is in no other capability’s input, in the whole composed registry', () => {
    expect(registry.capabilities.length).toBeGreaterThan(50);
    const carrying = registry.capabilities
      .filter((capability) => !(capability.id in DOORS))
      .filter((capability) =>
        ALLOWANCE_INPUT.test(JSON.stringify(serializeCapability(capability).inputSchema))
      )
      .map((capability) => capability.id);
    expect(carrying).toEqual([]);
  });

  it('calls its writers only from the person-only doors', () => {
    expect(filesMatching(/\ballowances\.(allow|stop)\s*\(/)).toEqual(
      Object.keys(WRITER_FILES).sort()
    );
  });

  it('names its table only in its own service', () => {
    expect(filesMatching(/\bconnectionAgentAllowances\b|\bconnection_agent_allowances\b/)).toEqual(
      Object.keys(TABLE_FILES).sort()
    );
  });

  // The broker runs an owner principal only if this was minted for it, and only for the
  // operations its entry names. So only the team picker's read (DOR-5645, B1) and the pull
  // request lists' (DOR-5458) may mint one, each for exactly these.
  it('mints an owner read principal only in the two owner reads, each for its own operations', () => {
    expect(OWNER_READS).toEqual({
      'linear-teams': {
        toolkit: 'linear',
        operations: ['LINEAR_LIST_LINEAR_TEAMS', 'LINEAR_GET_ALL_LINEAR_TEAMS'],
      },
      'pull-request-states': {
        toolkit: 'github',
        operations: ['GITHUB_LIST_PULL_REQUESTS', 'GITHUB_GET_A_PULL_REQUEST'],
      },
    });
    expect(filesMatching(/\bmintOwnerReadPrincipal\s*\(/)).toEqual([
      'services/connectors/access/allowance-teams.ts',
      'services/connectors/principal/owner-read-principals.ts',
      'services/connectors/pull-request-states/owner-github-reads.ts',
    ]);
  });

  it('is reached through the door deps only by the doors and the composition root', () => {
    expect(filesMatching(/\.allowances\b/)).toEqual(Object.keys(READER_FILES).sort());
  });

  // DorkOS lifts the yes of an agent that leaves (Security's ruling 1): only the composition of
  // the access services calls it, and startup must hand it the registry and the fold's held check.
  it('lifts a removed agent’s yes only from the composition, which startup wires', () => {
    expect(filesMatching(/\bstopAll(ForAgent|Unregistered)\s*\(/)).toEqual([
      'services/connectors/access/agent-allowances.ts',
      'services/connectors/access/connector-access.ts',
    ]);
    const startup = fs.readFileSync(
      path.join(SERVER_SRC, 'startup/steps/connector-services.ts'),
      'utf8'
    );
    expect(startup).toMatch(/\bheldAgent: \(agentId\) => built\.arrivalRecord\.isHeld\(agentId\)/);
    expect(startup).toMatch(/\bagentRegistry: refs\.meshCore\b/);
  });

  // The gate reads a live yes (DOR-5645, A2b) through one read-only port, wired only by the
  // composition: nothing else calls `liveFor` or replaces the reader.
  it('is read by the write gate only through the reader the composition wires', () => {
    expect(filesMatching(/\ballowances\.liveFor\s*\(/)).toEqual([
      'services/connectors/access/connector-access.ts',
    ]);
    expect(filesMatching(/\bsetLiveAllowanceReader\s*\(/)).toEqual([
      'services/connectors/access/allowance-preflight.ts',
      'services/connectors/access/connector-access.ts',
    ]);
  });

  it('builds its service in one place', () => {
    expect(filesMatching(/\bnew ConnectorAgentAllowanceService\s*\(/)).toEqual(
      Object.keys(BUILDER_FILES).sort()
    );
  });
});

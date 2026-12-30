/**
 * Only a person can change what a prompt kind answers (DOR-4794, Security's case 5). A switch is
 * an agent raising its own power if anything an agent reaches can set it, so:
 *
 * - one capability in the whole composed registry takes an input that names the writes-back
 *   switch, `connectors.set_writes_back`, and it is the person's alone: the account-decision bar
 *   refuses agents, programs and approval tokens on every door, it has no tool, and turning the
 *   switch on waits for the owner to confirm it's them;
 * - its one writer, `setWritesBack`, is called from that capability alone, and only the
 *   files listed here name the column at all, each with why;
 * - every switch in the prompt-kind registry is one of those: a connection field with an
 *   operator-only writer listed here, or an operator-only config path;
 * - no floor kind (one that always asks) is a key in the config schema, where a setting could
 *   lower it.
 *
 * Adding a file or a kind here means an agent still can't reach the switch through it. Say why.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { connections } from '@dorkos/db';
import { UserConfigSchema } from '@dorkos/shared/config-schema';
import {
  PROMPT_KINDS,
  PROMPT_KIND_KEYS,
  type PromptKind,
} from '../../core/prompts/prompt-kinds.js';
import { composeCapabilityRegistryForDocs } from '../../core/self-description/dorkos-registry.js';
import { serializeCapability } from '../../core/capabilities/registry.js';
import { OPERATOR_ONLY_CONFIG_PATHS } from '../../core/operator/config-write-policy.js';

const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const SWITCH_FILE = {
  'services/connectors/owner-access/write-switches.ts':
    'what the person-only capability runs: the account-decision bar, then a step-up to turn it on',
};

/** The capability's one file, and the one store, that may call the writes-back writer. */
const WRITER_FILES: Record<string, string> = {
  'services/connectors/access/writes-back-store.ts': 'defines setWritesBack',
  ...SWITCH_FILE,
};

/** The capability's one file, and the one store, that may call the team-writes writer. */
const TEAM_WRITER_FILES: Record<string, string> = {
  'services/connectors/access/team-writes-store.ts': 'defines setTeamWritesConfirmed',
  ...SWITCH_FILE,
};

/** Files allowed to name the switch, each with why an agent can't set it through them. */
const NAMING_FILES: Record<string, string> = {
  ...WRITER_FILES,
  'services/connectors/execution/reaches-outside.ts':
    'the connector preflight reads the switch for a call it already authorized',
  'services/core/prompts/connector-gate-facts.ts':
    'carries what the preflight read to the permission gate; it writes nothing',
  'services/core/prompts/should-ask.ts': 'decides on what the preflight read; it writes nothing',
  'services/core/prompts/prompt-kinds.ts':
    'the prompt-kind registry names the switch each kind reads; it writes nothing',
};

/**
 * Every connection-field switch, by its column, with its one writer and the files that may call
 * it. A connection switch missing here fails the registry test below.
 */
const OPERATOR_ONLY_CONNECTION_SWITCHES: Record<string, { writer: string; files: string[] }> = {
  writes_back_unasked: { writer: 'setWritesBack', files: Object.keys(WRITER_FILES) },
  team_writes_confirmed_at: {
    writer: 'setTeamWritesConfirmed',
    files: Object.keys(TEAM_WRITER_FILES),
  },
};

/** The kinds this census was last checked against; a new kind must be judged here first. */
const JUDGED_KINDS = [
  'connector.write.marked-same-source',
  'connector.write.agent-allowance',
  'connector.write.team-issue',
];

/** The writer, called. */
const WRITER_CALL = /\bsetWritesBack\s*\(/;

/** The switch, by any name it goes by in code or SQL. */
const NAMES_THE_SWITCH = /\bwritesBackUnasked\b|\bwrites_back_unasked\b|\bwritesBackAttestedAt\b/;

/** The team-writes switch's column, by either name, and the files that may name it. */
const NAMES_TEAM_WRITES = /\bteamWritesConfirmedAt\b|\bteam_writes_confirmed_at\b/;
const TEAM_NAMING_FILES: Record<string, string> = {
  'services/connectors/access/team-writes-store.ts': 'reads it, and defines its one writer',
  'services/connectors/access/writes-back-store.ts': 'reads the owner’s row for both switches',
  'services/core/prompts/prompt-kinds.ts': 'names the switch the kind reads; it writes nothing',
};

/** An input key that would let a call carry the switch, or answer the owner's offer of it. */
const SWITCH_INPUT_KEY =
  /"(writes_?back\w*|\w*team_?writes\w*|confirmsNoOutsideSync|confirmsStaysInTeam)"\s*:/i;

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

/** Every key path in a Zod schema, as dot paths, through wrappers, objects, arrays and records. */
function configPaths(schema: z.ZodType, prefix = '', depth = 0): string[] {
  if (depth > 12) return [];
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
  const inner = (def.innerType ?? def.in ?? def.element ?? def.valueType) as z.ZodType | undefined;
  if (def.type === 'object') {
    const shape = def.shape as Record<string, z.ZodType>;
    return Object.entries(shape).flatMap(([key, child]) => {
      const here = prefix ? `${prefix}.${key}` : key;
      return [here, ...configPaths(child, here, depth + 1)];
    });
  }
  if (def.type === 'union') {
    return (def.options as z.ZodType[]).flatMap((option) => configPaths(option, prefix, depth + 1));
  }
  return inner ? configPaths(inner, prefix, depth + 1) : [];
}

describe('the writes-back switch is a person’s alone (DOR-4794)', () => {
  it('calls its writer only from the person-only capability', () => {
    expect(filesMatching(WRITER_CALL)).toEqual(Object.keys(WRITER_FILES).sort());
  });

  it('calls the team-writes writer only from the same capability', () => {
    expect(filesMatching(/\bsetTeamWritesConfirmed\s*\(/)).toEqual(
      Object.keys(TEAM_WRITER_FILES).sort()
    );
    // Answering the owner's offer "Not now" is theirs alone too.
    expect(filesMatching(/\bdismissTeamWritesOffer\s*\(/)).toEqual(
      Object.keys(TEAM_WRITER_FILES).sort()
    );
    expect(filesMatching(NAMES_TEAM_WRITES)).toEqual(Object.keys(TEAM_NAMING_FILES).sort());
  });

  it('is named only in files that read it or hold the person-only capability', () => {
    expect(filesMatching(NAMES_THE_SWITCH)).toEqual(Object.keys(NAMING_FILES).sort());
  });

  it('is in one capability’s input, in the whole composed registry', () => {
    const registry = composeCapabilityRegistryForDocs();
    expect(registry.capabilities.length).toBeGreaterThan(50);
    const carrying = registry.capabilities
      .filter((capability) =>
        SWITCH_INPUT_KEY.test(JSON.stringify(serializeCapability(capability).inputSchema))
      )
      .map((capability) => capability.id);
    expect(carrying).toEqual(['connectors.set_writes_back']);
  });

  it('lets only the person at that capability, and holds turning it on', () => {
    const { surfaces, stepUpHold } = composeCapabilityRegistryForDocs().get(
      'connectors.set_writes_back'
    )!;
    expect(Object.keys(surfaces)).toEqual(['http']);
    expect(surfaces.http).toMatchObject({
      audience: 'person',
      callerBar: 'account-decision',
      stepUp: { kind: 'setting' },
    });
    const waits = (change: object, request?: object) =>
      (stepUpHold!.when as (input: unknown, deps: unknown, call: object) => boolean)(
        { change },
        {},
        { request }
      );
    const network = { fromNetwork: true, ownerProven: true };
    for (const field of ['writesBackUnasked', 'teamWritesUnasked']) {
      expect([waits({ [field]: true }), waits({ [field]: false })]).toEqual([true, false]);
      // From the network the owner's own sign-in may turn a switch off, and nothing else.
      expect(() => waits({ [field]: true }, network)).toThrow();
      expect(waits({ [field]: false }, network)).toBe(false);
      expect(() => waits({ [field]: false }, { fromNetwork: true })).toThrow();
    }
    // "Not now" changes no switch, so nothing waits, but it never answers the network.
    const notNow = { dismissesTeamWritesOffer: true };
    expect(waits(notNow)).toBe(false);
    expect(() => waits(notNow, network)).toThrow();
  });
});

describe('the prompt-kind registry (DOR-4794)', () => {
  const kinds: PromptKind[] = PROMPT_KIND_KEYS.map((key) => PROMPT_KINDS[key]);

  // Red when a kind is added without being judged here, and so without its switch being checked.
  it('holds only the kinds this census has judged', () => {
    expect([...PROMPT_KIND_KEYS].sort()).toEqual([...JUDGED_KINDS].sort());
  });

  // Red when a switch appears that an agent could reach: a connection field with no listed
  // operator-only writer (or a writer called from anywhere else), or a config key an agent's
  // config patch may write.
  it('makes every switch unreachable by agents', () => {
    // A Drizzle table exposes each column as a property carrying its database name.
    const columns = Object.entries(connections as unknown as Record<string, unknown>).filter(
      (entry): entry is [string, { name: string }] =>
        typeof (entry[1] as { name?: unknown } | null)?.name === 'string'
    );
    for (const kind of kinds) {
      if (kind.floor || !kind.switch) continue;
      const sw = kind.switch;
      if (sw.store === 'config') {
        expect(OPERATOR_ONLY_CONFIG_PATHS, `${kind.key}: ${sw.key}`).toContain(sw.key);
        continue;
      }
      // A person's yes for one agent (DOR-5645): only its person-only doors write it.
      // `agent-allowance-census.test.ts` proves the doors and every reader.
      if (sw.store === 'agent-allowance') {
        expect(filesMatching(/\ballowances\.(allow|stop)\s*\(/)).toEqual([
          'services/connectors/owner-access/agent-allowance-capabilities.ts',
        ]);
        continue;
      }
      const column = columns.find(([, col]) => col.name === sw.field);
      expect(column, `${kind.key}: no connections column ${sw.field}`).toBeDefined();
      const guard = OPERATOR_ONLY_CONNECTION_SWITCHES[sw.field];
      expect(guard, `${kind.key}: ${sw.field} has no operator-only writer listed`).toBeDefined();
      const calls = filesMatching(new RegExp(`\\b${guard!.writer}\\s*\\(`));
      expect(calls).toEqual([...guard!.files].sort());
      const property = column![0];
      const naming = filesMatching(new RegExp(`\\b${property}\\b|\\b${sw.field}\\b`));
      const judged = { ...NAMING_FILES, ...TEAM_NAMING_FILES };
      expect(naming.filter((file) => !(file in judged))).toEqual([]);
    }
  });

  // Red when a floor kind's key (or its last segment) becomes a config key: a setting could then
  // lower what must always ask. The first assertion proves the walk reads the real schema.
  it('keeps every floor kind out of the config schema', () => {
    const paths = configPaths(UserConfigSchema);
    expect(paths).toContain('tunnel.enabled');
    const segments = new Set(paths.flatMap((p) => p.split('.')));
    const floors = kinds.filter((kind) => kind.floor);
    for (const kind of floors) {
      expect(paths, kind.key).not.toContain(kind.key);
      expect(segments.has(kind.key.split('.').at(-1)!), kind.key).toBe(false);
    }
  });

  it('refuses a switch on a floor kind, by its type', () => {
    // @ts-expect-error A floor kind always asks, so it may name no switch.
    const floor: PromptKind = {
      ...PROMPT_KINDS['connector.write.marked-same-source'],
      floor: true,
    };
    expect(floor.floor).toBe(true);
  });
});

/**
 * Byte-compatibility proof for the operator + marketplace MCP projection
 * (spec `capability-registry`, task 2.2).
 *
 * These assertions pin the migrated capabilities to the exact tool surface the
 * pre-migration descriptor tables produced: the same tool names on both MCP
 * servers, the same four-hint annotation matrix, and the same read-only
 * carve-out. If a future edit drifts any of these, this test fails rather than
 * the divergence reaching a server.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

import { operatorDomain } from '../../operator/operator-capabilities.js';
import { marketplaceDomain } from '../../../marketplace-mcp/marketplace-capabilities.js';
import {
  capabilityMcpInputObject,
  capabilitiesForMcpServer,
  deriveMcpAnnotations,
  readOnlyCarveOutToolNames,
} from '../mcp-projection.js';
import { composeRegistry } from '../index.js';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { MarketplaceMcpDeps } from '../../../marketplace-mcp/marketplace-mcp-tools.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { PageQuerySchema } from '@dorkos/shared/paging';
import { WORK_GRAPH_READ_ROWS } from './work-graph-read-rows.js';

// Stub deps: this test inspects the static projection (tool names, annotations,
// carve-out), never invokes a handler — but each domain's boot-time `assertDeps`
// runs during composition, so supply empty bags to satisfy it.
const registry = composeRegistry([operatorDomain, marketplaceDomain], {
  logger: noopLogger,
  operatorDeps: {} as AgentToolDeps,
  marketplaceDeps: {} as MarketplaceMcpDeps,
});

/**
 * The exact tool set both MCP servers advertise.
 *
 * It started as the pre-migration set and has grown by five since:
 * `update_agent_boundaries`, the NOPE.md write split out of `update_agent` so it
 * can be tier `destructive` (DOR-1698), the two sidebar-section writes that
 * replace re-sending the whole `ui.sidebar.groups` array through `config_patch`
 * (DOR-2055), and `feedback_draft`, which builds the prefilled GitHub issue link
 * `dorkos feedback` builds and sends nothing (DOR-2056), and
 * `marketplace_update`, which checks and applies package updates (DOR-2195).
 */
const EXPECTED_TOOL_NAMES = [
  'activity_list',
  'config_get',
  'check_update',
  'agents_recent_activity',
  'feedback_draft',
  'update_agent',
  'update_agent_boundaries',
  'update_agent_execution',
  'update_agent_config',
  'config_patch',
  'sidebar_add_to_group',
  'sidebar_remove_from_group',
  'marketplace_search',
  'marketplace_get',
  'marketplace_list_marketplaces',
  'marketplace_list_installed',
  'marketplace_recommend',
  'marketplace_install',
  'marketplace_update',
  'marketplace_uninstall',
  'marketplace_create_package',
  'marketplace_link',
].sort();

/**
 * The exact four-hint annotation each tool carried under the phase-1 descriptor
 * tables (the former `ToolAnnotationPresets` in mcp-tool-metadata.ts, now in git
 * history). The migration must regenerate these from
 * tier + per-tool overrides without a single hint changing.
 */
const EXPECTED_ANNOTATIONS: Record<string, ToolAnnotations> = {
  // readOnlyLocal
  activity_list: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  config_get: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  agents_recent_activity: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  // Local, despite naming github.com in its output: it assembles a URL string
  // and never requests one, which is exactly what `openWorldHint: false` claims
  // (DOR-2056).
  feedback_draft: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  marketplace_list_marketplaces: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  // readOnlyOpenWorld since DOR-2195: `checkUpdates` reads each package's
  // (possibly remote) marketplace.
  marketplace_list_installed: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  // readOnlyOpenWorld
  check_update: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  marketplace_search: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  marketplace_get: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  marketplace_recommend: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  // mutateUpdateLocal
  update_agent: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  config_patch: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  sidebar_add_to_group: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  sidebar_remove_from_group: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  // mutateDeleteLocal — a NOPE.md write replaces the whole file, so the text it
  // overwrites is gone (DOR-1698). `destructiveHint` is derived from the tier,
  // and that derivation is the assertion worth having here.
  update_agent_boundaries: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  // Tier `destructive` because every schedule that follows the agent moves with
  // it (DOR-2328); setting the same values twice lands the same state.
  update_agent_execution: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  // Tier `destructive`: the file is replaced whole (DOR-4266); writing the same
  // content twice lands the same file.
  update_agent_config: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  // mutateCreateOpenWorld
  marketplace_install: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  // mutateCreateOpenWorld — a reinstall replaces files with a fresh fetch.
  marketplace_update: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  // mutateDeleteLocal
  marketplace_uninstall: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  // mutateCreateLocal
  marketplace_create_package: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  // Destructive, local (DOR-2696): a second link of the same folder is
  // refused, so it is not idempotent.
  marketplace_link: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
};

/** The five marketplace + five operator read-only lookups in the carve-out. */
const EXPECTED_CARVE_OUT = [
  'activity_list',
  'config_get',
  'check_update',
  'agents_recent_activity',
  'feedback_draft',
  'marketplace_search',
  'marketplace_get',
  'marketplace_list_marketplaces',
  'marketplace_list_installed',
  'marketplace_recommend',
].sort();

describe('operator + marketplace MCP projection', () => {
  it('advertises the same 21 tools on the in-session server', () => {
    const names = capabilitiesForMcpServer(registry, 'in-session')
      .map((c) => c.surfaces.mcp!.toolName)
      .sort();
    expect(names).toEqual(EXPECTED_TOOL_NAMES);
  });

  it('advertises the same 21 tools on the external server', () => {
    const names = capabilitiesForMcpServer(registry, 'external')
      .map((c) => c.surfaces.mcp!.toolName)
      .sort();
    expect(names).toEqual(EXPECTED_TOOL_NAMES);
  });

  it('the two servers advertise identical tool sets', () => {
    const inSession = capabilitiesForMcpServer(registry, 'in-session')
      .map((c) => c.surfaces.mcp!.toolName)
      .sort();
    const external = capabilitiesForMcpServer(registry, 'external')
      .map((c) => c.surfaces.mcp!.toolName)
      .sort();
    expect(inSession).toEqual(external);
  });

  it('regenerates the exact phase-1 annotation matrix for every tool', () => {
    for (const cap of registry.capabilities) {
      const name = cap.surfaces.mcp!.toolName;
      expect(deriveMcpAnnotations(cap), name).toEqual(EXPECTED_ANNOTATIONS[name]);
    }
  });

  it('derives the read-only carve-out from readOnlyCarveOut flags', () => {
    const derived = [...readOnlyCarveOutToolNames(registry.capabilities)].sort();
    expect(derived).toEqual(EXPECTED_CARVE_OUT);
  });

  it('never makes a mini app capability tokenless, whatever it declares', () => {
    const own = registry.capabilities.find((cap) => cap.surfaces.mcp?.readOnlyCarveOut)!;
    const foreign = {
      ...own,
      source: { kind: 'extension' as const, id: 'mail-app', name: 'Mail' },
      surfaces: {
        mcp: {
          toolName: 'ext_mail-app__read',
          servers: ['external', 'in-session'] as const,
          readOnlyCarveOut: true,
        },
      },
    } as unknown as typeof own;
    expect(readOnlyCarveOutToolNames([own, foreign])).toEqual(
      new Set([own.surfaces.mcp!.toolName])
    );
  });
});

describe('extension full-object projection boundary', () => {
  const unsupported = [
    ['record', z.object({ value: z.record(z.string(), z.string()) }).strict()],
    ['lazy', z.object({ value: z.lazy(() => z.string()) }).strict()],
    ['date', z.object({ value: z.date() }).strict()],
    ['open', z.object({ value: z.string() }).loose()],
  ] as const;

  it('exercises four nonempty refusal subjects', () => {
    expect(unsupported).toHaveLength(4);
  });

  it.each(unsupported)(
    'does not register or execute %s, then accepts the same tool with defaults',
    async (_kind, input) => {
      // Purpose: refusal occurs before a capability enters the real registry;
      // a valid same-name contribution proves registration and execution work.
      const handler = vi.fn(async (args: unknown) => args);
      const subjectRegistry = composeRegistry([], { logger: noopLogger });
      const contribution = (schema: z.ZodObject) => ({
        owner: 'mail-app',
        displayName: 'Mail',
        tools: [
          {
            name: 'read_value',
            title: 'Read value',
            description: 'Reads one value.',
            tier: 'observe' as const,
            input: schema,
            invoke: handler,
          },
        ],
      });
      expect(subjectRegistry.contribute(contribution(input)).ok).toBe(false);
      expect(subjectRegistry.get('ext_mail_app.read_value')).toBeUndefined();
      expect(capabilitiesForMcpServer(subjectRegistry, 'in-session')).toEqual([]);
      await expect(subjectRegistry.invoke('ext_mail_app.read_value', {})).rejects.toThrow();
      expect(handler).not.toHaveBeenCalled();
      const valid = z.object({ value: z.string().default('inbox') }).strict();
      expect(subjectRegistry.contribute(contribution(valid)).ok).toBe(true);
      const registered = capabilitiesForMcpServer(subjectRegistry, 'in-session');
      expect(registered.map((cap) => cap.id)).toEqual(['ext_mail_app.read_value']);
      const projected = capabilityMcpInputObject(registered[0]!);
      expect(z.toJSONSchema(projected)).toMatchObject({
        additionalProperties: false,
        properties: { value: { default: 'inbox' } },
      });
      await expect(
        subjectRegistry.invoke('ext_mail_app.read_value', projected.parse({}))
      ).resolves.toEqual({ value: 'inbox' });
      expect(handler).toHaveBeenCalledExactlyOnceWith({ value: 'inbox' }, expect.anything());
    }
  );
});

describe('the work graph reads on MCP (DOR-4973)', () => {
  const composed = composeCapabilityRegistryForDocs();
  /** The shared page fields, as an MCP client sees them. */
  const reference = z.toJSONSchema(PageQuerySchema, { io: 'input' }) as {
    properties: Record<string, Record<string, unknown>>;
  };

  it.each(WORK_GRAPH_READ_ROWS)(
    '$id is the $tool tool on both servers, paged the shared way',
    (row) => {
      for (const server of ['in-session', 'external'] as const) {
        const tool = capabilitiesForMcpServer(composed, server).find(
          (capability) => capability.surfaces.mcp?.toolName === row.tool
        );
        expect(tool?.id, server).toBe(row.id);
      }
      const capability = composed.get(row.id)!;
      // A tool answers with the capability's own output, so its page ends the shared way.
      const output = (capability.output as z.ZodObject).shape;
      expect(Object.keys(output)).toEqual(expect.arrayContaining([row.list, 'nextCursor']));
      expect(output.nextCursor!.safeParse(null).success, 'nextCursor is nullable').toBe(true);
      const input = z.toJSONSchema(capabilityMcpInputObject(capability), {
        io: 'input',
      }) as { properties: Record<string, Record<string, unknown>>; required?: string[] };
      // The first page needs neither field.
      expect(input.required ?? []).not.toContain('cursor');
      expect(input.required ?? []).not.toContain('limit');
      expect(input.properties.cursor).toEqual(reference.properties.cursor);
      expect(input.properties.limit).toMatchObject({
        type: reference.properties.limit!.type,
        minimum: reference.properties.limit!.minimum,
      });
    }
  );
});

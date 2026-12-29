/**
 * Tests for the self-description domain and the DorkOS registry composition
 * (spec `capability-registry`, task 2.3): the `list_capabilities` capability, the
 * self-referential catalog, boot-time deps assertion, and the isError round-trip
 * through the registry → CapabilityToolError → re-wrapped MCP result.
 *
 * @vitest-environment node
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/index.js';
import { unwrapMcpEnvelope, CapabilityToolError } from '../../capabilities/mcp-envelope.js';
import { invokeCapabilityAsMcpResult } from '../../capabilities/mcp-projection.js';
import { operatorDomain } from '../../operator/operator-capabilities.js';
import { marketplaceDomain } from '../../../marketplace-mcp/marketplace-capabilities.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { MarketplaceMcpDeps } from '../../../marketplace-mcp/marketplace-mcp-tools.js';
import { capabilitiesDomain } from '../capabilities-domain.js';
import {
  capabilityCatalogSchema,
  DEFAULT_CAPABILITY_LIMIT,
  FULL_DETAIL_THRESHOLD,
  type ListCapabilitiesResult,
} from '../catalog-projection.js';
import { composeDorkOsCapabilityRegistry } from '../dorkos-registry.js';

const stubOperatorDeps = {} as AgentToolDeps;
const stubMarketplaceDeps = {} as MarketplaceMcpDeps;

describe('composeDorkOsCapabilityRegistry', () => {
  it('folds operator + marketplace + self-description into one registry', () => {
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: stubOperatorDeps,
      marketplaceDeps: stubMarketplaceDeps,
    });
    const ids = registry.capabilities.map((c) => c.id);
    expect(ids).toContain('operator.config_get');
    expect(ids).toContain('marketplace.search');
    expect(ids).toContain('capabilities.list');
  });

  it('omits a domain whose deps are absent (marketplace disabled)', () => {
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: stubOperatorDeps,
    });
    const ids = registry.capabilities.map((c) => c.id);
    expect(ids).toContain('operator.config_get');
    expect(ids).toContain('capabilities.list');
    expect(ids.some((id) => id.startsWith('marketplace.'))).toBe(false);
  });

  it('back-writes the registry so list_capabilities can serialize itself', async () => {
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: stubOperatorDeps,
    });
    const catalog = (await registry.invoke('capabilities.list', {})) as {
      capabilities: { id: string }[];
    };
    // The catalog contains the very capability that produced it — the
    // self-reference resolves without recursion (catalog() returns plain data).
    expect(catalog.capabilities.some((c) => c.id === 'capabilities.list')).toBe(true);
  });

  it('serves a catalog that validates against the real catalog schema', async () => {
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: stubOperatorDeps,
    });
    const catalog = registry.catalog();
    expect(() => capabilityCatalogSchema.parse(catalog)).not.toThrow();
    expect(catalog.catalogVersion).toMatch(/^[0-9a-f]{12}$/);
  });
});

/**
 * DOR-940: `list_capabilities` filters, paginates, and compacts by default so a
 * discovery call cannot dump the whole schema catalog into an agent's context.
 *
 * These run through `registry.invoke('capabilities.list', ...)` — the real
 * handler path the MCP tool and `dorkos call` both take — so reverting the
 * handler back to `requireRegistry(deps).catalog()` reddens every one: the raw
 * catalog has no `detail`/`total`, ignores `limit`/`domain`, and carries the
 * heavy `inputSchema` on every entry. Counts are derived from the live catalog,
 * never hard-coded, so they stay exact as domains are added.
 */
describe('list_capabilities filtering + pagination (DOR-940)', () => {
  const registry = composeDorkOsCapabilityRegistry({
    logger: noopLogger,
    operatorDeps: stubOperatorDeps,
    marketplaceDeps: stubMarketplaceDeps,
  });
  const allIds = registry.catalog().capabilities.map((c) => c.id);
  const invoke = (input: unknown) =>
    registry.invoke('capabilities.list', input) as Promise<ListCapabilitiesResult>;

  it('a no-argument call returns the whole catalog once, compact and bounded', async () => {
    const res = await invoke({});
    expect(res.detail).toBe('compact');
    expect(res.total).toBe(allIds.length);
    expect(res.returned).toBe(Math.min(DEFAULT_CAPABILITY_LIMIT, allIds.length));
    expect(res.capabilities).toHaveLength(res.returned);
    // Compact entries carry a one-line summary and DROP the heavy schemas and
    // full description that made the raw catalog overflow the token budget.
    for (const entry of res.capabilities) {
      expect(entry).toHaveProperty('summary');
      expect(entry).not.toHaveProperty('inputSchema');
      expect(entry).not.toHaveProperty('description');
    }
  });

  it('domain:"marketplace" returns exactly the marketplace.* capabilities', async () => {
    const expected = allIds.filter((id) => id.startsWith('marketplace.')).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(allIds.length); // a real filter, not the whole set

    const res = await invoke({ domain: 'marketplace' });
    expect(res.total).toBe(expected.length);
    expect(res.returned).toBe(expected.length);
    expect(res.capabilities.map((c) => c.id).sort()).toEqual(expected);
  });

  it('a filter selective enough comes back at full detail without being asked', async () => {
    // `capabilities` is one capability, well under FULL_DETAIL_THRESHOLD. (The
    // marketplace domain, which this used to use, grew past it with
    // `marketplace.update`, and a filter that broad stays compact on purpose.)
    const res = await invoke({ domain: 'capabilities' });
    expect(res.total).toBeGreaterThan(0);
    expect(res.total).toBeLessThanOrEqual(FULL_DETAIL_THRESHOLD);
    // A filter narrows detail to full, so the schemas are back for the few matches.
    expect(res.detail).toBe('full');
    for (const entry of res.capabilities) expect(entry).toHaveProperty('inputSchema');
  });

  it('an explicit detail:"compact" wins even when a filter is set', async () => {
    const res = await invoke({ domain: 'marketplace', detail: 'compact' });
    expect(res.detail).toBe('compact');
    for (const entry of res.capabilities) expect(entry).not.toHaveProperty('inputSchema');
  });

  it('paging with a small limit reaches every capability, id-sorted, no duplicates', async () => {
    // 20 keeps this to a few dozen pages; at 2 it came close to the 5 s limit as the catalog grew.
    const pageSize = 20;
    const collected: string[] = [];
    let cursor: string | undefined;
    // Bound the loop well above the page count so a stuck cursor fails loudly.
    for (let i = 0; i < allIds.length + 5; i += 1) {
      const page = await invoke({ limit: pageSize, ...(cursor ? { cursor } : {}) });
      expect(page.returned).toBeLessThanOrEqual(pageSize);
      collected.push(...page.capabilities.map((c) => c.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(collected).toEqual([...allIds].sort());
    expect(new Set(collected).size).toBe(collected.length);
  });

  it('a capped page states how many were omitted and how to page on', async () => {
    const page = await invoke({ limit: 2 });
    expect(page.returned).toBe(2);
    expect(page.total).toBe(allIds.length);
    expect(page.nextCursor).toBeTruthy();
    expect(page.guidance).toContain(String(allIds.length));
    expect(page.guidance).toContain('cursor');
  });
});

describe('boot-time deps assertion (fail-fast)', () => {
  it('throws when a domain is composed without its deps', () => {
    // A registry composed with operator capabilities but no operatorDeps must
    // fail at composition, not on the first invoke.
    expect(() => composeRegistry([operatorDomain], { logger: noopLogger })).toThrow(/operatorDeps/);
  });

  it('throws for the marketplace domain without its deps', () => {
    expect(() => composeRegistry([marketplaceDomain], { logger: noopLogger })).toThrow(
      /marketplaceDeps/
    );
  });
});

describe('list_capabilities surface', () => {
  it('advertises the list_capabilities tool on both MCP servers, read-only', () => {
    const cap = capabilitiesDomain.capabilities.find((c) => c.id === 'capabilities.list');
    expect(cap?.surfaces.mcp?.toolName).toBe('list_capabilities');
    expect(cap?.surfaces.mcp?.servers).toEqual(['in-session', 'external']);
    expect(cap?.surfaces.mcp?.readOnlyCarveOut).toBe(true);
    expect(cap?.tier).toBe('observe');
    expect(cap?.surfaces.http).toEqual({ method: 'get', path: '/api/capabilities/catalog' });
  });

  /**
   * The description is a model-facing interface. It once had to say the catalog
   * was not the full tool list, naming the families still registered by hand; they
   * are all on the registry now (C9b), so that caveat is deleted rather than
   * reworded. These assertions keep the old overclaims and the caveat from coming back.
   */
  describe('its description does not overclaim', () => {
    const description = () =>
      capabilitiesDomain.capabilities.find((c) => c.id === 'capabilities.list')!.description;

    it('never claims to list everything the agent can do', () => {
      const text = description().toLowerCase();
      expect(text).not.toContain('everything you can do');
      expect(text).not.toContain('all the tools');
    });

    it('names no tool family as missing from the catalog any more (C9b)', () => {
      expect(description()).not.toMatch(/not the full list|registered directly on the MCP server/i);
    });

    it('points at the universal actuation path by name', () => {
      expect(description()).toContain('dorkos call');
    });

    it('does not tell the model that any tool is untiered (DOR-509)', () => {
      const text = description().toLowerCase();
      expect(text).not.toContain('carry no permission tier');
      expect(text).not.toContain('carries no permission tier');
    });

    it('is written without em-dashes (repo-wide ban on model-facing prose)', () => {
      for (const cap of capabilitiesDomain.capabilities) {
        expect(cap.description).not.toContain('—');
      }
    });
  });
});

/**
 * The committed, generated API artifacts must carry the corrected description.
 *
 * `capabilities.list` projects onto `GET /api/capabilities/catalog`, so its
 * description is copied verbatim into `docs/api/openapi.json` and rendered into
 * `docs/api/api/capabilities/catalog/get.mdx`. Those files are committed, so a
 * corrected source with an unregenerated artifact still publishes the false
 * sentence. `docs-openapi-check` catches that in CI; this catches it in the
 * targeted local loop, and states the specific claim that must never come back
 * rather than only "something differs".
 *
 * The verbatim assertion is the load-bearing one: a check for the absence of a
 * phrase is satisfied by an artifact that dropped the whole description, so the
 * pair asserts the artifact tracks the source AND that the source is right.
 */
describe('committed API artifacts (DOR-509)', () => {
  const repoRoot = new URL('../../../../../../../', import.meta.url);
  const read = async (rel: string) => readFile(fileURLToPath(new URL(rel, repoRoot)), 'utf-8');
  const liveDescription = capabilitiesDomain.capabilities.find(
    (c) => c.id === 'capabilities.list'
  )!.description;

  it('openapi.json carries the live description verbatim, false claim gone', async () => {
    const spec = await read('docs/api/openapi.json');
    expect(spec.length).toBeGreaterThan(0);
    expect(spec).not.toContain('carry no permission tier');
    // JSON-encode so the comparison survives any quoting in the description.
    expect(spec).toContain(JSON.stringify(liveDescription).slice(1, -1));
  });

  it('the rendered catalog MDX no longer says the tools are untiered', async () => {
    // The generator hard-wraps prose, so compare on collapsed whitespace.
    const mdx = (await read('docs/api/api/capabilities/catalog/get.mdx')).replace(/\s+/g, ' ');
    expect(mdx.length).toBeGreaterThan(0);
    expect(mdx).not.toContain('carry no permission tier');
    expect(mdx).not.toContain('NOT the full list');
  });
});

describe('isError round-trip through the registry', () => {
  it('re-wraps a handler isError result into an isError CallToolResult with identical text', async () => {
    const errorPayload = { error: 'boom', code: 'FAILED', detail: { why: 'test' } };
    // A synthetic capability whose handler produced an MCP isError envelope; its
    // invoke unwraps that envelope, which re-raises it as a CapabilityToolError.
    const domain: CapabilityDomain = {
      name: 'synthetic',
      capabilities: [
        defineCapability({
          id: 'synthetic.fails',
          title: 'Always fails',
          description: 'Test capability that surfaces an isError result.',
          tier: 'observe',
          area: null,
          input: z.object({}),
          output: z.unknown(),
          surfaces: { mcp: { toolName: 'synthetic_fails', servers: ['external'] } },
          invoke: async () =>
            unwrapMcpEnvelope({
              content: [{ type: 'text', text: JSON.stringify(errorPayload) }],
              isError: true,
            }),
        }),
      ],
    };
    const registry = composeRegistry([domain], { logger: noopLogger });

    // The invoke path throws a CapabilityToolError...
    await expect(registry.invoke('synthetic.fails', {})).rejects.toBeInstanceOf(
      CapabilityToolError
    );

    // ...and the MCP adapter re-wraps it into an isError envelope whose text is
    // byte-identical to what the original handler produced.
    const result = await invokeCapabilityAsMcpResult(registry, 'synthetic.fails', {});
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(errorPayload, null, 2) }]);
  });
});

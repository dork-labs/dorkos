/**
 * The pin census: one row per registered capability, its tier, its permission area, its audience
 * and the MCP servers that list it (`capability-pin-census.json`). With every DorkOS tool a
 * capability (C9b), the hand tools' tier table is gone, and this file is what makes a change to
 * any of those four facts edit one listed file again, on purpose and in review (Security).
 *
 * The rows are read from the registry over every domain (`composeCapabilityRegistryForDocs`),
 * which `self-description/__tests__/dorkos-registry.test.ts` pins against the boot composer with
 * every domain on. Any difference fails: a row added, removed or changed. The fixture is edited
 * by hand, never regenerated, so the diff in review is the change.
 *
 * @module services/core/capabilities/__tests__/capability-pin-census
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';

/** The rows as the fixture holds them: `<id> tier=… area=… audience=… mcp=…`, sorted by id. */
const PINNED: readonly string[] = JSON.parse(
  readFileSync(new URL('./capability-pin-census.json', import.meta.url), 'utf8')
) as string[];

/** One capability's row, in the fixture's own spelling; `-` for none. */
function rowOf(
  capability: ReturnType<typeof composeCapabilityRegistryForDocs>['capabilities'][number]
) {
  const audience = (capability.surfaces as { http?: { audience?: string } }).http?.audience ?? '-';
  const servers = capability.surfaces.mcp?.servers.join(',') || '-';
  return `${capability.id} tier=${capability.tier} area=${capability.area ?? '-'} audience=${audience} mcp=${servers}`;
}

/** The id a row is for. */
const idOf = (row: string) => row.slice(0, row.indexOf(' '));

describe('the capability pin census (Security)', () => {
  const live = composeCapabilityRegistryForDocs().capabilities.map(rowOf).sort();

  it('is sorted by id, one row per capability', () => {
    expect([...PINNED].sort()).toEqual(PINNED);
    expect(new Set(PINNED.map(idOf)).size).toBe(PINNED.length);
  });

  it('matches the registry exactly: no row added, removed or changed', () => {
    const pinned = new Map(PINNED.map((row) => [idOf(row), row]));
    const now = new Map(live.map((row) => [idOf(row), row]));
    const changes = [
      ...[...now.keys()].filter((id) => !pinned.has(id)).map((id) => `added: ${now.get(id)}`),
      ...[...pinned.keys()].filter((id) => !now.has(id)).map((id) => `removed: ${pinned.get(id)}`),
      ...[...now.keys()]
        .filter((id) => pinned.has(id) && pinned.get(id) !== now.get(id))
        .map((id) => {
          const was = pinned.get(id)!.split(' ').slice(1);
          const is = now.get(id)!.split(' ').slice(1);
          const fields = is
            .map((field, i) => [was[i] ?? '?', field] as const)
            .filter(([before, after]) => before !== after)
            .map(([before, after]) => `${before} -> ${after}`);
          return `changed ${id}: ${fields.join(', ')}`;
        }),
    ];
    expect(
      changes,
      "A capability's tier, area, audience or MCP servers changed. If that is meant, edit " +
        'capability-pin-census.json by hand to say so; never regenerate it.'
    ).toEqual([]);
  });
});

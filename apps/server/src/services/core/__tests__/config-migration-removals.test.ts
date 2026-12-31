/**
 * `config-migrations/removals.json` is what QA's release-qa config row trusts:
 * a key an upgrade removes passes only when the migration in range is listed
 * there (scripts/release-qa/rows/rowlib.py). So every entry must name the body
 * that really sits at its version, and running that body must really delete
 * each key it lists. A wrong entry would wave through a removal nobody planned.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CONFIG_MIGRATIONS } from '../config-migrations/index.js';

type Removal = { migration: string; removes: string[]; from?: Record<string, unknown> };
const removals = JSON.parse(
  readFileSync(new URL('../config-migrations/removals.json', import.meta.url), 'utf8')
) as Record<string, Removal | string>;
const entries = Object.entries(removals).filter((e): e is [string, Removal] =>
  /^\d+\.\d+\.\d+$/.test(e[0])
);
const chain = CONFIG_MIGRATIONS as Record<string, (store: unknown) => void>;

/** A dotted-path store over a plain object, the subset of `conf` migrations use. */
function storeOver(data: Record<string, unknown>) {
  const walk = (key: string) => {
    const parts = key.split('.');
    let cur: Record<string, unknown> | undefined = data;
    for (const p of parts.slice(0, -1)) {
      const next: unknown = cur?.[p];
      cur = next && typeof next === 'object' ? (next as Record<string, unknown>) : undefined;
    }
    return { parent: cur, leaf: parts[parts.length - 1] };
  };
  return {
    has: (key: string) => {
      const { parent, leaf } = walk(key);
      return !!parent && leaf in parent;
    },
    get: (key: string) => {
      const { parent, leaf } = walk(key);
      return parent?.[leaf];
    },
    set: (key: string, value: unknown) => {
      const parts = key.split('.');
      let cur = data;
      for (const p of parts.slice(0, -1)) {
        if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
        cur = cur[p] as Record<string, unknown>;
      }
      cur[parts[parts.length - 1]] = value;
    },
    delete: (key: string) => {
      const { parent, leaf } = walk(key);
      if (parent) delete parent[leaf];
    },
  };
}

describe('config-migrations/removals.json', () => {
  it('declares at least one removal', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries)(
    '%s names the body at that version, and it deletes what it lists',
    (version, entry) => {
      const body = chain[version];
      expect(body, `no config migration at ${version}`).toBeTypeOf('function');
      expect(body.name).toBe(entry.migration);
      for (const key of entry.removes) {
        const store = storeOver(structuredClone(entry.from ?? {}));
        if (!entry.from) store.set(key, 'qa-made-up-value');
        expect(store.has(key), `nothing at ${key} to remove`).toBe(true);
        body(store);
        expect(store.has(key), `${entry.migration} left ${key}`).toBe(false);
      }
    }
  );
});

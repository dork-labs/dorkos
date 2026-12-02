/**
 * The census of stores outside the database that may name an agent by id
 * (DOR-5604): every JSON file the server's source names, and every config key
 * whose comment says it holds agent ids, is classified, so a new one fails here
 * until someone decides what the fold does with it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../../../../scripts/lib/code-only.mjs';
import { AGENT_ID_CONFIG_KEYS, AGENT_ID_CONFIG_LEAVES, AGENT_ID_STORES } from '../stores.js';

const SERVER_SRC = path.resolve(import.meta.dirname, '../../../../..');
const SHARED_SRC = path.resolve(SERVER_SRC, '../../../packages/shared/src');

/** Every non-test source file under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'test-utils' ? [] : sources(full);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
  });
}

/**
 * The JSON file names a source text names, in any quote: single, double or a
 * template, a name built from a variable (`${id}.json`) or a placeholder
 * (`<id>.json`) included.
 */
function namesIn(text: string): string[] {
  // Code only: a name in a comment is no store.
  const { code } = lexWithoutComments(text);
  return [...code.matchAll(/(['"`])([A-Za-z0-9_.<>${}-]+\.jsonl?)\1/g)].map((match) => match[2]!);
}

describe('the census of agent id stores', () => {
  it('finds a file name in any quote style', () => {
    const text = `a('one.json'); b("two.json"); c(\`\${id}.jsonl\`); /** \`skip.json\` */ d(\`<id>.json\`);`;
    expect(namesIn(text)).toEqual(['one.json', 'two.json', '${id}.jsonl', '<id>.json']);
  });

  it('classifies every JSON file name the server names, and only names it does', () => {
    const named = new Set<string>();
    // The census itself names every store, so it is not read as a source.
    const census = path.resolve(import.meta.dirname, '../stores.ts');
    for (const file of sources(SERVER_SRC).filter((file) => file !== census)) {
      for (const name of namesIn(readFileSync(file, 'utf-8'))) named.add(name);
    }
    // A key with a slash is a store found some other way (a folder, a secret store).
    const classified = Object.keys(AGENT_ID_STORES).filter((key) => !key.includes('/'));
    expect([...named].filter((name) => !classified.includes(name)).sort()).toEqual([]);
    expect(classified.filter((name) => !named.has(name)).sort()).toEqual([]);
    // It lexes every server source file, about 10 s on a loaded CI runner.
  }, 60_000);

  it('gives every moved store a move, and every other store a reason', () => {
    for (const [name, store] of Object.entries(AGENT_ID_STORES)) {
      expect(store.why, name).not.toBe('');
      if (store.outcome !== 'moved') expect(store.move, name).toBeUndefined();
    }
  });

  it('classifies every config key whose comment says it holds agent ids', () => {
    const files = [
      path.join(SHARED_SRC, 'config-schema.ts'),
      path.join(SHARED_SRC, 'config-permissions.ts'),
      ...readdirSync(path.join(SHARED_SRC, 'config-schema')).map((name) =>
        path.join(SHARED_SRC, 'config-schema', name)
      ),
    ];
    const found = new Set<string>();
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      for (const match of text.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*\n\s*(\w+): z/g)) {
        if (/agent id|agentId|ids of agents|Mesh agent ids/i.test(match[1]!)) found.add(match[2]!);
      }
    }
    const classified = Object.keys(AGENT_ID_CONFIG_KEYS).map((key) => key.split('.').at(-1)!);
    expect([...found].filter((key) => !classified.includes(key)).sort()).toEqual([]);
    // And the config move covers exactly the keys the census lists.
    expect(Object.keys(AGENT_ID_CONFIG_LEAVES).sort()).toEqual(
      Object.keys(AGENT_ID_CONFIG_KEYS).sort()
    );
  });
});

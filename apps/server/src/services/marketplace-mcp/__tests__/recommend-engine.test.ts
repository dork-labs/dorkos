import { describe, it, expect } from 'vitest';
import type { MarketplaceJsonEntry } from '@dorkos/marketplace';
import { recommend, stem, tokenize } from '../recommend-engine.js';

/**
 * Build a minimal `MarketplaceJsonEntry` with sensible defaults. Only the
 * fields the recommend engine reads (`name`, `description`, `tags`,
 * `featured`) need to be specified by callers.
 */
function entry(overrides: Partial<MarketplaceJsonEntry> & { name: string }): MarketplaceJsonEntry {
  return {
    source: `https://example.com/${overrides.name}`,
    ...overrides,
  } as MarketplaceJsonEntry;
}

/** Wrap an entry in the `{ entry, marketplace }` shape `recommend()` consumes. */
function withMarketplace(
  entries: MarketplaceJsonEntry[],
  marketplace = 'community'
): { entry: MarketplaceJsonEntry; marketplace: string }[] {
  return entries.map((e) => ({ entry: e, marketplace }));
}

describe('tokenize', () => {
  it.each([
    ['lowercases and splits on whitespace', 'Track Errors Now', ['track', 'errors', 'now']],
    ['strips punctuation', 'errors, exceptions! and bugs?', ['errors', 'exceptions', 'bugs']],
    ['filters stopwords', 'a the in on of for and to my', []],
    ['drops tokens shorter than three characters', 'go to my app js ts', ['app']],
    ['keeps numeric and hyphenated tokens', 'next-js v16 sentry', ['next-js', 'v16', 'sentry']],
    ['returns nothing for whitespace-only input', '   \n\t  ', []],
  ])('%s', (_case, text, tokens) => {
    expect(tokenize(text)).toEqual(tokens);
  });
});

describe('stem', () => {
  it.each([
    ['review', ['review', 'reviews', 'reviewer', 'reviewers', 'reviewing', 'reviewed']],
    ['deploy', ['deploy', 'deploys', 'deployed', 'deployment', 'deployments']],
    ['run', ['running']],
    ['ship', ['shipped', 'shipping']],
    ['install', ['install', 'installed', 'installer']],
    ['add', ['add', 'added']],
    ['dependency', ['dependency', 'dependencies']],
    ['process', ['process']],
    ['status', ['status']],
    ['comment', ['comment', 'comments']],
    ['keep', ['keeper', 'keeping']],
  ])('stems every form of "%s" alike', (base, forms) => {
    expect(new Set(forms.map(stem))).toEqual(new Set([base]));
  });
});

describe('recommend', () => {
  it('returns an empty array when context tokenizes to nothing', () => {
    const entries = withMarketplace([entry({ name: 'sentry-monitor' })]);
    expect(recommend(entries, 'a the in on', 5)).toEqual([]);
  });

  it('returns an empty array when no entries score above zero', () => {
    const entries = withMarketplace([
      entry({ name: 'unrelated', description: 'nothing relevant here' }),
    ]);
    expect(recommend(entries, 'sentry monitoring', 5)).toEqual([]);
  });

  it('scores a single name match at +10', () => {
    const entries = withMarketplace([entry({ name: 'sentry' })]);
    const result = recommend(entries, 'sentry', 5);
    expect(result).toHaveLength(1);
    expect(result[0]!.score).toBe(10);
    expect(result[0]!.entry.name).toBe('sentry');
    expect(result[0]!.marketplace).toBe('community');
  });

  it('scores description matches at +3', () => {
    const entries = withMarketplace([
      entry({ name: 'unrelated', description: 'tracks errors and exceptions' }),
    ]);
    const result = recommend(entries, 'errors', 5);
    expect(result).toHaveLength(1);
    expect(result[0]!.score).toBe(3);
  });

  it('scores exact tag matches at +5', () => {
    const entries = withMarketplace([entry({ name: 'unrelated', tags: ['monitoring', 'errors'] })]);
    const result = recommend(entries, 'monitoring', 5);
    expect(result).toHaveLength(1);
    expect(result[0]!.score).toBe(5);
  });

  it('matches a tag by word stem, not by substring', () => {
    const entries = withMarketplace([entry({ name: 'unrelated', tags: ['monitoring'] })]);
    expect(recommend(entries, 'monitor', 5).map((r) => r.score)).toEqual([5]);
    expect(recommend(entries, 'itor', 5)).toEqual([]);
  });

  it('combines name, description, and tag matches additively', () => {
    const entries = withMarketplace([
      entry({
        name: 'sentry-monitor',
        description: 'Track errors and exceptions',
        tags: ['errors', 'monitoring'],
      }),
    ]);
    // tokens: ['sentry', 'errors']
    // name 'sentry-monitor' contains 'sentry' (+10)
    // desc 'track errors and exceptions' contains 'errors' (+3)
    // tag 'errors' exactly matches token 'errors' (+5)
    // total = 18
    const result = recommend(entries, 'sentry errors', 5);
    expect(result).toHaveLength(1);
    expect(result[0]!.score).toBe(18);
  });

  it('applies +2 featured boost', () => {
    const entries = withMarketplace([
      entry({ name: 'sentry-a', featured: true }),
      entry({ name: 'sentry-b', featured: false }),
    ]);
    const result = recommend(entries, 'sentry', 5);
    expect(result).toHaveLength(2);
    expect(result[0]!.entry.name).toBe('sentry-a');
    expect(result[0]!.score).toBe(12);
    expect(result[1]!.entry.name).toBe('sentry-b');
    expect(result[1]!.score).toBe(10);
  });

  it('sorts by score descending', () => {
    const entries = withMarketplace([
      entry({ name: 'low-relevance', description: 'mentions sentry once' }),
      entry({ name: 'sentry-monitor', tags: ['sentry'] }),
      entry({ name: 'unrelated' }),
    ]);
    const result = recommend(entries, 'sentry', 5);
    expect(result.map((r) => r.entry.name)).toEqual(['sentry-monitor', 'low-relevance']);
    expect(result[0]!.score).toBeGreaterThan(result[1]!.score);
  });

  it('truncates the result to the limit', () => {
    const entries = withMarketplace(
      Array.from({ length: 10 }, (_, i) => entry({ name: `sentry-${i}` }))
    );
    const result = recommend(entries, 'sentry', 3);
    expect(result).toHaveLength(3);
  });

  it('preserves the source marketplace name on each result', () => {
    const a = withMarketplace([entry({ name: 'sentry-a' })], 'community');
    const b = withMarketplace([entry({ name: 'sentry-b' })], 'personal');
    const result = recommend([...a, ...b], 'sentry', 5);
    const byName = Object.fromEntries(result.map((r) => [r.entry.name, r.marketplace]));
    expect(byName['sentry-a']).toBe('community');
    expect(byName['sentry-b']).toBe('personal');
  });

  it('produces a non-empty reason string when scoring above zero', () => {
    const entries = withMarketplace([
      entry({ name: 'sentry', description: 'errors', tags: ['monitoring'] }),
    ]);
    const result = recommend(entries, 'sentry errors monitoring', 5);
    expect(result).toHaveLength(1);
    expect(result[0]!.reason.length).toBeGreaterThan(0);
  });
});

/**
 * A small synthetic catalog in the shape of a real one, for the sparse-query
 * cases DOR-2855 is about: a task of a word or two, phrased in the person's
 * words rather than the package's.
 */
const CATALOG = withMarketplace([
  entry({
    name: 'pr-reviewer',
    description: 'Checks pull requests before they merge',
    tags: ['review', 'quality'],
    category: 'code-quality',
  }),
  entry({
    name: 'tracker-sync',
    description: 'Syncs issues and projects with Linear',
    tags: ['linear', 'issues'],
    category: 'project-management',
  }),
  entry({
    name: 'docs-keeper',
    description: 'Keeps your documentation in step with the code',
    tags: ['docs'],
    category: 'documentation',
  }),
  entry({
    name: 'vuln-auditor',
    description: 'Audits dependencies and code for known vulnerabilities',
    tags: ['security', 'audit'],
    featured: true,
  }),
  entry({
    name: 'ship-helper',
    description: 'Runs the deploy checklist and watches the rollout',
    keywords: ['deployment', 'release'],
    category: 'operations',
  }),
  entry({
    name: 'error-watch',
    description: 'Groups crashes and alerts on new ones',
    tags: ['error', 'alerting'],
    category: 'observability',
  }),
]);

/** The names `recommend` returns for a context, best first. */
function namesFor(context: string, limit = 5): string[] {
  return recommend(CATALOG, context, limit).map((r) => r.entry.name);
}

describe('recommend with sparse task text (DOR-2855)', () => {
  it.each([
    ['review my code', ['pr-reviewer']],
    ['reviewing', ['pr-reviewer']],
    ['linear', ['tracker-sync']],
    ['deploys', ['ship-helper']],
    ['errors', ['error-watch']],
    ['vulnerability audit', ['vuln-auditor']],
    ['observability', ['error-watch']],
  ])('"%s" surfaces only the relevant package', (context, expected) => {
    expect(namesFor(context)).toEqual(expected);
  });

  it('never returns a featured package that matched nothing', () => {
    expect(namesFor('linear')).not.toContain('vuln-auditor');
    expect(namesFor('book a meeting')).toEqual([]);
  });

  it('keeps every entry that matches the whole task, however weakly', () => {
    // Each mentions "code" once (pr-reviewer in its category); "code" is the
    // whole task, so none is cut by the floor. vuln-auditor's featured boost
    // only orders it first.
    expect(namesFor('code')).toEqual(['vuln-auditor', 'pr-reviewer', 'docs-keeper']);
  });

  it('drops a weak partial match that falls under a quarter of the best score', () => {
    // pr-reviewer matches "review" in its name and tags; docs-keeper and
    // vuln-auditor only mention "code" once in passing. The featured boost does
    // not lift vuln-auditor over the floor.
    const result = recommend(CATALOG, 'review my code', 5);
    expect(result.map((r) => r.entry.name)).toEqual(['pr-reviewer']);
    expect(result[0]!.reason).toContain('name matches "review"');
  });

  it('matches a stem across a final e (coding / code)', () => {
    expect(namesFor('coding')).toEqual(['vuln-auditor', 'pr-reviewer', 'docs-keeper']);
  });

  it.each([
    ['postgres', 'postgresql-mcp'],
    ['slack', 'slackbot'],
    ['next', 'nextjs-helper'],
  ])('"%s" matches the start of the name %s', (context, name) => {
    const entries = withMarketplace([entry({ name })]);
    expect(recommend(entries, context, 5).map((r) => r.entry.name)).toEqual([name]);
  });

  it('does not prefix-match a name on a token shorter than four letters', () => {
    expect(recommend(withMarketplace([entry({ name: 'nextjs-helper' })]), 'nex', 5)).toEqual([]);
  });

  it.each([
    ['filtering', 'filter'],
    ['triggered', 'trigger'],
    ['filter', 'filtering'],
    ['orders', 'ordering'],
  ])('"%s" meets the tag "%s" across a base ending in -er', (context, tag) => {
    const entries = withMarketplace([entry({ name: 'unrelated', tags: [tag] })]);
    expect(recommend(entries, context, 5).map((r) => r.score)).toEqual([5]);
  });

  it('counts repeated forms of one word once', () => {
    const entries = withMarketplace([entry({ name: 'unrelated', tags: ['review'] })]);
    expect(recommend(entries, 'review reviews reviewing', 5).map((r) => r.score)).toEqual([5]);
  });

  it('does not count stopwords in an entry description as matches', () => {
    const entries = withMarketplace([entry({ name: 'unrelated', description: 'does not sync' })]);
    expect(recommend(entries, 'notes', 5)).toEqual([]);
  });
});

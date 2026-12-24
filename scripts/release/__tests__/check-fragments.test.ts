import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fragmentProblems, main } from '../check-fragments.ts';

// The shape that stopped the 2026-12-24 daily release: an auto-revert left a
// YAML comment inside the covers: list.
const DEC_24 = `---
covers:
  - 'feat(api): a chat moves onto the capability mount (DOR-4978)'
  # Reverted in this PR (06f971b64f); it changes nothing for anyone.
  - "fix(api): the hold joins confirm-first.ts (DOR-4978)"
---

### Changed

- Reading one chat now goes through the same door as other actions.
`;

const GOOD = `---
covers:
  - 'feat(api): a chat moves onto the capability mount (DOR-4978)'
---

### Changed

- Reading one chat now goes through the same door as other actions.
`;

describe('fragmentProblems', () => {
  it('refuses a comment inside covers:, as the release commit does', () => {
    expect(fragmentProblems([{ name: '261223-132230-x.md', text: DEC_24 }])).toEqual([
      expect.stringMatching(
        /^changelog\/unreleased\/261223-132230-x\.md: has frontmatter other than a covers: list/
      ),
    ]);
  });

  it('names every bad file, not only the first, and passes good ones', () => {
    const problems = fragmentProblems([
      { name: 'a.md', text: DEC_24 },
      { name: 'b.md', text: GOOD },
      { name: 'c.md', text: '### Improved\n\n- x\n' },
      { name: '.gitkeep', text: '' },
      { name: 'notes.txt', text: 'x' },
    ]);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/a\.md/);
    expect(problems[1]).toMatch(/### Improved/);
    expect(problems[2]).toMatch(/notes\.txt is not a fragment/);
  });
});

describe('main', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    vi.restoreAllMocks();
  });

  it('exits 1 on the Dec 24 fragment, 0 on a good one and on none', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dir = mkdtempSync(path.join(tmpdir(), 'check-fragments-'));
    const bad = path.join(dir, 'bad.md');
    const good = path.join(dir, 'good.md');
    writeFileSync(bad, DEC_24);
    writeFileSync(good, GOOD);
    expect(main([bad, good])).toBe(1);
    expect(main([good])).toBe(0);
    expect(main([])).toBe(0);
    expect(main([path.join(dir, 'missing.md')])).toBe(2);
  });
});

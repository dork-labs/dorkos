import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { funnelStatePath, updateFunnelState } from '../funnel-state.js';

describe('the funnel record across versions (DOR-5723)', () => {
  let dorkHome: string;

  beforeEach(() => {
    dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dor-5723-funnel-'));
  });

  afterEach(() => {
    fs.rmSync(dorkHome, { recursive: true, force: true });
  });

  it('keeps a field this version does not know when it rewrites the record', () => {
    // Fails if the read strips unknown keys: a downgrade would then reset a
    // newer build's allowance counters for the rest of the day.
    const file = funnelStatePath(dorkHome);
    fs.writeFileSync(
      file,
      JSON.stringify({ lastVersion: '9.9.9', futureCapDay: '2026-12-18', futureCapCount: 7 })
    );

    updateFunnelState(file, () => ({ lastActiveDay: '2026-12-18' }));

    const written = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(written).toMatchObject({
      lastVersion: '9.9.9',
      lastActiveDay: '2026-12-18',
      futureCapDay: '2026-12-18',
      futureCapCount: 7,
    });
  });
});

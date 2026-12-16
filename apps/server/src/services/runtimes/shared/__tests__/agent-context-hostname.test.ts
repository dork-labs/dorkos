/**
 * The computer's name never reaches an agent (DOR-5654).
 *
 * A hostname often carries a person's name ("sams-macbook-pro"), and the text
 * built here goes to the model every turn, which on DorkOS credits passes
 * through Cloud. `Platform:` already says which kind of computer it is.
 */
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAgentContextAppend } from '../agent-context.js';
import { diskContextSource } from '../source/agent-context-source.js';
import { formatEnv } from '../prose/context-entry.js';

const MACHINE = 'sams-macbook-pro.local';
// Read before any spy, so a re-add through another import or label is caught too.
const REAL_HOST = os.hostname();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the computer name in agent context', () => {
  it('is never in the text a turn sends', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue(MACHINE);
    // The real host facts; only the config read is held still.
    const source = { ...diskContextSource, profile: () => null };

    const append = await buildAgentContextAppend(undefined, '/work', source);

    for (const text of [append.text, append.stable]) {
      expect(text).toContain('Platform:');
      expect(text).not.toContain('sams-macbook-pro');
      expect(text).not.toContain(REAL_HOST);
      expect(text).not.toMatch(/hostname/i);
    }
    expect(JSON.stringify(diskContextSource.envFacts('/work'))).not.toContain('sams-macbook-pro');
  });

  it('is never in the structured env entry', () => {
    const lines = formatEnv({
      workingDirectory: '/work',
      product: 'DorkOS',
      version: '1.0.0',
      port: 4242,
      platform: 'darwin',
      osVersion: '25.0.0',
      nodeVersion: 'v24.0.0',
    });

    expect(lines).not.toMatch(/hostname/i);
  });
});

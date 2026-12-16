/**
 * The pure parts of the repo's turn in the app's line (DOR-4209,
 * `scripts/load-gate/turn.ts`): what a ticket is labelled, which settings win,
 * what a memory override reads as, and what runs. Ancestry and idleness are
 * `load-gate-process-tree.test.ts`. The line itself, over the server's real
 * queue, is `scripts/test-load-gate-turn.sh`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  configPath,
  diskFloorGb,
  fixedMemory,
  invocation,
  programWord,
  turnSettings,
  type ParsedLoadGate,
} from '../load-gate/turn.ts';

const SHIPPED: ParsedLoadGate = {
  enabled: true,
  slots: 1,
  maxLoad: 16,
  maxWaitMinutes: 60,
  hardCapMinutes: 240,
};

describe('programWord', () => {
  it('labels a dotenv-wrapped run by the program after its --', () => {
    expect(programWord(['dotenv', '--', 'turbo', 'build'])).toBe('turbo');
    expect(programWord(['dotenv', '-e', '.env.local', '--', 'pnpm', 'test'])).toBe('pnpm');
  });

  it('skips env and leading assignments, never labelling by what they say', () => {
    expect(programWord(['env', 'SECRET=/private/branch', 'sleep', '1'])).toBe('sleep');
    expect(programWord(['NODE_OPTIONS=--max-old-space-size=8192', 'turbo', 'run'])).toBe('turbo');
  });

  it('keeps a plain program, and a lone word even if it looks like an assignment', () => {
    expect(programWord(['tsc', '--noEmit'])).toBe('tsc');
    expect(programWord(['A=1'])).toBe('A=1');
    expect(programWord(['dotenv', 'turbo'])).toBe('dotenv');
  });
});

describe('turnSettings', () => {
  it('takes the app settings as they are', () => {
    expect(turnSettings(SHIPPED, {})).toEqual({
      enabled: true,
      slots: 1,
      maxLoad: 16,
      hardCapMs: 240 * 60_000,
    });
  });

  it('reads a hard cap below the notice as the notice, like the server', () => {
    expect(turnSettings({ ...SHIPPED, hardCapMinutes: 5 }, {}).hardCapMs).toBe(60 * 60_000);
  });

  it('lets this run override slots, a decimal max load and the cap as given', () => {
    const settings = turnSettings(SHIPPED, {
      DORKOS_LOAD_GATE_SLOTS: '3',
      DORKOS_LOAD_GATE_MAX_LOAD: '12.5',
      DORKOS_LOAD_GATE_HARD_CAP_MINUTES: '1',
    });
    expect(settings).toMatchObject({ slots: 3, maxLoad: 12.5, hardCapMs: 60_000 });
  });

  it('ignores overrides that are not positive numbers', () => {
    const settings = turnSettings(SHIPPED, {
      DORKOS_LOAD_GATE_SLOTS: '0',
      DORKOS_LOAD_GATE_MAX_LOAD: 'busy',
      DORKOS_LOAD_GATE_HARD_CAP_MINUTES: '-4',
    });
    expect(settings).toMatchObject({ slots: 1, maxLoad: 16, hardCapMs: 240 * 60_000 });
  });
});

describe('configPath', () => {
  it('reads DORK_HOME first, else the installed app’s folder', () => {
    expect(configPath({ DORK_HOME: '/data/dork' })).toBe('/data/dork/config.json');
    expect(configPath({})).toMatch(/[/\\]\.dork[/\\]config\.json$/);
  });
});

describe('fixedMemory', () => {
  it('reads "<free %> <pressure level> <disk GB>" for a test, and nothing else', () => {
    expect(fixedMemory('57 1 200')).toEqual({ freePercent: 57, pressureLevel: 1, diskFreeGb: 200 });
    expect(fixedMemory('0 4 0')).toEqual({ freePercent: 0, pressureLevel: 4, diskFreeGb: 0 });
    expect(fixedMemory('57 2048')).toBeUndefined();
    expect(fixedMemory(undefined)).toBeUndefined();
    expect(fixedMemory('lots')).toBeUndefined();
  });
});

describe('diskFloorGb', () => {
  it("reads the order line's disk floor for a second job from ci/config.yaml", () => {
    const config = fs.readFileSync(path.join(import.meta.dirname, '../../ci/config.yaml'), 'utf8');
    expect(diskFloorGb(config)).toBe(50);
    expect(diskFloorGb('local:\n  heavy_second_disk_min_gb: 75\n')).toBe(75);
  });

  it('is unknown when the line is missing', () => {
    expect(diskFloorGb('local:\n  heavy_run_slots: 3\n')).toBeUndefined();
  });
});

describe('invocation', () => {
  it('runs the wrapper again inside the turn, labelled by the job', () => {
    const call = invocation(
      [
        '--wrap',
        '/repo/scripts/heavy-run-lock.sh',
        '--tests',
        '--',
        'dotenv',
        '--',
        'turbo',
        'test',
      ],
      { DORKOS_LOAD_GATE_TURN_FILE: '/tmp/turn', KEEP: 'yes' }
    )!;
    expect(call.command).toEqual(['dotenv', '--', 'turbo', 'test']);
    expect(call.run).toEqual([
      'bash',
      '/repo/scripts/heavy-run-lock.sh',
      '--tests',
      'dotenv',
      '--',
      'turbo',
      'test',
    ]);
    expect(call.env.DORKOS_LOAD_GATE_IN_TURN).toBe('1');
    // The inner copy must take the repo's slot, so it is not told one is held.
    expect(call.env.DORKOS_HEAVY_SLOT_HELD).toBeUndefined();
    expect(call.env.DORKOS_LOAD_GATE_TURN_FILE).toBeUndefined();
    expect(call.env.KEEP).toBe('yes');
  });

  it('runs a bare command as holding the slot', () => {
    const call = invocation(['--', 'sleep', '1'], { DORKOS_LOAD_GATE_TURN_FILE: '/tmp/turn' })!;
    expect(call.run).toEqual(['sleep', '1']);
    expect(call.env.DORKOS_HEAVY_SLOT_HELD).toBe('1');
    expect(call.env.DORKOS_LOAD_GATE_TURN_FILE).toBeUndefined();
  });

  it('refuses no command', () => {
    expect(invocation(['--'], {})).toBeNull();
  });
});

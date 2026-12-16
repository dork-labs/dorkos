/**
 * `dorkos telemetry enable|disable` leaves a note only when sharing is turned
 * on, and clears it when sharing is turned off, so the server reports a
 * command-line choice once and never a turn-off (DOR-5002, Security M1).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TELEMETRY_CLI_CHOICE_FILENAME } from '@dorkos/shared/telemetry-product-events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConfigStore } from '../../../config-commands.js';
import {
  runTelemetryDisable,
  runTelemetryEnable,
  writeChoiceNote,
  type TelemetryDeps,
} from '../telemetry.js';

function makeDeps(initial: Record<string, unknown> = {}) {
  const telemetry: Record<string, unknown> = { ...initial };
  const store = {
    path: '/unused/config.json',
    getAll: () => ({ telemetry }) as never,
    getDot: (key: string) => telemetry[key.slice('telemetry.'.length)],
    setDot: (key: string, value: unknown) => {
      telemetry[key.slice('telemetry.'.length)] = value;
      return {};
    },
    reset: () => {},
    validate: () => ({ valid: true }),
  } as unknown as ConfigStore;
  const noteChoice = vi.fn<(turnedOn: boolean) => void>();
  const deps: TelemetryDeps = {
    store,
    env: {},
    io: { log: () => {}, error: () => {} },
    noteChoice,
  };
  return { deps, noteChoice };
}

describe('the command-line choice note', () => {
  it('is left when enable turns sharing on', () => {
    const { deps, noteChoice } = makeDeps();
    runTelemetryEnable(deps);
    expect(noteChoice.mock.calls).toEqual([[true]]);
  });

  it('is cleared, and nothing else, when disable turns sharing off', () => {
    const { deps, noteChoice } = makeDeps({ userHasDecided: true, usage: true });
    runTelemetryDisable(deps);
    expect(noteChoice.mock.calls).toEqual([[false]]);
  });

  it('is not touched when the usage channel does not change', () => {
    const { deps, noteChoice } = makeDeps({ userHasDecided: true, usage: true });
    runTelemetryEnable(deps, 'heartbeat');
    expect(noteChoice).not.toHaveBeenCalled();
  });
});

describe('writeChoiceNote', () => {
  let dorkHome: string;
  beforeEach(() => {
    dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-choice-note-'));
  });
  afterEach(() => {
    fs.rmSync(dorkHome, { recursive: true, force: true });
  });

  it('writes the note beside config.json and removes it again', () => {
    const file = path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME);
    writeChoiceNote(dorkHome, true);
    expect(fs.existsSync(file)).toBe(true);
    writeChoiceNote(dorkHome, false);
    expect(fs.existsSync(file)).toBe(false);
  });
});

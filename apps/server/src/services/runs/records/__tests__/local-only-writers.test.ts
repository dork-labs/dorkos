/**
 * A seat failure and a config write are this Mac's own (Security S-E and S5 on
 * the C13 design): a seat failure names a folder on the computer that saw it,
 * which the home never looks up on its own disk, and a config write's values
 * never reach this install's settings row from another computer.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { writeConfigWrite } from '../audit.js';
import { writeSeatFailed } from '../chat.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AT = 1_764_547_200_000;
const agent = () => ({ kind: 'agent', agentId: AGENT }) as const;
const runtime = { kind: 'runtime', runtime: 'codex' } as const;

describe('a computer’s own folder and settings stay its own (S-E, S5)', () => {
  const seat: ComputerRecord & { kind: 'seat_failed' } = {
    kind: 'seat_failed',
    actor: agent(),
    at: AT,
    chatId: 'chat-seat-1',
    dispatchId: 'dsp_demo_1',
    entryId: 'entry-demo-1',
    root: '/accounts/demo',
    inference: 'own-account',
    billing: 'subscription',
  };
  const settings: ComputerRecord & { kind: 'config_write' } = {
    kind: 'config_write',
    actor: runtime,
    at: AT,
    subsystem: 'the DorkOS API key setup',
    section: 'providers',
    before: {},
    after: { 'doe-demo': 'file:demo' },
  };

  it('keeps this Mac’s own failed seat and config write', () => {
    const seatFailed = vi.fn();
    const configWrite = vi.fn();
    const ports = {
      agentOf: () => ({ name: 'Demo', path: '/agents/demo' }),
      seatFailed,
      configWrite,
    };
    expect(writeSeatFailed(seat, ports, { local: true })).toBe(true);
    expect(writeConfigWrite(settings, ports, { local: true })).toBe(true);
    expect(seatFailed).toHaveBeenCalledTimes(1);
    expect(configWrite).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing from another computer: its folder is never looked up here, and its values never reach this install’s settings row', () => {
    const seatFailed = vi.fn();
    const configWrite = vi.fn();
    const ports = {
      agentOf: () => ({ name: 'Demo', path: '/agents/demo' }),
      seatFailed,
      configWrite,
    };
    expect(writeSeatFailed(seat, ports, { local: false })).toBe(false);
    expect(writeConfigWrite(settings, ports, {})).toBe(false);
    expect(seatFailed).not.toHaveBeenCalled();
    expect(configWrite).not.toHaveBeenCalled();
  });
});

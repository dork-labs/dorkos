import { describe, expect, it, vi } from 'vitest';
import type { TurnRun } from '../../run-store.js';
import { senderAtLaunch } from '../sender-check.js';

const run = { id: 'run-1' } as TurnRun;
const fails = () => {
  throw new Error('database is busy');
};

describe('senderAtLaunch', () => {
  it('ends the run of a sender that may no longer send, and only that one', () => {
    const end = vi.fn();
    expect(senderAtLaunch({ check: () => false, end }, run)).toBeUndefined();
    expect(end).not.toHaveBeenCalled();
    expect(senderAtLaunch({ check: () => true, end }, run)).toBe('gone');
    expect(end).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the check cannot be read', { check: fails, end: () => {} }],
    ['the ending cannot be saved', { check: () => true, end: fails }],
  ])('keeps the message waiting when %s', (_name, ask) => {
    expect(senderAtLaunch(ask, run)).toEqual({ retryAt: expect.any(Number) });
  });
});

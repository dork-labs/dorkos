import { expect, it, vi } from 'vitest';
import { messageRateCheck } from '../message-rate.js';

it('reports exactly one diagnostic per over-limit window, including its last millisecond', () => {
  const warn = vi.fn();
  const accept = messageRateCheck(2, warn);
  const start = 1_234;
  expect(accept(start)).toBe(true);
  expect(accept(start + 1)).toBe(true);
  expect(warn).not.toHaveBeenCalled();

  expect(accept(start + 2)).toBe(false);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(accept(start + 999)).toBe(false);
  expect(warn).toHaveBeenCalledTimes(1);

  expect(accept(start + 1_000)).toBe(true);
  expect(accept(start + 1_001)).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(accept(start + 1_002)).toBe(false);
  expect(warn).toHaveBeenCalledTimes(2);
});

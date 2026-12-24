import { describe, expect, it } from 'vitest';
import { isInterpreter, isSpecificPermissionRule } from '../permission-rules.js';

describe('isInterpreter', () => {
  it('reads a version suffix as the same program', () => {
    expect(isInterpreter('python3.12')).toBe(true);
    expect(isInterpreter('/usr/bin/bash5')).toBe(true);
    expect(isInterpreter('python3x')).toBe(false);
  });

  it('reads a long run of digits before another letter in linear time', () => {
    const start = performance.now();
    expect(isInterpreter(`python${'1'.repeat(100_000)}x`)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('home check on a pattern rule', () => {
  const home = '/Users/sam';

  it('compares the folder before the last fixed segment', () => {
    expect(isSpecificPermissionRule('Read(/Users/sa*/**)', { home })).toBe(false);
    expect(isSpecificPermissionRule('Read(/Users/sam/no*/x.md)', { home })).toBe(false);
    expect(isSpecificPermissionRule('Read(/Users/sam/notes/a*.md)', { home })).toBe(true);
  });

  it('reads a long fixed segment in linear time', () => {
    const start = performance.now();
    expect(isSpecificPermissionRule(`Read(/${'a'.repeat(100_000)}/*)`, { home })).toBe(true);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

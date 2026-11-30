import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('createFeatureFlag', () => {
  let createFeatureFlag: typeof import('../feature-flag.js').createFeatureFlag;

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('../feature-flag.js');
    createFeatureFlag = mod.createFeatureFlag;
  });

  it('stays disabled until startup reports success', () => {
    const flag = createFeatureFlag();
    expect(flag.isEnabled()).toBe(false);
  });

  it('setEnabled(true) then setEnabled(false) toggles correctly', () => {
    const flag = createFeatureFlag();
    flag.setEnabled(true);
    expect(flag.isEnabled()).toBe(true);
    flag.setEnabled(false);
    expect(flag.isEnabled()).toBe(false);
    flag.setEnabled(true);
    expect(flag.isEnabled()).toBe(true);
  });

  it('error state tracks independently from enabled state', () => {
    const flag = createFeatureFlag();

    // Initially no error
    expect(flag.getInitError()).toBeUndefined();

    // Set error does not turn a subsystem on.
    flag.setInitError('Database connection failed');
    expect(flag.isEnabled()).toBe(false);
    expect(flag.getInitError()).toBe('Database connection failed');

    // Changing running state does not discard the error.
    flag.setEnabled(true);
    expect(flag.isEnabled()).toBe(true);
    expect(flag.getInitError()).toBe('Database connection failed');

    flag.setEnabled(false);
    expect(flag.isEnabled()).toBe(false);
    expect(flag.getInitError()).toBe('Database connection failed');
  });

  it('multiple flags are independent', () => {
    const flagA = createFeatureFlag();
    const flagB = createFeatureFlag();

    // Neither claims to be running before its own startup succeeds.
    expect(flagA.isEnabled()).toBe(false);
    expect(flagB.isEnabled()).toBe(false);

    // Disable A, B stays at its independent fail-closed default.
    flagA.setEnabled(false);
    expect(flagA.isEnabled()).toBe(false);
    expect(flagB.isEnabled()).toBe(false);

    // Disable B, A stays disabled
    flagB.setEnabled(false);
    expect(flagA.isEnabled()).toBe(false);
    expect(flagB.isEnabled()).toBe(false);

    // Enable A, B stays disabled
    flagA.setEnabled(true);
    expect(flagA.isEnabled()).toBe(true);
    expect(flagB.isEnabled()).toBe(false);
  });

  it('multiple flags maintain separate error states', () => {
    const flagA = createFeatureFlag();
    const flagB = createFeatureFlag();

    flagA.setInitError('Error A');
    flagB.setInitError('Error B');

    expect(flagA.getInitError()).toBe('Error A');
    expect(flagB.getInitError()).toBe('Error B');
  });
});

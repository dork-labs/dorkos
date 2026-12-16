import { describe, expect, it } from 'vitest';
import { MARKETPLACE_UPDATE_ENTRIES } from '../update-notices.js';

const security = MARKETPLACE_UPDATE_ENTRIES['marketplace.security_update'];
const behind = MARKETPLACE_UPDATE_ENTRIES['marketplace.updates_available'];

describe('marketplace update notices (DOR-3069, DOR-3829)', () => {
  it("writes out hidden characters in a marketplace's version, and cuts a long one", () => {
    // Purpose: review Should 5. A version is the marketplace's own text.
    const payload = {
      installPath: '/p/flow',
      name: 'flow',
      from: '1.0.0',
      to: `2\u202Erun this${'x'.repeat(80)}`,
      fix: '1.5.0',
    };

    const body = security.body!(payload);

    expect(body).not.toContain('\u202E');
    expect(body).toContain('<U+202E>');
    expect(body).toContain('…');
  });

  it('tells a fix marked later on a version already offered as news', () => {
    // Purpose: review round 2. Keyed on the offered version alone, the later
    // mark was dropped as a duplicate of the first notice.
    const base = { installPath: '/p/flow', name: 'flow', from: '1.4.0', to: '1.5.0' };

    expect(security.dedupeKey!({ ...base, fix: '1.4.2' })).not.toBe(
      security.dedupeKey!({ ...base, fix: '1.5.0' })
    );
  });

  it("reads as the designer's copy for one, two and five packages", () => {
    const pkg = (name: string) => ({ name, from: '1.4', to: '1.5' });
    const one = { packages: [pkg('Flow')] };
    const two = { packages: [pkg('Flow'), pkg('Notes')] };
    const five = { packages: ['Flow', 'Notes', 'c', 'd', 'e'].map(pkg) };

    expect(behind.title(one)).toBe('Update for Flow: v1.4 → v1.5');
    expect(behind.body!(one)).toBeUndefined();
    expect(behind.title(two)).toBe('Updates for 2 packages');
    expect(behind.body!(two)).toBe('Flow v1.4 → v1.5, Notes v1.4 → v1.5');
    expect(behind.title(five)).toBe('Updates for 5 packages');
    expect(behind.body!(five)).toBe('Flow v1.4 → v1.5, Notes v1.4 → v1.5 and 3 more');
  });

  it('names a package as the app does, and writes versions as the Installed tab does', () => {
    const base = { installPath: '/p/r', fix: '1.5.0' };

    expect(
      security.title({ ...base, name: '@dorkos/code-reviewer', from: '1.4.2', to: '1.5.0' })
    ).toBe('Security fix for Code Reviewer');
    expect(security.body!({ ...base, name: 'flow', from: '1.4.2', to: 'v1.5.0' })).toBe(
      'v1.4.2 → v1.5.0'
    );
    expect(
      security.body!({ ...base, name: 'flow', from: 'a'.repeat(40), to: 'b'.repeat(40) })
    ).toBe('aaaaaaa → bbbbbbb');
  });
});

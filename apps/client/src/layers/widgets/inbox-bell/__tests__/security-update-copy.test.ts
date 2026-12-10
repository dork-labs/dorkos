import { describe, expect, it } from 'vitest';
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import { cutOnWord } from '@/layers/features/marketplace';
import {
  securityUpdateMeta,
  securityUpdateSummary,
  securityUpdateTitle,
} from '../lib/security-update-copy';

const flow: SecurityUpdateNotice = {
  installPath: '/home/kai/.dork/plugins/flow',
  packageName: 'Flow',
  marketplace: 'garden-market',
  installedVersion: '1.4.1',
  latestVersion: '1.4.2',
  scope: 'global',
  securityFixes: [
    { version: '1.4.2', summary: 'Fixes a hook that could run outside the project.' },
  ],
};

describe('the security-fix card copy (DOR-3069)', () => {
  it('names the package and the versions, and the agent for a project install', () => {
    expect(securityUpdateTitle({ ...flow, packageName: 'code-reviewer' })).toBe(
      'Security fix for Code Reviewer'
    );
    expect(securityUpdateMeta(flow)).toBe('v1.4.1 → v1.4.2');
    expect(securityUpdateMeta({ ...flow, scope: 'agent-local', agentName: 'Kai' })).toBe(
      'v1.4.1 → v1.4.2 · in Kai'
    );
    expect(
      securityUpdateMeta({ ...flow, scope: 'agent-local', agentPath: '/work/garden-app/' })
    ).toBe('v1.4.1 → v1.4.2 · in garden-app');
    expect(
      securityUpdateMeta({ ...flow, installedVersion: 'a'.repeat(40), latestVersion: '1.4.2' })
    ).toBe('aaaaaaa → v1.4.2');
  });

  it("writes out hidden characters in the marketplace's version and cuts a long one", () => {
    expect(securityUpdateMeta({ ...flow, latestVersion: '1.4.2‮' })).toBe(
      'v1.4.1 → v1.4.2<U+202E>'
    );
    const meta = securityUpdateMeta({ ...flow, latestVersion: `1.4.2-${'x'.repeat(200)}` });
    const offered = meta.split(' → ')[1]!;
    expect(offered.endsWith('…')).toBe(true);
    expect([...offered]).toHaveLength(65);
  });

  it("quotes the newest summary as the marketplace's words, on one line", () => {
    const notice = {
      ...flow,
      securityFixes: [
        { version: '1.4.0', summary: 'Older fix.' },
        { version: '1.4.2', summary: 'Fixes a hook\nthat ran outside.' },
      ],
    };

    expect(securityUpdateSummary(notice)).toBe(
      'garden-market says: “Fixes a hook that ran outside.”'
    );
    expect(
      securityUpdateSummary({ ...flow, securityFixes: [{ version: '1.4.2' }] })
    ).toBeUndefined();
  });

  it('shows a summary of the full 200 characters whole, and cuts a longer one on a word', () => {
    const full = `${'word '.repeat(39)}wordy`;
    expect(full).toHaveLength(200);
    expect(cutOnWord(full, 200)).toBe(full);

    const cut = cutOnWord(`${full} more`, 200);

    expect(cut.endsWith('word…')).toBe(true);
    expect([...cut].length).toBeLessThanOrEqual(200);
    expect(cutOnWord('Short.', 200)).toBe('Short.');
  });
});

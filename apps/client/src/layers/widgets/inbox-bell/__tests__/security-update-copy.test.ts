import { describe, expect, it } from 'vitest';
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import { cutOnWord } from '@/layers/entities/marketplace';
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
    expect(securityUpdateTitle(flow)).toBe('Security fix for Flow');
    expect(securityUpdateMeta(flow)).toBe('1.4.1 → 1.4.2');
    expect(securityUpdateMeta({ ...flow, scope: 'agent-local', agentName: 'Kai' })).toBe(
      '1.4.1 → 1.4.2 · in Kai'
    );
    expect(
      securityUpdateMeta({ ...flow, scope: 'agent-local', agentPath: '/work/garden-app/' })
    ).toBe('1.4.1 → 1.4.2 · in garden-app');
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

  it('cuts a summary that reached the cap on a word, with an ellipsis', () => {
    const long = `${'word '.repeat(39)}wordy`;
    expect(long).toHaveLength(200);

    const cut = cutOnWord(long, 200);

    expect(cut.endsWith('word…')).toBe(true);
    expect([...cut].length).toBeLessThanOrEqual(200);
    expect(cutOnWord('Short.', 200)).toBe('Short.');
  });
});

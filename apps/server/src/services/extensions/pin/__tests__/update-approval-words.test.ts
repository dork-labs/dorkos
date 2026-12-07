/**
 * Which version an update's approval names as the one it came from
 * (DOR-4984): only a newer version of the very copy a person approved.
 */
import { describe, it, expect } from 'vitest';
import type { ExtensionRecord } from '@dorkos/extension-api';
import {
  alsoWantsSentence,
  approvedVersionBefore,
  updatedSentence,
} from '../update-approval-words.js';

const COPY = '/home/me/.dork/plugins/atlas/.dork/extensions/atlas';

/** The approved copy at `version`. */
function copyAt(version: string, path = COPY): ExtensionRecord {
  return {
    id: 'atlas',
    path,
    sourcePlugin: 'atlas',
    manifest: { id: 'atlas', name: 'Atlas', version },
  } as unknown as ExtensionRecord;
}

/** A person's yes to the copy at {@link COPY}, given at `version`. */
function approvedAt(version?: string) {
  return {
    approvedToRun: ['atlas'],
    approvedSources: {
      atlas: {
        path: COPY,
        plugin: 'atlas',
        digest: 'sha256:a',
        ...(version ? { personApprovedVersion: version } : {}),
      },
    },
  };
}

describe('the version an update came from', () => {
  // Purpose: a newer version of the approved copy names the one the person allowed.
  it('names the approved version for a newer copy', () => {
    expect(approvedVersionBefore(copyAt('1.3.0'), approvedAt('1.2.0'))).toBe('1.2.0');
  });

  // Purpose: nothing else reads as an update.
  it.each([
    ['the same version', copyAt('1.2.0'), approvedAt('1.2.0')],
    ['a downgrade', copyAt('1.1.0'), approvedAt('1.2.0')],
    ['an approval from before versions were kept', copyAt('1.3.0'), approvedAt()],
    ['a version that is not one', copyAt('next'), approvedAt('1.2.0')],
    [
      'another copy of the same plugin',
      copyAt('1.3.0', '/work/b/.dork/extensions/atlas'),
      approvedAt('1.2.0'),
    ],
  ])('names nothing for %s', (_label, copy, approvals) => {
    expect(approvedVersionBefore(copy, approvals)).toBeNull();
  });
});

describe('what an update newly wants', () => {
  // Purpose: the card's own words, in one sentence, with the author's hosts capped.
  it('lists each new reach in the card’s words', () => {
    expect(
      alsoWantsSentence({
        net: ['a.example', 'b.example', 'c.example', 'd.example'],
        run: ['rg'],
        agents: true,
        runtime: false,
        slots: ['status-bar'],
      })
    ).toBe(
      'It now also wants to connect to a.example, b.example, c.example, and 1 more, run rg, message your agents, and show a status bar item.'
    );
    expect(alsoWantsSentence({ net: [], run: [], agents: false, runtime: false })).toBeNull();
  });
});

describe('the versions an update names', () => {
  // Purpose: one form everywhere, "v1.2.0 → v1.3.0", never a second v (designer, DOR-4984).
  it('writes both versions with one v each', () => {
    expect(updatedSentence('1.2.0', '1.3.0')).toBe('v1.2.0 → v1.3.0.');
    expect(updatedSentence('v1.2.0', 'v1.3.0')).toBe('v1.2.0 → v1.3.0.');
  });
});

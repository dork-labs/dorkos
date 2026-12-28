/** The lines on the "Confirm it's you" sheet for a change to a program (DOR-5313). */
import { describe, expect, it } from 'vitest';
import { createMockProgram } from '@dorkos/test-utils';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { ProgramChange, StoredProgram } from '../program-store.js';
import { updateNotes, updateReason } from '../program-words.js';

const OWN: StoredProgram = createMockProgram({ name: 'Nightly report' });
const ALL: StoredProgram = { ...OWN, reach: 'all' };
const FULL = { level: PROGRAM_LEVELS['Full autonomy'] };
const FILES = 'read files, add agents, and start chats in any folder DorkOS can open.';

const sheet = (stored: StoredProgram, change: ProgramChange) => [
  updateReason(stored, change),
  ...updateNotes(stored, change),
];

describe('the sheet for a change', () => {
  it('says one gain in its reason, with no note repeating it', () => {
    expect(sheet(OWN, { reach: 'all' })).toEqual(['Let Nightly report read every chat.']);
    expect(sheet(ALL, { files: true })).toEqual([`Let Nightly report ${FILES}`]);
  });

  it('lists several gains as notes', () => {
    expect(sheet(OWN, { reach: 'all', wordsTrusted: true })).toEqual([
      'Give Nightly report more power.',
      'Its messages count as yours.',
      'It can read every chat.',
    ]);
    expect(sheet(OWN, { reach: 'all', files: true })).toEqual([
      'Give Nightly report more power.',
      'It can read every chat.',
      `It can ${FILES}`,
    ]);
  });

  it('says files come with Full autonomy, whichever change completes the pair', () => {
    const included = 'Full autonomy includes files.';
    expect(updateNotes(ALL, FULL)).toEqual(['Level: Full autonomy.', included]);
    expect(sheet({ ...OWN, ...FULL }, { reach: 'all' })).toEqual([
      'Let Nightly report read every chat.',
      included,
    ]);
    expect(updateNotes(OWN, FULL)).toEqual(['Level: Full autonomy.']);
  });
});

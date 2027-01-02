import { describe, it, expect } from 'vitest';
import { computerWords } from '../lib/computer-words';

describe('computerWords', () => {
  it.each([
    ['darwin-arm64', true, 'this Mac', 'This Mac'],
    ['darwin-arm64', false, 'your Mac', 'Your Mac'],
    ['darwin-arm64', undefined, 'your Mac', 'Your Mac'],
    ['linux-x64', true, 'this computer', 'This computer'],
    [undefined, undefined, 'your computer', 'Your computer'],
  ])('words platform %s, local %s as "%s"', (platform, isLocalCaller, phrase, capitalized) => {
    expect(computerWords({ platform, isLocalCaller })).toMatchObject({ phrase, capitalized });
  });

  it('never calls a DorkOS on the web a computer', () => {
    expect(
      computerWords({ platform: 'linux-x64', isLocalCaller: true, serverRole: 'hub' })
    ).toMatchObject({ phrase: 'your DorkOS', capitalized: 'Your DorkOS' });
  });
});

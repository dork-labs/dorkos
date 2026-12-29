import { describe, expect, it } from 'vitest';
import { fullPersonSettingRefusal } from '../../capabilities/person-setting-refusal.js';
import { describeOperatorOnlyRefusal } from '../operator-only-refusal.js';

const PATH = 'runtimes.claudeCode.maxWarmProcesses';
const WHERE = 'in the Control Center, under "Claude agents at once"';

describe('what an agent is told about the Claude agents limit', () => {
  it('names the row a person uses, in both refusals', () => {
    expect(describeOperatorOnlyRefusal([PATH])).toContain(WHERE);
    expect(fullPersonSettingRefusal([`\`${PATH}\` (Safety limits)`])).toContain(WHERE);
  });

  it('still says where the other settings in the same patch are', () => {
    expect(describeOperatorOnlyRefusal([PATH, 'auth.enabled'])).toContain(
      'A person can change the other settings in Settings.'
    );
  });
});

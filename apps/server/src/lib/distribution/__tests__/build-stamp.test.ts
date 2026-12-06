import { describe, expect, it } from 'vitest';
import { BUILD_STAMP_CHANNELS } from '@dorkos/shared/telemetry-consent';

import { STAMP_CHANNELS } from '../build-stamp.js';

describe('the stamp reader’s channels', () => {
  it('are exactly the channels the consent helpers know', () => {
    expect([...STAMP_CHANNELS]).toEqual([...BUILD_STAMP_CHANNELS]);
  });
});

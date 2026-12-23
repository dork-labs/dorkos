/**
 * @vitest-environment node
 *
 * A `kit.call` still waiting when its connection drops (spec
 * `space-computer-contract` §5.4, W13): sent again to the same boot, and
 * answered `call_interrupted` without running again once the computer has
 * restarted (fail closed).
 */
import { describe, expect, it } from 'vitest';
import { KitCallAnswerSchema } from '@dorkos/shared/wire/kit';
import { KIT_CALL_INTERRUPTED, kitCallOnReconnect } from '../kit-resend.js';

const BOOT_A = '01KJXYKJYW4N8QGQ5W4GB6YB0A';
const BOOT_B = '01KJXYKJYW4N8QGQ5W4GB6YB0B';

describe('kitCallOnReconnect', () => {
  it('sends a call again to the boot it was sent to', () => {
    expect(kitCallOnReconnect(BOOT_A, BOOT_A)).toEqual({ kind: 'send-again' });
  });

  it('answers call_interrupted, a well-formed kit answer, once the computer restarted', () => {
    const decided = kitCallOnReconnect(BOOT_A, BOOT_B);
    expect(decided).toEqual({ kind: 'answer', answer: KIT_CALL_INTERRUPTED });
    expect(KitCallAnswerSchema.parse(KIT_CALL_INTERRUPTED)).toMatchObject({
      ok: false,
      code: 'call_interrupted',
    });
  });
});

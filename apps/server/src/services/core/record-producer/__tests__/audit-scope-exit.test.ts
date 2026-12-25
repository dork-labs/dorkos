/**
 * A timer this computer's code starts during a person's request runs as DorkOS, not as that
 * person: the computer-side wrapper steps out of the space's audit scope through its port.
 */
import { describe, expect, it } from 'vitest';
import { currentAuditActor, runWithAuditActor } from '../../../record/audit/audit-context.js';
import { outsideAuditScope } from '../record-producer.js';

describe('outsideAuditScope from the computer side', () => {
  it('runs a callback made inside a person’s scope with no scope at all', () => {
    const person = {
      actor: { kind: 'person' as const, accountId: 'acct-casey', name: 'Casey' },
      surface: 'app' as const,
    };
    const seen: Array<string | undefined> = [];
    const tick = runWithAuditActor(person, () => {
      seen.push(currentAuditActor()?.actor.accountId);
      return outsideAuditScope(() => seen.push(currentAuditActor()?.actor.accountId));
    });
    runWithAuditActor(person, () => tick());
    expect(seen).toEqual(['acct-casey', undefined]);
  });
});

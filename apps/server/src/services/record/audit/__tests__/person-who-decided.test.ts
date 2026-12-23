/**
 * Who a decision names (DOR-5660): the signed-in account that decided, else
 * the person whose request it is, else this install's person, never an agent.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { runWithAuditActor } from '../audit-context.js';
import {
  initAuditTrail,
  personWhoDecided,
  resetAuditTrail,
  type AuditTrail,
} from '../audit-trail.js';

const SAM: AuditActor = { accountId: 'user-sam', kind: 'person', name: 'Sam Sample' };
const AGENT: AuditActor = { accountId: 'agent:scout', kind: 'agent', name: 'Scout' };

beforeEach(() => {
  initAuditTrail({
    log: { record: () => undefined },
    accounts: {
      installAccountId: () => 'install:sample',
      forUser: (userId: string): AuditActor =>
        userId === SAM.accountId ? SAM : { accountId: userId, kind: 'person', name: 'Person' },
    },
  } as unknown as AuditTrail);
});

afterEach(() => {
  resetAuditTrail();
});

describe('personWhoDecided', () => {
  it('names the account that decided, by its id', () => {
    expect(personWhoDecided('user-sam')).toEqual(SAM);
  });

  it('names an account whose name it cannot read as a signed-in person, by its id', () => {
    expect(personWhoDecided('user-unknown')).toEqual({
      accountId: 'user-unknown',
      kind: 'person',
      name: 'a signed-in person',
    });
  });

  it('names an account with no audit trail set up as a signed-in person, by its id', () => {
    resetAuditTrail();
    expect(personWhoDecided('user-sam')).toEqual({
      accountId: 'user-sam',
      kind: 'person',
      name: 'a signed-in person',
    });
  });

  it('names the person whose request it is', () => {
    const named = runWithAuditActor({ actor: SAM, surface: 'http' }, () => personWhoDecided());
    expect(named).toEqual(SAM);
  });

  it('names the owner, never the agent whose call it is', () => {
    const named = runWithAuditActor({ actor: AGENT, surface: 'mcp' }, () => personWhoDecided());
    expect(named).toEqual({ accountId: 'install:sample', kind: 'person', name: 'the owner' });
  });

  it('names the owner with no audit trail set up', () => {
    resetAuditTrail();
    expect(personWhoDecided()).toMatchObject({ kind: 'person', name: 'the owner' });
  });
});

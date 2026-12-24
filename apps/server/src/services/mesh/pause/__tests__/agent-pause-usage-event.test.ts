/**
 * The anonymous `agent_paused` usage event (DOR-5002): sent once when an agent
 * goes from running to paused, never again for a pause that changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { agents, type Db } from '@dorkos/db';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { type AgentPauseService, initAgentPause, resetAgentPause } from '../agent-pause.js';
import { createPauseService } from './pause-service.fixtures.js';
import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';

const SCOUT = { id: '01SCOUTAGENTULID0000000000', home: '/projects/scout' } as const;
const PERSON: AuditActor = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' };

describe('agent_paused usage event', () => {
  let db: Db;
  let service: AgentPauseService;
  let events: TelemetryEventInput[];

  beforeEach(() => {
    db = createTestDb();
    const now = new Date().toISOString();
    db.insert(agents)
      .values({
        id: SCOUT.id,
        name: 'scout',
        displayName: 'Scout',
        runtime: 'claude-code',
        projectPath: SCOUT.home,
        registeredAt: now,
        updatedAt: now,
      })
      .run();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    service = createPauseService({ db });
    initAgentPause(service);
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(() => {
    setProductEventSink(null);
    resetAgentPause();
    resetAuditTrail();
  });

  it('fires once on a pause, and not again for an agent already paused', async () => {
    expect((await service.pause(SCOUT.id, PERSON)).changed).toBe(true);
    expect(events).toEqual([{ event: 'agent_paused', properties: {} }]);

    expect((await service.pause(SCOUT.id, PERSON)).changed).toBe(false);
    expect(events).toHaveLength(1);
  });
});

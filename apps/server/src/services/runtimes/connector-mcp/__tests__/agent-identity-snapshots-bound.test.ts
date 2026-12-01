/**
 * Opening a turn's binding reports `bound` to the run record (spec
 * `computer-side-starts-alone` C10-2), with the binding's id and never its
 * bearer, and with the time the binding began to open.
 */
import { describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import type { RunFact } from '@dorkos/shared/turn-port';
import { ConnectorRuntimePrincipalService } from '../../../connectors/principal/runtime-principal-service.js';
import { AgentIdentitySnapshotPrincipalPort } from '../agent-identity-snapshots.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const NOW = Date.parse('2026-09-06T12:00:00.000Z');

describe('opening a turn’s binding reports bound', () => {
  it('names the chat, the agent, the binding and when it began to open', async () => {
    const facts: RunFact[] = [];
    const db = createDb(':memory:');
    runMigrations(db);
    const service = new ConnectorRuntimePrincipalService({
      db,
      authority: {
        authorizeTurn: vi.fn().mockResolvedValue({
          owner: { kind: 'local_install', installationId: 'install-a' },
          agentId: AGENT,
        }),
        revalidateTurn: vi.fn(async () => true),
      },
      now: () => new Date(NOW),
      makeBootEpoch: () => 'boot-a',
      makeBearer: () => 'secret-bearer',
    });
    await service.initializeBoot();
    const port = new AgentIdentitySnapshotPrincipalPort({
      principals: service,
      snapshotIdentity: async () => undefined,
      identityWasRevoked: async () => false,
      now: () => new Date(NOW),
      reportBound: (fact) => facts.push(fact),
    });

    const opened = await port.openTurn(
      {
        runtime: 'opencode',
        canonicalSessionId: 'session-a',
        agentPath: '/project/.dork/agent.json',
        canonicalCwd: '/project',
        signal: new AbortController().signal,
      },
      { isCurrent: () => true }
    );

    expect(facts).toEqual([
      {
        kind: 'bound',
        sessionId: 'session-a',
        agentId: AGENT,
        turnBindingId: opened.bindingId,
        openedAt: NOW,
      },
    ]);
    expect(JSON.stringify(facts)).not.toContain('secret-bearer');
  });
});

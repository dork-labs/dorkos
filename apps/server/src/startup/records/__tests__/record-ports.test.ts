/**
 * The record writers' ports are registered at the boot check, before any
 * runtime can report (step C13-5; Security S-5 on C13-3), and a chat's own
 * session record says whether it has an agent (Security S-A on C13-3).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { sessionMetadata, sessionNativeBindings, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { registerTestHomes } from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { setAgentHomeRegistry } from '../../../services/core/agent-identity/agent-home.js';
import { resetRecordPorts } from '../../../services/runs/records/index.js';
import { recordPorts } from '../../../services/runs/records/ports.js';
import { setTurnFactsSink } from '../../../services/session/turn-port/facts.js';
import { chatAgentOf, wireRecordPorts } from '../record-ports.js';

const CREATED = '2026-12-12T00:00:00.000Z';
const SRC = path.resolve(fileURLToPath(import.meta.url), '../../../..');

afterEach(() => {
  setAgentHomeRegistry(undefined);
  resetRecordPorts();
  setTurnFactsSink(undefined);
});

describe('the boot registers the record writers’ ports', () => {
  it('registers every port a producer reports through, before the boot check', () => {
    // No sink: the boot check passes only while no producer module is loaded here.
    try {
      wireRecordPorts(createTestDb(), () => undefined);
    } catch {
      // The boot check refuses without a sink once producers are loaded; the ports came first.
    }
    expect(Object.keys(recordPorts()).sort()).toEqual([
      'agentOf',
      'beatNoted',
      'carryLevel',
      'chatAgent',
      'configWrite',
      'notice',
      'outsideText',
      'outsider',
      'roomWords',
      'seatFailed',
    ]);
  });

  it('runs at core stores, which boot composes before any runtime registers (S-5)', () => {
    const index = fs.readFileSync(path.join(SRC, 'index.ts'), 'utf8');
    const coreStores = fs.readFileSync(path.join(SRC, 'startup/steps/core-stores.ts'), 'utf8');
    const harness = fs.readFileSync(path.join(SRC, 'harness-boot.ts'), 'utf8');
    expect(index.indexOf('wireCoreStores(refs')).toBeGreaterThan(-1);
    expect(index.indexOf('wireCoreStores(refs')).toBeLessThan(
      index.indexOf('startTelemetryExtensionsAndRuntimes(refs')
    );
    expect(coreStores).toMatch(/\bwireRecordPorts\(db, /u);
    expect(harness).toMatch(/\bwireRecordPorts\(db, /u);
  });
});

describe('whether a chat’s own session record names an agent (S-A)', () => {
  it('says unknown for a chat with no record or no known folder', () => {
    const db = createTestDb();
    expect(chatAgentOf(db, 'chat-demo-1')).toBe('unknown');
    db.insert(sessionMetadata).values({ sessionId: 'chat-demo-2', createdAt: CREATED }).run();
    expect(chatAgentOf(db, 'chat-demo-2')).toBe('unknown');
  });

  it('says agent when the record names an agent folder', () => {
    const db = createTestDb();
    db.insert(sessionMetadata)
      .values({
        sessionId: 'chat-demo-3',
        runtime: 'codex',
        agentPath: '/agents/demo',
        createdAt: CREATED,
      })
      .run();
    expect(chatAgentOf(db, 'chat-demo-3')).toBe('agent');
  });

  /** A started chat with no recorded agent, running in `cwd`. */
  function storedIn(db: Db, chatId: string, cwd: string): void {
    db.insert(sessionMetadata)
      .values({ sessionId: chatId, runtime: 'codex', createdAt: CREATED })
      .run();
    db.insert(sessionNativeBindings)
      .values({ sessionId: chatId, runtime: 'codex', cwd, createdAt: CREATED })
      .run();
  }

  it('says none for a chat whose folder is no agent’s (nobody)', () => {
    const db = createTestDb();
    registerTestHomes(['/agents/demo']);
    storedIn(db, 'chat-demo-4', '/projects/plain');
    expect(chatAgentOf(db, 'chat-demo-4')).toBe('none');
  });

  it('says unknown for a chat whose folder the resolver refuses (refused)', () => {
    const db = createTestDb();
    registerTestHomes(['/agents/demo'], { managed: { '/work/orphan': '/agents/gone' } });
    storedIn(db, 'chat-demo-5', '/work/orphan');
    expect(chatAgentOf(db, 'chat-demo-5')).toBe('unknown');
  });
});

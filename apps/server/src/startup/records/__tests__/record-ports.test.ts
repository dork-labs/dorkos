/**
 * The record writers' ports are registered at the boot check, before any
 * runtime can report (step C13-5; Security S-5 on C13-3), and a chat's own
 * session record says whether it has an agent (Security S-A on C13-3).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { sessionMetadata, sessionNativeBindings, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { registerTestHomes } from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { setAgentHomeRegistry } from '../../../services/core/agent-identity/agent-home.js';
import { resetRecordPorts } from '../../../services/runs/records/index.js';
import { recordPorts } from '../../../services/runs/records/ports.js';
import { setTurnFactsSink } from '../../../services/session/turn-port/facts.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import {
  auditTrail,
  initAuditTrail,
  resetAuditTrail,
} from '../../../services/record/audit/audit-trail.js';
import {
  recordRuntimeToolCall,
  resetRecordedToolCalls,
} from '../../../services/runtimes/shared/tools/record-tool-use.js';
import { toolActorOf } from '../../../services/record/audit/tool-call-row.js';
import { chatAgentOf, wireRecordPorts, writeRuntimeToolCall } from '../record-ports.js';

const CREATED = '2026-12-12T00:00:00.000Z';
const SRC = path.resolve(fileURLToPath(import.meta.url), '../../../..');

afterEach(() => {
  setAgentHomeRegistry(undefined);
  resetRecordPorts();
  setTurnFactsSink(undefined);
});

describe('a computer’s tool call, through its port (C13-4)', () => {
  afterEach(() => {
    resetAuditTrail();
    resetRecordedToolCalls();
  });

  it('names the same actor today’s call does, for an agent’s home and for no home', () => {
    const rows = (write: (agentPath?: string) => void) => {
      const db = createTestDb();
      const log = new AuditLog(db);
      const events: AuditEvent[] = [];
      log.observe((event) => events.push(event));
      const accounts = new AccountIds({
        db,
        installId: 'inst-made-up',
        readOwnerAccount: () => null,
      });
      initAuditTrail({ log, accounts });
      write('/agents/demo');
      write(undefined);
      return events.map((e) => [e.actor, e.source, e.summary]);
    };
    let n = 0;
    const call = () => ({ runtime: 'codex', sessionId: 'chat-demo', toolCallId: `t${(n += 1)}` });
    const tool = { name: 'Read', input: '{"file_path":"a.txt"}' };
    const direct = rows((home) => {
      // `toolActorOf`'s two answers: the agent at its home, or an agent DorkOS cannot name.
      const actor = home
        ? auditTrail()!.accounts.agentAtHome(home)
        : toolActorOf('codex', { cwd: '/nowhere-made-up' });
      recordRuntimeToolCall({ ...call(), ...tool, actor: actor! }, 'ok');
    });
    n = 0;
    resetRecordedToolCalls();
    const recorded = rows((home) =>
      writeRuntimeToolCall({ ...call(), ...tool, ...(home ? { agentPath: home } : {}) }, 'ok')
    );
    expect(recorded).toEqual(direct);
    expect(direct).toHaveLength(2);
  });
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
      'accountLabel',
      'advisor',
      'agentOf',
      'audit',
      'beatNoted',
      'carryLevel',
      'carryRename',
      'chatAgent',
      'chatFolderAgent',
      'chatKnown',
      'chatOn',
      'clearedRead',
      'computerHeldTurn',
      'computerLaunch',
      'computerMarkRow',
      'computerName',
      'computerRelay',
      'configWrite',
      'fullAction',
      'markRefused',
      'notice',
      'outsideText',
      'outsider',
      'placedOn',
      'readByAny',
      'readEnded',
      'readers',
      'renamed',
      'roomWords',
      'seatFailed',
      'toolCall',
      'turnHeld',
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

  it('hands the own-folder watch and Full loads the Activity log, once it is built', () => {
    const step = fs.readFileSync(
      path.join(SRC, 'startup/steps/connector-events-approvals.ts'),
      'utf8'
    );
    expect(step).toMatch(
      /\bsetOwnFolderWriter\(\(line\) => saveFullAction\(activityService, line\)\);[^;]*\bnoteChangesSinceLastRun\(\)/u
    );
    expect(step).toMatch(
      /\bsetFullLoadWriter\(\(line\) => saveFullAction\(activityService, line\)\)/u
    );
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

  it('gives the agent whose folder a chat runs in, by the directory’s name, and nobody else', () => {
    const db = createTestDb();
    registerTestHomes(['/agents/demo', '/agents/unlisted']);
    const mesh = {
      getByPath: (home: string) =>
        home === '/agents/demo' ? { name: 'demo', displayName: 'Demo Day' } : undefined,
    } as unknown as ReturnType<Parameters<typeof wireRecordPorts>[1]>;
    try {
      wireRecordPorts(db, () => mesh);
    } catch {
      // As above: only the ports matter here.
    }
    storedIn(db, 'chat-demo-6', '/agents/demo');
    storedIn(db, 'chat-demo-7', '/agents/unlisted');
    storedIn(db, 'chat-demo-8', '/projects/plain');
    const read = recordPorts().chatFolderAgent!;
    expect(read('chat-demo-6')).toEqual({
      path: '/agents/demo',
      name: 'demo',
      displayName: 'Demo Day',
    });
    expect(read('chat-demo-7')).toEqual({ path: '/agents/unlisted' });
    expect(read('chat-demo-8')).toBeUndefined();
    expect(read('chat-nobody-knows')).toBeUndefined();
  });

  it('says unknown for a chat whose folder the resolver refuses (refused)', () => {
    const db = createTestDb();
    registerTestHomes(['/agents/demo'], { managed: { '/work/orphan': '/agents/gone' } });
    storedIn(db, 'chat-demo-5', '/work/orphan');
    expect(chatAgentOf(db, 'chat-demo-5')).toBe('unknown');
  });
});

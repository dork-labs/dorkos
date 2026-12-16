/**
 * DOR-4832: a schedule file's `connector-reads` reach the row as requests only, and a package
 * update never widens what a person approved. Real store, in-memory database, made-up names.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { SKILL_FILENAME } from '@dorkos/skills/constants';
import { TaskStore } from '../../task-store.js';
import type { TaskFileSync } from '../../sync/task-file-sync.js';
import { connectorReadRulesOf } from '../connector-read-columns.js';

const FILE_PATH = `/home/sample/.dork/plugins/northwind/skills/northwind-triage/${SKILL_FILENAME}`;
const LIST = 'linear:LINEAR_LIST_LINEAR_ISSUES';
const GET = 'linear:LINEAR_GET_LINEAR_ISSUE';
const AGENT = 'agent-northwind';
const LIST_READ = {
  request: LIST,
  connectionId: 'conn-1',
  operationRevisionId: 'rev-list',
  agentId: AGENT,
};
const GET_READ = {
  request: GET,
  connectionId: 'conn-1',
  operationRevisionId: 'rev-get',
  agentId: AGENT,
};

/** The package's SKILL.md, asking for these reads. */
function definition(reads: string[] | undefined) {
  return {
    name: 'northwind-triage',
    meta: {
      name: 'northwind-triage',
      description: 'Triage Northwind issues',
      schedule: {
        cron: '0 8 * * *',
        timezone: 'UTC',
        enabled: false,
        permissions: 'dontAsk',
        ...(reads ? { 'connector-reads': reads } : {}),
      },
    },
    body: 'Triage Northwind issues.',
    filePath: FILE_PATH,
    dirPath: FILE_PATH.replace(`/${SKILL_FILENAME}`, ''),
    scope: 'global',
  } as Parameters<TaskFileSync['upsertFromFile']>[0];
}

describe('connector reads from a schedule file', () => {
  let store: TaskStore;

  beforeEach(() => {
    store = new TaskStore(createTestDb());
  });

  it('stores the file’s reads as requests, each once, and approves none', () => {
    const task = store.fileSync.upsertFromFile(definition([LIST, GET, LIST]), AGENT);
    expect(task.requestedConnectorReads).toEqual([LIST, GET]);
    expect(task.approvedConnectorReads).toBeUndefined();
    expect(connectorReadRulesOf(task)).toEqual([]);
  });

  it('keeps a yes for a read the update still asks for, and drops one it stopped asking for', () => {
    const { id } = store.fileSync.upsertFromFile(definition([LIST, GET]), AGENT);
    store.runControls.set(id, { approvedConnectorReads: [LIST_READ, GET_READ] });
    const updated = store.fileSync.upsertFromFile(definition([LIST]), AGENT);
    expect(updated.approvedConnectorReads).toEqual([LIST_READ]);
    expect(connectorReadRulesOf(updated)).toEqual([
      'mcp__dorkos__connectors_execute_read(conn-1:rev-list)',
    ]);
    // Asking again later waits for a new yes.
    const readded = store.fileSync.upsertFromFile(definition([LIST, GET]), AGENT);
    expect(readded.approvedConnectorReads).toEqual([LIST_READ]);
  });

  it('clears every request and approval when the file asks for none', () => {
    const { id } = store.fileSync.upsertFromFile(definition([LIST]), AGENT);
    store.runControls.set(id, { approvedConnectorReads: [LIST_READ] });
    const cleared = store.fileSync.upsertFromFile(definition(undefined), AGENT);
    expect(cleared.requestedConnectorReads).toBeUndefined();
    expect(cleared.approvedConnectorReads).toBeUndefined();
  });

  it('drops every approval when the file moves the schedule to another agent', () => {
    const { id } = store.fileSync.upsertFromFile(definition([LIST]), AGENT);
    store.runControls.set(id, { approvedConnectorReads: [LIST_READ] });
    const moved = store.fileSync.upsertFromFile(definition([LIST]), 'agent-other');
    expect(moved.approvedConnectorReads).toBeUndefined();
    expect(connectorReadRulesOf(moved)).toEqual([]);
  });
});

/**
 * What the agent id fold's boot tests share (DOR-5604): a real database, a temp
 * data directory, the fold installed with a made-up install id, and a config
 * port over plain values.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { agents, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  foldAgentId,
  installAgentIdFold,
  installRecordedFolds,
} from '@dorkos/shared/agent-id-fold';
import { resetAgentIdFoldConflictForTests } from '../../../../../services/notifications/emitters/install-id-missing.js';
import { configureAgentIdFold } from '../../../../../lib/identity/agent-id-fold.js';
import {
  appendAuditRow,
  type AuditInput,
} from '../../../../../services/record/audit/audit-append.js';
import { AGENT_ID_FOLD_ACTOR, AGENT_ID_FOLDED_ACTION } from '../recorded-folds.js';
import {
  INSTANCE_ID_FILENAME,
  resetInstanceIdCreationForTests,
} from '../../../../../lib/instance-id.js';
import type { NarrowingContext } from '../../../../../services/core/permissions/arrival-narrowing.js';
import type { AgentIdConfigPort, AgentIdDiskContext, FoldedAgentId } from '../types.js';

/** The hand-written id every test folds. */
export const OLD = 'support-bot';
/** A made-up install id, written where the server reads it. */
export const INSTALL_ID = 'install-made-up-for-boot';

/** Careful, Files & commands at Ask first: the defaults a person-set entry may be held to. */
export const CAREFUL_DEFAULTS: NarrowingContext = {
  config: { preset: 'careful', defaults: { areas: {}, actions: {} } },
  actions: new Map(),
  globalStop: 'ask',
};

/** The world one test runs in. */
export interface FoldWorld {
  db: Db;
  home: string;
  fold: FoldedAgentId;
  config: AgentIdConfigPort & { values: Record<string, unknown> };
  ctx: AgentIdDiskContext;
}

/** A config port over plain values, read and written by dot path like the config manager. */
export function configOver(values: Record<string, unknown>): FoldWorld['config'] {
  const parentOf = (key: string): [Record<string, unknown> | undefined, string] => {
    const parts = key.split('.');
    let node: unknown = values;
    for (const part of parts.slice(0, -1)) {
      node = node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
    }
    return [
      node && typeof node === 'object' ? (node as Record<string, unknown>) : undefined,
      parts.at(-1)!,
    ];
  };
  return {
    values,
    getDot: (key) => {
      const [parent, leaf] = parentOf(key);
      return structuredClone(parent?.[leaf]);
    },
    setDot: (key, value) => {
      const [parent, leaf] = parentOf(key);
      if (!parent) throw new Error(`no section for ${key}`);
      parent[leaf] = structuredClone(value);
    },
  };
}

/** Set up and tear down a world around each test; read it through the getter. */
export function useFoldWorld(): () => FoldWorld {
  let world: FoldWorld | undefined;
  beforeEach(() => {
    const home = mkdtempSync(path.join(tmpdir(), 'dor-5604-boot-'));
    writeFileSync(path.join(home, INSTANCE_ID_FILENAME), INSTALL_ID);
    configureAgentIdFold(INSTALL_ID);
    const config = configOver({});
    world = {
      db: createTestDb(),
      home,
      fold: { oldId: OLD, newId: foldAgentId(OLD)! },
      config,
      ctx: { dorkHome: home, relayDir: path.join(home, 'relay'), config },
    };
  });
  afterEach(() => {
    installAgentIdFold(undefined);
    installRecordedFolds([]);
    resetAgentIdFoldConflictForTests();
    resetInstanceIdCreationForTests();
    if (world) rmSync(world.home, { recursive: true, force: true });
    world = undefined;
  });
  return () => world!;
}

/** Register an agent row directly, the way an older DorkOS left it. */
export function insertAgent(
  db: Db,
  id: string,
  projectPath: string,
  extra: Partial<typeof agents.$inferInsert> = {}
): void {
  db.insert(agents)
    .values({
      id,
      name: 'support-bot',
      runtime: 'claude-code',
      projectPath,
      registeredAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      ...extra,
    })
    .run();
}

/** Write an agent file by hand. */
export function writeAgentFile(dir: string, id: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(path.join(dir, '.dork'), { recursive: true });
  writeFileSync(
    path.join(dir, '.dork', 'agent.json'),
    JSON.stringify({
      id,
      name: 'support-bot',
      runtime: 'claude-code',
      registeredAt: '2026-12-01T00:00:00.000Z',
      registeredBy: 'a-person',
      ...extra,
    })
  );
}

/** Write a JSON file, making its folder. */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/** Read a JSON file. */
export const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf-8'));

/**
 * Write one `agent.id_folded` entry, the boot fold's own unless `over` says
 * otherwise, naming the agent's folder when `at` is given.
 */
export function recordFold(
  db: Db,
  oldId: string,
  newId: string,
  over: Partial<AuditInput> = {},
  at?: string
): void {
  db.transaction((tx) => {
    appendAuditRow(tx, {
      actor: AGENT_ID_FOLD_ACTOR,
      source: { surface: 'system' },
      action: AGENT_ID_FOLDED_ACTION,
      operation: 'modify',
      target: { type: 'agent', id: newId, name: 'support-bot' },
      outcome: 'ok',
      change: [
        { field: 'id', before: oldId, after: newId },
        ...(at ? [{ field: 'projectPath', after: at }] : []),
      ],
      reason: 'Its agent file named it by an id other computers cannot carry.',
      summary: 'Gave support-bot a new id.',
      ...over,
    });
  });
}

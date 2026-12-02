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
import { foldAgentId, installAgentIdFold } from '@dorkos/shared/agent-id-fold';
import { configureAgentIdFold } from '../../../../../lib/identity/agent-id-fold.js';
import { INSTANCE_ID_FILENAME } from '../../../../../lib/instance-id.js';
import type { AgentIdConfigPort, AgentIdDiskContext, FoldedAgentId } from '../types.js';

/** The hand-written id every test folds. */
export const OLD = 'support-bot';
/** A made-up install id, written where the server reads it. */
export const INSTALL_ID = 'install-made-up-for-boot';

/** The world one test runs in. */
export interface FoldWorld {
  db: Db;
  home: string;
  fold: FoldedAgentId;
  config: AgentIdConfigPort & { values: Record<string, unknown> };
  ctx: AgentIdDiskContext;
}

/** A config port over plain values, as the config manager would hold them. */
export function configOver(values: Record<string, unknown>): FoldWorld['config'] {
  return {
    values,
    get: (section) => structuredClone(values[section]),
    set: (section, value) => {
      values[section] = structuredClone(value);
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

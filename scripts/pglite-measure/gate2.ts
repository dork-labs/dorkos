/**
 * Gate 2: permission reads (brief section 7). Bundled with the spike (build.ts), never timed
 * from tsx.
 *
 * - `file` leg: today's read, `readAgentPermissionsFromManifest(agentPath)` (read
 *   `.dork/agent.json`, parse, check the shape, return `.permissions`), on 20 agents.
 * - `store` leg: the same 20 manifests in one PGlite table (id, manifest jsonb), read by id
 *   through the stand-in, then the same shape check.
 *
 *   node gate2.mjs setup <folder>                  write the manifests and the store table
 *   node gate2.mjs warm <file|store> <folder>      100 warm-up reads, then 10,000 timed
 *   node gate2.mjs cold <file|store> <folder>      the first read of each of 20 agents
 *
 * Each prints one JSON line of per-read times in milliseconds.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentManifestFileSchema } from '@dorkos/shared/mesh-schemas';
import { Pool } from 'pg';
import { readAgentPermissionsFromManifest } from '../../apps/server/src/services/core/capabilities/permission-enforcement.ts';
import { registerStore } from './pg-on-pglite.ts';
import { openStore } from './store.ts';

const AGENTS = 20;
const URL_ = 'postgres://pglite@pglite.invalid:5432/gate2';
const NAMES = ['Maya', 'Ana', 'Kai', 'Noor', 'Ravi', 'Lena', 'Omar', 'Iris', 'Teo', 'Zoe'];

/** A manifest of real size: the fields a registered agent carries, with permissions set. */
function manifest(i: number): Record<string, unknown> {
  const name = `${NAMES[i % NAMES.length]}-${i}`;
  return {
    id: `01J${String(i).padStart(4, '0')}ACMEAGENT${String(i).padStart(10, '0')}`,
    name: name.toLowerCase(),
    displayName: `${name} at Acme`,
    description:
      'Keeps the Acme storefront running: answers order questions, drafts the weekly update, files bugs it finds, and asks before it spends money or emails a customer.',
    runtime: 'claude-code',
    capabilities: ['code', 'research', 'writing', 'rooms', 'tasks'],
    behavior: { responseMode: 'always' },
    namespace: 'acme',
    registeredAt: '2026-10-01T09:00:00.000Z',
    registeredBy: 'dorkos-ui',
    personaEnabled: true,
    persona:
      'You are a calm, careful co-worker at Acme. Prefer small, reversible steps. Say what you did and what is next in one short paragraph.',
    traits: { tone: 3, autonomy: 3, caution: 4, communication: 3, creativity: 2 },
    isSystem: false,
    permissions: {
      areas: { rooms: 'allowed', tasks: 'allowed', agents: 'ask' },
      actions: { 'tasks.delete': 'ask', 'rooms.archive': 'blocked' },
      filesAndCommands: 'act',
    },
  };
}

function agentPath(folder: string, i: number): string {
  return join(folder, 'agents', `agent-${i}`);
}

async function storePool(folder: string): Promise<Pool> {
  const { db } = await openStore(join(folder, 'pg'), 'E');
  registerStore(URL_, db);
  return new Pool({ connectionString: URL_ });
}

/** The store leg's read: by id through the stand-in, then today's shape check. */
async function readFromStore(pool: Pool, id: string) {
  const result = await pool.query<{ manifest: unknown }>(
    'SELECT manifest FROM agent_manifests WHERE id=$1',
    [id]
  );
  const parsed = AgentManifestFileSchema.safeParse(result.rows[0]?.manifest);
  if (!parsed.success) throw new Error(`manifest failed validation: ${parsed.error.message}`);
  return parsed.data.permissions;
}

async function setup(folder: string): Promise<void> {
  const pool = await storePool(folder);
  await pool.query(
    'CREATE TABLE IF NOT EXISTS agent_manifests(id text PRIMARY KEY, manifest jsonb NOT NULL)'
  );
  for (let i = 0; i < AGENTS; i += 1) {
    const body = manifest(i);
    if (!AgentManifestFileSchema.safeParse(body).success)
      throw new Error(`manifest ${i} does not pass the schema`);
    mkdirSync(join(agentPath(folder, i), '.dork'), { recursive: true });
    const text = JSON.stringify(body, null, 2);
    writeFileSync(join(agentPath(folder, i), '.dork', 'agent.json'), text);
    await pool.query(
      'INSERT INTO agent_manifests VALUES($1,$2::jsonb) ON CONFLICT (id) DO UPDATE SET manifest=EXCLUDED.manifest',
      [body.id, text]
    );
  }
  await pool.query('CHECKPOINT');
  console.log(
    JSON.stringify({ setup: AGENTS, bytes: JSON.stringify(manifest(0), null, 2).length })
  );
  process.exit(0);
}

async function reader(leg: string, folder: string): Promise<(i: number) => Promise<unknown>> {
  if (leg === 'file') return (i) => readAgentPermissionsFromManifest(agentPath(folder, i));
  const pool = await storePool(folder);
  const ids = Array.from({ length: AGENTS }, (_, i) => manifest(i).id as string);
  return (i) => readFromStore(pool, ids[i]);
}

async function timed(read: (i: number) => Promise<unknown>, n: number, offset = 0) {
  const times: number[] = [];
  for (let k = 0; k < n; k += 1) {
    const started = performance.now();
    const permissions = await read((k + offset) % AGENTS);
    times.push(performance.now() - started);
    if (!permissions) throw new Error('a read returned no permissions');
  }
  return times;
}

const [mode, leg, folder] = process.argv.slice(2);
if (mode === 'setup') await setup(leg);
else if (mode === 'warm' || mode === 'cold') {
  if (leg !== 'file' && leg !== 'store') throw new Error('leg is file or store');
  const read = await reader(leg, folder);
  if (mode === 'warm') await timed(read, 100);
  const times = await timed(read, mode === 'warm' ? 10_000 : AGENTS);
  // Exit only once the line is written: a pipe takes 64 KB at a time, and exit would cut it.
  process.stdout.write(`${JSON.stringify({ mode, leg, times })}\n`, () => process.exit(0));
} else throw new Error('usage: gate2.mjs setup|warm|cold ...');

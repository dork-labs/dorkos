/**
 * @vitest-environment node
 *
 * The DOR-5655 migration turns every stored exact count and install duration
 * into its range in place, with the same edges as the shared bucket helpers,
 * and the new columns refuse anything that is not a range.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { bucketCount, bucketDuration } from '@dorkos/shared/telemetry-snapshot';
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const FOLDER = join(__dirname, '../../../drizzle-public');

/** Run one migration file, statement by statement, as the migrator does. */
async function runFile(client: PGlite, file: string): Promise<void> {
  const text = readFileSync(join(FOLDER, file), 'utf8');
  for (const statement of text.split('--> statement-breakpoint')) {
    if (statement.trim()) await client.exec(statement);
  }
}

const COUNTS = [-1, 0, 1, 2, 5, 6, 20, 21, 50, 51, 999_999];
const DURATIONS = [0, 999, 1_000, 4_999, 5_000, 29_999, 30_000, 119_999, 120_000, 599_999, 600_000];

describe('the telemetry ranges migration', () => {
  it('converts old exact values to the same ranges the app sends, and refuses free text after', async () => {
    const client = new PGlite();
    await runFile(client, '0000_baseline.sql');

    for (const [i, n] of COUNTS.entries()) {
      await client.query(
        `INSERT INTO instance_heartbeats (instance_id, dorkos_version, os, runtimes_configured,
           tunnel_enabled, cloud_linked, count_agents, count_tasks, count_relay_adapters)
         VALUES ($1, '0.150.0', 'darwin-arm64', '{}', false, false, $2, $2, $2)`,
        [`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, n]
      );
    }
    for (const ms of DURATIONS) {
      await client.query(
        `INSERT INTO marketplace_install_events (package_name, marketplace, type, outcome,
           duration_ms, install_id, dorkos_version, source_type)
         VALUES ('made-up-pkg', 'dorkos-community', 'agent', 'success', $1,
           '00000000-0000-4000-8000-000000000001', '0.150.0', 'npm')`,
        [ms]
      );
    }

    await runFile(client, '0001_telemetry_ranges.sql');

    const beats = await client.query<{ count_agents: string; count_tasks: string }>(
      'SELECT count_agents, count_tasks FROM instance_heartbeats ORDER BY id'
    );
    expect(beats.rows.map((r) => r.count_agents)).toEqual(COUNTS.map(bucketCount));
    expect(beats.rows.map((r) => r.count_tasks)).toEqual(COUNTS.map(bucketCount));

    const installs = await client.query<{ duration: string }>(
      'SELECT duration FROM marketplace_install_events ORDER BY id'
    );
    expect(installs.rows.map((r) => r.duration)).toEqual(DURATIONS.map(bucketDuration));

    await expect(
      client.query(`UPDATE instance_heartbeats SET count_agents = '37'`)
    ).rejects.toThrow(/heartbeats_count_agents_bucket/);
    await expect(
      client.query(`UPDATE marketplace_install_events SET duration = '4321'`)
    ).rejects.toThrow(/install_events_duration_bucket/);
    await client.close();
  });
});

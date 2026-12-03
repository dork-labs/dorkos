import path from 'node:path';
import type { MeshCore } from '@dorkos/mesh';
import { writeManifest } from '@dorkos/shared/manifest';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import { expect } from 'vitest';
import { z } from 'zod';

/** The fictional agent whose live turn owns the witness. */
export const WITNESS_AGENT_ID = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
/** A teammate whose private fields must stay out of the witness's roster. */
export const PEER_AGENT_ID = '01HZY8X3K7Q4M2N6P9R5T1V0WD';

/** Adopt two invented agent manifests in the witness's disposable folder and database. */
export async function registerWitnessAgents(mesh: MeshCore, home: string, runtime: string) {
  for (const [folder, id, name, displayName] of [
    [home, WITNESS_AGENT_ID, 'witness', 'Witness agent'],
    [path.join(home, 'peer-folder'), PEER_AGENT_ID, 'ranger', 'Ranger'],
  ] as const) {
    await writeManifest(
      folder,
      AgentManifestSchema.parse({
        id,
        name,
        displayName,
        runtime,
        namespace: 'witness',
        persona: `${name} instructions`,
        description: 'Local test agent.',
        registeredBy: 'test',
        registeredAt: '2026-11-01T00:00:00.000Z',
      })
    );
    await mesh.registerByPath(folder, {});
  }
}

/** Public roster data reaches every runtime, with private fields only for its own agent. */
export function expectRoster(payload: unknown) {
  const { agents } = z
    .object({ agents: z.array(z.looseObject({ id: z.string() })) })
    .parse(payload);
  expect(agents).toHaveLength(2);
  expect(agents.find(({ id }) => id === WITNESS_AGENT_ID)).toMatchObject({
    persona: 'witness instructions',
  });
  const peer = agents.find(({ id }) => id === PEER_AGENT_ID);
  expect(peer).toMatchObject({ name: 'ranger' });
  for (const key of [
    'persona',
    'conventions',
    'permissions',
    'mcpServers',
    'workspace',
    'projectPath',
  ])
    expect(peer).not.toHaveProperty(key);
  expect(JSON.stringify(payload)).not.toContain('peer-folder');
}

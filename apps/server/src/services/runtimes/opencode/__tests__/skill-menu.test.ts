import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PACKAGE_TEXT_MAX_BYTES } from '@dorkos/shared/bounded-read';
import path from 'node:path';
import type { AgentHome } from '@dorkos/shared/agent-facts';
import { openCodeHomeSkillsBlock } from '../messaging/skill-menu.js';
import { HOME_SKILLS_LIMIT } from '../../shared/home-skills-block.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { MeshCore } from '@dorkos/mesh';
import type { StreamEvent } from '@dorkos/shared/types';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import { OpenCodeInstalledCommandBindings } from '../messaging/installed-command-bindings.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import { sessionIdle } from './opencode-sse-fixtures.js';
import { scriptedSidecar } from './tool-turn/sidecar.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

async function writeSkill(
  dir: string,
  name: string,
  description: string,
  visibility: 'both' | 'model' | 'person' = 'both'
) {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\nuser-invocable: ${visibility !== 'model'}\ndisable-model-invocation: ${visibility === 'person'}\n---\n\nWrite a summary.\n`
  );
}

const promptSchema = z.object({
  path: z.object({ id: z.string() }),
  body: z.object({
    system: z.string(),
    parts: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  }),
});

it('lists native project and exact home skill names without a sidecar, then sends a home pick with its file', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'opencode-skill-menu-')));
  const home = path.join(root, 'agent');
  const project = path.join(root, 'project');
  const cwd = path.join(project, 'work');
  const dorkHome = path.join(root, 'data');
  await Promise.all(
    [home, cwd, path.join(project, '.git'), dorkHome].map((folder) =>
      mkdir(folder, { recursive: true })
    )
  );
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  initConfigManager(dorkHome);
  registerTestHomes([home]);
  const db = createTestDb();
  const mesh = new MeshCore({ db, defaultScanRoot: root });
  const sidecar = scriptedSidecar(cwd);
  const getClient = vi.fn(async () => sidecar.sdk);
  const runtime = new OpenCodeRuntime({
    provider: {
      getClient,
      peekClient: () => null,
      installedCommands: new OpenCodeInstalledCommandBindings(() => root),
    },
    modelDirectory: cwd,
    sessionMap: new OpenCodeSessionMap(db),
  });
  try {
    const sessions = new RuntimeRegistry();
    sessions.setDb(db);
    sessions.register(runtime);
    runtime.setSessionSettings(sessions);
    runtime.setMeshCore(mesh);
    await mesh.registerByPath(home, { name: 'Summary agent', runtime: 'opencode' });
    const projectedSkill = path.join(home, '.agents/skills/sample__packing-notes');
    const manualSource = path.join(root, 'package/plan');
    const installSource = path.join(root, 'package/packing-notes');
    await Promise.all([
      writeSkill(manualSource, 'plan-trip', 'Only for the person.', 'person'),
      writeSkill(path.join(home, '.agents/skills/weather'), 'weather', 'Forecast notes.', 'model'),
      writeSkill(installSource, 'packing-notes', 'Summarize the packing list.'),
      writeSkill(path.join(home, '.agents/skills/triage'), 'triage', 'In the agent home.'),
      writeSkill(path.join(project, '.agents/skills/triage'), 'triage', 'In the project.'),
      writeSkill(path.join(cwd, '.claude/skills/review'), 'review', 'Review the project.'),
      writeSkill(path.join(cwd, '.agents/skills/hidden'), 'hidden', 'Model-only.', 'model'),
      writeSkill(path.join(cwd, '.opencode/skills/held'), 'held', 'Unavailable here.'),
    ]);
    const oversized = path.join(home, '.agents/skills/oversized');
    await writeSkill(oversized, 'oversized', 'Too big.');
    await appendFile(path.join(oversized, 'SKILL.md'), 'x'.repeat(PACKAGE_TEXT_MAX_BYTES));
    await symlink(installSource, projectedSkill);
    await symlink(manualSource, path.join(home, '.agents/skills/sample__plan-trip'));

    expect((await runtime.getCommands(false, home, home)).commands).toEqual([
      {
        command: 'packing-notes',
        fullCommand: '/packing-notes',
        description: 'Summarize the packing list.',
      },
      { command: 'plan-trip', fullCommand: '/plan-trip', description: 'Only for the person.' },
      { command: 'triage', fullCommand: '/triage', description: 'In the agent home.' },
    ]);
    expect((await runtime.getCommands(false, cwd)).commands.map((entry) => entry.command)).toEqual([
      'review',
      'triage',
    ]);
    const { commands } = await runtime.getCommands(false, cwd, home);
    expect(commands).toEqual([
      {
        command: 'packing-notes',
        fullCommand: '/packing-notes',
        description: 'Summarize the packing list.',
      },
      { command: 'plan-trip', fullCommand: '/plan-trip', description: 'Only for the person.' },
      { command: 'review', fullCommand: '/review', description: 'Review the project.' },
      { command: 'triage', fullCommand: '/triage', description: 'In the project.' },
    ]);
    expect(getClient).not.toHaveBeenCalled();

    const chat = 'a4da7d0a-5432-4e95-85b4-0eb4d09ecdaa';
    await sessions.persistSessionRuntime(chat, 'opencode', { kind: 'interactive' }, home);
    const ordinary = openCodeHomeSkillsBlock(home as AgentHome, cwd);
    expect(ordinary).not.toContain('plan-trip');
    expect(ordinary).not.toContain('Only for the person.');
    const picked = commands[1]!;
    const content = picked.fullCommand + ' for next week';
    const prompts: unknown[] = [];
    sidecar.client.session.promptAsync.mockImplementation(async (request?: unknown) => {
      prompts.push(request);
      return {};
    });
    const stream = runtime.sendMessage(chat, content, {
      cwd,
      forAgent: home,
      namedHomeSkill: picked.command,
    });
    const events: StreamEvent[] = [];
    const finished = (async () => {
      for await (const event of stream) events.push(event);
    })();
    try {
      await vi.waitFor(() => expect(prompts).toHaveLength(1));
      const prompt = promptSchema.parse(prompts[0]);
      expect(prompt.body.parts).toContainEqual({ type: 'text', text: content });
      expect(prompt.body.system).toContain(
        `- packing-notes: Summarize the packing list. (${path.join(projectedSkill, 'SKILL.md')})`
      );
      expect(prompt.body.system).toContain('- weather: Forecast notes.');
      expect(prompt.body.system).not.toContain('In the agent home.');
      expect(prompt.body.system).not.toContain('oversized');
      expect(prompt.body.system).toContain(
        path.join(home, '.agents/skills/sample__plan-trip/SKILL.md')
      );
      sidecar.emit(sessionIdle(prompt.path.id));
      await finished;
      expect(events.filter((event) => event.type === 'error')).toEqual([]);
      expect(events.some((event) => event.type === 'done')).toBe(true);
    } finally {
      sidecar.end();
      await stream.return(undefined);
      await Promise.allSettled([finished]);
    }
    await Promise.all(
      Array.from({ length: HOME_SKILLS_LIMIT }, (_, i) =>
        writeSkill(path.join(home, '.agents/skills/auto-' + i), 'auto-' + i, 'Automatic.', 'model')
      )
    );
    const named = openCodeHomeSkillsBlock(home as AgentHome, cwd, 'packing-notes');
    expect(named).toContain(projectedSkill);
    expect(named).not.toContain('plan-trip');
    expect(named.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(
      HOME_SKILLS_LIMIT
    );
  } finally {
    await runtime.endSessionsWhere(() => true);
    mesh.close();
    db.$client.close();
    clearTestHomes();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

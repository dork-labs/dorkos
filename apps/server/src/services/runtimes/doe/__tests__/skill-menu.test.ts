/** @vitest-environment node */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  clearTestHomes,
  registerTestHomes,
  testHome,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { assembleDoeResources } from '../resources.js';
import { collect, engine, makeRuntime } from './runtime-fixture.js';

async function skill(
  directory: string,
  name: string,
  description: string,
  body: string,
  flags?: string
) {
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, 'SKILL.md'),
    ['---', 'name: ' + name, 'description: ' + description, flags, '---', '', body]
      .filter((line) => line !== undefined)
      .join('\n')
  );
}

async function install(directory: string) {
  await mkdir(path.join(directory, '.dork'), { recursive: true });
  await writeFile(
    path.join(directory, '.dork/manifest.json'),
    JSON.stringify({
      name: 'packing',
      type: 'plugin',
      version: '1.0.0',
      description: 'Packing list skills.',
      layers: ['skills'],
    })
  );
}

it('lists the installed skill the real catalog loads for the selected scope and name', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'doe-skill-menu-')));
  const cwd = path.join(root, 'project');
  const other = path.join(root, 'other');
  const home = path.join(root, 'user');
  const agentHome = path.join(root, 'agent');
  const dorkHome = path.join(root, 'data');
  const global = path.join(dorkHome, 'plugins/packing');
  const project = path.join(cwd, '.dork/plugins/packing');
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  try {
    await Promise.all([
      mkdir(other),
      install(global),
      install(project),
      skill(
        path.join(global, 'skills/report'),
        'report',
        'Global pack summary.',
        'Global pack body.'
      ),
      skill(
        path.join(project, 'skills/report'),
        'report',
        'Project pack summary.',
        'Project pack body.'
      ),
      skill(
        path.join(project, 'skills/detail'),
        'detail',
        'Project list detail.',
        'Project detail body.'
      ),
      skill(
        path.join(project, 'skills/internal'),
        'internal',
        'Automatically used.',
        'Internal body.',
        'user-invocable: "false"'
      ),
      skill(
        path.join(project, 'skills/explicit'),
        'explicit',
        'Requires explicit activation.',
        'Explicit body.',
        'disable-model-invocation: true'
      ),
      skill(
        path.join(cwd, '.agents/skills/local-guide'),
        'report',
        'Authored summary.',
        'Authored body.'
      ),
      skill(path.join(home, '.agents/skills/personal'), 'personal', 'A user skill.', 'User body.'),
      skill(
        path.join(agentHome, '.agents/skills/home-report'),
        'report',
        'Home summary.',
        'Home report body.'
      ),
      skill(
        path.join(agentHome, '.agents/skills/prepare-notes'),
        'notes',
        'Home notes.',
        'Home notes body.'
      ),
    ]);
    await symlink(
      path.join(project, 'skills/detail'),
      path.join(cwd, '.agents/skills/packing__detail'),
      'junction'
    );
    registerTestHomes([agentHome]);

    const scripted = vi.fn(() =>
      engine(async (request) => {
        const user = request.messages.at(-1);
        expect(user).toMatchObject({ role: 'user', content: '/packing:detail for next week' });
        if (typeof user?.content !== 'string') throw new Error('Expected ordinary text');
        const load = request.tools.find((tool) => tool.name === 'load_skill');
        expect(load).toBeDefined();
        const selected = user.content.split(' ')[0]!.slice(1);
        const loaded = await load!.execute({ name: selected }, request.context);
        expect(loaded.isError).not.toBe(true);
        expect(JSON.stringify(loaded.content)).toContain('Project detail body.');
        const response = { role: 'assistant', content: 'Skill loaded.' };
        request.onEvent({ type: 'text', delta: response.content, scope: request.context.scope });
        await request.onMessage(response);
        return { messages: [response], scope: request.context.scope, stopReason: 'stop' };
      })
    );
    const runtime = makeRuntime({ defaultCwd: cwd, engineFactory: scripted });
    expect(
      (await runtime.getCommands(false, other)).commands.map((entry) => entry.fullCommand)
    ).toEqual(['/packing:report']);
    const { commands } = await runtime.getCommands(false, cwd, agentHome);
    expect(commands).toEqual([
      { command: 'notes', fullCommand: '/notes', description: 'Home notes.' },
      {
        command: 'packing:detail',
        fullCommand: '/packing:detail',
        description: 'Project list detail.',
      },
      {
        command: 'packing:report',
        fullCommand: '/packing:report',
        description: 'Global pack summary.',
      },
      { command: 'report', fullCommand: '/report', description: 'Authored summary.' },
    ]);
    expect(scripted).not.toHaveBeenCalled();
    const { resources } = await assembleDoeResources({ cwd, agentPath: testHome(agentHome) });
    const signal = new AbortController().signal;
    await expect(resources.loadSkill('packing:report', signal)).resolves.toContain(
      'Global pack body.'
    );
    await expect(resources.loadSkill('report', signal)).resolves.toContain('Authored body.');
    await expect(resources.loadSkill('notes', signal)).resolves.toContain('Home notes body.');
    await expect(resources.loadSkill('personal', signal)).resolves.toContain('User body.');
    await expect(resources.loadSkill('packing:explicit', signal)).rejects.toThrow(
      'Skill requires explicit host invocation'
    );

    const sessionId = randomUUID();
    runtime.ensureSession(sessionId, { cwd, permissionMode: 'default' });
    const selected = commands.find((entry) => entry.fullCommand === '/packing:detail');
    expect(selected).toBeDefined();
    const events = await collect(
      runtime.sendMessage(sessionId, selected!.fullCommand + ' for next week', {
        cwd,
        forAgent: agentHome,
      })
    );
    expect(scripted).toHaveBeenCalledOnce();
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events.some((event) => event.type === 'text_delta')).toBe(true);
  } finally {
    clearTestHomes();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { expect, it, vi } from 'vitest';
import { initBoundary } from '../../../../../lib/boundary.js';
import { resolveSessionCwdOrNull } from '../../../../session/resolution/resolve-read-cwd.js';
import { CodexRuntime } from '../../codex-runtime.js';
import { CodexThreadMap } from '../../thread-map.js';
import { ScriptedCodexTransport } from '../fixtures/scripted-transport.js';

const PARENT = '0195bfa1-e000-7000-8000-000000000001';
const FIRST = '0195bfa1-e000-7000-8000-000000000002';
const SECOND = '0195bfa1-e000-7000-8000-000000000003';
const UNTRACKED = '0195bfa1-e000-7000-8000-000000000004';
const OTHER = '0195bfa1-e000-7000-8000-000000000005';
const TIMESTAMP = '2026-01-01T00:00:02.000Z';
const STARTED_AT = Date.parse(TIMESTAMP) - 250;
const COMPLETED_AT = STARTED_AT + 50;

it.each(['legacy', 'paginated'] as const)(
  'shows one card per recorded helper when opening a %s native Codex chat',
  async (mode) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dorkos-codex-native-helpers-')));
    const project = join(root, 'project');
    const codexHome = join(root, 'codex-home');
    const rollouts = join(codexHome, 'sessions');
    const db = createTestDb();
    const threadMap = new CodexThreadMap(db);
    const runtime = new CodexRuntime({
      defaultCwd: project,
      threadMap,
      transport: new ScriptedCodexTransport(() => {
        throw new Error('Reading an imported chat must not start a Codex turn');
      }),
      resolveBinary: async () => null,
    });

    function activity(
      helperId: string,
      kind: 'started' | 'interacted' | 'interrupted' | 'completed',
      parentId = PARENT
    ) {
      const eventId = `${helperId}-${kind}`;
      const helper = { agent_thread_id: helperId, agent_path: '/root/worker', kind };
      // rust-v0.163.0 stores the completed lifecycle item in both modes; legacy
      // history keeps the older event shape for the other activities.
      return {
        type: 'event_msg',
        timestamp: TIMESTAMP,
        payload:
          mode === 'legacy' && kind !== 'completed' && parentId === PARENT
            ? {
                type: 'sub_agent_activity',
                event_id: eventId,
                occurred_at_ms: helperId === UNTRACKED ? 0 : STARTED_AT,
                ...helper,
              }
            : {
                type: 'item_completed',
                thread_id: parentId,
                turn_id: 'turn-1',
                started_at_ms: helperId === FIRST ? STARTED_AT : undefined,
                completed_at_ms: helperId === UNTRACKED ? 0 : COMPLETED_AT,
                item: { type: 'SubAgentActivity', id: eventId, ...helper },
              },
      };
    }

    try {
      await mkdir(project);
      await mkdir(rollouts, { recursive: true });
      await initBoundary(root);
      vi.stubEnv('CODEX_HOME', codexHome);
      vi.stubEnv('DORK_HOME', join(root, 'dork-home'));
      const records = [
        { type: 'session_meta', payload: { id: PARENT, cwd: project, source: 'cli' } },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Check the sample.' }],
          },
        },
        activity(FIRST, 'started'),
        {
          type: 'response_item',
          payload: { type: 'function_call', call_id: 'lookup', name: 'lookup', arguments: '{}' },
        },
        {
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'lookup', output: 'Sample' },
        },
        activity(SECOND, 'started'),
        activity(OTHER, 'completed'),
        activity(UNTRACKED, 'completed'),
        activity(UNTRACKED, 'started'),
        activity(UNTRACKED, 'completed', OTHER),
        activity(FIRST, 'completed'),
        activity(FIRST, 'completed'),
        activity(FIRST, 'started'),
        activity(SECOND, 'interrupted'),
        activity(SECOND, 'interacted'),
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Sample checked.' }],
          },
        },
      ];
      await writeFile(
        join(rollouts, `rollout-2026-01-01T00-00-00-${PARENT}.jsonl`),
        records.map((record) => JSON.stringify(record)).join('\n')
      );
      const cwd = await resolveSessionCwdOrNull(runtime, PARENT, undefined);
      expect(cwd).toBe(project);
      expect(threadMap.getRecord(PARENT)).toBeUndefined();

      const messages = await runtime.getMessageHistory(project, PARENT);
      expect(
        messages.map((message) => message.parts?.[0] ?? message.toolCalls ?? message.content)
      ).toMatchObject([
        'Check the sample.',
        {
          type: 'background_task',
          taskType: 'agent',
          taskId: FIRST,
          description: '/root/worker',
          startedAt: STARTED_AT,
          status: 'complete',
        },
        [{ toolCallId: 'lookup', result: 'Sample', status: 'complete' }],
        {
          type: 'background_task',
          taskId: SECOND,
          description: '/root/worker',
          status: 'stopped',
          startedAt: mode === 'legacy' ? STARTED_AT : COMPLETED_AT,
        },
        {
          type: 'background_task',
          taskId: UNTRACKED,
          status: 'untracked',
          startedAt: Date.parse(TIMESTAMP),
        },
        'Sample checked.',
      ]);
    } finally {
      await runtime.shutdown();
      vi.unstubAllEnvs();
      db.$client.close();
      await rm(root, { recursive: true, force: true });
    }
  }
);

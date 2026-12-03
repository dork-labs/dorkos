import type { query } from '@anthropic-ai/claude-agent-sdk';
import type { Db } from '@dorkos/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { runtimeTurnPermissionConformance } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { randomUUID } from 'node:crypto';
import { expect, type MockedFunction } from 'vitest';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import { ClaudeCodeRuntime } from '../claude-code-runtime.js';
import { sdkSimpleText, wrapSdkQuery } from './sdk-scenarios.js';

function sqliteRuntime(
  databases: Set<Db>,
  ...args: ConstructorParameters<typeof ClaudeCodeRuntime>
) {
  const runtime = new ClaudeCodeRuntime(...args);
  const owner = new RuntimeRegistry();
  const db = createTestDb();
  owner.setDb(db);
  databases.add(db);
  runtime.setSessionSettings(owner);
  return { runtime, owner };
}

/** App-backed conformance launches use a genuine private owner, as startup does. */
export function composeClaudeConformanceRuntime(
  databases: Set<Db>,
  ...args: ConstructorParameters<typeof ClaudeCodeRuntime>
): ClaudeCodeRuntime {
  const { runtime, owner } = sqliteRuntime(databases, ...args);
  const configureSettings = runtime.setSessionSettings.bind(runtime);
  // The shared alias test installs a recording port; retain this fixture's actual
  // SQLite launch owner and native guard while forwarding its settings observations.
  runtime.setSessionSettings = (port) => {
    const composedPort = {
      getSessionSettings: port.getSessionSettings.bind(port),
      saveSessionSettings: port.saveSessionSettings.bind(port),
      rekeySessionSettings: async (from: string, to: string, sdkOwner?: () => boolean) => {
        await owner.rekeySessionSettings(from, to, sdkOwner);
        await port.rekeySessionSettings(from, to);
      },
      requiredLaunches: () => owner.requiredLaunches(),
    };
    configureSettings(composedPort);
  };
  return runtime;
}

/** Register the three-turn saved-mode case on the suite's isolated SDK and owner. */
export function registerClaudeTurnPermissionConformance(
  databases: Set<Db>,
  mockedQuery: MockedFunction<typeof query>
): void {
  runtimeTurnPermissionConformance('Claude Code', async () => {
    const cwd = '/projects/conformance';
    const { runtime, owner } = sqliteRuntime(databases, '/tmp/dorkos-conformance', cwd);
    const sessionId = randomUUID();
    await runtime.updateSession(sessionId, { permissionMode: 'acceptEdits' });
    mockedQuery.mockImplementation(
      () =>
        wrapSdkQuery(sdkSimpleText('The fixture replied.', sessionId)) as unknown as ReturnType<
          typeof query
        >
    );

    return {
      sessionId,
      savedMode: 'acceptEdits',
      ordinary: 'acceptEdits',
      held: 'default',
      readSavedMode: (id) => owner.storedPermissionModeOf(id),
      sendTurn: async (id, options) => {
        const previousCount = mockedQuery.mock.calls.length;
        const events: StreamEvent[] = [];
        for await (const event of runtime.sendMessage(id, 'Check the fixture reply', {
          cwd,
          ...options,
        })) {
          events.push(event);
        }
        expect(mockedQuery).toHaveBeenCalledTimes(previousCount + 1);
        const launch = mockedQuery.mock.lastCall?.[0].options;
        if (previousCount === 0) {
          expect(launch?.sessionId).toBe(id);
          expect(launch?.resume).toBeUndefined();
        } else {
          expect(launch?.resume).toBe(id);
        }
        return { events, boundary: launch?.permissionMode };
      },
    };
  });
}

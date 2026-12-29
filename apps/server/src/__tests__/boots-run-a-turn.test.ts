/**
 * Each way DorkOS boots, started for real, runs a turn (C23b part 4). What a boot forgets to hand
 * its turn code shows here as a turn that never ends, not only as an empty slot.
 *
 * The full server is the third way: `http/__tests__/contract/session-groups.contract.test.ts`
 * boots `src/index.ts` in a process of its own and reads the answer its turn gave.
 *
 * Every case starts from a fresh module graph, so nothing the test setup filled in counts.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { ulid } from 'ulidx';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { resolveCeilingLevel } from '@dorkos/shared/permission-semantics';
import { wireOriginOf, type TurnOrigin, type TurnStartRequest } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import { itColdStart } from './cold-start.js';
import './setup/reaches-a-turn.js';

let root: string;
let home: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'boots-run-a-turn-')));
  home = path.join(root, 'agents', 'tide-reader');
  mkdirSync(home, { recursive: true });
  vi.stubEnv('HOME', path.join(root, 'home'));
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'home', '.claude'));
  vi.stubEnv('DORKOS_BOUNDARY', root);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  rmSync(root, { recursive: true, force: true });
});

describe('a boot runs a turn', () => {
  itColdStart('harness-boot.ts', async () => {
    const { bootInProcessTestServer } = await import('../harness-boot.js');
    const booted = await bootInProcessTestServer(path.join(root, 'dork'));
    const http = createServer(booted.listener);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    try {
      const chat = crypto.randomUUID();
      const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/sessions/${chat}/messages`;
      const sent = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'hello', create: true, cwd: home }),
      });
      expect(sent.status).toBe(202);
      await vi.waitFor(
        async () => {
          const { messages } = (await (await fetch(url)).json()) as {
            messages: { role: string; content: string }[];
          };
          expect(messages).toContainEqual(
            expect.objectContaining({ role: 'assistant', content: 'Echo: hello' })
          );
        },
        { timeout: 15_000, interval: 50 }
      );
    } finally {
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
      booted.dispose();
    }
  });

  itColdStart('computer-entry.ts, at the level its home sent for the run', async () => {
    const { startComputer } = await import('../computer-entry.js');
    const { createSpaceDouble } = await import('../startup/compose/__tests__/space-double.js');
    const { FakeAgentRuntime } = await import('@dorkos/test-utils');
    const { setTurnRulesAttach } =
      await import('../services/core/runtime-seam/attach-turn-rules.js');
    const { holdTurnRulesForRun } =
      await import('../services/session/turn-port/turn-rules/holder.js');
    const { buildTurnRules, TURN_RULES_LEASE_MS } =
      await import('../services/core/turn-power/turn-rules/builder.js');
    const id = ulid();
    const double = createSpaceDouble({ id, name: 'tide-reader', home });
    const inner = new FakeAgentRuntime('test-mode').withScenarios([
      async function* (): AsyncGenerator<StreamEvent> {
        yield { type: 'text_delta', data: { text: 'done here' } };
        yield { type: 'done', data: {} };
      },
    ]);
    inner.getInternalSessionId.mockReturnValue(undefined);
    const entry = await startComputer({
      home: 'in-process',
      ports: double.ports,
      dorkHome: path.join(root, 'dork'),
      port: 0,
      runtimes: [inner],
      onRefused: 'throw',
    });
    // The home's rules object, which will arrive over the wire (W20): stricter than the send.
    setTurnRulesAttach(({ computerId, sessionId, runId }) =>
      holdTurnRulesForRun(
        buildTurnRules({
          computerId,
          sessionId,
          chatIds: [sessionId],
          runId,
          permissionCeiling: { asks: 'always', reach: 'read' },
        }),
        TURN_RULES_LEASE_MS
      )
    );
    try {
      const origin: TurnOrigin = { kind: 'session-relay', newChat: true };
      const turn = {
        runId: ulid(),
        attempt: 1,
        sessionId: crypto.randomUUID(),
        content: 'read the tide table',
        tier: 'owner',
        origin,
        wireOrigin: wireOriginOf(origin),
        cwd: home,
        agentId: id,
        permissionCeiling: { asks: 'when-risky', reach: 'edit' },
      } as TurnStartRequest;
      expect(await entry.turns.start(turn)).toEqual({ accepted: true });
      expect(await double.turnEnded(turn.runId)).toMatchObject({ runId: turn.runId });
      expect(inner.sendMessage).toHaveBeenCalledTimes(1);
      const opts = inner.sendMessage.mock.calls[0]![2] as MessageOpts;
      expect(
        resolveCeilingLevel(inner.getCapabilities().permissionModes, opts.permissionCeiling!)
      ).toEqual({ asks: 'always', reach: 'read' });
    } finally {
      await entry.stop();
    }
  });
});

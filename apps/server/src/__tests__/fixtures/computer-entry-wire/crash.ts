/**
 * D20's other process: the real computer entry, linked to a home in this
 * process, takes one run and kills itself (SIGKILL) at the point named in
 * `CRASH_AT`. Its runtime writes `words` the moment it is handed the turn's words.
 *
 * - `turn-start`: as the turn starts, before its `started` fact is written.
 * - `words`: as the runtime gets the words. `HANDSHAKE` says whether that
 *   runtime answers the dispatch handshake first, as Claude Code does.
 *
 * @module __tests__/fixtures/computer-entry-wire/crash
 */
import { createPrivateKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { startComputer } from '../../../computer-entry.js';
import { TestModeRuntime } from '../../../services/runtimes/test-mode/test-mode-runtime.js';
import { onProjectorStatusChange } from '../../../services/session/session-state-projector.js';
import { AGENT } from '../../../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { createSpaceDouble } from '../../../startup/compose/__tests__/space-double.js';
import { TestHome } from './home.js';

const { CRASH_ROOT: root, CRASH_RUN: runId, CRASH_AT: at, HANDSHAKE } = process.env;
if (!root || !runId || !at) throw new Error('The crash fixture needs its folder, run and point.');
const agentHome = join(root, 'agents', 'tide-reader');
const die = () => process.kill(process.pid, 'SIGKILL');

const runtime = new TestModeRuntime();
if (HANDSHAKE) Object.assign(runtime, { switchWhenReady: () => false });
runtime.sendMessage = async function* (_sessionId: string, words: string, opts?: MessageOpts) {
  await opts?.dispatchHold?.proceed();
  writeFileSync(join(root, 'words'), words);
  die();
  yield* [];
};
if (at === 'turn-start') {
  onProjectorStatusChange((update) => {
    if (update.status.lifecycle === 'streaming') die();
  });
}

const dorkHome = join(root, 'dork');
// It answers no fact, or a quick answer would take the row off the disk before the crash.
const home = new TestHome(createPrivateKey(readFileSync(join(root, 'home.pem'))), dorkHome, true);
await home.pin();
const { agents, agentFacts, spaceTurns, turnStartHooks } = createSpaceDouble({
  id: AGENT,
  name: 'tide-reader',
  home: agentHome,
}).ports;
await startComputer({
  home: 'wire',
  wire: { connect: home.connect, agentPorts: { agents, agentFacts, spaceTurns, turnStartHooks } },
  dorkHome,
  port: 0,
  runtimes: [runtime],
  onRefused: 'throw',
});
while (!home.status()) await new Promise((resolve) => setTimeout(resolve, 5));
await home.syncAgent();
await home.leased();
await home.putCopy(runId);
process.stdout.write(`answered ${JSON.stringify(await home.start(runId, agentHome))}\n`);
setInterval(() => undefined, 60_000);

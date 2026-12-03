import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';
import { openFixtureOwner, startFixtureObserver } from './windows-vitest-owner.mjs';

for (const firstRole of ['main', 'scope']) {
  test(
    `observes ${firstRole} closure while the other fixture owner stays open`,
    { timeout: 5_000 },
    async () => {
      const endpointId = 'ab'.repeat(16);
      const ids = { endpointId, pid: process.pid, parentPid: process.ppid };
      const events = [];
      const observer = await startFixtureObserver((event) => events.push(event));
      const mainSignal = new globalThis.AbortController();
      const scopeSignal = new globalThis.AbortController();
      try {
        const main = openFixtureOwner(observer.port, endpointId, 'main', mainSignal.signal);
        assert.equal(await main.ready, true);
        const scope = openFixtureOwner(observer.port, endpointId, 'scope', scopeSignal.signal);
        assert.equal(await scope.ready, true);
        await main.scopeConnected;
        const owners = { main, scope };
        const secondRole = firstRole === 'main' ? 'scope' : 'main';
        await owners[firstRole].close();
        if (firstRole === 'scope') await main.scopeEnded;
        else await assert.rejects(main.scopeEnded, /before observing the scope close/);
        assert.deepEqual(events, [
          { kind: 'connected', role: 'main', ...ids },
          { kind: 'connected', role: 'scope', ...ids },
          { kind: 'closed', role: firstRole, ...ids },
        ]);
        await owners[secondRole].close();
        assert.deepEqual(events.at(-1), { kind: 'closed', role: secondRole, ...ids });
      } finally {
        mainSignal.abort();
        scopeSignal.abort();
        await observer.close();
      }
    }
  );
}

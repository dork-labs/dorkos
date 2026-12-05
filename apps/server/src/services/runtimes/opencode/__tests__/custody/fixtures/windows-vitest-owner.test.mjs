import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';
import { checkOwnerEvents, stopHeldMain } from './run-windows-vitest-proof.mjs';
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

test('scope reuse needs both close receipts and a different endpoint on the same live worker', () => {
  const mainPid = 101;
  function pair(endpointId, pid = 102) {
    const main = { endpointId, pid: mainPid, role: 'main', kind: 'connected' };
    const worker = { endpointId, pid, parentPid: mainPid, role: 'scope', kind: 'connected' };
    return [
      main,
      worker,
      { ...worker, kind: 'closed', mainAlive: true },
      { ...main, kind: 'closed' },
    ];
  }
  const first = pair('ab'.repeat(16));
  const next = pair('cd'.repeat(16));
  const check = (second) => checkOwnerEvents('scope', [...first, ...second], mainPid);
  check(next);
  assert.throws(() => check([]));
  assert.throws(() => check(first));
  assert.throws(() => check(pair(next[0].endpointId, 103)));
  assert.throws(() => check([next[0], next[1], next[3], next[2]]));
  assert.throws(() => check([next[0], next[1], { ...next[2], mainAlive: false }, next[3]]));
  // A watch rerun can replace the worker, but it must keep the same main.
  const replacement = pair(next[0].endpointId, 103);
  checkOwnerEvents('watch', [...first, ...replacement], mainPid);
  replacement[1].parentPid++;
  assert.throws(() => checkOwnerEvents('watch', [...first, ...replacement], mainPid));
  checkOwnerEvents('main', [first[0], first[1], first[3], first[2]], mainPid);
  assert.throws(() => checkOwnerEvents('main', first, mainPid));
});

function heldMain(t, lead = 1, admitFor = 15_000) {
  const clock = { now: 100_000 };
  t.mock.method(Date, 'now', () => clock.now);
  const main = { kind: 'connected', endpointId: 'ab'.repeat(16), role: 'main', pid: 101 };
  const scope = { ...main, role: 'scope', parentPid: main.pid, pid: 102 };
  const observation = {
    events: [main, scope],
    workerHeld: { ...scope, stopAt: clock.now + lead + 12_000 },
    workerHandle: { pid: scope.pid, architecture: process.arch },
  };
  const kill = t.mock.fn(() => true);
  const runner = { child: { pid: main.pid, kill }, exit: () => undefined };
  const observer = {
    log: { stdout: `held ${scope.pid} ${process.arch}\n` },
    exit: () => undefined,
  };
  const pending = stopHeldMain(observation, runner, observer, clock.now + admitFor);
  return { clock, scope, observation, observer, kill, pending };
}

test('rechecks a worker clock one millisecond ahead without extending its hold', async (t) => {
  const { clock, scope, observation, kill, pending } = heldMain(t);
  assert.equal(kill.mock.callCount(), 0);
  clock.now += 25;
  assert.equal(await pending, scope);
  assert.equal(kill.mock.callCount(), 1);
  assert.equal(observation.workerHeld.stopAt, 112_001);
});

test('stops an aligned main synchronously while both owners are live', async (t) => {
  const { kill, pending } = heldMain(t, 0);
  assert.equal(kill.mock.callCount(), 1);
  await pending;
});

for (const [name, change, expected] of [
  [
    'scope closed first',
    ({ observation, scope }) => observation.events.push({ ...scope, kind: 'closed' }),
    /Both owners/,
  ],
  [
    'main owner lost',
    ({ observation }) => observation.events.push({ ...observation.events[0], kind: 'closed' }),
    /Both owners/,
  ],
  [
    'worker exited first',
    ({ observer }) => {
      observer.log.stdout += 'terminal 102 0\n';
    },
    /worker ended before main/,
  ],
  [
    'retained handle missing',
    ({ observer }) => {
      observer.log.stdout = '';
    },
    /Missing live worker handle/,
  ],
  [
    'deadline elapsed',
    ({ clock, observation }) => {
      clock.now = observation.workerHeld.stopAt;
    },
    /expired/,
  ],
  [
    'clock still behind',
    ({ clock }) => {
      clock.now -= 25;
    },
    /has not begun/,
  ],
]) {
  test(`rejects the clock recheck when ${name}`, async (t) => {
    const fixture = heldMain(t);
    fixture.clock.now += 25;
    change(fixture);
    await assert.rejects(fixture.pending, expected);
    assert.equal(fixture.kill.mock.callCount(), 0);
    assert.equal(fixture.observation.holdTiming.receivedAt, 100_000);
  });
}

test('does not wait out a larger clock lead', async (t) => {
  const { clock, kill, pending } = heldMain(t, 26);
  clock.now += 26;
  await assert.rejects(pending, /more than one poll/);
  assert.equal(kill.mock.callCount(), 0);
});

test('does not spend a poll beyond the original admission deadline', async (t) => {
  const { kill, pending } = heldMain(t, 1, 24);
  await assert.rejects(pending, /No time to recheck/);
  assert.equal(kill.mock.callCount(), 0);
});

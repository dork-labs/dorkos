/* global require, process, performance, console, setTimeout, __filename */
// Temporary Windows probe for DOR-5802. Never merged.
// usage: node probe.cjs <scenario> <seconds>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const now = () => performance.timeOrigin + performance.now();
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(sleeper, 0, 0, ms);
const code = (fn) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return e.code || String(e);
  }
};

if (process.argv[2] === 'reader') {
  // Poll the target. Record each unbroken stretch of failures with its times.
  const [, , , target, stop, out, holdMs] = process.argv;
  const gaps = [];
  let gap;
  let samples = 0;
  for (let i = 0; ; i++) {
    try {
      if (Number(holdMs)) {
        const fd = fs.openSync(target, 'r');
        sleep(Number(holdMs));
        fs.closeSync(fd);
      } else fs.readFileSync(target);
      samples++;
      gap = undefined;
    } catch (e) {
      const c = e.code || String(e);
      if (!gap) gaps.push((gap = { start: now(), end: 0, codes: {} }));
      gap.end = now();
      gap.codes[c] = (gap.codes[c] || 0) + 1;
    }
    if (i % 64 === 0 && fs.existsSync(stop)) break;
  }
  fs.writeFileSync(out, JSON.stringify({ samples, gaps }));
  process.exit(0);
}

const [, , scenario, secondsArg] = process.argv;
const seconds = Number(secondsArg);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'probe-')));
const target = path.join(dir, 'hooks.json');
const stop = path.join(dir, 'stop');
const A = 'A'.repeat(256 * 1024);
const B = 'B'.repeat(260 * 1024);
fs.writeFileSync(target, A);

const look = (tmp) => ({
  listed: fs.readdirSync(dir).includes('hooks.json'),
  stat: code(() => fs.statSync(target)),
  open: code(() => fs.closeSync(fs.openSync(target, 'r'))),
  tmpListed: fs.readdirSync(dir).includes(path.basename(tmp)),
});

// Same retry as writeFileAtomic, recording every failed attempt.
let seq = 0;
const episodes = [];
const slow = [];
function replace(content) {
  const tmp = path.join(dir, `.hooks.json.${process.pid}.${seq++}.dorkos-tmp`);
  fs.writeFileSync(tmp, content);
  let episode;
  for (let attempt = 0; ; attempt++) {
    const t0 = now();
    try {
      fs.renameSync(tmp, target);
      if (now() - t0 > 50) slow.push({ ms: now() - t0, at: t0 });
      if (episode) episode.landedAfter = now() - episode.start;
      return true;
    } catch (e) {
      const t1 = now();
      if (!episode) episodes.push((episode = { start: t0, attempts: [] }));
      episode.attempts.push({ code: e.code, tookMs: +(t1 - t0).toFixed(2), ...look(tmp) });
      if (e.code !== 'EPERM' || attempt >= 64) {
        episode.gaveUp = true;
        fs.rmSync(tmp, { force: true });
        episode.afterGivingUp = look(tmp);
        return false;
      }
      sleep(16);
    }
  }
}

const summarize = (e) => {
  const shapes = {};
  for (const a of e.attempts) {
    const k = `${a.code} listed=${a.listed} stat=${a.stat} open=${a.open} tmp=${a.tmpListed}`;
    shapes[k] = (shapes[k] || 0) + 1;
  }
  return {
    start: e.start,
    landedAfter: e.landedAfter,
    gaveUp: e.gaveUp,
    after: e.afterGivingUp,
    shapes,
  };
};

(async () => {
  console.log(`== ${scenario} node ${process.version} uv ${process.versions.uv} ${os.release()}`);
  if (scenario === 'held') {
    // One node handle held open (share read/write/delete), rename over it.
    const fd = fs.openSync(target, 'r');
    console.log('first replace landed:', replace(B), JSON.stringify(look('x')));
    console.log('second replace landed:', replace(A), JSON.stringify(look('x')));
    fs.closeSync(fd);
    console.log('after close:', JSON.stringify(look('x')));
    console.log(JSON.stringify(episodes.map(summarize), null, 1));
    return;
  }
  if (scenario.startsWith('share-')) {
    // A program that holds the file with a narrower share mode, for longer than the budget.
    const share = {
      'share-read': 'Read',
      'share-none': 'None',
      'share-delete': 'ReadWrite, Delete',
    }[scenario];
    const ready = path.join(dir, 'ready');
    const ps = spawn(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `$f=[IO.File]::Open('${target}','Open','Read','${share}'); Set-Content '${ready}' x; while(!(Test-Path '${stop}')){Start-Sleep -Milliseconds 50}; $f.Close()`,
      ],
      { stdio: 'inherit' }
    );
    const closed = new Promise((r) => ps.on('close', r));
    while (!fs.existsSync(ready)) sleep(20);
    console.log('replace landed:', replace(B));
    console.log('while held:', JSON.stringify(look('x')));
    fs.writeFileSync(stop, 'x');
    await closed;
    console.log(
      'after release:',
      JSON.stringify(look('x')),
      'bytes',
      code(() => console.log(fs.readFileSync(target).length))
    );
    console.log(JSON.stringify(episodes.map(summarize), null, 1));
    return;
  }
  const readers = { race1: 1, race4: 4, hold5: 3 }[scenario];
  const hold = scenario === 'hold5' ? 5 : 0;
  const kids = [];
  for (let i = 0; i < readers; i++) {
    const out = path.join(dir, `out${i}`);
    const c = spawn(process.execPath, [__filename, 'reader', target, stop, out, String(hold)], {
      stdio: 'inherit',
    });
    kids.push({ out, done: new Promise((r) => c.on('close', r)) });
  }
  await new Promise((r) => setTimeout(r, 500));
  const end = Date.now() + seconds * 1000;
  let writes = 0;
  let lost = 0;
  while (Date.now() < end) {
    writes++;
    if (!replace(writes % 2 ? B : A)) {
      lost++;
      if (!fs.existsSync(target)) fs.writeFileSync(target, A); // keep the run going
    }
  }
  const finalState = look('x');
  fs.writeFileSync(stop, 'x');
  await Promise.all(kids.map((k) => k.done));
  const reports = kids.map((k) => JSON.parse(fs.readFileSync(k.out, 'utf8')));
  const codes = {};
  const gaps = reports.flatMap((r) => r.gaps).map((g) => ({ ...g, ms: g.end - g.start }));
  for (const g of gaps)
    for (const [c, n] of Object.entries(g.codes)) codes[c] = (codes[c] || 0) + n;
  const missing = gaps.filter((g) => g.codes.ENOENT).sort((a, b) => b.ms - a.ms);
  console.log(
    JSON.stringify(
      {
        writes,
        gaveUp: lost,
        samples: reports.map((r) => r.samples),
        readerCodes: codes,
        readerGaps: gaps.length,
        enoentGaps: missing.length,
        writesWithARetry: episodes.length,
        slowRenames: slow.slice(0, 5),
        finalState,
      },
      null,
      1
    )
  );
  const merged = {};
  for (const e of episodes)
    for (const [k, n] of Object.entries(summarize(e).shapes)) merged[k] = (merged[k] || 0) + n;
  console.log('what the writer saw after each failed rename:', JSON.stringify(merged, null, 1));
  for (const g of missing.slice(0, 4)) {
    const near = episodes.filter(
      (e) => e.start < g.end + 50 && e.start + (e.landedAfter || 1100) > g.start - 50
    );
    console.log(
      'GAP',
      JSON.stringify({ ms: g.ms, codes: g.codes, start: g.start }),
      'writer then:',
      JSON.stringify(near.slice(0, 3).map(summarize))
    );
  }
  console.log(
    'gave up:',
    JSON.stringify(
      episodes
        .filter((e) => e.gaveUp)
        .slice(0, 3)
        .map(summarize)
    )
  );
})();

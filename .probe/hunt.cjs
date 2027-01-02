/* global require, process, performance, console, __filename */
// Temporary Windows probe for DOR-5802. Never merged.
// Same file calls as writeFileAtomic and its AP-10 reader, at full speed, many
// pairs at once. Extra looks at the disk happen only once a gap is suspected.
// usage: node hunt.cjs <pairs> <burners> <seconds>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const now = () => performance.timeOrigin + performance.now();
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(sleeper, 0, 0, ms);
const role = process.argv[2];

function reader(target, stop, out) {
  const gaps = [];
  const codes = {};
  let gap;
  let samples = 0;
  for (let i = 1; ; i++) {
    try {
      fs.readFileSync(target);
      samples++;
      gap = undefined;
    } catch (e) {
      const c = e.code || String(e);
      codes[c] = (codes[c] || 0) + 1;
      if (!gap) gaps.push((gap = { start: now(), end: 0, codes: {}, syscall: e.syscall }));
      gap.end = now();
      gap.codes[c] = (gap.codes[c] || 0) + 1;
    }
    if (i % 64 === 0 && fs.existsSync(stop)) break;
  }
  fs.writeFileSync(out, JSON.stringify({ samples, codes, gaps }));
}

function writer(seconds) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hunt-')));
  const target = path.join(dir, 'hooks.json');
  const stop = path.join(dir, 'stop');
  const out = path.join(dir, 'out');
  const A = 'A'.repeat(256 * 1024);
  const B = 'B'.repeat(260 * 1024);
  fs.writeFileSync(target, A);
  const child = spawn(process.execPath, [__filename, 'reader', target, stop, out], {
    stdio: 'inherit',
  });
  sleep(300);
  const tryCode = (fn) => {
    try {
      fn();
      return 'ok';
    } catch (e) {
      return e.code;
    }
  };
  const episodes = [];
  let writes = 0;
  let retries = 0;
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    writes++;
    const tmp = path.join(dir, `.hooks.json.${process.pid}.${writes}.dorkos-tmp`);
    fs.writeFileSync(tmp, writes % 2 ? B : A);
    let mode;
    const modeCode = tryCode(() => (mode = fs.statSync(target).mode & 0o777));
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    const ep = { write: writes, start: now(), modeCode, attempts: [] };
    for (let attempt = 0; ; attempt++) {
      const t0 = now();
      try {
        fs.renameSync(tmp, target);
        ep.landed = now();
        break;
      } catch (e) {
        retries++;
        const a = { at: +(t0 - ep.start).toFixed(1), took: +(now() - t0).toFixed(2), code: e.code };
        // One cheap look; a full one only when the target is not there.
        a.stat = tryCode(() => fs.statSync(target));
        if (a.stat !== 'ok') {
          a.list = fs.readdirSync(dir);
          a.tmpOpen = tryCode(() => fs.closeSync(fs.openSync(tmp, 'r+')));
        }
        ep.attempts.push(a);
        if (e.code !== 'EPERM' || attempt >= 64) {
          ep.gaveUp = now();
          ep.targetAfter = tryCode(() => fs.statSync(target));
          fs.rmSync(tmp, { force: true });
          ep.targetAfterCleanup = tryCode(() => fs.statSync(target));
          ep.listAfterCleanup = fs.readdirSync(dir);
          break;
        }
        sleep(16);
      }
    }
    // Keep only the writes a reader gap could line up with.
    episodes.push(ep);
    if (episodes.length > 200000) episodes.shift();
    if (ep.gaveUp && ep.targetAfterCleanup !== 'ok') fs.writeFileSync(target, A);
  }
  fs.writeFileSync(stop, 'x');
  child.on('close', () => {
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    const gaps = r.gaps.map((g) => ({ ...g, ms: +(g.end - g.start).toFixed(1) }));
    const sawMissing = episodes.filter(
      (e) => e.modeCode !== 'ok' || e.attempts.some((a) => a.stat !== 'ok')
    );
    console.log(
      JSON.stringify({
        writes,
        retries,
        samples: r.samples,
        codes: r.codes,
        gaps: gaps.length,
        gaveUp: episodes.filter((e) => e.gaveUp).length,
        lostForGood: episodes.filter((e) => e.gaveUp && e.targetAfterCleanup !== 'ok').length,
        writerSawMissing: sawMissing.length,
      })
    );
    const trim = (e) => ({
      ...e,
      attempts:
        e.attempts.length > 8
          ? [...e.attempts.slice(0, 4), `... ${e.attempts.length} in all`, ...e.attempts.slice(-3)]
          : e.attempts,
    });
    for (const g of gaps.sort((a, b) => b.ms - a.ms).slice(0, 3)) {
      console.log('GAP ' + JSON.stringify(g));
      for (const e of episodes
        .filter((e) => (e.landed || e.gaveUp) > g.start - 15 && e.start < g.end + 15)
        .slice(0, 4))
        console.log('  WRITE ' + JSON.stringify(trim(e)));
    }
    for (const e of sawMissing.slice(0, 2)) console.log('SAWMISSING ' + JSON.stringify(trim(e)));
  });
}

if (role === 'reader') reader(...process.argv.slice(3));
else if (role === 'writer') writer(Number(process.argv[3]));
else if (role === 'burn') {
  const until = Date.now() + Number(process.argv[3]) * 1000;
  while (Date.now() < until);
} else {
  const [pairs, burners, seconds] = process.argv.slice(2).map(Number);
  console.log(
    `== pairs ${pairs} burners ${burners} ${seconds}s node ${process.version} ${os.release()} cpus ${os.cpus().length}`
  );
  for (let i = 0; i < pairs; i++)
    spawn(process.execPath, [__filename, 'writer', String(seconds)], { stdio: 'inherit' });
  for (let i = 0; i < burners; i++)
    spawn(process.execPath, [__filename, 'burn', String(seconds)], { stdio: 'inherit' });
}

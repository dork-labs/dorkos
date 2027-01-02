/* global require, process, performance, console, Buffer, setTimeout, __filename */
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
      if (process.env.FAST) fs.statSync(target);
      else fs.readFileSync(target);
      samples++;
      gap = undefined;
    } catch (e) {
      const c = e.code || String(e);
      codes[c] = (codes[c] || 0) + 1;
      if (!gap) gaps.push((gap = { start: now(), end: 0, codes: {}, syscall: e.syscall }));
      if (gap.looks === undefined) gap.looks = [];
      if (c === 'ENOENT' && gap.looks.length < 3) {
        // While the target is missing: is the writer's temp file still listed?
        const names = fs.readdirSync(path.dirname(target));
        let still = 'ENOENT';
        try {
          fs.statSync(target);
          still = 'back';
        } catch {
          // still missing
        }
        gap.looks.push(
          `target=${names.includes('hooks.json')} temp=${names.some((n) => n.endsWith('.dorkos-tmp'))} then=${still}`
        );
      }
      gap.end = now();
      gap.codes[c] = (gap.codes[c] || 0) + 1;
    }
    if (i % 64 === 0 && fs.existsSync(stop)) break;
  }
  fs.writeFileSync(out, JSON.stringify({ samples, codes, gaps }));
}

// How the temp file goes over the target. 'node' is what ships today.
function renamer(how) {
  if (how === 'node') return (a, b) => fs.renameSync(a, b);
  if (how === 'high') {
    const P = os.constants.priority;
    return (a, b) => {
      os.setPriority(0, P.PRIORITY_HIGH);
      try {
        fs.renameSync(a, b);
      } finally {
        os.setPriority(0, P.PRIORITY_NORMAL);
      }
    };
  }
  const koffi = require('koffi');
  const k = koffi.load('kernel32.dll');
  const GetLastError = k.func('uint32 __stdcall GetLastError()');
  const fail = (w) => {
    const n = GetLastError();
    throw Object.assign(new Error(`${w} ${n}`), { code: n === 5 ? 'EPERM' : `WIN${n}` });
  };
  if (how === 'replacefile') {
    const ReplaceFileW = k.func(
      'int __stdcall ReplaceFileW(str16, str16, str16, uint32, void*, void*)'
    );
    return (a, b) => ReplaceFileW(b, a, null, 0, null, null) || fail('ReplaceFileW');
  }
  const CreateFileW = k.func(
    'intptr __stdcall CreateFileW(str16, uint32, uint32, void*, uint32, uint32, void*)'
  );
  const CloseHandle = k.func('int __stdcall CloseHandle(intptr)');
  const SetInfo = k.func('int __stdcall SetFileInformationByHandle(intptr, int, void*, uint32)');
  return (a, b) => {
    const h = CreateFileW(a, 0x110000, 7, null, 3, 0x02200000, null);
    if (Number(h) === -1) fail('CreateFileW');
    const name = Buffer.from(b, 'utf16le');
    const info = Buffer.alloc(20 + name.length + 4);
    info.writeUInt32LE(how === 'posix' ? 3 : 1, 0); // REPLACE_IF_EXISTS | POSIX_SEMANTICS
    info.writeUInt32LE(name.length, 16);
    name.copy(info, 20);
    try {
      if (!SetInfo(h, 22, info, info.length)) fail('SetFileInformationByHandle');
    } finally {
      CloseHandle(h);
    }
  };
}

function writer(seconds, how) {
  const rename = renamer(how);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hunt-')));
  const target = path.join(dir, 'hooks.json');
  const stop = path.join(dir, 'stop');
  const out = path.join(dir, 'out');
  const A = 'A'.repeat(process.env.FAST ? 64 : 256 * 1024);
  const B = 'B'.repeat(process.env.FAST ? 80 : 260 * 1024);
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
        rename(tmp, target);
        ep.took = +(now() - t0).toFixed(2);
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
    if (ep.took > 2 || ep.attempts.length || modeCode !== 'ok') episodes.push(ep);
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
        missingGaps: gaps.filter((g) => g.codes.ENOENT).length,
        missingMs: gaps
          .filter((g) => g.codes.ENOENT)
          .map((g) => g.ms)
          .sort((a, b) => b - a)
          .slice(0, 8),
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
    for (const g of gaps
      .filter((g) => g.codes.ENOENT)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 3)) {
      console.log('GAP ' + JSON.stringify(g));
      for (const e of episodes
        .filter((e) => (e.landed || e.gaveUp) > g.start && e.start < g.end)
        .slice(0, 4))
        console.log('  WRITE ' + JSON.stringify(trim(e)));
    }
    for (const e of sawMissing.slice(0, 2)) console.log('SAWMISSING ' + JSON.stringify(trim(e)));
  });
}

if (role === 'reader') reader(...process.argv.slice(3));
else if (role === 'writer') writer(Number(process.argv[3]), process.argv[4]);
else if (role === 'kill') {
  // Kill a writer at a random moment, over and over: is the target ever gone afterwards?
  (async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kill-')));
    const target = path.join(dir, 'hooks.json');
    fs.writeFileSync(target, 'A');
    const src = `const fs=require('fs');for(let i=0;;i++){const t=process.argv[1]+'.'+process.pid+'.'+i+'.dorkos-tmp';fs.writeFileSync(t,'B');try{fs.renameSync(t,process.argv[1])}catch{}}`;
    const end = Date.now() + Number(process.argv[3]) * 1000;
    let kills = 0;
    let gone = 0;
    while (Date.now() < end) {
      await Promise.all(
        [0, 1, 2, 3].map(async (n) => {
          const t = `${target}${n}`;
          fs.writeFileSync(t, 'A');
          const c = spawn(process.execPath, ['-e', src, t]);
          await new Promise((ok) => setTimeout(ok, 150 + Math.random() * 100));
          const exited = new Promise((ok) => c.on('close', ok));
          c.kill('SIGKILL');
          await exited;
          kills++;
          if (!fs.existsSync(t)) gone++;
        })
      );
    }
    console.log('KILLS ' + JSON.stringify({ kills, targetGoneAfterKill: gone }));
  })();
} else if (role === 'burn') {
  const until = Date.now() + Number(process.argv[3]) * 1000;
  while (Date.now() < until) {
    const spin = now() + 8;
    while (now() < spin);
    sleep(1 + Math.random() * 4);
  }
} else {
  const [pairs, burners, seconds] = process.argv.slice(2, 5).map(Number);
  const how = process.argv[5];
  console.log(
    `== pairs ${pairs} burners ${burners} ${seconds}s node ${process.version} ${os.release()} cpus ${os.cpus().length}`
  );
  for (let i = 0; i < pairs; i++)
    spawn(process.execPath, [__filename, 'writer', String(seconds), how], { stdio: 'inherit' });
  for (let i = 0; i < burners; i++)
    spawn(process.execPath, [__filename, 'burn', String(seconds)], { stdio: 'inherit' });
}

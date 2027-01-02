/* global process, performance, console, setTimeout */
// Temporary Windows proof for DOR-5802. Never merged.
// The SHIPPED writer and reader, at full speed. Each sample is a plain read; one
// that finds no file reads again through the swap reader, and both are counted.
// usage: node soak.mjs <sync|async> <pairs> <burners> <seconds>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic as writeSync } from '../packages/harness/dist/apply/atomic-write.js';
import { writeFileAtomic as writeAsync } from '../packages/shared/dist/atomic-write.js';
import {
  readFileThroughSwap,
  readFileThroughSwapSync,
  renameOverSync,
} from '../packages/shared/dist/file-swap.js';

const self = fileURLToPath(import.meta.url);
const A = 'A'.repeat(64);
const B = 'B'.repeat(80);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const [role, ...args] = process.argv.slice(2);

async function reader(target, stop, out, turn) {
  const r = { samples: 0, plainMissing: 0, readerMissing: 0, torn: 0, other: {}, longestWaitMs: 0 };
  for (let i = 1; ; i++) {
    try {
      let text;
      try {
        if (i % 8) {
          fs.statSync(target);
          r.samples++;
          continue;
        }
        text = fs.readFileSync(target, 'utf8');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        r.plainMissing++;
        const t0 = performance.now();
        try {
          text =
            Number(turn) % 2 ? readFileThroughSwapSync(target) : await readFileThroughSwap(target);
        } catch (e2) {
          if (e2.code === 'ENOENT') r.readerMissing++;
          throw e2;
        } finally {
          r.longestWaitMs = Math.max(r.longestWaitMs, +(performance.now() - t0).toFixed(1));
        }
      }
      r.samples++;
      if (text !== A && text !== B) r.torn++;
    } catch (e) {
      r.other[e.code] = (r.other[e.code] || 0) + 1;
    }
    if (i % 64 === 0 && fs.existsSync(stop)) break;
  }
  fs.writeFileSync(out, JSON.stringify(r));
}

async function writer(kind, seconds, turn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soak-')));
  const target = path.join(dir, 'hooks.json');
  const stop = path.join(dir, 'stop');
  const out = path.join(dir, 'out');
  fs.writeFileSync(target, A);
  const child = spawn(process.execPath, [self, 'reader', target, stop, out, turn], {
    stdio: 'inherit',
  });
  const exited = new Promise((ok) => child.on('close', ok));
  await sleep(500);
  const end = Date.now() + Number(seconds) * 1000;
  let writes = 0;
  const failedSaves = {};
  while (Date.now() < end) {
    writes++;
    try {
      if (kind === 'sync') writeSync(target, writes % 2 ? B : A);
      else if (kind === 'fast') {
        // The shipped rename and temp name, without the mode copy: many more swaps a second.
        const temp = path.join(dir, `.hooks.json.${process.pid}.${writes.toString(16)}.dorkos-tmp`);
        fs.writeFileSync(temp, writes % 2 ? B : A);
        renameOverSync(temp, target);
      } else await writeAsync(target, writes % 2 ? B : A);
    } catch (e) {
      failedSaves[e.code] = (failedSaves[e.code] || 0) + 1;
    }
  }
  fs.writeFileSync(stop, 'x');
  await exited;
  const left = fs.readdirSync(dir).filter((n) => n.endsWith('tmp')).length;
  console.log(
    'SOAK ' +
      JSON.stringify({
        kind,
        reader: Number(turn) % 2 ? 'sync' : 'async',
        writes,
        failedSaves,
        left,
        ...JSON.parse(fs.readFileSync(out, 'utf8')),
      })
  );
}

if (role === 'reader') await reader(...args);
else if (role === 'writer') await writer(...args);
else if (role === 'burn') {
  const until = Date.now() + Number(args[0]) * 1000;
  while (Date.now() < until) {
    const spin = performance.now() + 8;
    while (performance.now() < spin);
    await sleep(1 + Math.random() * 4);
  }
} else {
  const [pairs, burners, seconds] = args;
  for (let i = 0; i < Number(pairs); i++)
    spawn(process.execPath, [self, 'writer', role, seconds, String(i)], { stdio: 'inherit' });
  for (let i = 0; i < Number(burners); i++)
    spawn(process.execPath, [self, 'burn', seconds], { stdio: 'inherit' });
}

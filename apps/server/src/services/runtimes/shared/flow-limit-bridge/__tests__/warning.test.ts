/** Real loopback listener, disposable checkout, parser and Node child. No installed hook is invoked. */
import {
  mkdtempSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  realpathSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { readPackageFileHooks } from '@dorkos/shared/bounded-read';
import { parseFlowRunState } from '../../../../session/fleet/flow-run-link.js';
import { FlowWarningOwner, type WarningAuthority } from '../owner.js';
import type { ActiveWorker } from '../binding.js';
import { parseReply, quiet, type NativeCall } from '../protocol.js';

const call = { v: 1, nativeSessionId: 'native', nativeTurnId: 'turn', toolCallId: 'call' } as const;
const hookStdout =
  JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Save a checkpoint.' },
  }) + '\n';
const warning = { v: 1, kind: 'warning', hookStdout } as const;

async function fixture(runtime: 'codex' | 'opencode' = 'codex', accountId = 'sample') {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'test-flow-warning-')));
  const directory = path.join(cwd, '.dork', 'flow');
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'flow-state.json');
  const controller = new AbortController();
  const worker = {
    v: 1,
    operation: 'evaluate',
    issueId: 'issue',
    expectedSessionId: 'chat',
    runtime,
    accountId,
    cwd,
  } as const;
  const binding: ActiveWorker = {
    worker,
    mainCheckout: cwd,
    revision: 4,
    signal: controller.signal,
    model: 'test',
    origin: 'http://127.0.0.1:4242',
    acceptedMessageId: 'accepted',
    owns: (event: NativeCall) =>
      event.nativeSessionId === call.nativeSessionId &&
      event.toolCallId === call.toolCallId &&
      event.nativeTurnId === (runtime === 'codex' ? call.nativeTurnId : undefined),
  };
  const slot = {
    sessionId: 'chat',
    host: 'dorkos',
    runtime,
    account: accountId,
    cwd,
    model: 'test',
    launchPath: 'prepared',
    dorkosUrl: binding.origin,
    acceptedMessageId: 'accepted',
  };
  const row = {
    issueId: 'issue',
    identifier: 'SAMPLE-1',
    sessionId: 'chat',
    worktreePath: cwd,
    branch: 'test',
    stage: 'execute',
    status: 'running',
    attemptCount: 1,
    workerPid: -1,
    startedAt: '2026-01-01T00:00:00Z',
    account: accountId,
    host: 'dorkos',
    runtime,
    drain: { v: 1, rev: 4, phase: 'working', worker: slot },
  };
  const save = (value: unknown) => writeFileSync(file, JSON.stringify({ issue: value }));
  save(row);
  const root = path.join(cwd, 'snapshot');
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  const script = (source: string) => writeFileSync(path.join(root, 'scripts', 'flow.ts'), source);
  script(`let text='';
 process.stdin.on('data',part=>text+=part);
 process.stdin.on('end',()=>{
   if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(['limit-check','--context-stdin'])) process.exit(1);
   if (JSON.stringify(JSON.parse(text))!==JSON.stringify(${JSON.stringify(worker)})) process.exit(2);
   // macOS adds this locale key even when Node spawns with an empty environment.
   const keys=Object.keys(process.env).filter(k=>process.platform!=='darwin'||k!=='__CF_USER_TEXT_ENCODING');
   if(keys.some(key=>!/^(HOME|DORK_HOME|TMPDIR|TMP|TEMP|PATH|(?:http|https|all|no)_proxy)$/i.test(key))) process.exit(3);
   if(process.cwd()!==${JSON.stringify(cwd)} || process.env.HOME!==process.cwd() || process.env.HTTPS_PROXY!=='http://127.0.0.1:9')process.exit(4);
   for(const key of ['http','https','all','no']){
     const name=key+'_proxy';
     if(process.env[name]!== (key==='no'?'127.0.0.1,localhost,::1':'http://127.0.0.1:9') || process.env[name]!==process.env[name.toUpperCase()])process.exit(5);
   }
   for(const key of ['TMP','TMPDIR','TEMP']) if(process.env[key]!==process.cwd())process.exit(6);
   if(process.env.DORK_HOME!==${JSON.stringify(path.join(cwd, '.dork'))} || process.env.PATH!==${JSON.stringify([path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter))})process.exit(7);
   console.log(JSON.stringify(${JSON.stringify(warning)}));
 });`);
  const approved = {
    node: process.execPath,
    snapshotRoot: root,
    home: cwd,
    dorkHome: path.join(cwd, '.dork'),
    temp: cwd,
    current: () => true,
  };
  const authority: WarningAuthority = {
    runtime,
    runs: { checkout: async () => cwd, parse: parseFlowRunState },
    active: () => binding,
    withApproval: async (_, __, run) => run(approved),
  };
  const owner = new FlowWarningOwner(authority);
  onTestFinished(async () => {
    await owner.dispose();
    rmSync(cwd, { recursive: true, force: true });
  });
  const { url, key } = await owner.open();
  const post = async (payload: unknown = call, headers: Record<string, string> = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json() };
  };
  return { url, post, owner, save, row, approved, authority, controller, script, file, key };
}

it('checks the exact worker and native call, passing only the canonical command and warning', async () => {
  const { post, save, row, approved } = await fixture();
  vi.stubEnv('TEST_FLOW_CREDENTIAL', 'must-stay-out');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  expect((await post()).body).toEqual(warning);
  expect((await post(call, { authorization: 'Bearer unrelated' })).status).toBe(401);
  expect((await post(call, { origin: 'https://example.invalid' })).status).toBe(400);
  expect((await post({ ...call, nativeTurnId: undefined })).status).toBe(400);
  expect((await post({ ...call, path: 'other' })).status).toBe(400);
  expect((await post({ ...call, toolCallId: 'x'.repeat(8200) })).status).toBe(400);
  expect((await post({ ...call, nativeTurnId: 'stale' })).body).toEqual(quiet('unbound'));
  for (const next of [
    { ...row, account: 'other' },
    { ...row, worktreePath: 'other' },
    { ...row, drain: { ...row.drain, rev: 5 } },
    { ...row, drain: { ...row.drain, worker: { ...row.drain.worker, pending: true } } },
  ]) {
    save(next);
    expect((await post()).body).toEqual(quiet('unbound'));
  }
  save(row);
  approved.current = () => false;
  expect((await post()).body).toEqual(quiet('unbound'));
});

it('serializes per turn, caps pending requests and drops stale work after an await', async () => {
  const { post, authority, controller } = await fixture();
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = 0;
  authority.withApproval = async () => {
    started++;
    await barrier;
    return warning;
  };
  const first = post();
  await vi.waitFor(() => expect(started).toBe(1));
  const rest = Array.from({ length: 8 }, () => post());
  const full = await Promise.race(rest);
  expect(full.body).toEqual(quiet('busy'));
  expect(started).toBe(1);
  controller.abort();
  release();
  const responses = await Promise.all([first, ...rest]);
  expect(responses.every((r) => (r.body as { kind: string }).kind === 'silent')).toBe(true);
  expect(started).toBe(1);
});

it('keeps malformed, excessive, failed and timed out child output out of a turn', async () => {
  const { post, script, owner } = await fixture();
  for (const code of [
    "console.log('invalid')",
    "console.log('x'.repeat(33000))",
    'process.exit(1)',
  ]) {
    script(code);
    expect((await post()).body).toEqual(quiet('unknown'));
  }
  script('setInterval(()=>{},1000)');
  expect((await post()).body).toEqual(quiet('timeout'));
  owner.stopAdmission();
  expect((await post()).status).toBe(401);
});

it('requires the exact PostToolUse envelope and measures output bytes', () => {
  for (const text of [
    JSON.stringify({ ...warning, other: 1 }),
    JSON.stringify({ ...warning, hookStdout: '{}' }),
    JSON.stringify({
      ...warning,
      hookStdout: hookStdout.replace('Save a checkpoint.', '文'.repeat(8300)),
    }),
  ]) {
    expect(parseReply(Buffer.from(text))).toEqual(quiet('unknown'));
  }
});

it('keeps approval through the last ledger read and suppresses a revoked warning', async () => {
  const { post, authority, approved, row } = await fixture();
  let reads = 0;
  let held = false;
  let revoked = false;
  authority.withApproval = async (_, __, run) => {
    held = true;
    try {
      return await run(approved);
    } finally {
      held = false;
    }
  };
  authority.runs.checkout = async () => {
    reads++;
    if (reads === 3) revoked = held;
    return row.worktreePath;
  };
  approved.current = () => !revoked;
  expect((await post()).body).toEqual(quiet('closed'));
  expect(revoked).toBe(true);
});

it('rejects ambiguous ownership, malformed phases and a ledger replaced with a link', async () => {
  const { post, file, save, row } = await fixture();
  save({ ...row, drain: { ...row.drain, phase: ['working'] } });
  expect((await post()).body).toEqual(quiet('unbound'));
  const other = {
    ...row,
    issueId: 'other',
    sessionId: 'chat2',
    drain: { reviewer: { sessionId: 'chat' } },
  };
  writeFileSync(file, JSON.stringify({ issue: row, other }));
  expect((await post()).body).toEqual(quiet('unbound'));
  save(row);
  let replaced = false;
  readPackageFileHooks.beforeOpen = async () => {
    delete readPackageFileHooks.beforeOpen;
    renameSync(file, file + '.copy');
    symlinkSync(file + '.copy', file);
    replaced = true;
  };
  try {
    expect((await post()).body).toEqual(quiet('unbound'));
    expect(replaced).toBe(true);
  } finally {
    delete readPackageFileHooks.beforeOpen;
  }
});

it('revokes credentials across restarts, disposes during startup and cancels a stalled lookup', async () => {
  const { post, authority, owner } = await fixture();
  const opening = new FlowWarningOwner(authority);
  const refused = expect(opening.open()).rejects.toThrow('Warning channel unavailable.');
  await opening.dispose();
  await refused;
  const replacement = new FlowWarningOwner(authority);
  const { key } = await replacement.open();
  await replacement.dispose();
  expect((await post(call, { authorization: 'Bearer ' + key })).status).toBe(401);
  let lookup: AbortSignal | undefined;
  authority.runs.checkout = (_, signal) => {
    lookup = signal;
    return new Promise(() => {});
  };
  const pending = post().catch(() => undefined);
  await vi.waitFor(() => expect(lookup).toBeDefined());
  await owner.dispose();
  expect(lookup?.aborted).toBe(true);
  await pending;
  await owner.dispose();
  await expect(owner.open()).rejects.toThrow('Warning channel unavailable.');
});

it('binds an OpenCode call without a turn id only to its actual account and tool', async () => {
  const { post, save, row } = await fixture('opencode');
  const event = { v: 1, nativeSessionId: 'native', toolCallId: 'call' };
  expect((await post(event)).body).toEqual(warning);
  expect((await post({ ...event, toolCallId: 'wrong' })).body).toEqual(quiet('unbound'));
  save({ ...row, drain: { ...row.drain, worker: { ...row.drain.worker, account: 'other' } } });
  expect((await post(event)).body).toEqual(quiet('unbound'));
});

it('rejects implicit accounts, credits and aliases even if both worker records agree', async () => {
  for (const id of ['default', 'dorkos-credits', ' sample', 'sample/other']) {
    const { post } = await fixture('codex', id);
    expect((await post()).body, id).toEqual(quiet('unbound'));
  }
});

it('stops a partial request without starting the evaluator', async () => {
  const { url, key, authority } = await fixture();
  const active = vi.spyOn(authority, 'active');
  const result = await new Promise<string>((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(3500),
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          req.destroy();
          resolve(text);
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.write('{"v":1,');
  });
  expect(JSON.parse(result)).toEqual(quiet('timeout'));
  expect(active).not.toHaveBeenCalled();
});

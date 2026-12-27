/**
 * `dorkos ask` and `dorkos run` over real HTTP (spec `send-to-an-agent` §9.3,
 * §7.4): the reply as it streams, a reconnect, a retried send, the first-run
 * line, and a stop that did not stop.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAskArgs, runAsk } from '../ask.js';
import { runRunDispatcher } from '../run-commands.js';

const RUN_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const RUN_REF = `dork:turn:${RUN_ID}`;

/** One request the test server heard. */
interface Heard {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

let server: http.Server | undefined;
let heard: Heard[];

/** Serve every request with `answer`, given how many requests came before it. */
async function serve(answer: (req: Heard, res: ServerResponse, n: number) => void): Promise<void> {
  server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const req = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body,
      };
      heard.push(req);
      answer(req, response, heard.length - 1);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  vi.stubEnv('DORKOS_PORT', String((server.address() as AddressInfo).port));
}

/** One SSE frame of the run stream; numbered when it has an id. */
function frame(type: string, payload: unknown, id?: string): string {
  const envelope = {
    seq: id ? Number(id.slice(1)) : null,
    at: '2026-12-24T00:00:00Z',
    type,
    payload,
  };
  return `${id ? `id: ${id}\n` : ''}event: ${type}\ndata: ${JSON.stringify(envelope)}\n\n`;
}

function accepted(caller: object = { kind: 'person', name: 'The owner', level: null }) {
  return {
    run: RUN_REF,
    runId: RUN_ID,
    chat: 'dork:chat:chat-1',
    agent: 'dork:agent:agent-1',
    status: 'queued',
    queuePosition: 1,
    repeat: false,
    caller,
    stream: `/api/runs/${RUN_ID}/events`,
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer the send, then end the stream at once with `ending`. */
function sendThenEnd(caller?: object, ending = 'completed') {
  return (req: Heard, res: ServerResponse) => {
    if (req.method === 'POST') return json(res, 202, accepted(caller));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame('run.ended', { ending, reply: { text: 'Done.', at: 'x', moreInChat: false } }));
  };
}

const ask = (argv: string[]) => runAsk(parseAskArgs(argv), { retryDelay: () => 1 });

let out: string;
let err: string[];
let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'ask-cli-'));
  vi.stubEnv('DORK_HOME', home);
  vi.stubEnv('DORKOS_API_KEY', '');
  vi.stubEnv('DORKOS_AGENT_TOKEN', '');
  vi.stubEnv('DORKOS_API_URL', '');
  heard = [];
  out = '';
  err = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void (out += `${line}\n`));
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void err.push(String(line)));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  server = undefined;
  rmSync(home, { recursive: true, force: true });
});

describe('dorkos ask', () => {
  it('prints the reply as it streams, reconnects from the last id, and lets a snapshot replace the text', async () => {
    let streams = 0;
    await serve((req, res) => {
      if (req.method === 'POST') return json(res, 202, accepted());
      streams += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (streams === 1) {
        res.write(frame('run.status', { status: 'running' }, 'f1'));
        res.write(frame('run.text', { delta: 'Hel' }, 'f2'));
        res.write(frame('run.text', { delta: 'lo' }, 'f3'));
        setTimeout(() => res.socket?.destroy(), 20);
        return;
      }
      // The gap is gone from the buffer: the server starts again from a snapshot.
      res.write(frame('run.status', { status: 'running' }));
      res.write(frame('run.text', { delta: 'Hello world', snapshot: true }));
      res.end(
        frame('run.ended', {
          ending: 'completed',
          reply: { text: 'Hello world', at: 'x', moreInChat: false },
        })
      );
    });

    expect(await ask(['nightly-bot', 'say', 'hello'])).toBe(0);

    expect(out).toBe('Hello world\n');
    const gets = heard.filter((r) => r.method === 'GET');
    expect(gets).toHaveLength(2);
    expect(gets[0]!.headers['last-event-id']).toBeUndefined();
    expect(gets[1]!.headers['last-event-id']).toBe('f3');
    expect(JSON.parse(heard[0]!.body)).toMatchObject({ to: 'nightly-bot', words: 'say hello' });
  });

  it.each([
    ['plain text in a terminal', true, 'a[31mred\tb\n', 'Sending as build[2Jbot,'],
    [
      'the exact reply to a pipe',
      false,
      'a\u001b[31mred\tb\u009b\u007f\n',
      'Sending as build\u001b[2Jbot,',
    ],
  ])('prints %s', async (_name, isTTY, printed, told) => {
    vi.stubEnv('DORKOS_API_KEY', 'made-up-key');
    const streams = [process.stdout, process.stderr];
    const before = streams.map((s) => Object.getOwnPropertyDescriptor(s, 'isTTY'));
    for (const s of streams)
      Object.defineProperty(s, 'isTTY', { value: isTTY, configurable: true });
    const reply = { text: 'a\u001b[31mred\tb\u009b\u007f', at: 'x', moreInChat: false };
    await serve((req, res) => {
      if (req.method === 'POST') {
        const caller = { kind: 'program', name: 'build\u001b[2Jbot', level: PROGRAM_LEVELS.Act };
        return json(res, 202, accepted(caller));
      }
      if (req.url === `/api/runs/${RUN_ID}`) {
        return json(res, 200, { run: RUN_REF, chat: 'dork:chat:chat-1', status: 'settled', reply });
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      // One sequence, cut in two by the stream.
      res.write(frame('run.text', { delta: 'a\u001b' }, 'f1'));
      res.write(frame('run.text', { delta: '[31mred\tb\u009b\u007f' }, 'f2'));
      res.end(frame('run.ended', { ending: 'completed', reply }, 'f3'));
    });
    try {
      expect(await ask(['nightly-bot', 'go'])).toBe(0);
      expect(out).toBe(printed);
      expect(err.join('\n')).toContain(told);
      out = '';
      expect(await runRunDispatcher(['show', RUN_REF])).toBe(0);
      expect(out.endsWith(`\n\n${printed}`)).toBe(true);

      // JSON is the same everywhere: every control character escaped, no data lost.
      for (const readJson of [
        () => runRunDispatcher(['show', RUN_REF, '--json']),
        () => ask(['--attach', RUN_REF, '--json']),
      ]) {
        out = '';
        expect(await readJson()).toBe(0);
        expect(out).not.toMatch(/[^\P{Cc}\n]/u);
        expect(out).toContain('\\u009b\\u007f');
        const last = JSON.parse(out.startsWith('{\n') ? out : out.trim().split('\n').at(-1)!);
        expect((last.payload ?? last).reply.text).toBe(reply.text);
      }

      server!.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      err = [];
      const problem = { type: 'https://dorkos.ai/problems/not_found', title: 'Not found' };
      const detail = 'No \u001b[2Jbot.';
      await serve((_req, res) =>
        json(res, 404, { ...problem, status: 404, code: 'not_found', detail })
      );
      expect(await ask(['nightly-bot', 'go'])).toBe(2);
      expect(err).toEqual([isTTY ? 'Error: No [2Jbot.' : 'Error: No \u001b[2Jbot.']);
    } finally {
      streams.forEach((s, i) => {
        if (before[i]) Object.defineProperty(s, 'isTTY', before[i]);
        else delete (s as { isTTY?: boolean }).isTTY;
      });
    }
  });

  it('exits 1 for a run that failed, and 2 with the detail for a refusal before acceptance', async () => {
    await serve(sendThenEnd(undefined, 'failed'));
    expect(await ask(['nightly-bot', 'go'])).toBe(1);
    expect(err).toContain('The run failed.');

    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    err = [];
    await serve((_req, res) =>
      json(res, 404, {
        type: 'https://dorkos.ai/problems/not_found',
        title: 'Not found',
        status: 404,
        code: 'not_found',
        detail: 'No agent named ghost-bot.',
      })
    );
    expect(await ask(['ghost-bot', 'go'])).toBe(2);
    expect(err.join('\n')).toContain('No agent named ghost-bot.');
  });

  it('reads the run when it ended with no reply on the stream', async () => {
    await serve((req, res) => {
      if (req.method === 'POST') return json(res, 202, accepted());
      if (req.url === `/api/runs/${RUN_ID}`)
        return json(res, 200, { reply: { text: 'Read later.', at: 'x', moreInChat: false } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(frame('run.ended', { ending: 'completed' }));
    });
    expect(await ask(['nightly-bot', 'go'])).toBe(0);
    expect(out).toBe('Read later.\n');
  });

  it('tries a dropped send again with the same idempotency key', async () => {
    await serve((req, res, n) => {
      // The first send's connection drops before any answer.
      if (req.method === 'POST' && n === 0) res.socket?.destroy();
      else sendThenEnd()(req, res);
    });

    expect(await ask(['nightly-bot', 'go'])).toBe(0);

    const posts = heard.filter((r) => r.method === 'POST').map((r) => JSON.parse(r.body));
    expect(posts).toHaveLength(2);
    expect(posts[0].idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{1,128}$/u);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
  });

  it('prints the reply once, at the end, for an agent, which gets no words before it', async () => {
    vi.stubEnv('DORKOS_AGENT_TOKEN', 'agent-token-made-up');
    await serve((req, res) => {
      if (req.method === 'POST') {
        return json(res, 202, accepted({ kind: 'agent', name: 'Fox', level: null }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(frame('run.status', { status: 'started' }, 'f1'));
      res.write(frame('run.status', { status: 'running' }, 'f2'));
      res.write(frame('run.status', { status: 'ended' }, 'f5'));
      const reply = {
        text: 'Three things shipped.',
        at: 'x',
        moreInChat: true,
        outsideWords: false,
      };
      res.end(frame('run.ended', { ending: 'completed', reply }, 'f6'));
    });

    expect(await ask(['nightly-bot', 'go'])).toBe(0);

    expect(out).toBe('Three things shipped.\n');
    expect(err).toEqual(['Working. The reply comes when the run ends.']);
  });

  it.each([
    [
      'expired',
      {
        code: 'forbidden',
        approvable: false,
        detail: 'This caller’s permissions block this action.',
      },
      'may have expired or been turned off',
    ],
    [
      'unknown',
      { code: 'caller_unidentified', detail: 'Make an API key for this program in Settings.' },
      "did not accept this agent's token",
    ],
  ])('fails on an %s agent token, and never sends without it', async (_kind, problem, says) => {
    writeFileSync(path.join(home, 'api-key'), 'saved-key-made-up\n');
    vi.stubEnv('DORKOS_AGENT_TOKEN', 'agent-token-made-up');
    // The server refuses the token; a send without it would go through on the saved key.
    await serve((req, res) => {
      if (req.headers['x-dorkos-agent'] === undefined) return sendThenEnd()(req, res);
      json(res, 403, { title: 'Refused', status: 403, ...problem });
    });
    // As in a real agent's turn, which names its own server.
    vi.stubEnv('DORKOS_API_URL', `http://localhost:${process.env.DORKOS_PORT}`);

    expect(await ask(['nightly-bot', 'go'])).toBe(2);

    expect(heard.map((r) => r.headers['x-dorkos-agent'])).toEqual(['agent-token-made-up']);
    expect(err.join('\n')).toContain(says);
    expect(err.join('\n')).not.toContain('API key');
    expect(out).toBe('');
  });

  it('sends nothing to another server than the agent’s own, which gets no token', async () => {
    writeFileSync(path.join(home, 'api-key'), 'saved-key-made-up\n');
    vi.stubEnv('DORKOS_AGENT_TOKEN', 'agent-token-made-up');
    vi.stubEnv('DORKOS_API_URL', 'http://localhost:1');
    await serve(sendThenEnd());

    expect(await ask(['nightly-bot', 'go'])).toBe(2);
    expect(await ask(['--attach', RUN_REF])).toBe(2);
    expect(await runRunDispatcher(['show', RUN_REF])).toBe(1);
    expect(await runRunDispatcher(['stop', RUN_REF])).toBe(1);

    expect(heard).toEqual([]);
    expect(err[0]).toContain('belongs to another DorkOS server');
  });

  it('says the first-run line once per key, by which key it is, and never stores the key', async () => {
    const program = { kind: 'program', name: 'Nightly report', level: PROGRAM_LEVELS.Act };
    await serve(sendThenEnd(program));
    const savedKeyLine =
      "This command line's own key runs at the lowest level. Make a separate key in Settings to do more.";

    writeFileSync(path.join(home, 'api-key'), 'saved-key-made-up\n');
    await ask(['nightly-bot', 'go']);
    await ask(['nightly-bot', 'go']);
    expect(err.filter((line) => line === savedKeyLine)).toHaveLength(1);

    err = [];
    vi.stubEnv('DORKOS_API_KEY', 'env-key-made-up');
    await ask(['nightly-bot', 'go']);
    expect(err).toContain('Sending as Nightly report, at Act. The owner changes this in Settings.');

    const told = readFileSync(path.join(home, 'ask-keys-told'), 'utf-8');
    expect(told.trim().split('\n')).toHaveLength(2);
    expect(told).not.toContain('made-up');
  });

  it('prints no first-run line when the person sends with no key', async () => {
    await serve(sendThenEnd());
    expect(await ask(['nightly-bot', 'go'])).toBe(0);
    expect(err).toEqual([]);
    expect(out).toBe('Done.\n');
  });
});

describe('dorkos run stop', () => {
  it('prints the note for a run still starting, whose stop is saved, and does not fail', async () => {
    const note = 'It is still starting. It will be stopped once it has started.';
    await serve((_req, res) =>
      json(res, 200, { run: RUN_REF, status: 'starting', stopped: false, note })
    );
    expect(await runRunDispatcher(['stop', RUN_REF])).toBe(0);
    expect(out).toBe(`${note}\n`);
  });

  it('prints why a run was not stopped', async () => {
    await serve((_req, res) =>
      json(res, 200, {
        run: RUN_REF,
        status: 'settled',
        stopped: false,
      })
    );
    expect(await runRunDispatcher(['stop', RUN_REF])).toBe(1);
    expect(out).toBe('Not stopped: the run had already ended.\n');
    expect(heard[0]).toMatchObject({ method: 'POST', url: `/api/runs/${RUN_ID}/halt` });
  });
});

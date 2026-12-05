import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Only the ordinary user and assistant words passed to a text-only turn. */
export interface TextMessage {
  role: 'user' | 'assistant';
  content: string;
}

const REPLIES = ['Cedar recorded', 'Maple recorded', 'Birch recorded'];
const REQUEST_BYTES = 512 * 1024;

interface CompletionRequest {
  tools?: unknown[];
  messages: Array<{
    role: string;
    content?: string | Array<{ type: string; text?: string }>;
  }>;
}

function chunk(delta: object, finish: 'stop' | null = null): string {
  const body = { id: 'fixture-chat', object: 'chat.completion.chunk', created: 0, model: 'x' };
  return `data: ${JSON.stringify({ ...body, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

/** The checked-in native suite and this witness both use a local chat-completions stream. */
export async function startTextModel() {
  const requests: TextMessage[][] = [];
  const failures: string[] = [];

  async function reply(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const part of req) {
      body += part;
      if (Buffer.byteLength(body) > REQUEST_BYTES)
        throw new Error('Request exceeded fixture limit.');
    }
    const { messages, tools } = JSON.parse(body) as CompletionRequest;
    let answer = 'Fixture chat';
    // OpenCode can make a separate title request. The ordinary turn advertises
    // its available tools. The fixture only ever returns text.
    if (tools?.length) {
      if (messages.at(-1)?.role !== 'user' || messages.some(({ role }) => role === 'tool')) {
        throw new Error('Expected an ordinary text-only turn.');
      }
      const words = messages.flatMap<TextMessage>(({ role, content }) => {
        if (role !== 'user' && role !== 'assistant') return [];
        return [
          {
            role,
            content:
              typeof content === 'string'
                ? content
                : (content ?? [])
                    .filter(({ type }) => type === 'text')
                    .map(({ text }) => text)
                    .join(''),
          },
        ];
      });
      answer = REPLIES[requests.length] ?? 'Unexpected extra turn';
      requests.push(words);
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(chunk({ role: 'assistant', content: answer }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  }

  const server = createServer((req, res) => {
    void reply(req, res).catch(() => {
      failures.push('The script received an invalid or non-text model request.');
      res.writeHead(400).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    requests,
    failures,
    replies: REPLIES,
    url: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

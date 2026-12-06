import { AssertionError } from 'node:assert';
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

/** Fields used to check the native conversation at the local model endpoint. */
export interface CompletionRequest {
  tools?: Array<{ type: string; function?: { name: string } }>;
  messages: Array<{
    role: string;
    tool_call_id?: string;
    content?: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
  }>;
}

type ImageReply = (request: CompletionRequest) => string | { callId: string; filePath: string };

function chunk(delta: object, finish: 'tool_calls' | 'stop' | null = null): string {
  const body = { id: 'fixture-chat', object: 'chat.completion.chunk', created: 0, model: 'x' };
  return `data: ${JSON.stringify({ ...body, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

/** The checked-in native suite and this witness both use a local chat-completions stream. */
export async function startFixtureModel(imageReply?: ImageReply) {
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
    let answer: ReturnType<ImageReply> = 'Fixture chat';
    // OpenCode can make a separate title request. The ordinary turn advertises
    // its available tools. Only the explicit image scenario can request a read.
    if (tools?.length && imageReply) {
      answer = imageReply({ messages, tools });
    } else if (tools?.length) {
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
    if (typeof answer === 'string') {
      res.write(chunk({ role: 'assistant', content: answer }) + chunk({}, 'stop'));
    } else {
      res.write(
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: answer.callId,
              type: 'function',
              function: { name: 'read', arguments: JSON.stringify({ filePath: answer.filePath }) },
            },
          ],
        }) + chunk({}, 'tool_calls')
      );
    }
    res.end('data: [DONE]\n\n');
  }

  const server = createServer((req, res) => {
    void reply(req, res).catch((error) => {
      failures.push(
        error instanceof AssertionError ? error.message : 'Invalid fixture model request.'
      );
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

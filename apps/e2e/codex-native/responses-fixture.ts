import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { PARENT_REPLY, WAKE_REPLY } from './lane.js';

interface NativeRequest {
  input?: unknown;
  client_metadata?: { thread_id?: string };
  tools?: Array<{ type?: string; name?: string; tools?: Array<{ name?: string }> }>;
}

type ImageCall = { tool: 'view_image'; args: { path: string } };

/** An API-only fixture can answer with text or ask for its one uploaded picture. */
export type HostReply = (
  thread: string,
  input: unknown,
  tools: NativeRequest['tools'],
  callId: string
) => string | ImageCall;

function event(type: string, data: object): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

/** Match the four anonymous Responses streams in the pinned app-server binary fixture. */
function finish(
  res: ServerResponse,
  id: string,
  output:
    | { text: string }
    | ImageCall
    | { tool: 'spawn_agent' | 'wait_agent'; args: Record<string, string> }
): void {
  if ('text' in output) {
    const item = { type: 'message', id: `msg_${id}`, role: 'assistant' };
    res.write(
      event('response.output_item.added', {
        output_index: 0,
        item: { ...item, status: 'in_progress', content: [] },
      })
    );
    res.write(
      event('response.output_text.delta', {
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: output.text,
      })
    );
    res.write(
      event('response.output_item.done', {
        output_index: 0,
        item: {
          ...item,
          status: 'completed',
          content: [{ type: 'output_text', text: output.text, annotations: [] }],
        },
      })
    );
  } else {
    const item = {
      type: 'function_call',
      id: `fc_${id}`,
      call_id: `call_${id}`,
      ...(output.tool !== 'view_image' && { namespace: 'collaboration' }),
      name: output.tool,
    };
    res.write(
      event('response.output_item.added', {
        output_index: 0,
        item: { ...item, arguments: '' },
      })
    );
    res.write(
      event('response.output_item.done', {
        output_index: 0,
        item: { ...item, arguments: JSON.stringify(output.args) },
      })
    );
  }
  res.end(
    event('response.completed', {
      response: {
        id,
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 2,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 12,
        },
      },
    })
  );
}

async function requestBody(req: IncomingMessage): Promise<NativeRequest> {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error('Unexpected Responses body size');
  }
  return JSON.parse(body) as NativeRequest;
}

/** Serve the browser's helper exchange or one explicit API scenario. */
export function responsesFixture(dorkHome: string, project: string, reply?: HostReply) {
  let parentThreadId: string | undefined;
  let parentRequests = 0;
  let childRequests = 0;
  let failure: string | null = null;
  let spawn: (() => void) | undefined;
  let waitIssued = false;
  let parentFirst = false;
  let helperId: string | undefined;
  let wakeReceived = false;
  let childReply: (() => void) | undefined;
  let parentReply: (() => void) | undefined;
  let released = false;

  function fail(res: ServerResponse, reason: string): void {
    failure ??= reason;
    res.writeHead(400).end();
  }

  async function respond(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const route = `${req.method} ${req.url}`;
    if (route === 'GET /fixture/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          dorkHome,
          project,
          parentRequests,
          childRequests,
          failure,
          released,
          spawnHeld: spawn !== undefined,
          waitIssued,
          helperId,
          wakeReceived,
          helperHeld: childReply !== undefined,
          parentReplyHeld: parentReply !== undefined,
        })
      );
      return;
    }
    if (
      (route === 'POST /fixture/spawn' || route === 'POST /fixture/spawn-parent-first') &&
      spawn
    ) {
      parentFirst = route === 'POST /fixture/spawn-parent-first';
      spawn();
      spawn = undefined;
      res.writeHead(204).end();
      return;
    }
    if (route === 'POST /fixture/finish-parent' && parentFirst && parentReply && childReply) {
      parentReply();
      parentReply = undefined;
      res.writeHead(204).end();
      return;
    }
    const canRelease = parentFirst ? parentRequests === 2 && !parentReply : waitIssued;
    if (route === 'POST /fixture/release' && canRelease && childReply) {
      released = true;
      childReply();
      childReply = undefined;
      parentReply?.();
      parentReply = undefined;
      res.writeHead(204).end();
      return;
    }
    if (
      req.method !== 'POST' ||
      new URL(req.url ?? '/', 'http://localhost').pathname !== '/v1/responses'
    ) {
      fail(res, 'Unexpected fixture endpoint or out-of-order barrier release');
      return;
    }
    if (req.headers.authorization || req.headers['api-key']) {
      fail(res, 'The anonymous fixture received a credential header');
      return;
    }
    const payload = await requestBody(req);
    const threadId = payload.client_metadata?.thread_id;
    if (typeof threadId !== 'string' || !threadId) {
      fail(res, 'Missing native thread identity');
      return;
    }
    parentThreadId ??= threadId;
    const isParent = threadId === parentThreadId;
    const index = isParent ? ++parentRequests : ++childRequests;
    const tools = payload.tools?.find(({ name }) => name === 'collaboration')?.tools;
    const offered = (name: string) => tools?.some((tool) => tool.name === name);
    const responseId = isParent ? `parent_${index}` : 'helper';
    function begin() {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(event('response.created', { response: { id: responseId } }));
    }

    if (reply) {
      const output = reply(threadId, payload.input, payload.tools, `call_${responseId}`);
      begin();
      finish(res, responseId, typeof output === 'string' ? { text: output } : output);
      return;
    }
    if (isParent && index === 1 && offered('spawn_agent')) {
      begin();
      spawn = () =>
        finish(res, responseId, {
          tool: 'spawn_agent',
          args: {
            task_name: 'worker',
            message: 'Reply with a short confirmation.',
            fork_turns: 'none',
          },
        });
    } else if (isParent && index === 2 && parentFirst) {
      begin();
      parentReply = () => finish(res, responseId, { text: PARENT_REPLY });
    } else if (isParent && index === 2 && offered('wait_agent')) {
      // Let Codex subscribe to its own activity regardless of when the child reaches this server.
      waitIssued = true;
      begin();
      finish(res, responseId, { tool: 'wait_agent', args: {} });
    } else if (!isParent && index === 1) {
      begin();
      helperId = threadId;
      res.on('close', () => {
        if (!released) failure ??= 'The held helper disconnected before release';
      });
      childReply = () => finish(res, responseId, { text: 'Helper reply complete' });
    } else if (isParent && index === 3 && parentFirst && released) {
      // Only answer a genuine DorkOS wake on the original thread.
      const last = Array.isArray(payload.input)
        ? payload.input.filter((item) => item?.role === 'user').at(-1)
        : undefined;
      const content: unknown = last?.content;
      wakeReceived =
        Array.isArray(content) &&
        content.some(
          (part) =>
            typeof part?.text === 'string' &&
            part.text.includes('<background_update>') &&
            part.text.includes('Helper agent (completed)')
        );
      if (!wakeReceived) return fail(res, 'No completed helper in the parent wake');
      begin();
      finish(res, responseId, { text: WAKE_REPLY });
    } else if (isParent && index === 3 && waitIssued) {
      begin();
      const reply = () => finish(res, responseId, { text: PARENT_REPLY });
      // The wait can return before the child. Keep the successful parent reply behind the same gate.
      if (released) reply();
      else parentReply = reply;
    } else {
      fail(res, 'Unexpected native request sequence or missing collaboration tool');
    }
  }

  return createServer((req, res) => {
    void respond(req, res).catch(() => fail(res, 'Invalid Responses request'));
  });
}

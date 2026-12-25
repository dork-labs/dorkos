# @dorkos/a2a-gateway

## Purpose

Exposes DorkOS agents as A2A (Agent2Agent) protocol-compliant endpoints so agents from other vendors can discover and talk to them. Every A2A method runs through DorkOS's direct send (spec `send-to-an-agent` §11): a task is a run. `message/send` is `agent.send`, `tasks/get` is `runs.get`, `tasks/cancel` is `runs.halt`, and `message/stream` and `tasks/resubscribe` are the run's own stream.

This package is the protocol bridge only. It owns no agents, stores no tasks and publishes nothing. The host hands each request an `A2aSendPort` bound to the caller its credential check verified, so the direct send's rules hold on A2A too: who may send to whom, who may read a run, the limits, the level and the marks.

## Exports

Single `.` barrel:

| Export                                                                 | Purpose                                                                                      |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `createA2aGateway`                                                     | Fetch-style handlers (fleet card, per-agent card, both JSON-RPC endpoints), no web framework |
| `A2aSendPort`, `A2aRun`, `A2aRefusal`                                  | The port onto the direct send the host builds per request, and how it refuses                |
| `CardGeneratorConfig`, `A2aGateway`, `A2aGatewayDeps`, `A2aRpcOptions` | Supporting types                                                                             |

## Usage

Consumed by the server's A2A routes (`apps/server/src/routes/a2a.ts`, with the port in `routes/a2a-send-port.ts`), which mount it on Hono. Each handler takes the request's port and a web `Request`, and returns a web `Response`:

```ts
import { createA2aGateway } from '@dorkos/a2a-gateway';

const gateway = createA2aGateway({
  config: { baseUrl: 'http://localhost:4242', version: '0.0.0' },
});

app.get('/.well-known/agent-card.json', (c) => gateway.fleetCard(portOf(c)));
app.get('/a2a/agents/:id/card', (c) => gateway.agentCard(portOf(c), c.req.param('id')));
app.post('/a2a/agents/:id', (c) => gateway.agentJsonRpc(portOf(c), c.req.param('id'), c.req.raw));
app.post('/a2a', (c) => gateway.jsonRpc(portOf(c), c.req.raw)); // the fleet: needs metadata.agentId
```

A host that already parsed the JSON body passes it as `{ parsedBody }`, and the gateway never reads the request stream.

## How a message maps

- `messageId` is the idempotency key: a peer that sends one message twice starts one run.
- `contextId` is the conversation key, private to the caller. With none, the key is made from the `messageId`, so a retry of that message makes the same key and answers the first run; the task answers it as its `contextId`.
- A `taskId` on a message is a follow-up: a new run in that task's conversation, answered as a new task.
- A blocking `message/send` waits up to 60 seconds and answers the task as it stands then. There is no limit on the work itself.
- Task states come from the run (`task-states.ts`): queued is `submitted`, running is `working`, and the run's ending decides the last state.
- The cards list only the agents the caller may send to; another agent's card is `404`, the same as one that does not exist.
- Text parts become the words sent; file and data parts are dropped.

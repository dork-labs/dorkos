/** What a Codex approval card carries when a request comes with no input. */
import { describe, expect, it } from 'vitest';
import { mapServerRequest, type ServerRequestTurnView } from '../server-requests.js';

const noTurn: ServerRequestTurnView = { inputOf: () => undefined, runningMcpCalls: () => [] };

describe('a Codex request and its input', () => {
  it('shows a request with no input', () => {
    const cardOf = (method: string, params: Record<string, unknown>, turn = noTurn) => {
      const mapped = mapServerRequest({ id: 4, method, params }, turn);
      if (!('kind' in mapped)) throw new Error('refused');
      return mapped.card.data;
    };
    const command = 'item/commandExecution/requestApproval';
    const site = { networkApprovalContext: { host: 'example.com', protocol: 'https' } };
    expect(cardOf(command, { itemId: 'c' })).toMatchObject({ input: '{}' });
    expect(cardOf(command, { itemId: 'c' })).not.toHaveProperty('inputComplete');
    // A site with no command is still a request DorkOS was not sent in full.
    expect(cardOf(command, { itemId: 'c', ...site })).toMatchObject({
      input: JSON.stringify({ site: 'example.com' }),
    });
    expect(cardOf(command, { itemId: 'c', ...site })).not.toHaveProperty('inputComplete');

    const call = { serverName: 'notes', mode: 'form', message: 'Run it?' };
    const ask = (args: unknown) =>
      cardOf(
        'mcpServer/elicitation/request',
        { ...call, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'list' } },
        { ...noTurn, runningMcpCalls: () => [{ tool: 'list', arguments: args }] as never }
      );
    expect(ask(null)).toMatchObject({ input: '{}', inputComplete: true });
    expect(ask(undefined)).not.toHaveProperty('inputComplete');
  });
});

/**
 * `transcript_read` on the outside MCP server for a key with `own` reach and
 * for a peer (spec `send-to-an-agent` §8.7, P47, DOR-5325): its own chat's
 * transcript reads, and any other answers as a chat that does not exist. A key
 * with `all` reach is not bound, and a tool that names no chat is not a door.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  installProgramReach,
  mcpSeatScopeOf,
} from '../../../../lib/program-reach/program-reach.js';
import { installPrograms } from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { seatRefusal } from '../capability-mcp-tools.js';

afterEach(() => installProgramReach(null));

const READ = 'audit.transcript_read';

describe('a seat-bound caller on /mcp', () => {
  it.each([
    ['a key with own reach', { keyId: 'key-own' }, 'program:key-own'],
    ['a peer', { peer: 'local-token' }, 'peer:local-token'],
  ])('reads only its own chat as %s', (_name, caller, callerKey) => {
    installPrograms(
      [{ id: 'key-own', row: { reach: 'own' } }],
      [{ callerKey, sessionId: 'chat-own' }]
    );
    const scope = mcpSeatScopeOf(caller)!;
    expect(seatRefusal(scope, READ, { sessionId: 'chat-own' })).toBeUndefined();
    const refused = seatRefusal(scope, READ, { sessionId: 'chat-other' });
    expect(refused?.isError).toBe(true);
    expect(JSON.parse((refused!.content[0] as { text: string }).text)).toEqual({
      error: 'No session with that id could be read.',
      code: 'NOT_FOUND',
    });
    expect(seatRefusal(scope, 'audit.query', { sessionId: 'chat-other' })).toBeUndefined();
  });

  it('binds no key with all reach', () => {
    installPrograms([{ id: 'key-all', row: { reach: 'all' } }]);
    expect(mcpSeatScopeOf({ keyId: 'key-all' })).toBeUndefined();
  });
});

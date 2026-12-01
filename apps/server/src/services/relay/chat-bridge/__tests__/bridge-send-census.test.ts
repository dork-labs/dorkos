/**
 * Every server file that can speak to a bridged chat as the server, named with
 * the reason it may (DOR-5592). A file that builds a bridge principal, marks a
 * publish as the server's own bridge principal, or sends a relay signal is a
 * way into a bridged chat; a new one fails here until someone says how it
 * keeps "the chat's binding points at the room".
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';

const REASONS: Record<string, string> = {
  'services/relay/bridge-principal.ts': 'defines the bridge principal; sends nothing itself',
  'services/relay/chat-bridge/deliver.ts':
    "a room's entries, live and on catch-up, addressed through subjectWhileBound on every attempt",
  'services/relay/chat-bridge/ask-card.ts':
    'the Approve/Deny card, addressed through subjectWhileBound',
  'services/relay/chat-bridge/presence.ts':
    'typing signals, addressed through signalSubjectWhileBound (a pause stops them too)',
  'services/relay/binding-subsystem.ts':
    'builds the three senders and hands each its wrapped resolver; no bare one',
  'services/relay/adapter-manager.ts': 'passes the relay signal emit through to the subsystem',
  'startup/relay-adapters.ts': 'wires the relay core signal emit into the adapter manager',
  'services/notifications/channels/relay.ts':
    'a proactive notice, to a bridge the picker kept only while bindingStillBridges',
  'services/connectors/events/channel-destination.ts':
    'a connector event to one chosen binding, read fresh; the consent gate checks bridgedRoomOf',
};

const SPEAKS = [
  /\bbuildBridgePrincipal\(/,
  /\bserverBridgePrincipal:\s*true\b/,
  /\brelaySignal\b/,
  /\brelayCore\.signal\(/,
  /\.signal\(\s*subject\b/,
];

describe('the files that speak to a bridged chat as the server', () => {
  it('are exactly the named ones, each with its reason', () => {
    const src = fileURLToPath(new URL('../../../../', import.meta.url));
    const found = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && !f.includes('__tests__'))
      .filter((f) => {
        const text = readFileSync(join(src, f), 'utf8');
        // Lexing every file is slow; a file whose raw text matches nothing cannot match.
        if (!SPEAKS.some((re) => re.test(text))) return false;
        const { code, parseErrors } = lexWithoutComments(text, f);
        expect(parseErrors, `${f} did not parse`).toBe(0);
        return SPEAKS.some((re) => re.test(code));
      })
      .sort();
    expect(found).toEqual(Object.keys(REASONS).sort());
  });
});

/**
 * One maker and one carrier for the caller's account (DOR-5597): `memberAccount` builds
 * every `MemberCaller`'s account part, and `sessionAccountFacts` is what every door and hop
 * spreads into a capability context. A door that built either by hand once dropped the
 * session gate's legacy-key mark, so the seeded legacy MCP key read as the owner; this row
 * goes red when a hand-built copy comes back.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { memberAccount, sessionAccountFacts } from '../member-directory.js';

const SRC = fileURLToPath(new URL('../../../../', import.meta.url));

/** Every non-test source file under `src/`, as a path from `src/`. */
function sources(dir = ''): string[] {
  return readdirSync(`${SRC}${dir}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(`${path}/`);
    return /\.ts$/u.test(entry.name) && !/\.test\.ts$/u.test(entry.name) ? [path] : [];
  });
}

/** The files whose text matches `pattern`, each once. */
function filesMatching(pattern: RegExp): string[] {
  return sources().filter((path) => pattern.test(readFileSync(`${SRC}${path}`, 'utf8')));
}

/**
 * The copies of a bare `userId` that are not a caller's account, each with why. None of them
 * builds a `MemberCaller` or a capability context.
 */
const NOT_A_CALLER: Readonly<Record<string, string>> = {
  'http/member-gate.ts': '`memberMayAtRoute` hands `memberMay` the member the gate already made',
  'services/mesh/agent-tools/mesh-agent-capabilities.ts': 'a paging reader key',
  'services/relay/agent-tools/binding-tools.ts': "a chat binding's own user, as data",
};

/** Which door each route that asks the room ladder names (`routes/room-caller.ts`). */
const LADDER_DOORS: Readonly<Record<string, readonly string[]>> = {
  'routes/community-problems.ts': ['space-connections'],
  'routes/extensions-forward.ts': ['extension-forward'],
  'routes/extensions-rooms.ts': ['extension-rooms'],
  'routes/feedback.ts': ['feedback'],
  'routes/read-cursors.ts': ['read-cursors'],
  'routes/room-author-pass.ts': ['room-author'],
  'routes/room-events-handler.ts': ['room-route'],
  'routes/room-events-socket.ts': ['room-route'],
  'routes/room-route.ts': ['room-route'],
  'routes/search.ts': ['search'],
  'routes/session-canvas.ts': ['session-canvas'],
  'routes/session-continue.ts': ['session-continue'],
  'startup/steps/connector-events-approvals.ts': ['doc-channel'],
  'startup/steps/late-routes.ts': ['profile'],
};

describe('the caller account census', () => {
  it('builds no MemberCaller account part outside memberAccount', () => {
    expect(filesMatching(/\baccount:\s*\{\s*userId\b/u)).toEqual([]);
  });

  it('copies a bare userId into a context only where it is not a caller', () => {
    const copies = filesMatching(/\?\s*\{\s*userId:\s*[\w.?]+\.userId\s*\}\s*:\s*\{\}/u);
    expect(copies.sort()).toEqual(Object.keys(NOT_A_CALLER).sort());
  });

  it('names the door at every call of the room ladder, so a new one is seen in review', () => {
    // Purpose: fails if a route starts asking the ladder, or changes the name it asks under;
    // the directory's closed lists decide which names the older key and a retry are refused at.
    // Every use, a call or a function handed on: one handed on bare has no name, `(none)`.
    // Import lines, comments and `typeof` are not uses.
    const use = /\b(?:resolveCaller|resolveCallerViewer|ladderAnswer)\b/u;
    const found: Record<string, string[]> = {};
    for (const path of sources()) {
      if (path === 'routes/room-caller.ts') continue;
      const text = readFileSync(`${SRC}${path}`, 'utf8');
      // Only the ladder's own importers: other files have their own functions of these names.
      if (!/room-caller\.js'/u.test(text)) continue;
      const lines = text.split('\n');
      let inImport = false;
      lines.forEach((line, index) => {
        if (/^import\b/u.test(line)) inImport = !/from '/u.test(line);
        else if (inImport) inImport = !/from '/u.test(line);
        else if (use.test(line) && !/^\s*(?:\*|\/\/|\/\*)/u.test(line)) {
          if (/typeof\s+(?:resolveCaller|resolveCallerViewer|ladderAnswer)\b/u.test(line)) return;
          const call = lines.slice(index, index + 6).join('\n');
          const name = /'([a-z-]+)'\s*,?\s*\)/u.exec(call)?.[1] ?? '(none)';
          const names = (found[path] ??= []);
          if (!names.includes(name)) names.push(name);
        }
      });
    }
    expect(found).toEqual(LADDER_DOORS);
  });

  it('carries the legacy-key mark from the session gate to the account part, at both doors', () => {
    const session = {
      userId: 'account-example',
      credential: 'api-key',
      legacyMcpKey: true as const,
    };
    const carried = sessionAccountFacts(session);
    expect(carried).toEqual({ userId: 'account-example', legacyMcpKey: true });
    expect(memberAccount('route', session).account?.legacyMcpKey).toBe(true);
    expect(memberAccount('capability', carried).account?.legacyMcpKey).toBe(true);
    expect(memberAccount('route', undefined)).toEqual({});
  });
});

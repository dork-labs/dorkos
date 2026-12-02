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

describe('the caller account census', () => {
  it('builds no MemberCaller account part outside memberAccount', () => {
    expect(filesMatching(/\baccount:\s*\{\s*userId\b/u)).toEqual([]);
  });

  it('copies a bare userId into a context only where it is not a caller', () => {
    const copies = filesMatching(/\?\s*\{\s*userId:\s*[\w.?]+\.userId\s*\}\s*:\s*\{\}/u);
    expect(copies.sort()).toEqual(Object.keys(NOT_A_CALLER).sort());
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

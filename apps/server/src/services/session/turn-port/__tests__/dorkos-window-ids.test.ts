/**
 * Every lock identity DorkOS writes for a caller of its own is on the one
 * list (`@dorkos/shared/turn-chat-box`, spec `turns-survive-restarts` §3.8,
 * T6c): the computer face refuses a chat box `window` on it, so a window can
 * never be read as a chat's message, a mini app's or a beat. A source check,
 * because a new caller with a new id would work, silently, and a window could
 * then pose as it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DORKOS_WINDOW_ID_PREFIXES,
  DORKOS_WINDOW_IDS,
  isDorkosWindowId,
} from '@dorkos/shared/turn-chat-box';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { relayClientId } from '@dorkos/shared/session-relay';
import { EXTENSION_CLIENT_PREFIX } from '@dorkos/shared/extension-id';
import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';
import { ROOMS } from '../../../../config/constants.js';
import { HEARTBEAT_CLIENT_PREFIX } from '../../launch/dispatch-options.js';
import { AGENT_COMPACTION_CLIENT_ID } from '../../agent-compaction/agent-compaction-service.js';
import { runtimeLockHolder } from '../../session-lock.js';

const SERVER_SRC = path.resolve(__dirname, '../../../../');

/**
 * Ids named like a lock identity that are not one: the cloud link's OAuth
 * client id is sent to DorkOS Cloud's sign-in, never to the dispatcher.
 */
const NOT_LOCK_IDS = new Set(['dorkos-instance']);

/** Every non-test source file under the server's `src`, relative to it. */
function sources(dir = SERVER_SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path.relative(SERVER_SRC, full).split(path.sep).join('/')]
      : [];
  });
}

/** The ids a piece of code writes as a lock identity: a literal, a template's fixed head, a named constant. */
function writtenIds(code: string): string[] {
  const ids: string[] = [];
  for (const match of code.matchAll(/\bclientId:\s*'([^']+)'/g)) ids.push(match[1]!);
  // A template's fixed head stands for every id it makes.
  for (const match of code.matchAll(/\bclientId:\s*`([^`$]+)\$\{/g)) ids.push(`${match[1]}x`);
  for (const match of code.matchAll(
    /\b[A-Z_]*(?:CLIENT_ID|CLIENT_PREFIX|LOCK_PREFIX)\s*=\s*'([^']+)'/g
  )) {
    ids.push(match[1]!.endsWith(':') || match[1]!.endsWith('-') ? `${match[1]}x` : match[1]!);
  }
  for (const match of code.matchAll(/\bCLIENT_ID:\s*'([^']+)'/g)) ids.push(match[1]!);
  return ids;
}

describe('the ids DorkOS writes for its own callers', () => {
  it('every one the server writes is on the list', () => {
    const missing = sources().flatMap((rel) => {
      const text = fs.readFileSync(path.join(SERVER_SRC, rel), 'utf8');
      if (!/CLIENT_ID|CLIENT_PREFIX|LOCK_PREFIX|clientId:/.test(text)) return [];
      const { code } = lexWithoutComments(text, rel);
      return writtenIds(code)
        .filter((id) => !NOT_LOCK_IDS.has(id) && !isDorkosWindowId(id))
        .map((id) => `${rel}: ${id}`);
    });
    expect(missing).toEqual([]);
  });

  it('the named ones are on it', () => {
    for (const id of [
      chatClientId('3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e'),
      relayClientId('01KRUN0000000000000000000A'),
      `${EXTENSION_CLIENT_PREFIX}01KRUN0000000000000000000A`,
      `${HEARTBEAT_CLIENT_PREFIX}01KRUN0000000000000000000A`,
      'turn-port:01KRUN0000000000000000000A',
      runtimeLockHolder('a-chat'),
      // A browser hand-back is a wake since T7; a run saved before it still holds this id.
      'local-browser-hand-back',
      AGENT_COMPACTION_CLIENT_ID,
      ROOMS.CLIENT_ID,
    ]) {
      expect(isDorkosWindowId(id), id).toBe(true);
    }
  });

  it('a window a person’s app mints is not on it, and the rules catch made-up callers', () => {
    expect(isDorkosWindowId('web-7d1c2f00-0000-4000-8000-000000000001')).toBe(false);
    expect(isDorkosWindowId(crypto.randomUUID())).toBe(false);
    expect(writtenIds("dispatch({ clientId: 'new-caller' })")).toEqual(['new-caller']);
    expect(writtenIds('dispatch({ clientId: `fresh-${id}` })')).toEqual(['fresh-x']);
    expect(writtenIds("const NEW_CLIENT_ID = 'another';")).toEqual(['another']);
    expect(DORKOS_WINDOW_IDS.length + DORKOS_WINDOW_ID_PREFIXES.length).toBeGreaterThan(0);
  });
});

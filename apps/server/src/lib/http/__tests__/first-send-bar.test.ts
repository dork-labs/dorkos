/**
 * The bar a person's first Send clears on a chat folder (DOR-4440, ADR
 * 261125-114705 amendment 15): one helper over yes/no answers, the one origin
 * test the person bar and the `trustedOrigin` fact share, and the censuses that
 * keep `markedCrossSite` and the helper where they are.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonBarCopy } from '@dorkos/shared/capabilities';
import { env } from '../../../env.js';
import type { RequestFacts } from '../../../http/request-facts.js';
import { configManager, initConfigManager } from '../../../services/core/config-manager.js';
import {
  firstSendBar,
  firstSendBarAnswersOf,
  firstSendBarRefusal,
  isMarkedCrossSite,
  isTrustedRequestOrigin,
  type FirstSendBarAnswers,
} from '../person-bar.js';

const COPY: PersonBarCopy = {
  code: 'person_only',
  subject: 'chat folders',
  agent: 'Only a person can choose a chat folder.',
};
const OWN_ORIGIN = `http://localhost:${env.DORKOS_PORT}`;

let home: string;
beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-first-send-bar-')));
  initConfigManager(home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
beforeEach(() => configManager.set('auth', { enabled: false }));

/** A request from this computer with these headers. */
function facts(headers: Record<string, string>): RequestFacts {
  return {
    headers: { host: `localhost:${env.DORKOS_PORT}`, ...headers },
    peerAddress: '127.0.0.1',
    forwardedAddress: '127.0.0.1',
    connectionEncrypted: false,
    method: 'GET',
    ingress: 'direct',
    user: undefined,
    agentIdentity: undefined,
  };
}

/** Answers that all pass, with some replaced. */
function answers(over: Partial<Record<keyof FirstSendBarAnswers, unknown>> = {}) {
  const base = {
    markedCrossSite: false,
    trustedOrigin: true,
    sessionWhereRequired: true,
    trustedCaller: true,
  };
  const merged = { ...base, ...over };
  return Object.fromEntries(
    Object.entries(merged).map(([key, value]) => [key, vi.fn(() => value)])
  ) as unknown as Record<keyof FirstSendBarAnswers, ReturnType<typeof vi.fn>> & FirstSendBarAnswers;
}

describe('the origin test the bar and the fact share (Security M2)', () => {
  it.each([
    ['no Origin', undefined, true],
    ['this server’s own origin', OWN_ORIGIN, true],
    ['Origin: null', 'null', false],
    ['another origin of the same site', 'http://localhost:5173', false],
    ['another site', 'https://northwind.example', false],
  ])('%s', (_name, origin, trusted) => {
    expect(isTrustedRequestOrigin(origin)).toBe(trusted);
  });

  it('marks only an explicit cross-site word; a missing header is no', () => {
    expect(isMarkedCrossSite({ 'sec-fetch-site': 'cross-site' })).toBe(true);
    expect(isMarkedCrossSite({ 'sec-fetch-site': 'same-site' })).toBe(false);
    expect(isMarkedCrossSite({})).toBe(false);
  });
});

describe('firstSendBar', () => {
  it('passes only when every answer is exactly the passing one', () => {
    expect(firstSendBar(answers())).toBe('pass');
  });

  it('refuses in the bar’s order, asking nothing past the first refusal', () => {
    const crossSite = answers({ markedCrossSite: true });
    expect(firstSendBar(crossSite)).toBe('cross_site');
    expect(crossSite.sessionWhereRequired).not.toHaveBeenCalled();
    expect(firstSendBar(answers({ trustedOrigin: false }))).toBe('untrusted_origin');
    expect(firstSendBar(answers({ sessionWhereRequired: false }))).toBe('no_session');
    expect(firstSendBar(answers({ trustedCaller: false }))).toBe('not_a_person');
  });

  it('never passes on a missing answer, and never on the cross-site one alone (Security M3)', () => {
    expect(firstSendBar(answers({ markedCrossSite: undefined }))).toBe('cross_site');
    expect(firstSendBar(answers({ trustedOrigin: undefined }))).toBe('untrusted_origin');
    expect(firstSendBar(answers({ sessionWhereRequired: 'yes' }))).toBe('no_session');
    expect(firstSendBar(answers({ trustedCaller: 1 }))).toBe('not_a_person');
  });

  it('refuses no Sec-Fetch-Site with an untrusted Origin, from a request’s own facts', () => {
    const word = firstSendBar(
      firstSendBarAnswersOf(facts({ origin: 'http://localhost:5173' }), COPY.subject)
    );
    expect(word).toBe('untrusted_origin');
    expect(firstSendBar(firstSendBarAnswersOf(facts({}), COPY.subject))).toBe('pass');
  });

  it('answers each word with the hand routes’ exact status, code and words', () => {
    const said = (word: Parameters<typeof firstSendBarRefusal>[0]) => {
      const refusal = firstSendBarRefusal(word, COPY);
      return (
        refusal && { status: refusal.status, code: refusal.body.code, detail: refusal.body.detail }
      );
    };
    expect(said('pass')).toBeNull();
    const crossSite = {
      status: 403,
      code: 'person_only',
      detail: 'Open this from the DorkOS app.',
    };
    expect(said('cross_site')).toEqual(crossSite);
    expect(said('untrusted_origin')).toEqual(crossSite);
    expect(said('no_session')).toEqual({
      status: 403,
      code: 'person_only',
      detail: 'Only a person signed in to DorkOS can change chat folders.',
    });
    expect(said('not_a_person')).toEqual({ status: 403, code: 'person_only', detail: COPY.agent });
  });
});

describe('censuses (ADR 261125-114705, amendment 15)', () => {
  const repoRoot = fileURLToPath(new URL('../../../../../../', import.meta.url));
  /** Every non-test server source file that names `needle`. */
  function filesNaming(needle: string): string[] {
    return execFileSync('git', ['grep', '-l', '--untracked', needle, '--', 'apps/server/src'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((file) => file && !/__tests__\/|\.test\./.test(file))
      .sort();
  }

  it('lets nothing but the first-Send bar read markedCrossSite', () => {
    // Its no is the permissive answer: a second reader would treat it as a pass on its own.
    expect(filesNaming('markedCrossSite')).toEqual([
      'apps/server/src/lib/http/person-bar.ts',
      'apps/server/src/routes/capability-dispatch.ts',
      'apps/server/src/services/core/capabilities/context/request-facts.ts',
      // The commands list's reader type names it only to hand it to firstSendBar.
      'apps/server/src/services/core/runtime-doors/runtime-menu-capabilities.ts',
      'apps/server/src/startup/steps/capability-wiring/runtime-menu-reader.ts',
    ]);
  });

  it('names who calls firstSendBar: the chat-folder hand routes and commands.list', () => {
    expect(filesNaming('firstSendBar(')).toEqual([
      'apps/server/src/lib/http/person-bar.ts',
      'apps/server/src/routes/session-person-birth.ts',
      'apps/server/src/startup/steps/capability-wiring/command-chat-scope.ts',
      'apps/server/src/startup/steps/capability-wiring/runtime-menu-reader.ts',
    ]);
  });
});

/**
 * The two builders beside the request facts (spec `member-checks` §5.2, §5.4, §6.2;
 * spec `send-to-an-agent` §6.2): the space a call acts in, from the id boot
 * loaded and never made up (V6); and who is calling, in item 10's order, with an
 * agent token that does not resolve answering nobody and adding no refusal.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadLocalSpaceId,
  resetLocalSpaceIdForTests,
  SPACE_ID_FILENAME,
} from '../../../../lib/identity/space-id.js';
import { logger } from '../../../../lib/logger.js';
import {
  callerIdentityOf,
  spaceInCall,
  type CallerCredentialFacts,
  type CallerIdentity,
} from '../context/request-facts.js';

describe('spaceInCall', () => {
  let dorkHome: string;

  beforeEach(async () => {
    dorkHome = await fs.mkdtemp(path.join(os.tmpdir(), 'space-in-call-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetLocalSpaceIdForTests();
    await fs.rm(dorkHome, { recursive: true, force: true });
  });

  it('is the private space with no ref in code that never booted', () => {
    // Purpose: fails if a unit test, a script or the harness boot got a made-up space.
    expect(spaceInCall()).toEqual({ private: true });
  });

  it('V6: carries the booted id as a dork:space: ref, and the same one after a restart', async () => {
    // Purpose: fails if the ref were minted per call or changed across a restart.
    const id = await loadLocalSpaceId(dorkHome);
    expect(spaceInCall()).toEqual({ ref: `dork:space:${id}`, private: true });
    resetLocalSpaceIdForTests();
    await loadLocalSpaceId(dorkHome);
    expect(spaceInCall()).toEqual({ ref: `dork:space:${id}`, private: true });
  });

  it('V6: with an id file that cannot be used, is private with no ref and leaves the file alone', async () => {
    // Purpose: fails if an unusable id file made boot mint, replace or invent an id.
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const file = path.join(dorkHome, SPACE_ID_FILENAME);
    await fs.writeFile(file, 'not-a-ulid');
    await loadLocalSpaceId(dorkHome);
    expect(spaceInCall()).toEqual({ private: true });
    expect(await fs.readFile(file, 'utf8')).toBe('not-a-ulid');
  });
});

const AGENT: CallerCredentialFacts = { agentToken: { agentId: 'agent-example' } };
const UNRESOLVED: CallerCredentialFacts = { agentToken: { agentId: null } };
const PROGRAM: CallerCredentialFacts = {
  programKey: { accountId: 'account-example', keyId: 'key-example' },
};
const PEER: CallerCredentialFacts = { peer: 'local-token' };
const PERSON: CallerCredentialFacts = { person: { accountId: 'account-example' } };

const AS_AGENT: CallerIdentity = { kind: 'agent', agentId: 'agent-example' };
const AS_PROGRAM: CallerIdentity = {
  kind: 'program',
  accountId: 'account-example',
  keyId: 'key-example',
};
const AS_PEER: CallerIdentity = { kind: 'peer', credential: 'local-token' };
const AS_PERSON: CallerIdentity = { kind: 'person', accountId: 'account-example' };

describe('callerIdentityOf', () => {
  it.each<[string, CallerCredentialFacts, CallerIdentity | null]>([
    ['nothing', {}, null],
    ['an agent token alone', AGENT, AS_AGENT],
    ['a per-user key alone', PROGRAM, AS_PROGRAM],
    [
      'each peer credential alone: override key',
      { peer: 'override-key' },
      {
        kind: 'peer',
        credential: 'override-key',
      },
    ],
    ['each peer credential alone: local token', PEER, AS_PEER],
    [
      'each peer credential alone: legacy key',
      { peer: 'legacy-key' },
      {
        kind: 'peer',
        credential: 'legacy-key',
      },
    ],
    ['the person alone', PERSON, AS_PERSON],
    [
      'the person while no owner exists',
      { person: { accountId: null } },
      {
        kind: 'person',
        accountId: null,
      },
    ],
    ['an agent token and a key', { ...AGENT, ...PROGRAM }, AS_AGENT],
    ['an agent token and a peer credential', { ...AGENT, ...PEER }, AS_AGENT],
    ['an agent token and the person', { ...AGENT, ...PERSON }, AS_AGENT],
    ['a key and a peer credential', { ...PROGRAM, ...PEER }, AS_PROGRAM],
    ['a key and the person', { ...PROGRAM, ...PERSON }, AS_PROGRAM],
    ['a peer credential and the person', { ...PEER, ...PERSON }, AS_PEER],
    ['all four', { ...AGENT, ...PROGRAM, ...PEER, ...PERSON }, AS_AGENT],
  ])('%s', (_name, facts, expected) => {
    // Purpose: fails if a kind is read out of item 10's order, so a caller holding a
    // stronger-ranked credential were taken for a weaker one.
    expect(callerIdentityOf(facts)).toEqual(expected);
  });

  it('answers nobody for an agent token that did not resolve, whatever else the request holds', () => {
    // Purpose: fails if an unresolved agent token fell through to a key, a peer or the
    // person. The seam for D7: nobody here, and the refusal stays in the directory until D7.
    for (const others of [{}, PROGRAM, PEER, PERSON, { ...PROGRAM, ...PEER, ...PERSON }]) {
      expect(callerIdentityOf({ ...UNRESOLVED, ...others })).toBeNull();
    }
  });

  it('never carries more of a key than its account and id', () => {
    // Purpose: fails if anything else on a key's facts reached the caller value.
    const leaky = {
      programKey: { accountId: 'account-example', keyId: 'key-example', secret: 'sk-example' },
    } as CallerCredentialFacts;
    expect(callerIdentityOf(leaky)).toEqual(AS_PROGRAM);
  });
});

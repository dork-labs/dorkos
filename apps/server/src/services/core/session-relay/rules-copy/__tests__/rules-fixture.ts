/**
 * A made-up home key and the copies it signs, for the computer-side rules
 * copy tests (W10).
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
  encodeRulesCopyBody,
  type RulesCopy,
  type RulesCopyRules,
  type SignedRulesCopy,
} from '@dorkos/shared/wire/rules';

/** A home's key pair, and its public half raw as a pin holds it. */
export function homeKey(): { privateKey: KeyObject; raw: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'jwk' }).x!;
  return { privateKey, raw };
}

export const COMPUTER = 'cmp-otter';
export const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
export const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';

/** The rules a new owner's turn starts with: every list empty, the loosest level. */
export const RULES: RulesCopyRules = {
  agentId: AGENT,
  level: { asks: 'never', reach: 'everything' },
  ownBounds: null,
  tier: 'owner',
  marks: { outsider: false, teammate: [] },
  outsideText: { note: false, letThrough: false, chatRead: false },
  tools: { built: true, hidden: [], held: [], blockedAreas: [], blockedNote: '' },
  chosenFull: false,
  unattended: false,
  areas: {},
  protectedPaths: [],
  roots: [],
  readFolders: [],
  heldFolders: [],
  nativeAllow: [],
  repoConsent: { allowed: [], refused: [] },
  toolsVersion: null,
  mayRunGit: false,
  desk: null,
  devLinks: [],
  trustedPackagePaths: [],
  enabledExtensions: [],
};

/** A turn copy for {@link RUN}. */
export function copyOf(over: Partial<RulesCopy> = {}): RulesCopy {
  return {
    version: 1,
    computerId: COMPUTER,
    agentId: AGENT,
    runId: RUN,
    sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
    lifeMs: 60_000,
    phase: 'turn',
    rules: RULES,
    ...over,
  } as RulesCopy;
}

/** Sign a copy's canonical bytes (or any bytes) with `key`. */
export function signed(
  key: KeyObject,
  copy: RulesCopy | Uint8Array,
  runId: string = copy instanceof Uint8Array ? RUN : copy.runId
): SignedRulesCopy {
  let bytes: Uint8Array;
  if (copy instanceof Uint8Array) bytes = copy;
  else {
    const encoded = encodeRulesCopyBody(copy);
    if (!encoded.ok) throw new Error(encoded.reason);
    bytes = encoded.bytes;
  }
  return {
    runId,
    copy: new TextDecoder().decode(bytes),
    signature: sign(null, bytes, key).toString('base64url'),
  };
}

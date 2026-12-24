/**
 * The rules copy's labels and canonical bytes (spec `space-computer-contract`
 * §5.6, W10, proof G1): the label list is exact, it is read before anything is
 * parsed, and exactly one byte string stands for each copy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { relayWelcomeTranscript } from '../../session-relay.js';
import { relayLinkResponseTranscriptV2 } from '../link.js';
import {
  AGENT_RULES_LABEL_LINE,
  HOME_KEY_LABEL_LINES,
  SESSION_RELAY_LABEL_LINE,
  decodeRulesCopy,
  encodeRulesCopy,
  homeKeyLabelLine,
} from '../rules.js';

const enc = (text: string) => new TextEncoder().encode(text);

const BODY = { version: 3, agentId: 'agent-wren', computerId: 'cmp-otter', lifeMs: 60_000 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the label list', () => {
  it('is exactly the two lines the spec names, none a prefix of another', () => {
    expect(HOME_KEY_LABEL_LINES).toEqual(['dorkos-session-relay/v1\n', 'dorkos-agent-rules/v1\n']);
    for (const a of HOME_KEY_LABEL_LINES) {
      for (const b of HOME_KEY_LABEL_LINES) if (a !== b) expect(b.startsWith(a)).toBe(false);
    }
  });

  it('takes a whole listed line only, never a prefix or a longer line', () => {
    expect(homeKeyLabelLine(enc('dorkos-agent-rules/v1\n{}'))).toBe(AGENT_RULES_LABEL_LINE);
    expect(homeKeyLabelLine(enc('dorkos-session-relay/v1\nwelcome'))).toBe(
      SESSION_RELAY_LABEL_LINE
    );
    for (const text of [
      'dorkos-agent-rules/v1',
      'dorkos-agent-rules/v12\n{}',
      'dorkos-agent-rules/v1x\n{}',
      'dorkos-agent-rules/v\n{}',
      'dorkos-agent-rules/v2\n{}',
      'dorkos-relay-rekey-v1\nx',
      ' dorkos-agent-rules/v1\n{}',
      'x\ndorkos-agent-rules/v1\n',
      '',
    ]) {
      expect(homeKeyLabelLine(enc(text)), text).toBeNull();
    }
  });
});

describe('the canonical encoding', () => {
  it('writes the label line, then keys in order at every depth, with no spaces', () => {
    const bytes = encodeRulesCopy({ b: 1, a: { d: [true, null], c: 'x' } });
    expect(new TextDecoder().decode(bytes)).toBe(
      'dorkos-agent-rules/v1\n{"a":{"c":"x","d":[true,null]},"b":1}'
    );
    expect(decodeRulesCopy(bytes)).toEqual({
      ok: true,
      body: { a: { c: 'x', d: [true, null] }, b: 1 },
    });
  });

  it('refuses a duplicate key, keys out of order, or any other spelling', () => {
    for (const body of [
      '{"a":1,"a":1}',
      '{"a":1,"a":2}',
      '{"b":1,"a":1}',
      '{"a":{"d":1,"c":1}}',
      '{"a": 1}',
      '{"a":1.0}',
      '{"a":1}\n',
      '﻿{"a":1}',
      '[1]',
      'null',
      '{"a":',
    ]) {
      expect(decodeRulesCopy(enc(`${AGENT_RULES_LABEL_LINE}${body}`)), body).toEqual({
        ok: false,
        reason: 'encoding',
      });
    }
  });

  it('refuses an unlisted or other label before it parses anything', () => {
    const parse = vi.spyOn(JSON, 'parse');
    for (const label of [
      'dorkos-agent-rules/v2\n',
      'dorkos-agent-rules/v1',
      SESSION_RELAY_LABEL_LINE,
    ]) {
      expect(decodeRulesCopy(enc(`${label}{"a":1}`)), label).toEqual({
        ok: false,
        reason: 'label',
      });
    }
    expect(parse).not.toHaveBeenCalled();
  });

  it('never reads a relay transcript or a link answer as a copy (G1)', () => {
    const input = { helloText: '{"type":"hello"}', hubOrigin: 'https://home.example.invalid' };
    const linkInput = {
      hubOrigin: input.hubOrigin,
      codeHash: 'h',
      computerId: 'cmp-otter',
      computerKey: 'k',
      secretHash: 's',
    };
    for (const bytes of [
      relayWelcomeTranscript(input, 1, 'e'),
      relayLinkResponseTranscriptV2(linkInput, {
        hubKey: 'k',
        ownerAccountId: 'acct-heron',
        issuer: 'https://accounts.example.invalid',
        role: 'agent-computer',
        linkedVia: 'ssh-forward',
        dialPath: '/relay/computer',
      }),
    ]) {
      expect(decodeRulesCopy(bytes)).toEqual({ ok: false, reason: 'label' });
    }
    // And the reverse: a copy's first line is never the relay's.
    expect(homeKeyLabelLine(encodeRulesCopy(BODY))).toBe(AGENT_RULES_LABEL_LINE);
  });

  it('encodes nothing JSON cannot say exactly', () => {
    expect(() => encodeRulesCopy({ a: Number.NaN })).toThrow();
    expect(() => encodeRulesCopy({ a: new Date(0) as never })).toThrow();
  });
});

/**
 * The first-run boot decision on a build where the per-build default applies
 * (ADR 261122-133041): which notice prints, when its record is written, and
 * that nothing sends until a later boot, and never without a person seeing it.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  resolveTier1ChannelConsent,
  type ChannelDefaultFacts,
} from '@dorkos/shared/telemetry-consent';
import {
  decideTier1Boot,
  formatChannelTelemetryNotice,
  noticeReachesPerson,
  printTier1Notice,
  type Tier1BootChannel,
} from '../telemetry-first-run.js';

const VERSION = '0.146.0';
const FACTS: ChannelDefaultFacts = {
  installKind: 'npm',
  stamps: ['npm'],
  serverNeedsChoice: false,
  active: true,
};
const TTY: Tier1BootChannel = {
  channelDefault: 'inform',
  noticeReachesPerson: true,
  killSwitch: false,
};

type Snapshot = {
  userHasDecided: boolean;
  lastPromptedVersion: string | null;
  channelNotice?: unknown;
};

/** One boot: decide, report whether usage may send, then apply the writes. */
function boot(snapshot: Snapshot, channel: Tier1BootChannel, facts = FACTS) {
  const decision = decideTier1Boot(snapshot, VERSION, channel);
  const sends = resolveTier1ChannelConsent(snapshot, 'usage', {}, facts) && decision.sendGate;
  const next: Snapshot = {
    ...snapshot,
    ...(decision.lastPromptedVersionToWrite !== null && {
      lastPromptedVersion: decision.lastPromptedVersionToWrite,
    }),
    ...(decision.channelNoticeToWrite !== null && { channelNotice: decision.channelNoticeToWrite }),
  };
  return { decision, sends, next };
}

const FRESH: Snapshot = { userHasDecided: false, lastPromptedVersion: null };

describe('decideTier1Boot with the per-build default', () => {
  it('is today’s decision exactly while the default is off', () => {
    for (const snapshot of [FRESH, { userHasDecided: false, lastPromptedVersion: '0.120.0' }]) {
      const off = decideTier1Boot(snapshot, VERSION, {
        channelDefault: 'off',
        noticeReachesPerson: true,
        killSwitch: false,
      });
      expect(off).toEqual({ ...decideTier1Boot(snapshot, VERSION), notice: 'opt-in' });
      expect(off.channelNoticeToWrite).toBeNull();
    }
  });

  it('fresh install on a TTY: informs, records, sends nothing now and sends next boot', () => {
    const first = boot(FRESH, TTY);
    expect(first.sends).toBe(false);
    expect(first.decision).toMatchObject({
      showNotice: true,
      notice: 'channel-inform',
      lastPromptedVersionToWrite: VERSION,
      channelNoticeToWrite: { version: VERSION, informed: true, cardShown: false },
    });

    const second = boot(first.next, TTY);
    expect(second.decision.showNotice).toBe(false);
    expect(second.sends).toBe(true);
  });

  it('an upgrade that saw the old notice gets the new one before anything sends', () => {
    const first = boot({ userHasDecided: false, lastPromptedVersion: '0.120.0' }, TTY);
    expect(first.decision.sendGate).toBe(true);
    expect(first.sends).toBe(false);
    expect(first.decision.notice).toBe('channel-inform');
    expect(first.decision.lastPromptedVersionToWrite).toBeNull();
    expect(boot(first.next, TTY).sends).toBe(true);
  });

  it('with no TTY prints to the log only, records nothing, and never sends', () => {
    const headless: Tier1BootChannel = {
      channelDefault: 'inform',
      noticeReachesPerson: false,
      killSwitch: false,
    };
    let snapshot = FRESH;
    for (let i = 0; i < 3; i += 1) {
      const result = boot(snapshot, headless);
      expect(result.sends).toBe(false);
      expect(result.decision.channelNoticeToWrite).toBeNull();
      snapshot = result.next;
    }
  });

  it('in a gated region asks for a choice and still sends nothing after it is shown', () => {
    const gated: Tier1BootChannel = {
      channelDefault: 'choice',
      noticeReachesPerson: true,
      killSwitch: false,
    };
    const gatedFacts = { ...FACTS, serverNeedsChoice: true };
    const first = boot(FRESH, gated, gatedFacts);
    expect(first.decision.notice).toBe('channel-choice');
    expect(first.decision.channelNoticeToWrite).toMatchObject({ informed: false });
    expect(boot(first.next, gated, gatedFacts).sends).toBe(false);
  });

  it('with a kill switch on, prints today’s notice and records nothing', () => {
    const decision = decideTier1Boot(FRESH, VERSION, { ...TTY, killSwitch: true });
    expect(decision).toMatchObject({ notice: 'opt-in', channelNoticeToWrite: null });
  });

  it('leaves an install that answered alone', () => {
    const answered = { userHasDecided: true, lastPromptedVersion: null };
    expect(decideTier1Boot(answered, VERSION, TTY)).toMatchObject({
      showNotice: false,
      notice: 'opt-in',
      channelNoticeToWrite: null,
    });
  });
});

describe('noticeReachesPerson', () => {
  it('counts a terminal and the Docker log, never the desktop apps’ server output', () => {
    expect(noticeReachesPerson('npm', true)).toBe(true);
    expect(noticeReachesPerson('homebrew', true)).toBe(true);
    expect(noticeReachesPerson('npm', false)).toBe(false);
    expect(noticeReachesPerson('docker', false)).toBe(true);
    expect(noticeReachesPerson('desktop-mac', true)).toBe(false);
    expect(noticeReachesPerson('desktop-windows', true)).toBe(false);
  });
});

describe('printTier1Notice', () => {
  it('writes the notice to the terminal only when it is recorded as seen', () => {
    const write = vi.fn();
    printTier1Notice(
      {
        notice: 'channel-inform',
        channelNoticeToWrite: { version: VERSION, informed: true, cardShown: false },
      },
      write
    );
    expect(write).toHaveBeenCalledWith(expect.stringContaining('dorkos telemetry disable'));

    write.mockClear();
    printTier1Notice({ notice: 'channel-inform', channelNoticeToWrite: null }, write);
    printTier1Notice({ notice: 'opt-in', channelNoticeToWrite: null }, write);
    expect(write).not.toHaveBeenCalled();
  });
});

describe('formatChannelTelemetryNotice', () => {
  it('says how to turn it off, discloses the account link, and promises no content', () => {
    const inform = formatChannelTelemetryNotice('inform');
    expect(inform).toMatch(/starting the\s+next time DorkOS starts/);
    expect(inform).toContain('dorkos telemetry disable');
    expect(inform).toMatch(/linked to a DorkOS account/);
    expect(inform).toContain('Never your email or name.');
    expect(inform).toContain('No prompts, no code, no file paths, no chat content.');
  });

  it('asks before anything is sent in a gated region', () => {
    const choice = formatChannelTelemetryNotice('choice');
    expect(choice).toContain('Nothing is sent until you choose.');
    expect(choice).toContain('dorkos telemetry enable');
    expect(choice).not.toContain('dorkos telemetry disable');
  });
});

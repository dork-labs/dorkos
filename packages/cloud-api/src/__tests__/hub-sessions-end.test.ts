/**
 * The service asking a hub to sign everyone out: a counter and a "since" time
 * on the assignment, and the counter plus a list of saved-secret kinds on the
 * confirmation. The rules pinned here: both sides stay optional, an older
 * reader ignores them, the list is bounded, and nothing in it can carry a
 * name somebody typed or a secret's value.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  HUB_SECRET_SETTINGS_WRITTEN_MAX,
  HubAssignmentConfirmRequestSchema,
  HubAssignmentSchema,
  UNRECOGNISED,
} from '../index.js';

const fixturesRoot = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'v1');

function fixture(rel: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(fixturesRoot, rel), 'utf8')) as Record<string, unknown>;
}

const NEW_ASSIGNMENT_FIELDS = ['sessionsEndEpoch', 'sessionsEndExposureSince'] as const;
const NEW_CONFIRM_FIELDS = ['sessionsEndEpoch', 'secretSettingsWrittenSince'] as const;

/** The assigned branch as it was before these fields: how an older reader parses it. */
const olderAssigned = (HubAssignmentSchema.options[1] as z.ZodObject).omit(
  Object.fromEntries(NEW_ASSIGNMENT_FIELDS.map((field) => [field, true])) as never
);
const olderConfirm = (HubAssignmentConfirmRequestSchema as z.ZodObject).omit(
  Object.fromEntries(NEW_CONFIRM_FIELDS.map((field) => [field, true])) as never
);

describe('sign everyone out: the assignment', () => {
  it('carries the counter and the time the exposure began', () => {
    const read = HubAssignmentSchema.parse(fixture('hubs/assignment-sessions-end.json'));
    expect(read.state === 'assigned' && read.sessionsEndEpoch).toBe(1);
    expect(read.state === 'assigned' && read.sessionsEndExposureSince).toBe('2026-11-01T00:00:00Z');
  });

  it('parses an assignment from an older service with neither, which means nothing to do', () => {
    const older = HubAssignmentSchema.parse(fixture('hubs/assignment.json'));
    for (const field of NEW_ASSIGNMENT_FIELDS) expect(field in older, field).toBe(false);
  });

  it('stays a non-strict object, so an older hub reading it drops what it does not know', () => {
    const base = fixture('hubs/assignment-sessions-end.json');
    const read = HubAssignmentSchema.parse({ ...base, aFieldFromLater: true });
    expect('aFieldFromLater' in read).toBe(false);
    const confirm = HubAssignmentConfirmRequestSchema.parse({
      assignmentId: 'asg_0001',
      aFieldFromLater: true,
    });
    expect('aFieldFromLater' in confirm).toBe(false);
  });

  it('is ignored by a hub that predates it', () => {
    const read = olderAssigned.parse(fixture('hubs/assignment-sessions-end.json'));
    for (const field of NEW_ASSIGNMENT_FIELDS) expect(field in read, field).toBe(false);
    expect(read.assignmentId).toBe('asg_0001');
  });

  it('refuses a counter that is negative, fractional or not a number', () => {
    const base = fixture('hubs/assignment-sessions-end.json');
    for (const sessionsEndEpoch of [-1, 1.5, '2', null]) {
      expect(HubAssignmentSchema.safeParse({ ...base, sessionsEndEpoch }).success).toBe(false);
    }
  });
});

describe('sign everyone out: the confirmation', () => {
  it('confirms by naming the assignment, the hub`s public key and what it applied, never a secret', () => {
    // Moved here from hubs-and-directory.test.ts when the sign-out fields joined the request.
    expect(Object.keys(HubAssignmentConfirmRequestSchema.shape)).toEqual([
      'assignmentId',
      'signingPublicKey',
      ...NEW_CONFIRM_FIELDS,
    ]);
  });

  it('echoes the counter and lists saved secrets by kind, provider and time', () => {
    const read = HubAssignmentConfirmRequestSchema.parse(
      fixture('hubs/assignment-confirm-request-sessions-end.json')
    );
    expect(read.sessionsEndEpoch).toBe(1);
    expect(read.secretSettingsWrittenSince).toEqual([
      { kind: 'provider-key', provider: 'anthropic', writtenAt: '2026-11-02T10:02:00Z' },
      { kind: 'bot-token', provider: 'telegram', writtenAt: '2026-11-02T11:15:00Z' },
    ]);
  });

  it('is ignored by a service that predates it', () => {
    const read = olderConfirm.parse(fixture('hubs/assignment-confirm-request-sessions-end.json'));
    for (const field of NEW_CONFIRM_FIELDS) expect(field in read, field).toBe(false);
  });

  it('never keeps a value or a name, even if a hub sends one', () => {
    const read = HubAssignmentConfirmRequestSchema.parse({
      assignmentId: 'asg_0001',
      secretSettingsWrittenSince: [
        {
          kind: 'provider-key',
          provider: 'anthropic',
          writtenAt: '2026-11-02T10:02:00Z',
          value: 'sk-example-not-a-key',
          name: 'My work key',
        },
      ],
    });
    expect(read.secretSettingsWrittenSince?.[0]).toEqual({
      kind: 'provider-key',
      provider: 'anthropic',
      writtenAt: '2026-11-02T10:02:00Z',
    });
  });

  it('reads a kind or provider a newer hub added as unrecognised, and drops its text', () => {
    const read = HubAssignmentConfirmRequestSchema.parse({
      assignmentId: 'asg_0001',
      secretSettingsWrittenSince: [
        { kind: 'future-kind', provider: 'future-provider', writtenAt: '2026-11-02T10:02:00Z' },
      ],
    });
    expect(read.secretSettingsWrittenSince?.[0]).toMatchObject({
      kind: UNRECOGNISED,
      provider: UNRECOGNISED,
    });
  });

  it('refuses an unknown kind or provider longer than a name part', () => {
    const long = 'x'.repeat(65);
    for (const entry of [
      { kind: long, provider: 'anthropic' },
      { kind: 'provider-key', provider: long },
    ]) {
      const parsed = HubAssignmentConfirmRequestSchema.safeParse({
        assignmentId: 'asg_0001',
        secretSettingsWrittenSince: [{ ...entry, writtenAt: '2026-11-02T10:02:00Z' }],
      });
      expect(parsed.success).toBe(false);
    }
  });

  it('bounds the list', () => {
    const entry = { kind: 'provider-key', provider: 'openai', writtenAt: '2026-11-02T10:02:00Z' };
    const at = (count: number) =>
      HubAssignmentConfirmRequestSchema.safeParse({
        assignmentId: 'asg_0001',
        secretSettingsWrittenSince: Array.from({ length: count }, () => entry),
      }).success;
    expect(at(HUB_SECRET_SETTINGS_WRITTEN_MAX)).toBe(true);
    expect(at(HUB_SECRET_SETTINGS_WRITTEN_MAX + 1)).toBe(false);
  });
});

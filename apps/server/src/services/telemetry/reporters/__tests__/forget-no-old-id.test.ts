/**
 * "Forget this install" (DOR-5010): once the usage-data id changes, no payload
 * any reporter hands on carries the old id, nothing queued before the change
 * leaves under either id, and new events carry the new id. The install id is
 * never sent once the usage-data id has moved off it. A real temp data folder
 * holds both ids; a dispatcher double captures every batch.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INSTANCE_ID_FILENAME } from '../../../../lib/instance-id.js';
import {
  getOrCreateTelemetryId,
  completeAccountLink,
  resetTelemetryIdForTests,
  rotateTelemetryId,
  stageTelemetryIdChange,
} from '../../../../lib/identity/telemetry-id.js';
import type { AiTurnMetadata } from '../../index.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import {
  flushAiMetadata,
  registerAiMetadataReporter,
  reportAiTurn,
  shutdownAiMetadataReporter,
} from '../ai-metadata-reporter.js';
import { captureServerError, registerServerErrorReporting } from '../error-reporter.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../usage-reporter.js';

const INSTALL_ID = '0f1e2d3c-4b5a-4968-8776-655443322110';
const VERSION = '0.155.0';

type Sent = { event: string; distinctId?: string };

let dorkHome: string;
let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

/** Every event handed on since the last clear. */
function sent(): Sent[] {
  return deliver.mock.calls.flatMap(([, events]) => events as Sent[]);
}

/** Every batch handed on since the last clear, as the JSON that would leave. */
function wire(): string {
  return JSON.stringify(deliver.mock.calls);
}

function turn(): AiTurnMetadata {
  return {
    runtime: 'claude-code',
    model: 'made-up-model',
    latencyMs: 900,
    failed: false,
    toolCalls: [],
  };
}

beforeEach(() => {
  resetTelemetryIdForTests();
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'forget-no-old-id-'));
  fs.writeFileSync(path.join(dorkHome, INSTANCE_ID_FILENAME), INSTALL_ID);
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
});

afterEach(async () => {
  await shutdownUsageReporter();
  await shutdownAiMetadataReporter();
  registerServerErrorReporting({
    consent: false,
    isConsentLive: () => false,
    version: VERSION,
    environment: 'test',
    cwd: dorkHome,
    dorkHome,
  });
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('after the usage-data id changes', () => {
  it('the usage reporter drops what was queued and sends only the new id, its group identified fresh', async () => {
    registerUsageReporter({
      enabled: true,
      isConsentLive: () => true,
      isAnalyticsLinkedToAccount: () => true,
      installGroupFacts: () => ({
        os: 'darwin',
        arch: 'arm64',
        channel: 'desktop',
        runtimeKinds: ['claude-code'],
      }),
      dorkHome,
      dorkosVersion: VERSION,
      deliver,
      flushIntervalMs: 3_600_000,
    });
    // The account link carried the seeded id (DOR-5723).
    await completeAccountLink(dorkHome, INSTALL_ID);
    // Sent before the forget, under the seeded id (the install id), and its
    // group identified for today.
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
    await flushUsageEvents();
    expect(sent().map((e) => e.distinctId)).toEqual([INSTALL_ID, INSTALL_ID]);

    reportUsageEvent({ event: 'session_created', properties: { runtime: 'claude-code' } });
    const { previous, current } = await rotateTelemetryId(dorkHome);
    expect(previous).toBe(INSTALL_ID);
    deliver.mockClear();

    await flushUsageEvents();
    expect(deliver).not.toHaveBeenCalled();

    // A fresh link carries the new id; only then may it join the account.
    await completeAccountLink(dorkHome, current);
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'opencode' } });
    await flushUsageEvents();
    expect(sent().map((e) => e.event)).toEqual(['session_created', '$groupidentify']);
    expect(sent().every((e) => e.distinctId === current)).toBe(true);
    expect(wire()).not.toContain(previous);
    // Only the event reported after the change left.
    expect(wire()).toContain('"runtime":"opencode"');
    expect(wire()).not.toContain('"runtime":"claude-code"');
  });

  it.each(['commit', 'cancel'] as const)(
    'the usage reporter waits while a linked forget asks, then follows its %s',
    async (outcome) => {
      registerUsageReporter({
        enabled: true,
        isConsentLive: () => true,
        dorkHome,
        dorkosVersion: VERSION,
        deliver,
        flushIntervalMs: 3_600_000,
      });
      const change = await stageTelemetryIdChange(dorkHome);
      reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
      const flushing = flushUsageEvents();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(deliver).not.toHaveBeenCalled();

      await change[outcome]();
      await flushing;

      // Accepted: dropped, so the old id never leaves again. Refused: sent, so nothing is lost.
      expect(sent().map((e) => e.distinctId)).toEqual(outcome === 'commit' ? [] : [INSTALL_ID]);
    }
  );

  it('the AI-metadata reporter drops what was queued and sends only the new id', async () => {
    registerAiMetadataReporter({
      enabled: true,
      isConsentLive: () => true,
      dorkHome,
      dorkosVersion: VERSION,
      deliver,
      flushIntervalMs: 3_600_000,
      traceSampleRate: 0,
    });
    reportAiTurn(turn());
    await flushAiMetadata();
    const old = await getOrCreateTelemetryId(dorkHome);
    expect(wire()).toContain(old);

    reportAiTurn(turn());
    const { current } = await rotateTelemetryId(dorkHome);
    deliver.mockClear();
    await flushAiMetadata();
    expect(deliver).not.toHaveBeenCalled();

    reportAiTurn(turn());
    await flushAiMetadata();
    expect(sent().length).toBeGreaterThan(0);
    expect(sent().every((e) => e.distinctId === current)).toBe(true);
    expect(wire()).not.toContain(old);
  });

  it('the error reporter sends only the new id', async () => {
    registerServerErrorReporting({
      consent: true,
      isConsentLive: () => true,
      version: VERSION,
      environment: 'test',
      cwd: dorkHome,
      dorkHome,
      deliver,
    });
    await captureServerError(new Error('before'));
    expect(sent().map((e) => e.distinctId)).toEqual([INSTALL_ID]);

    const { current } = await rotateTelemetryId(dorkHome);
    deliver.mockClear();
    await captureServerError(new TypeError('after'));

    expect(sent().map((e) => e.distinctId)).toEqual([current]);
    expect(wire()).not.toContain(INSTALL_ID);
  });
});

/**
 * @vitest-environment node
 *
 * When DorkOS's engine counts as on for usage data (DOR-5695): switched on and
 * able to run, as far as this computer already knows, with no request made.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';

import { initConfigManager } from '../../../core/config-manager.js';
import { doeCreditsInUse } from '../auto-model.js';
import { doeCountsAsOn } from '../telemetry-readiness.js';

/** Any own inference; the injected `configured` read decides what it means. */
const OWN = { source: 'api-key' } as unknown as DoeInferenceConfig;

/** A valid model on this computer, which needs no key and no account. */
const LOCAL_MODEL: DoeInferenceConfig = {
  source: 'local',
  provider: 'ollama',
  protocol: 'openai-chat-completions',
  endpoint: 'http://localhost:11434/v1',
  model: 'example-model',
  contextWindow: 8192,
  maxOutputTokens: 1024,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('doeCountsAsOn', () => {
  it('is no while the engine is switched off, whatever else holds', () => {
    const yes = () => true;
    const deps = { configured: yes, creditsInUse: yes, creditsPick: yes };
    expect(doeCountsAsOn({ enabled: false, inference: OWN }, deps)).toBe(false);
    expect(doeCountsAsOn({ enabled: false, inference: null }, deps)).toBe(false);
  });

  it('follows its own model when one is set up', () => {
    const on = { enabled: true, inference: OWN };
    expect(doeCountsAsOn(on, { configured: () => true })).toBe(true);
    expect(doeCountsAsOn(on, { configured: () => false })).toBe(false);
  });

  it('on credits, is yes only when the cached catalog already has a model to pick', () => {
    const credits = { enabled: true, inference: null };
    expect(doeCountsAsOn(credits, { creditsInUse: () => true, creditsPick: () => true })).toBe(
      true
    );
    // Nothing cached yet (an offline boot, no catalog): not known, so no.
    expect(doeCountsAsOn(credits, { creditsInUse: () => true, creditsPick: () => false })).toBe(
      false
    );
    expect(doeCountsAsOn(credits, { creditsInUse: () => false, creditsPick: () => true })).toBe(
      false
    );
  });

  it('counts a read that throws as no', () => {
    const boom = () => {
      throw new Error('unreadable');
    };
    expect(doeCountsAsOn({ enabled: true, inference: OWN }, { configured: boom })).toBe(false);
    expect(doeCountsAsOn({ enabled: true, inference: null }, { creditsInUse: boom })).toBe(false);
  });

  it('makes no network request with its real reads, and answers at once', async () => {
    // A real throwaway config, so the credits reads below answer for real.
    const root = await mkdtemp(path.join(os.tmpdir(), 'doe-telemetry-readiness-'));
    initConfigManager(path.join(root, 'config'));
    // The credits read works here: its no below is an answer, not a throw.
    expect(doeCreditsInUse()).toBe(false);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const httpSpy = vi.spyOn(http, 'request');
    const httpsSpy = vi.spyOn(https, 'request');

    // A real, valid own model: the real `inspectDoeInference` must say yes,
    // so this is an answer, not a read that threw and was swallowed.
    expect(doeCountsAsOn({ enabled: true, inference: LOCAL_MODEL })).toBe(true);
    // A fresh config, credits not in use: the real reads say no.
    expect(doeCountsAsOn({ enabled: true, inference: null })).toBe(false);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(httpSpy).not.toHaveBeenCalled();
    expect(httpsSpy).not.toHaveBeenCalled();
    await rm(root, { recursive: true, force: true });
  });
});

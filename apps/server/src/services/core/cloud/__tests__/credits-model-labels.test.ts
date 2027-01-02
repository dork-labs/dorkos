import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createCloudApiClient } from '@dork-labs/cloud-api/client';
import {
  __resetCreditsModelsForTests,
  creditsModelOptions,
  readCreditsCatalogWithContext,
} from '../credits-models.js';

it('keeps selectable editions distinct on a fresh read and after an offline restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-labels-'));
  const storePath = path.join(dir, 'models.json');
  const entries: [id: string, label: string, suppliedName?: string][] = [
    ['claude-lark-8', 'Claude Lark 8'],
    ['claude-lark-8[1m]', 'Claude Lark 8 · 1M variant'],
    ['claude-lark-8-2-20260310', 'Claude Lark 8.2 · 2026-03-10'],
    ['claude-lark-8-2[1m]', 'Claude Lark 8.2 · 1M variant'],
    ['md_opaque', 'md_opaque'],
    ['claude-lark-9', 'Chosen name', 'Chosen name'],
    ['claude-lark-7', 'claude-lark-7'],
    ['md_other', 'Claude  Lark 7', 'Claude  Lark 7'],
  ];
  const models = entries.map(([id, , displayName = id]) => ({
    id,
    displayName,
    protocols: ['anthropicMessages'],
    contextWindow: 1000000,
    maxOutputTokens: 8192,
    supports: { tools: true, promptCaching: true, streaming: true, thinking: false },
  }));
  try {
    let offline = false;
    const client = createCloudApiClient({
      baseUrl: 'https://cloud.example.invalid',
      token: 'ik',
      fetch: async () =>
        offline
          ? new Response(null, { status: 503 })
          : Response.json({ catalogVersion: 'cv_1', models }),
    });
    for (const stale of [false, true]) {
      offline = stale;
      __resetCreditsModelsForTests({ storePath });
      const read = await readCreditsCatalogWithContext(
        false,
        { client, isCurrent: () => true },
        'link'
      );
      expect(read?.fresh).toBe(!stale);
      const options = creditsModelOptions(read?.models ?? [], 'anthropic-messages');
      expect(options.map((m) => [m.value, m.displayName])).toEqual(
        entries.map(([id, name]) => [id, name])
      );
      expect(JSON.parse(fs.readFileSync(storePath, 'utf8')).models).toEqual(models);
    }
  } finally {
    __resetCreditsModelsForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

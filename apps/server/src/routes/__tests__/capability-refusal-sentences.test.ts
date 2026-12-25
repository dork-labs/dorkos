/**
 * A refusal sentence that names the item it refuses (DOR-4978, mount gap 3):
 * declared on the capability's `httpErrors`, filled by the mount only from the
 * input the capability's own schema accepted, cleaned and cut.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../services/core/capabilities/index.js';
import {
  FILLED_VALUE_MAX_CHARS,
  assertRefusalSentences,
  declaredRefusal,
  describeHttpError,
  filledValue,
} from '../../services/core/capabilities/declarations/refusal-sentences.js';

/** The handler's own words, which HTTP never sends. */
const HANDLER_WORDS = 'raw upstream text: ENOENT /secret/path';

const widgetAdd = defineCapability({
  id: 'widgets.add',
  title: 'Add a widget',
  description: 'Test capability: always refuses, naming the widget.',
  tier: 'act',
  area: null,
  areaNote: 'test capability',
  input: z.object({ id: z.string().trim().min(1), count: z.number().optional() }),
  output: z.unknown(),
  surfaces: { http: { method: 'post', path: '/api/widgets', success: 201 } },
  httpErrors: {
    409: {
      description: 'A widget already has that id (`conflict`).',
      says: {
        WIDGET_TAKEN: { code: 'conflict', detail: "A widget called '{id}' already exists." },
      },
    },
  },
  invoke: async () => {
    // The payload also carries an `id` of its own: never the one a sentence shows.
    throw new CapabilityToolError({ code: 'WIDGET_TAKEN', error: HANDLER_WORDS, id: 'payload-id' });
  },
});

const domain: CapabilityDomain = { name: 'widgets', capabilities: [widgetAdd] };
const target = swappableServer();

describe('a declared refusal sentence over the mount', () => {
  // The `/api` chain reads the login setting: a real config in a throwaway home, as on a fresh install.
  let home: string;
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-sentences-'));
    initConfigManager(home);
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  beforeEach(() => {
    target.mount(honoGroupListener([capabilityGroup(domain)]));
  });

  it('answers the exact status, code and filled sentence', async () => {
    const res = await request(target.server).post('/api/widgets').send({ id: 'gizmo' });

    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      status: 409,
      code: 'conflict',
      detail: "A widget called 'gizmo' already exists.",
    });
    expect(JSON.stringify(res.body)).not.toContain(HANDLER_WORDS);
  });

  it('fills from the value the schema accepted, not the raw body or the refusal', async () => {
    const res = await request(target.server)
      .post('/api/widgets')
      .send({ id: '  gizmo  ', extra: 'evil' });

    expect(res.body.detail).toBe("A widget called 'gizmo' already exists.");
  });

  it('strips control and format characters and cuts an over-long value', async () => {
    const long = `a\u0007b\nc\u202Ed\u200B${'x'.repeat(200)}`;

    const res = await request(target.server).post('/api/widgets').send({ id: long });

    const shown = `abcd${'x'.repeat(FILLED_VALUE_MAX_CHARS - 5)}…`;
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe(`A widget called '${shown}' already exists.`);
  });
});

describe('declaredRefusal', () => {
  const refusal = { code: 'WIDGET_TAKEN', error: HANDLER_WORDS };

  it('fills nothing from input the schema refuses', () => {
    expect(declaredRefusal(widgetAdd, refusal, { id: 42 })).toBeUndefined();
  });

  it('fills nothing from a field the schema does not declare', () => {
    const named = {
      ...widgetAdd,
      httpErrors: {
        409: {
          description: '',
          says: { WIDGET_TAKEN: { code: 'conflict' as const, detail: 'Hi {name}.' } },
        },
      },
    };
    expect(declaredRefusal(named, refusal, { id: 'a', name: 'smuggled' })).toBeUndefined();
  });

  it('declines a code it does not declare, leaving the fixed table', () => {
    expect(declaredRefusal(widgetAdd, { code: 'OTHER' }, { id: 'a' })).toBeUndefined();
  });

  it('shows a number, never an object', () => {
    expect(filledValue(7)).toBe('7');
    expect(filledValue({ toString: () => 'x' })).toBeUndefined();
    expect(filledValue('\u0000\u0007')).toBeUndefined();
  });
});

describe('assertRefusalSentences', () => {
  const withSays = (
    status: 404 | 409,
    tool: string,
    code: 'conflict' | 'not_found',
    detail: string
  ) => ({
    ...widgetAdd,
    httpErrors: { [status]: { description: '', says: { [tool]: { code, detail } } } },
  });

  it('accepts a sentence it can send as written', () => {
    expect(() => assertRefusalSentences(widgetAdd)).not.toThrow();
  });

  it('refuses a placeholder that names no input field', () => {
    expect(() =>
      assertRefusalSentences(withSays(409, 'WIDGET_TAKEN', 'conflict', '{name}'))
    ).toThrow(/\{name\} names no field/);
  });

  it('refuses a code whose status is not the one it sits under', () => {
    expect(() => assertRefusalSentences(withSays(404, 'WIDGET_TAKEN', 'conflict', 'x'))).toThrow(
      /not a 404 code/
    );
  });

  it('refuses a tool code not in upper case', () => {
    expect(() => assertRefusalSentences(withSays(409, 'widget_taken', 'conflict', 'x'))).toThrow(
      /upper case/
    );
  });
});

describe('describeHttpError', () => {
  it('documents the code, the tool code and the sentence as declared', () => {
    const text = describeHttpError(widgetAdd.httpErrors![409]!);
    expect(text).toContain("`conflict` (`WIDGET_TAKEN`): “A widget called '{id}' already exists.”");
    expect(text).toContain(`cut to ${FILLED_VALUE_MAX_CHARS} characters`);
  });
});

describe('a rebuilt refusal (httpErrors.rebuilds, DOR-4978)', () => {
  const sent = { status: 403, code: 'person_only', detail: 'Only a person can change those' };
  const declaring = {
    input: z.object({}),
    httpErrors: {
      403: {
        description: 'Test refusals.',
        rebuilds: { SETTINGS_REFUSED: (payload: unknown) => (payload as { r?: never }).r },
      },
    },
  } as const;

  it('sends what the reader read, and only a status the capability documents', () => {
    expect(declaredRefusal(declaring, { code: 'SETTINGS_REFUSED', r: sent }, {})).toEqual(sent);
    const undocumented = { ...sent, status: 409 };
    expect(declaredRefusal(declaring, { code: 'SETTINGS_REFUSED', r: undocumented }, {})).toBe(
      undefined
    );
  });

  it("leaves a refusal the reader won't read to the mount's table", () => {
    expect(declaredRefusal(declaring, { code: 'SETTINGS_REFUSED' }, {})).toBe(undefined);
  });
});

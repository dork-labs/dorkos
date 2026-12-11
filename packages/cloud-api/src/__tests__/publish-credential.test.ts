/**
 * A linked machine asking DorkOS Cloud for its DorkOS Publish key
 * (`publish-credential.ts`): the route, the one-time key, the tolerant
 * abilities and the refusal an older reader still survives.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  hasPublishAbility,
  ONE_TIME_CREDENTIAL_META,
  ProblemCodeSchema,
  ProblemSchema,
  PublishCredentialRequestSchema,
  PublishCredentialSchema,
  UNRECOGNISED,
  V1_ROUTES,
} from '../index.js';

const fixturesRoot = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'v1');

/** Read one fixture as a plain object. */
function fixture(rel: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(fixturesRoot, rel), 'utf8')) as Record<string, unknown>;
}

describe('the publish credential route', () => {
  it('hangs off the instance paths, not the Publish API`s own', () => {
    expect(V1_ROUTES.instancesPublishCredential).toBe('/v1/instances/publish-credential');
    expect(V1_ROUTES.instancesPublishCredential.startsWith('/v1/publish')).toBe(false);
  });

  it('takes an empty body, and names no machine in it', () => {
    expect(PublishCredentialRequestSchema.parse({})).toEqual({});
    expect(Object.keys(PublishCredentialRequestSchema.shape)).toEqual([]);
    // A later service may read optional fields; an id sent today is dropped,
    // so it can never choose the machine.
    expect(PublishCredentialRequestSchema.parse({ instanceId: 'other' })).toEqual({});
  });
});

describe('the publish credential', () => {
  it('reads the fixture, with stage one`s three abilities and no share', () => {
    const credential = PublishCredentialSchema.parse(fixture('instances/publish-credential.json'));
    expect(credential.abilities).toEqual(['pages:read', 'pages:publish', 'pages:narrow']);
    expect(hasPublishAbility(credential.abilities, 'pages:share')).toBe(false);
    expect(hasPublishAbility(credential.abilities, 'pages:publish')).toBe(true);
  });

  it('marks the key, and only the key, as a one-time credential', () => {
    const marked = Object.entries(PublishCredentialSchema.shape)
      .filter(([, field]) => z.globalRegistry.get(field)?.[ONE_TIME_CREDENTIAL_META] === true)
      .map(([name]) => name);
    expect(marked).toEqual(['key']);
  });

  it('reads an ability this release does not know as unrecognised, granting nothing', () => {
    const credential = PublishCredentialSchema.parse({
      ...fixture('instances/publish-credential.json'),
      abilities: ['pages:read', 'pages:everything'],
    });
    expect(credential.abilities).toEqual(['pages:read', UNRECOGNISED]);
    expect(hasPublishAbility(credential.abilities, 'pages:publish')).toBe(false);
  });

  it('refuses an origin that is not https', () => {
    const result = PublishCredentialSchema.safeParse({
      ...fixture('instances/publish-credential.json'),
      apiOrigin: 'http://publish.example.invalid',
    });
    expect(result.success).toBe(false);
  });

  it('refuses an answer with no key', () => {
    const { key: _key, ...rest } = fixture('instances/publish-credential.json');
    expect(PublishCredentialSchema.safeParse(rest).success).toBe(false);
    expect(
      PublishCredentialSchema.safeParse({
        ...fixture('instances/publish-credential.json'),
        key: '',
      }).success
    ).toBe(false);
  });
});

describe('the publish_not_enabled refusal', () => {
  it('is a code, and the fixture reads as a Problem', () => {
    expect(ProblemCodeSchema.options).toContain('publish_not_enabled');
    const problem = ProblemSchema.parse(fixture('problem/publish-not-enabled.json'));
    expect(problem).toMatchObject({ code: 'publish_not_enabled', status: 403 });
  });

  it('is not a Problem to a reader from before it, so that reader keeps the raw body', () => {
    const older = ProblemSchema.extend({
      code: z.enum(ProblemCodeSchema.options.filter((code) => code !== 'publish_not_enabled')),
    });
    expect(older.safeParse(fixture('problem/publish-not-enabled.json')).success).toBe(false);
  });
});

describe('the plan_required refusal', () => {
  it('is a code, and the fixture reads as a Problem with no field of its own', () => {
    expect(ProblemCodeSchema.options).toContain('plan_required');
    const problem = ProblemSchema.parse(fixture('problem/plan-required.json'));
    expect(problem).toMatchObject({ code: 'plan_required', status: 403 });
    expect(Object.keys(problem).sort()).toEqual(['code', 'detail', 'status', 'title']);
  });

  it('is not a Problem to a reader from before it, so that reader keeps the raw body', () => {
    const older = ProblemSchema.extend({
      code: z.enum(ProblemCodeSchema.options.filter((code) => code !== 'plan_required')),
    });
    expect(older.safeParse(fixture('problem/plan-required.json')).success).toBe(false);
  });
});

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSpec, type OpenApiDocument } from '../api-lint/document.ts';
import { verbPathItems } from '../api-lint/rules.ts';
import { VERB_PATH_EXCEPTIONS } from '../api-lint/verb-path-exceptions.ts';
import {
  INTERNAL_PART_PATH,
  PUBLISHED_DOCUMENT_PATH,
  mergeInternalPart,
} from '../../packages/api-client/scripts/api-document.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path: string) => parseSpec(readFileSync(join(ROOT, path), 'utf8'), path);

/** A document with a POST at each path. */
const docOf = (paths: string[]) =>
  ({
    openapi: '3.1.0',
    paths: Object.fromEntries(paths.map((path) => [path, { post: { responses: {} } }])),
  }) as unknown as OpenApiDocument;

describe('verb-path exceptions', () => {
  it('skips only the exact named paths, never the word elsewhere', () => {
    const doc = docOf([
      '/api/auth/api-key/create',
      '/api/auth/api-key/update',
      '/api/hub/link',
      '/api/hub/computers/link',
      '/api/auth/api-key/create/extra',
    ]);
    expect(verbPathItems(doc)).toEqual({
      hub: ['/api/hub/computers/link (link)'],
      auth: ['/api/auth/api-key/create/extra (create)'],
    });
  });

  it('gives every entry a real reason', () => {
    for (const [path, reason] of VERB_PATH_EXCEPTIONS) {
      expect(reason.trim().length, `${path} needs a reason`).toBeGreaterThan(20);
    }
  });

  it('names only paths the committed document has: drop an entry once its path goes', () => {
    const doc = mergeInternalPart(read(PUBLISHED_DOCUMENT_PATH), read(INTERNAL_PART_PATH));
    const missing = [...VERB_PATH_EXCEPTIONS.keys()].filter((path) => !(path in doc.paths));
    expect(missing).toEqual([]);
  });
});

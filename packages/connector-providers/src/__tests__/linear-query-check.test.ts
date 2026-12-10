/**
 * The read-only Linear query check, rule by rule (DOR-5645). The fixture is every GraphQL
 * document flow's Linear adapter sends (marketplace
 * `plugins/flow/skills/linear-adapter/adapter.ts` at `25d00a05a6`): each read passes, each
 * write is refused. The hosted service runs this same module, so these rows are its rows too.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import documents from './fixtures/flow-linear-documents.json' with { type: 'json' };
import {
  MAX_QUERY_BYTES,
  MAX_QUERY_DEPTH,
  MAX_QUERY_FIELDS,
  MAX_VALUE_DEPTH,
  MAX_VARIABLES_BYTES,
  checkLinearQuery,
  type LinearQueryRefusalRule,
} from '../linear-query-check.js';

/** The rule a document breaks, or `ok`. */
function verdict(document: string, variables?: unknown): LinearQueryRefusalRule | 'ok' {
  const result = checkLinearQuery(document, variables);
  return result.ok ? 'ok' : result.rule;
}

/** A field nested `levels` deep: `a { a { … id } }`. */
function nested(levels: number): string {
  return `${'a { '.repeat(levels - 1)}id${' }'.repeat(levels - 1)}`;
}

describe("flow's own documents", () => {
  it.each(Object.entries(documents.reads))('lets the read %s through', (_name, document) => {
    expect(verdict(document)).toBe('ok');
  });

  it.each(Object.entries(documents.writes))('refuses the write %s', (_name, document) => {
    expect(verdict(document)).toBe('not_a_query');
  });
});

describe('the parse rules', () => {
  it.each([
    ['text that does not parse', 'query { issue(id: "x") { id }', 'unparseable'],
    ['an empty document', '', 'unparseable'],
    [
      'two queries, even when both are named',
      'query A { viewer { id } } query B { viewer { id } }',
      'not_one_operation',
    ],
    ['a document with no operation', 'fragment F on User { id }', 'not_one_operation'],
    ['a named mutation', 'mutation M { issueDelete(id: "x") { success } }', 'not_a_query'],
    ['an anonymous mutation', 'mutation { issueDelete(id: "x") { success } }', 'not_a_query'],
    ['a subscription', 'subscription { issueChanged { id } }', 'not_a_query'],
    [
      'a query beside a mutation',
      'query { viewer { id } } mutation { issueDelete(id: "x") { success } }',
      'not_one_operation',
    ],
    ['a type definition', 'query { viewer { id } } type T { a: Int }', 'other_definition'],
    ['a schema extension', 'query { viewer { id } } extend schema @x', 'other_definition'],
    ['a directive other than include or skip', 'query { viewer @live { id } }', 'directive'],
    ['a directive on the operation', 'query Q @cached { viewer { id } }', 'directive'],
    [
      'a fragment typed on Mutation',
      'query { ...F } fragment F on Mutation { issueDelete(id: "x") { success } }',
      'root_type_fragment',
    ],
    [
      'an inline fragment typed on Subscription',
      'query { ... on Subscription { issueChanged { id } } }',
      'root_type_fragment',
    ],
    [
      'a spread of a fragment that is not defined',
      'query { viewer { ...Missing } }',
      'fragment_missing',
    ],
    [
      'a fragment that spreads itself',
      'query { viewer { ...F } } fragment F on User { id ...F }',
      'fragment_cycle',
    ],
    [
      'two fragments that spread each other',
      'query { viewer { ...F } } fragment F on User { ...G } fragment G on User { ...F }',
      'fragment_cycle',
    ],
    [
      'a fragment nothing uses',
      'query { viewer { id } } fragment F on User { id }',
      'fragment_unused',
    ],
    [
      'two fragments with one name',
      'query { viewer { ...F } } fragment F on User { id } fragment F on User { name }',
      'duplicate_fragment',
    ],
    [
      'a variable with a reserved name',
      'query Q($__proto__: String) { viewer { id } }',
      'reserved_variable',
    ],
    ['__schema', 'query { __schema { types { name } } }', 'introspection'],
    ['__type', 'query { __type(name: "Issue") { name } }', 'introspection'],
  ])('refuses %s', (_what, document, rule) => {
    expect(verdict(document)).toBe(rule);
  });

  it('allows __typename, aliases, and include and skip', () => {
    expect(
      verdict(
        'query Q($s: Boolean!) { me: viewer { __typename id @skip(if: $s) n: name @include(if: true) } }'
      )
    ).toBe('ok');
  });

  it('finds introspection hidden in a fragment', () => {
    expect(verdict('query { ...F } fragment F on Query { __schema { types { name } } }')).toBe(
      'introspection'
    );
  });
});

describe('the caps', () => {
  it('refuses a document over the byte cap before it parses', () => {
    const long = `query { viewer { ${'id '.repeat(MAX_QUERY_BYTES)}} }`;
    expect(verdict(long)).toBe('too_long');
  });

  it('refuses a document over the token cap even when it fits the byte cap', () => {
    // 2001 one-letter fields fit in about 4 KB but pass the token cap, so the parser stops.
    const document = `query{${'a,'.repeat(2001)}}`;
    expect(Buffer.byteLength(document)).toBeLessThanOrEqual(MAX_QUERY_BYTES);
    expect(verdict(document)).toBe('unparseable');
  });

  it('holds the depth cap, and counts depth hidden in fragments', () => {
    expect(verdict(`query { ${nested(MAX_QUERY_DEPTH)} }`)).toBe('ok');
    expect(verdict(`query { ${nested(MAX_QUERY_DEPTH + 1)} }`)).toBe('too_deep');
    // `a` is level 1, so the fragment's fields start at level 2 and reach MAX + 1.
    expect(verdict(`query { a { ...F } } fragment F on X { ${nested(MAX_QUERY_DEPTH - 1)} }`)).toBe(
      'ok'
    );
    expect(verdict(`query { a { ...F } } fragment F on X { ${nested(MAX_QUERY_DEPTH)} }`)).toBe(
      'too_deep'
    );
    // Nested inline fragments count as levels, so they can't stand in for depth.
    const inline = `${'... { '.repeat(MAX_QUERY_DEPTH)}id${' }'.repeat(MAX_QUERY_DEPTH)}`;
    expect(verdict(`query { ${inline} }`)).toBe('too_deep');
  });

  it('caps how deep list and object values nest in an argument', () => {
    const value = (levels: number) => `${'['.repeat(levels)}1${']'.repeat(levels)}`;
    expect(verdict(`query { issues(filter: ${value(MAX_VALUE_DEPTH)}) { id } }`)).toBe('ok');
    expect(verdict(`query { issues(filter: ${value(MAX_VALUE_DEPTH + 1)}) { id } }`)).toBe(
      'value_too_deep'
    );
    const objects = `${'{ a: '.repeat(MAX_VALUE_DEPTH + 1)}1${' }'.repeat(MAX_VALUE_DEPTH + 1)}`;
    expect(verdict(`query { issues(filter: ${objects}) { id } }`)).toBe('value_too_deep');
  });

  it('counts every field, and fragment reuse, toward the field cap', () => {
    const fields = Array.from({ length: MAX_QUERY_FIELDS + 1 }, (_, i) => `f${i}`).join(' ');
    expect(Buffer.byteLength(fields)).toBeLessThan(MAX_QUERY_BYTES);
    expect(verdict(`query{${fields}}`)).toBe('too_many_fields');
    // Ten spreads of a fragment with sixty fields: 600 fields once inlined, from a small document.
    const sixty = Array.from({ length: 60 }, (_, i) => `g${i}`).join(' ');
    const spreads = Array.from({ length: 10 }, (_, i) => `v${i} { ...F }`).join(' ');
    expect(verdict(`query { ${spreads} } fragment F on User { ${sixty} }`)).toBe('too_many_fields');
  });

  it('refuses one field under two names, even across a fragment, and one name on two fields', () => {
    expect(verdict('query { viewer { a: id b: id } }')).toBe('repeated_field');
    expect(verdict('query { a: viewer { id } b: viewer { id } }')).toBe('repeated_field');
    expect(verdict('query { viewer { a: id ...F } } fragment F on User { b: id }')).toBe(
      'repeated_field'
    );
    expect(verdict('query { viewer { x: id x: name } }')).toBe('repeated_field');
    // A plain repeat GraphQL merges into one is not a fan-out.
    expect(verdict('query { viewer { id id ...F } } fragment F on User { id }')).toBe('ok');
    // The same field under one name in two different parents is two reads, not a repeat.
    expect(verdict('query { a: viewer { l: id } team(id: "t") { l: id } }')).toBe('ok');
  });

  it('keeps names per response path, so repeating the parent hides no repeat', () => {
    // Linear merges both `viewer` selections into one, which then asks for the issues twice.
    expect(
      verdict(
        'query { viewer { a: assignedIssues(first: 250) { nodes { id } } } viewer { b: assignedIssues(first: 250) { nodes { id } } } }'
      )
    ).toBe('repeated_field');
    expect(verdict('query { viewer { ... { x { a: id } } ... { x { b: id } } } }')).toBe(
      'repeated_field'
    );
    // Repeating the parent with the same child names is one merged read.
    expect(verdict('query { viewer { id } viewer { id name } }')).toBe('ok');
  });

  it('takes variables only as a plain object within its cap', () => {
    const q = 'query Q($id: String!) { issue(id: $id) { id } }';
    expect(verdict(q, { id: 'DOR-1' })).toBe('ok');
    expect(verdict(q, undefined)).toBe('ok');
    expect(verdict(q, ['DOR-1'])).toBe('variables_not_object');
    expect(verdict(q, 'DOR-1')).toBe('variables_not_object');
    expect(verdict(q, new Date())).toBe('variables_not_object');
    expect(verdict(q, { id: 'x'.repeat(MAX_VARIABLES_BYTES) })).toBe('variables_too_large');
    expect(verdict(q, { id: 'DOR-1', extra: 1 })).toBe('undeclared_variable');
    expect(verdict('query { viewer { id } }', { id: 'DOR-1' })).toBe('undeclared_variable');
  });
});

describe('what is sent', () => {
  it('sends the printed tree, hashed, so whitespace and comments change nothing', () => {
    const a = checkLinearQuery('query Q { viewer { id } }', {});
    const b = checkLinearQuery('# a comment\nquery   Q {\n  viewer { id }\n}\n', {});
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.checked.query).toBe(a.checked.query);
    expect(b.checked.query).not.toContain('#');
    expect(b.checked.documentHash).toBe(a.checked.documentHash);
    expect(a.checked.documentHash).toBe(createHash('sha256').update(a.checked.query).digest('hex'));
    expect(a.checked.operationName).toBe('Q');
  });

  it('names an anonymous query null', () => {
    const result = checkLinearQuery('{ viewer { id } }', undefined);
    expect(result.ok && result.checked.operationName).toBeNull();
  });
});

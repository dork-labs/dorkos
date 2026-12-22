/**
 * An operation's input schema as the operations list hands it to an agent (fewer-asks §6, Security's
 * condition): structure only. A publisher's descriptions, titles, examples and defaults are their
 * words, so they are dropped at every depth, and the list reads as DorkOS's own. A name or enum
 * value that is not a short identifier could carry words too, so the list marks when it sees one.
 *
 * Only the answer is reduced: a call is still checked against the stored schema.
 *
 * @module services/connectors/execution/operations-list/structural-schema
 */

/** Keys whose value is a schema. */
const SCHEMA_KEYS = ['items', 'additionalProperties'] as const;

/** Keys whose value is a list of schemas. */
const SCHEMA_LIST_KEYS = ['anyOf', 'oneOf', 'allOf'] as const;

/** Keys kept as they are: structure a publisher cannot write a sentence in. */
const PLAIN_KEYS = ['type', 'format', 'minimum', 'maximum', 'minLength', 'maxLength'] as const;

/**
 * A property name or enum value short and plain enough to carry no instructions: at most three
 * words of identifier characters, 32 characters in all. A sentence of plain letters fits a wider
 * character class, so the word count is what keeps one out.
 */
const IDENTIFIER = /^(?=.{1,32}$)[A-Za-z0-9_.:/-]+(?: [A-Za-z0-9_.:/-]+){0,2}$/;

/** How deep a schema is followed before the rest is dropped and the list marks. */
const MAX_DEPTH = 16;

/** A reduced schema, and whether anything in it may still carry a publisher's words. */
export interface StructuralSchema {
  schema: Record<string, unknown>;
  odd: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Reduce a JSON schema to its structure.
 *
 * @param input - The stored input schema.
 */
export function structuralSchema(input: Record<string, unknown>): StructuralSchema {
  let odd = false;
  const plainIdentifier = (value: unknown) => {
    if (typeof value === 'string' && IDENTIFIER.test(value)) return true;
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return true;
    odd = true;
    return false;
  };

  const reduce = (node: unknown, depth: number): unknown => {
    if (typeof node === 'boolean') return node;
    if (!isRecord(node)) return {};
    if (depth > MAX_DEPTH) {
      odd = true;
      return {};
    }
    const out: Record<string, unknown> = {};
    for (const key of PLAIN_KEYS) {
      const value = node[key];
      if (typeof value === 'string' ? IDENTIFIER.test(value) : typeof value === 'number') {
        out[key] = value;
      } else if (Array.isArray(value) && key === 'type') {
        out[key] = value.filter(plainIdentifier);
      } else if (value !== undefined) {
        odd = true;
      }
    }
    if (Array.isArray(node.required)) out.required = node.required.filter(plainIdentifier);
    if (Array.isArray(node.enum)) out.enum = node.enum.filter(plainIdentifier);
    if (isRecord(node.properties)) {
      const properties: Record<string, unknown> = {};
      for (const [name, child] of Object.entries(node.properties)) {
        if (plainIdentifier(name)) properties[name] = reduce(child, depth + 1);
      }
      out.properties = properties;
    }
    for (const key of SCHEMA_KEYS) {
      if (node[key] !== undefined) out[key] = reduce(node[key], depth + 1);
    }
    for (const key of SCHEMA_LIST_KEYS) {
      const list = node[key];
      if (Array.isArray(list)) out[key] = list.map((child) => reduce(child, depth + 1));
    }
    return out;
  };

  return { schema: reduce(input, 0) as Record<string, unknown>, odd };
}

/**
 * Let a request leave out what the route defaults.
 *
 * `openapi-typescript` types a property that has a `default` as always present
 * (its `defaultNonNullable`, on by default), which is right for an answer: the
 * server fills the default in before it sends. It already skips that inside an
 * inline request body. But a request body that points at a named component
 * (`$ref: '#/components/schemas/CreateTaskRequest'`) is typed as a component,
 * so every defaulted field became one a caller must send, where the route lets
 * it out (DOR-5473).
 *
 * This hands the generator a copy of the document where every component that
 * only requests reach keeps its defaults as words in the description, not as
 * `default`. The published document does not change. A component that an
 * answer reaches too is left alone: one type serves both, and for the answer
 * the field is always there.
 *
 * @module api-client/scripts/request-defaults
 */

/** The slice of an OpenAPI document this reads. */
interface Document {
  /** Each path's operations. */
  paths?: object;
  /** Named schemas and the other shared parts. */
  components?: { schemas?: object };
}

const SCHEMA_REF = '#/components/schemas/';

/** Every component name a `$ref` inside `node` names, directly. */
function refsIn(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) refsIn(item, out);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string' && value.startsWith(SCHEMA_REF)) {
        out.add(value.slice(SCHEMA_REF.length));
      } else {
        refsIn(value, out);
      }
    }
  }
}

/** `start` and every component it reaches through other components. */
function reachable(start: Set<string>, schemas: Record<string, unknown>): Set<string> {
  const seen = new Set<string>();
  const queue = [...start];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const next = new Set<string>();
    refsIn(schemas[name], next);
    queue.push(...next);
  }
  return seen;
}

/** The components request bodies reach and nothing else in an operation does. */
export function requestOnlyComponents(document: Document): Set<string> {
  const schemas = (document.components?.schemas ?? {}) as Record<string, unknown>;
  const fromRequests = new Set<string>();
  const fromElsewhere = new Set<string>();
  for (const item of Object.values(document.paths ?? {}) as Record<string, unknown>[]) {
    for (const operation of Object.values(item)) {
      // A path's shared `parameters` (a list) and `summary` count as elsewhere.
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
        refsIn(operation, fromElsewhere);
        continue;
      }
      for (const [part, value] of Object.entries(operation)) {
        refsIn(value, part === 'requestBody' ? fromRequests : fromElsewhere);
      }
    }
  }
  // Shared answers, parameters and headers reach schemas too; shared request bodies count as requests.
  for (const [section, entries] of Object.entries(document.components ?? {})) {
    if (section !== 'schemas') {
      refsIn(entries, section === 'requestBodies' ? fromRequests : fromElsewhere);
    }
  }
  refsIn((document as { webhooks?: unknown }).webhooks, fromElsewhere);
  const answered = reachable(fromElsewhere, schemas);
  return new Set([...reachable(fromRequests, schemas)].filter((name) => !answered.has(name)));
}

/** Keywords whose value is one schema. */
const ONE_SCHEMA = ['items', 'additionalProperties', 'not'] as const;
/** Keywords whose value is a list of schemas. */
const SCHEMA_LIST = ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const;

/**
 * A copy of `schema` with each `default`, its own and its subschemas', moved
 * into the description. Only schema keywords are walked, so a property named
 * `default` or an example that holds one is kept as it is.
 */
function withDefaultsAsWords(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const { default: fallback, ...copy } = schema as Record<string, unknown>;
  if (copy.properties && typeof copy.properties === 'object') {
    copy.properties = Object.fromEntries(
      Object.entries(copy.properties).map(([name, value]) => [name, withDefaultsAsWords(value)])
    );
  }
  for (const key of ONE_SCHEMA) if (key in copy) copy[key] = withDefaultsAsWords(copy[key]);
  for (const key of SCHEMA_LIST) {
    if (Array.isArray(copy[key])) copy[key] = (copy[key] as unknown[]).map(withDefaultsAsWords);
  }
  if ('default' in schema) {
    const said = `Defaults to \`${JSON.stringify(fallback)}\`.`;
    const { description } = copy;
    // Close the sentence before it: "...system prompt. Defaults to `true`."
    const before = typeof description === 'string' ? description.replace(/([^.!?])$/, '$1.') : '';
    copy.description = before ? `${before} ${said}` : said;
  }
  return copy;
}

/**
 * The document to generate types from: request-only components lose their
 * `default` keywords (kept as words), so the fields they default are optional.
 *
 * @param document - The full API document. Not changed.
 * @returns A copy, or `document` itself when no component needs it.
 */
export function withOptionalRequestDefaults<T extends Document>(document: T): T {
  const schemas = document.components?.schemas as Record<string, unknown> | undefined;
  if (!schemas) return document;
  const names = requestOnlyComponents(document);
  if (names.size === 0) return document;
  const next: Record<string, unknown> = { ...schemas };
  for (const name of names) next[name] = withDefaultsAsWords(schemas[name]);
  return { ...document, components: { ...document.components, schemas: next } };
}

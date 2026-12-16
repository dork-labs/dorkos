/**
 * The read-only Linear query check (DOR-5645): what a checked query may ask Linear. DorkOS and
 * the hosted service both run this exact module, so a document one side accepts the other does
 * too, and a change here is a contract change (`cloud-contract`) that Security reads.
 *
 * The checks run in a fixed order, each bounded before the next: raw length, a token-capped
 * parse, the definition and operation rules, then every fragment inlined for the depth, field,
 * repeated-field and introspection rules, then the variables. What goes to Linear is `print` of
 * the checked tree, never the caller's text, so no gap between this parser and Linear's can
 * carry anything past it. Only `parse`, `print` and `visit` from `graphql` are used: no
 * execution and no schema.
 *
 * @module connector-providers/linear-query-check
 */
import { createHash } from 'node:crypto';

import { parse, print, visit } from 'graphql';
import type {
  DefinitionNode,
  DocumentNode,
  FragmentDefinitionNode,
  OperationDefinitionNode,
  SelectionSetNode,
} from 'graphql';

/**
 * The version of these rules. Raise it with any change to what this module accepts: a checked
 * query carries it, and a side on other rules refuses the query rather than run it under looser
 * ones.
 */
export const LINEAR_QUERY_CHECK_VERSION = 1;

/** The longest document accepted, in UTF-8 bytes. Flow's largest is under 800. */
export const MAX_QUERY_BYTES = 4096;
/** The most tokens the parser reads before it stops. Flow's largest is about 200. */
export const MAX_QUERY_TOKENS = 2000;
/** The deepest field nesting, fragments inlined. Flow's deepest is 7. */
export const MAX_QUERY_DEPTH = 10;
/** The most fields one query selects, aliases counted and fragments inlined. */
export const MAX_QUERY_FIELDS = 500;
/** The largest variables object accepted, as JSON, in UTF-8 bytes. */
export const MAX_VARIABLES_BYTES = 8192;
/** The deepest nesting of list and object values in an argument. Flow's deepest is 4. */
export const MAX_VALUE_DEPTH = 16;

/** The only directives a query may carry. */
const ALLOWED_DIRECTIVES = new Set(['include', 'skip']);
/** The schema's root types a fragment may never be typed on. */
const ROOT_WRITE_TYPES = new Set(['Mutation', 'Subscription']);
/** Introspection fields; `__typename` is not one of them and stays allowed. */
const INTROSPECTION_FIELDS = new Set(['__schema', '__type']);

/** Why a document was refused: one name per rule, recorded on the audit row. */
export type LinearQueryRefusalRule =
  | 'too_long'
  | 'unparseable'
  | 'other_definition'
  | 'duplicate_fragment'
  | 'not_one_operation'
  | 'reserved_variable'
  | 'not_a_query'
  | 'directive'
  | 'root_type_fragment'
  | 'fragment_missing'
  | 'fragment_cycle'
  | 'fragment_unused'
  | 'introspection'
  | 'repeated_field'
  | 'value_too_deep'
  | 'too_deep'
  | 'too_many_fields'
  | 'variables_not_object'
  | 'undeclared_variable'
  | 'variables_too_large';

/** A document that passed every rule, ready to send. */
export interface CheckedLinearQuery {
  /** `print` of the checked tree: the only text that reaches Linear. */
  readonly query: string;
  /** The variables, as given. */
  readonly variables: Readonly<Record<string, unknown>>;
  /** The one operation's own name, or null when it has none. Free text: never in public copy. */
  readonly operationName: string | null;
  /** SHA-256 of {@link CheckedLinearQuery.query}, hex, so whitespace never changes it. */
  readonly documentHash: string;
}

/** What the check decided. */
export type LinearQueryCheck =
  | { readonly ok: true; readonly checked: CheckedLinearQuery }
  | { readonly ok: false; readonly rule: LinearQueryRefusalRule };

/** Thrown inside the walk to stop at the first broken rule. */
class Refused extends Error {
  constructor(readonly rule: LinearQueryRefusalRule) {
    super(rule);
  }
}

/** Parse within the length and token caps, or throw the rule that stopped it. */
function parseBounded(document: string): DocumentNode {
  if (Buffer.byteLength(document, 'utf8') > MAX_QUERY_BYTES) throw new Refused('too_long');
  try {
    return parse(document, { maxTokens: MAX_QUERY_TOKENS, noLocation: true });
  } catch {
    throw new Refused('unparseable');
  }
}

/** Exactly one operation, a `query`, beside fragments and nothing else. */
function theOneQuery(definitions: readonly DefinitionNode[]): OperationDefinitionNode {
  const operations: OperationDefinitionNode[] = [];
  for (const definition of definitions) {
    if (definition.kind === 'OperationDefinition') operations.push(definition);
    else if (definition.kind !== 'FragmentDefinition') throw new Refused('other_definition');
  }
  if (operations.length !== 1) throw new Refused('not_one_operation');
  if (operations[0]!.operation !== 'query') throw new Refused('not_a_query');
  // GraphQL reserves `__` names, and a `__proto__` key is a trap for whoever copies variables.
  for (const definition of operations[0]!.variableDefinitions ?? []) {
    if (definition.variable.name.value.startsWith('__')) throw new Refused('reserved_variable');
  }
  return operations[0]!;
}

/**
 * Every directive is `@include` or `@skip`, no fragment is typed on a write root, and no
 * argument nests list and object values past {@link MAX_VALUE_DEPTH}.
 */
function checkDirectivesAndTypeConditions(ast: DocumentNode): void {
  let valueDepth = 0;
  const enterValue = (): void => {
    if (++valueDepth > MAX_VALUE_DEPTH) throw new Refused('value_too_deep');
  };
  const leaveValue = (): void => {
    valueDepth -= 1;
  };
  visit(ast, {
    ListValue: { enter: enterValue, leave: leaveValue },
    ObjectValue: { enter: enterValue, leave: leaveValue },
    Directive(node) {
      if (!ALLOWED_DIRECTIVES.has(node.name.value)) throw new Refused('directive');
    },
    FragmentDefinition(node) {
      if (ROOT_WRITE_TYPES.has(node.typeCondition.name.value))
        throw new Refused('root_type_fragment');
    },
    InlineFragment(node) {
      if (node.typeCondition && ROOT_WRITE_TYPES.has(node.typeCondition.name.value))
        throw new Refused('root_type_fragment');
    },
  });
}

/**
 * One merged selection set's names, fragments inlined: each field to its one response key, and
 * each response key to its one field. A field under two keys (`a: id b: id`) fans one read out;
 * one key over two fields is a conflict Linear would answer unpredictably. Both are refused.
 */
interface SelectionKeys {
  readonly keyOfField: Map<string, string>;
  readonly fieldOfKey: Map<string, string>;
}

/** Note one field in its merged selection set, or throw `repeated_field`. */
function noteField(keys: SelectionKeys, field: string, key: string): void {
  const knownKey = keys.keyOfField.get(field);
  const knownField = keys.fieldOfKey.get(key);
  if (
    (knownKey !== undefined && knownKey !== key) ||
    (knownField !== undefined && knownField !== field)
  ) {
    throw new Refused('repeated_field');
  }
  keys.keyOfField.set(field, key);
  keys.fieldOfKey.set(key, field);
}

/**
 * Walk the query with every fragment inlined, holding the depth, field, repeated-field and
 * introspection rules. Names are kept per **response path**, not per selection set: Linear merges
 * every selection that answers under one key, so `viewer { a: x } viewer { b: x }` is one
 * `viewer` asking for `x` twice, and is refused like `viewer { a: x b: x }`. An inline fragment
 * counts as a level, so nesting them can't stand in for depth.
 */
function walkExpanded(
  operation: OperationDefinitionNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>
): ReadonlySet<string> {
  const used = new Set<string>();
  const expanding: string[] = [];
  const keysAt = new Map<string, SelectionKeys>();
  const keysFor = (path: string): SelectionKeys => {
    let keys = keysAt.get(path);
    if (!keys) {
      keys = { keyOfField: new Map(), fieldOfKey: new Map() };
      keysAt.set(path, keys);
    }
    return keys;
  };
  let fields = 0;
  const walk = (set: SelectionSetNode, depth: number, path: string): void => {
    for (const selection of set.selections) {
      if (selection.kind === 'Field') {
        if (INTROSPECTION_FIELDS.has(selection.name.value)) throw new Refused('introspection');
        if (++fields > MAX_QUERY_FIELDS) throw new Refused('too_many_fields');
        const key = selection.alias?.value ?? selection.name.value;
        noteField(keysFor(path), selection.name.value, key);
        if (!selection.selectionSet) continue;
        if (depth + 1 > MAX_QUERY_DEPTH) throw new Refused('too_deep');
        walk(selection.selectionSet, depth + 1, `${path}.${key}`);
      } else if (selection.kind === 'InlineFragment') {
        if (depth + 1 > MAX_QUERY_DEPTH) throw new Refused('too_deep');
        walk(selection.selectionSet, depth + 1, path);
      } else {
        const name = selection.name.value;
        const fragment = fragments.get(name);
        if (!fragment) throw new Refused('fragment_missing');
        if (expanding.includes(name)) throw new Refused('fragment_cycle');
        used.add(name);
        expanding.push(name);
        walk(fragment.selectionSet, depth, path);
        expanding.pop();
      }
    }
  };
  walk(operation.selectionSet, 1, '');
  return used;
}

/** The variables are a plain JSON object within the size cap, naming only declared variables. */
function checkVariables(
  variables: unknown,
  operation: OperationDefinitionNode
): Readonly<Record<string, unknown>> {
  if (variables === undefined || variables === null) return {};
  if (typeof variables !== 'object' || Array.isArray(variables)) {
    throw new Refused('variables_not_object');
  }
  const prototype = Object.getPrototypeOf(variables);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Refused('variables_not_object');
  }
  let json: string;
  try {
    json = JSON.stringify(variables);
  } catch {
    throw new Refused('variables_not_object');
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_VARIABLES_BYTES)
    throw new Refused('variables_too_large');
  const checked = JSON.parse(json) as Record<string, unknown>;
  const declared = new Set(operation.variableDefinitions?.map((d) => d.variable.name.value));
  for (const key of Object.keys(checked)) {
    if (!declared.has(key)) throw new Refused('undeclared_variable');
  }
  return checked;
}

/**
 * Check one Linear GraphQL document and its variables against the read-only rules.
 *
 * @param document - The caller's GraphQL text.
 * @param variables - The caller's variables: an object, or nothing.
 * @returns The checked query to send, or the first rule it broke.
 */
export function checkLinearQuery(document: string, variables: unknown): LinearQueryCheck {
  try {
    const ast = parseBounded(document);
    const operation = theOneQuery(ast.definitions);
    checkDirectivesAndTypeConditions(ast);
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const definition of ast.definitions) {
      if (definition.kind !== 'FragmentDefinition') continue;
      // Two fragments with one name would let the walk see one and Linear run the other.
      if (fragments.has(definition.name.value)) throw new Refused('duplicate_fragment');
      fragments.set(definition.name.value, definition);
    }
    const used = walkExpanded(operation, fragments);
    if (used.size !== fragments.size) throw new Refused('fragment_unused');
    const checkedVariables = checkVariables(variables, operation);
    const query = print(ast);
    return {
      ok: true,
      checked: {
        query,
        variables: checkedVariables,
        operationName: operation.name?.value ?? null,
        documentHash: createHash('sha256').update(query).digest('hex'),
      },
    };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, rule: error.rule };
    throw error;
  }
}

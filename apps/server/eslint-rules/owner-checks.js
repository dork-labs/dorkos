/**
 * The owner-checks ratchet (spec `member-checks` §11, DOR-5331): every owner test in the server
 * is named, classed and counted, and the count only falls.
 *
 * "May this member do this in this space" moves to one predicate the capability registry asks
 * (spec §4 to §7). Until each site has moved, this rule and its checker hold the line: no new
 * owner test lands without an entry in `owner-checks.baseline.json`, and an entry is read by
 * Security (the file is under Security's path patterns).
 *
 * - **This rule reads syntax only**, as the computer wall's does, so an editor shows a new owner
 *   test at once. For each file it counts the names below as written, and fails a file whose
 *   count for a name is above that name's entry (both sections together).
 * - **The checker resolves bindings** (`scripts/owner-checks/check-owner-checks.ts`,
 *   `pnpm check:owner-checks`). It sees the renamed import, the destructured name, the re-export
 *   and the alias this rule cannot, and it is the one that writes and enforces the baseline.
 *
 * **Counted** (§11.1), and why each is an owner test:
 * - the functions that read the owner or test for them: {@link FUNCTIONS};
 * - an injected dependency of one of those names, or of {@link DEPENDENCIES} (the rooms' owner
 *   readers, an injected `isOwner`, `isAccountOwner`, `ownerExists` or `ownerAccount()`): a
 *   function handed in that answers "is this the owner";
 * - the methods and facts of {@link MEMBERS}: `RoomAuthority.requireOperator`,
 *   `RoomVisibility.seesEveryRoom`, the request fact `CapabilityRequestFacts.accountOwner`, and
 *   the audit trail's owner read, `accounts.owner()`;
 * - the member directory's owner reads and any read of `member.level` ({@link DIRECTORY}),
 *   outside `services/core/member-checks/`: a handler asks `memberMay` about a named action
 *   (§7.2), never compares a level.
 *
 * **Not counted**, with reasons:
 * - `isAtThisComputer`: a place, a fact about the request (§8.1 class (c), M4);
 * - `personSessionRequired`, `requireOperatorCookieUnderLogin`, `clearsTheAgentBar`,
 *   `resolveDecisionAuthority`, `isPersonTurn`, `isPersonAtTheApp`: who is calling, a person or
 *   an agent (class (e)), which stays where it is;
 * - the computer-owner check (this computer's own things, §9, M5), `memberMay` and the member
 *   gate: they are where the moved checks go.
 *
 * **Exempt by name** (§11.3), and nothing else: {@link EXEMPT}.
 *
 * A call, or a reference passed as a value (an argument, an object property's value, the right
 * side of an assignment, a default parameter), is one count. Imports, type positions,
 * declarations, comments and literal fields are not. An object property that hands in one of
 * the dependencies counts once, where its value is not already a counted reference.
 */
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = resolve(SERVER, 'src');

/** The baseline file, relative to the server package. */
export const BASELINE_FILE = 'eslint-rules/owner-checks.baseline.json';

/** The functions that read the owner or test for them, and the wrappers that hold such a test. */
export const FUNCTIONS = [
  'readOwnerAccount',
  'findOwnerAccount',
  'readOwnerEmail',
  'isInstallOwner',
  'ownerAccountExists',
  'refuseUnlessAccountOwner',
  'requirePersonAtThisComputer',
  'refuseFrontDoorChange',
  'isOwnerRecord',
  'isOwnerVoiceRecord',
  'isOwnerCaller',
  'callerIsOwner',
  'problemRefusalUnlessOwner',
  'refuseWebChatCaller',
];

/**
 * Where each of {@link FUNCTIONS} is declared, relative to `apps/server/src`. The checker counts
 * a reference only when it resolves to the declaration here, so a different function that shares
 * a name is not counted; and it refuses to run when one is no longer here, so moving a function
 * cannot quietly drop its count.
 */
export const FUNCTION_HOMES = {
  readOwnerAccount: ['services/core/auth/index.ts'],
  findOwnerAccount: ['services/core/auth/accounts.ts'],
  readOwnerEmail: ['services/core/auth/index.ts'],
  isInstallOwner: ['services/core/auth/install-owner.ts'],
  ownerAccountExists: ['services/core/auth/gate-policy.ts'],
  refuseUnlessAccountOwner: ['lib/caller-authority.ts'],
  requirePersonAtThisComputer: ['lib/caller-authority.ts'],
  refuseFrontDoorChange: ['lib/caller-authority.ts'],
  isOwnerRecord: ['services/rooms/author-registry.ts'],
  isOwnerVoiceRecord: ['services/rooms/author-registry.ts'],
  isOwnerCaller: ['routes/room-error-response.ts'],
  callerIsOwner: ['services/todos/todo-http-capabilities.ts'],
  problemRefusalUnlessOwner: ['routes/cloud-owner-bar.ts'],
  refuseWebChatCaller: ['lib/http/front-door-bar.ts'],
};

/** Injected owner tests: a function handed in under one of these names. */
export const DEPENDENCIES = [
  'isOwnerAuthor',
  'isOwnerRecord',
  'isOwnerVoice',
  'isOwner',
  'isAccountOwner',
  'ownerExists',
  'ownerAccount',
];

/**
 * Methods and facts counted only on the type that declares them (the checker resolves the type;
 * this rule matches the spelling the comment names).
 */
export const MEMBERS = {
  requireOperator: ['RoomAuthority'],
  seesEveryRoom: ['RoomVisibility'],
  accountOwner: ['CapabilityRequestFacts'],
  owner: ['AccountIds'],
};

/** The member directory's owner reads and the member's level, declared in {@link DIRECTORY_HOMES}. */
export const DIRECTORY = ['ownerAccountOf', 'hasOwnerAccount', 'level'];

/** Where {@link DIRECTORY}'s names are declared: the member checks' own module and type. */
export const DIRECTORY_HOMES = [
  'apps/server/src/services/core/member-checks/',
  'packages/shared/src/permissions/member-check.ts',
  'packages/shared/dist/permissions/member-check.d.ts',
];

/**
 * Exempt by name (§11.3): the directory reads the owner there by design and `memberMay` reads
 * `member.level`; the one file that wires the owner's reader into the computer-owner check;
 * the one file that hands the member directory its two owner reads (`startup/member-directory.ts`,
 * G4), which does that wiring and nothing else; and, on the same footing (C6, DOR-5272; Security
 * t2d), the person gate port, whose unwired default answers nobody, and the one file that wires
 * the owner's reader into it. The caller that asks the gate for the owner stays counted. Exact
 * files, never a folder, except member-checks. Paths relative to `apps/server/src`; a trailing
 * `/` is a folder.
 */
export const EXEMPT = [
  'services/core/member-checks/',
  'startup/steps/computer-owner.ts',
  'startup/member-directory.ts',
  'services/core/person-gate/person-gate.ts',
  'startup/person-gate.ts',
];

/** Every name this rule and the checker count, sorted. */
export const COUNTED_NAMES = [
  ...new Set([...FUNCTIONS, ...DEPENDENCIES, ...Object.keys(MEMBERS), ...DIRECTORY]),
].sort();

/** Test files and fixtures, which are not counted. */
export function isTestPath(path) {
  return /(^|[\\/])(__tests__|__fixtures__)[\\/]|\.test\.tsx?$/u.test(path);
}

/**
 * A file's path relative to `apps/server/src`, with `/` separators, or `null` outside it.
 *
 * @param path - An absolute path.
 * @param src - The source root (the server's `src` by default).
 */
export function relativeToSrc(path, src = SRC) {
  const rel = relative(src, path);
  if (rel.startsWith('..') || rel === '') return null;
  return rel.split(sep).join('/');
}

/** Whether a path relative to `apps/server/src` is exempt by name. */
export function isExempt(rel) {
  return EXEMPT.some((e) => (e.endsWith('/') ? rel.startsWith(e) : rel === e));
}

/**
 * The baseline's total for each file and name, both sections together.
 *
 * @param text - The baseline file's text.
 */
export function baselineTotals(text) {
  const parsed = JSON.parse(text);
  const totals = {};
  for (const section of ['counted', 'allowed']) {
    for (const [file, names] of Object.entries(parsed[section] ?? {})) {
      for (const [name, entries] of Object.entries(names)) {
        const key = `${file}|${name}`;
        totals[key] = (totals[key] ?? 0) + entries.reduce((sum, e) => sum + e.n, 0);
      }
    }
  }
  return totals;
}

let cachedTotals;
function readTotals() {
  cachedTotals ??= baselineTotals(readFileSync(resolve(SERVER, BASELINE_FILE), 'utf8'));
  return cachedTotals;
}

const FUNCTION_SET = new Set(FUNCTIONS);
const DEPENDENCY_SET = new Set([...DEPENDENCIES, ...FUNCTIONS]);
const PROVIDED_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'Identifier',
  'MemberExpression',
]);

/** The spelling of an ESTree property name, or null for a computed or private one. */
function keyName(node) {
  if (node.computed) return null;
  if (node.key?.type === 'Identifier') return node.key.name;
  if (node.property?.type === 'Identifier') return node.property.name;
  return null;
}

/** Whether this node sits in a type position, an import or an export list. */
function inTypeOrModuleList(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (
      p.type.startsWith('TS') &&
      p.type !== 'TSAsExpression' &&
      p.type !== 'TSNonNullExpression' &&
      p.type !== 'TSSatisfiesExpression'
    )
      return true;
    if (p.type === 'ImportDeclaration' || (p.type === 'ExportNamedDeclaration' && p.source))
      return true;
    if (p.type === 'ExportSpecifier' || p.type === 'ImportSpecifier') return true;
    if (p.type.endsWith('Statement') || p.type === 'Program') return false;
  }
  return false;
}

/**
 * The counted name a node spells, if any, by syntax alone: a bare identifier read as a value, a
 * member access, or an object property that hands a dependency in.
 *
 * @param node - An ESTree node.
 * @returns The name, or null.
 */
export function spelledName(node) {
  if (node.type === 'Identifier') {
    const p = node.parent;
    if (!p || inTypeOrModuleList(node)) return null;
    if (p.type === 'MemberExpression' && p.property === node && !p.computed) return null;
    if (
      (p.type === 'Property' || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition') &&
      p.key === node &&
      !p.computed &&
      !p.shorthand
    )
      return null;
    if (p.type === 'Property' && p.shorthand && p.parent?.type === 'ObjectPattern') return null;
    if (p.type === 'Property' && p.shorthand && p.key === node && p.value !== node) return null;
    if (
      (p.type === 'VariableDeclarator' ||
        p.type === 'FunctionDeclaration' ||
        p.type === 'FunctionExpression' ||
        p.type === 'ClassDeclaration') &&
      p.id === node
    )
      return null;
    if (p.type === 'AssignmentPattern' && p.left === node) return null;
    if (
      (p.type === 'FunctionDeclaration' ||
        p.type === 'FunctionExpression' ||
        p.type === 'ArrowFunctionExpression' ||
        p.type === 'TSDeclareFunction') &&
      p.params?.includes(node)
    )
      return null;
    if (p.type === 'TSParameterProperty') return null;
    // Syntax alone counts a bare name only where it is called; the checker counts values too.
    if (!isCallee(node)) return null;
    return FUNCTION_SET.has(node.name) || DEPENDENCY_SET.has(node.name) ? node.name : null;
  }
  if (node.type === 'MemberExpression') {
    const name = keyName(node);
    if (!name || inTypeOrModuleList(node)) return null;
    const p = node.parent;
    if (p?.type === 'AssignmentExpression' && p.left === node) return null;
    const object = node.object;
    const objectName = object.type === 'Identifier' ? object.name : keyName(object);
    // Two facts are read, not called: the request's `accountOwner` and a member's `level`.
    if (name === 'accountOwner') return objectName === 'request' ? name : null;
    if (name === 'level') return objectName === 'member' ? name : null;
    if (!isCallee(node)) return null;
    if (DEPENDENCY_SET.has(name) || name === 'requireOperator' || name === 'seesEveryRoom')
      return name;
    if (name === 'ownerAccountOf' || name === 'hasOwnerAccount') return name;
    if (name === 'owner' && objectName === 'accounts') return name;
    return null;
  }
  return null;
}

/** Whether an object property hands a dependency in, by syntax: its value is not a literal. */
function providedName(node) {
  if (node.type !== 'Property' || node.parent?.type !== 'ObjectExpression' || node.shorthand)
    return null;
  const name = keyName(node);
  if (!name || !DEPENDENCY_SET.has(name)) return null;
  // A function, or a name or member that holds one, is handed in; a literal, a call (a schema
  // field such as `z.literal(true)`) or any other expression is a value, not a dependency.
  if (!PROVIDED_TYPES.has(node.value.type)) return null;
  // `ownerExists: ownerAccountExists` hands in a counted name: the value is the owner test.
  const held = node.value.type === 'Identifier' ? node.value.name : keyName(node.value);
  if (held && DEPENDENCY_SET.has(held)) return null;
  return name;
}

/** Whether a node is the function a call calls. */
function isCallee(node) {
  let n = node;
  while (n.parent?.type === 'ChainExpression' || n.parent?.type === 'TSNonNullExpression')
    n = n.parent;
  return n.parent?.type === 'CallExpression' && n.parent.callee === n;
}

export default {
  rules: {
    count: {
      meta: {
        type: 'problem',
        docs: {
          description:
            'No new owner test: each file holds no more of a counted name than its entry in owner-checks.baseline.json.',
        },
        schema: [],
        messages: {
          added:
            "'{{name}}' is an owner test, and this file now holds {{count}} (baseline {{held}}). A check of space data asks memberMay about a named action (spec member-checks §7.2). A front-door, place or who-is-calling check needs a classed entry in eslint-rules/owner-checks.baseline.json, which Security reads.",
        },
      },
      create(context) {
        const rel = relativeToSrc(context.filename);
        if (!rel || isTestPath(rel) || isExempt(rel)) return {};
        const counts = new Map();
        const first = new Map();
        const bump = (name, node) => {
          counts.set(name, (counts.get(name) ?? 0) + 1);
          if (!first.has(name)) first.set(name, node);
        };
        const inside = new Set();
        const valueCounted = new Set();
        return {
          Property(node) {
            const name = providedName(node);
            if (name) inside.add(node);
          },
          'Property:exit'(node) {
            if (!inside.has(node)) return;
            inside.delete(node);
            if (!valueCounted.delete(node)) bump(keyName(node), node);
          },
          Identifier(node) {
            const name = spelledName(node);
            if (name) mark(node, name);
          },
          MemberExpression(node) {
            const name = spelledName(node);
            if (name) mark(node, name);
          },
          'Program:exit'() {
            const totals = readTotals();
            for (const [name, count] of counts) {
              const held = totals[`${rel}|${name}`] ?? 0;
              if (count > held)
                context.report({
                  node: first.get(name),
                  messageId: 'added',
                  data: { name, count, held },
                });
            }
          },
        };
        function mark(node, name) {
          bump(name, node);
          for (const p of inside) if (contains(p.value, node)) valueCounted.add(p);
        }
      },
    },
  },
};

function contains(outer, node) {
  return node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1];
}

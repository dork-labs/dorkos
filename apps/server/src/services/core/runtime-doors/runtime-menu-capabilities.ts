/**
 * The runtime menus the app reads, as capabilities the mount serves on the
 * paths it always used (DOR-4978, ADR 261123-170830):
 *
 * | Capability         | Path                    |
 * | ------------------ | ----------------------- |
 * | `capabilities.get` | `GET /api/capabilities` |
 * | `models.get`       | `GET /api/models`       |
 * | `commands.list`    | `GET /api/commands`     |
 * | `subagents.list`   | `GET /api/subagents`    |
 *
 * ## Who may read them: the hand routes' readers
 *
 * None of the hand routes asked who was calling, so none of these is
 * person-only: an agent and a key read them as they could before, now also
 * through `dorkos call`, and an agent gets no MCP tool for them. Each answer is
 * what a runtime declares about itself: its features, its models, its slash
 * commands and its subagents. The one exception is a person's installed package
 * commands: only that person's own chat lists them (DOR-4440), through the
 * first-Send bar (`firstSendBar`, ADR 261125-114705 amendment 15).
 *
 * The reads run on the computer side and are wired in by the composition layer
 * ({@link setRuntimeMenuReader}), so this front-door module imports no runtime
 * code. They refuse with the hand routes' codes and sentences
 * (`runtime-read-refusals.ts`).
 *
 * @module services/core/runtime-doors/runtime-menu-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import {
  CommandEntrySchema,
  CommandsQuerySchema,
  ModelOptionSchema,
  SubagentInfoSchema,
  type CommandEntry,
  type ModelOption,
  type SubagentInfo,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { assertPageCursor, keysetPage, listPosition } from '../../../lib/paging/keyset-page.js';
import { RuntimeCapabilitiesSchema } from './runtime-capabilities-schema.js';
import { COMPUTER_READ_SENTENCES } from './runtime-read-refusals.js';

/** What `GET /api/capabilities` answers: every runtime's capabilities and the default runtime. */
const RuntimeMatrixSchema = z.object({
  capabilities: z
    .record(z.string(), RuntimeCapabilitiesSchema)
    .describe('Each registered runtime’s capabilities, by runtime type.'),
  defaultRuntime: z.string().describe('The runtime a new chat starts on.'),
});

/**
 * One query value as these reads always took it: a key sent twice arrives as a
 * list, which reads as no value at all, never as the last one.
 *
 * @param description - What the value is.
 */
const queryValue = (description: string) =>
  z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe(`${description} A key sent more than once reads as none.`);

/** A query value, or `undefined` for a repeated key. */
const one = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** What `GET /api/models` reads from the query. */
const ModelsQuerySchema = z.object({
  runtime: queryValue('The runtime whose models to list.'),
  sessionId: queryValue('The session whose runtime and account decide the menu.'),
  account: queryValue(
    'The account the person picked for a session that has not started, or `dorkos-credits` ' +
      'with no session to ask about credits directly.'
  ),
  cwd: queryValue('The folder a session that has not started runs in.'),
});

/** The models query, each value read as one string or none. */
export interface ModelsQuery {
  readonly runtime?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly account?: string | undefined;
  readonly cwd?: string | undefined;
}

/** One runtime's commands as the reader read them, and the list their cursors bind to. */
export interface CommandsRead {
  /** The list's name: the runtime, folder and chat it was read for. */
  readonly list: string;
  /** Reads the commands, in the runtime's own order, and when they were scanned. */
  readonly read: () => Promise<{ commands: CommandEntry[]; lastScanned: string }>;
}

/**
 * Who is asking for the commands, as the mount worked it out and never from the
 * input: the request facts the person scope reads (`context.request`) and the
 * caller it keys a person's chats by (`context.caller`). Both are absent off HTTP.
 */
export interface CommandsAsker {
  /** The mount's yes/no request facts the scope reads. */
  readonly request?: {
    readonly clearsAgentBar: boolean;
    readonly markedCrossSite: boolean;
    readonly trustedOrigin: boolean;
  };
  /** Who is calling; a person names their account, or `null` before one exists. */
  readonly caller?: { readonly kind: string; readonly accountId?: string | null };
}

/** What the menus ask this computer. A refusal is a `CapabilityToolError` from the fixed table. */
export interface RuntimeMenuReader {
  /** Every registered runtime's capabilities, and the default runtime. */
  capabilities(): z.infer<typeof RuntimeMatrixSchema>;
  /**
   * The models the resolved runtime offers; on DorkOS credits, the credits menu.
   *
   * @param query - The runtime, chat, account and folder the menu is for.
   */
  models(query: ModelsQuery): Promise<ModelOption[]>;
  /**
   * Resolve the runtime and folder the commands are read for, or `null` on a
   * server with no runtime (a hub), which has none to offer.
   *
   * @param query - The runtime, chat, folder and `refresh` flag.
   * @param asker - Who is asking, as the mount worked it out: its request facts
   *   and caller, both absent off HTTP. Only a person's own chat lists its
   *   installed package commands (DOR-4440).
   */
  commands(
    query: z.infer<typeof CommandsQuerySchema>,
    asker: CommandsAsker
  ): Promise<CommandsRead | null>;
  /**
   * The subagents the resolved runtime reports.
   *
   * @param sessionId - The chat whose runtime to ask, or none for the default runtime.
   */
  subagents(sessionId: string | undefined): Promise<SubagentInfo[]>;
}

/** Set by the running server; absent, every read says DorkOS is still starting. */
let reader: RuntimeMenuReader | undefined;

/**
 * Teach the runtime menus where to read.
 *
 * @param next - The reader; `undefined` leaves the menus answering that DorkOS is starting.
 */
export function setRuntimeMenuReader(next: RuntimeMenuReader | undefined): void {
  reader = next;
}

/** The reader, or the refusal for a server that has not wired one. */
function readerOf(): RuntimeMenuReader {
  if (!reader) {
    throw new CapabilityToolError({
      code: 'COMPUTER_READS_UNAVAILABLE',
      error: COMPUTER_READ_SENTENCES.notReady,
    });
  }
  return reader;
}

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading what the runtimes on this computer offer';

/** `capabilities.get`: what each runtime can do. */
const runtimeMatrixCapability = defineCapability({
  id: 'capabilities.get',
  title: 'Read what each runtime can do',
  description:
    'Every registered runtime’s capabilities, keyed by runtime type, with the runtime a new ' +
    'chat starts on.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: RuntimeMatrixSchema,
  // Stable, as the hand route's group promised.
  surfaces: { http: { method: 'get', path: '/api/capabilities', stability: 'stable' } },
  invoke: async () => readerOf().capabilities(),
});

/** `models.get`: the models a runtime offers. */
const modelsCapability = defineCapability({
  id: 'models.get',
  title: 'List the models a runtime offers',
  description:
    'The models the resolved runtime offers: `runtime` if named, else the runtime of ' +
    '`sessionId`, else the default runtime. A chat on DorkOS credits (or ' +
    '`account=dorkos-credits` with no chat) gets only the models credits serve on the ' +
    'runtime’s protocol, the recommended one first, once the service says which protocols its ' +
    'models are on. When the service cannot be read, the last list it answered stands, marked ' +
    'out of date.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: ModelsQuerySchema,
  output: z.object({ models: z.array(ModelOptionSchema) }),
  httpErrors: {
    400: { description: '`invalid_request`: no agent program by that name runs here' },
  },
  // Stable, as the hand route's group promised.
  surfaces: { http: { method: 'get', path: '/api/models', stability: 'stable' } },
  invoke: async (_deps, query) => ({
    models: await readerOf().models({
      runtime: one(query.runtime),
      sessionId: one(query.sessionId),
      account: one(query.account),
      cwd: one(query.cwd),
    }),
  }),
});

/** `commands.list`: the slash commands and skills a runtime offers, a page at a time. */
const commandsCapability = defineCapability({
  id: 'commands.list',
  title: 'List the slash commands',
  description:
    'The slash commands and skills the resolved runtime offers, in its own order, a page at a ' +
    'time: pass `nextCursor` back as `cursor` for the next page, with the same `cwd`, ' +
    '`sessionId` and `runtime`. Send `refresh` on the first page only. A command added or ' +
    'removed while paging can repeat or be missed. A runtime that runs installed package ' +
    'commands lists them only for a person’s own chat, in the folder DorkOS knows for it, never ' +
    'for a folder the request names.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: CommandsQuerySchema.extend(PageQuerySchema.shape),
  output: z.object({
    commands: z.array(CommandEntrySchema),
    lastScanned: z.string(),
    nextCursor: nextCursorOutput,
  }),
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the query failed its checks, names no known runtime, or the cursor ' +
        'was not given by this list',
    },
    403: {
      description:
        '`outside_boundary`: `cwd` is outside the folders DorkOS may use; `person_only`: a ' +
        'person’s chat with no runtime yet, asked from another site’s page or another origin',
    },
    404: {
      description:
        '`session_not_found`: a person’s chat with no runtime yet that is not theirs, or whose ' +
        '`cwd` is not its folder',
    },
    500: { description: '`internal_error`: the commands could not be listed' },
  },
  surfaces: { http: { method: 'get', path: '/api/commands' } },
  invoke: async (_deps, { cursor, limit, ...query }, context) => {
    const found = await readerOf().commands(query, {
      request: context.request,
      caller: context.caller,
    });
    // A server with no runtime (a hub) has no commands to offer.
    if (!found) return { commands: [], lastScanned: new Date().toISOString(), nextCursor: null };
    // The cursor is checked before the list is read, as the hand route did.
    assertPageCursor(found.list, cursor, invalidCursor);
    const { commands, lastScanned } = await found.read();
    const page = keysetPage(
      found.list,
      commands.map((command, index) => ({ command, index })),
      ({ command, index }) => [listPosition(index), command.fullCommand],
      { cursor, limit },
      invalidCursor
    );
    return {
      lastScanned,
      commands: page.items.map(({ command }) => command),
      nextCursor: page.nextCursor,
    };
  },
});

/** `subagents.list`: the subagents a runtime reports. */
const subagentsCapability = defineCapability({
  id: 'subagents.list',
  title: 'List the subagents a runtime offers',
  description:
    'The subagents the runtime of `sessionId` reports, or the default runtime’s with no ' +
    '`sessionId`. A server with no runtime lists none.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ sessionId: queryValue('The chat whose runtime to ask.') }),
  output: z.object({ subagents: z.array(SubagentInfoSchema) }),
  surfaces: { http: { method: 'get', path: '/api/subagents' } },
  invoke: async (_deps, { sessionId }) => ({
    subagents: await readerOf().subagents(one(sessionId) || undefined),
  }),
});

/** The runtime menus, one domain per id prefix; on every server. */
export const runtimeMenuDomains: readonly CapabilityDomain[] = [
  { name: 'capabilities', capabilities: [runtimeMatrixCapability] },
  { name: 'models', capabilities: [modelsCapability] },
  { name: 'commands', capabilities: [commandsCapability] },
  { name: 'subagents', capabilities: [subagentsCapability] },
];

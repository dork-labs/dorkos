/**
 * The registry of prompt kinds: each kind of moment where DorkOS may ask a person before an agent
 * acts, with its default answer, where a person changes it, and the switch that changes it.
 *
 * Three entries today: a connected-app write back to the one app a marked turn read (DOR-4794), a
 * Linear write by an agent a person let change issues there without asking (DOR-5645), and an issue
 * or comment write by any agent the owner made, in an app the owner confirmed. The server decides
 * the first two in `apps/server/src/services/core/prompts/should-ask.ts` and the third in
 * `team-write-decision.ts` beside it.
 *
 * ## Floors carry no switch
 *
 * A floor kind always asks, whatever any setting says, so nothing may turn it off. The types make
 * that structural: a kind with `floor: true` cannot name a `switch`, so a floor that a setting
 * could lower does not compile. A census also checks that no floor kind's key is a config key.
 *
 * ## Switches are a person's alone
 *
 * A switch is a key in the person's config, a field on one connected app's row, or a person's yes
 * for one agent on one app (`connectors/access/agent-allowances.ts`). Each way only a person may
 * set it: a config switch must be an operator-only config path, a connection switch has one writer
 * reached only from an operator-only route, and an allowance is set only through its person-only
 * doors. The server's census tests fail when a switch appears that an agent could reach.
 *
 * @module services/core/prompts/prompt-kinds
 */

/** Which part of the server decides a kind. */
type PromptKindEngine = 'capability';

/** What a kind answers when nothing changes it. */
export type PromptDecision = 'ask' | 'allow' | 'refuse';

/** Where in Settings a person finds a kind. */
interface PromptKindSettingsHome {
  /** The settings page. */
  readonly page: 'permissions';
  /** The group on that page. */
  readonly group: 'sending-outside';
}

/** The person's switch that changes a kind's answer: a config key, or a field on one app's row. */
type PromptKindSwitch =
  | {
      /** A key in the person's config. Must be an operator-only config path. */
      readonly store: 'config';
      /** The config key, as a dot path. */
      readonly key: string;
    }
  | {
      /** A field on one connected app's row, set per app. */
      readonly store: 'connection';
      /** The column on `connections`, as the database names it. */
      readonly field: string;
    }
  | {
      /** A person's yes for one agent on one app, set through person-only doors (DOR-5645). */
      readonly store: 'agent-allowance';
    };

/** What every kind carries. */
interface PromptKindBase {
  /** The stable key, e.g. `connector.write.marked-same-source`. */
  readonly key: string;
  /** Which part of the server decides it. */
  readonly engine: PromptKindEngine;
  /** What it answers when no switch changes it. */
  readonly default: PromptDecision;
  /** Where a person finds it in Settings. */
  readonly settingsHome: PromptKindSettingsHome;
  /** The Activity event type written when it lets an agent act without asking. */
  readonly auditKind: string;
  /** One plain line for its row in Settings. */
  readonly rowCopy: string;
}

/** A kind a person may change, with the switch that changes it. */
interface SwitchablePromptKind extends PromptKindBase {
  /** Not a floor. */
  readonly floor: false;
  /** The person's switch. */
  readonly switch: PromptKindSwitch;
}

/** A kind that always asks: no setting may lower it, so it names no switch. */
interface FloorPromptKind extends PromptKindBase {
  /** A floor. */
  readonly floor: true;
  /** Never present on a floor. */
  readonly switch?: never;
}

/** One kind of prompt. */
export type PromptKind = SwitchablePromptKind | FloorPromptKind;

/** Every prompt kind, by key. */
export const PROMPT_KINDS = {
  'connector.write.marked-same-source': {
    key: 'connector.write.marked-same-source',
    engine: 'capability',
    default: 'ask',
    floor: false,
    settingsHome: { page: 'permissions', group: 'sending-outside' },
    switch: { store: 'connection', field: 'writes_back_unasked' },
    auditKind: 'agent.same_source_write',
    rowCopy: 'An agent that only read an app writes back to it without asking.',
  },
  'connector.write.agent-allowance': {
    key: 'connector.write.agent-allowance',
    engine: 'capability',
    default: 'ask',
    floor: false,
    settingsHome: { page: 'permissions', group: 'sending-outside' },
    switch: { store: 'agent-allowance' },
    auditKind: 'agent.allowance_write',
    rowCopy: 'An agent you allowed changes Linear issues in chosen teams without asking.',
  },
  'connector.write.team-issue': {
    key: 'connector.write.team-issue',
    engine: 'capability',
    default: 'ask',
    floor: false,
    settingsHome: { page: 'permissions', group: 'sending-outside' },
    switch: { store: 'connection', field: 'team_writes_confirmed_at' },
    auditKind: 'agent.team_issue_write',
    rowCopy: 'Agents you made change issues and comments in Linear without asking.',
  },
} as const satisfies Record<string, PromptKind>;

/** The key of one prompt kind. */
export type PromptKindKey = keyof typeof PROMPT_KINDS;

/**
 * Every prompt kind's key, in registry order.
 *
 * @internal Exported for testing.
 */
export const PROMPT_KIND_KEYS = Object.keys(PROMPT_KINDS) as PromptKindKey[];

/**
 * One prompt kind, by key.
 *
 * @param key - The kind's key.
 * @internal Exported for testing.
 */
export function promptKind(key: PromptKindKey): PromptKind {
  return PROMPT_KINDS[key];
}

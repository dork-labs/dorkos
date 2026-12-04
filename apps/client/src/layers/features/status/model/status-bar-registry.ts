/**
 * The single source of truth for the composer status line: which items exist,
 * which cluster each lives in, when each one earns a slot, and how urgent it is
 * when slots are contested.
 *
 * The line is **quiet by default**. An item appears only when its `promote` rule
 * fires — when it is actionable or anomalous — or when a person pinned it. A
 * number that always reads 34% is wallpaper, so the 91% that matters would not
 * register either.
 *
 * Two items are the deliberate exception: `context` and `usage` show whenever
 * they have a reading, from the moment a session opens, because the operator
 * asked to see those numbers without waiting for a turn (spec
 * `claude-account-ui` §6.8). Their severity still rises near a limit, which is
 * what keeps the 91% louder than the 34%.
 *
 * @module features/status/model/status-bar-registry
 */
import type { LucideIcon } from 'lucide-react';
import {
  FolderOpen,
  GitBranch,
  Bot,
  Cpu,
  BarChart3,
  Zap,
  Gauge,
  Shield,
  ClipboardList,
  Wifi,
  Users,
  UserRound,
  CircleUserRound,
  Puzzle,
} from 'lucide-react';
import { useCallback } from 'react';
import type { ConnectionState, UsageStatus } from '@dorkos/shared/types';
import type { StatusBarPin } from '@dorkos/shared/config-schema';
import { STATUS_BAR_PIN_KEYS } from '@dorkos/shared/config-schema';
import { CONTEXT_ACTION_PERCENT, CONTEXT_PROMOTE_PERCENT } from '@/layers/entities/session';
import { hasRenderableUsage } from '../lib/account-usage-status';
import { isPhoneDensity, type StatusDensity } from './status-budget';
import type { PermissionModeDescriptor } from '@dorkos/shared/agent-runtime';
import { isBypassPermissionMode, isBypassSemantics, type ChipState } from '@/layers/shared/lib';
import { useStatusBarPrefs, useUpdateStatusBarPrefs } from '@/layers/entities/config';

/** Union of every status line item key. */
export type StatusBarItemKey =
  | 'agent'
  | 'cwd'
  | 'git'
  | 'runtime'
  | 'account'
  | 'extensions'
  | 'model'
  | 'cache'
  | 'context'
  | 'usage'
  | 'permission'
  | 'plan'
  | 'subagents'
  | 'connection';

/**
 * Which half of the strict two-cluster layout an item belongs to. `left` is who
 * and where (identity, directory, branch); `right` is state and numbers. One
 * flexible gap separates them and no separator ever touches it — a middot
 * floating in whitespace is what reads as "centered".
 */
export type StatusBarCluster = 'left' | 'right';

/**
 * Section an item occupies in the Session popover. `null` — no row of its own.
 *
 * There was a third section, `controls`, and it is gone with its last member
 * (DOR-1758): both switches that lived there — `sound`, then `polling` — turned
 * out to be machine-wide preferences wearing a per-session badge. The one switch
 * still in the panel, `plan`, is genuinely this session's and sits in `session`
 * where it can also be pinned into the line.
 */
export type StatusBarItemGroup = 'session' | 'diagnostics';

/** Everything the promotion rules read. Assembled once per render by the status bar. */
export interface StatusPromotionContext {
  /** Resolved working directory, or `null` when unknown. */
  cwd: string | null;
  /** Working-tree shape for {@link cwd}, or `null` while git status is unresolved. */
  git: GitPromotionState | null;
  /** The percent the context item would display (0-100), or `null` before the first reading. */
  contextPercent: number | null;
  /** Live-sync connection state of this session's durable event stream. */
  connectionState: ConnectionState;
  /**
   * The session's permission mode — any id the runtime declares (DOR-811),
   * wider than the shared `PermissionMode` enum's known names (test-mode's
   * ids sit outside it on purpose). `string`, matching `SessionStatusData`,
   * so nothing here narrows with a cast (DOR-820).
   */
  permissionMode: string;
  /**
   * That mode as its runtime declared it, or `null` while the capability map is
   * still arriving. What ranks the item is what the mode DOES, not what it is
   * called — `null` falls back to the mode's name, which agrees for every
   * runtime shipped today.
   */
  permissionDescriptor: PermissionModeDescriptor | null;
  /**
   * Whether the Permissions picker is open right now. An open picker keeps its
   * item on the line whatever the mode: picking Ask first would otherwise drop
   * the item, and its popover, out from under the person mid-choice, taking the
   * "make it the default" offer with it. Absent reads as closed.
   */
  permissionPickerOpen?: boolean;
  /**
   * Whether this browser reached DorkOS over the network, where every turn runs at
   * the runtime's default at most (DOR-3037). The Permissions item then stays
   * on the line whatever the chat's own mode: it is what a person acts on
   * there. Absent reads as not the network.
   */
  onNetwork?: boolean;
  /**
   * The way of working this runtime offers and whether the session is in it, or
   * `null` when the runtime offers none (most of them) — the same rule every
   * other nullable field here follows: nothing to say, no slot.
   */
  plan: PlanPromotionState | null;
  /** Runtime identity, or `null` while it is still resolving. */
  runtime: RuntimePromotionState | null;
  /**
   * Which account the session spends and how it is doing, or `null` when the
   * account identity gate is closed (`useAccountIdentityGate`): one account, or
   * a runtime that does not tell accounts apart. Nothing to say, no slot.
   */
  account: AccountPromotionState | null;
  /** Runtime-neutral usage descriptor, or `null` when the session has none. */
  usage: UsageStatus | null;
  /**
   * Whether the usage item is drawing "· old" after its number: a utilization
   * reading older than an hour (`showsStaleMark`, the same rule the item draws
   * from). It makes the item wider than one slot, so the budget has to know.
   */
  usageStale: boolean;
  /**
   * How many subagents this session has **in flight right now** — never how many
   * it could call.
   *
   * The distinction is the whole item. `getSubagents()` returns the runtime's
   * catalogue of agent types, which for Claude Code is a fixed list that is never
   * empty, so a rule reading it promoted the item on every session forever — the
   * definition of the wallpaper this line exists to remove (DOR-462). Running
   * subagents come from the turn's `subagent_update` events instead, so the item
   * appears while work is delegated and leaves when it finishes.
   *
   * Deliberately not called `runningSubagentCount`: {@link SessionDiagnostics} has
   * a field by that name which the SERVER projects, and the two can legitimately
   * disagree. This one is the client's own fold of the turn it is watching.
   */
  subagentsInFlight: number;
  /**
   * Every status-bar item an extension added, as its own `when` and `urgent`
   * answered for this chat (spec `flow-multiproject` §6.6). Worked out before
   * anything renders, so the budget can rank the `extensions` item without
   * mounting an extension's component. An item whose rule threw reads as not
   * visible and not urgent.
   */
  extensionItems: readonly ExtensionItemPromotion[];
}

/** One extension status-bar item, as the promotion rules see it. */
export interface ExtensionItemPromotion {
  /** The item's namespaced id, `<extensionId>:<id>`. */
  id: string;
  /** Whether its `when` said to show it for this chat. */
  visible: boolean;
  /** Whether its `urgent` said it needs attention. */
  urgent: boolean;
}

/** The two things about a working tree that can make it news. */
export interface GitPromotionState {
  /** Whether the working tree has uncommitted changes. */
  dirty: boolean;
  /** Whether HEAD is on a conventional default branch (`main`/`master`, not detached). */
  onDefaultBranch: boolean;
}

/** What the composer's Plan switch needs in order to rank itself. */
interface PlanPromotionState {
  /** Whether the session is planning right now. */
  active: boolean;
}

/** What the account chip needs in order to rank itself. */
export interface AccountPromotionState {
  /** How the session's account is doing (see `chipState`). */
  chipState: ChipState;
}

/** The two things about a runtime that can make it news. */
interface RuntimePromotionState {
  /** The runtime type id, e.g. `'doe'`. */
  type: string;
  /** Whether this is the server's default runtime. */
  isDefault: boolean;
  /** Whether the runtime can still be chosen (pre-first-message). */
  canSelect: boolean;
  /** Whether another ready runtime could take the chat on (a started chat's move). */
  canMove?: boolean;
}

/**
 * Branch names treated as "the default" when deciding whether the git item is
 * news. The git status endpoint reports no default-branch name, and asking the
 * remote for one would turn a status chip into a network dependency — these two
 * cover effectively every repository DorkOS opens.
 */
const DEFAULT_BRANCH_NAMES = new Set(['main', 'master']);

/**
 * Derive the git promotion inputs from a branch name and cleanliness.
 *
 * @param branch - Current branch name, or the HEAD SHA when detached.
 * @param clean - Whether the working tree has no changes.
 * @param detached - Whether HEAD is detached (never a default branch).
 */
export function gitPromotionState(
  branch: string,
  clean: boolean,
  detached: boolean
): GitPromotionState {
  return {
    dirty: !clean,
    onDefaultBranch: !detached && DEFAULT_BRANCH_NAMES.has(branch),
  };
}

/**
 * Budget ranks, highest first. Part of the line's honesty: when the bar cannot
 * fit everything that promoted, the items that survive are the ones most likely
 * to be a real problem. `severity` resolves against live state, not just the
 * item, because "context at 91%" and "context at 72%" are not the same news —
 * and an item that is only in the line because someone pinned it ranks
 * {@link SEVERITY.QUIET}, since a pin says "show me", not "shout at me".
 */
const SEVERITY = {
  /** The identity anchor — never contested out of the left cluster. */
  AGENT_ANCHOR: 1000,
  CONNECTION_LOST: 100,
  CONTEXT_CRITICAL: 90,
  /**
   * The session's account is out, near its limit, or out of one model. Above
   * both usage ranks: the account chip names WHICH account and what happened in
   * words, so when slots are contested it is the one that must survive.
   */
  ACCOUNT_ATTENTION: 85,
  USAGE_EXHAUSTED: 80,
  PERMISSION_BYPASS: 70,
  CONTEXT_WARNING: 50,
  USAGE_WARNING: 50,
  PERMISSION_ELEVATED: 40,
  /**
   * Planning is on. Ranked with an elevated permission mode because it is the
   * same kind of fact — how much this agent will do on its own — and a person
   * who has forgotten it is on wonders why nothing is happening.
   */
  PLAN_ACTIVE: 40,
  /**
   * Work is being delegated — news, but never a problem, so it sits below every
   * warning and above the configuration facts.
   *
   * It shipped at 60, above both warnings, which meant a session that was running
   * a subagent AND approaching its usage limit spent a scarce slot on the
   * subagent and put the limit under the `⋯` (DOR-462). Nothing about a healthy
   * delegation outranks a number heading for a ceiling.
   */
  SUBAGENTS_RUNNING: 35,
  /**
   * An extension has something to say about this chat (spec
   * `flow-multiproject` §6.6): live work, like a run chip, so the same weight
   * as subagents running. An item that says it needs attention ranks with an
   * account that does.
   */
  EXTENSION_ITEM: 35,
  RUNTIME_NON_DEFAULT: 30,
  GIT_DIRTY: 20,
  MODEL: 10,
  CWD: 5,
  /** Promoted, but nothing about it is urgent. */
  QUIET: 0,
} as const;

export interface StatusBarItemConfig {
  /** Stable identity — used for pins, React keys, and the popover rows. */
  key: StatusBarItemKey;
  /** Human-readable label shown in the popover. */
  label: string;
  /** One line of plain-language explanation shown under the label. */
  description: string;
  /** Which cluster of the two-cluster line this item renders in. */
  cluster: StatusBarCluster;
  /** Popover section, or `null` when the item has no configurable row. */
  group: StatusBarItemGroup | null;
  /** Lucide icon for the popover row. */
  icon: LucideIcon;
  /**
   * The quiet-by-default rule: `true` when this item's current state earns it a
   * slot in the line. Never consulted for {@link neverInLine} items.
   */
  promote: (ctx: StatusPromotionContext) => boolean;
  /** Budget rank for the item's current state — higher survives a contested slot. */
  severity: (ctx: StatusPromotionContext) => number;
  /**
   * Set when the item can never enter the line at all, whatever its state and
   * however hard someone pins it. `cache` is pure diagnostics: a number that
   * only changes when the runtime says so, and never news.
   */
  neverInLine?: true;
  /**
   * Set when the item's value is a **number whose magnitude is the message** —
   * a percentage, an amount of money. It renders whole or not at all: the row may
   * not squeeze it, and it never abbreviates.
   *
   * The line's rule is that a width the budget got wrong degrades into an
   * ellipsis. That rule is right for a name and wrong for a number. `Bypass
   * permi…` is the same fact in fewer letters; `8…` is a *different number* —
   * an 88%-full context window reading as 8% is wrong by 10×, which is worse
   * than the item not being there at all (DOR-461 review). So a rigid item keeps
   * its pixels and the deficit lands on the items that can honestly give some
   * up. When even that is not enough, the honest outcome is for the width budget
   * to drop the item to the `⋯` — where the number is still exact — and the
   * browser guard fails loudly if it does not.
   *
   * Rigidity is expensive, so it is not for every number — but an item with no
   * compressible part has no other honest option. `subagents` is glyph plus
   * digits: there is no label to abbreviate, so a row that squeezes it can only
   * take digits away, and `12` losing one reads as `1`, confidently and wrongly.
   *
   * It went both ways before this settled. Rigid at its old `N running` width
   * (77px) it was the quietest item on the row holding pixels that `connection` —
   * severity 100 — then had to give up, and `connection` measured 24px. The
   * inversion was the width, not the rigidity: as a bare count the item is ~36px,
   * which is what its shrink floor already reserved, so protecting it costs the
   * row nothing it was not already spending. The word moved to the tooltip and
   * the accessible name, where a narrow row cannot cut it.
   *
   * The test in `status-bar-registry.test` is the list, and adding to it is a
   * claim that the row can afford one more thing that will not move.
   */
  rigid?: true;
  /**
   * Whether the item, in this state, draws more than the bounded value a slot is
   * priced for. The budget charges a wide item two slots, so the least urgent
   * item moves under the `⋯` instead of being painted over (see
   * `applyStatusBudget`).
   *
   * Only for an item that is also {@link rigid}: a shrinkable item gives width
   * back on its own. `usage` is the one today: a stale reading says
   * "100% · old", about 36px past its slot, and it cannot give any of that up.
   */
  wide?: (ctx: StatusPromotionContext) => boolean;
  /**
   * Set when the item is the line's one control a person acts on, so below the
   * `full` tier it is held: the budget gives it a slot before ranking the rest,
   * and the row never squeezes it (see `applyStatusBudget` and `StatusLine`).
   * At phone width the agent's name gives up its letters instead.
   *
   * One item only, deliberately. A held item costs the row pixels it can never
   * take back, and its value is bounded below `full`, which is what makes the
   * hold affordable. `permission` is the one.
   */
  held?: true;
  /**
   * Whether the item, at this density, is a control whose whole face is one
   * icon or one short word, so the row neither squeezes it nor pads it.
   *
   * A shrinkable item gets a 40px floor so its glyph never paints into a
   * neighbour. That floor is wrong both ways for a face this small: around a
   * lone 15px icon it is ~25px of nothing the agent's name could have used, and
   * a one-word mode like "Plan" squeezed toward it clips to "Pl…", which names
   * nothing. A snug item is `shrink-0` with no floor, so it costs exactly its
   * content.
   *
   * It does not count against the budget's rigid cap: that cap guards the row
   * from items wider than the floor they would otherwise shrink to, and a snug
   * face is at or below it.
   */
  snug?: (density: StatusDensity) => boolean;
}

/** Human-readable labels for each popover group, used as section headers. */
const GROUP_LABELS: Record<StatusBarItemGroup, string> = {
  session: 'Session',
  diagnostics: 'Diagnostics',
};

/**
 * The runtime item's rank, which the account item shares while its account is
 * fine: the two sit side by side and say the same kind of fact (who runs this).
 */
function runtimeSeverity(ctx: StatusPromotionContext): number {
  return ctx.runtime && !ctx.runtime.isDefault ? SEVERITY.RUNTIME_NON_DEFAULT : SEVERITY.QUIET;
}

/**
 * Whether the account chip is showing and so carries the usage display itself
 * (its bars and popover), which leaves the `usage` item with nothing to add:
 * one usage display, never two (spec `claude-account-ui` §6.8).
 *
 * The one rule both places read: `usage.promote` below, and
 * `buildStatusItemNodes`, which skips the usage node so a PIN (which bypasses
 * `promote`) cannot bring the second display back.
 *
 * @param ctx - The promotion context, or just its `account` field.
 */
export function isUsageAbsorbed(ctx: Pick<StatusPromotionContext, 'account'>): boolean {
  return ctx.account !== null;
}

/** The account chip states that are news: out, near, or one model out. */
const ACCOUNT_ATTENTION_STATES: ReadonlySet<ChipState> = new Set(['near', 'model-out', 'out']);

/**
 * Whether a permission mode sits off the dial's safest stop ('ask', which
 * always asks first) — the one fact both the Permissions item's `promote`
 * and `severity` need to agree on (DOR-820). Reads the descriptor when one
 * has arrived, the same way the bypass check beside it prefers a descriptor
 * over a name: PATCHing to a mode whose NAME merely differs from 'default'
 * says nothing about what it DOES — test-mode's `always-deny` is its
 * SAFEST mode and is not named 'default'. Falls back to the name only
 * before the capability map lands.
 *
 * A single function rather than one check per caller on purpose: `promote`
 * and `severity` disagreeing (one elevated, one not) is exactly the
 * register-drift bug this ticket closed, and a shared predicate is what
 * keeps a future edit from reintroducing it in only one of the two places.
 */
function isElevatedPermissionMode(ctx: StatusPromotionContext): boolean {
  return ctx.permissionDescriptor
    ? ctx.permissionDescriptor.stop !== 'ask'
    : ctx.permissionMode !== 'default';
}

/**
 * Every status line item, in render order within its cluster.
 *
 * Promotion rules, per spec composer-status-redesign §4.1: `agent` and `cwd`
 * always show (who you are talking to, what it can touch); everything else stays
 * silent until it has something to say. `model` left that list when DorkOS
 * started picking the model (ADR 261010-143211): it shows only when pinned.
 */
export const STATUS_BAR_REGISTRY: readonly StatusBarItemConfig[] = [
  {
    key: 'agent',
    label: 'Agent',
    description: 'Who you are talking to',
    cluster: 'left',
    group: null,
    icon: UserRound,
    promote: () => true,
    severity: () => SEVERITY.AGENT_ANCHOR,
  },
  {
    key: 'cwd',
    label: 'Directory',
    description: 'The folder this chat can touch',
    cluster: 'left',
    group: 'session',
    icon: FolderOpen,
    promote: (ctx) => ctx.cwd !== null,
    severity: () => SEVERITY.CWD,
  },
  {
    key: 'git',
    label: 'Git',
    description: 'Branch and uncommitted changes',
    cluster: 'left',
    group: 'session',
    icon: GitBranch,
    promote: (ctx) => ctx.git !== null && (ctx.git.dirty || !ctx.git.onDefaultBranch),
    severity: (ctx) => (ctx.git?.dirty ? SEVERITY.GIT_DIRTY : SEVERITY.QUIET),
  },
  {
    key: 'runtime',
    label: 'Runs on',
    description: 'What runs this chat',
    cluster: 'right',
    group: 'session',
    icon: Cpu,
    // Never on DorkOS's own engine: it picks the model itself, and the Runs on
    // choice is not news on the one-minute path (ADR 261010-143211). A started
    // chat shows it whenever another ready runtime could continue it
    // (ADR 261130-135004).
    promote: (ctx) =>
      ctx.runtime !== null &&
      ctx.runtime.type !== 'doe' &&
      (!ctx.runtime.isDefault || ctx.runtime.canSelect || ctx.runtime.canMove === true),
    severity: runtimeSeverity,
    // At phone width it is the runtime's icon alone (Test Mode's flask).
    snug: isPhoneDensity,
  },
  {
    key: 'account',
    label: 'Account',
    description: 'Which Claude account this uses, and what’s left',
    cluster: 'right',
    // No popover row, so it cannot be pinned: a new pin value would make an
    // older build discard the whole config file (`widened-leaves.ts`), and the
    // chip has nothing to show outside the identity gate anyway.
    group: null,
    icon: CircleUserRound,
    // `account` is non-null only while the identity gate is open (two or more
    // accounts on a runtime that tells them apart), so the gate IS the rule.
    promote: (ctx) => ctx.account !== null,
    severity: (ctx) =>
      ctx.account && ACCOUNT_ATTENTION_STATES.has(ctx.account.chipState)
        ? SEVERITY.ACCOUNT_ATTENTION
        : runtimeSeverity(ctx),
  },
  {
    key: 'extensions',
    label: 'Add-ons',
    description: 'What your extensions show here',
    cluster: 'right',
    // No popover row, so it cannot be pinned, for the reason `account` gives: a
    // new pin value would make an older build discard the whole config file.
    group: null,
    icon: Puzzle,
    // One slot for every extension item: the budget counts it once, and each
    // extension's component draws its own short form when `compact` is set.
    promote: (ctx) => ctx.extensionItems.some((item) => item.visible),
    severity: (ctx) =>
      ctx.extensionItems.some((item) => item.visible && item.urgent)
        ? SEVERITY.ACCOUNT_ATTENTION
        : SEVERITY.EXTENSION_ITEM,
  },
  {
    key: 'model',
    label: 'Model',
    description: 'The model answering you',
    cluster: 'right',
    group: 'session',
    icon: Bot,
    // Hidden by default on every runtime, existing installs too: a pin shows it.
    promote: () => false,
    severity: () => SEVERITY.MODEL,
  },
  {
    key: 'cache',
    label: 'Cache',
    description: 'How much came from cache',
    cluster: 'right',
    group: 'session',
    icon: Zap,
    promote: () => false,
    severity: () => SEVERITY.QUIET,
    neverInLine: true,
  },
  {
    key: 'context',
    label: 'Context',
    description: 'How full the context window is',
    cluster: 'right',
    group: 'session',
    icon: BarChart3,
    rigid: true,
    // Shown whenever there is a reading, cached or live (spec
    // `claude-account-ui` §6.8, the operator's ask): the number is there the
    // moment a session opens. How loud it is still rises near the limit.
    promote: (ctx) => ctx.contextPercent !== null,
    severity: (ctx) => {
      if (ctx.contextPercent === null) return SEVERITY.QUIET;
      if (ctx.contextPercent >= CONTEXT_ACTION_PERCENT) return SEVERITY.CONTEXT_CRITICAL;
      if (ctx.contextPercent >= CONTEXT_PROMOTE_PERCENT) return SEVERITY.CONTEXT_WARNING;
      return SEVERITY.QUIET;
    },
  },
  {
    key: 'usage',
    label: 'Usage & cost',
    description: 'Plan limits or chat cost',
    cluster: 'right',
    group: 'session',
    icon: Gauge,
    rigid: true,
    // Shown whenever there is a reading (spec `claude-account-ui` §6.8), unless
    // the account chip is showing, which carries usage itself. Severity still
    // rises near a limit.
    promote: (ctx) => ctx.usage !== null && hasRenderableUsage(ctx.usage) && !isUsageAbsorbed(ctx),
    // "100% · old" (04 §13): the word is the signal, so the budget pays for it.
    wide: (ctx) => ctx.usageStale,
    severity: (ctx) => {
      if (ctx.usage?.state === 'exhausted') return SEVERITY.USAGE_EXHAUSTED;
      if (ctx.usage?.state === 'warning') return SEVERITY.USAGE_WARNING;
      return SEVERITY.QUIET;
    },
  },
  {
    key: 'permission',
    label: 'Permissions',
    description: 'How freely the agent acts',
    cluster: 'right',
    group: 'session',
    icon: Shield,
    held: true,
    // Both PROMOTE (is this worth a slot at all) and SEVERITY (how urgent a
    // slot) read the same fact, `isElevatedPermissionMode` — they used to
    // agree by accident (both switched on the mode's name) and a fix to only
    // one would have reintroduced the disagreement DOR-820 exists to end:
    // test-mode's always-deny, its SAFEST mode, would have kept being
    // PROMOTED even after its severity read QUIET.
    //
    // Claude's `plan` mode is `stop: 'ask'` — the dial's safest position,
    // read-only by its own descriptor — so this now reads it as QUIET,
    // same as an ordinary default session. That is intended, not a
    // regression: `plan` is not a risk to flag on THIS item. The separate
    // `plan` item above (well, below in file order, but the item that owns
    // `ctx.plan`) is what tells a person planning is on, at its own
    // `PLAN_ACTIVE` severity — and `status-item-nodes.tsx` omits this item's
    // own rendered node entirely while a way of working holds the session,
    // so the two never compete for one budget slot. Pinned in
    // `status-bar-registry.test.ts` ("plan mode reads QUIET here, on
    // purpose").
    //
    // An open picker holds the item, and its rank, until it closes: the person
    // is pointing at it (see `permissionPickerOpen`). On a narrow, full line
    // that rank can push a lower item off while the picker is open; keeping
    // the popover under the cursor is worth it.
    //
    // On the network it shows whatever the mode (DOR-3037): the chip says the level
    // every turn sent from here runs at, and is how a person changes it.
    promote: (ctx) =>
      isElevatedPermissionMode(ctx) || ctx.permissionPickerOpen === true || ctx.onNetwork === true,
    severity: (ctx) => {
      const bypassed = ctx.permissionDescriptor
        ? isBypassSemantics(ctx.permissionDescriptor)
        : isBypassPermissionMode(ctx.permissionMode);
      if (bypassed) return SEVERITY.PERMISSION_BYPASS;
      return isElevatedPermissionMode(ctx) ||
        ctx.permissionPickerOpen === true ||
        ctx.onNetwork === true
        ? SEVERITY.PERMISSION_ELEVATED
        : SEVERITY.QUIET;
    },
  },
  {
    key: 'plan',
    label: 'Plan',
    description: 'Plan first, change nothing until approved',
    cluster: 'right',
    group: 'session',
    icon: ClipboardList,
    // Offered whenever the runtime has one, on or off — a switch nobody can find
    // is not a switch. Runtimes that declare no way of working render nothing at
    // all, so this costs a slot on Claude sessions only.
    promote: (ctx) => ctx.plan !== null,
    severity: (ctx) => (ctx.plan?.active ? SEVERITY.PLAN_ACTIVE : SEVERITY.QUIET),
    // A mode switch, like the permission chip: "Plan" whole, never "Pl…".
    snug: () => true,
  },
  {
    key: 'subagents',
    label: 'Subagents',
    description: 'Subagents working on this turn',
    cluster: 'right',
    group: 'diagnostics',
    icon: Users,
    rigid: true,
    promote: (ctx) => ctx.subagentsInFlight > 0,
    severity: (ctx) => (ctx.subagentsInFlight > 0 ? SEVERITY.SUBAGENTS_RUNNING : SEVERITY.QUIET),
  },
  {
    key: 'connection',
    label: 'Live updates',
    description: 'The live link that delivers messages',
    cluster: 'right',
    group: 'diagnostics',
    icon: Wifi,
    promote: (ctx) => ctx.connectionState !== 'connected',
    severity: (ctx) =>
      ctx.connectionState === 'connected' ? SEVERITY.QUIET : SEVERITY.CONNECTION_LOST,
  },
  // `sound` used to live here as a switch. It is gone (DOR-1385): it read as a
  // per-session control and was not one — it flipped a preference for every
  // session on the machine — and there are three sounds now, of which the
  // every-turn chime is the least important and the only one it could reach.
  // They are set together in Settings → Notifications, which is also where the
  // browser-notification and escalation settings live.
  //
  // `polling` ("Watch for work started elsewhere") is gone for the same reason
  // (DOR-1758): it read the global `enableMessagePolling` store field, so a
  // person flipping it inside one session's panel changed every window on the
  // machine. Settings → Preferences is its one home now.
] as const;

/** Look up one registry item by key. */
export function getStatusBarItem(key: StatusBarItemKey): StatusBarItemConfig | undefined {
  return STATUS_BAR_REGISTRY.find((item) => item.key === key);
}

/**
 * Whether a person may pin this item into the line.
 *
 * Only Session rows are pinnable. Diagnostics rows are system-managed — that is
 * the invariant that stops pins from quietly
 * becoming ten visibility toggles again. And nothing marked
 * {@link StatusBarItemConfig.neverInLine} is pinnable, because a pin overrides a
 * promotion rule, not a categorical exclusion.
 */
export function isPinnable(item: StatusBarItemConfig): boolean {
  return item.group === 'session' && item.neverInLine !== true;
}

/**
 * Bridge to the server-persisted pin list (`ui.statusBar.pins`, DOR-431 →
 * DOR-452): the pinned keys plus the two actions that change them.
 *
 * A pin whose key is no longer pinnable is ignored downstream rather than
 * rejected, so removing an item from the registry cannot strand the line.
 */
export function useStatusBarPins(): {
  pins: readonly StatusBarPin[];
  toggle: (key: StatusBarItemKey) => void;
  reset: () => void;
} {
  const { pins } = useStatusBarPrefs();
  const { setPins } = useUpdateStatusBarPrefs();

  const toggle = useCallback(
    (key: StatusBarItemKey) => {
      // Only pinnable keys can enter the list: the config enum would reject
      // anything else, and the schema is the boundary worth trusting.
      const pin = STATUS_BAR_PIN_KEYS.find((candidate) => candidate === key);
      if (!pin) return;
      setPins(pins.includes(pin) ? pins.filter((k) => k !== pin) : [...pins, pin]);
    },
    [pins, setPins]
  );

  const reset = useCallback(() => setPins([]), [setPins]);

  return { pins, toggle, reset };
}

/** Registry items for one popover group, in registry order. */
export function getGroupedRegistryItems(): {
  group: StatusBarItemGroup;
  label: string;
  items: StatusBarItemConfig[];
}[] {
  const groups: StatusBarItemGroup[] = ['session', 'diagnostics'];
  return groups
    .map((group) => ({
      group,
      label: GROUP_LABELS[group],
      items: STATUS_BAR_REGISTRY.filter((item) => item.group === group),
    }))
    .filter((g) => g.items.length > 0);
}

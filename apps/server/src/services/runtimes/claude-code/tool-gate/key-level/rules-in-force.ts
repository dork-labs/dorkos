/**
 * In work a limited key started, the key's level decides each call: a call an allow rule might run
 * goes to a person instead.
 *
 * The rules are the ones Claude Code itself holds right now (`Query.listPermissionRules`): every
 * settings file it loaded, the launch's own, this session's, and those a skill or slash command
 * brings for its turn. Deny rules are Claude Code's and still refuse. A call no rule might allow is
 * left to the turn's mode, so what the level runs by itself still runs.
 *
 * A hook that can answer for the person counts like a rule (`Query.getHooksListing`), and so, for a
 * shell command, does the setting that runs sandboxed ones unasked (`Query.getSettings`). A helper's own
 * rules and hooks are in neither list, nor are the rules of a skill the model called, so a helper's
 * calls, and every call once the chat has used a skill, always count as ones a rule might allow. So
 * does any call when a list can't be read, or doesn't come in time.
 *
 * @module services/runtimes/claude-code/tool-gate/key-level/rules-in-force
 */
import path from 'node:path';
import type { SDKControlListPermissionRulesResponse } from '@anthropic-ai/claude-agent-sdk';
import {
  PERMISSION_RULES_ACK_TIMEOUT_MS,
  requestWithinBound,
} from '../../sessions/bounded-control.js';
import { editTargetOf, reachesFiles, ruleWordsMayFit, runsShell } from '../folder-rule-match.js';
import { ruleMayAllowCall } from '../folder-rules/folder-rule-call.js';
import { inside, type ReadFolders } from '../held-turn-reads.js';

/** What the model is told when a key's level puts a call to a person. */
export const KEY_LEVEL_ASK_REASON =
  'A program started this work, so this call needs a person’s yes.';

/**
 * Whether a card's reason is the line above, which the card's own line already says.
 *
 * @param reason - The reason a card came with.
 */
export function isKeyLevelReason(reason: string | undefined): boolean {
  return reason === KEY_LEVEL_ASK_REASON;
}

/** The live Claude Code process of a chat: its turn's, or the one still up between turns. */
export interface LiveRules {
  activeQuery?: object;
  lastQuery?: object;
}

/** The chats that have used a skill since DorkOS opened them. */
const usedSkill = new WeakSet<object>();

/**
 * Note that a chat used a skill, in anyone's turn. A yes to a skill covers loading it, and its
 * hooks outlast the turn, so the note is never taken back.
 *
 * @param session - The chat's live session.
 */
export function noteSkillUsed(session: object): void {
  usedSkill.add(session);
}

/**
 * Whether the chat has used a skill.
 *
 * @param session - The chat's live session.
 */
export function hasUsedSkill(session: object): boolean {
  return usedSkill.has(session);
}

/** One call, as the tool hook sees it. */
interface RuledCall {
  toolName: string;
  input: Record<string, unknown>;
  /** Whether a helper makes it. */
  byHelper: boolean;
  /** Whether the chat used a skill before it. */
  afterSkill: boolean;
  /** Where its shell stands now. */
  runsIn: string;
}

/** One hook Claude Code holds, as its listing names it. */
interface ListedHook {
  event: string;
  matcher: string;
  disabled?: true;
}

/** What this asks the live process, which the SDK ships without declaring; `key-level.binary.test.ts` pins it. */
interface LiveListings {
  listPermissionRules?: () => Promise<SDKControlListPermissionRulesResponse>;
  getHooksListing?: () => Promise<{ hooks: ListedHook[] }>;
  getSettings?: () => Promise<{
    effective: { sandbox?: { autoAllowBashIfSandboxed?: boolean } };
  }>;
}

/** The chat's live process. Reading a listing from a chat with none throws. */
function liveListings(session: LiveRules): LiveListings {
  return (session.activeQuery ?? session.lastQuery) as LiveListings;
}

/** A matcher Claude Code reads as a list of exact tool names. */
const NAME_LIST = /^[\w|, -]+$/;

/** Whether a hook listed for `event` may answer for `toolName`. Read generously. */
function mayAnswer(hook: ListedHook, events: readonly string[], toolName: string): boolean {
  if (hook.disabled || !events.includes(hook.event)) return false;
  if (!NAME_LIST.test(hook.matcher) || hook.matcher.includes('mcp__')) return true;
  return hook.matcher.split(/[|,]/).some((name) => name.trim() === toolName);
}

/**
 * Whether a hook Claude Code holds, from a settings file, a skill or a plugin, might answer `events`
 * for this tool. DorkOS's own hooks are not listed. Throws when the listing can't be read.
 */
async function hookMightAnswer(
  session: LiveRules,
  events: readonly string[],
  toolName: string
): Promise<boolean> {
  const { hooks } = await requestWithinBound(
    async () => liveListings(session).getHooksListing!(),
    PERMISSION_RULES_ACK_TIMEOUT_MS,
    'getHooksListing'
  );
  return hooks.some((hook) => mayAnswer(hook, events, toolName));
}

/** Whether the settings in force run a sandboxed command unasked. Throws when they can't be read. */
async function sandboxedRunsUnasked(session: LiveRules): Promise<boolean> {
  const { effective } = await requestWithinBound(
    async () => liveListings(session).getSettings!(),
    PERMISSION_RULES_ACK_TIMEOUT_MS,
    'getSettings'
  );
  return Boolean(effective.sandbox?.autoAllowBashIfSandboxed);
}

/**
 * Whether Claude Code can't be trusted to put this call's card to a person: a helper may have nobody
 * to show it to, a `PermissionRequest` hook answers the card itself, and a skill can bring one.
 *
 * @param session - The chat's live session.
 * @param call - The call.
 */
export async function cardMayNotReachPerson(
  session: LiveRules,
  { toolName, byHelper }: Pick<RuledCall, 'toolName' | 'byHelper'>
): Promise<boolean> {
  if (byHelper || usedSkill.has(session)) return true;
  try {
    return await hookMightAnswer(session, ['PermissionRequest'], toolName);
  } catch {
    return true;
  }
}

/** The rules and extra folders Claude Code holds now. Throws when they can't be read in full. */
async function rulesInForce(
  session: LiveRules
): Promise<SDKControlListPermissionRulesResponse['state']> {
  const { state } = await requestWithinBound(
    async () => liveListings(session).listPermissionRules!(),
    PERMISSION_RULES_ACK_TIMEOUT_MS,
    'listPermissionRules'
  );
  if (state.withheld) throw new Error('the permission rules were cut');
  return state;
}

/**
 * Whether an allow rule or a hook in force, or an extra folder a settings file or an answer opened,
 * might run this call.
 *
 * @param session - The chat's live session.
 * @param call - The call.
 * @param folders - The folders the launch itself opened.
 */
export async function ruleMightRun(
  session: LiveRules,
  { toolName, input, byHelper, afterSkill, runsIn }: RuledCall,
  folders: ReadFolders
): Promise<boolean> {
  if (byHelper || afterSkill) return true;
  try {
    const { rules, workspaceDirectories } = await rulesInForce(session);
    const call = { toolName, input, runsIn: [folders.cwd, runsIn] };
    if (
      rules.some(
        ({ behavior, notInEffect, rule }) =>
          behavior === 'allow' &&
          !notInEffect &&
          ruleMayAllowCall(rule, call) &&
          ruleWordsMayFit(rule, input)
      )
    ) {
      return true;
    }
    if (await hookMightAnswer(session, ['PreToolUse', 'PermissionRequest'], toolName)) return true;
    if (runsShell(toolName) && (await sandboxedRunsUnasked(session))) return true;
    if (!reachesFiles(toolName)) return false;
    const target = editTargetOf(toolName, input);
    if (target !== undefined && inside(path.resolve(folders.cwd, target), folders.roots)) {
      return false;
    }
    // A folder passed on the command line is the launch's own.
    return workspaceDirectories.some(
      (extra) => extra.source !== 'cliArg' && !inside(extra.path, folders.roots)
    );
  } catch {
    return true;
  }
}

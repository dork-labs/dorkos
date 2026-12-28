/**
 * The input an agent's spin-off chat start accepts (`session_start`, the
 * `chat.start_spin_off` capability): one shape for the capability that lists
 * it and the handler that enforces it, in a runtime-neutral server module both may import.
 *
 * @module lib/session-start/input
 */
import { z } from 'zod';
import {
  EffortLevelSchema,
  PermissionModeSchema,
  SEED_CONTEXT_MAX_LENGTH,
} from '@dorkos/shared/schemas';
import { START_WORK_LIMITS } from '@dorkos/shared/extension-decision-schemas';

/** The longest key a work claim takes, after it is normalised. */
export const CLAIM_KEY_MAX_LENGTH = 120;

/** The input `session_start` accepts. */
export const SessionStartInputShape = {
  prompt: z.string().min(1).describe('The first message of the new session.'),
  title: z
    .string()
    .trim()
    .max(START_WORK_LIMITS.title)
    .optional()
    .describe(
      'A short, plain title people see in the sidebar and tabs, like "Rooms: always answer ' +
        'people" (at most 80 characters). Write one: without it the title comes from `reason`, ' +
        'or is "Started by <you>".'
    ),
  cwd: z
    .string()
    .min(1)
    .describe('Absolute path of the folder the session works in. Must be inside the boundary.'),
  account: z
    .string()
    .min(1)
    .optional()
    .describe(
      'The account to run and bill the session on: a registry id the account usage tool lists, or ' +
        "`default` for this computer's own sign-in. Only for a runtime that has accounts " +
        '(Claude Code). Naming one needs the account policy (the Flow extension) to allow it. ' +
        "Leave it out to use the usual choice: the agent's own account, else the default."
    ),
  runtime: z
    .string()
    .min(1)
    .optional()
    .describe('The runtime to start on (e.g. `claude-code`). Absent: the usual choice.'),
  model: z.string().min(1).optional().describe('The model the session starts with.'),
  effort: EffortLevelSchema.optional().describe('The reasoning effort the session starts with.'),
  permissionMode: PermissionModeSchema.optional().describe(
    'The permission mode saved on the new session: your own level or a lower one; a higher one ' +
      'is refused. The session follows the level set for you as an agent, as your other chats ' +
      'do, and the `permission` in the result is the level it runs at. Absent: your own level, ' +
      'except Full autonomy (e.g. `bypassPermissions`), which must be named here to be granted.'
  ),
  seedContext: z
    .string()
    .min(1)
    .max(SEED_CONTEXT_MAX_LENGTH)
    .optional()
    .describe('Background the new session reads with its first message and the person never sees.'),
  agentPath: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Your own agent folder. The session always runs as you, so this can be left out; any ' +
        'other agent is refused.'
    ),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(START_WORK_LIMITS.reason)
    .optional()
    .describe(
      'Why you are starting it, in plain words (at most 200 characters). The new session ' +
        'shows it as its first line: "Started from <this chat>: <reason>".'
    ),
  reportBack: z
    .enum(['auto', 'off'])
    .optional()
    .describe(
      '`auto` (default): whenever the new chat ends a turn finished, failed, needing the ' +
        'person or paused at an account limit, its last message comes back to this chat as a ' +
        'message (from a room, it wakes your chat there with a turn only you see). `off`: it ' +
        'never reports back on its own.'
    ),
  claim: z
    .string()
    .trim()
    .min(1)
    .max(CLAIM_KEY_MAX_LENGTH)
    .optional()
    .describe(
      'The work the new chat takes on, e.g. a ticket id (DOR-1234), "PR #42" or a branch. The ' +
        'new chat claims it, so your other chats see it is taken. Left out, the one ticket or ' +
        'PR the title or reason names (else the prompt) is claimed. When another live chat of ' +
        'yours already holds it, nothing starts: you get that chat back (`status: ' +
        '"already-running"`, even if its turn ended; message it instead), or a refusal when you ' +
        'cannot read it. A claim lapses after 2 hours with no sign of work. Set `startAnyway` ' +
        'to start a second chat without the claim.'
    ),
  startAnyway: z
    .boolean()
    .optional()
    .describe(
      'Start even though another chat of yours holds the claim. That chat keeps the claim.'
    ),
};

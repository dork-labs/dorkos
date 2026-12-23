/**
 * `accounts_probe`'s computer-side read, a computer tools kit tool (spec
 * `computer-side-starts-alone` §5.9, step C15): the computer starts Claude
 * Code on the account's folder and reads its usage, writing nothing. The home
 * resolves the account, applies the mark refusal and the once-a-minute floor,
 * and writes an `ok` reading to its usage store from the outcome
 * (`probeAccount`).
 *
 * @module services/runtimes/claude-code/accounts/account-probe-kit-tool
 */
import { z } from 'zod';
import { AccountProbeReadingSchema, KIT_READ_IDS } from '@dorkos/shared/computer-kit';
import { defineKitTool } from '../../../core/capability-kit/capability-kit.js';
import { readAccountProbe } from './account-probe.js';

/** The read: one account folder in, what Claude Code reported out. */
export const accountProbeKitTool = defineKitTool({
  id: KIT_READ_IDS.accountProbe,
  title: "Read a Claude account's usage on this computer",
  description:
    "Start Claude Code on one account's folder with nothing to answer and read its usage.",
  tier: 'act',
  area: null,
  areaNote: 'reads usage only: no turn runs, nothing is spent, nothing a person owns changes',
  input: z.object({
    root: z.string().min(1).max(4_096),
    // For the log only, which names the account, never its folder.
    accountId: z.string().min(1).max(200).optional(),
  }),
  output: AccountProbeReadingSchema,
  surfaces: { mcp: { toolName: 'accounts_probe', servers: ['in-session'] } },
  run: (_deps, input) => readAccountProbe(input.root, {}, input.accountId),
});

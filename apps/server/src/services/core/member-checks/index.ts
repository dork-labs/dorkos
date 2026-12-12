/**
 * The member checks (spec `member-checks`): who a caller is as a member of the
 * space a call acts in. Space side (M7). Exempt from the owner-checks ratchet
 * by name: the owner reads that decide membership are made here, over the two
 * reads startup hands in (`startup/member-directory.ts`), and nowhere else.
 *
 * Other domains ask the port, `member-directory.ts`, never this barrel: the
 * port imports no domain, so asking it makes no import-boundary edge. This
 * barrel is for startup, which makes the private-space directory. Filling the
 * port's slot (`setMemberDirectory`) is not re-exported here: only
 * `startup/member-directory.ts` may import it, from the port itself
 * (`MEMBER_DIRECTORY_SLOT_BAN` in the server's ESLint config).
 *
 * @module services/core/member-checks
 */
export { memberDirectoryWired, type MemberDirectory } from './member-directory.js';
/**
 * The port and the shapes it answers with, for the member-checks tests.
 *
 * @internal Exported for testing.
 */
export {
  memberDirectory,
  type MemberCaller,
  type RefusalReason,
  type Resolution,
} from './member-directory.js';
export { createPrivateSpaceDirectory } from './private-space-directory.js';

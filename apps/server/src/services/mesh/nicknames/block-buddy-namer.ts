/**
 * How this server makes an agent's nickname: Block Buddies' own names
 * (DOR-3065). The mesh decides when a name is needed and stores it once
 * (`@dorkos/mesh`, `agent-nicknames`); nothing else on the server reads the
 * package, and a stored name is never worked out again.
 *
 * @module services/mesh/nicknames/block-buddy-namer
 */
// The desktop app and the CLI compile this file too, and only a reference brings the types
// along: a file that declares an untyped package cannot be imported.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./blockbuddies-names.d.ts" />
import { nicknameForId, normalize, withSuffix } from 'blockbuddies/names';
import type { NicknameNamer } from '@dorkos/mesh';

/** Names from the `blockbuddies` package, which stops at the 10th agent with one name. */
export const blockBuddyNamer: NicknameNamer = {
  baseFor: nicknameForId,
  withSuffix,
  normalize,
  maxSuffix: 10,
};

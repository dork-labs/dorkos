/**
 * Types for `blockbuddies/names`, the part of Block Buddies the server calls
 * (DOR-3065). The package ships none of its own; this covers only what is used.
 *
 * @module services/mesh/nicknames/blockbuddies-names
 */
declare module 'blockbuddies/names' {
  /** The name an agent id draws. The same id always draws the same name. */
  export function nicknameForId(agentId: string): string;
  /** `name` as the nth agent to draw it wears it, 1 to 10: the 1st plain, the 2nd " II". */
  export function withSuffix(name: string, n: number): string;
  /** The form two names are compared in. */
  export function normalize(name: string): string;
}

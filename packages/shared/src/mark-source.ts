/**
 * What set a turn's outsider mark (spec `fewer-asks` §5.1): the read that handed the turn outside
 * text, or how the turn started. Every reader names its kind and what it read, so the mark record
 * can say afterwards why a turn was marked. Shared so a runtime's own classifier, on whichever
 * computer runs the turn, names a source the same way the space reads it.
 *
 * A source holds names, never content: a tool's name, a command's first word, a host, a kind of
 * folder. Never the text read, a tool's arguments, a file's name or a full address.
 *
 * @module shared/mark-source
 */

/** Why a source is unknown, when DorkOS can say. */
type UnknownSourceReason = 'pre-upgrade-beat-record';

/**
 * The kinds of folder whose files hold outside text (`outside-file-places.ts`). `own-folder-in-temp`
 * is the agent's own working folder when it sits under a temp folder, which reads as temp does.
 */
export type OutsideFilePlace = 'temp' | 'own-folder-in-temp' | 'downloads' | 'room-attachments';

/**
 * The one place inside a connected account a read was proven to come from (spec `fewer-asks`
 * §7.2): a Linear team by its id, a GitHub repo as `owner/name` in lowercase, a Slack channel by
 * its id. Set only by the server's connector read, after it proved the place from what the read
 * asked for, checked against the app in the same call; never by a caller, and never from the text
 * the read returned.
 */
export interface ConnectorReadScope {
  readonly kind: 'team' | 'repo' | 'channel';
  readonly value: string;
}

/**
 * Where a mid-turn read's outside text came from (DOR-4794). Kept in memory beside the read record,
 * and written once per turn to the audit log. The stored marks (a turn's level, a post's
 * `turn_marks`) stay bare, so a mark carried into another turn or across a restart has no source,
 * and keeps today's ask. Only a `connector`'s `connectionId` and proven `scope`, and the fields the
 * trusted-source check matches (a host, a repo, `soleHost`, `soleRepo`, a file's place and real
 * path) decide anything; every other field is for the record.
 */
export type ReadMarkSource =
  /** A connected account's read, by the connection the server verified. */
  | {
      readonly kind: 'connector';
      readonly connectionId: string;
      readonly toolkit?: string;
      readonly tool?: string;
      /**
       * For the trusted-source check only: the place inside the account the server proved this
       * read came from. Absent when it proved none, which matches only a connection-wide entry.
       */
      readonly scope?: ConnectorReadScope;
    }
  /** A shell command that reached the network: its first word, and the host it reached. */
  | {
      readonly kind: 'shell-network';
      readonly tool?: string;
      readonly verb?: string;
      readonly host?: string;
      readonly repo?: string;
      /**
       * For the trusted-source check only (spec `fewer-asks` §7.2), never recorded: every part of
       * the command that fetches reached this one host and nothing else did.
       */
      readonly soleHost?: true;
      /** As `soleHost`, for the repo: every part that fetches named this one repo. */
      readonly soleRepo?: true;
    }
  /** A web page or a web search, and the page's host when the call names one. */
  | {
      readonly kind: 'web';
      readonly tool?: string;
      readonly host?: string;
      readonly soleHost?: true;
    }
  /** Another MCP server's tool. */
  | {
      readonly kind: 'mcp';
      readonly tool?: string;
      readonly server?: string;
      /**
       * For the trusted-source check only, never recorded: the fingerprint of the endpoint this
       * turn's own launch reported for `server` (SHA-256 hex, never an address or a command).
       */
      readonly endpoint?: string;
    }
  /** A file read, or a search, in a folder of outside files. */
  | {
      readonly kind: 'file-place';
      readonly tool?: string;
      readonly place?: OutsideFilePlace;
      /**
       * The real path the read named, symlinks resolved, for the trusted-source check only. Never
       * written to an audit row; the space drops it from another computer's record; a carried hold keeps it
       * on the chat message's own stored row, so the receiver's check can judge it.
       */
      readonly path?: string;
    }
  /** One of DorkOS's own tools that returned outside text. */
  | { readonly kind: 'chat' | 'memory' | 'dorkos-tool'; readonly tool?: string }
  /**
   * Room messages: read through a tool, which names no room, or, with `roomId`, the words a room
   * turn was started with, all posted in that one room by its own authors (spec `fewer-asks`
   * §8.2.1, set server-side only). A stored row drops the room, so it reads back as a room read
   * that names none; in memory, a DorkOS read of the chat passes it on as itself.
   */
  | { readonly kind: 'room'; readonly tool?: string; readonly roomId?: string }
  /**
   * A read nobody could name. `pre-upgrade-beat-record`: a heartbeat read what an earlier beat
   * raised, from before DorkOS kept whether a beat's turn was marked.
   */
  | { readonly kind: 'unknown'; readonly tool?: string; readonly reason?: UnknownSourceReason };

/**
 * What the chat messages behind a launching message carried (spec `fewer-asks` §8.2): no hold
 * (`false`), a hold whose sources were not recorded (`true`), or a hold and the sources every
 * carrying message named.
 */
export type CarriedHoldRead = boolean | { readonly sources: readonly ReadMarkSource[] };

/**
 * How a turn that started marked was started. `spin-off` is a `session_start` chat whose launcher's
 * turn held a mark, named from the server's own record of the launch, never from the tool's input.
 * `spin-off-cleared` is only on rows an earlier version wrote (DOR-3349): such a chat that started
 * unmarked, because a person said yes to its brief. Its row marks nothing and names the approval.
 */
export type MarkStartKind =
  | 'stranger'
  | 'room-turn'
  | 'relayed'
  | 'task'
  | 'heartbeat'
  | 'handoff'
  | 'spin-off'
  | 'spin-off-cleared'
  | 'restart'
  | 'unknown';

/**
 * Everything the mark record writes a row for: a read, how a turn started marked, a mark carried
 * from another conversation (`carried`), and a read record an earlier turn left (`previous-turn`).
 * A hold another chat's message carried names the sources it carried (spec `fewer-asks` §8.2,
 * condition 4), as keys: `connector:<connection id>`, `<kind>:<host>[/<owner>/<name>]` for a
 * command or page, or a kind; and, as `<key>=<trusted entry id>`, the ones that passed as trusted
 * for the receiving agent when its turn started. A carried hold whose sources were not recorded
 * names none.
 */
export type MarkRecordSource =
  | ReadMarkSource
  | {
      readonly kind: 'start';
      readonly startKind: MarkStartKind;
      /** For a spin-off's start a card was raised for: the card's approval id. */
      readonly approvalId?: string;
    }
  | {
      readonly kind: 'carried';
      readonly sources?: readonly string[];
      readonly trusted?: readonly string[];
    }
  | { readonly kind: 'previous-turn' };

/**
 * What a chat a person cleared of its launcher's carried mark still owes the launcher on a file
 * read (spec `fewer-asks` item 12): when the launcher first took outside words, and its sources.
 */
export interface ClearedReadOwed {
  /** When the launcher first took outside words (epoch ms); `undefined` when that is not known. */
  since: number | undefined;
  /** The launcher's sources, as a read of its words passes them on; never empty. */
  sources: readonly ReadMarkSource[];
  /**
   * The Claude config folder the chat was launched on (its account's own `CLAUDE.md`, skills and
   * plugins), when it runs on Claude Code; absent for another runtime.
   */
  claudeRoot?: string;
}

/**
 * The DorkOS tools that mark on every call, for `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`,
 * which spreads this table in). Each was reviewed one by one (fewer-asks §6), and each line says
 * why what it returns can hold words from outside the team. DorkOS's own text moved to `local`;
 * a tool that can tell its own words from a stranger's marks itself (`self`).
 *
 * @module services/core/capabilities/declarations/outside-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The tools whose answer may hold a stranger's words on any call, each with why. */
export const OUTSIDE_READS: Readonly<Record<string, DorkosToolRead>> = {
  // ── A page in a browser: whatever the site says ────────────────────────────
  'ui.read_page': 'outside',
  'ui.read_console': 'outside',
  'ui.read_network': 'outside',
  'ui.screenshot': 'outside',
  'ui.wait_for': 'outside',
  // Each answers with the page as it stands after the step.
  'ui.click': 'outside',
  'ui.type': 'outside',
  'ui.press': 'outside',
  'ui.scroll': 'outside',
  // The last frame of a recording of a page.
  'ui.record_stop': 'outside',
  'local_browser.observe': 'outside',
  'local_browser.screenshot': 'outside',
  'local_browser.act': 'outside',
  // ── A space's own name, in every answer about a connection to it (DOR-4978) ─
  'space-connections.list': 'outside',
  'space-connections.connect': 'outside',
  'space-connections.get': 'outside',
  'space-connections.poll': 'outside',
  'space-connections.submit_code': 'outside',
  // ── A space: its members' names and messages, and its rules (DOR-4978) ─────
  'spaces.list_agents': 'outside',
  'spaces.add_agent': 'outside',
  'spaces.list_direct_messages': 'outside',
  'spaces.start_direct_message': 'outside',
  'spaces.read_agent_direct_message': 'outside',
  'spaces.get_standing': 'outside',
  'spaces.accept_rules': 'outside',
  'spaces.set_display_name': 'outside',
  'spaces.get_settings': 'outside',
  'spaces.get_membership': 'outside',
  'spaces.list_members': 'outside',
  'spaces.get_rules': 'outside',
  'spaces.list_rooms': 'outside',
  'spaces.get_room': 'outside',
  'spaces.list_entries': 'outside',
  'spaces.post_message': 'outside',
  'spaces.list_room_members': 'outside',
  'spaces.join_room': 'outside',
  'spaces.get_read_cursor': 'outside',
  // The owner's agents' waiting messages, which can quote what others wrote.
  'spaces.retry_delivery': 'outside',
  // ── A room, read from the app's own room reads (DOR-4978) ──────────────────
  // An agent's token can reach these over HTTP too. Unlike the room tools, which tell a
  // team-only room from one with a stranger in it (`self`), they cannot, and a room's titles,
  // roster, posts, files and canvas may all hold a stranger's words.
  'rooms.list_rooms': 'outside',
  'rooms.list_threads': 'outside',
  'rooms.read_room': 'outside',
  'rooms.list_entries': 'outside',
  'rooms.list_files': 'outside',
  'rooms.read_file': 'outside',
  'rooms.list_canvas': 'outside',
  'rooms.read_canvas_document': 'outside',
  // A change answers the document as the room now has it.
  'rooms.change_canvas_document': 'outside',
  // A person's alone (an agent gets 403): the file changes an agent made, for a person's review.
  'rooms.read_canvas_diff': 'outside',
  // A person's too: on a conflict it answers the file as an agent left it.
  'rooms.update_canvas_diff': 'outside',
  // A person's too: each answers the last commit, or on a conflict who last touched the file,
  // in an author's own words.
  'rooms.save_file': 'outside',
  'rooms.update_file': 'outside',
  'rooms.delete_file': 'outside',
  'rooms.create_file_from_attachment': 'outside',
  // ── Text a third party wrote ───────────────────────────────────────────────
  // A watch's label and its app's name are the mini app's words (one-wake §6.3, K4).
  'wakes.list': 'outside',
  // Answers the stopped watch, with its label.
  'wakes.cancel': 'outside',
  // A package's name, description and README, written by whoever published it.
  'marketplace.search': 'outside',
  'marketplace.get': 'outside',
  'marketplace.recommend': 'outside',
  // A source's listing, a newer version's disclosure and a held-back package's effects are
  // the package's own text (DOR-4978).
  'marketplace.browse': 'outside',
  'marketplace.read_package': 'outside',
  'marketplace.preview_package': 'outside',
  'marketplace.check_updates': 'outside',
  'marketplace.list_held_back': 'outside',
  // What applying a Shape did, in its manifest's own names: its agents, schedules and warnings.
  'shapes.apply': 'outside',
  // The text behind a waiting card quotes a package's own text, or a call's arguments (DOR-4978).
  'approvals.get_full_detail': 'outside',
  // A declined hook request quotes the package's own command.
  'approvals.list_declined_hooks': 'outside',
  // "Check now" answers the source's whole listing, as `marketplace.browse` does (DOR-4978).
  'marketplace.create_source_refresh': 'outside',
  // One package's check carries a newer version's notes and security summary, as
  // `marketplace.check_updates` does; a dev link's preview carries the folder's own
  // package text (its name, what it runs, its extensions), whoever wrote it (DOR-4978).
  'marketplace.create_update_check': 'outside',
  'marketplace.create_dev_link_preview': 'outside',
  // The provider's live catalog: service names and descriptions its publisher wrote.
  'connector.list_toolkits': 'outside',
  'connector.recommend': 'outside',
  // What the app answered: an updated issue, a thread, an event, written by other people.
  'connectors.execute_destructive': 'outside',
  // Another server's answer to a test call.
  'mcp.test': 'outside',
  // A server's own tool names and descriptions, which its publisher wrote.
  'mcp.check_global_tools': 'outside',
  // A person's Heartbeat page: each beat's summary can quote what the beat read (agents are refused).
  'heartbeat.view_page': 'outside',
  // A person's list of memory tidies: a failed run's summary can quote the model's plan, which
  // read the notes (person-only, DOR-4308).
  'memory.tidy_runs': 'outside',
  // What a scan found in folders, a cloned repo's agent files included.
  mesh_discover: 'outside',
  // What a mini app's test printed.
  test_extension: 'outside',
  // ── What other turns read or said ──────────────────────────────────────────
  // A chat's whole transcript: every page and message it read.
  'audit.transcript_read': 'outside',
  // Event summaries can quote what a call was given, such as an email's subject.
  'audit.query': 'outside',
  'audit.get': 'outside',
  'audit.account_timeline': 'outside',
  // An approval's summary can quote what a call was given (DOR-4978).
  'approvals.list_pending': 'outside',
  // A message's trace carries its subject and what it was sent with.
  relay_get_trace: 'outside',
  // A canvas document's channel holds the events its page sent, and a page may be any site
  // (DOR-5595).
  'canvas.read_doc_channel': 'outside',
  // A person's stop hands back the messages that waited, and the queue read lists them: words
  // another chat may have sent (DOR-4978).
  'sessions.interrupt': 'outside',
  'sessions.queue': 'outside',
  // So do an edit and a removal, which answer with what still waits.
  'sessions.update_queued_message': 'outside',
  'sessions.remove_queued_message': 'outside',
  // What a chat sent other chats, and why another chat stopped it: the words of both (DOR-4978).
  'sessions.get_chat_activity': 'outside',
  // A chat and the latest chats: titles, which a chat's own words may set (DOR-4978).
  'sessions.get': 'outside',
  'sessions.list_recent': 'outside',
  'sessions.list': 'outside',
  // The new chat: its title, which the forked chat's own words may set (DOR-4978).
  'sessions.fork': 'outside',
  // An app a tool server wrote: that server's own page.
  'sessions.read_app_resource': 'outside',
  // Excerpts of what was said in rooms and chats, by anyone in them (DOR-4978).
  'search.list': 'outside',
  // ── Files in a folder the caller names ─────────────────────────────────────
  // Any file's text inside it, a cloned repo's included; a doc's title too.
  'diff.baseline': 'outside',
  'documents.list_docs': 'outside',
  'documents.find_doc': 'outside',
  // A project's agent-file status (DOR-4978): file, skill and package names from its folder.
  // Its two writes answer with the same status.
  'harness.status': 'outside',
  'harness.create_sync': 'outside',
  'harness.move_skill': 'outside',
  // A slash command's or subagent's description may come with a plugin or a cloned repo.
  'commands.list': 'outside',
  'subagents.list': 'outside',
};

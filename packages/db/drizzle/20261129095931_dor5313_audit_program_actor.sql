-- Hand-written: the INSERT copies every old row as it was and leaves `actor_program_id` NULL (the
-- generator also selected that column from the old table, which has none); and the three triggers at
-- the end. The rebuild drops them with the old table; they are AUDIT_EVENTS_TRIGGERS, copied exactly.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_audit_events` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`at` text NOT NULL,
	`space_id` text,
	`actor_id` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_name` text NOT NULL,
	`actor_program_id` text,
	`on_behalf_of` text,
	`credential` text,
	`source` text NOT NULL,
	`session_id` text,
	`action` text NOT NULL,
	`operation` text NOT NULL,
	`target_type` text,
	`target_id` text,
	`target_name` text,
	`container_id` text,
	`outcome` text NOT NULL,
	`error` text,
	`change` text,
	`reason` text,
	`links` text,
	`summary` text NOT NULL,
	`visibility` text NOT NULL,
	`participants` text,
	`prev_hash` text NOT NULL,
	`hash` text NOT NULL,
	CONSTRAINT "audit_events_actor_kind" CHECK("__new_audit_events"."actor_kind" IN ('person', 'agent', 'system', 'external', 'program')),
	CONSTRAINT "audit_events_actor_program" CHECK(("__new_audit_events"."actor_kind" = 'program') = ("__new_audit_events"."actor_program_id" IS NOT NULL)),
	CONSTRAINT "audit_events_operation" CHECK("__new_audit_events"."operation" IN ('create', 'modify', 'remove', 'access', 'execute', 'auth')),
	CONSTRAINT "audit_events_outcome" CHECK("__new_audit_events"."outcome" IN ('ok', 'failed', 'refused')),
	CONSTRAINT "audit_events_visibility" CHECK("__new_audit_events"."visibility" IN ('space', 'participants', 'admins')),
	CONSTRAINT "audit_events_participants_required" CHECK("__new_audit_events"."visibility" <> 'participants' OR "__new_audit_events"."participants" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_audit_events`("seq", "id", "at", "space_id", "actor_id", "actor_kind", "actor_name", "on_behalf_of", "credential", "source", "session_id", "action", "operation", "target_type", "target_id", "target_name", "container_id", "outcome", "error", "change", "reason", "links", "summary", "visibility", "participants", "prev_hash", "hash") SELECT "seq", "id", "at", "space_id", "actor_id", "actor_kind", "actor_name", "on_behalf_of", "credential", "source", "session_id", "action", "operation", "target_type", "target_id", "target_name", "container_id", "outcome", "error", "change", "reason", "links", "summary", "visibility", "participants", "prev_hash", "hash" FROM `audit_events`;--> statement-breakpoint
DROP TABLE `audit_events`;--> statement-breakpoint
ALTER TABLE `__new_audit_events` RENAME TO `audit_events`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `audit_events_id_unique` ON `audit_events` (`id`);--> statement-breakpoint
CREATE INDEX `audit_events_actor_seq_idx` ON `audit_events` (`actor_id`,`seq`);--> statement-breakpoint
CREATE INDEX `audit_events_target_seq_idx` ON `audit_events` (`target_id`,`seq`);--> statement-breakpoint
CREATE INDEX `audit_events_action_seq_idx` ON `audit_events` (`action`,`seq`);--> statement-breakpoint
CREATE INDEX `audit_events_session_seq_idx` ON `audit_events` (`session_id`,`seq`);--> statement-breakpoint
CREATE INDEX `audit_events_at_idx` ON `audit_events` (`at`);--> statement-breakpoint
CREATE TRIGGER `audit_events_append_only_update`
BEFORE UPDATE ON `audit_events`
BEGIN
	SELECT RAISE(ABORT, 'audit events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `audit_events_append_only_delete`
BEFORE DELETE ON `audit_events`
BEGIN
	SELECT RAISE(ABORT, 'audit events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `audit_events_chain_link`
BEFORE INSERT ON `audit_events`
WHEN NEW.`seq` IS NOT COALESCE((SELECT MAX(`seq`) FROM `audit_events`), 0) + 1
	OR NEW.`prev_hash` IS NOT COALESCE(
		(SELECT `hash` FROM `audit_events` WHERE `seq` = (SELECT MAX(`seq`) FROM `audit_events`)),
		'0000000000000000000000000000000000000000000000000000000000000000'
	)
BEGIN
	SELECT RAISE(ABORT, 'audit events must extend the chain');
END;

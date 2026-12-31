CREATE TABLE `session_chain_origins` (
	`session_id` text PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`stranger_ran` integer DEFAULT false NOT NULL,
	`history` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "session_chain_origins_origin" CHECK("session_chain_origins"."origin" IN ('team', 'stranger', 'unknown')),
	CONSTRAINT "session_chain_origins_history" CHECK("session_chain_origins"."history" IN ('born', 'carried', 'inferred', 'older', 'unproven'))
);
--> statement-breakpoint
CREATE TABLE `connector_unasked_writes` (
	`id` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`connection_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`agent_path` text,
	`session_id` text NOT NULL,
	`operation` text NOT NULL,
	`target_kind` text NOT NULL,
	`target` text,
	`argument_names_json` text NOT NULL,
	`chain_origin` text NOT NULL,
	`origin_inferred` integer NOT NULL,
	`sources_json` text NOT NULL,
	`created_at` text NOT NULL,
	`outcome` text,
	`completed_at` text
);
--> statement-breakpoint
CREATE INDEX `connector_unasked_writes_app_idx` ON `connector_unasked_writes` (`app`);--> statement-breakpoint
CREATE INDEX `connector_unasked_writes_session_idx` ON `connector_unasked_writes` (`session_id`);--> statement-breakpoint
CREATE TABLE `connector_sync_results` (
	`connection_id` text NOT NULL,
	`kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`state` text NOT NULL,
	`detail` text NOT NULL,
	`pull_request_linked` integer NOT NULL,
	`team_id` text,
	`attempts` integer NOT NULL,
	`checked_at` text,
	PRIMARY KEY(`connection_id`, `kind`, `subject_id`),
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `chat_messages` ADD `chain_origin` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `team_writes_confirmed_at` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `team_writes_ready_at` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `team_writes_dismissed_at` text;--> statement-breakpoint
ALTER TABLE `room_entries` ADD `chain_origin` text;--> statement-breakpoint
-- HAND-WRITTEN: what was here before these columns says so, so a reader can tell a post or a room
-- seat nobody recorded then from one nobody recorded since.
UPDATE `room_entries` SET `chain_origin` = 'older';--> statement-breakpoint
INSERT OR IGNORE INTO `session_chain_origins` (`session_id`, `origin`, `stranger_ran`, `history`, `updated_at`)
SELECT `session_id`, 'unknown', 0, 'older', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM `room_sessions`;

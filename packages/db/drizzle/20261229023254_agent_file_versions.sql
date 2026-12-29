CREATE TABLE `agent_file_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`home` text,
	`file` text NOT NULL,
	`content_hash` text NOT NULL,
	`marks_json` text NOT NULL,
	`changed_by` text NOT NULL,
	`session_id` text,
	`audit_id` text,
	`current` integer NOT NULL,
	`first_seen_at` text NOT NULL,
	`cleared_at` text,
	CONSTRAINT "agent_file_versions_marks_json" CHECK(json_valid("agent_file_versions"."marks_json"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_file_versions_version` ON `agent_file_versions` (`agent_id`,`file`,`content_hash`);
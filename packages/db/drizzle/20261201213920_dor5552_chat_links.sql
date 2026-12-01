CREATE TABLE `chat_links` (
	`to_session_id` text PRIMARY KEY NOT NULL,
	`from_session_id` text NOT NULL,
	`why` text NOT NULL,
	`from_runtime` text NOT NULL,
	`to_runtime` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text,
	`seed` text,
	`seed_taken_by` text
);
--> statement-breakpoint
CREATE INDEX `chat_links_from_idx` ON `chat_links` (`from_session_id`,`created_at`);
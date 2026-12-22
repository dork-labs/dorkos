CREATE TABLE `session_switch_reads` (
	`session_id` text PRIMARY KEY NOT NULL,
	`agent_path` text,
	`stop` text NOT NULL,
	`noted_at` text NOT NULL
);

CREATE TABLE `turn_usage` (
	`run_id` text PRIMARY KEY NOT NULL,
	`runtime` text NOT NULL,
	`model` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_read_tokens` integer,
	`cache_creation_tokens` integer,
	`cost_usd` real,
	`duration_ms` integer NOT NULL,
	`tool_calls` integer NOT NULL,
	`tool_calls_by_kind` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `turn_usage_created_idx` ON `turn_usage` (`created_at`);
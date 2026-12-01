CREATE TABLE `turn_run_bindings` (
	`binding_id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`linked_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `turn_run_bindings_run_idx` ON `turn_run_bindings` (`run_id`);--> statement-breakpoint
ALTER TABLE `turn_runs` DROP COLUMN `turn_binding_id`;
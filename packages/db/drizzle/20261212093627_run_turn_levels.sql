CREATE TABLE `run_turn_levels` (
	`run_id` text PRIMARY KEY NOT NULL,
	`level_json` text NOT NULL,
	`marks_json` text NOT NULL,
	`frozen_at` text NOT NULL,
	`background_calls` integer DEFAULT 0 NOT NULL,
	`background_elapsed_ms` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `turn_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `seat_room_id` text;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `seat_author_id` text;
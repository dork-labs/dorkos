ALTER TABLE `turn_runs` ADD `seat_room_id` text;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `seat_author_id` text;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `frozen_level` text;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `frozen_marks` text;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `frozen_at` text;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `background_calls` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `background_elapsed_ms` integer DEFAULT 0 NOT NULL;
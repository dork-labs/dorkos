CREATE TABLE `room_turn_answers` (
	`chain_id` text NOT NULL,
	`room_id` text NOT NULL,
	`author_id` text NOT NULL,
	`how` text NOT NULL,
	`ref_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`chain_id`, `how`, `ref_id`)
);
--> statement-breakpoint
ALTER TABLE `room_entries` ADD `source_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `room_entries_room_source_key_unique` ON `room_entries` (`room_id`,`source_key`) WHERE "source_key" IS NOT NULL;
CREATE TABLE `session_ever_outside` (
	`session_id` text PRIMARY KEY NOT NULL,
	`sources` text NOT NULL,
	`noted_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `room_entries` ADD `writer_ever_outside` text;
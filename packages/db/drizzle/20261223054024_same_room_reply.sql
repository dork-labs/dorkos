CREATE TABLE `room_own_reply` (
	`entry_id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`session_id` text NOT NULL,
	`noted_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `session_own_room` (
	`session_id` text PRIMARY KEY NOT NULL,
	`room_id` text,
	`noted_at` text NOT NULL
);

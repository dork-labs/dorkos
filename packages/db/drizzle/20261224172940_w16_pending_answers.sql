CREATE TABLE `wire_pending_answers` (
	`host_id` text NOT NULL,
	`boot_id` text NOT NULL,
	`run_id` text NOT NULL,
	`ask_id` text NOT NULL,
	`input_digest` text NOT NULL,
	`response` text NOT NULL,
	`given_at` integer NOT NULL,
	PRIMARY KEY(`host_id`, `boot_id`, `run_id`, `ask_id`)
);

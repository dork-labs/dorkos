CREATE TABLE `space_computer_agent_moves` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`from_host_id` text NOT NULL,
	`to_host_id` text NOT NULL,
	`phase` text NOT NULL,
	`asked_by` text NOT NULL,
	`asked_at` text NOT NULL,
	`placed_at` text,
	`done_at` text,
	FOREIGN KEY (`from_host_id`) REFERENCES `space_computers`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`to_host_id`) REFERENCES `space_computers`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "space_computer_agent_moves_id" CHECK("space_computer_agent_moves"."id" GLOB '[0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
	CONSTRAINT "space_computer_agent_moves_phase" CHECK("space_computer_agent_moves"."phase" IN ('draining', 'placed', 'done')),
	CONSTRAINT "space_computer_agent_moves_hosts" CHECK("space_computer_agent_moves"."from_host_id" <> "space_computer_agent_moves"."to_host_id"),
	CONSTRAINT "space_computer_agent_moves_placed" CHECK(("space_computer_agent_moves"."phase" = 'draining') = ("space_computer_agent_moves"."placed_at" IS NULL)),
	CONSTRAINT "space_computer_agent_moves_done" CHECK(("space_computer_agent_moves"."phase" = 'done') = ("space_computer_agent_moves"."done_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_computer_agent_moves_one_open` ON `space_computer_agent_moves` (`agent_id`) WHERE "phase" <> 'done';--> statement-breakpoint
CREATE INDEX `space_computer_agent_moves_agent` ON `space_computer_agent_moves` (`agent_id`,`id`);--> statement-breakpoint
ALTER TABLE `run_background_work` ADD `stopped_at` text;--> statement-breakpoint
ALTER TABLE `space_computer_agents` ADD `lease_boot_id` text;
CREATE TABLE `space_computer_agents` (
	`agent_id` text PRIMARY KEY NOT NULL,
	`host_id` text NOT NULL,
	`home_path` text,
	`desk_path` text,
	`facts_version` integer DEFAULT 0 NOT NULL,
	`placed_at` text NOT NULL,
	`lease_until` text,
	FOREIGN KEY (`host_id`) REFERENCES `space_computers`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "space_computer_agents_facts_version" CHECK("space_computer_agents"."facts_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE `space_computers` (
	`id` text PRIMARY KEY NOT NULL,
	`channel_computer_id` text,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`cloud_computer_id` text,
	`install_host_hash` text,
	`linked_by` text,
	`linked_at` text NOT NULL,
	`unlinked_at` text,
	`last_seen_at` text,
	`features_json` text,
	`app_version` text,
	`events_json` text DEFAULT '[]' NOT NULL,
	CONSTRAINT "space_computers_id" CHECK("space_computers"."id" GLOB '[0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
	CONSTRAINT "space_computers_kind" CHECK("space_computers"."kind" IN ('own', 'added', 'local-sealed', 'cloud')),
	CONSTRAINT "space_computers_channel" CHECK(("space_computers"."kind" = 'own') = ("space_computers"."channel_computer_id" IS NULL)),
	CONSTRAINT "space_computers_cloud" CHECK(("space_computers"."kind" = 'cloud') = ("space_computers"."cloud_computer_id" IS NOT NULL)),
	CONSTRAINT "space_computers_install_hash" CHECK("space_computers"."install_host_hash" IS NULL OR ("space_computers"."kind" = 'own' AND "space_computers"."install_host_hash" GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')),
	CONSTRAINT "space_computers_own_linked" CHECK("space_computers"."kind" <> 'own' OR "space_computers"."unlinked_at" IS NULL),
	CONSTRAINT "space_computers_features_json" CHECK("space_computers"."features_json" IS NULL OR json_valid("space_computers"."features_json")),
	CONSTRAINT "space_computers_events_json" CHECK(json_valid("space_computers"."events_json"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_computers_channel_unique` ON `space_computers` (`channel_computer_id`) WHERE "channel_computer_id" IS NOT NULL AND "unlinked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `space_computers_one_own` ON `space_computers` (`kind`) WHERE "kind" = 'own';
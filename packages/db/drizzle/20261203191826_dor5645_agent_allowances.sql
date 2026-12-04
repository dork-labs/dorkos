CREATE TABLE `connection_agent_allowances` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`scope` text NOT NULL,
	`teams_json` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`revoked_by` text,
	`revoked_at` text,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "connection_agent_allowances_revoked_pair" CHECK(("connection_agent_allowances"."revoked_at" IS NULL) = ("connection_agent_allowances"."revoked_by" IS NULL)),
	CONSTRAINT "connection_agent_allowances_agent_id" CHECK("connection_agent_allowances"."agent_id" <> '')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connection_agent_allowances_live_unique` ON `connection_agent_allowances` (`agent_id`,`connection_id`,`scope`) WHERE "revoked_at" is null;--> statement-breakpoint
CREATE INDEX `connection_agent_allowances_connection_idx` ON `connection_agent_allowances` (`connection_id`);
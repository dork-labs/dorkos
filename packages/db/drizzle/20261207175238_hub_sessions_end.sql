CREATE TABLE `hub_sessions_end` (
	`id` text PRIMARY KEY NOT NULL,
	`applied_epoch` integer NOT NULL,
	`applied_at` text NOT NULL,
	`exposure_since` text,
	`secrets_listed` text DEFAULT '[]' NOT NULL,
	CONSTRAINT "hub_sessions_end_one_row" CHECK("hub_sessions_end"."id" = 'hub'),
	CONSTRAINT "hub_sessions_end_epoch_nonnegative" CHECK("hub_sessions_end"."applied_epoch" >= 0)
);

PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_wake_fires` (
	`id` text PRIMARY KEY NOT NULL,
	`registration_id` text NOT NULL,
	`event_id` text NOT NULL,
	`content` text NOT NULL,
	`fence_nonce` text NOT NULL,
	`run_id` text,
	`outcome` text,
	`fired_at` text NOT NULL,
	CONSTRAINT "wake_fires_outcome" CHECK("__new_wake_fires"."outcome" IS NULL OR "__new_wake_fires"."outcome" IN ('dropped', 'expired', 'kept')),
	CONSTRAINT "wake_fires_run_or_outcome" CHECK("__new_wake_fires"."run_id" IS NULL OR "__new_wake_fires"."outcome" IS NULL)
);
--> statement-breakpoint
INSERT INTO `__new_wake_fires`("id", "registration_id", "event_id", "content", "fence_nonce", "run_id", "outcome", "fired_at") SELECT "id", "registration_id", "event_id", "content", "fence_nonce", "run_id", "outcome", "fired_at" FROM `wake_fires`;--> statement-breakpoint
DROP TABLE `wake_fires`;--> statement-breakpoint
ALTER TABLE `__new_wake_fires` RENAME TO `wake_fires`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `wake_fires_event_unique` ON `wake_fires` (`registration_id`,`event_id`);
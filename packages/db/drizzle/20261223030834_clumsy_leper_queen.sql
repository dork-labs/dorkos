CREATE TABLE `connector_event_app_routes` (
	`subscription_id` text PRIMARY KEY NOT NULL,
	`extension_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `connector_event_subscriptions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `connector_event_app_routes_extension_idx` ON `connector_event_app_routes` (`extension_id`);
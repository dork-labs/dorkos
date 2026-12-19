-- DOR-5655: exact counts and install durations become ranges, and existing rows
-- are converted in place so no exact value remains. The CASE edges match
-- bucketCount and bucketDuration in @dorkos/shared/telemetry-buckets; a test
-- runs this file over sample values and compares the two. Forward-only: the
-- exact values are gone once this runs.
ALTER TABLE "marketplace_install_events" RENAME COLUMN "duration_ms" TO "duration";--> statement-breakpoint
ALTER TABLE "marketplace_install_events" ALTER COLUMN "duration" SET DATA TYPE text USING (CASE WHEN "duration" < 1000 THEN '<1s' WHEN "duration" < 5000 THEN '1-5s' WHEN "duration" < 30000 THEN '5-30s' WHEN "duration" < 120000 THEN '30s-2m' WHEN "duration" < 600000 THEN '2-10m' ELSE '10m+' END);--> statement-breakpoint
ALTER TABLE "instance_heartbeats" ALTER COLUMN "count_agents" SET DATA TYPE text USING (CASE WHEN "count_agents" <= 0 THEN '0' WHEN "count_agents" = 1 THEN '1' WHEN "count_agents" <= 5 THEN '2-5' WHEN "count_agents" <= 20 THEN '6-20' WHEN "count_agents" <= 50 THEN '21-50' ELSE '51+' END);--> statement-breakpoint
ALTER TABLE "instance_heartbeats" ALTER COLUMN "count_tasks" SET DATA TYPE text USING (CASE WHEN "count_tasks" <= 0 THEN '0' WHEN "count_tasks" = 1 THEN '1' WHEN "count_tasks" <= 5 THEN '2-5' WHEN "count_tasks" <= 20 THEN '6-20' WHEN "count_tasks" <= 50 THEN '21-50' ELSE '51+' END);--> statement-breakpoint
ALTER TABLE "instance_heartbeats" ALTER COLUMN "count_relay_adapters" SET DATA TYPE text USING (CASE WHEN "count_relay_adapters" <= 0 THEN '0' WHEN "count_relay_adapters" = 1 THEN '1' WHEN "count_relay_adapters" <= 5 THEN '2-5' WHEN "count_relay_adapters" <= 20 THEN '6-20' WHEN "count_relay_adapters" <= 50 THEN '21-50' ELSE '51+' END);--> statement-breakpoint
ALTER TABLE "instance_heartbeats" ADD CONSTRAINT "heartbeats_count_agents_bucket" CHECK ("instance_heartbeats"."count_agents" IN ('0', '1', '2-5', '6-20', '21-50', '51+'));--> statement-breakpoint
ALTER TABLE "instance_heartbeats" ADD CONSTRAINT "heartbeats_count_tasks_bucket" CHECK ("instance_heartbeats"."count_tasks" IN ('0', '1', '2-5', '6-20', '21-50', '51+'));--> statement-breakpoint
ALTER TABLE "instance_heartbeats" ADD CONSTRAINT "heartbeats_count_relay_adapters_bucket" CHECK ("instance_heartbeats"."count_relay_adapters" IN ('0', '1', '2-5', '6-20', '21-50', '51+'));--> statement-breakpoint
ALTER TABLE "marketplace_install_events" ADD CONSTRAINT "install_events_duration_bucket" CHECK ("marketplace_install_events"."duration" IN ('<1s', '1-5s', '5-30s', '30s-2m', '2-10m', '10m+'));

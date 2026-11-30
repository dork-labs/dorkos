-- Hand-written: the two INSERTs at the end (DOR-5313, spec `send-to-an-agent` §8.5 and §6.2).
-- The key the old `config.mcp.apiKey` was seeded as (`seedLegacyMcpApiKey`: its fixed name and
-- no start or prefix) is marked a peer, and every other key that exists gets a program row:
-- the lowest level, words not trusted, and `all` reach only because it is carried over.
CREATE TABLE `credential_marks` (
	`key_id` text PRIMARY KEY NOT NULL,
	`mark` text NOT NULL,
	FOREIGN KEY (`key_id`) REFERENCES `apikey`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "credential_marks_mark" CHECK("credential_marks"."mark" IN ('legacy-mcp'))
);
--> statement-breakpoint
CREATE TABLE `program_callers` (
	`key_id` text PRIMARY KEY NOT NULL,
	`level_json` text,
	`words_trusted` integer DEFAULT false NOT NULL,
	`reach` text DEFAULT 'own' NOT NULL,
	`carried_over` integer DEFAULT false NOT NULL,
	`set_by` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`key_id`) REFERENCES `apikey`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "program_callers_reach" CHECK("program_callers"."reach" IN ('own', 'all')),
	CONSTRAINT "program_callers_words_trusted" CHECK("program_callers"."words_trusted" IN (0, 1)),
	CONSTRAINT "program_callers_carried_over" CHECK("program_callers"."carried_over" IN (0, 1)),
	CONSTRAINT "program_callers_level_json" CHECK("program_callers"."level_json" IS NULL OR json_valid("program_callers"."level_json")),
	CONSTRAINT "program_callers_carried_over_all" CHECK("program_callers"."carried_over" = 0 OR "program_callers"."reach" = 'all')
);
--> statement-breakpoint
INSERT INTO `credential_marks` (`key_id`, `mark`)
SELECT `id`, 'legacy-mcp' FROM `apikey`
WHERE `name` = 'Legacy MCP key' AND `start` IS NULL AND `prefix` IS NULL;
--> statement-breakpoint
INSERT INTO `program_callers` (`key_id`, `level_json`, `words_trusted`, `reach`, `carried_over`, `set_by`, `updated_at`)
SELECT `id`, NULL, 0, 'all', 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM `apikey`
WHERE `id` NOT IN (SELECT `key_id` FROM `credential_marks`);

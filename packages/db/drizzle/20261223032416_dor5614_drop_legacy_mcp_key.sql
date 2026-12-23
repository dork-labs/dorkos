-- Hand-written: the two DELETEs before the DROP (DOR-5614). The shared MCP key from before
-- sign-in is gone: the key it was seeded as (marked `legacy-mcp`) stops working, with any
-- program row it may have, and then its mark table goes.
DELETE FROM `program_callers` WHERE `key_id` IN (SELECT `key_id` FROM `credential_marks` WHERE `mark` = 'legacy-mcp');
--> statement-breakpoint
DELETE FROM `apikey` WHERE `id` IN (SELECT `key_id` FROM `credential_marks` WHERE `mark` = 'legacy-mcp');
--> statement-breakpoint
DROP TABLE `credential_marks`;

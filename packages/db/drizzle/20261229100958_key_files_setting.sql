-- Files on this computer, one switch per program. Null means its owner was never
-- asked, and reads as off. Added in place: no row changes, so the table is not rebuilt.
ALTER TABLE `program_callers` ADD `files` integer CONSTRAINT "program_callers_files" CHECK("files" IS NULL OR "files" = 0 OR ("files" = 1 AND "reach" = 'all'));
--> statement-breakpoint
-- The notice keeps its words as saved text: match them to what it says now.
UPDATE `notifications` SET `body` = 'They can read every chat, until you change that.'
WHERE `kind` = 'program.carried_over' AND `body` = 'They can read every chat and the files DorkOS can open, until you change that.';

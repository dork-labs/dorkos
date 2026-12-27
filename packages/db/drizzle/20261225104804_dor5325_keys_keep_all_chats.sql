-- DOR-5325 (D13a): every key with no program row keeps all chats, as before the
-- update. A row at `own` (every `program.create` key) is never touched.
INSERT INTO `program_callers` (`key_id`,`level_json`,`words_trusted`,`reach`,`carried_over`,`set_by`,`updated_at`)
SELECT `id`, NULL, 0, 'all', 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM `apikey`
WHERE `id` NOT IN (SELECT `key_id` FROM `program_callers`);

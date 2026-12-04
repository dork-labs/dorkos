-- HAND-WRITTEN data migration (DOR-5598). A network sign-in's stored route is
-- `lan`, after the listener it came in on. Every session row that names the
-- route before it moves in this one statement, inside the migrator's single
-- transaction, so the device stays signed in. The signed-in devices list reads
-- these same rows. After this, no reader accepts the old value: a row that
-- still held it would work nowhere.
UPDATE `session` SET `route` = 'lan' WHERE `route` = 'wifi';

-- Seed migration (issue #23, docs/data-model.md): fills the media_types
-- reference list with the four agreed media types. The first administrator
-- is seeded separately from the environment (src/db/seed.ts), because the
-- Telegram user id is deployment-specific and cannot live in static SQL.
INSERT INTO `media_types` (`name`) VALUES
	('диск'),
	('LTO-кассета'),
	('HDCAM-кассета'),
	('DVD');
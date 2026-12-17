CREATE TABLE `users` (
	`telegram_user_id` integer PRIMARY KEY NOT NULL,
	`first_name` text NOT NULL,
	`username` text,
	`is_admin` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL
);

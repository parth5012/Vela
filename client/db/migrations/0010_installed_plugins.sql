CREATE TABLE IF NOT EXISTS `installed_plugins` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	`manifest_json` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`installed_at` text NOT NULL,
	`updated_at` text NOT NULL
);

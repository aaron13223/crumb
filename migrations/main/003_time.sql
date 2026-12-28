-- Meal times and the start of the food day, plus the source of each log row.
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  meal_times_json TEXT NOT NULL,
  day_start TEXT NOT NULL CHECK (day_start GLOB '[0-9][0-9]:[0-9][0-9]'),
  updated_at TEXT NOT NULL
) STRICT;

ALTER TABLE log_entries ADD COLUMN logged_from TEXT CHECK (logged_from GLOB 'meal:*');
ALTER TABLE log_entries ADD COLUMN log_group TEXT;
CREATE INDEX log_entries_logged_from ON log_entries(logged_from);
CREATE INDEX log_entries_log_group ON log_entries(log_group);

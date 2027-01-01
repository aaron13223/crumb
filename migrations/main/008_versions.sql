-- Versions, old versions, calculated times and repeat keys that do not expire.

ALTER TABLE log_entries ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE water_entries ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE own_foods ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- 1 = the time is the usual time of the meal, not a time that is known.
ALTER TABLE log_entries ADD COLUMN time_assumed INTEGER NOT NULL DEFAULT 0
  CHECK (time_assumed IN (0,1));
ALTER TABLE water_entries ADD COLUMN time_assumed INTEGER NOT NULL DEFAULT 0
  CHECK (time_assumed IN (0,1));

-- Each row is the state of an entry before a change. row_json has the columns.
CREATE TABLE entry_versions (
  entry_id TEXT NOT NULL CHECK (entry_id GLOB 'entry:*' OR entry_id GLOB 'water:*'),
  version INTEGER NOT NULL,
  row_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (entry_id, version)
) STRICT;

-- There is no reference to images, because the cleanup can remove an image.
CREATE TABLE entry_version_images (
  entry_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  image_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (entry_id, version, position),
  FOREIGN KEY (entry_id, version) REFERENCES entry_versions(entry_id, version)
) STRICT;
CREATE INDEX entry_version_images_image ON entry_version_images(image_id);

-- SQLite cannot remove NOT NULL, so the table is built again. A cleared status
-- is a row with the status NULL. Thus the day keeps its version.
CREATE TABLE day_status_new (
  food_day TEXT PRIMARY KEY CHECK (food_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT CHECK (status IN ('complete','incomplete','fast')),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;
INSERT INTO day_status_new (food_day, status, updated_at)
  SELECT food_day, status, updated_at FROM day_status;
DROP TABLE day_status;
ALTER TABLE day_status_new RENAME TO day_status;

-- The call of an old key comes from its answer. Each of the four calls that
-- had keys gives an answer with different fields.
CREATE TABLE repeat_keys_new (
  key TEXT PRIMARY KEY,
  call TEXT NOT NULL CHECK (call <> ''),
  request_hash TEXT NOT NULL,
  answer_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
INSERT INTO repeat_keys_new (key, call, request_hash, answer_json, created_at)
  SELECT key,
    CASE
      WHEN json_type(answer_json, '$.logged') IS NOT NULL THEN 'log_food'
      WHEN json_type(answer_json, '$.assumed') IS NOT NULL THEN 'log_water'
      WHEN json_type(answer_json, '$.entries') IS NOT NULL THEN 'copy_entries'
      ELSE 'update_entry'
    END,
    request_hash, answer_json, created_at
  FROM repeat_keys;
DROP TABLE repeat_keys;
ALTER TABLE repeat_keys_new RENAME TO repeat_keys;

-- The stored answers get each field that the output schemas now have. Answers
-- of versions before 0.7.0 also get the fields that those versions did not have.
UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.days',
  CASE json_type(answer_json, '$.day')
    WHEN 'object' THEN json_array(json_extract(answer_json, '$.day'))
    ELSE json('[]')
  END)
WHERE call = 'log_food' AND json_type(answer_json, '$.days') IS NULL;
UPDATE repeat_keys SET answer_json = json_insert(answer_json, '$.item_assumed', json('[]'))
WHERE call = 'log_food';

UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.entries', json((
  SELECT json_group_array(json(entry)) FROM (
    SELECT json_insert(item.value,
      '$.images', json('[]'),
      '$.version', 1,
      '$.time_assumed', json('false'),
      '$.logged_from', (SELECT logged_from FROM log_entries WHERE id = json_extract(item.value, '$.id')),
      '$.log_group', (SELECT log_group FROM log_entries WHERE id = json_extract(item.value, '$.id'))
    ) AS entry
    FROM json_each(repeat_keys.answer_json, '$.entries') AS item
    ORDER BY item.key
  )
)))
WHERE json_type(answer_json, '$.entries') = 'array';

UPDATE repeat_keys SET answer_json = json_insert(answer_json,
  '$.entry.images', json('[]'),
  '$.entry.version', 1,
  '$.entry.time_assumed', json('false'),
  '$.entry.logged_from', (SELECT logged_from FROM log_entries WHERE id = json_extract(answer_json, '$.entry.id')),
  '$.entry.log_group', (SELECT log_group FROM log_entries WHERE id = json_extract(answer_json, '$.entry.id'))
)
WHERE call = 'update_entry' AND json_type(answer_json, '$.entry') = 'object';

-- log_water has one water entry in entry. update_entry has it in water.
UPDATE repeat_keys SET answer_json = json_insert(answer_json,
  '$.entry.version', 1, '$.entry.time_assumed', json('false'))
WHERE call = 'log_water';
UPDATE repeat_keys SET answer_json = json_insert(answer_json,
  '$.water.version', 1, '$.water.time_assumed', json('false'))
WHERE json_type(answer_json, '$.water') = 'object';
UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.water', json((
  SELECT json_group_array(json(entry)) FROM (
    SELECT json_insert(item.value, '$.version', 1, '$.time_assumed', json('false')) AS entry
    FROM json_each(repeat_keys.answer_json, '$.water') AS item
    ORDER BY item.key
  )
)))
WHERE json_type(answer_json, '$.water') = 'array';

UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.days', json((
  SELECT json_group_array(json(day)) FROM (
    SELECT json_insert(item.value,
      '$.status', NULL,
      '$.status_version', COALESCE((SELECT version FROM day_status WHERE food_day = json_extract(item.value, '$.food_day')), 0)
    ) AS day
    FROM json_each(repeat_keys.answer_json, '$.days') AS item
    ORDER BY item.key
  )
)))
WHERE json_type(answer_json, '$.days') = 'array';
UPDATE repeat_keys SET answer_json = json_insert(answer_json,
  '$.day.status', NULL,
  '$.day.status_version', COALESCE((SELECT version FROM day_status WHERE food_day = json_extract(answer_json, '$.day.food_day')), 0)
)
WHERE json_type(answer_json, '$.day') = 'object';

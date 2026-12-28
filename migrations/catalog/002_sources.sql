-- The food sources of this catalog, old food keys and a sort list for names.

-- Position 0 has the highest priority. `food_count` has no blocked foods.
CREATE TABLE sources (
  position INTEGER PRIMARY KEY CHECK (position >= 0),
  prefix TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('healthify','indb','usda','food_file')),
  name TEXT NOT NULL CHECK (name <> ''),
  version TEXT, license TEXT, attribution TEXT, url TEXT,
  sha256 TEXT NOT NULL,
  food_count INTEGER NOT NULL CHECK (food_count >= 0)
) STRICT;

-- An earlier key of a food that has a new key now.
CREATE TABLE old_keys (
  old_key TEXT PRIMARY KEY,
  food_key TEXT NOT NULL REFERENCES foods(food_key)
) STRICT, WITHOUT ROWID;
CREATE INDEX old_keys_food ON old_keys(food_key);

-- One row for each name in the search indexes. `name_id` is food_names.id.
CREATE TABLE name_order (
  name_id INTEGER PRIMARY KEY REFERENCES food_names(id),
  word_count INTEGER NOT NULL,
  source_position INTEGER NOT NULL,
  rank INTEGER,
  food_key TEXT NOT NULL
) STRICT;

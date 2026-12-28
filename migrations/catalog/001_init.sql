-- catalog.db: read only for the server, made by the catalog build.
-- Nutrients are for 100 g. NULL = not known.

CREATE TABLE foods (
  id INTEGER PRIMARY KEY,
  food_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (name <> ''),
  brand TEXT,
  rank INTEGER,
  kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL,
  fibre_g REAL, sugar_g REAL, sodium_mg REAL,
  micros_json TEXT NOT NULL DEFAULT '{}',
  flags_json TEXT NOT NULL DEFAULT '[]',
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0,1))
) STRICT;

-- All names of a food, its main name too. `norm` is normalizeText(name).
CREATE TABLE food_names (
  id INTEGER PRIMARY KEY,
  food_id INTEGER NOT NULL REFERENCES foods(id),
  name TEXT NOT NULL,
  norm TEXT NOT NULL
) STRICT;
CREATE INDEX food_names_food ON food_names(food_id);
CREATE INDEX food_names_norm ON food_names(norm);

CREATE TABLE serving_weights (
  food_id INTEGER NOT NULL REFERENCES foods(id),
  position INTEGER NOT NULL,
  unit TEXT NOT NULL,
  grams REAL NOT NULL CHECK (grams > 0),
  PRIMARY KEY (food_id, position)
) STRICT, WITHOUT ROWID;

-- Both indexes have the rowid of food_names and no blocked foods.
CREATE VIRTUAL TABLE name_words USING fts5(
  norm, content = '', tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
CREATE VIRTUAL TABLE name_trigrams USING fts5(
  norm, content = '', tokenize = 'trigram');

CREATE TABLE catalog_info (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

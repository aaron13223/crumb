-- main.db: everything the user writes, except restaurants.
-- IDs are the full public IDs, for example 'own:4k2m9x7q1b'.
-- JSON columns end in _json. deleted_at marks a deleted row.

CREATE TABLE log_entries (
  id TEXT PRIMARY KEY CHECK (id GLOB 'entry:*'),
  food_day TEXT NOT NULL CHECK (food_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  eaten_at TEXT,
  meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','snack','dinner')),
  name TEXT NOT NULL CHECK (name <> ''),
  amount REAL, unit TEXT,
  grams REAL CHECK (grams > 0),
  kcal REAL CHECK (kcal >= 0), protein_g REAL CHECK (protein_g >= 0),
  carbs_g REAL CHECK (carbs_g >= 0), fat_g REAL CHECK (fat_g >= 0),
  fibre_g REAL CHECK (fibre_g >= 0), sugar_g REAL CHECK (sugar_g >= 0),
  sodium_mg REAL CHECK (sodium_mg >= 0),
  micros_json TEXT NOT NULL DEFAULT '{}',
  food_key TEXT,
  source TEXT NOT NULL,
  exact_words TEXT,
  flags_json TEXT NOT NULL DEFAULT '[]',
  import_key TEXT UNIQUE,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
) STRICT;
CREATE INDEX log_entries_day ON log_entries(food_day);
CREATE INDEX log_entries_food ON log_entries(food_key);

CREATE TABLE water_entries (
  id TEXT PRIMARY KEY CHECK (id GLOB 'water:*'),
  food_day TEXT NOT NULL CHECK (food_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  eaten_at TEXT,
  ml REAL NOT NULL CHECK (ml > 0),
  exact_words TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
) STRICT;
CREATE INDEX water_entries_day ON water_entries(food_day);

CREATE TABLE own_foods (
  id TEXT PRIMARY KEY CHECK (id GLOB 'own:*'),
  name TEXT NOT NULL CHECK (name <> ''),
  aliases_json TEXT NOT NULL DEFAULT '[]',
  brand TEXT,
  basis TEXT NOT NULL CHECK (basis IN ('per_100g','per_serving')),
  serving_grams REAL CHECK (serving_grams > 0),
  nutrients_json TEXT NOT NULL,
  serving_weights_json TEXT NOT NULL DEFAULT '[]',
  estimate INTEGER NOT NULL DEFAULT 0 CHECK (estimate IN (0,1)),
  source_url TEXT, source_note TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
) STRICT;

CREATE TABLE recipes (
  id TEXT PRIMARY KEY CHECK (id GLOB 'recipe:*'),
  version INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL CHECK (name <> ''),
  aliases_json TEXT NOT NULL DEFAULT '[]',
  steps_json TEXT NOT NULL DEFAULT '[]',
  prep_min REAL CHECK (prep_min >= 0), cook_min REAL CHECK (cook_min >= 0),
  servings REAL CHECK (servings > 0), cooked_grams REAL CHECK (cooked_grams > 0),
  tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT, source_url TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
) STRICT;

CREATE TABLE saved_meals (
  id TEXT PRIMARY KEY CHECK (id GLOB 'meal:*'),
  version INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL CHECK (name <> ''),
  aliases_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
) STRICT;

-- Lines of recipes and saved meals. nutrients_json is a copy for the amount.
CREATE TABLE ingredient_lines (
  id TEXT PRIMARY KEY,
  recipe_id TEXT REFERENCES recipes(id),
  meal_id TEXT REFERENCES saved_meals(id),
  position INTEGER NOT NULL,
  food_key TEXT,
  name TEXT NOT NULL CHECK (name <> ''),
  amount REAL, unit TEXT, grams REAL CHECK (grams > 0),
  state TEXT CHECK (state IN ('raw','cooked')),
  note TEXT,
  nutrients_json TEXT NOT NULL,
  CHECK ((recipe_id IS NULL) <> (meal_id IS NULL))
) STRICT;
CREATE INDEX ingredient_lines_recipe ON ingredient_lines(recipe_id, position);
CREATE INDEX ingredient_lines_meal ON ingredient_lines(meal_id, position);

CREATE TABLE learned_names (
  words TEXT PRIMARY KEY CHECK (words <> ''),
  food_key TEXT NOT NULL,
  amount REAL, unit TEXT,
  corrected INTEGER NOT NULL DEFAULT 0 CHECK (corrected IN (0,1)),
  uses INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

-- amount NULL ends the goal from start_date on.
CREATE TABLE goals (
  metric TEXT NOT NULL CHECK (metric IN ('kcal','protein_g','carbs_g','fat_g','fibre_g','sugar_g','sodium_mg','water_ml')),
  start_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('target','minimum','maximum')),
  amount REAL CHECK (amount >= 0),
  PRIMARY KEY (metric, start_date)
) STRICT;

CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (name <> ''),
  scope TEXT NOT NULL CHECK (scope IN ('read','write')),
  hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
) STRICT;

CREATE TABLE repeat_keys (
  key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  answer_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- restaurants.db: restaurants and their menus. See the plan for the rules.

CREATE TABLE sources (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('official','menu_photo','label','delivery_app','estimate')),
  url TEXT, note TEXT,
  checked_on TEXT NOT NULL
) STRICT;
CREATE TABLE restaurants (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug <> '' AND slug NOT GLOB '*[^a-z0-9-]*'),
  name TEXT NOT NULL
) STRICT;
CREATE TABLE restaurant_aliases (
  alias TEXT PRIMARY KEY COLLATE NOCASE,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id)
) STRICT;
CREATE TABLE menu_items (
  id INTEGER PRIMARY KEY,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
  slug TEXT NOT NULL CHECK (slug <> '' AND slug NOT GLOB '*[^a-z0-9-]*'),
  name TEXT NOT NULL,
  category TEXT, allergens TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  UNIQUE (restaurant_id, slug)
) STRICT;
CREATE TABLE menu_item_aliases (
  item_id INTEGER NOT NULL REFERENCES menu_items(id),
  alias TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (item_id, alias)
) STRICT;
CREATE TABLE menu_sizes (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES menu_items(id),
  slug TEXT NOT NULL CHECK (slug <> '' AND slug NOT GLOB '*[^a-z0-9-]*'),
  label TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  grams REAL CHECK (grams > 0), ml REAL CHECK (ml > 0),
  kcal REAL CHECK (kcal >= 0), protein_g REAL CHECK (protein_g >= 0),
  carbs_g REAL CHECK (carbs_g >= 0), fat_g REAL CHECK (fat_g >= 0),
  fibre_g REAL CHECK (fibre_g >= 0), sugar_g REAL CHECK (sugar_g >= 0),
  sodium_mg REAL CHECK (sodium_mg >= 0),
  price_inr REAL CHECK (price_inr >= 0),
  source_id INTEGER NOT NULL REFERENCES sources(id),
  UNIQUE (item_id, slug)
) STRICT;
CREATE UNIQUE INDEX one_default_size ON menu_sizes(item_id) WHERE is_default = 1;
CREATE VIEW menu_foods AS
SELECT 'menu:' || r.slug || '/' || i.slug || '/' || z.slug AS food_key,
  r.name AS restaurant, i.name AS item, z.label AS size, z.is_default,
  z.grams, z.ml, z.kcal, z.protein_g, z.carbs_g, z.fat_g, z.fibre_g,
  z.sugar_g, z.sodium_mg, s.kind AS source_kind, s.url, s.checked_on
FROM menu_sizes z JOIN menu_items i ON i.id = z.item_id
JOIN restaurants r ON r.id = i.restaurant_id
JOIN sources s ON s.id = z.source_id
WHERE i.active = 1;
CREATE VIRTUAL TABLE menu_search USING fts5(
  item_id UNINDEXED, words, tokenize = 'unicode61 remove_diacritics 2');

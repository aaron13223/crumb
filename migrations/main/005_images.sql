-- Images and their links to log entries, own foods, recipes and saved meals.
-- The files are not in the database: <data dir>/images/<id without "image:">.webp
-- and <id without "image:">.preview.webp.
CREATE TABLE images (
  id TEXT PRIMARY KEY CHECK (id GLOB 'image:*'),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  caption TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE TABLE image_links (
  target_id TEXT NOT NULL CHECK (
    target_id GLOB 'entry:*' OR target_id GLOB 'own:*' OR
    target_id GLOB 'recipe:*' OR target_id GLOB 'meal:*'
  ),
  image_id TEXT NOT NULL REFERENCES images(id),
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (target_id, image_id),
  UNIQUE (target_id, position)
) STRICT;

CREATE INDEX image_links_image ON image_links(image_id);

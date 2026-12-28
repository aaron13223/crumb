-- Imported entries. One client ID maps to one entry and its rows.
CREATE TABLE import_ids (
  client_id TEXT PRIMARY KEY CHECK (client_id <> ''),
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE import_rows (
  client_id TEXT NOT NULL REFERENCES import_ids(client_id),
  row_id TEXT NOT NULL UNIQUE CHECK (row_id GLOB 'entry:*' OR row_id GLOB 'water:*'),
  position INTEGER NOT NULL,
  PRIMARY KEY (client_id, position)
) STRICT;

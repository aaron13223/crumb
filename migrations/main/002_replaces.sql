-- An own food can replace one catalog food. NULL = it replaces nothing.
ALTER TABLE own_foods ADD COLUMN replaces TEXT;
ALTER TABLE own_foods ADD COLUMN flags_json TEXT NOT NULL DEFAULT '[]';
CREATE UNIQUE INDEX own_foods_replaces ON own_foods(replaces)
  WHERE replaces IS NOT NULL AND deleted_at IS NULL;

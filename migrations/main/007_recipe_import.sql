-- Groups, links and import keys of recipes, and partial nutrients of entries.

ALTER TABLE ingredient_lines ADD COLUMN group_name TEXT CHECK (group_name <> '');

ALTER TABLE recipes ADD COLUMN links_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE recipes ADD COLUMN import_key TEXT CHECK (import_key <> '');
CREATE UNIQUE INDEX recipes_import_key ON recipes(import_key);

-- The nutrients of an entry whose value is only a minimum.
ALTER TABLE log_entries ADD COLUMN partial_json TEXT NOT NULL DEFAULT '[]';

-- A line can contain a recipe with an unknown value. Its copy of the value is
-- then a minimum. The old data does not show if the user stated the value, so
-- these lines also get the mark.
WITH RECURSIVE
  nutrients(nutrient) AS (
    VALUES ('kcal'), ('protein_g'), ('carbs_g'), ('fat_g'), ('fibre_g'),
      ('sugar_g'), ('sodium_mg')
  ),
  unknown(recipe_id, nutrient) AS (
    SELECT recipe_id, nutrient
    FROM ingredient_lines, nutrients
    WHERE recipe_id IS NOT NULL
      AND json_extract(nutrients_json, '$.' || nutrient) IS NULL
    UNION
    SELECT line.recipe_id, unknown.nutrient
    FROM ingredient_lines AS line
    JOIN unknown ON line.food_key = unknown.recipe_id
    WHERE line.recipe_id IS NOT NULL
  )
UPDATE ingredient_lines
SET nutrients_json = json_set(nutrients_json, '$.partial', json((
  SELECT json_group_array(nutrient) FROM unknown
  WHERE recipe_id = ingredient_lines.food_key
    AND json_extract(ingredient_lines.nutrients_json, '$.' || nutrient) IS NOT NULL
)))
WHERE food_key IN (SELECT recipe_id FROM unknown);

-- These entries are from a recipe that had an ingredient without kcal. The
-- user did not state a value, so the kcal is a minimum. The values stay.
-- The old flag did not show a recipe inside the recipe, and a saved meal had
-- no flag.
UPDATE log_entries SET partial_json = '["kcal"]'
WHERE kcal IS NOT NULL
  AND flags_json NOT LIKE '%"stated"%'
  AND (
    flags_json LIKE '%"incomplete_nutrition"%'
    OR food_key IN (
      SELECT recipe_id FROM ingredient_lines
      WHERE json_extract(nutrients_json, '$.partial') LIKE '%"kcal"%'
    )
    OR (source = 'meal' AND food_key IN (
      SELECT recipe_id FROM ingredient_lines
      WHERE json_extract(nutrients_json, '$.kcal') IS NULL
    ))
  );

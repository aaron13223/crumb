-- The call that made an entry, and the estimate mark of a line.

-- The repeat key of the call, and the position of the item in that call. The
-- position is NULL for the copy of a meal or a day.
ALTER TABLE log_entries ADD COLUMN made_by_key TEXT;
ALTER TABLE log_entries ADD COLUMN made_by_item INTEGER
  CHECK (made_by_item IS NULL OR made_by_key IS NOT NULL);
ALTER TABLE water_entries ADD COLUMN made_by_key TEXT;
ALTER TABLE water_entries ADD COLUMN made_by_item INTEGER
  CHECK (made_by_item IS NULL OR made_by_key IS NOT NULL);

-- 1 = the values of the line are an estimate.
ALTER TABLE ingredient_lines ADD COLUMN estimate INTEGER NOT NULL DEFAULT 0
  CHECK (estimate IN (0,1));

-- The stored answers get each field that the output schemas now have.
UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.entries', json((
  SELECT json_group_array(json(entry)) FROM (
    SELECT json_insert(item.value, '$.made_by', NULL) AS entry
    FROM json_each(repeat_keys.answer_json, '$.entries') AS item
    ORDER BY item.key
  )
)))
WHERE call IN ('log_food', 'copy_entries');

UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.water', json((
  SELECT json_group_array(json(entry)) FROM (
    SELECT json_insert(item.value, '$.made_by', NULL) AS entry
    FROM json_each(repeat_keys.answer_json, '$.water') AS item
    ORDER BY item.key
  )
)))
WHERE call = 'copy_entries';

-- log_water has one water entry in entry. update_entry has it in water.
UPDATE repeat_keys SET answer_json = json_insert(answer_json, '$.entry.made_by', NULL)
WHERE call IN ('log_water', 'update_entry') AND json_type(answer_json, '$.entry') = 'object';
UPDATE repeat_keys SET answer_json = json_insert(answer_json, '$.water.made_by', NULL)
WHERE call = 'update_entry' AND json_type(answer_json, '$.water') = 'object';

UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.recipe.ingredients', json((
  SELECT json_group_array(json(line)) FROM (
    SELECT json_insert(item.value, '$.estimate', json('false')) AS line
    FROM json_each(repeat_keys.answer_json, '$.recipe.ingredients') AS item
    ORDER BY item.key
  )
)))
WHERE call = 'save_recipe';
UPDATE repeat_keys SET answer_json = json_set(answer_json, '$.items', json((
  SELECT json_group_array(json(line)) FROM (
    SELECT json_insert(item.value, '$.estimate', json('false')) AS line
    FROM json_each(repeat_keys.answer_json, '$.items') AS item
    ORDER BY item.key
  )
)))
WHERE call = 'save_meal';

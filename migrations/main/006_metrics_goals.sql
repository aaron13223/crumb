-- Day status, and goals with a range and two new metrics.

-- A food day without a row has no status.
CREATE TABLE day_status (
  food_day TEXT PRIMARY KEY CHECK (food_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL CHECK (status IN ('complete','incomplete','fast')),
  updated_at TEXT NOT NULL
) STRICT;

-- SQLite cannot change a CHECK, so the table is built again. All rows stay.
-- amount NULL ends the goal from start_date on.
-- For a range, amount is the minimum and amount_max is the maximum.
CREATE TABLE goals_new (
  metric TEXT NOT NULL CHECK (metric IN ('kcal','protein_g','carbs_g','fat_g','saturated_fat_g','fibre_g','sugar_g','sodium_mg','potassium_mg','water_ml')),
  start_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('target','minimum','maximum','range')),
  amount REAL CHECK (amount >= 0),
  amount_max REAL CHECK (amount_max > amount),
  PRIMARY KEY (metric, start_date),
  CHECK ((kind = 'range' AND amount IS NOT NULL) = (amount_max IS NOT NULL))
) STRICT;
INSERT INTO goals_new (metric, start_date, kind, amount)
  SELECT metric, start_date, kind, amount FROM goals;
DROP TABLE goals;
ALTER TABLE goals_new RENAME TO goals;

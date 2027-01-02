# Data rules

## Unknown values

- `null` means "not known". It does not mean 0.
- A total adds only the known values. The result shows which entries have missing values. Such a total is a minimum.
- If no entry has a value, the total is `null`.
- `partial` in `nutrients` names the values that are only a minimum, because a part is not known. If the list is absent, no value is partial. The list can also name other nutrients, for example `potassium_mg`. `missing` does not name these.

For example, a recipe has an ingredient without a kcal value. Then the kcal of the recipe, of one serving and of 100 g is partial. The log entry of this recipe is also partial, and `total.missing` of the day names it. Averages and goals treat a partial value as a missing value with a known minimum. If the user states the value, it is not partial.

## Log entries

- An entry keeps a copy of the name, the amount and the nutrients. A change of the catalog, a menu or a recipe does not change it.
- A stated value always wins. For example, the user can read the kcal value on a package.
- A stated value in `nutrients` changes only that value. `scale_to_kcal` scales the amount and all nutrients to the stated kcal.
- A deleted entry stays in the database. You can restore it with the same ID.
- Each entry has a version number. Each change adds 1, also a delete and a restore. Crumb keeps the old versions of food and water entries, and you can [go back](api.md#go-back-to-an-old-version) to them.
- `main.db` grows slowly, because Crumb keeps old versions and repeat keys.

## A new quantity of the same food

A quantity is the `amount`, the `unit` and the `grams`. This rule applies to the lines of a recipe or a saved meal, also in `changes.set`. It also applies to a log entry, if `update_entry` has no `food_key`.

Crumb keeps the nutrients in proportion to the quantity. Thus values that the user typed stay correct. For example, 400 typed kcal for 300 g become 133 kcal at 100 g. The first case that applies counts:

1. **You only fill in fields that were `null`:** the values stay. For example, you add the first weight to a typed line. This case applies only if Crumb cannot compare the old quantity with the new one. For a food with a known quantity, it applies only to the first weight.
2. **You send `grams`:** Crumb scales by the grams. With the unit `g` or `kg` and no `amount`, the amount follows. This also applies to a new food. With a different unit, the amount stays, because you correct the weight.
3. **You send only a new `amount` in the same unit:** Crumb scales by the amount. The unit and the grams can be unknown.
4. **You send a new `unit`:** Crumb scales by the weights, or by servings if there are no weights. For `g` and `kg`, a food is not necessary.
5. **No ratio is possible:** Crumb calculates from the food, as for a new line.
6. **This is also not possible:** Crumb saves the `nutrients` that you send, without the old values. `grams` is then `null`, if you sent none. Without `nutrients`, Crumb gives `unknown_unit`.

- Sent `nutrients` always win over the result.
- `null` only clears that field.
- For a food, a missing amount is one usual portion, as in a new line. For example, you log a food without an amount and then send `amount: 2`. The nutrients double.
- Values that are equal to the old values change nothing.
- If no old value is known, Crumb uses the values of the food. If the food has none, the values stay unknown, and Crumb refuses nothing.

## Food day, time and meal

The food day can be different from the calendar date. For example, a snack at 01:30 can be part of the day before.

- The client can send `food_day`, `eaten_at` and `meal`. These values always win.
- Without `food_day`, Crumb uses `eaten_at` and the start of the food day.
- Without `eaten_at`, Crumb uses the current time for today. For a different day, Crumb uses the [usual time](#the-usual-time) of the meal. An import uses the usual time also for today.
- Without `meal`, Crumb uses the meal times. For a different day without a time, `meal` is necessary.
- The result shows each value that Crumb assumed.
- A new time does not move an entry to a different day. Send `food_day` to move it.

### The usual time

Each entry has a time. If nobody knows the time, Crumb uses the middle of the meal in `meal_times`. A meal ends at the next start, or at the end of the food day. The entry then has `time_assumed: true`, so a guess does not look like a known time.

With the default meal times, the usual times are:

| Meal      | Usual time |
| --------- | ---------- |
| Breakfast | 08:00      |
| Lunch     | 13:30      |
| Snack     | 17:30      |
| Dinner    | 21:30      |
| Water     | 12:00      |

- For snack, Crumb uses the first snack between lunch and dinner. If there is none, it uses the first snack of the food day.
- A usual time for today is never later than now.
- If you change the day or the meal of an entry with this mark, Crumb calculates the time again.
- If you send a time, the mark goes away. `eaten_at: null` in `update_entry` gives the usual time.
- A new setting of `meal_times` does not change old entries.
- Crumb does not use such a time to find the foods that you usually eat. For `last_logged` and the first and last time of a meal in `get_log`, such a time is not known.

### Settings of the user

`save_settings` or `PUT /api/settings` changes these settings. An empty call of `save_settings` shows them. A change applies immediately, to new entries only.

- `day_start` is the local time when a new food day starts. The default is `00:00`. With `04:00`, a snack at 01:30 is part of the day before.
- `meal_times` is the full list of meal starts. The last meal of the list continues past midnight until the first start. Only snack can have more than one start.

These are the default meal times:

| Start | Meal      |
| ----- | --------- |
| 00:00 | Snack     |
| 05:00 | Breakfast |
| 11:00 | Lunch     |
| 16:00 | Snack     |
| 19:00 | Dinner    |

## Own foods

An own food has nutrients for 100 g or for one serving. It can also have a brand, other names, unit weights and a source.

To correct a food from the catalog, call `save_food` with these fields:

- `copy_from` and `replaces`, each with the key of the catalog food
- The correct values
- `flags: []`, if the food had a flag and its values are now correct

The search, the learned names and a recipe refresh then use the own food. If you delete the own food, the catalog food returns. Only one own food can replace a catalog food. If you log the key of the catalog food, Crumb logs the catalog food.

## Recipes

- A recipe must have a name and one ingredient. Steps, times, servings and the cooked weight are optional.
- An ingredient can have a `group`, for example "Filling" or "Dip". The order of the list does not change.
- `source_url` is the main source. `links` has more links, each with a `url` and a `title` or `null`.
- `import_key` is the ID of the recipe in a different system. Crumb adds a recipe with the same key only one time.
- Crumb saves a new line of a recipe or a saved meal with a unit that it does not know. If nutrients are missing, `total.missing` names the line. A line with typed nutrients gives no warning.
- Each ingredient keeps a copy of its nutrients. `refresh_nutrients` gets the new values and shows the differences. `not_refreshed` shows each ingredient whose food is missing or deleted. It keeps its old values.
- Each recipe has a version number. Each edit, delete and restore adds 1. An edit of an old version is an error. Thus one client cannot remove the changes of a different client.
- To log a recipe, use servings or cooked grams. If the recipe has none of these values, Crumb gives an error and does not guess.
- One log call can remove, change or add ingredients. The recipe does not change.
- A recipe can contain a different recipe. It cannot contain itself.

## Name and estimate of a line

A line is an ingredient of a recipe or a food of a saved meal.

- If you send `name` for a new or replaced line, it is the name of the line, also with a `food_key`.
- Each line has `estimate`. A value that you send always wins.
- Without a sent value, a new or replaced food decides. An edit with the same food keeps the mark.
- `refresh_nutrients` takes the mark of the food, because it also replaces the values.
- When you log a saved meal, each entry gets the name and the mark of its line.
- When you log a recipe, one estimated line marks the full entry. Crumb examines the lines after `changes`.
- A recipe with an estimated line is an estimate as a food. Thus a line that uses this recipe gets the mark.
- [`estimate` in the log item](api.md#mark-an-estimate) wins over the marks of the lines.
- Lines from before version 0.11.0 have no mark.

## Saved meals

A saved meal is a list of foods with amounts, for example a usual breakfast. When you log it, each food becomes one entry. Thus you can correct each food alone.

## Use counts

- `times_logged` counts each logged item once, also if it made several entries. Deleted entries do not count.
- Crumb counts the uses of a saved meal from version 0.4.0. Older entries do not show which saved meal they came from.

## Images

- Crumb turns the picture the correct way and makes it smaller. It keeps no metadata, thus no location and no camera data. It does not keep the original file.
- A copy of an entry has the same images. The entry of a logged recipe does not get the images of the recipe.
- Crumb removes an image that no item uses 24 hours after its last change. It removes a deleted image after 30 days.
- An old version of an entry uses its images. Thus a photo that you remove from an entry stays stored. To remove it, delete the image.
- An image of a deleted item stays, because you can restore the item.

## Water

- Only plain water is in the water log. Tea, milk and other drinks are food.
- The amount can be in ml, litres, glasses or bottles. The settings give the size of a glass and a bottle.

## Day status

A food day can have a status. Set it with `set_day` or `PUT /api/days/{food_day}`. Without a statement of the user, the status is `null`.

| Status       | Meaning                | When you can set it        |
| ------------ | ---------------------- | -------------------------- |
| `complete`   | All food is in the log | The day has food           |
| `incomplete` | Some food is missing   | Today or a day before      |
| `fast`       | The user ate no food   | The day has no food        |
| `null`       | Not stated             | Clears the status of a day |

- You cannot set a status for a future day.
- `fast` applies only while the day has no food. If you log food later, Crumb treats the status as not stated.
- `complete` applies only while the day has food. Thus a deleted entry cannot make a false fast.
- The status has a version number. A cleared status keeps its number, so an old call with a version cannot set it again.
- Crumb keeps a status that does not apply. It applies again when its condition is true again.
- Water is not food.
- `get_log` lists a day that has only a status. The view `entries` does this only without a filter and a cursor.

## Goals

- A goal is for kcal, protein, carbs, fat, saturated fat, fibre, sugar, sodium, potassium or water.
- A `minimum` or a `maximum` is one limit. A `target` is one amount to be near.
- A `range` has a minimum in `amount` and a maximum in `amount_max`. The maximum must be larger than the minimum.
- Each goal has a start date. Without one, a goal starts today. A new goal does not change the days before that date.
- A new goal with the same nutrient and start date replaces the old goal.
- A goal with `amount: null` ends the goal of that nutrient from its start date.

An empty call of `set_goal`, or `GET /api/goals`, gives the goals of today and all dated goals.

## Which days count

The averages of `get_log` (week and month) and the figures of `get_metrics` use the same rules. A day counts for the nutrients if all these conditions are true:

- The day is before today.
- Its status is not `incomplete`.
- It has food, or its status is `fast`.

A fast counts with 0 for each nutrient. A day with food and no status counts. `get_metrics` lists such a day in `check_days` if it has only one meal.

For water, a day counts if it is before today, is not `incomplete` and has water in the log. A day without water in the log is not known, not 0.

## Which values count

A day that counts can have entries with unknown values. Then it is in the average of a nutrient only if its values are sufficient:

- **kcal:** each entry has a kcal value that is not partial.
- **Other nutrients:** each entry has a value. As an alternative, all entries have kcal, and 90% of the kcal is from entries with a value.
- **Sodium:** if a value is missing, 90% of the entries must also have a value. Salt and pickles have few kcal.
- If all entries of a day have 0 kcal, Crumb uses the share of entries with a value.

The limit of 90% is a threshold of Crumb. It is not a scientific standard. `days_used` shows the number of days in each average.

`at_least` in `get_metrics` is the sum of the known values divided by all days that count. It is a true minimum, also if the mean is `null`.

## Goal results

`get_metrics` compares each day that counts with the goal of that day. For water, it uses the days that count for water.

| Kind                 | Results                    | Rule                                     |
| -------------------- | -------------------------- | ---------------------------------------- |
| `minimum`, `maximum` | `met`, `not_met`           | The limit itself meets the goal          |
| `range`              | `below`, `within`, `above` | The two limits are part of the range     |
| `target`             | `below`, `within`, `above` | `within` is the amount plus or minus 15% |

The answer shows the tolerance of a target in `tolerance_percent`.

The known values can be sufficient for a result. For example, a known sodium sum above a maximum is certain. A day is `not_certain` only if the missing values can change its result.

Saturated fat and potassium are often unknown, because many foods do not have these values. Thus many days can be `not_certain`, and these averages can use few days.

## Averages

A week starts on Monday. The week and month views of `get_log` use the rules above for days and values. They give a period only if it has food, water or a status.

- `days_with_food` is the number of days with food that count. It does not include a fast day.
- `water_ml` is the mean of the days that count for water. `days_with_water` is the number of these days.
- `incomplete` names only the main nutrients: kcal, protein, carbs, fat, fibre, sugar and sodium.
- `average` has only the micronutrients of the entries of the days that count.

`get_metrics` can give 0 for a named micronutrient on a fast day. If no entry of the log has the name, the mean is `null`, also on a fast day.

The view `day` of `get_log` gives the totals of each day, also for today and for an incomplete day. A fast day has `null` nutrients there and the status `fast`. `get_metrics` and `daily.csv` give 0 for a fast day.
